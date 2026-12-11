import { motion } from 'motion/react'
import { SHOWCASES, type ShowcaseSpec } from '@/brain/showcases'

interface EmptyKeycapProps {
  metaHeld: boolean
  vPressed: boolean
  onTriggerShowcase: (spec: ShowcaseSpec) => void
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)

export function EmptyKeycap({ metaHeld, vPressed, onTriggerShowcase }: EmptyKeycapProps) {
  const depth = vPressed ? 5 : metaHeld ? 2 : 0
  const shadow = vPressed
    ? '0 1px 0 #050506'
    : metaHeld
      ? '0 4px 0 #050506'
      : '0 6px 0 #050506'

  return (
    <div className="flex min-h-[calc(100dvh-28px)] flex-col items-center justify-center px-6 py-12 select-none">
      <div className="flex flex-col items-center gap-6">
        <motion.div
          animate={{ y: depth }}
          transition={{ type: 'spring', stiffness: 600, damping: 32 }}
          style={{ boxShadow: shadow }}
          className={[
            'flex h-[120px] min-w-[168px] items-center justify-center rounded-[10px] border bg-[#141417] px-8 transition-colors duration-150',
            vPressed
              ? 'border-[#FF4F00] text-[#FF4F00]'
              : metaHeld
                ? 'border-[#FF4F00]/70 text-[#F2F2F0]'
                : 'border-white/[0.14] text-[#F2F2F0]',
          ].join(' ')}
        >
          <span className="font-mono text-[42px] leading-none font-semibold tracking-[-0.04em]">
            {isMac ? '⌘V' : 'Ctrl+V'}
          </span>
        </motion.div>

        <div className="flex flex-col items-center gap-1.5 text-center">
          <h1 className="text-[18px] font-medium tracking-[-0.015em] text-[#F2F2F0]">Paste anything.</h1>
          <p className="font-mono text-[11.5px] text-[#7A7A80]">
            No prompt box · 16ms local seed · Secrets never leave browser
          </p>
        </div>
      </div>

      <div className="mt-14 w-full max-w-[660px] border-t border-white/[0.07] pt-5">
        <div className="mb-3 flex items-center justify-between">
          <span className="font-mono text-[10px] tracking-[0.14em] text-[#525257] uppercase">
            Or simulate a paste
          </span>
          <span className="font-mono text-[10px] text-[#525257]">
            Try 01 then 02 to watch Idle Haiku link them
          </span>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {SHOWCASES.map((spec) => (
            <button
              key={spec.id}
              type="button"
              onClick={() => onTriggerShowcase(spec)}
              className="group flex cursor-pointer flex-col items-start gap-1 rounded-[5px] border border-white/[0.08] bg-[#101012] px-3.5 py-2.5 text-left transition-colors hover:border-[#FF4F00]/70 hover:bg-[#141417]"
            >
              <div className="flex w-full items-center justify-between font-mono text-[10.5px]">
                <span className="text-[#FF4F00]">{spec.index}</span>
                <span className="text-[#525257] transition-colors group-hover:text-[#F2F2F0]">⌘V ↵</span>
              </div>
              <span className="font-mono text-[12px] font-semibold text-[#E4E4E7]">{spec.label}</span>
              <span className="text-[11.5px] leading-snug text-[#7A7A80]">{spec.hint}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
