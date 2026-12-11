import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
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
import { bestTextOn, contrastGrade, normalizeHex } from '@/core/color'
import { INK_VAR } from '@/core/facts'
import { surface } from '@/surface'
import { HeroContext, LeadContext, TileContext, useBenchRuntime, useIsHero, useIsLead, useTile, type TileContextValue } from './context'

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

// ---- shared pieces ------------------------------------------------------------------------------
interface NodeLike {
  typeName?: string
  statementId?: string
  props?: Record<string, unknown>
}

function asNode(value: unknown): NodeLike | null {
  return value && typeof value === 'object' ? (value as NodeLike) : null
}

function present(value: unknown): boolean {
  return value !== null && value !== undefined && value !== false && value !== ''
}

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

/** Components that own the big value of a tile. A tile shows one of them large; the first wins. */
const HERO_TYPES = new Set(['Clock', 'Timer', 'Stat', 'Source', 'Secret'])

/** Text tones that state a conclusion. */
const LEAD_TONES = new Set(['title', 'alert', 'ok'])

/** Rough width of a string in em of the condensed display cut, to fit a big value into its column. */
function emOf(text: string): number {
  let w = 0
  for (const ch of text) {
    if (ch >= '0' && ch <= '9') w += 0.47
    else if (ch === ' ') w += 0.2
    else if (".,:;'’|!".includes(ch)) w += 0.2
    else if ('/-–()'.includes(ch)) w += 0.32
    else if ('mwMW€#@%&'.includes(ch)) w += 0.64
    else if (ch >= 'A' && ch <= 'Z') w += 0.55
    else if ('iljtfr'.includes(ch)) w += 0.31
    else w += 0.47
  }
  return w
}

/** Width of a small unit ("d", "h", "€") set next to a big number, in em of the big number. */
function unitEm(unit: string, last = false): number {
  return (emOf(unit) + (last ? 0.07 : 0.43)) * 0.42
}

const two = (n: number): string => String(n).padStart(2, '0')

/**
 * The big value of a tile. When the tile was built from a pasted fact, the fact's ink sits behind it.
 * The size follows the column: 96px when it fits, smaller when the value is long.
 */
function BigValue({
  em,
  children,
  className,
  label,
  ink,
}: {
  em: number
  children: ReactNode
  className?: string
  label?: string
  /** Overrides the tile's ink. A secret is always on black. */
  ink?: string
}) {
  const tile = useTile()
  const hero = useIsHero()
  const lead = useIsLead()
  const c = ink ?? (hero && tile.ink ? INK_VAR[tile.ink] : undefined)
  const size = hero
    ? `min(${lead ? 96 : 52}px, calc((100cqi - 30px) / ${Math.max(1.3, em).toFixed(2)}))`
    : '40px'
  const style = { fontSize: size, '--c': c } as CSSProperties
  return (
    <div className={cx('val', !hero && 'small', className)} style={style} aria-label={label}>
      {c && <i className="ink" key={tile.swipeKey} aria-hidden />}
      {children}
    </div>
  )
}

/** Puts a tile's single control or counter at the right end of its heading row. */
function InHead({ children }: { children: ReactNode }) {
  const tile = useTile()
  if (!tile.inTile) return <div className="actions">{children}</div>
  return tile.slot ? createPortal(children, tile.slot) : null
}

function CheckGlyph() {
  return (
    <svg viewBox="0 0 14 14" fill="none" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M2.5 7.6l3 3 6-7.2" />
    </svg>
  )
}

// ---- 1. Bench (three columns on a 12-track grid) ------------------------------------------------
interface BenchItem {
  child: unknown
  idx: number
  id: string
  isTile: boolean
  hero: boolean
  picture: boolean
  /** Holds what the user does next: a checklist or the screen's one button. */
  acts: boolean
  hint: number
}

/** A tile with nothing in it but places kept for a model's answer. */
function onlyWaiting(kids: unknown[]): boolean {
  return kids.length > 0 && kids.every((k) => {
    const node = asNode(k)
    return node?.typeName === 'Text' && node.props?.tone === 'pending'
  })
}

