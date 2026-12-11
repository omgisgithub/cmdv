import { vault } from './airlock'
import { extractStatementNames } from './namespace'
import { pickTableCols, tableShapeCol } from './seed'
import type { BenchId, BenchRecord, ClipId, ClipRecord, EntityKind } from './types'

/**
 * The three inks, one per kind of fact, plus the black bar for a secret.
 * time = blue, ref = lilac, amount = green.
 */
export type Ink = 'time' | 'ref' | 'amount' | 'secret'

export const INK_VAR: Record<Ink, string> = {
  time: 'var(--blue)',
  ref: 'var(--lilac)',
  amount: 'var(--green)',
  secret: 'var(--ink)',
}

export interface SourceSeg {
  text: string
  /** Set when this piece is a marked fact that a tile was built from. */
  ink?: Ink
  /** Statement id of that tile. */
  tile?: string
  /** A secret: drawn as a bar, the value is never rendered. */
  bar?: boolean
  soft?: boolean
  /** A pasted colour: a small chip of it sits before the code. */
  chip?: string
}

export interface ClipView {
  clipId: ClipId
  layout: 'text' | 'row'
  segs: SourceSeg[]
  plain: string
  factCount: number
}

export interface TileLink {
  ink: Ink
  /** Position of the fact in the pasted line: tiles sit in the order of their words. */
  order: number
  text: string
}

export interface BenchSource {
  headline: ClipView | null
  others: Array<{ when: 'earlier' | 'then' | 'merged'; text: string }>
  links: Map<string, TileLink>
  /** Every paste of the bench, whole, with the facts that became tiles marked: the check under the result. */
  receipt: Receipt[]
}

/** One paste as it was pasted (secrets as bars), for checking what the tiles were read from. */
export interface Receipt {
  clipId: ClipId
  when: 'now' | 'earlier' | 'then' | 'merged'
  /** Code, a log, a request, a table: set in a fixed-width face, lines kept as they are. */
  mono: boolean
  segs: SourceSeg[]
  lines: number
  chars: number
  /** A dropped picture: its file name stands in for the text. */
  image?: string
}

/** Which bench a clip was first pasted into. A merged bench keeps the k1_/k2_ names of its parents. */
const clipOwners = new Map<ClipId, BenchId>()

export function setClipOwner(clipId: ClipId, benchId: BenchId) {
  clipOwners.set(clipId, benchId)
}

export function clearClipOwners() {
  clipOwners.clear()
}

const SPAN_FACT: Partial<Record<EntityKind, { ink: Ink; hint: string }>> = {
  deadline: { ink: 'time', hint: 'due' },
  github_issue: { ink: 'ref', hint: 'head' },
  ticket: { ink: 'ref', hint: 'head' },
  budget: { ink: 'amount', hint: 'work' },
  jwt: { ink: 'secret', hint: 'key' },
  secret: { ink: 'secret', hint: 'key' },
  cron: { ink: 'time', hint: 'next' },
  stacktrace: { ink: 'ref', hint: 'where' },
  person: { ink: 'ref', hint: 'people' },
  money: { ink: 'amount', hint: 'money' },
}

const SECRET_TOKEN_RE = /⟦s\d+:[a-z_]+⟧/g

