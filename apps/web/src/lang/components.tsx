import { useEffect, useMemo, useState } from 'react'
import NumberFlow from '@number-flow/react'
import {
  action,
  defineAction,
  defineComponent,
  reactive,
  useStateField,
  useTriggerAction,
} from '@openuidev/react-lang'
import { z } from 'zod/v4'
import { vault } from '@/core/airlock'
import { useBenchRuntime } from './context'

export const CopyLocalAction = defineAction({
  name: 'CopyLocal',
  description: 'Rebuild a snippet from local clipId with a replacement secretRef from the browser Airlock vault and copy to clipboard (zero bytes sent to server)',
  params: z.object({
    clipId: z.string(),
    secretRef: z.string(),
  }),
})

export const CopyTextAction = defineAction({
  name: 'CopyText',
  description: 'Copy plain text directly to clipboard',
  params: z.object({
    text: z.string(),
  }),
})

// ---- 1. Bench (12-column grid) ------------------------------------------------------------------
export const BenchComp = defineComponent({
  name: 'Bench',
  description: '12-column root workbench grid holding Tile children',
  props: z.object({
    children: z.array(z.any()),
  }),
  component: ({ props, renderNode }) => (
    <div className="grid grid-cols-12 gap-3" data-cmdv-bench>
      {(props.children ?? []).map((child: unknown, idx: number) => {
        const isTile =
          Boolean(child) &&
          typeof child === 'object' &&
          (child as { typeName?: string }).typeName === 'Tile'
        return (
          <div key={idx} className={isTile ? 'contents' : 'col-span-12'}>
            {renderNode(child)}
          </div>
        )
      })}
    </div>
  ),
})

// ---- 2. Stack -----------------------------------------------------------------------------------
export const StackComp = defineComponent({
  name: 'Stack',
  description: 'Stack children vertically (default) or horizontally ("row")',
  props: z.object({
    children: z.array(z.any()),
    dir: z.enum(['col', 'row']).optional(),
  }),
  component: ({ props, renderNode }) => {
    const isRow = props.dir === 'row'
    return (
      <div className={isRow ? 'flex flex-wrap items-center gap-3' : 'flex flex-col gap-3'}>
        {(props.children ?? []).map((child: unknown, idx: number) => (
          <div key={idx} className={isRow ? 'min-w-0 flex-1' : 'w-full min-w-0'}>
            {renderNode(child)}
          </div>
        ))}
      </div>
    )
  },
})

// ---- 3. Tile (the ONLY surface) -----------------------------------------------------------------
const SPAN_CLASS: Record<number, string> = {
  3: 'col-span-12 md:col-span-3',
  4: 'col-span-12 md:col-span-4',
  5: 'col-span-12 md:col-span-5',
  6: 'col-span-12 md:col-span-6',
  7: 'col-span-12 md:col-span-7',
  8: 'col-span-12 md:col-span-8',
  9: 'col-span-12 md:col-span-9',
  12: 'col-span-12',
}