export const BenchComp = defineComponent({
  name: 'Bench',
  description: '12-column root workbench grid holding Tile children',
  props: z.object({
    children: z.array(z.any()),
  }),
  component: ({ props, renderNode }) => {
    const { tip, streaming } = useBenchRuntime()

    // A bench is tiles. A sentence left loose between them has no heading and no place: it is not drawn.
    // A place kept for a model's answer goes once the model has answered without filling it.
    const items: BenchItem[] = []
    ;(props.children ?? []).forEach((child: unknown, idx: number) => {
      const node = asNode(child)
      if (!present(child) || node?.typeName === 'Text') return
      const isTile = node?.typeName === 'Tile'
      const kids = isTile && Array.isArray(node?.props?.children) ? (node.props.children as unknown[]).filter(present) : []
      if (isTile && !streaming && onlyWaiting(kids)) return
      const kinds = kids.map((k) => asNode(k)?.typeName ?? '')
      items.push({
        child,
        idx,
        id: node?.statementId ?? '',
        isTile,
        hero: kinds.some((k) => HERO_TYPES.has(k)),
        picture: kinds.includes('Photo') || kinds.includes('Swatches'),
        acts: kinds.includes('Checklist') || kids.some((k) => asNode(k)?.typeName === 'Button' && (asNode(k)?.props?.tone ?? 'primary') === 'primary'),
        hint: typeof node?.props?.span === 'number' ? (node.props.span as number) : 12,
      })
    })

    // Tiles stand in the order the bench lists them, which is the order they are read in, and they keep it
    // when a model fills them in. A dropped photo or a pasted palette is the paste itself: it comes first.
    const ordered = [...items].sort((a, b) => Number(b.picture) - Number(a.picture) || a.idx - b.idx)
    // One value on the screen is large: the first one. The others are smaller, so the eye has one place to start.
    const lead = ordered[0]?.isTile && (ordered[0].hero || ordered[0].picture) ? ordered[0] : undefined
    const spanOf = (it: BenchItem): number => (!it.isTile ? 12 : it.hint <= 5 ? 4 : it.hint <= 8 ? 8 : 12)
    // The wide tile to act on runs down two rows, so the small tiles stack beside it and stay where they are
    // when a model's reply makes it taller.
    const narrow = ordered.filter((it) => it.isTile && spanOf(it) === 4).length
    const tall = narrow >= 2 ? ordered.find((it) => it.acts && spanOf(it) === 8) : undefined

    // The suggestion sits at the end of the first row.
    let used = 0
    let tipAt = ordered.length
    for (let i = 0; i < ordered.length; i += 1) {
      used += spanOf(ordered[i])
      if (used >= 8) {
        tipAt = i + 1
        break
      }
    }

    const cell = (it: BenchItem) => (
      <div key={it.id || `i${it.idx}`} className={cx('cell', it === tall && 'tall')} style={{ '--span': spanOf(it) } as CSSProperties}>
        <LeadContext.Provider value={it === lead}>{renderNode(it.child)}</LeadContext.Provider>
      </div>
    )

    return (
      <div className="cols" data-cmdv-bench>
        {ordered.slice(0, tipAt).map(cell)}
        {tip ? (
          <div key="tip" className="cell tip-cell">
            {tip}
          </div>
        ) : null}
        {ordered.slice(tipAt).map(cell)}
      </div>
    )
  },
})

// ---- 2. Stack -----------------------------------------------------------------------------------
export const StackComp = defineComponent({
  name: 'Stack',
  description: 'Stack children vertically (default) or horizontally ("row")',
  props: z.object({
    children: z.array(z.any()),
    dir: z.enum(['col', 'row']).optional(),
  }),
  component: ({ props, renderNode }) => (
    <div className={props.dir === 'row' ? 'stack row' : 'stack'}>
      {(props.children ?? []).map((child: unknown, idx: number) => (
        <div key={idx} style={{ minWidth: 0 }}>
          {renderNode(child)}
        </div>
      ))}
    </div>
  ),
})

// ---- 3. Tile (the ONLY surface) -----------------------------------------------------------------
function sentenceCase(label: string): string {
  const first = label.charAt(0)
  return first && first === first.toLowerCase() && first !== first.toUpperCase() ? first.toUpperCase() + label.slice(1) : label
}

