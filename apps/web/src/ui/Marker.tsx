import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { INK_VAR, type ClipView, type Receipt, type SourceSeg } from '@/core/facts'

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

/** The rough edge of a marker stroke and the ⌘ glyph, referenced from CSS and from <CmdGlyph>. */
export function InkDefs() {
  return (
    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden>
      <filter id="rough" x="-10%" y="-30%" width="120%" height="160%">
        <feTurbulence type="fractalNoise" baseFrequency=".03 .11" numOctaves="2" seed="11" result="n" />
        <feDisplacementMap in="SourceGraphic" in2="n" scale="5" xChannelSelector="R" yChannelSelector="G" />
      </filter>
      <filter id="rough-big" x="-4%" y="-8%" width="108%" height="116%">
        <feTurbulence type="fractalNoise" baseFrequency=".012 .03" numOctaves="2" seed="4" result="n" />
        <feDisplacementMap in="SourceGraphic" in2="n" scale="6" xChannelSelector="R" yChannelSelector="G" />
      </filter>
      <symbol id="cmd" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
        <path d="M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z" />
      </symbol>
    </svg>
  )
}

export function CmdGlyph({ strokeWidth = 2.6 }: { strokeWidth?: number }) {
  return (
    <svg strokeWidth={strokeWidth} aria-hidden>
      <use href="#cmd" />
    </svg>
  )
}

/** Content width of an element, kept current. */
export function useWidth(el: HTMLElement | null): number {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    if (!el) return
    const read = () => setWidth(Math.round(el.clientWidth))
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  return width
}

// ---- the pasted line, with its facts marked -----------------------------------------------------
const TILTS = ['-0.8deg', '0.45deg', '-1.3deg']

export function SourceLine({
  view,
  className,
  fit = false,
  width = 0,
  baseDelay = 0.05,
  step = 0.12,
  attr = 'data-fact',
}: {
  view: ClipView | { layout: ClipView['layout']; segs: SourceSeg[] }
  className: string
  /** Shrink the type until the line fits its container (38px down to 22px). */
  fit?: boolean
  width?: number
  baseDelay?: number
  step?: number
  attr?: string
}) {
  const ref = useRef<HTMLHeadingElement>(null)

  // The webfont arrives after the first layout on a cold load: fit again once it is in.
  const [fontsIn, setFontsIn] = useState(false)
  useEffect(() => {
    let alive = true
    void document.fonts?.ready.then(() => alive && setFontsIn(true))
    return () => {
      alive = false
    }
  }, [])

  useLayoutEffect(() => {
    const el = ref.current
    if (!fit || !el) return
    el.style.fontSize = ''
    const avail = el.parentElement?.clientWidth ?? 0
    if (avail <= 0) return
    let size = Number.parseFloat(getComputedStyle(el).fontSize) || 38
    // The face gets a little wider as it gets smaller (optical size), so one proportional step is not enough.
    for (let pass = 0; pass < 5 && el.scrollWidth > avail && size > 22; pass += 1) {
      size = Math.max(22, Math.floor(((size * avail) / el.scrollWidth) * 0.99 * 10) / 10)
      el.style.fontSize = `${size}px`
    }
  }, [fit, view, width, fontsIn])

  let marks = 0
  const nextDelay = () => {
    const d = `${(baseDelay + marks * step).toFixed(2)}s`
    marks += 1
    return d
  }

  return (
    <h1 ref={ref} className={cx(className, 'inked', view.layout === 'row' && 'row')}>
      {view.segs.map((seg, i) => {
        const link = seg.tile ? { [attr]: seg.tile } : {}
        if (seg.bar) {
          return (
            <span
              key={i}
              className="bar"
              role="img"
              aria-label="secret hidden"
              style={{ '--d': nextDelay() } as CSSProperties}
              {...link}
            />
          )
        }
        if (seg.ink && seg.tile) {
          const tilt = TILTS[marks % TILTS.length]
          return (
            <span
              key={i}
              className="mk"
              style={{ '--c': INK_VAR[seg.ink], '--r': tilt, '--d': nextDelay() } as CSSProperties}
              {...link}
            >
              {seg.text}
            </span>
          )
        }
        if (seg.chip) {
          return (
            <span key={i} className="hexcode">
              <i className="dot" style={{ background: seg.chip }} aria-hidden />
              {seg.text}
            </span>
          )
        }
        if (seg.soft) {
          return (
            <span key={i} className="soft more-rows">
              {seg.text}
            </span>
          )
        }
        return <span key={i}>{seg.text}</span>
      })}
    </h1>
  )
}

