import { useCallback, useEffect, useRef, useState } from 'react'
import { requestConsolidation, requestReflexStream, requestVisionAnalyze } from '@/brain/api'
import { vault } from '@/core/airlock'
import { buildBenchDigest, computeBenchesFingerprint, pairKeyOf } from '@/core/digest'
import { applySingleBenchPatch, fuseBenches, splitStateByPrefix } from '@/core/merge'
import { bakeLiveState, extractStatementNames, namespacePatch } from '@/core/namespace'
import { parseClip } from '@/core/parse'
import { buildSeedProgram } from '@/core/seed'
import type {
  BenchId,
  BenchRecord,
  ClipId,
  ConsolidationProposal,
  EntitySpan,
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

function shouldCreateNewBench(active: BenchRecord | null, newClipKind: string, rawText: string, forceNew?: boolean, source?: ClipPayload['source']): boolean {
  if (!active || forceNew) return true
  if (source === 'voice') return false
  // Explicit follow-up clues patch the active bench:
  // 1. Standalone JWT pasted onto an Airlock bench
  if (active.digest.kind === 'airlock' && newClipKind === 'airlock' && !/\bcurl\b/i.test(rawText)) {
    return false
  }
  // 2. Short email/client follow-up pasted onto an active issue or timesheet bench
  if ((active.digest.kind === 'issue' || active.digest.kind === 'timesheet') && newClipKind === 'email') {
    return false
  }
  if (active.digest.kind === 'issue' && newClipKind === 'issue' && /\b(?:also|update|moved|now|instead|add)\b/i.test(rawText)) {
    return false
  }
  if (active.digest.kind === 'issue' && newClipKind === 'log') {
    return false
  }
  // Distinct primary artifacts (e.g., pasting a Timesheet when an Issue is open, or Airlock when Timesheet is open)
  // open as a new bench on the Tape so Idle Haiku can spot cross-bench links!
  return true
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

  const showToast = useCallback((msg: string, ms = 2800) => {
    setToast(msg)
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
    if (visible.length === 0) {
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
        const res = await requestConsolidation({
          focus: focusedIdRef.current ?? snapBenches[0].id,
          dismissed: Array.from(dismissedPairsRef.current),
          benches: snapBenches.slice(0, 5).map(buildBenchDigest),
          signal: ctrl.signal,
        })
        if (ctrl.signal.aborted) return
        failuresRef.current = 0

        const v = res.verdict
        if (v.verdict === 'none' || v.confidence !== 'high' || !v.patch.trim()) {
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
        } else if (v.verdict === 'refine' && v.a) {
          const target = currentVisible.find((b) => b.id === v.a)
          if (!target || target.refined || target.rev !== snapRevs[target.id]) {
            setConsolidatorStatus('idle')
            return
          }
          const patched = applySingleBenchPatch(
            target.program,
            target.lineOrigins,
            v.patch,
            'haiku',
            cmdvJsonSchema,
            getBenchTouchedVars(target.id),
          )
          if (!patched.ok) {
            setConsolidatorStatus('idle')
            return
          }
          // Non-structural refine writes quietly into existing gist/note slots
          scheduleCommit(() => {
            setBenches((prev) =>
              prev.map((b) =>
                b.id === target.id
                  ? {
                      ...b,
                      program: patched.result.program,
                      rev: b.rev + 1,
                      origin: 'haiku',
                      refined: true,
                      lineOrigins: patched.result.lineOrigins,
                      changedStatements: [...patched.result.added, ...patched.result.updated],
                      telemetry: {
                        ...b.telemetry,
                        brain: 'haiku',
                        statements: Object.keys(patched.result.lineOrigins).length,
                        added: patched.result.added.length,
                        updated: patched.result.updated.length,
                        kept: patched.result.kept,
                      },
                    }
                  : b,
              ),
            )
            // Pre-insert post-refine fingerprint so Haiku never re-triggers on its own output
            const nextList = benchesRef.current.map((b) => (b.id === target.id ? { ...b, rev: b.rev + 1 } : b))
            askedFingerprintsRef.current.add(computeBenchesFingerprint(nextList))
            setConsolidatorStatus('idle')
          })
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

  // ---- Handle Paste (`⌘V` / `⌘⇧V` / Showcase click) --------------------------------------------
  const handlePaste = useCallback(
    (payload: ClipPayload) => {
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
            statements: Object.keys(seed.lineOrigins).length,
            added: Object.keys(seed.lineOrigins).length,
            updated: 0,
            kept: 0,
            secretsSealed: 0,
            secretsSent: 0,
          },
        }
        setBenches((prev) => [...prev, newBench])
        setFocusedId(benchId)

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
              }
            })
          })
          .catch(() => {
            if (ctrl.signal.aborted) return
            setBenches((prev) => prev.map((b) => (b.id === benchId ? { ...b, phase: 'settled' } : b)))
          })
        return
      }

      const active = benchesRef.current.find((b) => b.id === focusedIdRef.current && !b.archived) ?? null
      const createNew = shouldCreateNewBench(active, clip.parsed.kind, text, payload.forceNew, payload.source)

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
            statements: Object.keys(seed.lineOrigins).length,
            added: Object.keys(seed.lineOrigins).length,
            updated: 0,
            kept: 0,
            secretsSealed: clip.parsed.secrets.length,
            secretsSent: 0,
          },
        }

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
            const target = benchesRef.current.find((b) => b.id === benchId)
            if (!target) return

            if (!res.patch.trim()) {
              scheduleCommit(() => {
                setBenches((prev) =>
                  prev.map((b) =>
                    b.id === benchId
                      ? { ...b, phase: 'settled', telemetry: { ...b.telemetry, composedMs, brain: res.brain === 'local-fallback' ? 'seed' : res.brain } }
                      : b,
                  ),
                )
                armConsolidator()
              })
              return
            }

            const namespaced = namespacePatch(res.patch, benchId, extractStatementNames(target.program))
            const patched = applySingleBenchPatch(
              target.program,
              target.lineOrigins,
              namespaced,
              'reflex',
              cmdvJsonSchema,
              getBenchTouchedVars(benchId),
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
                          lineOrigins: patched.result.lineOrigins,
                          changedStatements: [...patched.result.added, ...patched.result.updated],
                          telemetry: {
                            ...b.telemetry,
                            composedMs,
                            brain: res.brain === 'local-fallback' ? 'seed' : res.brain,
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
                setBenches((prev) =>
                  prev.map((b) =>
                    b.id === benchId ? { ...b, phase: 'settled', telemetry: { ...b.telemetry, composedMs } } : b,
                  ),
                )
              }
              armConsolidator()
            })
          })
          .catch(() => {
            if (ctrl.signal.aborted) return
            setBenches((prev) => prev.map((b) => (b.id === benchId ? { ...b, phase: 'settled' } : b)))
            armConsolidator()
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
            if (!current || !res.patch.trim()) {
              setBenches((prev) => prev.map((b) => (b.id === benchId ? { ...b, phase: 'settled' } : b)))
              return
            }

            const namespaced = namespacePatch(res.patch, benchId, extractStatementNames(current.program))
            const patched = applySingleBenchPatch(
              current.program,
              current.lineOrigins,
              namespaced,
              'reflex',
              cmdvJsonSchema,
              getBenchTouchedVars(benchId),
            )

            scheduleCommit(() => {
              if (patched.ok) {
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
                            brain: res.brain === 'local-fallback' ? 'seed' : res.brain,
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
                showToast('Patch skipped validation — kept live bench intact')
              }
              armConsolidator()
            })
          })
          .catch(() => {
            if (ctrl.signal.aborted) return
            setBenches((prev) => prev.map((b) => (b.id === benchId ? { ...b, phase: 'settled' } : b)))
            armConsolidator()
          })
      }
    },
    [armConsolidator, scheduleCommit, showToast],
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
      showToast('Merge aborted: live state invariant check failed')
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
    showToast(`merged ${String(curA.index).padStart(2, '0')}+${String(curB.index).padStart(2, '0')} · haiku ${prop.latencyMs}ms · ⌘Z undo`, 4500)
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
      showToast('Merge undone · live edits preserved')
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
      showToast('Patch undone')
    } else if (entry.t === 'close') {
      setBenches((prev) =>
        prev.map((b) => (b.id === entry.bench.id ? { ...b, archived: false } : b)),
      )
      setFocusedId(entry.bench.id)
      showToast('Bench restored')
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
    showToast('Reverted merged bench safely')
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