export const TileComp = defineComponent({
  name: 'Tile',
  description: 'Primary flat surface tile in the 12-column Bench. span is 4 (one column), 8, or 12.',
  props: z.object({
    children: z.array(z.any()),
    label: z.string().optional(),
    span: z.number().optional(),
  }),
  component: ({ props, renderNode, statementId }) => {
    const rt = useBenchRuntime()
    const lead = useIsLead()
    const [slot, setSlot] = useState<HTMLElement | null>(null)
    const link = statementId ? rt.links.get(statementId) : undefined

    const kids = (props.children ?? []).filter(present) as unknown[]
    const kinds = kids.map((k) => asNode(k)?.typeName ?? '')
    const bigIdx = kinds.findIndex((k) => HERO_TYPES.has(k))
    // A tile that opens with a verdict and only then gives a time is a statement:
    // the sentence leads and the time stays one line under it.
    const says =
      !link &&
      bigIdx > 0 &&
      kinds[bigIdx] === 'Clock' &&
      kids.slice(0, bigIdx).some((k) => {
        const node = asNode(k)
        return node?.typeName === 'Text' && LEAD_TONES.has(String(node.props?.tone ?? ''))
      })
    const heroIdx = says ? -1 : bigIdx
    const picture = kinds.includes('Swatches')
    const acts = kinds.includes('Checklist') || kids.some((k) => asNode(k)?.typeName === 'Button' && (asNode(k)?.props?.tone ?? 'primary') === 'primary')
    const hasSource = kinds.includes('Source')
    const label = sentenceCase(props.label ?? '')

    // The ink behind a value is drawn again each time a paste changes this tile.
    const changed = Boolean(statementId && rt.changedStatements.has(statementId))
    const lastChange = useRef('first')
    if (changed) lastChange.current = rt.swipeKey
    const swipeKey = lastChange.current

    const ink = link?.ink ?? null
    const factText = link?.text ?? ''
    const ctx = useMemo<TileContextValue>(
      () => ({ inTile: true, ink, factText, label, slot, hasSource, swipeKey }),
      [ink, factText, label, slot, hasSource, swipeKey],
    )

    // The big value leads; what explains it follows.
    const order = kids.map((_, i) => i)
    if (heroIdx > 0) {
      order.splice(heroIdx, 1)
      order.unshift(heroIdx)
    }

    return (
      <section
        className={cx('tile rise', lead && 'lead', !link && bigIdx < 0 && !picture && !acts && 'more', says && 'says')}
        data-cmdv-tile={statementId ?? ''}
        data-fact={link ? statementId : undefined}
      >
        {changed && <i className="flash-line" key={swipeKey} aria-hidden />}
        <div className="head">
          <h2 className="label">{label}</h2>
          <span className="head-slot" ref={setSlot} />
        </div>
        <TileContext.Provider value={ctx}>
          {order.map((i) => (
            <div key={i} className={cx('item', i === heroIdx && 'is-hero')}>
              <HeroContext.Provider value={i === heroIdx}>{renderNode(kids[i])}</HeroContext.Provider>
            </div>
          ))}
        </TileContext.Provider>
      </section>
    )
  },
})

// ---- 4. Text ------------------------------------------------------------------------------------
export const TextComp = defineComponent({
  name: 'Text',
  description: 'Formatted text: tone is "title" | "body" | "dim" | "alert" | "ok" | "accent" | "quote" (a text to send, set apart)',
  props: z.object({
    value: z.any(),
    tone: z.enum(['title', 'body', 'dim', 'alert', 'ok', 'accent', 'quote', 'pending']).optional(),
  }),
  component: ({ props }) => {
    const tile = useTile()
    const { streaming } = useBenchRuntime()
    // A place kept for what a model is writing, the size of what it will write, so nothing moves when it lands.
    if (props.tone === 'pending') {
      if (!streaming) return null
      return (
        <div className="t-pending" role="status" aria-label={String(props.value || 'A model is writing this')}>
          <span>{String(props.value || '')}</span>
          <i />
          <i />
        </div>
      )
    }
    if (props.value === null || props.value === undefined || props.value === '') return null
    const str = String(props.value)
    const tone = props.tone ?? 'body'
    if (tone === 'title') {
      // A reference card in the same tile already carries the title.
      if (tile.hasSource) return null
      return <p className="t-title">{str}</p>
    }
    if (tone === 'alert') {
      return (
        <p className="t-flag">
          <span className="k" aria-hidden>
            !
          </span>
          <span>{str}</span>
        </p>
      )
    }
    if (tone === 'ok') {
      return (
        <p className="t-flag">
          <span className="k" aria-hidden>
            ✓
          </span>
          <span>{str}</span>
        </p>
      )
    }
    if (tone === 'quote') return <p className="t-quote">{str}</p>
    if (tone === 'accent') return <p className="t-accent">{str}</p>
    if (tone === 'dim') return <p className="t-dim">{str}</p>
    return <p className="t-body">{str}</p>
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
    const tile = useTile()
    // While live data is still arriving the value can be missing.
    const raw: unknown = props.value
    const numVal = typeof raw === 'number' ? raw : Number(raw)
    const isNumeric =
      typeof raw === 'number' ? Number.isFinite(numVal) : typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(numVal)
    const unit = props.unit ?? ''
    const isPrefix = unit === '€' || unit === '$' || unit === '£'
    const hasCents = isNumeric && Math.abs(numVal % 1) > 0.001
    const format = {
      minimumFractionDigits: hasCents || isPrefix ? 2 : 0,
      maximumFractionDigits: 2,
    }
    const shown = isNumeric ? new Intl.NumberFormat('en-US', format).format(numVal) : raw === null || raw === undefined ? '' : String(raw)
    const em = emOf(shown) + (unit ? unitEm(unit, !isPrefix) : 0)
    const label = typeof props.label === 'string' ? props.label : ''
    const ownLabel = label && label.toLowerCase() !== tile.label.toLowerCase() ? label : ''

    return (
      <>
        <BigValue em={em} label={`${label}: ${isPrefix ? unit : ''}${shown}${!isPrefix && unit ? ` ${unit}` : ''}`}>
          {isPrefix && <span className="u pre">{unit}</span>}
          <span className="n">{isNumeric ? <NumberFlow value={numVal} locales="en-US" format={format} /> : shown}</span>
          {!isPrefix && unit && <span className="u">{unit}</span>}
        </BigValue>
        {ownLabel && <p className="meta">{ownLabel}</p>}
      </>
    )
  },
})