// ---- pen lines: from a marked fact down into the tile built from it -----------------------------
interface Stem {
  id: string
  d: string
  x: number
  y: number
  len: number
}

interface Box {
  left: number
  top: number
  width: number
  height: number
}

/** Position inside `root`, from layout offsets: an element that is mid-animation still reports where it rests. */
function boxIn(el: HTMLElement, root: HTMLElement): Box | null {
  let x = 0
  let y = 0
  let node: HTMLElement | null = el
  while (node && node !== root) {
    x += node.offsetLeft
    y += node.offsetTop
    node = node.offsetParent as HTMLElement | null
  }
  if (node !== root) return null
  return { left: x, top: y, width: el.offsetWidth, height: el.offsetHeight }
}

const round = (n: number) => Math.round(n * 2) / 2

function buildStems(pairs: Array<{ id: string; a: Box; b: Box }>): Stem[] {
  const raw = pairs
    .map(({ id, a, b }) => {
      const x1 = a.left + a.width / 2
      const y1 = a.top + a.height + 6
      const y2 = b.top
      const bl = b.left
      const br = b.left + b.width
      // Straight down whenever the fact sits above its tile.
      const x2 = x1 >= bl + 3 && x1 <= br - 3 ? x1 : Math.min(Math.max(x1, bl + 16), br - 16)
      return { id, x1: round(x1), y1: round(y1), x2: round(x2), y2: round(y2) }
    })
    .filter((s) => s.y2 - s.y1 > 14)

  // Lines that have to step sideways each get their own level, ordered so they never run over each other.
  const bends = raw.filter((s) => Math.abs(s.x2 - s.x1) > 1)
  const lanes = [
    ...bends.filter((s) => s.x2 > s.x1).sort((p, q) => q.x1 - p.x1),
    ...bends.filter((s) => s.x2 < s.x1).sort((p, q) => p.x1 - q.x1),
  ]

  return raw.map((s) => {
    const lane = lanes.indexOf(s)
    if (lane < 0) {
      return { id: s.id, d: `M${s.x1} ${s.y1}V${s.y2}`, x: s.x2, y: s.y2, len: Math.ceil(s.y2 - s.y1) }
    }
    const drop = s.y2 - s.y1
    const my = round(s.y1 + (drop * (lane + 1)) / (lanes.length + 1))
    const dir = s.x2 > s.x1 ? 1 : -1
    const r = Math.min(8, Math.abs(s.x2 - s.x1) / 2, drop / (2 * (lanes.length + 1)))
    const d = `M${s.x1} ${s.y1}V${my - r}Q${s.x1} ${my} ${s.x1 + dir * r} ${my}H${s.x2 - dir * r}Q${s.x2} ${my} ${s.x2} ${my + r}V${s.y2}`
    return { id: s.id, d, x: s.x2, y: s.y2, len: Math.ceil(drop + Math.abs(s.x2 - s.x1)) }
  })
}

export function Stems({
  root,
  marks,
  attr,
  target,
  watch,
  drawKey = '',
  baseDelay = 0.2,
  step = 0.12,
}: {
  /** Positioned element that holds both the marks and the tiles. */
  root: HTMLElement | null
  /** Selector of the marked facts. */
  marks: string
  /** Attribute on a mark that names its tile. */
  attr: string
  /** Selector of the tile for a given name. */
  target: (id: string) => string
  /** Anything whose change may move a mark or a tile. */
  watch: unknown
  /** Names the pasted line: when it changes the lines are drawn again, not just moved. */
  drawKey?: string
  baseDelay?: number
  step?: number
}) {
  const [stems, setStems] = useState<Stem[]>([])

  const measure = useCallback(() => {
    if (!root) return
    const pairs: Array<{ id: string; a: Box; b: Box }> = []
    root.querySelectorAll<HTMLElement>(marks).forEach((mark) => {
      const id = mark.getAttribute(attr)
      if (!id) return
      const tile = root.querySelector<HTMLElement>(target(id))
      if (!tile || tile.offsetParent === null) return
      const a = boxIn(mark, root)
      const b = boxIn(tile, root)
      if (a && b) pairs.push({ id, a, b })
    })
    const next = buildStems(pairs)
    setStems((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
  }, [root, marks, attr, target])

  useLayoutEffect(() => {
    measure()
  }, [measure, watch])

  useEffect(() => {
    if (!root) return
    let frame = 0
    const later = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(measure)
    }
    later()
    window.addEventListener('resize', later)
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(later) : null
    ro?.observe(root)
    // Tiles arrive and reorder inside the root without always changing its size.
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(later) : null
    mo?.observe(root, { childList: true, subtree: true })
    void document.fonts?.ready.then(later)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', later)
      ro?.disconnect()
      mo?.disconnect()
    }
  }, [root, measure])

  return (
    <svg className="stems" aria-hidden>
      {stems.map((s, i) => (
        <g key={`${drawKey}:${s.id}`} data-fact={s.id} style={{ '--len': s.len, '--d': `${(baseDelay + i * step).toFixed(2)}s` } as CSSProperties}>
          <path d={s.d} />
          <circle cx={s.x} cy={s.y} r={3.5} />
        </g>
      ))}
    </svg>
  )
}

