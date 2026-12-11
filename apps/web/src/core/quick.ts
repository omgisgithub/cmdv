import type { BenchId, ClipRecord, ParsedClip } from './types'

/**
 * Pastes that need no model: everything on their bench is read straight from the text, so the bench is finished
 * the moment it is drawn and nothing is sent anywhere. A link, a word, a number that is a time, a sum, an id,
 * a phone number, an error line, a list, a JSON record.
 * Each returns null when the paste is not that kind, and the next one is tried.
 */
export interface QuickSeed {
  gist: string
}

const q = (s: string) => JSON.stringify(s)

type Push = { lines: string[]; sections: string[] }

export function quickSeed(ns: BenchId, clip: ClipRecord, out: Push): QuickSeed | null {
  const p = clip.parsed
  const text = p.redactedText.trim()
  if (!text || p.secrets.length > 0 || p.issues.length > 0) return null
  return (
    jsonSeed(ns, text, out) ??
    linkSeed(ns, text, out) ??
    timestampSeed(ns, text, out) ??
    sumSeed(ns, text, out) ??
    idSeed(ns, text, out) ??
    phoneSeed(ns, text, out) ??
    errorLineSeed(ns, p, text, out) ??
    listSeed(ns, p, text, out) ??
    wordSeed(ns, text, out)
  )
}

// ---- a time --------------------------------------------------------------------------------------
const DATE_FMT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
})

/** A number that reads as a Unix time: seconds or milliseconds between 2001 and 2096. */
export function unixTime(n: number): Date | null {
  if (!Number.isFinite(n)) return null
  const ms = n >= 1e12 && n < 4e12 ? n : n >= 1e9 && n < 4e9 ? n * 1000 : NaN
  return Number.isFinite(ms) ? new Date(ms) : null
}

export function utcText(d: Date): string {
  return `${DATE_FMT.format(d)} UTC`
}

function timestampSeed(ns: BenchId, text: string, out: Push): QuickSeed | null {
  if (!/^\d{10}(?:\d{3})?$/.test(text)) return null
  const d = unixTime(Number(text))
  if (!d) return null
  const unit = text.length === 13 ? 'milliseconds' : 'seconds'
  out.lines.push(`${ns}_when = Tile([Clock(${q(d.toISOString())}, ${q(utcText(d))})], "As a date", 4)`)
  out.lines.push(`${ns}_utc = Tile([Text(${q(utcText(d))}, "title"), Text(${q(`Unix time in ${unit}. ISO: ${d.toISOString()}`)}, "dim")], "UTC", 8)`)
  out.sections.push(`${ns}_when`, `${ns}_utc`)
  return { gist: `Unix time · ${d.toISOString().slice(0, 10)}` }
}

// ---- a sum ---------------------------------------------------------------------------------------
/** Arithmetic on numbers, worked out here: + - * / × ÷ ^ % and brackets. Null for anything else. */
export function evaluate(expr: string): number | null {
  const src = expr.replace(/[×x]/g, '*').replace(/÷/g, '/').replace(/,(?=\d{3}\b)/g, '').replace(/\s+/g, '')
  if (!/^[\d.+\-*/^%()]+$/.test(src)) return null
  let i = 0
  const peek = () => src[i]
  const num = (): number => {
    if (peek() === '(') {
      i += 1
      const v = add()
      if (peek() !== ')') throw new Error('bracket')
      i += 1
      return v
    }
    if (peek() === '-') {
      i += 1
      return -num()
    }
    const m = src.slice(i).match(/^\d+(?:\.\d+)?/)
    if (!m) throw new Error('number')
    i += m[0].length
    let v = Number(m[0])
    if (peek() === '%') {
      i += 1
      v /= 100
    }
    return v
  }
  const pow = (): number => {
    const b = num()
    if (peek() === '^') {
      i += 1
      return b ** pow()
    }
    return b
  }
  const mul = (): number => {
    let v = pow()
    while (peek() === '*' || peek() === '/') {
      const op = src[i]
      i += 1
      const r = pow()
      v = op === '*' ? v * r : v / r
    }
    return v
  }
  const add = (): number => {
    let v = mul()
    while (peek() === '+' || peek() === '-') {
      const op = src[i]
      i += 1
      const r = mul()
      v = op === '+' ? v + r : v - r
    }
    return v
  }
  try {
    const v = add()
    return i === src.length && Number.isFinite(v) ? v : null
  } catch {
    return null
  }
}