/** Components that are the big value of a tile. Only a tile with one of them carries an ink. */
const HERO_CALL_RE = /\b(?:Clock|Timer|Stat|Source|Secret)\(/

/** Tile statements whose own line holds a big value. */
function heroTileIds(program: string): Set<string> {
  const out = new Set<string>()
  for (const line of program.split('\n')) {
    const m = line.match(/^\s*([A-Za-z_]\w*)\s*=\s*Tile\(\[(.*)$/)
    if (m && HERO_CALL_RE.test(m[2])) out.add(m[1])
  }
  return out
}

/** Tile statements the bench root actually shows, or null when the root line cannot be read. */
export function rootTileIds(program: string): Set<string> | null {
  const rootRef = program.match(/^root\s*=\s*Stack\(\[\s*([A-Za-z_]\w*)\s*\]/m)?.[1]
  if (!rootRef) return null
  const body = program.match(new RegExp(`^${rootRef}\\s*=\\s*Bench\\(\\[([^\\]]*)\\]`, 'm'))?.[1]
  if (body === undefined) return null
  const ids = body
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[A-Za-z_]\w*$/.test(s))
  return ids.length > 0 ? new Set(ids) : null
}

function squash(text: string): string {
  return text.replace(/\s+/g, ' ')
}

function clipTail(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`
}

/** Plain text with any sealed-secret token turned into a bar. */
function plainSegs(text: string): SourceSeg[] {
  const out: SourceSeg[] = []
  let cursor = 0
  SECRET_TOKEN_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = SECRET_TOKEN_RE.exec(text)) !== null) {
    if (m.index > cursor) out.push({ text: text.slice(cursor, m.index) })
    out.push({ text: '', bar: true, ink: 'secret' })
    cursor = m.index + m[0].length
  }
  if (cursor < text.length) out.push({ text: text.slice(cursor) })
  return out
}

/** About the first `n` characters, ending on a whole word: a word that is nearly in is let in. */
function headWords(text: string, n: number): string {
  if (text.length <= n) return text
  let end = n
  if (/\S/.test(text.charAt(end)) && /\S/.test(text.charAt(end - 1))) {
    const ahead = text.slice(end, end + 8).search(/\s/)
    if (ahead >= 0) end += ahead
    else {
      const back = text.lastIndexOf(' ', end)
      if (back > 0) end = back
    }
  }
  return text.slice(0, end).trimEnd()
}

/** About the last `n` characters, starting on a whole word. */
function tailWords(text: string, n: number): string {
  if (text.length <= n) return text
  let start = text.length - n
  if (/\S/.test(text.charAt(start)) && /\S/.test(text.charAt(start - 1))) {
    const behind = text.lastIndexOf(' ', start)
    if (behind >= 0 && start - behind <= 8) start = behind
    else {
      const ahead = text.indexOf(' ', start)
      if (ahead >= 0) start = ahead
    }
  }
  return text.slice(start).trimStart()
}

/** Shortens the unmarked stretches until the line fits the budget. Marked facts are never cut. */
function fitToBudget(segs: SourceSeg[], budget: number): SourceSeg[] {
  const len = (s: SourceSeg) => (s.bar ? 3 : s.text.length)
  let total = segs.reduce((acc, s) => acc + len(s), 0)
  const isPlain = (s: SourceSeg) => !s.ink && !s.bar && !s.soft && !s.chip
  let guard = 0
  while (total > budget && guard < 40) {
    guard += 1
    let idx = -1
    for (let i = 0; i < segs.length; i += 1) {
      if (isPlain(segs[i]) && segs[i].text.length > 16 && (idx < 0 || segs[i].text.length > segs[idx].text.length)) idx = i
    }
    if (idx < 0) break
    const seg = segs[idx]
    const keep = Math.max(16, seg.text.length - (total - budget) - 3)
    const first = !segs.slice(0, idx).some((s) => s.ink || s.bar || s.chip)
    const last = !segs.slice(idx + 1).some((s) => s.ink || s.bar || s.chip)
    let next: string
    // A stretch that ends in a space keeps it, so the mark after it does not touch the words.
    const gapBefore = /^\s/.test(seg.text) ? ' ' : ''
    const gapAfter = /\s$/.test(seg.text) ? ' ' : ''
    const body = seg.text.trim()
    if (last) next = `${gapBefore}${headWords(body, keep)} …`
    else if (first) {
      // The opening words say what the paste is; the words next to the first mark say what the mark is.
      const tail = Math.min(Math.floor(keep / 2), 24)
      next = keep - tail >= 12 ? `${headWords(body, keep - tail)} … ${tailWords(body, tail)}${gapAfter}` : `… ${tailWords(body, keep)}${gapAfter}`
    } else {
      const half = Math.floor(keep / 2)
      next = `${gapBefore}${headWords(body, half)} … ${tailWords(body, half)}${gapAfter}`
    }
    if (next.length >= seg.text.length) break
    total -= seg.text.length - next.length
    segs[idx] = { ...seg, text: next }
  }
  return segs
}

function finish(clipId: ClipId, layout: ClipView['layout'], segs: SourceSeg[]): ClipView {
  const kept = segs.filter((s) => s.bar || s.text.length > 0)
  const plain = squash(kept.map((s) => (s.bar ? '▮▮▮' : s.text)).join(layout === 'row' ? ' ' : '')).trim()
  // Colours count as one fact: the chips are the marks of a palette.
  const facts = kept.filter((s) => s.tile).length + (kept.some((s) => s.chip) ? 2 : 0)
  return { clipId, layout, segs: kept, plain, factCount: facts }
}

/**
 * One pasted clip as a single line: the words, with the facts that became tiles marked in their ink.
 * A fact is marked only when the tile built from it is on the bench.
 */
export function buildClipView(
  clip: ClipRecord,
  ns: BenchId,
  shown: Set<string>,
  budget = 110,
): ClipView {
  const claimed = new Set<string>()
  const claim = (hint: string): string | undefined => {
    const id = `${ns}_${hint}`
    if (!shown.has(id) || claimed.has(id)) return undefined
    claimed.add(id)
    return id
  }
  const marked = (text: string, ink: Ink, hint: string): SourceSeg => {
    const tile = claim(hint)
    return tile ? { text, ink, tile } : { text }
  }

  if (clip.imageDataUrl) {
    return finish(clip.id, 'text', [{ text: clip.imageFileName ?? 'image' }])
  }

  const p = clip.parsed

  // A table: its first row, with the date, the label and the value marked.
  if (p.table && p.table.rows.length > 0 && p.kind !== 'cron') {
    const t = p.table
    const { valueCol, dateCol } = pickTableCols(t)
    const shapeCol = tableShapeCol(t)
    const pasted = t.columns.filter((c) => !c.computed)
    // A total worked out here was built from the last pasted number of the row.
    const valueIsPasted = pasted.some((c) => c.key === valueCol)
    const amountCol = valueIsPasted ? valueCol : ([...pasted].reverse().find((c) => c.type === 'number')?.key ?? null)
    const row = t.rows[0]
    const segs: SourceSeg[] = []
    const plainCols = pasted.filter((c) => c.key !== amountCol && c.key !== shapeCol && c.key !== dateCol).length
    const room = Math.max(12, Math.floor((budget - 34) / Math.max(1, plainCols)))
    for (const col of pasted) {
      const cell = squash(String(t.sample[col.key] || row?.[col.key] || '')).trim()
      if (!cell) continue
      if (col.key === dateCol) segs.push(marked(cell, 'time', 'period'))
      else if (col.key === shapeCol) segs.push(marked(clipTail(cell, 28), 'ref', 'shape'))
      else if (col.key === amountCol) segs.push(marked(cell, 'amount', 'total'))
      else segs.push({ text: clipTail(cell, room) })
    }
    if (t.rows.length > 1) segs.push({ text: `+ ${t.rows.length - 1} ${t.rows.length === 2 ? 'row' : 'rows'}`, soft: true })
    return finish(clip.id, 'row', segs)
  }

  // A request: where it went, the sealed token, what came back.
  if (p.curl && /\bcurl\b/i.test(p.redactedText)) {
    const c = p.curl
    const where = clipTail(`${c.host}${c.path === '/' ? '' : c.path.split('?')[0]}`, 48)
    const segs: SourceSeg[] = [{ text: 'curl ' }, marked(where, 'ref', 'req')]
    if (p.secrets.length > 0) {
      segs.push({ text: ' ' })
      const tile = claim('key')
      segs.push({ text: '', bar: true, ink: 'secret', tile })
    }
    const outcome = [c.status ? String(c.status) : '', c.errorCode ?? ''].filter(Boolean).join(' ')
    if (outcome) segs.push({ text: ` ${outcome}` })
    return finish(clip.id, 'text', segs)
  }

  // A stack trace: the error, and the line of your own code it points at.
  if (p.kind === 'log' && p.stackFrames.length > 0) {
    const top = p.stackFrames.find((f) => f.own) ?? p.stackFrames[0]
    const where = `${top.file.split(/[\\/]/).pop() ?? top.file}:${top.line}`
    const head = p.error ? [p.error.type, p.error.message].filter(Boolean).join(': ') : 'Stack trace'
    const segs: SourceSeg[] = [{ text: `${clipTail(squash(head), Math.max(24, budget - where.length - 34))} at ${top.fn ? `${clipTail(top.fn, 22)} ` : ''}` }, marked(where, 'ref', 'where')]
    const more = p.stackFrames.length - 1
    if (more > 0) segs.push({ text: ` + ${more} ${more === 1 ? 'frame' : 'frames'}`, soft: true })
    return finish(clip.id, 'text', segs)
  }

  // Free text: the sentence as pasted, with its facts marked.
  const text = p.redactedText
  const spans = p.spans
    .filter((s) => SPAN_FACT[s.kind] || s.kind === 'color')
    .sort((a, b) => a.start - b.start)

  /** The words from `from` to `to`, with the facts inside that stretch marked. */
  const segsFor = (from: number, to: number): SourceSeg[] => {
    const out: SourceSeg[] = []
    let cursor = from
    for (const s of spans) {
      if (s.start < cursor || s.end > to) continue
      if (s.start > cursor) out.push(...plainSegs(squash(text.slice(cursor, s.start))))
      if (s.kind === 'color') {
        out.push({ text: squash(text.slice(s.start, s.end)).trim(), chip: s.label })
        cursor = s.end
        continue
      }
      // An effort is a focus timer when it is hours, and an estimate when it is days: the span says which.
      const fact = s.kind === 'budget' && s.tileHint === 'est' ? { ink: 'amount' as Ink, hint: 'est' } : SPAN_FACT[s.kind]!
      if (fact.ink === 'secret') {
        out.push({ text: '', bar: true, ink: 'secret', tile: claim(fact.hint) })
      } else {
        out.push(marked(squash(text.slice(s.start, s.end)).trim(), fact.ink, fact.hint))
      }
      cursor = s.end
    }
    if (cursor < to) out.push(...plainSegs(squash(text.slice(cursor, to))))
    if (out.length > 0) {
      out[0] = { ...out[0], text: out[0].text.trimStart() }
      const lastIdx = out.length - 1
      out[lastIdx] = { ...out[lastIdx], text: out[lastIdx].text.trimEnd() }
    }
    return out
  }

  // Notes, an email, a list: the opening line and the lines a fact was found in.
  // The rest is counted, not shown, so the line does not end in loose headings and bullets.
  const lines: Array<{ from: number; to: number }> = []
  let at = 0
  for (const raw of text.split('\n')) {
    if (raw.trim()) {
      const bullet = raw.match(/^\s*(?:(?:[-*•–—]|\d{1,2}[.)])\s+)?/)?.[0].length ?? 0
      lines.push({ from: at + bullet, to: at + raw.length })
    }
    at += raw.length + 1
  }
  const inLine = (l: { from: number; to: number }, s: { start: number; end: number }) => s.start >= l.from && s.end <= l.to
  const byLine =
    lines.length >= 3 && !spans.some((s) => s.kind === 'color') && spans.every((s) => lines.some((l) => inLine(l, s)))
  if (byLine) {
    const sealed = new RegExp(SECRET_TOKEN_RE.source)
    const keep = new Set<number>([0])
    lines.forEach((l, i) => {
      if (keep.size < 5 && (spans.some((s) => inLine(l, s)) || sealed.test(text.slice(l.from, l.to)))) keep.add(i)
    })
    const segs: SourceSeg[] = []
    for (const i of [...keep].sort((a, b) => a - b)) {
      const part = segsFor(lines[i].from, lines[i].to)
      if (part.length === 0) continue
      if (segs.length > 0) segs.push({ text: ' · ' })
      segs.push(...part)
    }
    const rest = lines.length - keep.size
    const fitted = fitToBudget(segs, budget - (rest > 0 ? 10 : 0))
    if (rest > 0) fitted.push({ text: ` + ${rest} ${rest === 1 ? 'line' : 'lines'}`, soft: true })
    return finish(clip.id, 'text', fitted)
  }

  return finish(clip.id, 'text', fitToBudget(segsFor(0, text.length), budget))
}

/**
 * What the bench shows above its tiles: the pasted line that the tiles were built from,
 * and which tile each of its facts became.
 */
export function buildBenchSource(bench: BenchRecord, budget = 110): BenchSource {
  const shown = rootTileIds(bench.program) ?? extractStatementNames(bench.program)
  const views: ClipView[] = []
  for (const id of bench.clipIds) {
    const clip = vault.getClip(id)
    if (!clip) continue
    views.push(buildClipView(clip, clipOwners.get(id) ?? bench.id, shown, budget))
  }
  if (views.length === 0) return { headline: null, others: [], links: new Map(), receipt: [] }

  // The latest paste that produced at least two tiles leads; otherwise the one that produced the most.
  let pick = -1
  for (let i = views.length - 1; i >= 0; i -= 1) {
    if (views[i].factCount >= 2) {
      pick = i
      break
    }
  }
  if (pick < 0) {
    let best = -1
    for (let i = views.length - 1; i >= 0; i -= 1) {
      if (views[i].factCount > best) {
        best = views[i].factCount
        pick = i
      }
    }
  }

  const headline = views[pick]
  // Each ink stands for one value on the screen. Two lilac values side by side could not be told apart
  // without a line between them, so the first tile of the bench that shows an ink keeps it, and only a tile
  // with a big value gets one. A secret is always its black bar.
  const order = [...shown]
  const heroes = heroTileIds(bench.program)
  const found = new Map<string, TileLink>()
  headline.segs.forEach((seg, at) => {
    if (seg.tile && seg.ink && !found.has(seg.tile)) found.set(seg.tile, { ink: seg.ink, order: at, text: seg.text })
  })
  const links = new Map<string, TileLink>()
  const taken = new Set<Ink>()
  for (const id of order) {
    const link = found.get(id)
    if (!link || !heroes.has(id)) continue
    if (link.ink !== 'secret' && taken.has(link.ink)) continue
    taken.add(link.ink)
    links.set(id, { ...link, order: order.indexOf(id) })
  }

  const headOwner = clipOwners.get(headline.clipId) ?? bench.id
  const others: BenchSource['others'] = []
  views.forEach((v, i) => {
    if (i === pick) return
    const owner = clipOwners.get(v.clipId) ?? bench.id
    others.push({
      when: owner !== headOwner ? 'merged' : i < pick ? 'earlier' : 'then',
      text: shortPlain(v),
    })
  })

  const receipt: Receipt[] = []
  bench.clipIds.forEach((id, i) => {
    const clip = vault.getClip(id)
    if (!clip) return
    const view = views.find((v) => v.clipId === id)
    const owner = clipOwners.get(id) ?? bench.id
    const when: Receipt['when'] = view === headline ? 'now' : owner !== headOwner ? 'merged' : i < bench.clipIds.indexOf(headline.clipId) ? 'earlier' : 'then'
    receipt.push(buildReceipt(clip, owner, links, view === headline ? headline : null, when))
  })
  // The paste the tiles were read from comes first.
  receipt.sort((a, b) => (a.when === 'now' ? -1 : b.when === 'now' ? 1 : 0))

  return { headline, others, links, receipt }
}

interface Mark {
  start: number
  end: number
  ink?: Ink
  tile?: string
  chip?: string
  bar?: boolean
}

/** The text cut into plain stretches and marks. Marks must not overlap; the ones that do are dropped. */
function segsWithMarks(text: string, marks: Mark[]): SourceSeg[] {
  const out: SourceSeg[] = []
  let cursor = 0
  for (const m of [...marks].sort((a, b) => a.start - b.start)) {
    if (m.start < cursor || m.end <= m.start) continue
    if (m.start > cursor) out.push({ text: text.slice(cursor, m.start) })
    if (m.bar) out.push({ text: '', bar: true, ink: 'secret', tile: m.tile })
    else if (m.chip) out.push({ text: text.slice(m.start, m.end), chip: m.chip })
    else out.push({ text: text.slice(m.start, m.end), ink: m.ink, tile: m.tile })
    cursor = m.end
  }
  if (cursor < text.length) out.push({ text: text.slice(cursor) })
  return out
}

/**
 * A paste whole, as the check under the result: every line, nothing cut. The facts whose tile shows their ink
 * are marked in it; a secret is a bar. In a paste that is not the one the tiles were read from, only secrets
 * and colours are marked.
 */
export function buildReceipt(clip: ClipRecord, ns: BenchId, links: Map<string, TileLink>, view: ClipView | null, when: Receipt['when']): Receipt {
  if (clip.imageDataUrl) {
    const name = clip.imageFileName ?? 'image'
    return { clipId: clip.id, when, mono: false, segs: [{ text: name }], lines: 1, chars: name.length, image: name }
  }
  const p = clip.parsed
  const text = p.redactedText.replace(/\r\n?/g, '\n').replace(/\s+$/, '')
  const marks: Mark[] = []
  const keyTile = `${ns}_key`

  SECRET_TOKEN_RE.lastIndex = 0
  let first = true
  for (const m of text.matchAll(SECRET_TOKEN_RE)) {
    marks.push({ start: m.index, end: m.index + m[0].length, bar: true, tile: first && links.has(keyTile) ? keyTile : undefined })
    first = false
  }

  const table = Boolean(p.table && p.table.rows.length > 0 && p.kind !== 'cron')
  const curl = Boolean(p.curl && /\bcurl\b/i.test(p.redactedText))
  const trace = p.kind === 'log' && p.stackFrames.length > 0
  if (view && !table && !curl && !trace) {
    // Free text: the facts sit where the rules found them.
    for (const s of p.spans) {
      if (s.kind === 'color') {
        marks.push({ start: s.start, end: s.end, chip: s.label })
        continue
      }
      const fact = s.kind === 'budget' && s.tileHint === 'est' ? { ink: 'amount' as Ink, hint: 'est' } : SPAN_FACT[s.kind]
      if (!fact || fact.ink === 'secret') continue
      const tile = `${ns}_${fact.hint}`
      const link = links.get(tile)
      if (link && link.ink === fact.ink && !marks.some((m) => m.tile === tile)) marks.push({ start: s.start, end: s.end, ink: fact.ink, tile })
    }
  } else if (view && !table) {
    // A request, a trace: the marked words of the one-line view, found again in the text. A table's tiles
    // are sums of its columns, not words in it, so a table is not marked.
    let from = 0
    for (const seg of view.segs) {
      if (!seg.tile || !seg.ink || seg.bar || !links.has(seg.tile)) continue
      const at = text.indexOf(seg.text, from)
      if (at < 0) continue
      marks.push({ start: at, end: at + seg.text.length, ink: seg.ink, tile: seg.tile })
      from = at + seg.text.length
    }
  } else {
    for (const s of p.spans) if (s.kind === 'color') marks.push({ start: s.start, end: s.end, chip: s.label })
  }

  // An env file with a secret in it is still code: only a letter or notes are set as prose whatever they hold.
  const mono = table || curl || p.kind === 'log' || p.kind === 'cron' || (p.kind !== 'notes' && p.kind !== 'email' && looksLikeCode(text))
  return { clipId: clip.id, when, mono, segs: segsWithMarks(text, marks), lines: text.split('\n').length, chars: text.length }
}

/** Code, JSON, a config file: lines that mean something by where they break. */
function looksLikeCode(text: string): boolean {
  const lines = text.split('\n').filter((l) => l.trim())
  if (lines.length < 2) return /^\s*[{[]/.test(text) && /[}\]]\s*$/.test(text)
  const codey = lines.filter((l) => /^\s{2,}\S|[{};]\s*$|^\s*(?:import|export|const|let|function|def|class|return|SELECT|FROM|WHERE)\b|^[A-Z_][A-Z0-9_]*=|^\s*"[^"]+"\s*:/.test(l)).length
  return codey / lines.length >= 0.5
}

/** A pasted clip as a few quiet words, for the pastes that are not the headline. */
function shortPlain(view: ClipView, max = 44): string {
  const words = view.segs.filter((s) => !s.soft && !s.bar && s.text.trim())
  if (words.length === 0) return view.segs.some((s) => s.bar) ? 'a sealed token' : ''
  const body = squash(
    view.segs
      .filter((s) => !s.soft)
      .map((s) => (s.bar ? '▮▮▮' : s.text))
      .join(view.layout === 'row' ? ' ' : ''),
  )
    .trim()
    .replace(/[.,;:!?…]+$/, '')
  const tail = view.segs
    .filter((s) => s.soft)
    .map((s) => s.text)
    .join(' ')
  return [clipTail(body, max), tail].filter(Boolean).join(' ')
}

/** The tiles the local pass builds straight from a pasted fact. Their value is the fact itself. */
const FACT_TILE_HINTS = [
  'head', 'due', 'est', 'req', 'key', 'period', 'shape', 'total', 'photo',
  // computed here from the paste: a schedule, a trace, a palette, the people and the money in notes
  'next', 'runs', 'where', 'frames', 'error', 'people', 'money', 'palette', 'pair', 'css', 'count', 'status',
  // holds the button that copies the reply
  'reply',
]

/**
 * The first model pass may polish a bench, but it may not rewrite a tile whose value is a pasted fact,
 * and it may not offer to copy a request before a replacement secret exists.
 * A follow-up paste is different: there the facts themselves change.
 */
export function guardFirstPass(patch: string, ns: BenchId, program = ''): string {
  const locked = new Set(FACT_TILE_HINTS.map((h) => `${ns}_${h}`))
  const has = (hint: string) => program.split('\n').some((line) => line.startsWith(`${ns}_${hint} =`))
  // On a task bench the tiles already show the issue, the deadline and the budget:
  // a note under the issue can only repeat them, and it goes stale on the next paste.
  if (has('head')) locked.add(`${ns}_note`)
  // A bench built from pasted facts already has its tiles: the first pass may fill them in, not add a recap tile.
  if (FACT_TILE_HINTS.some(has)) locked.add(`${ns}_root`)
  // A headline is rewritten only where the bench has a place for one.
  if (!has('gist')) locked.add(`${ns}_gist`)
  if (has('reply')) locked.add(`${ns}_note`)
  // The error of a trace is quoted, not paraphrased.
  if (has('where')) {
    locked.add(`${ns}_gist`)
    locked.add(`${ns}_note`)
  }
  const idOf = (line: string) => line.match(/^\s*(\$?[A-Za-z_]\w*)\s*=/)?.[1]
  let kept = patch.split('\n').filter((line) => {
    const id = idOf(line)
    if (id && locked.has(id)) return false
    return !line.includes('@CopyLocal(')
  })
  // A new statement nothing points at never reaches the screen: without it the patch says what it really changes.
  if (program) {
    const defined = new Set(program.split('\n').map(idOf).filter(Boolean))
    for (let pass = 0; pass < 4; pass += 1) {
      const next = kept.filter((line) => {
        const id = idOf(line)
        if (!id || id.startsWith('$') || defined.has(id)) return true
        const used = new RegExp(`(?<![\\w$])${id}(?!\\w)`)
        return kept.some((other) => other !== line && used.test(other.slice(other.indexOf('=') + 1)))
      })
      if (next.length === kept.length) break
      kept = next
    }
  }
  return kept.join('\n')
}

/**
 * A rewritten checklist keeps the steps that are already ticked: they stay at the top, still ticked,
 * and the new steps follow them.
 */
export function keepPlanItems(patch: string, live: Record<string, unknown>): string {
  return patch
    .split('\n')
    .map((line) => {
      const m = line.match(/Checklist\(\s*(\[[^\]]*\])\s*,\s*(\$[A-Za-z_]\w*)\s*\)/)
      if (!m) return line
      const done = live[m[2]]
      if (!Array.isArray(done) || done.length === 0) return line
      let items: unknown
      try {
        items = JSON.parse(m[1])
      } catch {
        return line
      }
      if (!Array.isArray(items) || !items.every((it) => typeof it === 'string')) return line
      const kept = done.filter((d): d is string => typeof d === 'string' && !(items as string[]).includes(d))
      if (kept.length === 0) return line
      const next = [...kept, ...(items as string[])].slice(0, 8)
      return line.replace(m[1], JSON.stringify(next))
    })
    .join('\n')
}
