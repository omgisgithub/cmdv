import { AnimatePresence, motion } from 'motion/react'
import type { BenchRecord, ConsolidationProposal, LineOrigin } from '@/core/types'

interface TelemetryStripProps {
  activeBench: BenchRecord | null
  benches: BenchRecord[]
  proposal: ConsolidationProposal | null
  consolidatorStatus: 'idle' | 'armed' | 'flying' | 'holding' | 'cooldown'
  toast: string | null
  undoDepth: number
  sourceOpen: boolean
  onToggleSource: () => void
  onAcceptProposal: () => void
  onDismissProposal: () => void
  onUndo: () => void
}

const ORIGIN_COLOR: Record<LineOrigin, string> = {
  seed: 'text-[#7A7A80]',
  reflex: 'text-[#E4E4E7]',
  haiku: 'text-[#FF4F00]',
  merge: 'text-[#FF4F00]',
}

const ORIGIN_TAG: Record<LineOrigin, string> = {
  seed: 'SEED',
  reflex: 'RFLX',
  haiku: 'HAIK',
  merge: 'MRGE',
}

export function TelemetryStrip({
  activeBench,
  benches,
  proposal,
  consolidatorStatus,
  toast,
  undoDepth,
  sourceOpen,
  onToggleSource,
  onAcceptProposal,
  onDismissProposal,
  onUndo,
}: TelemetryStripProps) {
  const indexOf = (id: string | null) => {
    if (!id) return '??'
    const b = benches.find((x) => x.id === id)
    return b ? String(b.index).padStart(2, '0') : id
  }

  const t = activeBench?.telemetry

  return (
    <>
      <AnimatePresence>
        {sourceOpen && activeBench && (
          <motion.aside
            key="source-drawer"
            initial={{ y: '100%', opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: '100%', opacity: 0 }}
            transition={{ type: 'spring', stiffness: 420, damping: 38 }}
            className="fixed inset-x-0 bottom-7 z-40 max-h-[44vh] overflow-y-auto border-t border-white/[0.12] bg-[#0E0E10]/98 px-5 py-3.5 backdrop-blur-md cmdv-scroll"
          >
            <div className="mx-auto max-w-[840px]">
              <div className="mb-2.5 flex items-center justify-between font-mono text-[10.5px] text-[#7A7A80]">
                <div className="flex items-center gap-3">
                  <span className="text-[#F2F2F0]">OPENUI LANG · {activeBench.id} (rev {activeBench.rev})</span>
                  <span>SEED = local &lt;2ms</span>
                  <span className="text-[#E4E4E7]">RFLX = fast model</span>
                  <span className="text-[#FF4F00]">MRGE/HAIK = idle Haiku 5.5</span>
                </div>
                <button
                  type="button"
                  onClick={onToggleSource}
                  className="cursor-pointer uppercase hover:text-[#F2F2F0]"
                >
                  CLOSE [ESC]
                </button>
              </div>
              <div className="rounded-[4px] border border-white/[0.07] bg-[#09090B] p-3 font-mono text-[11.5px] leading-[1.6]">
                {activeBench.program.split('\n').map((line, i) => {
                  const id = line.match(/^\s*(\$?[A-Za-z_]\w*)\s*=/)?.[1]
                  const origin: LineOrigin = (id && activeBench.lineOrigins[id]) || 'seed'
                  return (
                    <div key={`${i}-${id ?? ''}`} className="flex gap-3">
                      <span className={`w-10 shrink-0 select-none text-[10px] ${ORIGIN_COLOR[origin]}`}>
                        {ORIGIN_TAG[origin]}
                      </span>
                      <code className={`break-all ${ORIGIN_COLOR[origin]}`}>{line}</code>
                    </div>
                  )
                })}
              </div>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>

      <footer className="fixed inset-x-0 bottom-0 z-50 flex h-7 items-center border-t border-white/[0.085] bg-[#0B0B0C]/95 px-4 font-mono text-[11px] backdrop-blur-sm">
        <div className="mx-auto flex w-full max-w-[840px] items-center justify-between gap-3">
          <AnimatePresence mode="wait" initial={false}>
            {proposal ? (
              <motion.div
                key={`whisper-${proposal.id}`}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.14 }}
                className="flex min-w-0 flex-1 items-center justify-between gap-3"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="text-[#FF4F00]">◆</span>
                  <span className="shrink-0 font-semibold text-[#F2F2F0]">
                    {indexOf(proposal.a)}+{indexOf(proposal.b)}
                  </span>
                  <span className="truncate text-[#A1A1AA]">
                    {proposal.why} — <strong className="font-medium text-[#F2F2F0]">{proposal.headline}</strong>
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={onAcceptProposal}
                    className="cursor-pointer rounded-[3px] bg-[#FF4F00] px-2 py-0.5 text-[10px] font-semibold tracking-[0.06em] text-[#0B0B0C] uppercase hover:bg-[#ff621f]"
                  >
                    {proposal.kind === 'update' ? 'FOLD IN ↵' : 'MERGE ↵'}
                  </button>
                  <button
                    type="button"
                    onClick={onDismissProposal}
                    className="cursor-pointer text-[10px] text-[#7A7A80] uppercase hover:text-[#F2F2F0]"
                  >
                    ESC
                  </button>
                </div>
              </motion.div>
            ) : toast ? (
              <motion.div
                key={`toast-${toast}`}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.12 }}
                className="flex min-w-0 flex-1 items-center gap-2 text-[#FF4F00]"
              >
                <span>●</span>
                <span className="truncate">{toast}</span>
              </motion.div>
            ) : t ? (
              <motion.div
                key="telemetry"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.12 }}
                className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden text-[#7A7A80] tabular-nums"
              >
                <button
                  type="button"
                  onClick={onToggleSource}
                  className="flex min-w-0 cursor-pointer items-center gap-2 truncate text-left transition-colors hover:text-[#F2F2F0]"
                  title="Inspect OpenUI Lang source"
                >
                  <span>seed {t.seedMs}ms</span>
                  <span>·</span>
                  <span>paint {t.paintMs}ms</span>
                  {t.dataMs !== null && (
                    <>
                      <span>·</span>
                      <span>data {t.dataMs}ms</span>
                    </>
                  )}
                  {t.composedMs !== null && (
                    <>
                      <span>·</span>
                      <span className="text-[#E4E4E7]">
                        {t.brain} {t.composedMs}ms
                      </span>
                    </>
                  )}
                  <span className="hidden sm:inline">·</span>
                  <span className="hidden sm:inline">
                    {t.statements} stmts (+{t.added} ~{t.updated} kept {t.kept})
                  </span>
                  {t.secretsSealed > 0 && (
                    <>
                      <span>·</span>
                      <span className="text-[#F5A623]">
                        {t.secretsSealed} sealed · 0 sent
                      </span>
                    </>
                  )}
                </button>
              </motion.div>
            ) : (
              <motion.div
                key="empty-strip"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="flex items-center gap-2 text-[#525257]"
              >
                <span>⌘V ready</span>
                <span>·</span>
                <span>0 secrets sent</span>
              </motion.div>
            )}
          </AnimatePresence>

          {!proposal && (
            <div className="flex shrink-0 items-center gap-3 text-[10px] text-[#7A7A80]">
              {consolidatorStatus === 'flying' && (
                <span className="text-[#FF4F00]">haiku linking…</span>
              )}
              {undoDepth > 0 && (
                <button
                  type="button"
                  onClick={onUndo}
                  className="cursor-pointer uppercase hover:text-[#F2F2F0]"
                >
                  ⌘Z UNDO
                </button>
              )}
              {activeBench && (
                <button
                  type="button"
                  onClick={onToggleSource}
                  className={[
                    'cursor-pointer uppercase transition-colors',
                    sourceOpen ? 'text-[#FF4F00]' : 'hover:text-[#F2F2F0]',
                  ].join(' ')}
                >
                  OPENUI
                </button>
              )}
            </div>
          )}
        </div>
      </footer>
    </>
  )
}
