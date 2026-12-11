import { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { prewarmApi } from '@/brain/api'
import { SHOWCASES, type ShowcaseSpec } from '@/brain/showcases'
import { isVoiceSupported, startVoiceCapture, type VoiceSession } from '@/brain/voice'
import type { BenchRecord } from '@/core/types'
import { useCmdvStore } from '@/store/useCmdvStore'
import { surface } from '@/surface'
import { BenchView } from '@/ui/BenchView'
import { EmptyKeycap } from '@/ui/EmptyKeycap'
import { MorphOverlay } from '@/ui/MorphOverlay'
import { TelemetryStrip } from '@/ui/TelemetryStrip'

function detectShowcaseForBench(bench: BenchRecord): ShowcaseSpec | null {
  if (bench.parents || bench.clipIds.length > 1) return null
  if (bench.digest.kind === 'issue' && bench.digest.keys.includes('repo:acme/checkout')) {
    return SHOWCASES[0]
  }
  if (bench.digest.kind === 'timesheet') {
    return SHOWCASES[1]
  }
  if (bench.digest.kind === 'airlock') {
    return SHOWCASES[2]
  }
  return null
}

export function App() {
  const store = useCmdvStore()
  const [metaHeld, setMetaHeld] = useState(false)
  const [vPressed, setVPressed] = useState(false)
  const [sourceOpen, setSourceOpen] = useState(false)
  const [draggingOver, setDraggingOver] = useState(false)
  const [voiceListening, setVoiceListening] = useState(false)
  const [voiceInterim, setVoiceInterim] = useState('')
  const voiceSessionRef = useRef<VoiceSession | null>(null)
  const voiceAvailable = isVoiceSupported()

  useEffect(() => {
    let depth = 0
    const onEnter = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files') || e.dataTransfer?.types?.includes('text/plain')) {
        depth += 1
        setDraggingOver(true)
      }
    }
    const onLeave = () => {
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDraggingOver(false)
    }
    const onDropDone = () => {
      depth = 0
      setDraggingOver(false)
    }
    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('drop', onDropDone)
    return () => {
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('drop', onDropDone)
    }
  }, [])

  const toggleVoiceEdit = useCallback(() => {
    if (voiceListening) {
      voiceSessionRef.current?.stop()
      voiceSessionRef.current = null
      setVoiceListening(false)
      setVoiceInterim('')
      return
    }
    setVoiceListening(true)
    setVoiceInterim('Listening for tweak…')
    voiceSessionRef.current = startVoiceCapture({
      onInterim: (t) => setVoiceInterim(t),
      onFinal: (spoken) => {
        setVoiceListening(false)
        setVoiceInterim('')
        store.handlePaste({ text: spoken, at: Date.now(), source: 'voice', forceNew: false })
      },
      onEnd: () => {
        setVoiceListening(false)
        setVoiceInterim('')
        voiceSessionRef.current = null
      },
    })
  }, [voiceListening, store.handlePaste])

  const activeBench =
    store.benches.find((b) => b.id === store.focusedId) ?? store.benches[store.benches.length - 1] ?? null

  // Bind ClipboardSurface (document paste + #clip= hash + Tauri event)
  useEffect(() => {
    return surface.onClip((clip) => {
      store.handlePaste(clip)
    })
  }, [store.handlePaste])

  // Global keyboard command surface: ⌘ prewarm, ⌘⇧V new bench, ⌘Z undo, 1–5 switch, ↵ accept merge, Esc dismiss
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const inInput = Boolean(
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable),
      )

      if (e.key === 'Meta' || e.key === 'Control') {
        setMetaHeld(true)
        prewarmApi()
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v') {
        setVPressed(true)
        window.setTimeout(() => setVPressed(false), 220)
        // If Shift held, force a new bench on paste (read clipboard if browser allows)
        if (e.shiftKey && navigator.clipboard?.readText) {
          e.preventDefault()
          void navigator.clipboard.readText().then((text) => {
            if (text.trim()) {
              store.handlePaste({ text, at: Date.now(), source: 'paste', forceNew: true })
            }
          }).catch(() => {})
        }
        return
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey && !inInput) {
        e.preventDefault()
        store.undo()
        return
      }

      if (e.key === 'Escape') {
        if (store.proposal) {
          store.dismissProposal()
        } else if (sourceOpen) {
          setSourceOpen(false)
        } else {
          surface.dismiss()
        }
        return
      }

      if (e.key === 'Enter' && store.proposal && (!inInput || e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        store.acceptProposal()
        return
      }

      if (!inInput && !e.metaKey && !e.ctrlKey && !e.altKey && /^[1-5]$/.test(e.key)) {
        const idx = Number(e.key) - 1
        const hit = store.benches[idx]
        if (hit) store.setFocusedId(hit.id)
      }
    }

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Meta' || e.key === 'Control') setMetaHeld(false)
      if (e.key.toLowerCase() === 'v') setVPressed(false)
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [store.benches, store.proposal, store.acceptProposal, store.dismissProposal, store.undo, store.handlePaste, store.setFocusedId, sourceOpen])

  const handleCopyText = useCallback(
    (text: string, label?: string) => {
      void surface.write(text).then(() => {
        store.showToast(label ? `Copied · ${label}` : 'Copied to clipboard')
      })
    },
    [store.showToast],
  )

  const triggerShowcase = useCallback(
    (spec: ShowcaseSpec, forceNew = true) => {
      setVPressed(true)
      window.setTimeout(() => setVPressed(false), 180)
      store.handlePaste({
        text: spec.getPaste1(),
        at: Date.now(),
        source: 'showcase',
        forceNew,
      })
    },
    [store.handlePaste],
  )

  const triggerFollowUp = useCallback(
    (spec: ShowcaseSpec) => {
      store.handlePaste({
        text: spec.getPaste2(),
        at: Date.now(),
        source: 'showcase',
        forceNew: false,
      })
    },
    [store.handlePaste],
  )

  const proposalPairIds = store.proposal ? new Set([store.proposal.a, store.proposal.b]) : null
  const activeShowcase = activeBench ? detectShowcaseForBench(activeBench) : null

  return (
    <div className="min-h-dvh bg-[#0B0B0C] text-[#F2F2F0]">
      <MorphOverlay flash={store.morphFlash} />

      <AnimatePresence>
        {draggingOver && (
          <motion.div
            key="drop-halo"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.12 }}
            className="pointer-events-none fixed inset-3 z-50 flex items-center justify-center rounded-[10px] border-2 border-dashed border-[#FF4F00] bg-[#0B0B0C]/80 backdrop-blur-xs"
          >
            <div className="flex flex-col items-center gap-1 font-mono">
              <span className="text-[16px] font-semibold text-[#FF4F00]">DROP IMAGE OR TEXT</span>
              <span className="text-[11px] text-[#A1A1AA]">Screenshot, receipt, CSV, or text → live OpenUI bench</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {store.benches.length === 0 ? (
        <EmptyKeycap metaHeld={metaHeld} vPressed={vPressed} onTriggerShowcase={(s) => triggerShowcase(s, true)} />
      ) : (
        <main className="mx-auto max-w-[840px] px-4 pt-5 pb-16">
          {/* Ultra-minimal Tape header: no toolbar chrome, just ⌘V mark + 1-click showcase triggers */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 pl-5">
            <div className="flex items-center gap-2.5">
              <span className="font-mono text-[13px] font-semibold tracking-tight text-[#F2F2F0]">⌘V</span>
              <span className="font-mono text-[10.5px] text-[#525257]">
                paste anywhere to add or update · keys 1–{store.benches.length}
              </span>
            </div>
            <div className="flex items-center gap-1.5 font-mono text-[10px]">
              {SHOWCASES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => triggerShowcase(s, true)}
                  className="cursor-pointer rounded-[3px] border border-white/[0.08] bg-[#121214] px-2 py-1 text-[#A1A1AA] transition-colors hover:border-[#FF4F00]/70 hover:text-[#F2F2F0]"
                  title={s.hint}
                >
                  +{s.index} {s.label}
                </button>
              ))}
              <button
                type="button"
                onClick={store.clearAll}
                className="cursor-pointer rounded-[3px] px-1.5 py-1 text-[#525257] hover:text-[#F2F2F0]"
              >
                CLEAR
              </button>
            </div>
          </div>

          {/* The Tape: single column with reserved 20px left gutter for magnetic Haiku merge bracket */}
          <div className="relative flex flex-col gap-2 pl-5">
            {store.benches.map((bench) => {
              const isFocused = bench.id === activeBench?.id
              const isProposed = Boolean(proposalPairIds?.has(bench.id))
              const numLabel = String(bench.index).padStart(2, '0')

              if (!isFocused) {
                return (
                  <motion.div
                    key={bench.id}
                    layout="position"
                    className="relative"
                  >
                    {isProposed && (
                      <span
                        aria-hidden
                        className="pointer-events-none absolute top-0 -left-4 h-[calc(100%+8px)] w-3 border-t border-l border-[#FF4F00]"
                      />
                    )}
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => store.setFocusedId(bench.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          store.setFocusedId(bench.id)
                        }
                      }}
                      className={[
                        'group flex h-9 cursor-pointer items-center justify-between gap-3 rounded-[5px] border bg-[#101012] px-3 font-mono text-[12px] transition-colors hover:border-white/[0.18]',
                        isProposed ? 'border-[#FF4F00]/60' : 'border-white/[0.07]',
                      ].join(' ')}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className={isProposed ? 'text-[#FF4F00]' : 'text-[#525257]'}>{numLabel}</span>
                        <span className="truncate text-[#D4D4D8]">{bench.digest.gist}</span>
                        {bench.telemetry.secretsSealed > 0 && (
                          <span className="text-[10px] text-[#F5A623]">SEALED</span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-3">
                        <span className="text-[10.5px] text-[#525257] uppercase">{bench.digest.kind}</span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            store.closeBench(bench.id)
                          }}
                          aria-label={`Close bench ${numLabel}`}
                          className="cursor-pointer text-[#525257] opacity-0 transition-opacity group-hover:opacity-100 hover:text-[#F2F2F0]"
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  </motion.div>
                )
              }

              return (
                <motion.div
                  key={bench.id}
                  layout="position"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                  className="relative"
                >
                  {isProposed && (
                    <span
                      aria-hidden
                      className="pointer-events-none absolute top-0 -left-4 h-full w-3 border-b border-l border-[#FF4F00]"
                    />
                  )}

                  {/* One-line quiet source strip above the active bench */}
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-[5px] border border-white/[0.07] bg-[#0E0E10] px-3 py-1.5 font-mono text-[11px]">
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <span className="font-semibold text-[#FF4F00]">{numLabel}</span>
                      <span className="truncate text-[#8A8A8E]">{bench.rawPreview}</span>
                      {bench.phase === 'streaming' && (
                        <span className="shrink-0 text-[10px] text-[#FF4F00]">composing…</span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {voiceAvailable && (
                        <button
                          type="button"
                          onClick={toggleVoiceEdit}
                          title="Speak a follow-up edit (e.g. 'bill in USD and 10% off')"
                          className={[
                            'cursor-pointer rounded-[3px] border px-2 py-0.5 text-[10px] font-medium uppercase transition-colors',
                            voiceListening
                              ? 'border-[#FF4F00] bg-[#FF4F00] text-[#0B0B0C]'
                              : 'border-white/[0.12] bg-transparent text-[#A1A1AA] hover:border-[#FF4F00] hover:text-[#F2F2F0]',
                          ].join(' ')}
                        >
                          {voiceListening ? `● ${voiceInterim.slice(0, 22)}` : 'MIC TWEAK'}
                        </button>
                      )}
                      {activeShowcase && (
                        <button
                          type="button"
                          onClick={() => triggerFollowUp(activeShowcase)}
                          className="cursor-pointer rounded-[3px] border border-[#FF4F00]/50 bg-[#FF4F00]/[0.08] px-2 py-0.5 text-[10px] font-medium text-[#FF4F00] transition-colors hover:bg-[#FF4F00] hover:text-[#0B0B0C]"
                        >
                          {activeShowcase.followUpLabel}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => store.closeBench(bench.id)}
                        aria-label={`Close bench ${numLabel}`}
                        className="cursor-pointer px-1 text-[#525257] hover:text-[#F2F2F0]"
                      >
                        ×
                      </button>
                    </div>
                  </div>

                  <AnimatePresence mode="wait" initial={false}>
                    <motion.div
                      key={`${bench.id}:${bench.epoch}`}
                      initial={{ opacity: 0.6 }}
                      animate={{ opacity: 1 }}
                      transition={{ duration: 0.18 }}
                    >
                      <BenchView
                        bench={bench}
                        onCopyText={handleCopyText}
                        onDataArrived={store.recordDataLatency}
                        onRevertMerged={store.revertMergedOnError}
                      />
                    </motion.div>
                  </AnimatePresence>
                </motion.div>
              )
            })}
          </div>
        </main>
      )}

      <TelemetryStrip
        activeBench={activeBench}
        benches={store.benches}
        proposal={store.proposal}
        consolidatorStatus={store.consolidatorStatus}
        toast={store.toast}
        undoDepth={store.undoDepth}
        sourceOpen={sourceOpen}
        onToggleSource={() => setSourceOpen((v) => !v)}
        onAcceptProposal={store.acceptProposal}
        onDismissProposal={store.dismissProposal}
        onUndo={store.undo}
      />
    </div>
  )
}

export default App