function sumSeed(ns: BenchId, text: string, out: Push): QuickSeed | null {
  if (text.length > 120 || !/\d\s*[+\-*/×÷x^]\s*[\d(]/.test(text) || !/^[\d\s.,+\-*/×÷x^%()]+$/.test(text)) return null
  // A date or a phone number is not a sum: "2026-12-11", "555-0132".
  if (/^\d{4}-\d{2}-\d{2}$/.test(text) || /^\+?[\d\s()-]+$/.test(text)) return null
  const v = evaluate(text)
  if (v === null) return null
  const rounded = Math.round(v * 1e6) / 1e6
  out.lines.push(`${ns}_sum = Tile([Stat("Result", ${rounded}), Text(${q(`${text.replace(/\s+/g, ' ')} =`)}, "dim")], "Result", 4)`)
  out.lines.push(`${ns}_copy = Tile([Code(${q(String(rounded))}, "result")], "To paste", 4)`)
  out.sections.push(`${ns}_sum`, `${ns}_copy`)
  return { gist: `${text} = ${rounded}` }
}

// ---- a link --------------------------------------------------------------------------------------
function linkSeed(ns: BenchId, text: string, out: Push): QuickSeed | null {
  if (!/^https?:\/\/\S+$/i.test(text)) return null
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  const host = url.hostname.replace(/^www\./, '')
  const parts = url.pathname.split('/').filter(Boolean)
  let title = `${host}${url.pathname === '/' ? '' : decodeURIComponent(url.pathname).replace(/\/$/, '')}`
  let meta = host
  const extra: string[] = []
  if (host === 'github.com' && parts.length >= 2 && parts.length <= 3) {
    // A repository: where it lives and the command that gets it.
    const repo = `${parts[0]}/${parts[1].replace(/\.git$/, '')}`
    title = repo
    meta = 'GitHub repository'
    out.lines.push(`${ns}_clone = Tile([Code(${q(`git clone https://github.com/${repo}.git`)}, "command")], "Get it", 8)`)
    extra.push(`${ns}_clone`)
  } else if (/(^|\.)youtube\.com$/.test(host) || host === 'youtu.be') {
    const id = url.searchParams.get('v') ?? (host === 'youtu.be' ? parts[0] : '')
    title = 'YouTube video'
    meta = id ? `youtube.com · ${id}` : 'youtube.com'
  } else if (title.length > 80) {
    title = `${title.slice(0, 79)}…`
  }
  out.lines.push(`${ns}_link = Tile([Source("link", ${q(title)}, ${q(meta)}, ${q(url.href)})], "Link", 4)`)
  out.sections.push(`${ns}_link`, ...extra)
  return { gist: title }
}

// ---- an id, a phone number, a word ---------------------------------------------------------------
function idSeed(ns: BenchId, text: string, out: Push): QuickSeed | null {
  const m = text.match(/^[0-9a-f]{8}-[0-9a-f]{4}-([0-9a-f])[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
  if (!m) return null
  const v = m[1]
  const note = v === '4' ? 'A random id (version 4). There is nothing in it to read.' : v === '7' ? 'A time-ordered id (version 7).' : `Version ${v}.`
  out.lines.push(`${ns}_id = Tile([Text(${q(text.toLowerCase())}, "title"), Text(${q(note)}, "dim")], "UUID", 8)`)
  out.sections.push(`${ns}_id`)
  return { gist: `UUID · ${text.slice(0, 8)}` }
}

const CALLING_CODES: Record<string, string> = {
  '1': 'the US or Canada', '43': 'Austria', '49': 'Germany', '41': 'Switzerland', '44': 'the UK', '33': 'France',
  '39': 'Italy', '34': 'Spain', '31': 'the Netherlands', '7': 'Russia or Kazakhstan', '380': 'Ukraine', '48': 'Poland',
}

function phoneSeed(ns: BenchId, text: string, out: Push): QuickSeed | null {
  if (!/^\+?[\d\s().-]{7,22}$/.test(text)) return null
  const digits = text.replace(/\D/g, '')
  if (digits.length < 7 || digits.length > 15 || !/[\s().-]/.test(text) && !text.startsWith('+')) return null
  const code = text.startsWith('+') ? (['380', '43', '49', '41', '44', '33', '39', '34', '31', '48', '1', '7'].find((c) => digits.startsWith(c)) ?? '') : ''
  const where = code ? `A phone number in ${CALLING_CODES[code]}.` : 'A phone number.'
  out.lines.push(`${ns}_phone = Tile([Text(${q(text)}, "title"), Text(${q(where)}, "dim")], "Phone", 4)`)
  out.lines.push(`${ns}_dial = Tile([Code(${q(`+${digits.replace(/^00/, '')}`)}, "number")], "To dial", 4)`)
  out.sections.push(`${ns}_phone`, `${ns}_dial`)
  return { gist: `Phone · ${text}` }
}

function wordSeed(ns: BenchId, text: string, out: Push): QuickSeed | null {
  const words = text.split(/\s+/)
  if (text.includes('\n') || words.length > 3 || text.length > 40 || /\d/.test(text) || /[.!?]$/.test(text) && words.length > 1) return null
  const what = words.length === 1 ? 'One word' : `${words.length} words`
  out.lines.push(`${ns}_word = Tile([Text(${q(text)}, "title"), Text(${q(`${what}. There is nothing to work out, so no model was asked.`)}, "dim")], ${q(words.length === 1 ? 'Word' : 'Words')}, 8)`)
  out.sections.push(`${ns}_word`)
  return { gist: text }
}

// ---- an error line -------------------------------------------------------------------------------
const TS_ERROR_RE = /^(.+?\.[cm]?[jt]sx?)[:(](\d+)[:,](\d+)\)?:?\s*-?\s*error\s+(TS\d+):\s*(.+)$/m
const ERROR_LINE_RE = /^(?:Uncaught\s+)?(?:\w+\.)*([A-Z]\w*(?:Error|Exception|Warning))(?::\s*(.+))?$/m
const FILE_LINE_RE = /([\w./@-]+\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|php|cs|cpp|c|h|vue|svelte))[:(](\d+)(?:[:,](\d+))?/

function errorLineSeed(ns: BenchId, p: ParsedClip, text: string, out: Push): QuickSeed | null {
  if (p.stackFrames.length > 0) return null
  const ts = text.match(TS_ERROR_RE)
  const plain = ts ? null : text.match(ERROR_LINE_RE)
  if (!ts && !plain) return null
  // An error is one or a few lines. A long text that mentions an error is something else.
  if (text.split('\n').length > 8) return null
  const type = ts ? `TypeScript ${ts[4]}` : plain![1]
  const message = (ts ? ts[5] : plain![2] || plain![1]).trim()
  const file = ts ? { file: ts[1], line: ts[2], col: ts[3] } : (() => {
    const f = text.match(FILE_LINE_RE)
    return f ? { file: f[1], line: f[2], col: f[3] ?? '' } : null
  })()
  out.lines.push(`${ns}_error = Tile([Text(${q(message.slice(0, 240))}, "title"), Text(${q(type)}, "dim")], "Error", 8)`)
  out.sections.push(`${ns}_error`)
  if (file) {
    const base = file.file.split(/[\\/]/).pop() ?? file.file
    out.lines.push(`${ns}_where = Tile([Stat("File", ${q(`${base}:${file.line}`)}), Text(${q(`${file.col ? `column ${file.col}, ` : ''}${file.file}`)}, "dim")], "Where", 4)`)
    out.sections.push(`${ns}_where`)
  }
  return { gist: `${type}${file ? ` · ${file.file.split(/[\\/]/).pop()}:${file.line}` : ''}` }
}

// ---- a list --------------------------------------------------------------------------------------
const TODO_RE = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+(.+?)\s*$/
const BULLET_RE = /^\s*(?:[-*+•–]|\d+[.)])\s+(.+?)\s*$/

function listSeed(ns: BenchId, p: ParsedClip, text: string, out: Push): QuickSeed | null {
  const rows = text.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim())
  if (rows.length < 3 || rows.length > 40) return null
  const todos = rows.map((l) => l.match(TODO_RE))
  let items: string[]
  let done: string[] = []
  if (todos.every(Boolean)) {
    items = todos.map((m) => m![2])
    done = todos.filter((m) => m![1].toLowerCase() === 'x').map((m) => m![2])
  } else {
    // A list of things, not notes: short lines, no owner ("Anna: …"), no sentences. Notes have their own bench.
    if (p.kind !== 'text') return null
    const bodies = rows.map((l) => l.match(BULLET_RE)?.[1] ?? l.trim())
    // A contact card or an address is lines too: an e-mail, a link or a phone number says it is not a list.
    const contact = /@|https?:\/\/|\+?\d[\d\s()-]{6,}\d/.test(text)
    const short = !contact && bodies.every((b) => b.length <= 48 && b.split(/\s+/).length <= 7 && !/[.!?]$/.test(b) && !/^[A-Z][a-z]+:\s/.test(b))
    if (!short) return null
    items = bodies
  }
  items = [...new Set(items)].slice(0, 24)
  done = done.filter((d) => items.includes(d))
  out.lines.push(`$${ns}_done = ${JSON.stringify(done)}`)
  out.lines.push(`${ns}_list = Tile([Checklist(${JSON.stringify(items)}, $${ns}_done, true)], ${q(done.length > 0 || todos.every(Boolean) ? 'To do' : 'List')}, 8)`)
  out.sections.push(`${ns}_list`)
  // "submit by Dec 20": the date a list is due by sits beside it.
  const due = p.deadlines[0]
  if (due) {
    out.lines.push(`${ns}_due = Tile([Clock(${q(due.iso)}, ${q(due.label)})], "Deadline", 4)`)
    out.sections.push(`${ns}_due`)
  }
  return { gist: `List · ${items.length} items` }
}

// ---- JSON ----------------------------------------------------------------------------------------
const TIME_KEY_RE = /(?:^|_|\.)(?:created|updated|deleted|expires?|exp|iat|nbf|time|timestamp|date|ts|at|attempt|start|end|due|period_start|period_end)$/i

/** Where a JSON parse stopped: line and column, from the position in the engine's message. */
function jsonErrorAt(text: string, message: string): { line: number; col: number } | null {
  const lc = message.match(/line (\d+) column (\d+)/)
  if (lc) return { line: Number(lc[1]), col: Number(lc[2]) }
  const pos = message.match(/position (\d+)/)
  if (!pos) return null
  const before = text.slice(0, Number(pos[1]))
  const line = before.split('\n').length
  return { line, col: before.length - before.lastIndexOf('\n') }
}

function flatten(v: unknown, prefix: string, rows: Array<{ key: string; value: string }>, depth = 0) {
  if (rows.length >= 12) return
  if (v && typeof v === 'object' && !Array.isArray(v) && depth < 3) {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) flatten(x, prefix ? `${prefix}.${k}` : k, rows, depth + 1)
    return
  }
  if (Array.isArray(v)) {
    rows.push({ key: prefix, value: `${v.length} ${v.length === 1 ? 'item' : 'items'}` })
    return
  }
  let value = v === null ? 'null' : String(v)
  if (typeof v === 'number' && TIME_KEY_RE.test(prefix)) {
    const d = unixTime(v)
    if (d) value = `${utcText(d)}  (${v})`
  }
  rows.push({ key: prefix, value: value.length > 70 ? `${value.slice(0, 69)}…` : value })
}

function jsonSeed(ns: BenchId, text: string, out: Push): QuickSeed | null {
  if (!/^[[{]/.test(text) || !/[}\]]$/.test(text)) return null
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch (err) {
    // It looks like JSON and is not: say where it breaks, the one thing a person needs to fix it.
    const msg = err instanceof Error ? err.message : String(err)
    const at = jsonErrorAt(text, msg)
    // JavaScript objects with unquoted keys are code, not broken JSON.
    if (/^\{\s*[A-Za-z_$][\w$]*\s*:/.test(text)) return null
    const why = msg.replace(/^JSON\.parse:\s*/, '').replace(/\s*\(line \d+ column \d+\)/, '').replace(/ in JSON at position \d+/, '')
    out.lines.push(`${ns}_json = Tile([Text(${q(at ? `Not JSON: line ${at.line}, column ${at.col}` : 'Not JSON')}, "title"), Text(${q(why)}, "dim")], "JSON", 8)`)
    out.sections.push(`${ns}_json`)
    return { gist: at ? `Not JSON · line ${at.line}` : 'Not JSON' }
  }
  const rows: Array<{ key: string; value: string }> = []
  let title: string
  let note: string
  if (Array.isArray(data)) {
    title = `A list of ${data.length}`
    note = data.length > 0 && data[0] && typeof data[0] === 'object' ? `${Object.keys(data[0] as object).length} fields each` : 'values'
    flatten(data[0], '[0]', rows)
  } else if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>
    const kind = [o.type, o.object, o.kind, o.event, o['@type']].find((x) => typeof x === 'string') as string | undefined
    title = kind ?? 'A JSON record'
    const id = typeof o.id === 'string' || typeof o.id === 'number' ? String(o.id) : ''
    note = `${Object.keys(o).length} fields${id ? `, id ${id}` : ''}`
    flatten(o, '', rows)
  } else {
    return null
  }
  // The first time in the record, as a date that can be read.
  const firstTime = rows.find((r) => / UTC {2}\(/.test(r.value))
  out.lines.push(`${ns}_rec = Tile([Text(${q(title)}, "title"), Text(${q(note)}, "dim")], "JSON", 4)`)
  out.sections.push(`${ns}_rec`)
  if (firstTime) {
    const n = Number(firstTime.value.match(/\((\d+)\)$/)?.[1])
    const d = unixTime(n)
    if (d) {
      out.lines.push(`${ns}_when = Tile([Clock(${q(d.toISOString())}, ${q(firstTime.key)})], ${q(firstTime.key)}, 4)`)
      out.sections.push(`${ns}_when`)
    }
  }
  if (rows.length > 0) {
    out.lines.push(`${ns}_fields = Tile([Table(${JSON.stringify(rows)}, [Col("key", "Field", "mono"), Col("value", "Value")])], "Fields", 8)`)
    out.sections.push(`${ns}_fields`)
  }
  return { gist: `JSON · ${title}` }
}
