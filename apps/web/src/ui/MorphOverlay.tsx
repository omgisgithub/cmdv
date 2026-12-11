import { AnimatePresence, motion } from 'motion/react'
import type { MorphFlash } from '@/store/useCmdvStore'

export function MorphOverlay({ flash }: { flash: MorphFlash | null }) {
  return (
    <AnimatePresence>
      {flash && (
        <motion.div
          key={flash.id}
          initial={{ opacity: 0.98, y: 18, scale: 1 }}
          animate={{ opacity: 0.95, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -14, scale: 0.98 }}
          transition={{ type: 'spring', stiffness: 420, damping: 32 }}
          className="pointer-events-none fixed inset-x-0 top-5 z-40 mx-auto max-w-[760px] px-4"
        >
          <div className="rounded-[6px] border border-[#FF4F00]/60 bg-[#121214]/95 px-4 py-2.5 backdrop-blur-sm">
            <div className="flex items-center justify-between gap-3">
              <p className="truncate font-mono text-[12px] text-[#E4E4E7]">{flash.rawPreview}</p>
              {flash.secretsCount > 0 && (
                <span className="shrink-0 font-mono text-[10px] tracking-[0.08em] text-[#F5A623] uppercase">
                  {flash.secretsCount} sealed · 0 sent
                </span>
              )}
            </div>
            {flash.spans.length > 0 && (
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10.5px]">
                {flash.spans.map((sp) => (
                  <span
                    key={sp.id}
                    className={
                      sp.kind === 'jwt' || sp.kind === 'secret'
                        ? 'border-b border-[#F5A623] pb-px text-[#F5A623]'
                        : 'border-b border-[#FF4F00] pb-px text-[#FF4F00]'
                    }
                  >
                    {sp.label} → {sp.tileHint}
                  </span>
                ))}
              </div>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
