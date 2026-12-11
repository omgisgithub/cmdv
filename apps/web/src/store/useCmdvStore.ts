import { useCallback, useEffect, useRef, useState } from 'react'
import { requestConsolidation, requestReflexStream, requestVisionAnalyze, type ReflexStreamResult } from '@/brain/api'
import { vault } from '@/core/airlock'
import { buildDeterministicConsolidation } from '@/core/consolidate'
import { buildBenchDigest, computeBenchesFingerprint, pairKeyOf } from '@/core/digest'
import { clearClipOwners, guardFirstPass, keepPlanItems, setClipOwner } from '@/core/facts'
import { applySingleBenchPatch, fuseBenches, splitStateByPrefix, type MergeDiffResult } from '@/core/merge'
import { bakeLiveState, extractStatementNames, namespacePatch } from '@/core/namespace'
import { parseClip } from '@/core/parse'
import { applyReading } from '@/core/reading'
import { buildSeedProgram } from '@/core/seed'
import type {
  BenchId,
  BenchRecord,
  ClipId,
  ConsolidationProposal,
  ConsolidationVerdict,
  EntitySpan,
  LineOrigin,
  ParsedClip,
  UndoEntry,
} from '@/core/types'
import { cmdvJsonSchema } from '@/lang/library'
import { surface } from '@/surface'
import type { ClipPayload } from '@/surface/types'

/** Live $state kept outside React state so 1Hz timers never re-render the Tape. */
const liveStateMap = new Map<BenchId, Record<string, unknown>>()
const touchedVarsMap = new Map<BenchId, Set<string>>()

export function recordBenchState(benchId: BenchId, nextState: Record<string, unknown>) {
  const prev = liveStateMap.get(benchId)
  if (prev) {
    let touched = touchedVarsMap.get(benchId)
    if (!touched) {
      touched = new Set()
      touchedVarsMap.set(benchId, touched)
    }
    for (const [k, v] of Object.entries(nextState)) {
      if (k.startsWith('$') && JSON.stringify(prev[k]) !== JSON.stringify(v)) {
        touched.add(k)
      }
    }
  }
  liveStateMap.set(benchId, { ...nextState })
}

export function getBenchLiveState(benchId: BenchId): Record<string, unknown> {
  return liveStateMap.get(benchId) ?? {}
}

export function getBenchTouchedVars(benchId: BenchId): string[] {
  return Array.from(touchedVarsMap.get(benchId) ?? [])
}

/**
 * A bench drawn again by the rules, from a new reading or with no reading at all. Ticked steps stay ticked, and
 * a statement that did not change keeps where it came from.
 */
function reseedBench(current: BenchRecord, reseed: { program: string; digest: BenchRecord['digest'] }, spans: EntitySpan[]): BenchRecord {
  const program = keepPlanItems(reseed.program, getBenchLiveState(current.id))
  const idOf = (line: string) => line.match(/^\s*(\$?[A-Za-z_]\w*)\s*=/)?.[1]
  const before = new Map(current.program.split('\n').map((line) => [idOf(line), line]))
  const lineOrigins: Record<string, LineOrigin> = {}
  const changed: string[] = []
  for (const line of program.split('\n')) {
    const id = idOf(line)
    if (!id) continue
    const same = before.get(id) === line
    lineOrigins[id] = same ? (current.lineOrigins[id] ?? 'seed') : 'reflex'
    if (!same) changed.push(id)
  }
  return { ...current, program, lineOrigins, digest: reseed.digest, spans, changedStatements: changed }
}

/**
 * What the model answered, applied to a bench. The model's patch is tried first; when it is empty or
 * does not hold, the same change worked out by rule is tried. Null when neither changes the bench.
 */
function applyReflex(
  target: BenchRecord,
  res: ReflexStreamResult,
  firstPass: boolean,
): { result: MergeDiffResult; brain: ReflexStreamResult['brain'] } | null {
  const attempt = (raw: string): MergeDiffResult | null => {
    if (!raw.trim()) return null
    let patch = namespacePatch(raw, target.id, extractStatementNames(target.program))
    if (firstPass) patch = guardFirstPass(patch, target.id, target.program)
    patch = keepPlanItems(patch, getBenchLiveState(target.id))
    if (!patch.trim()) return null
    const out = applySingleBenchPatch(target.program, target.lineOrigins, patch, 'reflex', cmdvJsonSchema, getBenchTouchedVars(target.id))
    return out.ok ? out.result : null
  }
  const fromModel = attempt(res.patch)
  if (fromModel) return { result: fromModel, brain: res.brain }
  const byRule = res.fallbackPatch && res.fallbackPatch !== res.patch ? attempt(res.fallbackPatch) : null
  return byRule ? { result: byRule, brain: 'local-fallback' } : null
}

const BILLING_WORDS_RE = /\b(?:usd|eur|gbp|dollars?|euros?|discount|% off|rate|vat|tax|invoice|bill)\b|\d\s*%/i