// ---- the paste, whole, under the result -----------------------------------------------------------
const WHEN: Record<Receipt['when'], string> = {
  now: 'You pasted',
  earlier: 'Before that',
  then: 'Then',
  merged: 'Merged with',
}

/** How many columns a paste reads best in: a line or two stays one measure wide, a long text gets three. */
function columnsFor(r: Receipt): 1 | 2 | 3 {
  if (r.mono) return r.lines > 14 ? 2 : 1
  const rows = r.lines + r.chars / 60
  return rows <= 5 ? 1 : rows <= 12 ? 2 : 3
}

/**
 * What was pasted, whole and small, as a check that the tiles were read right. Facts are marked in the ink of
 * the tile they became; a secret is a black bar. A long paste fills up to six lines a column, and the rest
 * opens on request: nothing is cut out of the middle.
 */
export function PasteReceipt({ receipt, dropped = false }: { receipt: Receipt[]; dropped?: boolean }) {
  return (
    <section className="receipt" aria-label="What you pasted">
      {receipt.map((r) => (
        <ReceiptBlock key={r.clipId} r={r} lead={r.when === 'now' ? (dropped ? 'You dropped' : WHEN.now) : WHEN[r.when]} />
      ))}
    </section>
  )
}

/** A text's paragraphs, split at blank lines, so a paragraph is not broken across two columns. Code is one block. */
function paragraphs(r: Receipt): SourceSeg[][] {
  if (r.mono) return [r.segs]
  const out: SourceSeg[][] = [[]]
  for (const seg of r.segs) {
    if (seg.ink || seg.bar || seg.chip || !/\n\s*\n/.test(seg.text)) {
      out[out.length - 1].push(seg)
      continue
    }
    const parts = seg.text.split(/\n\s*\n/)
    parts.forEach((part, i) => {
      if (i > 0) out.push([])
      if (part) out[out.length - 1].push({ text: i === 0 ? part : part.replace(/^\n+/, '') })
    })
  }
  return out.filter((p) => p.some((s) => s.bar || s.text.trim()))
}

function ReceiptBlock({ r, lead }: { r: Receipt; lead: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [overflow, setOverflow] = useState(false)
  const cols = columnsFor(r)

  // Whether the text runs past what is shown: in columns the extra runs off to the right, in one column below.
  const measure = useCallback(() => {
    const el = ref.current
    if (!el || open) return
    setOverflow(el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2)
  }, [open])
  useLayoutEffect(measure, [measure, r.segs])
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    void document.fonts?.ready.then(measure)
    return () => ro.disconnect()
  }, [measure])

  return (
    <div className="rc">
      <p className="rc-lead">{lead}</p>
      <div ref={ref} className={cx('rc-text', cols === 1 && 'one', r.mono && 'mono', open && 'open')} style={{ '--cols': cols } as CSSProperties}>
        {paragraphs(r).map((para, pi) => (
          // A short paragraph stays whole in its column; a long one runs on into the next, so no column is left
          // holding only a greeting.
          <p key={pi} className={cx('rc-p', para.reduce((n, seg) => n + seg.text.length, 0) > 140 && 'flow')}>
        {para.map((seg, i) => {
          const link = seg.tile ? { 'data-fact': seg.tile } : {}
          if (seg.bar) return <span key={i} className="rc-bar" role="img" aria-label="secret hidden" {...link} />
          if (seg.chip) {
            return (
              <span key={i} className="hexcode">
                <i className="dot" style={{ background: seg.chip }} aria-hidden />
                {seg.text}
              </span>
            )
          }
          if (seg.ink) {
            return (
              <mark key={i} className="rc-mk" style={{ '--c': INK_VAR[seg.ink] } as CSSProperties} {...link}>
                {seg.text}
              </mark>
            )
          }
          return <span key={i}>{seg.text}</span>
        })}
          </p>
        ))}
      </div>
      {(overflow || open) && (
        <button type="button" className="link quiet rc-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? 'Show less' : r.mono || r.lines >= 8 ? `Show all ${r.lines} lines` : 'Show all of it'}
        </button>
      )}
    </div>
  )
}