export const TileComp = defineComponent({
  name: 'Tile',
  description: 'Primary flat surface tile in the 12-column Bench. span is 4, 5, 6, 7, 8, or 12.',
  props: z.object({
    children: z.array(z.any()),
    label: z.string().optional(),
    span: z.number().optional(),
  }),
  component: ({ props, renderNode, statementId }) => {
    const { changedStatements } = useBenchRuntime()
    const isChanged = Boolean(statementId && changedStatements.has(statementId))
    const [flash, setFlash] = useState(isChanged)

    useEffect(() => {
      if (!isChanged) return
      setFlash(true)
      const t = window.setTimeout(() => setFlash(false), 750)
      return () => window.clearTimeout(t)
    }, [isChanged, statementId])

    const spanNum = typeof props.span === 'number' ? Math.min(12, Math.max(3, Math.round(props.span))) : 12
    const spanClass = SPAN_CLASS[spanNum] ?? 'col-span-12'

    return (
      <section
        data-cmdv-tile={statementId ?? ''}
        className={[
          spanClass,
          'relative flex min-w-0 flex-col justify-between gap-3 rounded-[6px] border bg-[#121214] p-4 transition-[border-color] duration-500',
          flash ? 'border-[#FF4F00]' : 'border-white/[0.085]',
        ].join(' ')}
      >
        {props.label && (
          <header className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10.5px] font-medium tracking-[0.12em] text-[#7A7A80] uppercase">
              {props.label}
            </span>
            {flash && (
              <span className="font-mono text-[9.5px] tracking-[0.1em] text-[#FF4F00] uppercase">
                updated
              </span>
            )}
          </header>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-2.5">
          {(props.children ?? []).map((child: unknown, idx: number) => (
            <div key={idx} className="min-w-0">
              {renderNode(child)}
            </div>
          ))}
        </div>
      </section>
    )
  },
})

// ---- 4. Text ------------------------------------------------------------------------------------
export const TextComp = defineComponent({
  name: 'Text',
  description: 'Formatted text: tone is "title" | "body" | "dim" | "alert" | "ok" | "accent"',
  props: z.object({
    value: z.any(),
    tone: z.enum(['title', 'body', 'dim', 'alert', 'ok', 'accent']).optional(),
  }),
  component: ({ props }) => {
    if (props.value === null || props.value === undefined || props.value === '') return null
    const str = String(props.value)
    const tone = props.tone ?? 'body'
    if (tone === 'title') {
      return <h2 className="text-[20px] leading-[1.2] font-semibold tracking-[-0.02em] text-[#F2F2F0]">{str}</h2>
    }
    if (tone === 'alert') {
      return (
        <div className="border-l-2 border-[#FF3B30] bg-[#FF3B30]/[0.07] px-2.5 py-1.5 font-mono text-[12px] leading-snug text-[#FF6961]">
          {str}
        </div>
      )
    }
    if (tone === 'ok') {
      return (
        <div className="border-l-2 border-[#2FD07A] bg-[#2FD07A]/[0.07] px-2.5 py-1.5 font-mono text-[12px] leading-snug text-[#5CE096]">
          {str}
        </div>
      )
    }
    if (tone === 'accent') {
      return <p className="font-mono text-[12px] font-medium text-[#FF4F00]">{str}</p>
    }
    if (tone === 'dim') {
      return <p className="font-mono text-[11.5px] leading-relaxed text-[#7A7A80]">{str}</p>
    }
    return <p className="text-[13.5px] leading-relaxed text-[#D4D4D8]">{str}</p>
  },
})

// ---- 5. Stat (Hero tabular number) --------------------------------------------------------------
export const StatComp = defineComponent({
  name: 'Stat',
  description: 'Hero tabular number readout with optional currency/unit prefix or suffix',
  props: z.object({
    label: z.string(),
    value: z.union([z.number(), z.string()]),
    unit: z.string().optional(),
  }),
  component: ({ props }) => {
    const numVal = typeof props.value === 'number' ? props.value : Number(props.value)
    const isNumeric = Number.isFinite(numVal)
    const unit = props.unit ?? ''
    const isPrefix = unit === '€' || unit === '$' || unit === '£'
    const hasCents = isNumeric && Math.abs(numVal % 1) > 0.001

    return (
      <div className="flex flex-col gap-1">
        <span className="font-mono text-[10.5px] tracking-[0.1em] text-[#7A7A80] uppercase">{props.label}</span>
        <div className="flex items-baseline gap-1 font-mono text-[44px] leading-none font-semibold tracking-[-0.03em] text-[#F2F2F0] tabular-nums sm:text-[52px]">
          {isNumeric ? (
            <NumberFlow
              value={numVal}
              prefix={isPrefix ? unit : undefined}
              suffix={!isPrefix && unit ? ` ${unit}` : undefined}
              format={{
                minimumFractionDigits: hasCents || isPrefix ? 2 : 0,
                maximumFractionDigits: 2,
              }}
            />
          ) : (
            <span>
              {isPrefix ? `${unit}${props.value}` : `${props.value}${unit ? ` ${unit}` : ''}`}
            </span>
          )}
        </div>
      </div>
    )
  },
})

// ---- 6. Source (Provenance card for live GitHub / URL fetches) ----------------------------------
export const SourceComp = defineComponent({
  name: 'Source',
  description: 'Fetched external source card (e.g. GitHub issue title, labels array, and URL)',
  props: z.object({
    kind: z.string(),
    title: z.string(),
    meta: z.union([z.array(z.string()), z.string()]).optional(),
    url: z.string().optional(),
  }),
  component: ({ props }) => {
    const tags = Array.isArray(props.meta)
      ? props.meta.filter(Boolean).slice(0, 4)
      : typeof props.meta === 'string' && props.meta
        ? [props.meta]
        : []
    const safeHref = props.url && /^https?:\/\//i.test(props.url) ? props.url : undefined

    return (
      <div className="flex items-start justify-between gap-3 rounded-[4px] border border-white/[0.07] bg-[#0D0D0F] px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="size-1.5 shrink-0 rounded-full bg-[#2FD07A]" aria-hidden />
            <span className="font-mono text-[10px] tracking-[0.1em] text-[#7A7A80] uppercase">{props.kind}</span>
            {tags.map((t) => (
              <span key={t} className="font-mono text-[10px] text-[#A1A1AA]">
                · {t}
              </span>
            ))}
          </div>
          <p className="mt-1 truncate text-[13px] font-medium text-[#E4E4E7]">{props.title}</p>
        </div>
        {safeHref && (
          <a
            href={safeHref}
            target="_blank"
            rel="noreferrer"
            className="shrink-0 font-mono text-[11px] text-[#7A7A80] transition-colors hover:text-[#FF4F00]"
          >
            OPEN ↗
          </a>
        )}
      </div>
    )
  },
})

// ---- 7 & 8. Table + Col -------------------------------------------------------------------------
export const ColComp = defineComponent({
  name: 'Col',
  description: 'Column definition for Table: key, label, fmt ("text" | "num" | "mono" | "color")',
  props: z.object({
    key: z.string(),
    label: z.string(),
    fmt: z.enum(['text', 'num', 'mono', 'color']).optional(),
  }),
  component: () => null,
})

interface ColDef {
  key: string
  label: string
  fmt?: string
}

function extractCols(rawCols: unknown): ColDef[] {
  if (!Array.isArray(rawCols)) return []
  const out: ColDef[] = []
  for (const item of rawCols) {
    if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>
      if (rec.type === 'element' && rec.props && typeof rec.props === 'object') {
        const p = rec.props as Record<string, unknown>
        if (typeof p.key === 'string') {
          out.push({
            key: p.key,
            label: typeof p.label === 'string' ? p.label : p.key,
            fmt: typeof p.fmt === 'string' ? p.fmt : undefined,
          })
        }
      } else if (typeof rec.key === 'string') {
        out.push({
          key: rec.key,
          label: typeof rec.label === 'string' ? rec.label : rec.key,
          fmt: typeof rec.fmt === 'string' ? rec.fmt : undefined,
        })
      }
    }
  }
  return out
}

export const TableComp = defineComponent({
  name: 'Table',
  description: 'Structured hairline table bound to Query("clip") or Query("jwt_decode") rows',
  props: z.object({
    rows: z.array(z.record(z.string(), z.any())),
    cols: z.array(z.any()),
  }),
  component: ({ props }) => {
    const rows = Array.isArray(props.rows) ? props.rows : []
    const cols = extractCols(props.cols)
    if (rows.length === 0) {
      return <div className="py-3 font-mono text-[11.5px] text-[#525257]">loading rows…</div>
    }
    const activeCols: ColDef[] =
      cols.length > 0
        ? cols
        : Object.keys(rows[0] ?? {}).map((k) => ({ key: k, label: k }))

    return (
      <div className="w-full overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-white/[0.08]">
              {activeCols.map((c) => (
                <th
                  key={c.key}
                  className={[
                    'pb-2 pr-3 font-mono text-[10px] font-medium tracking-[0.1em] text-[#7A7A80] uppercase',
                    c.fmt === 'num' ? 'text-right' : 'text-left',
                  ].join(' ')}
                >
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 20).map((row, ri) => (
              <tr key={ri} className="border-b border-white/[0.045] last:border-0">
                {activeCols.map((c) => {
                  const val = row?.[c.key]
                  const text = val === undefined || val === null ? '—' : String(val)
                  if (c.fmt === 'color') {
                    return (
                      <td key={c.key} className="py-2 pr-3 font-mono text-[12px] text-[#E4E4E7]">
                        <span className="inline-flex items-center gap-2">
                          <span
                            className="inline-block size-3 rounded-[2px] border border-white/20"
                            style={{ backgroundColor: text }}
                          />
                          {text}
                        </span>
                      </td>
                    )
                  }
                  return (
                    <td
                      key={c.key}
                      className={[
                        'py-2 pr-3 text-[12.5px]',
                        c.fmt === 'num'
                          ? 'text-right font-mono font-medium text-[#F2F2F0] tabular-nums'
                          : c.fmt === 'mono'
                            ? 'font-mono text-[11.5px] text-[#D4D4D8]'
                            : 'text-[#D4D4D8]',
                      ].join(' ')}
                    >
                      {text}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  },
})

// ---- 9. Bars ------------------------------------------------------------------------------------
export const BarsComp = defineComponent({
  name: 'Bars',
  description: 'Horizontal precision bar chart for comparing label/value pairs',
  props: z.object({
    labels: z.array(z.any()),
    values: z.array(z.any()),
    unit: z.string().optional(),
  }),
  component: ({ props }) => {
    const labels = Array.isArray(props.labels) ? props.labels.map(String) : []
    const values = Array.isArray(props.values) ? props.values.map((v) => Number(v) || 0) : []
    const max = Math.max(0.001, ...values)
    const unit = props.unit ?? ''

    if (labels.length === 0) return null

    return (
      <div className="flex flex-col gap-2">
        {labels.slice(0, 8).map((label, idx) => {
          const val = values[idx] ?? 0
          const pct = Math.min(100, Math.max(2, (val / max) * 100))
          const isMax = val === max && val > 0
          return (
            <div key={`${label}-${idx}`} className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between gap-2 text-[12px]">
                <span className="truncate text-[#D4D4D8]">{label}</span>
                <span className="shrink-0 font-mono text-[11.5px] text-[#F2F2F0] tabular-nums">
                  {val}
                  {unit}
                </span>
              </div>
              <div className="h-[3px] w-full bg-white/[0.06]">
                <div
                  className={isMax ? 'h-full bg-[#FF4F00] transition-all duration-300' : 'h-full bg-[#E4E4E7]/60 transition-all duration-300'}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          )
        })}
      </div>
    )
  },
})

// ---- 10. Code -----------------------------------------------------------------------------------
export const CodeComp = defineComponent({
  name: 'Code',
  description: 'Monospace code/HTTP/log block with 1-click copy',
  props: z.object({
    text: z.string(),
    lang: z.string().optional(),
  }),
  component: ({ props }) => {
    const { onCopyText } = useBenchRuntime()
    return (
      <div className="group relative rounded-[4px] border border-white/[0.07] bg-[#0B0B0D] p-3">
        <pre className="overflow-x-auto font-mono text-[12px] leading-relaxed text-[#E4E4E7] whitespace-pre-wrap break-all">
          {props.text}
        </pre>
        <button
          type="button"
          onClick={() => onCopyText(props.text, props.lang ?? 'snippet')}
          className="absolute top-2 right-2 rounded-[3px] border border-white/[0.1] bg-[#18181B] px-1.5 py-0.5 font-mono text-[9.5px] tracking-[0.08em] text-[#A1A1AA] uppercase opacity-0 transition-opacity group-hover:opacity-100 hover:border-[#FF4F00] hover:text-[#F2F2F0]"
        >
          COPY
        </button>
      </div>
    )
  },
})

// ---- 11. Clock (Live 1Hz Countdown / Count-up from ISO instant) ---------------------------------
function formatDelta(ms: number): string {
  const abs = Math.abs(ms)
  const totalSec = Math.floor(abs / 1000)
  const days = Math.floor(totalSec / 86400)
  const hours = Math.floor((totalSec % 86400) / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  if (days > 0) return `${days}d ${pad(hours)}h ${pad(mins)}m`
  return `${pad(hours)}:${pad(mins)}:${pad(secs)}`
}

export const ClockComp = defineComponent({
  name: 'Clock',
  description: 'Live 1Hz countdown (future) or overdue count-up (past) clock from an ISO timestamp',
  props: z.object({
    at: z.string().nullable().optional(),
    label: z.string().optional(),
  }),
  component: ({ props }) => {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
      const id = window.setInterval(() => setNow(Date.now()), 1000)
      return () => window.clearInterval(id)
    }, [])

    const targetMs = useMemo(() => {
      if (!props.at) return Number.NaN
      return Date.parse(props.at)
    }, [props.at])

    if (!Number.isFinite(targetMs)) {
      return <div className="font-mono text-[13px] text-[#525257]">—</div>
    }

    const diff = targetMs - now
    const expired = diff < 0
    const localStr = new Intl.DateTimeFormat(undefined, {
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(new Date(targetMs))

    return (
      <div className="flex flex-col gap-1.5">
        <div
          className={[
            'font-mono text-[32px] leading-none font-semibold tracking-[-0.03em] tabular-nums sm:text-[36px]',
            expired ? 'text-[#FF3B30]' : 'text-[#F2F2F0]',
          ].join(' ')}
        >
          {expired ? `-${formatDelta(diff)}` : formatDelta(diff)}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-[#7A7A80]">
          {props.label && <span className="text-[#A1A1AA]">{props.label}</span>}
          <span>→ {localStr}</span>
          {expired && <span className="text-[#FF3B30] uppercase">expired</span>}
        </div>
      </div>
    )
  },
})

// ---- 12. Timer (Superfocus-style anchor-preserved live focus timer) -----------------------------
function formatClockSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(h)}:${pad(m)}:${pad(r)}`
}

export const TimerComp = defineComponent({
  name: 'Timer',
  description: 'Live Superfocus work timer bound to $elapsed (sec), $running (bool), and $t0 (epoch anchor ms) so remounts/merges lose zero seconds',
  props: z.object({
    budgetSec: z.number(),
    elapsed: reactive(z.number()),
    running: reactive(z.boolean()),
    t0: reactive(z.number()).optional(),
  }),
  component: ({ props }) => {
    const elapsedField = useStateField('elapsed', props.elapsed)
    const runningField = useStateField('running', props.running)
    const t0Field = useStateField('t0', props.t0)

    const elapsed = typeof elapsedField.value === 'number' ? elapsedField.value : 0
    const running = Boolean(runningField.value)
    const t0 = typeof t0Field.value === 'number' ? t0Field.value : 0

    // Anchor-based tick so remounting on merge preserves exact elapsed seconds
    useEffect(() => {
      if (!running) return
      const anchor = t0 > 0 ? t0 : Date.now() - elapsed * 1000
      if (t0 === 0) t0Field.setValue(anchor)
      const tick = () => {
        const next = Math.max(0, Math.floor((Date.now() - anchor) / 1000))
        if (next !== elapsedField.value) {
          elapsedField.setValue(next)
        }
      }
      tick()
      const id = window.setInterval(tick, 1000)
      return () => window.clearInterval(id)
    }, [running, t0])

    const toggle = () => {
      if (running) {
        runningField.setValue(false)
        t0Field.setValue(0)
      } else {
        t0Field.setValue(Date.now() - elapsed * 1000)
        runningField.setValue(true)
      }
    }

    const reset = () => {
      runningField.setValue(false)
      t0Field.setValue(0)
      elapsedField.setValue(0)
    }

    const overBudget = props.budgetSec > 0 && elapsed > props.budgetSec

    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <span
            className={[
              'font-mono text-[34px] leading-none font-semibold tracking-[-0.03em] tabular-nums',
              overBudget ? 'text-[#FF3B30]' : running ? 'text-[#FF4F00]' : 'text-[#F2F2F0]',
            ].join(' ')}
          >
            {formatClockSec(elapsed)}
          </span>
          {running && (
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] tracking-[0.12em] text-[#FF4F00] uppercase">
              <span className="size-1.5 animate-pulse rounded-full bg-[#FF4F00]" />
              FOCUS
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggle}
            className={[
              'h-8 flex-1 cursor-pointer rounded-[4px] border font-mono text-[11px] font-semibold tracking-[0.1em] uppercase transition-colors',
              running
                ? 'border-[#FF4F00] bg-[#FF4F00] text-[#0B0B0C] hover:bg-[#ff621f]'
                : 'border-white/[0.14] bg-[#18181B] text-[#F2F2F0] hover:border-[#FF4F00] hover:text-[#FF4F00]',
            ].join(' ')}
          >
            {running ? 'Pause' : elapsed > 0 ? 'Resume' : 'Start Focus'}
          </button>
          {elapsed > 0 && (
            <button
              type="button"
              onClick={reset}
              className="h-8 cursor-pointer rounded-[4px] border border-white/[0.08] bg-transparent px-2.5 font-mono text-[10.5px] text-[#7A7A80] uppercase transition-colors hover:border-white/20 hover:text-[#F2F2F0]"
            >
              Reset
            </button>
          )}
        </div>
      </div>
    )
  },
})

// ---- 13. Meter ----------------------------------------------------------------------------------
export const MeterComp = defineComponent({
  name: 'Meter',
  description: 'Precision linear gauge meter showing value / max with optional label and unit',
  props: z.object({
    value: z.number(),
    max: z.number(),
    label: z.string().optional(),
    unit: z.string().optional(),
  }),
  component: ({ props }) => {
    const val = Number.isFinite(props.value) ? Math.max(0, props.value) : 0
    const max = Number.isFinite(props.max) && props.max > 0 ? props.max : 1
    const ratio = val / max
    const pct = Math.min(100, Math.round(ratio * 100))
    const unit = props.unit ?? ''
    const formattedVal = Math.round(val * 100) / 100

    const barColor =
      ratio >= 1 ? 'bg-[#FF3B30]' : ratio >= 0.75 ? 'bg-[#FF4F00]' : 'bg-[#F2F2F0]'

    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-2 font-mono text-[11px] tabular-nums">
          <span className="text-[#A1A1AA]">
            <strong className="font-semibold text-[#F2F2F0]">
              {formattedVal}
              {unit}
            </strong>{' '}
            {props.label ?? `/ ${max}${unit}`}
          </span>
          <span className={ratio >= 0.75 ? 'text-[#FF4F00]' : 'text-[#7A7A80]'}>{pct}%</span>
        </div>
        <div className="h-[6px] w-full overflow-hidden rounded-[2px] bg-white/[0.07]">
          <div
            className={`h-full transition-all duration-300 ${barColor}`}
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>
    )
  },
})

// ---- 14. Checklist ------------------------------------------------------------------------------
export const ChecklistComp = defineComponent({
  name: 'Checklist',
  description: 'Interactive task checklist bound to $done (array of completed item strings)',
  props: z.object({
    items: z.array(z.string()),
    done: reactive(z.array(z.string())),
  }),
  component: ({ props }) => {
    const doneField = useStateField('done', props.done)
    const doneList = Array.isArray(doneField.value) ? (doneField.value as string[]) : []
    const items = Array.isArray(props.items) ? props.items.filter(Boolean) : []

    const toggle = (item: string) => {
      if (doneList.includes(item)) {
        doneField.setValue(doneList.filter((d) => d !== item))
      } else {
        doneField.setValue([...doneList, item])
      }
    }

    return (
      <ul className="flex flex-col divide-y divide-white/[0.05]">
        {items.map((item) => {
          const checked = doneList.includes(item)
          return (
            <li key={item}>
              <button
                type="button"
                role="checkbox"
                aria-checked={checked}
                onClick={() => toggle(item)}
                className="group flex w-full cursor-pointer items-start gap-2.5 py-2 text-left transition-colors hover:text-white"
              >
                <span
                  aria-hidden
                  className={[
                    'mt-[2px] flex size-3.5 shrink-0 items-center justify-center rounded-[2px] border transition-colors',
                    checked
                      ? 'border-[#FF4F00] bg-[#FF4F00] text-[#0B0B0C]'
                      : 'border-white/[0.22] bg-transparent group-hover:border-[#FF4F00]',
                  ].join(' ')}
                >
                  {checked && (
                    <svg viewBox="0 0 12 12" className="size-2.5 stroke-current" fill="none" strokeWidth="2.2">
                      <path d="M2 6.5L4.8 9.2L10 3" />
                    </svg>
                  )}
                </span>
                <span
                  className={[
                    'text-[13px] leading-snug',
                    checked ? 'text-[#525257] line-through' : 'text-[#E4E4E7]',
                  ].join(' ')}
                >
                  {item}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    )
  },
})

// ---- 15. Slider (Teenage Engineering precision fader) -------------------------------------------
export const SliderComp = defineComponent({
  name: 'Slider',
  description: 'Precision numeric slider bound to a $variable',
  props: z.object({
    label: z.string(),
    value: reactive(z.number()),
    min: z.number(),
    max: z.number(),
    step: z.number().optional(),
    unit: z.string().optional(),
  }),
  component: ({ props }) => {
    const field = useStateField('value', props.value)
    const val = typeof field.value === 'number' && Number.isFinite(field.value) ? field.value : props.min
    const step = props.step ?? 1
    const unit = props.unit ?? ''

    return (
      <label className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-2 font-mono">
          <span className="text-[11px] tracking-[0.06em] text-[#A1A1AA] uppercase">{props.label}</span>
          <span className="text-[14px] font-semibold text-[#F2F2F0] tabular-nums">
            {val}
            {unit ? ` ${unit}` : ''}
          </span>
        </div>
        <input
          type="range"
          min={props.min}
          max={props.max}
          step={step}
          value={val}
          onChange={(e) => field.setValue(Number(e.target.value))}
          className="cmdv-slider w-full cursor-pointer"
        />
      </label>
    )
  },
})

// ---- 16. Button ---------------------------------------------------------------------------------
export const ButtonComp = defineComponent({
  name: 'Button',
  description: 'Tactile action button wired to @CopyLocal, @CopyText, @OpenUrl, @Set, or @Reset',
  props: z.object({
    label: z.string(),
    action: z.union([CopyLocalAction.ref, CopyTextAction.ref, action()]).optional(),
    tone: z.enum(['primary', 'default', 'ghost']).optional(),
  }),
  component: ({ props }) => {
    const trigger = useTriggerAction()
    const [copied, setCopied] = useState(false)
    const tone = props.tone ?? 'primary'

    const handleClick = () => {
      void trigger(props.label, undefined, props.action as never)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1200)
    }

    return (
      <button
        type="button"
        onClick={handleClick}
        className={[
          'h-9 w-full cursor-pointer rounded-[4px] border px-3 font-mono text-[11px] font-semibold tracking-[0.08em] uppercase transition-colors',
          tone === 'primary'
            ? 'border-[#FF4F00] bg-[#FF4F00] text-[#0B0B0C] hover:bg-[#ff621f]'
            : tone === 'ghost'
              ? 'border-white/[0.08] bg-transparent text-[#A1A1AA] hover:border-white/20 hover:text-[#F2F2F0]'
              : 'border-white/[0.14] bg-[#18181B] text-[#F2F2F0] hover:border-[#FF4F00]',
        ].join(' ')}
      >
        {copied ? 'DONE ✓' : props.label}
      </button>
    )
  },
})

// ---- 17. Secret (Airlock sealed tile widget) ----------------------------------------------------
export const SecretComp = defineComponent({
  name: 'Secret',
  description: 'Airlock sealed secret badge referencing a local-only vault ref (never transmitted to LLM)',
  props: z.object({
    ref: z.string(),
    label: z.string().optional(),
  }),
  component: ({ props }) => {
    const { clipIds } = useBenchRuntime()
    const [peek, setPeek] = useState(false)
    const entry = vault.getSecret(props.ref)
    const allowed = entry && clipIds.includes(entry.clipId)
    const masked =
      allowed && entry.value.length > 14
        ? `${entry.value.slice(0, 8)}••••••••${entry.value.slice(-4)}`
        : '••••••••••••'

    return (
      <div className="flex flex-col gap-2 rounded-[4px] border border-[#F5A623]/40 bg-[#F5A623]/[0.06] p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold tracking-[0.1em] text-[#F5A623] uppercase">
            <span className="size-1.5 rounded-full bg-[#F5A623]" />
            SEALED · {props.ref}
          </span>
          {allowed && (
            <button
              type="button"
              onClick={() => setPeek((v) => !v)}
              className="cursor-pointer font-mono text-[10px] tracking-[0.08em] text-[#A1A1AA] uppercase hover:text-[#F2F2F0]"
            >
              {peek ? 'HIDE' : 'PEEK'}
            </button>
          )}
        </div>
        <div className="font-mono text-[12px] text-[#F2F2F0]">{props.label ?? entry?.label ?? 'Credential'}</div>
        <code className="break-all font-mono text-[11px] text-[#A1A1AA]">
          {peek && allowed ? entry.value : masked}
        </code>
        <span className="font-mono text-[10px] text-[#7A7A80]">0 bytes sent to model · local vault only</span>
      </div>
    )
  },
})

// ---- 18. Photo (Local vault image preview for dropped screenshots & receipts) -------------------
export const PhotoComp = defineComponent({
  name: 'Photo',
  description: 'Displays a dropped or pasted screenshot/photo directly from local vault by clipId',
  props: z.object({
    clipId: z.string(),
    caption: z.string().optional(),
  }),
  component: ({ props }) => {
    const { clipIds } = useBenchRuntime()
    const clip = vault.getClip(props.clipId)
    const allowed = Boolean(clip?.imageDataUrl && clipIds.includes(props.clipId))
    if (!allowed || !clip?.imageDataUrl) {
      return <div className="rounded-[4px] border border-white/[0.07] bg-[#0B0B0D] p-4 font-mono text-[11px] text-[#525257]">image preview</div>
    }
    return (
      <figure className="flex flex-col gap-1.5">
        <div className="overflow-hidden rounded-[4px] border border-white/[0.08] bg-[#09090B]">
          <img
            src={clip.imageDataUrl}
            alt={props.caption ?? clip.imageFileName ?? 'Dropped image'}
            className="max-h-[240px] w-full object-contain"
          />
        </div>
        {(props.caption || clip.imageFileName) && (
          <figcaption className="font-mono text-[10.5px] text-[#7A7A80]">
            {props.caption ?? clip.imageFileName}
          </figcaption>
        )}
      </figure>
    )
  },
})

export const cmdvComponents = [
  BenchComp,
  StackComp,
  TileComp,
  TextComp,
  StatComp,
  SourceComp,
  TableComp,
  ColComp,
  BarsComp,
  CodeComp,
  ClockComp,
  TimerComp,
  MeterComp,
  ChecklistComp,
  SliderComp,
  ButtonComp,
  SecretComp,
  PhotoComp,
]