function shouldCreateNewBench(active: BenchRecord | null, parsed: ParsedClip, rawText: string, forceNew?: boolean, source?: ClipPayload['source']): boolean {
  const newClipKind: string = parsed.kind
  if (!active || forceNew) return true
  if (source === 'voice') return false
  const onto = active.digest.kind
  // Explicit follow-up clues patch the active bench:
  // 1. Standalone JWT pasted onto an Airlock bench
  if (onto === 'airlock' && newClipKind === 'airlock' && !/\bcurl\b/i.test(rawText)) {
    return false
  }
  // 2. A reply about the invoice itself ("bill in USD, 10% off") changes that invoice
  if ((onto === 'timesheet' || onto === 'costs') && (newClipKind === 'email' || newClipKind === 'notes' || newClipKind === 'text') && rawText.length < 600 && BILLING_WORDS_RE.test(rawText)) {
    return false
  }
  // 3. A short update to the task on screen. It says so ("also", "moved", "instead"), it carries a change to
  // that task (another issue of the same repo by its number alone, a new date, a new budget), and it does not
  // name another repo. Any other text is a paste of its own, even when it mentions an update or a client.
  const carriesChange = /(?:^|[\s(])#\d{1,6}\b/.test(rawText) || parsed.deadlines.length > 0 || parsed.budgets.length > 0
  if (
    onto === 'issue' &&
    active.program.includes('Query("github_issue"') &&
    (newClipKind === 'issue' || newClipKind === 'email' || newClipKind === 'text') &&
    rawText.length < 280 &&
    carriesChange &&
    /\b(?:also|update[ds]?|moved|instead|add|adds|changed|extended|pushed)\b|\bnow\s*$|\bnow[.,;]/i.test(rawText) &&
    !/[\w.-]+\/[\w.-]+#\d+|github\.com\//i.test(rawText)
  ) {
    return false
  }
  // Distinct primary artifacts (e.g., pasting a Timesheet when an Issue is open, or Airlock when Timesheet is open)
  // open as a new bench on the Tape so Idle Haiku can spot cross-bench links!
  return true
}

/** What is said when a pasted file cannot be read: what it is, and what to paste instead. */
export function unreadFileNotice(name: string, type: string): string {
  const ext = name.includes('.') ? name.split('.').pop()!.toUpperCase() : ''
  const what = ext === 'PDF' || /pdf/i.test(type) ? 'a PDF' : ext ? `a ${ext} file` : 'a file'
  const short = name.length > 40 ? `${name.slice(0, 37)}…` : name
  return `“${short}” is ${what}. ⌘V reads text and pictures: copy the words from it, or paste a screenshot.`
}

export interface MorphFlash {
  id: string
  rawPreview: string
  spans: EntitySpan[]
  secretsCount: number
}

export interface CmdvStoreState {
  benches: BenchRecord[]
  focusedId: BenchId | null
  proposal: ConsolidationProposal | null
  consolidatorStatus: 'idle' | 'armed' | 'flying' | 'holding' | 'cooldown'
  morphFlash: MorphFlash | null
  toast: string | null
  undoDepth: number
}

export function useCmdvStore() {
  const [benches, setBenches] = useState<BenchRecord[]>([])
  const [focusedId, setFocusedId] = useState<BenchId | null>(null)
  const [proposal, setProposal] = useState<ConsolidationProposal | null>(null)
  const [consolidatorStatus, setConsolidatorStatus] = useState<CmdvStoreState['consolidatorStatus']>('idle')
  const [morphFlash, setMorphFlash] = useState<MorphFlash | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([])

  const benchesRef = useRef<BenchRecord[]>(benches)
  benchesRef.current = benches
  const focusedIdRef = useRef<BenchId | null>(focusedId)
  focusedIdRef.current = focusedId

  const seqRef = useRef(0)
  const clipSeqRef = useRef(0)
  const reflexAbortRef = useRef<AbortController | null>(null)
  const consolidatorAbortRef = useRef<AbortController | null>(null)
  const idleTimerRef = useRef<number | null>(null)
  const askedFingerprintsRef = useRef<Set<string>>(new Set())
  const dismissedPairsRef = useRef<Set<string>>(new Set())
  const lastConsolidateAtRef = useRef<number>(0)
  const failuresRef = useRef<number>(0)
  const cooldownUntilRef = useRef<number>(0)
  const lastUserActivityRef = useRef<number>(Date.now())

  // Anti-jank commit choke point: queue program writes while pointer is down
  const pointerDownRef = useRef(false)
  const pendingCommitsRef = useRef<Array<() => void>>([])

  const [toastTone, setToastTone] = useState<'ok' | 'warn'>('ok')
  const showToast = useCallback((msg: string, ms = 2800, tone: 'ok' | 'warn' = 'ok') => {
    setToast(msg)
    setToastTone(tone)
    window.setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr))
    }, ms)
  }, [])

  const scheduleCommit = useCallback((fn: () => void) => {
    if (pointerDownRef.current) {
      pendingCommitsRef.current.push(fn)
    } else {
      fn()
    }
  }, [])

  useEffect(() => {
    const onDown = () => {
      pointerDownRef.current = true
      lastUserActivityRef.current = Date.now()
    }
    const onUp = () => {
      pointerDownRef.current = false
      lastUserActivityRef.current = Date.now()
      const queued = pendingCommitsRef.current.splice(0)
      for (const fn of queued) fn()
    }
    const onActivity = () => {
      lastUserActivityRef.current = Date.now()
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
    window.addEventListener('keydown', onActivity, true)
    window.addEventListener('wheel', onActivity, { passive: true })
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onUp, true)
      window.removeEventListener('keydown', onActivity, true)
      window.removeEventListener('wheel', onActivity)
    }
  }, [])

  // ---- Background Idle Haiku 5.5 Consolidator --------------------------------------------------
  const armConsolidator = useCallback(() => {
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current)
      idleTimerRef.current = null
    }
    const visible = benchesRef.current.filter((b) => !b.archived)
    // The idle pass looks for pastes that belong together. With one bench there is nothing to compare:
    // asked anyway, it only restated what the tiles already show ("4h left of the 4h budget").
    if (visible.length < 2) {
      setConsolidatorStatus('idle')
      return
    }
    // Wait until all active benches finish reflex streaming
    if (visible.some((b) => b.phase === 'streaming')) return

    const fp = computeBenchesFingerprint(visible)
    if (!fp || askedFingerprintsRef.current.has(fp)) {
      setConsolidatorStatus('idle')
      return
    }
    if (Date.now() < cooldownUntilRef.current) {
      setConsolidatorStatus('cooldown')
      return
    }

    setConsolidatorStatus('armed')
    const waitMs = Math.max(1200, 3000 - (Date.now() - lastConsolidateAtRef.current))
    idleTimerRef.current = window.setTimeout(async () => {
      // Ensure user has actually been idle for >= 1000ms
      const idleFor = Date.now() - lastUserActivityRef.current
      if (idleFor < 950) {
        armConsolidator()
        return
      }
      const snapBenches = benchesRef.current.filter((b) => !b.archived)
      if (snapBenches.some((b) => b.phase === 'streaming')) return
      const snapFp = computeBenchesFingerprint(snapBenches)
      if (!snapFp || askedFingerprintsRef.current.has(snapFp)) {
        setConsolidatorStatus('idle')
        return
      }

      askedFingerprintsRef.current.add(snapFp)
      consolidatorAbortRef.current?.abort()
      const ctrl = new AbortController()
      consolidatorAbortRef.current = ctrl
      setConsolidatorStatus('flying')
      lastConsolidateAtRef.current = Date.now()

      const snapRevs: Record<BenchId, number> = {}
      for (const b of snapBenches) snapRevs[b.id] = b.rev

      try {
        const focus = focusedIdRef.current ?? snapBenches[0].id
        const dismissed = Array.from(dismissedPairsRef.current)
        const startedAt = performance.now()
        // The pair a rule can merge exactly (a task and a timesheet of the same project) is found here, offline.
        const local = buildDeterministicConsolidation({ v: 1, device: '', focus, dismissed, benches: snapBenches.slice(0, 5).map(buildBenchDigest) })
        let res: { verdict: ConsolidationVerdict; latencyMs: number }
        if (local.verdict === 'merge') {
          res = { verdict: local, latencyMs: Math.max(1, Math.round(performance.now() - startedAt)) }
        } else {
          // Only pastes a model has already read go out. A table, a schedule or a palette that the rules drew alone
          // stays in this browser: its footer says no model was needed, and a background pass must not change that.
          const sendable = snapBenches.filter((b) => b.telemetry.pass !== 'rules').slice(0, 5)
          if (sendable.length < 2) {
            setConsolidatorStatus('idle')
            return
          }
          res = await requestConsolidation({ focus, dismissed, benches: sendable.map(buildBenchDigest), signal: ctrl.signal })
        }
        if (ctrl.signal.aborted) return
        failuresRef.current = 0

        const v = res.verdict
        // The idle pass only looks for pastes that belong together. It does not rewrite a bench on its own:
        // a note it adds under a tile can only restate what the tiles already show.
        if (v.verdict !== 'merge' || v.confidence !== 'high' || !v.patch.trim()) {
          setConsolidatorStatus('idle')
          return
        }

        // Verify staleness against current revs
        const currentVisible = benchesRef.current.filter((b) => !b.archived)
        if (v.verdict === 'merge' && v.a && v.b) {
          const curA = currentVisible.find((b) => b.id === v.a)
          const curB = currentVisible.find((b) => b.id === v.b)
          if (!curA || !curB || curA.rev !== snapRevs[curA.id] || curB.rev !== snapRevs[curB.id]) {
            setConsolidatorStatus('idle')
            return
          }
          const pk = pairKeyOf(curA.id, curB.id)
          if (dismissedPairsRef.current.has(pk)) {
            setConsolidatorStatus('idle')
            return
          }
          // Pre-validate patch before even showing the whisper!
          const dryRun = fuseBenches(
            curA,
            curB,
            'k99',
            v.patch,
            getBenchLiveState(curA.id),
            getBenchLiveState(curB.id),
            cmdvJsonSchema,
            [...getBenchTouchedVars(curA.id), ...getBenchTouchedVars(curB.id)],
          )
          if (!dryRun.ok) {
            setConsolidatorStatus('idle')
            return
          }

          setProposal({
            ...v,
            id: `prop_${Date.now()}`,
            pairKey: pk,
            revs: { [curA.id]: curA.rev, [curB.id]: curB.rev },
            latencyMs: res.latencyMs,
            receivedAt: Date.now(),
          })
          setConsolidatorStatus('holding')
        } else {
          setConsolidatorStatus('idle')
        }
      } catch {
        if (ctrl.signal.aborted) return
        failuresRef.current += 1
        if (failuresRef.current >= 2) {
          cooldownUntilRef.current = Date.now() + 30_000
          setConsolidatorStatus('cooldown')
        } else {
          setConsolidatorStatus('idle')
        }
      }
    }, waitMs)
  }, [scheduleCommit])

  // Automatically arm Background Idle Haiku whenever benches settle (after React commits updated benchesRef!)
  useEffect(() => {
    const visible = benches.filter((b) => !b.archived)
    if (visible.length === 0) return
    if (visible.some((b) => b.phase === 'streaming')) return
    const fp = computeBenchesFingerprint(visible)
    if (!fp || askedFingerprintsRef.current.has(fp)) return
    armConsolidator()
  }, [benches, armConsolidator])

  // Real time from the paste to the frame that shows the bench, measured rather than assumed.
  const measureFirstPaint = useCallback((benchId: BenchId, t0: number) => {
    if (typeof requestAnimationFrame !== 'function') return
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const paintMs = Math.max(1, Math.round(performance.now() - t0))
        setBenches((prev) =>
          prev.map((b) => (b.id === benchId ? { ...b, telemetry: { ...b.telemetry, paintMs } } : b)),
        )
      })
    })
  }, [])

  // ---- Handle Paste (`⌘V` / `⌘⇧V` / Showcase click) --------------------------------------------
  const handlePaste = useCallback(
    (payload: ClipPayload) => {
      // A file that is neither text nor a picture: say so, instead of the screen not reacting at all.
      if (payload.file) {
        showToast(unreadFileNotice(payload.file.name, payload.file.type), 6000, 'warn')
        return
      }
      const text = payload.text.trim()
      if (!text) return
      lastUserActivityRef.current = Date.now()

      // Abort any in-flight consolidator immediately on new paste
      consolidatorAbortRef.current?.abort()
      setProposal(null)

      const t0 = performance.now()
      clipSeqRef.current += 1
      const clipId: ClipId = `c${clipSeqRef.current}`
      const clip = parseClip(text, clipId, payload.html)
      if (payload.image) {
        clip.imageDataUrl = payload.image.dataUrl
        clip.imageFileName = payload.image.fileName ?? 'screenshot.png'
        clip.parsed.kind = 'photo'
      }
      vault.putClip(clip)

      // Dedicated Vision pipeline for pasted or dropped screenshots/photos
      if (payload.image) {
        seqRef.current += 1
        const benchId: BenchId = `k${seqRef.current}`
        const seed = buildSeedProgram(benchId, clip)
        const seedMs = Math.max(0.5, Math.round((performance.now() - t0) * 10) / 10)
        const newBench: BenchRecord = {
          id: benchId,
          index: seqRef.current,
          clipIds: [clipId],
          program: seed.program,
          rev: 1,
          origin: 'seed',
          phase: 'streaming',
          epoch: 0,
          digest: seed.digest,
          refined: false,
          createdAt: Date.now(),
          rawPreview: `Dropped image · ${clip.imageFileName}`,
          spans: [],
          lineOrigins: seed.lineOrigins,
          changedStatements: Object.keys(seed.lineOrigins),
          telemetry: {
            seedMs,
            paintMs: 16,
            dataMs: null,
            composedMs: null,
            brain: 'seed',
            pass: 'asked',
            model: '',
            did: '',
            statements: Object.keys(seed.lineOrigins).length,
            added: Object.keys(seed.lineOrigins).length,
            updated: 0,
            kept: 0,
            secretsSealed: 0,
            secretsSent: 0,
          },
        }
        setClipOwner(clipId, benchId)
        setBenches((prev) => [...prev, newBench])
        setFocusedId(benchId)
        measureFirstPaint(benchId, t0)

        reflexAbortRef.current?.abort()
        const ctrl = new AbortController()
        reflexAbortRef.current = ctrl

        void requestVisionAnalyze({
          benchId,
          clipId,
          fileName: payload.image.fileName,
          mediaType: payload.image.mediaType,
          base64: payload.image.base64,
          signal: ctrl.signal,
        })
          .then((res) => {
            if (ctrl.signal.aborted) return
            const target = benchesRef.current.find((b) => b.id === benchId)
            if (!target) return
            const namespaced = namespacePatch(res.patch, benchId, extractStatementNames(target.program))
            const patched = applySingleBenchPatch(
              target.program,
              target.lineOrigins,
              namespaced,
              'reflex',
              cmdvJsonSchema,
            )
            scheduleCommit(() => {
              if (patched.ok) {
                setBenches((prev) =>
                  prev.map((b) =>
                    b.id === benchId
                      ? {
                          ...b,
                          program: patched.result.program,
                          rev: b.rev + 1,
                          origin: 'reflex',
                          phase: 'settled',
                          digest: {
                            ...b.digest,
                            gist: res.gist || b.digest.gist,
                            keys: Array.from(new Set([...b.digest.keys, ...res.keys])),
                            facts: res.facts.length > 0 ? res.facts : b.digest.facts,
                          },
                          lineOrigins: patched.result.lineOrigins,
                          changedStatements: [...patched.result.added, ...patched.result.updated],
                          telemetry: {
                            ...b.telemetry,
                            composedMs: res.latencyMs,
                            brain: res.brain === 'local-fallback' ? 'seed' : 'haiku',
                            pass: res.brain === 'local-fallback' ? 'none' : 'model',
                            model: res.brain === 'local-fallback' ? '' : 'Claude Haiku',
                            did: 'read',
                            statements: Object.keys(patched.result.lineOrigins).length,
                            added: patched.result.added.length,
                            updated: patched.result.updated.length,
                            kept: patched.result.kept,
                          },
                        }
                      : b,
                  ),
                )
              } else {
                setBenches((prev) => prev.map((b) => (b.id === benchId ? { ...b, phase: 'settled', telemetry: { ...b.telemetry, pass: 'none' } } : b)))
              }
            })
          })
          .catch(() => {
            if (ctrl.signal.aborted) return
            setBenches((prev) => prev.map((b) => (b.id === benchId ? { ...b, phase: 'settled', telemetry: { ...b.telemetry, pass: 'none' } } : b)))
          })
        return
      }

      const active = benchesRef.current.find((b) => b.id === focusedIdRef.current && !b.archived) ?? null
      const createNew = shouldCreateNewBench(active, clip.parsed, text, payload.forceNew, payload.source)

      // Trigger the 300ms raw-text entity-underline morph
      const flashId = `mf_${Date.now()}`
      setMorphFlash({
        id: flashId,
        rawPreview: clip.redactedText.replace(/\s+/g, ' ').slice(0, 140),
        spans: clip.parsed.spans.slice(0, 5),
        secretsCount: clip.parsed.secrets.length,
      })
      window.setTimeout(() => {
        setMorphFlash((curr) => (curr?.id === flashId ? null : curr))
      }, 360)

      if (createNew) {
        seqRef.current += 1
        const benchId: BenchId = `k${seqRef.current}`
        const seed = buildSeedProgram(benchId, clip)
        const seedMs = Math.max(0.4, Math.round((performance.now() - t0) * 10) / 10)
        const visibleCount = benchesRef.current.filter((b) => !b.archived).length

        const newBench: BenchRecord = {
          id: benchId,
          index: seqRef.current,
          clipIds: [clipId],
          program: seed.program,
          rev: 1,
          origin: 'seed',
          phase: 'streaming',
          epoch: 0,
          digest: seed.digest,
          refined: false,
          createdAt: Date.now(),
          rawPreview: clip.redactedText.replace(/\s+/g, ' ').slice(0, 140),
          spans: clip.parsed.spans,
          lineOrigins: seed.lineOrigins,
          changedStatements: Object.keys(seed.lineOrigins),
          telemetry: {
            seedMs,
            paintMs: 16,
            dataMs: null,
            composedMs: null,
            brain: 'seed',
            pass: seed.complete ? 'rules' : 'asked',
            model: '',
            did: '',
            statements: Object.keys(seed.lineOrigins).length,
            added: Object.keys(seed.lineOrigins).length,
            updated: 0,
            kept: 0,
            secretsSealed: clip.parsed.secrets.length,
            secretsSent: 0,
          },
        }

        setClipOwner(clipId, benchId)
        measureFirstPaint(benchId, t0)

        // Keep max 5 active benches (auto-archive oldest if 6th arrives)
        setBenches((prev) => {
          const next = [...prev, newBench]
          const activeList = next.filter((b) => !b.archived)
          if (activeList.length > 5) {
            const oldestId = activeList[0].id
            return next.map((b) => (b.id === oldestId ? { ...b, archived: true } : b))
          }
          return next
        })
        setFocusedId(benchId)

        // A bench that is all arithmetic is finished the moment it is drawn: a model could only add guesses.
        if (seed.complete) {
          scheduleCommit(() => {
            setBenches((prev) => prev.map((b) => (b.id === benchId ? { ...b, phase: 'settled' } : b)))
            armConsolidator()
          })
          return
        }

        // Fire fast reflex brain in parallel while seed is already painted on screen!
        reflexAbortRef.current?.abort()
        const ctrl = new AbortController()
        reflexAbortRef.current = ctrl
        const reflexStart = performance.now()

        void requestReflexStream({
          benchId,
          clipId,
          mode: 'initial',
          redactedText: clip.redactedText,
          currentProgram: seed.program,
          parsed: clip.parsed,
          signal: ctrl.signal,
        })
          .then((res) => {
            if (ctrl.signal.aborted) return
            const composedMs = Math.round(performance.now() - reflexStart)
            const current = benchesRef.current.find((b) => b.id === benchId)
            if (!current) return

            // A model has read the text. Its reading is checked against the pasted words, folded into the clip,
            // and the bench is built again by the same rules: the tiles are still made here, from what was pasted.
            let target = current
            const read = res.reading ? applyReading(clip, res.reading) : null
            if (read) {
              vault.putClip(read)
              target = reseedBench(current, buildSeedProgram(benchId, read), read.parsed.spans)
            } else if (current.program.includes('"pending")')) {
              // No reading came back: the places kept for it are drawn by the rules instead of staying empty.
              target = reseedBench(current, buildSeedProgram(benchId, clip, { unread: true }), current.spans)
            }
            const applied = applyReflex(target, res, true)
            const composed = applied && applied.brain !== 'local-fallback' ? applied.brain : null
            const final = applied ? applied.result : null
            // A model that answered and found nothing to change has still done its job: the bench is as it should be.
            const checked = !read && !composed && Boolean(res.model) && res.brain !== 'local-fallback'
            const byModel = Boolean(read) || Boolean(composed) || checked

            scheduleCommit(() => {
              setBenches((prev) =>
                prev.map((b) =>
                  b.id === benchId
                    ? {
                        ...b,
                        program: final?.program ?? target.program,
                        rev: final || target !== current ? b.rev + 1 : b.rev,
                        origin: final || read ? 'reflex' : b.origin,
                        phase: 'settled',
                        digest: target.digest,
                        spans: target.spans,
                        lineOrigins: final?.lineOrigins ?? target.lineOrigins,
                        changedStatements: final ? [...(target !== current ? target.changedStatements : []), ...final.added, ...final.updated] : target.changedStatements,
                        telemetry: {
                          ...b.telemetry,
                          composedMs,
                          brain: composed ?? 'seed',
                          pass: byModel ? 'model' : 'none',
                          model: read ? res.readModel : composed || checked ? res.model : '',
                          did: read ? 'read' : composed ? 'composed' : checked ? 'checked' : '',
                          statements: Object.keys(final?.lineOrigins ?? target.lineOrigins).length,
                          added: final?.added.length ?? 0,
                          updated: final?.updated.length ?? (read ? target.changedStatements.length : 0),
                          kept: final?.kept ?? 0,
                        },
                      }
                    : b,
                ),
              )
              armConsolidator()
            })
          })
          .catch(() => {
            // A newer paste cancels this request, or the server cannot be reached: the bench keeps what the rules drew,
            // and a place kept for a reading that will not come is drawn by the rules too.
            const unread = ctrl.signal.aborted ? null : buildSeedProgram(benchId, clip, { unread: true })
            setBenches((prev) =>
              prev.map((b) => {
                if (b.id !== benchId) return b
                const redrawn = unread && b.program.includes('"pending")') ? reseedBench(b, unread, b.spans) : null
                return redrawn
                  ? { ...redrawn, rev: b.rev + 1, phase: 'settled', telemetry: { ...b.telemetry, pass: 'none' } }
                  : { ...b, phase: 'settled', telemetry: { ...b.telemetry, pass: 'none' } }
              }),
            )
            if (!ctrl.signal.aborted) armConsolidator()
          })

        if (visibleCount >= 1) {
          // Arm consolidator once reflex finishes (handled in .then/.catch above)
        }
      } else if (active) {
        // ---- Follow-up Edit Mode paste onto active bench! ----
        const benchId = active.id
        const prevProgram = active.program
        const prevRev = active.rev
        const prevDigest = active.digest
        const prevOrigins = active.lineOrigins
        const nextClipIds = [...active.clipIds, clipId]
        const mergedSecretsSealed = active.telemetry.secretsSealed + clip.parsed.secrets.length

        setClipOwner(clipId, benchId)
        setBenches((prev) =>
          prev.map((b) =>
            b.id === benchId
              ? {
                  ...b,
                  clipIds: nextClipIds,
                  phase: 'streaming',
                  rawPreview: clip.redactedText.replace(/\s+/g, ' ').slice(0, 140),
                  telemetry: { ...b.telemetry, secretsSealed: mergedSecretsSealed },
                }
              : b,
          ),
        )

        reflexAbortRef.current?.abort()
        const ctrl = new AbortController()
        reflexAbortRef.current = ctrl
        const reflexStart = performance.now()

        void requestReflexStream({
          benchId,
          clipId: active.clipIds[0] ?? clipId,
          mode: 'patch',
          redactedText: clip.redactedText,
          currentProgram: prevProgram,
          parsed: clip.parsed,
          signal: ctrl.signal,
        })
          .then((res) => {
            if (ctrl.signal.aborted) return
            const composedMs = Math.round(performance.now() - reflexStart)
            const current = benchesRef.current.find((b) => b.id === benchId)
            if (!current) return
            const applied = applyReflex(current, res, false)

            scheduleCommit(() => {
              if (applied) {
                const patched = applied
                setUndoStack((s) =>
                  [
                    ...s.slice(-19),
                    {
                      t: 'patch' as const,
                      benchId,
                      programBefore: prevProgram,
                      revBefore: prevRev,
                      digestBefore: prevDigest,
                      lineOriginsBefore: prevOrigins,
                    },
                  ],
                )
                setBenches((prev) =>
                  prev.map((b) =>
                    b.id === benchId
                      ? {
                          ...b,
                          program: patched.result.program,
                          rev: b.rev + 1,
                          origin: 'reflex',
                          phase: 'settled',
                          digest: {
                            ...b.digest,
                            keys: Array.from(new Set([...b.digest.keys, ...clip.parsed.keys])),
                            facts: [...b.digest.facts, ...clip.parsed.facts].slice(0, 12),
                          },
                          lineOrigins: patched.result.lineOrigins,
                          changedStatements: [...patched.result.added, ...patched.result.updated],
                          telemetry: {
                            ...b.telemetry,
                            composedMs,
                            brain: patched.brain === 'local-fallback' ? 'seed' : patched.brain,
                            pass: patched.brain === 'local-fallback' ? 'none' : 'model',
                            model: patched.brain === 'local-fallback' ? '' : res.model,
                            did: 'composed',
                            statements: Object.keys(patched.result.lineOrigins).length,
                            added: patched.result.added.length,
                            updated: patched.result.updated.length,
                            kept: patched.result.kept,
                          },
                        }
                      : b,
                  ),
                )
              } else {
                setBenches((prev) => prev.map((b) => (b.id === benchId ? { ...b, phase: 'settled' } : b)))
                showToast('That paste could not be applied. The bench is unchanged.', 2800, 'warn')
              }
              armConsolidator()
            })
          })
          .catch(() => {
            // A newer paste cancels this request: the bench keeps what it has and stops saying it is composing.
            setBenches((prev) => prev.map((b) => (b.id === benchId ? { ...b, phase: 'settled' } : b)))
            if (!ctrl.signal.aborted) armConsolidator()
          })
      }
    },
    [armConsolidator, scheduleCommit, showToast, measureFirstPaint],
  )

  // ---- Accept Background Haiku Proposal (↵) -----------------------------------------------------
  const acceptProposal = useCallback(() => {
    const prop = proposal
    if (!prop || prop.verdict !== 'merge' || !prop.a || !prop.b) return
    const curA = benchesRef.current.find((b) => b.id === prop.a && !b.archived)
    const curB = benchesRef.current.find((b) => b.id === prop.b && !b.archived)
    if (!curA || !curB) {
      setProposal(null)
      return
    }

    seqRef.current += 1
    const newId: BenchId = `k${seqRef.current}`
    const liveA = getBenchLiveState(curA.id)
    const liveB = getBenchLiveState(curB.id)
    const touched = [...getBenchTouchedVars(curA.id), ...getBenchTouchedVars(curB.id)]

    const fused = fuseBenches(curA, curB, newId, prop.patch, liveA, liveB, cmdvJsonSchema, touched)
    if (!fused.ok) {
      setProposal(null)
      setConsolidatorStatus('idle')
      showToast('These two could not be merged. Nothing changed.')
      return
    }

    liveStateMap.set(newId, fused.mergedState)
    touchedVarsMap.set(newId, new Set(touched))

    const orderBefore = benchesRef.current.filter((b) => !b.archived).map((b) => b.id)
    const mergedBench: BenchRecord = {
      id: newId,
      index: curA.index,
      clipIds: Array.from(new Set([...curA.clipIds, ...curB.clipIds])),
      program: fused.result.program,
      rev: 1,
      origin: 'merge',
      phase: 'settled',
      epoch: 0,
      digest: {
        kind: curA.digest.kind,
        gist: prop.headline || `${curA.digest.gist} + ${curB.digest.gist}`,
        keys: Array.from(new Set([...curA.digest.keys, ...curB.digest.keys])),
        facts: [...curA.digest.facts, ...curB.digest.facts].slice(0, 12),
        schema: curA.digest.schema ?? curB.digest.schema,
      },
      refined: true,
      parents: [curA.id, curB.id],
      createdAt: Date.now(),
      rawPreview: `Merged ${String(curA.index).padStart(2, '0')} + ${String(curB.index).padStart(2, '0')} · ${prop.why}`,
      spans: [],
      lineOrigins: fused.result.lineOrigins,
      changedStatements: [...fused.result.added, ...fused.result.updated],
      telemetry: {
        seedMs: curA.telemetry.seedMs,
        paintMs: 16,
        dataMs: curA.telemetry.dataMs ?? curB.telemetry.dataMs,
        composedMs: prop.latencyMs,
        brain: 'merge',
        pass: 'model',
        model: '',
        did: 'composed',
        statements: Object.keys(fused.result.lineOrigins).length,
        added: fused.result.added.length,
        updated: fused.result.updated.length,
        kept: fused.result.kept,
        secretsSealed: curA.telemetry.secretsSealed + curB.telemetry.secretsSealed,
        secretsSent: 0,
      },
    }

    const nextBenches = [
      ...benchesRef.current.map((b) => (b.id === curA.id || b.id === curB.id ? { ...b, archived: true } : b)),
      mergedBench,
    ]
    // Loop-break: pre-insert post-merge fingerprint so Haiku never re-triggers on its own merge!
    askedFingerprintsRef.current.add(computeBenchesFingerprint(nextBenches))

    setUndoStack((s) => [
      ...s.slice(-19),
      {
        t: 'merge',
        merged: newId,
        parents: [curA.id, curB.id],
        orderBefore,
        focusedBefore: focusedIdRef.current,
        pairKey: prop.pairKey,
      },
    ])
    setBenches(nextBenches)
    setFocusedId(newId)
    setProposal(null)
    setConsolidatorStatus('idle')
    showToast('Merged into one bench. Undo with ⌘Z.', 4500)
  }, [proposal, showToast])

  const dismissProposal = useCallback(() => {
    if (!proposal) return
    dismissedPairsRef.current.add(proposal.pairKey)
    setProposal(null)
    setConsolidatorStatus('idle')
  }, [proposal])

  // ---- Lossless ⌘Z Undo ------------------------------------------------------------------------
  const undo = useCallback(() => {
    const entry = undoStack[undoStack.length - 1]
    if (!entry) return
    setUndoStack((s) => s.slice(0, -1))
    setProposal(null)

    if (entry.t === 'merge') {
      const [idA, idB] = entry.parents
      const mergedLive = getBenchLiveState(entry.merged)
      const { stateA, stateB } = splitStateByPrefix(mergedLive, idA, idB)
      liveStateMap.set(idA, stateA)
      liveStateMap.set(idB, stateB)
      dismissedPairsRef.current.add(entry.pairKey)

      setBenches((prev) =>
        prev
          .filter((b) => b.id !== entry.merged)
          .map((b) => {
            if (b.id === idA) {
              return { ...b, archived: false, epoch: b.epoch + 1, program: bakeLiveState(b.program, stateA) }
            }
            if (b.id === idB) {
              return { ...b, archived: false, epoch: b.epoch + 1, program: bakeLiveState(b.program, stateB) }
            }
            return b
          }),
      )
      setFocusedId(entry.focusedBefore ?? idA)
      showToast('Merge undone. Your edits are kept.')
    } else if (entry.t === 'patch') {
      setBenches((prev) =>
        prev.map((b) =>
          b.id === entry.benchId
            ? {
                ...b,
                program: bakeLiveState(entry.programBefore, getBenchLiveState(b.id)),
                rev: entry.revBefore,
                digest: entry.digestBefore,
                lineOrigins: entry.lineOriginsBefore,
                changedStatements: [],
              }
            : b,
        ),
      )
      showToast('Change undone.')
    } else if (entry.t === 'close') {
      setBenches((prev) =>
        prev.map((b) => (b.id === entry.bench.id ? { ...b, archived: false } : b)),
      )
      setFocusedId(entry.bench.id)
      showToast('Bench restored.')
    }
  }, [undoStack, showToast])

  const closeBench = useCallback((id: BenchId) => {
    const visible = benchesRef.current.filter((b) => !b.archived)
    const idx = visible.findIndex((b) => b.id === id)
    if (idx < 0) return
    const target = visible[idx]
    setUndoStack((s) => [...s.slice(-19), { t: 'close', bench: target, index: idx, focusedBefore: focusedIdRef.current }])
    setBenches((prev) => prev.map((b) => (b.id === id ? { ...b, archived: true } : b)))
    if (focusedIdRef.current === id) {
      const remaining = visible.filter((b) => b.id !== id)
      setFocusedId(remaining[Math.max(0, idx - 1)]?.id ?? null)
    }
    setProposal((p) => (p && (p.a === id || p.b === id) ? null : p))
  }, [])

  const revertMergedOnError = useCallback((mergedId: BenchId) => {
    const bench = benchesRef.current.find((b) => b.id === mergedId)
    if (!bench?.parents) return
    const [idA, idB] = bench.parents
    setBenches((prev) =>
      prev
        .filter((b) => b.id !== mergedId)
        .map((b) => (b.id === idA || b.id === idB ? { ...b, archived: false, epoch: b.epoch + 1 } : b)),
    )
    setFocusedId(idA)
    showToast('The merge did not hold. Both benches are back.')
  }, [showToast])

  const recordDataLatency = useCallback((benchId: BenchId, ms: number) => {
    setBenches((prev) =>
      prev.map((b) =>
        b.id === benchId && b.telemetry.dataMs === null
          ? { ...b, telemetry: { ...b.telemetry, dataMs: ms } }
          : b,
      ),
    )
  }, [])

  const clearAll = useCallback(() => {
    reflexAbortRef.current?.abort()
    consolidatorAbortRef.current?.abort()
    setBenches([])
    setFocusedId(null)
    setProposal(null)
    setConsolidatorStatus('idle')
    setUndoStack([])
    askedFingerprintsRef.current.clear()
    dismissedPairsRef.current.clear()
    liveStateMap.clear()
    touchedVarsMap.clear()
    clearClipOwners()
    vault.clear()
  }, [])

  // Sync live ambient Focus Timer or Haiku Merge proposal back to native macOS Notch shell
  useEffect(() => {
    if (!surface.syncAmbient) return
    const sync = () => {
      if (proposal) {
        surface.syncAmbient?.({
          mode: 'merge',
          label: 'MERGE',
          sublabel: proposal.why,
        })
        return
      }
      for (const b of benchesRef.current) {
        if (b.archived) continue
        const st = liveStateMap.get(b.id)
        if (!st) continue
        const runningKey = Object.keys(st).find((k) => k.endsWith('_running') && st[k] === true)
        if (runningKey) {
          const prefix = runningKey.slice(0, -'_running'.length)
          const sec = Number(st[`${prefix}_elapsed`] ?? 0)
          const h = Math.floor(sec / 3600)
          const m = Math.floor((sec % 3600) / 60)
          const s = sec % 60
          const pad = (n: number) => String(n).padStart(2, '0')
          surface.syncAmbient?.({
            mode: 'focus',
            label: `${pad(h)}:${pad(m)}:${pad(s)}`,
            sublabel: b.digest.gist,
          })
          return
        }
      }
      surface.syncAmbient?.({ mode: 'idle', label: '' })
    }
    sync()
    const id = window.setInterval(sync, 1000)
    return () => window.clearInterval(id)
  }, [proposal, benches])

  return {
    benches: benches.filter((b) => !b.archived),
    focusedId,
    setFocusedId,
    proposal,
    consolidatorStatus,
    morphFlash,
    toast,
    toastTone,
    undoDepth: undoStack.length,
    handlePaste,
    acceptProposal,
    dismissProposal,
    undo,
    closeBench,
    revertMergedOnError,
    recordDataLatency,
    clearAll,
    showToast,
  }
}