// ---- 6. Source (Reference card for a fetched issue or link) -------------------------------------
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
    const hero = useIsHero()
    const tags = Array.isArray(props.meta)
      ? props.meta.filter(Boolean).slice(0, 4)
      : typeof props.meta === 'string' && props.meta
        ? [props.meta]
        : []
    const href = props.url && /^https?:\/\//i.test(props.url) ? props.url : undefined
    // While live data is still arriving the title can be missing.
    const rawTitle = typeof props.title === 'string' ? props.title : ''
    const num = href?.match(/\/(?:issues|pull)\/(\d+)/)?.[1] ?? rawTitle.match(/^#(\d+)\b/)?.[1]
    const repo = href?.match(/github\.com\/([^/]+\/[^/?#]+)/i)?.[1]
    // Until the issue is fetched the title is only its number: the big value already says that.
    const title = /^#\d+$/.test(rawTitle.trim()) ? '' : rawTitle
    const meta = [tags.join(', '), repo ? `in ${repo}` : ''].filter(Boolean).join(' ')
    const link = href ? (
      <a className="link below" href={href} target="_blank" rel="noreferrer">
        {repo ? 'Open on GitHub' : props.kind === 'map' ? 'Open the map' : 'Open the link'}
      </a>
    ) : null

    if (!hero) {
      return (
        <div className="ref-compact">
          <p className="t">{[num ? `#${num}` : '', title].filter(Boolean).join(' ') || props.kind}</p>
          {meta && <p className="meta" style={{ marginTop: 4 }}>{meta}</p>}
          {link}
        </div>
      )
    }

    return (
      <>
        {num ? (
          <BigValue em={emOf(`#${num}`)} label={`${props.kind} #${num}`}>
            <span className="n">#{num}</span>
          </BigValue>
        ) : null}
        {title && <p className="sub title" style={num ? undefined : { marginTop: 0 }}>{title}</p>}
        {meta && <p className="meta">{meta}</p>}
        {link}
      </>
    )
  },
})

// ---- 7 & 8. Table + Col -------------------------------------------------------------------------
export const ColComp = defineComponent({
  name: 'Col',
  description: 'Column definition for Table: key, label, fmt ("text" | "num" | "mono" | "color" | "money", or a currency sign "€" | "$" | "£" for money in that currency)',
  props: z.object({
    key: z.string(),
    label: z.string(),
    fmt: z.enum(['text', 'num', 'mono', 'color', 'money', '€', '$', '£']).optional(),
  }),
  component: () => null,
})

interface ColDef {
  key: string
  label: string
  fmt?: string
}

const CURRENCY_SIGN_RE = /^[€$£]$/

/** "€1,800.00": an amount with its sign in front and the thousands apart. */
function moneyText(value: number, sign: string, decimals = 2): string {
  const text = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: 2 })
  return `${value < 0 ? '-' : ''}${sign}${text}`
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

const isMoneyFmt = (fmt?: string) => fmt === 'money' || CURRENCY_SIGN_RE.test(fmt ?? '')
const isNumFmt = (fmt?: string) => fmt === 'num' || isMoneyFmt(fmt)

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
      return <p className="t-dim">Reading the rows…</p>
    }
    const activeCols: ColDef[] =
      cols.length > 0
        ? cols
        : Object.keys(rows[0] ?? {}).map((k) => ({ key: k, label: k }))

    return (
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              {activeCols.map((c) => (
                <th key={c.key} className={isNumFmt(c.fmt) ? 'num' : undefined}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 20).map((row, ri) => (
              <tr key={ri}>
                {activeCols.map((c) => {
                  const val = row?.[c.key]
                  const text = val === undefined || val === null ? '' : String(val)
                  if (c.fmt === 'color') {
                    return (
                      <td key={c.key} className="mono">
                        <span className="swatch" style={{ backgroundColor: text }} />
                        {text}
                      </td>
                    )
                  }
                  if (isMoneyFmt(c.fmt) && typeof val === 'number' && Number.isFinite(val)) {
                    return (
                      <td key={c.key} className="num">
                        {moneyText(val, CURRENCY_SIGN_RE.test(c.fmt ?? '') ? (c.fmt as string) : '')}
                      </td>
                    )
                  }
                  return (
                    <td key={c.key} className={isNumFmt(c.fmt) ? 'num' : c.fmt === 'mono' ? 'mono' : undefined}>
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
    const tile = useTile()
    const labels = Array.isArray(props.labels) ? props.labels.map(String) : []
    const values = Array.isArray(props.values) ? props.values.map((v) => Number(v) || 0) : []
    const unit = props.unit ?? ''

    // Rows that share a label are one bar: five timesheet rows on three projects are three bars.
    const sums = new Map<string, number>()
    labels.forEach((label, idx) => {
      sums.set(label, Math.round(((sums.get(label) ?? 0) + (values[idx] ?? 0)) * 100) / 100)
    })
    const entries = Array.from(sums.entries()).slice(0, 8)
    if (entries.length === 0) return null
    const max = Math.max(0.001, ...entries.map(([, v]) => v))
    const fact = tile.factText.trim().toLowerCase()
    // €3.50, not €3.5: when one amount has cents, all of them show cents.
    const cents = entries.some(([, v]) => !Number.isInteger(v)) ? 2 : 0

    return (
      <div className="bars">
        {entries.map(([label, val]) => {
          const pct = Math.min(100, Math.max(2, (val / max) * 100))
          const isFact = Boolean(tile.ink) && fact !== '' && label.trim().toLowerCase() === fact
          return (
            <div key={label}>
              <div className="top inked">
                {isFact && tile.ink ? (
                  <span className="mk" style={{ '--c': INK_VAR[tile.ink], '--r': '0.5deg' } as CSSProperties}>
                    {label}
                  </span>
                ) : (
                  <span>{label}</span>
                )}
                <b>{CURRENCY_SIGN_RE.test(unit) ? moneyText(val, unit, cents) : `${val}${unit ? ` ${unit}` : ''}`}</b>
              </div>
              <span className="track">
                <span className="fillbar" style={{ width: `${pct}%` }} />
              </span>
            </div>
          )
        })}
      </div>
    )
  },
})

// ---- 9b. Swatches (a pasted palette, drawn) -----------------------------------------------------
export const SwatchesComp = defineComponent({
  name: 'Swatches',
  description: 'Colour swatches for a pasted palette: rows of {name, hex}. Shows each colour, its code and the text contrast on it',
  props: z.object({
    rows: z.array(z.record(z.string(), z.any())),
  }),
  component: ({ props }) => {
    const { onCopyText } = useBenchRuntime()
    const rows = Array.isArray(props.rows) ? props.rows : []
    const colors = rows
      .map((row, i) => ({ name: String(row?.name ?? `Colour ${i + 1}`), hex: normalizeHex(String(row?.hex ?? '')) }))
      .filter((c): c is { name: string; hex: string } => c.hex !== null)
      .slice(0, 8)
    if (colors.length === 0) return <p className="t-dim">No colours found.</p>
    return (
      <div className="swatches" style={{ '--n': colors.length <= 5 ? colors.length : 4 } as CSSProperties}>
        {colors.map((c) => {
          const on = bestTextOn(c.hex)
          return (
            <button
              key={`${c.name}-${c.hex}`}
              type="button"
              className="sw"
              onClick={() => onCopyText(c.hex, c.hex)}
              title={`Copy ${c.hex}`}
            >
              <span className="chip" style={{ background: c.hex, color: on.color }} aria-hidden>
                Aa
              </span>
              <span className="nm">{c.name}</span>
              <code>{c.hex}</code>
              <span className="soft">
                {on.color === '#000000' ? 'Black' : 'White'} text {on.ratio}:1, {contrastGrade(on.ratio)}
              </span>
            </button>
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
      <div>
        <pre className="code">{props.text}</pre>
        <button type="button" className="link quiet" onClick={() => onCopyText(props.text, props.lang ?? 'snippet')}>
          Copy
        </button>
      </div>
    )
  },
})

// ---- 11. Clock (Live 1Hz Countdown / Count-up from ISO instant) ---------------------------------
export const ClockComp = defineComponent({
  name: 'Clock',
  description:
    'Live 1Hz countdown (future) or overdue count-up (past) clock from an ISO timestamp. Given needSec (how many seconds the work still takes) and needLabel ("2h", "3 days"), it warns once less time than that is left',
  props: z.object({
    at: z.string().nullable().optional(),
    label: z.string().optional(),
    needSec: z.number().nullable().optional(),
    needLabel: z.string().optional(),
  }),
  component: ({ props }) => {
    const hero = useIsHero()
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
      return <p className="t-dim">{props.label ? `${props.label}: no time yet` : 'No time yet'}</p>
    }

    const diff = targetMs - now
    const past = diff < 0
    const total = Math.floor(Math.abs(diff) / 1000)
    const days = Math.floor(total / 86400)
    const hours = Math.floor((total % 86400) / 3600)
    const mins = Math.floor((total % 3600) / 60)
    const secs = total % 60

    // Two units are enough to act on: days and hours, then hours and minutes, then minutes and seconds.
    const [a, au, b, bu] =
      days > 0 ? [days, 'd', hours, 'h'] : hours > 0 ? [hours, 'h', mins, 'm'] : [mins, 'm', secs, 's']
    const em =
      emOf(String(a)) + unitEm(String(au)) + 0.94 + unitEm(String(bu), !past) + (past ? unitEm('ago', true) : 0)

    const local = new Intl.DateTimeFormat(undefined, {
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(targetMs))

    // The work is known to take longer than the time that is left.
    const need = typeof props.needSec === 'number' && Number.isFinite(props.needSec) ? props.needSec : 0
    const tight =
      !past && need > 0 && diff < need * 1000 ? (
        <p className="t-flag">
          <span className="k" aria-hidden>
            !
          </span>
          <span>{props.needLabel ? `This takes ${props.needLabel}. Less than that is left.` : 'Less time is left than this takes.'}</span>
        </p>
      ) : null

    if (!hero) {
      const rel = `${a}${au} ${two(Number(b))}${bu}`
      return (
        <p className="sub line">
          {props.label ? <strong>{props.label}</strong> : null}{' '}
          <span className="soft">
            {props.label ? (past ? 'was' : 'is') : past ? 'Was' : 'Is'} {local}, {past ? `${rel} ago` : `in ${rel}`}
          </span>
        </p>
      )
    }

    return (
      <>
        <BigValue em={em} label={past ? 'Time since' : 'Time left'}>
          <span className="n">{a}</span>
          <span className="u">{au}</span>
          <span className="n">{two(Number(b))}</span>
          <span className="u">{bu}</span>
          {past && <span className="u">ago</span>}
        </BigValue>
        <p className="sub">
          {props.label ? <strong>{props.label}</strong> : null}{' '}
          <span className="soft">
            {props.label ? (past ? 'was' : 'is') : past ? 'Was' : 'Is'} {local}
            {past ? '' : ' for you'}
          </span>
        </p>
        {tight}
      </>
    )
  },
})

// ---- 12. Timer (anchor-preserved live focus timer) ----------------------------------------------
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

    const s = Math.max(0, Math.floor(elapsed))
    const hh = Math.floor(s / 3600)
    const mm = Math.floor((s % 3600) / 60)
    const ss = s % 60

    return (
      <>
        <InHead>
          {!running && elapsed > 0 && (
            <button type="button" className="link quiet" onClick={reset}>
              Reset
            </button>
          )}
          <button type="button" className="link" onClick={toggle} data-timer-toggle>
            {running ? 'Pause' : elapsed > 0 ? 'Resume' : 'Start'}
          </button>
        </InHead>
        <BigValue em={3.42} className="timer" label="Focus timer">
          {/* A clock that ticks every second stays still: plain digits, no rolling. */}
          <span className="n">{two(hh)}</span>
          <span className="n c">:</span>
          <span className="n">{two(mm)}</span>
          <span className="n c">:</span>
          <span className="n">{two(ss)}</span>
        </BigValue>
      </>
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
    const pct = Math.round((val / max) * 100)
    const unit = props.unit ?? ''

    return (
      <div className="meter">
        <span className="track">
          <span className="fillbar" style={{ width: `${Math.min(100, pct)}%` }} />
        </span>
        <span>
          <b>{pct}%</b> <span className="soft">{props.label ?? `of ${max}${unit ? ` ${unit}` : ''}`}</span>
        </span>
      </div>
    )
  },
})

// ---- 14. Checklist ------------------------------------------------------------------------------
export const ChecklistComp = defineComponent({
  name: 'Checklist',
  description: 'Interactive task checklist bound to $done (array of completed item strings); copy=true adds a button that copies the items not yet ticked',
  props: z.object({
    items: z.array(z.string()),
    done: reactive(z.array(z.string())),
    copy: z.boolean().optional(),
  }),
  component: ({ props }) => {
    const { onCopyText } = useBenchRuntime()
    const doneField = useStateField('done', props.done)
    const doneList = Array.isArray(doneField.value) ? (doneField.value as string[]) : []
    const items = Array.isArray(props.items) ? props.items.filter(Boolean) : []
    const doneCount = items.filter((item) => doneList.includes(item)).length

    const toggle = (item: string) => {
      if (doneList.includes(item)) {
        doneField.setValue(doneList.filter((d) => d !== item))
      } else {
        doneField.setValue([...doneList, item])
      }
    }

    return (
      <>
        <InHead>
          <span className="soft">
            {doneCount} of {items.length} done
          </span>
        </InHead>
        <ul className="steps-list">
          {items.map((item) => {
            const checked = doneList.includes(item)
            return (
              <li key={item}>
                <button type="button" className="step" role="checkbox" aria-checked={checked} onClick={() => toggle(item)}>
                  <span className="box">
                    <CheckGlyph />
                  </span>
                  <span>{item}</span>
                </button>
              </li>
            )
          })}
        </ul>
        {props.copy && (
          <div className="actions">
            <button
              type="button"
              className="btn"
              disabled={doneCount === items.length}
              onClick={() => onCopyText(items.filter((it) => !doneList.includes(it)).join('\n'), 'what is left')}
            >
              {doneCount === 0 ? 'Copy the list' : doneCount === items.length ? 'All done' : `Copy what is left (${items.length - doneCount})`}
            </button>
          </div>
        )}
      </>
    )
  },
})

// ---- 15. Slider ---------------------------------------------------------------------------------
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
    const range = props.max - props.min
    const pct = range > 0 ? Math.min(100, Math.max(0, ((val - props.min) / range) * 100)) : 0

    return (
      <label className="dial">
        <span className="row">
          <span>{props.label}</span>
          <b>
            {val}
            {unit ? ` ${unit}` : ''}
          </b>
        </span>
        <input
          type="range"
          min={props.min}
          max={props.max}
          step={step}
          value={val}
          onChange={(e) => field.setValue(Number(e.target.value))}
          style={{ '--p': `${pct}%` } as CSSProperties}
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
    const [done, setDone] = useState(false)
    const tone = props.tone ?? 'primary'

    const handleClick = () => {
      void trigger(props.label, undefined, props.action as never)
      setDone(true)
      window.setTimeout(() => setDone(false), 1200)
    }

    return (
      <button
        type="button"
        onClick={handleClick}
        className={tone === 'primary' ? 'btn' : tone === 'ghost' ? 'link' : 'btn outline'}
      >
        {done ? 'Done' : props.label}
      </button>
    )
  },
})

// ---- 17. Secret (a value that stays in this browser) --------------------------------------------
export const SecretComp = defineComponent({
  name: 'Secret',
  description: 'Airlock sealed secret badge referencing a local-only vault ref (never transmitted to LLM)',
  props: z.object({
    ref: z.string(),
    label: z.string().optional(),
  }),
  component: ({ props }) => {
    const { clipIds } = useBenchRuntime()
    const hero = useIsHero()
    const [peek, setPeek] = useState(false)
    const entry = vault.getSecret(props.ref)
    const allowed = Boolean(entry && clipIds.includes(entry.clipId))
    const masked =
      allowed && entry && entry.value.length > 14
        ? `${entry.value.slice(0, 8)}••••••••${entry.value.slice(-4)}`
        : '••••••••••••'

    if (!hero) {
      return (
        <p className="secret-line more">
          <i className="rc-bar" aria-hidden />
          <strong>{props.label ?? entry?.label ?? 'Credential'}</strong>
          <code>{peek && allowed && entry ? entry.value : masked}</code>
          {allowed && (
            <button type="button" className="link quiet" onClick={() => setPeek((v) => !v)}>
              {peek ? 'Hide' : 'Peek'}
            </button>
          )}
        </p>
      )
    }

    return (
      <>
        {allowed && (
          <InHead>
            <button type="button" className="link" onClick={() => setPeek((v) => !v)}>
              {peek ? 'Hide' : 'Peek'}
            </button>
          </InHead>
        )}
        <BigValue em={emOf('stays here')} className="dark" ink="var(--ink)" label="This secret stays in this browser">
          <span className="n">stays here</span>
        </BigValue>
        <p className="secret-line">
          <strong>{props.label ?? entry?.label ?? 'Credential'}</strong>
          <code>{peek && allowed && entry ? entry.value : masked}</code>
        </p>
      </>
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
      return <p className="t-dim">The image is no longer here.</p>
    }
    const caption = props.caption ?? clip.imageFileName
    return (
      <figure className="photo">
        <img src={clip.imageDataUrl} alt={caption ?? 'Dropped image'} />
        {caption && <figcaption>{caption}</figcaption>}
      </figure>
    )
  },
})

// ---- 19. Calendar (an event as a calendar entry, made in this browser) ---------------------------
/** RFC 5545 text: commas, semicolons and backslashes escaped, line breaks written as \n. */
function icsText(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
}

/** Long lines folded at 75 octets, as calendar apps expect. */
function icsFold(line: string): string {
  const bytes = new TextEncoder().encode(line)
  if (bytes.length <= 75) return line
  const out: string[] = []
  let cur = ''
  let size = 0
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length
    if (size + n > (out.length === 0 ? 75 : 74)) {
      out.push(cur)
      cur = ''
      size = 0
    }
    cur += ch
    size += n
  }
  out.push(cur)
  return out.join('\r\n ')
}

const icsStamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')

export function buildIcs(title: string, startIso: string, minutes: number, where: string, now = new Date()): string | null {
  const start = new Date(startIso)
  if (!Number.isFinite(start.getTime())) return null
  const end = new Date(start.getTime() + Math.max(5, minutes) * 60000)
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//cmdv//paste//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${icsStamp(start)}-${Math.abs(hashText(title)).toString(36)}@cmdv`,
    `DTSTAMP:${icsStamp(now)}`,
    `DTSTART:${icsStamp(start)}`,
    `DTEND:${icsStamp(end)}`,
    `SUMMARY:${icsText(title)}`,
    ...(where ? [/^https?:\/\//.test(where) ? `URL:${where}` : `LOCATION:${icsText(where)}`] : []),
    'END:VEVENT',
    'END:VCALENDAR',
  ]
  return `${lines.map(icsFold).join('\r\n')}\r\n`
}

function hashText(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i += 1) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0
  return h
}

export const CalendarComp = defineComponent({
  name: 'Calendar',
  description: 'An "Add to calendar" button that saves the event as an .ics file, made in this browser: title, ISO start, minutes, place or link',
  props: z.object({
    title: z.string(),
    at: z.string(),
    minutes: z.number().optional(),
    where: z.string().optional(),
  }),
  component: ({ props }) => {
    const minutes = typeof props.minutes === 'number' && props.minutes > 0 ? props.minutes : 60
    const start = new Date(props.at)
    if (!Number.isFinite(start.getTime()) || start.getTime() < Date.now() - 3600000) return null
    const save = () => {
      const ics = buildIcs(props.title, props.at, minutes, props.where ?? '')
      if (!ics) return
      const name = `${props.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40) || 'event'}.ics`
      surface.saveFile(name, ics, 'text/calendar')
    }
    // A quiet link under the time it belongs to: the screen keeps one button.
    return (
      <button type="button" className="link below" onClick={save}>
        Add to calendar
      </button>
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
  SwatchesComp,
  CodeComp,
  ClockComp,
  TimerComp,
  MeterComp,
  ChecklistComp,
  SliderComp,
  ButtonComp,
  SecretComp,
  PhotoComp,
  CalendarComp,
]
