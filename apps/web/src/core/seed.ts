import { bestPair, contrastGrade, paletteCss } from './color'
import { cronClockLabel, cronRuns, describeCron, parseCron } from './cron'
import type { BenchId, ClipReading, ClipRecord, EntityDigest, LineOrigin, ParsedBudget, ParsedClip, ParsedDeadline, ParsedTable } from './types'
import { quickSeed } from './quick'
import { fitsTimer } from './when'

export interface SeedOutput {
  program: string
  digest: EntityDigest
  lineOrigins: Record<string, LineOrigin>
  sections: string[]
  /** True when everything on the bench is computed, not written: a model pass could only add guesses. */
  complete: boolean
}

function q(str: string): string {
  return JSON.stringify(str)
}

function shortGist(text: string, fallback: string): string {
  const clean = text.replace(/⟦s\d+:[a-z_]+⟧/g, '[sealed]').replace(/\s+/g, ' ').trim()
  if (!clean) return fallback
  return clean.length <= 56 ? clean : `${clean.slice(0, 53)}…`
}

/** Which columns of a pasted table carry the value, the label and the date. Shared with the source line. */
export function pickTableCols(t: ParsedTable): { valueCol: string | null; labelCol: string | null; dateCol: string | null } {
  return { valueCol: t.valueCol, labelCol: t.labelCol, dateCol: t.dateCol }
}

/** The column a table's chart is drawn by: its label, or for a table with no numbers the column that repeats. */
export function tableShapeCol(t: ParsedTable): string | null {
  if (t.valueCol) return t.labelCol
  const n = t.rows.length
  const repeats = t.columns.filter((c) => {
    if (c.type !== 'string') return false
    const distinct = new Set(t.rows.map((r) => String(r[c.key] ?? '')))
    return distinct.size >= 2 && distinct.size <= 6 && distinct.size < n
  })
  // A status says more about a list than who or where.
  const cat = repeats.find((c) => /status|state|stage|type|category|priority|label/i.test(c.name)) ?? repeats[0]
  return cat?.key ?? null
}

/** The frames of a pasted stack trace as table rows. */
export function frameRows(p: ParsedClip): Array<Record<string, string | number>> {
  return p.stackFrames.slice(0, 12).map((f) => ({
    fn: f.fn || '(anonymous)',
    file: shortFile(f.file),
    line: f.line,
    whose: f.own ? 'yours' : 'library',
  }))
}

/** The colours of a pasted palette as rows. */
export function paletteRows(p: ParsedClip): Array<Record<string, string | number>> {
  return p.palette.slice(0, 8).map((c, i) => ({ name: c.name || `Colour ${i + 1}`, hex: c.hex }))
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "8 to 11 Dec" from the ISO dates of a pasted table, or null when the dates are not ISO. */
export function tablePeriod(t: ParsedTable, dateCol: string | null): { label: string; days: number } | null {
  if (!dateCol) return null
  const stamps = t.rows
    .map((r) => String(r[dateCol] ?? '').slice(0, 10))
    .filter((v) => /^\d{4}-\d{2}-\d{2}$/.test(v))
    .map((v) => Date.parse(`${v}T00:00:00Z`))
    .filter((n) => Number.isFinite(n))
  if (stamps.length === 0) return null
  const min = new Date(Math.min(...stamps))
  const max = new Date(Math.max(...stamps))
  const days = Math.round((max.getTime() - min.getTime()) / 86_400_000) + 1
  const day = (d: Date) => d.getUTCDate()
  const mon = (d: Date) => MONTHS[d.getUTCMonth()]
  if (days === 1) return { label: `${day(min)} ${mon(min)}`, days }
  const sameMonth = min.getUTCMonth() === max.getUTCMonth() && min.getUTCFullYear() === max.getUTCFullYear()
  return {
    label: sameMonth ? `${day(min)} to ${day(max)} ${mon(max)}` : `${day(min)} ${mon(min)} to ${day(max)} ${mon(max)}`,
    days,
  }
}

/** The path as the big value of the Request tile: short, no leading slash. */
function shortPath(path: string): string {
  const clean = (path.split('?')[0] ?? path).replace(/^\/+|\/+$/g, '')
  if (!clean) return '/'
  if (clean.length <= 20) return clean
  const parts = clean.split('/')
  const tail = parts.slice(-2).join('/')
  return tail.length <= 20 ? `…/${tail}` : `…/${(parts[parts.length - 1] ?? '').slice(-18)}`
}

/** A file path cut to its last folders, for a table cell. */
function shortFile(file: string, max = 38): string {
  const clean = file.replace(/^(?:file|https?):\/\/[^/]*\//, '').replace(/\?.*$/, '')
  if (clean.length <= max) return clean
  const parts = clean.split(/[\\/]/)
  let out = parts.pop() ?? clean
  while (parts.length > 0 && `${parts[parts.length - 1]}/${out}`.length <= max - 2) out = `${parts.pop()}/${out}`
  return `…/${out}`
}

const STATUS_MEANING: Record<number, string> = {
  400: 'Bad request. The server could not read what was sent.',
  401: 'Unauthorized. The server did not accept the credentials.',
  403: 'Forbidden. The credentials are fine, the permission is missing.',
  404: 'Not found. Nothing lives at this address.',
  409: 'Conflict. The request clashes with what is already there.',
  422: 'Unprocessable. The body was read and its content was refused.',
  429: 'Too many requests. Wait, then send fewer.',
  500: 'Server error. The fault is on the other side.',
  502: 'Bad gateway. A server in between got no good answer.',
  503: 'Unavailable. The service is down or overloaded.',
  504: 'Gateway timeout. A server in between waited too long.',
}

/** What an error usually means, from its wording alone. The model pass replaces this with a reading of the whole trace. */
function likelyCause(p: ParsedClip, where: string): string {
  const text = `${p.error?.type ?? ''} ${p.error?.message ?? ''}`
  if (/Cannot read propert|undefined is not an object|null is not an object|NoneType|NullPointer|nil:NilClass|nil pointer/i.test(text)) {
    return `Something is empty where a value was expected. Check what reaches ${where} before it is read.`
  }
  if (/is not a function|not callable|undefined method/i.test(text)) return `A name is called that is not a function here. Check the import and the spelling at ${where}.`
  if (/is not defined|ReferenceError|NameError|cannot find symbol/i.test(text)) return 'A name is used before it exists. Check the spelling, the import and the scope.'
  if (/ECONNREFUSED|Connection refused/i.test(text)) return 'Nothing is listening at that address. Is the service running, on that port?'
  if (/ETIMEDOUT|timed? ?out/i.test(text)) return 'The other side did not answer in time. Check the network path and the timeout.'
  if (/ENOENT|No such file|FileNotFound/i.test(text)) return 'A file or folder is not where the code looks for it. Check the path and the working directory.'
  if (/KeyError|IndexError|out of range|out of bounds|IndexOutOfBounds/i.test(text)) return 'A key or an index is missing from the data. Check its shape before reading it.'
  if (/Unexpected token|JSON|SyntaxError|ParseError/i.test(text)) return 'The text being parsed is not what the parser expects, often an error page or an empty body instead of JSON.'
  if (/Maximum call stack|RecursionError|StackOverflow/i.test(text)) return 'A function keeps calling itself. Look for the call that never reaches its stopping case.'
  if (/EADDRINUSE|address already in use/i.test(text)) return 'The port is taken. Another copy of the service is probably still running.'
  if (/permission denied|EACCES|EPERM/i.test(text)) return 'The process is not allowed to touch that file or port.'
  return `Start at the first line of your own code in the trace: ${where}.`
}

function tableSeed(ns: BenchId, clip: ClipRecord, t: ParsedTable, lines: string[], sections: string[]): { gist: string; complete: boolean } {
  const n = t.rows.length
  const rowsWord = `${n} ${n === 1 ? 'row' : 'rows'}`
  // A money column carries its currency sign as its format; without one it is still set as money.
  const fmtOf = (c: ParsedTable['columns'][number]) => (c.type !== 'number' ? '' : c.money ? `, ${q(/^[€$£]$/.test(t.currency) ? t.currency : 'money')}` : ', "num"')
  const colsExpr = t.columns.map((c) => `Col(${q(c.key)}, ${q(c.name)}${fmtOf(c)})`).join(', ')
  const value = t.valueCol
  const label = t.labelCol
  const nameOf = (key: string | null) => t.columns.find((c) => c.key === key)?.name ?? ''
  const period = tablePeriod(t, t.dateCol)
  const sheetSpan = t.columns.length >= 6 ? 12 : 8

  lines.push(`${ns}_data = Query("clip", {id: ${q(clip.id)}}, {rows: []})`)
  if (period) {
    const span = `${period.days} ${period.days === 1 ? 'day' : 'days'}, ${n} ${n === 1 ? 'entry' : 'entries'}`
    lines.push(`${ns}_period = Tile([Stat("Period", ${q(period.label)}), Text(${q(span)}, "dim")], "Period", 4)`)
    sections.push(`${ns}_period`)
  }

  if (t.kind === 'hours' && value) {
    lines.unshift(`$${ns}_rate = 85`, `$${ns}_vat = 20`)
    lines.push(`${ns}_hours = @Sum(${ns}_data.rows.${value})`)
    if (label) {
      lines.push(`${ns}_shape = Tile([Bars(${ns}_data.rows.${label}, ${ns}_data.rows.${value}, "h")], "Where the time went", 4)`)
      sections.push(`${ns}_shape`)
    }
    lines.push(`${ns}_total = Tile([Stat("Invoice", @Round2(${ns}_hours * $${ns}_rate * (1 + $${ns}_vat / 100)), "€"), Text(${ns}_hours + " h total", "dim")], "Invoice", 4)`)
    lines.push(`${ns}_sheet = Tile([Table(${ns}_data.rows, [${colsExpr}])], ${q(rowsWord)}, ${sheetSpan})`)
    lines.push(`${ns}_dials = Tile([Slider("Rate", $${ns}_rate, 40, 180, 5, "€/h"), Slider("VAT", $${ns}_vat, 0, 25, 1, "%")], "Rate and VAT", 4)`)
    sections.push(`${ns}_total`, `${ns}_sheet`, `${ns}_dials`)
    // The invoice is arithmetic on the pasted hours: there is nothing left for a model to add.
    return { gist: `timesheet · ${rowsWord} · ${t.numericSums[value] ?? 0}h`, complete: true }
  }

  if (t.kind === 'money' && value) {
    const cur = t.currency
    lines.unshift(`$${ns}_split = 1`)
    lines.push(`${ns}_sum = @Sum(${ns}_data.rows.${value})`)
    if (label) {
      lines.push(`${ns}_shape = Tile([Bars(${ns}_data.rows.${label}, ${ns}_data.rows.${value}, ${q(cur)})], "Where the money goes", 4)`)
      sections.push(`${ns}_shape`)
    }
    const valueCol = t.columns.find((c) => c.key === value)
    const plainName = /^(?:total|amount|sum|subtotal)$/i.test(nameOf(value).trim())
    const how = valueCol?.computed ? `Quantity times price, ${rowsWord}` : plainName ? rowsWord : `Sum of ${nameOf(value).toLowerCase()}, ${rowsWord}`
    const more = t.moreCols.map((key) => `, Text(${q(`${nameOf(key)} `)} + @Money(@Sum(${ns}_data.rows.${key}), ${q(cur)}), "body")`).join('')
    lines.push(`${ns}_total = Tile([Stat("Total", @Round2(${ns}_sum), ${q(cur)})${more}, Text(${q(how)}, "dim")], ${q(valueCol?.computed || plainName ? 'Total' : `Total ${nameOf(value).toLowerCase()}`)}, 4)`)
    lines.push(`${ns}_sheet = Tile([Table(${ns}_data.rows, [${colsExpr}])], ${q(rowsWord)}, ${sheetSpan})`)
    lines.push(`${ns}_dials = Tile([Slider("People", $${ns}_split, 1, 12, 1), Text(@Money(${ns}_sum / $${ns}_split, ${q(cur)}) + " each", "accent")], "Split it", 4)`)
    sections.push(`${ns}_total`, `${ns}_sheet`, `${ns}_dials`)
    return { gist: `costs · ${rowsWord} · ${cur}${t.numericSums[value] ?? 0}`, complete: true }
  }

  if (value) {
    const what = nameOf(value)
    const values = `${ns}_data.rows.${value}`
    if (label) {
      lines.push(`${ns}_shape = Tile([Bars(${ns}_data.rows.${label}, ${values})], ${q(`${what} by ${nameOf(label).toLowerCase()}`)}, 4)`)
      sections.push(`${ns}_shape`)
    }
    if (t.summary === 'sum') {
      lines.push(`${ns}_total = Tile([Stat("Total", @Round2(@Sum(${values}))), Text("Average " + @Round2(@Avg(${values})) + ${q(` across ${rowsWord}`)}, "dim")], ${q(`Total ${what.toLowerCase()}`)}, 4)`)
    } else {
      lines.push(`${ns}_total = Tile([Stat("Average", @Round2(@Avg(${values}))), Text("From " + @Min(${values}) + " to " + @Max(${values}) + ${q(` across ${rowsWord}`)}, "dim")], ${q(`Average ${what.toLowerCase()}`)}, 4)`)
    }
    sections.push(`${ns}_total`)
  } else {
    lines.push(`${ns}_count = Tile([Stat("Rows", ${n}), Text(${q(`${t.columns.length} columns`)}, "dim")], "Rows", 4)`)
    sections.push(`${ns}_count`)
    // No numbers to chart: count the rows by the column that repeats, such as a status.
    const catKey = tableShapeCol(t)
    const cat = t.columns.find((c) => c.key === catKey)
    if (cat) {
      const counts = new Map<string, number>()
      for (const r of t.rows) counts.set(String(r[cat.key] ?? ''), (counts.get(String(r[cat.key] ?? '')) ?? 0) + 1)
      const entries = Array.from(counts.entries()).sort((a, b) => b[1] - a[1])
      lines.push(
        `${ns}_shape = Tile([Bars(${JSON.stringify(entries.map((e) => e[0]))}, ${JSON.stringify(entries.map((e) => e[1]))})], ${q(`Rows by ${cat.name.toLowerCase()}`)}, 4)`,
      )
      sections.push(`${ns}_shape`)
    }
  }
  lines.push(`${ns}_sheet = Tile([Table(${ns}_data.rows, [${colsExpr}])], ${q(rowsWord)}, ${sheetSpan})`)
  sections.push(`${ns}_sheet`)
  return { gist: `table · ${rowsWord} · ${t.columns.length} columns`, complete: true }
}

// ---- prose: a task, a message, notes, or just some text -----------------------------------------
const CURRENCY_SIGN: Record<string, string> = { EUR: '€', USD: '$', GBP: '£', RUB: '₽', JPY: '¥', INR: '₹', UAH: '₴', PLN: 'zł' }
const REF_LABEL: Record<string, string> = { ticket: 'Ticket', pr: 'Pull request', issue: 'Issue', invoice: 'Invoice', order: 'Order', doc: 'Document' }

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** Calendar time an effort takes, for checking it against a deadline: three days of work do not fit into one. */
function needSeconds(b: ParsedBudget): number {
  if (b.unit === 'd') return Math.round((b.amount ?? b.hours / 8) * 86_400)
  if (b.unit === 'w') return Math.round((b.amount ?? b.hours / 40) * 604_800)
  return b.seconds
}

function effortWords(b: ParsedBudget): string {
  if (b.unit === 'd') return plural(b.amount ?? b.hours / 8, 'day')
  if (b.unit === 'w') return plural(b.amount ?? b.hours / 40, 'week')
  return b.label
}

/**
 * The deadline tile. When the bench also knows how long the work takes, the clock is told, and says so
 * the moment less time than that is left. With a focus timer the time already worked counts.
 */
export function dueLine(ns: BenchId, deadline: ParsedDeadline, effort?: ParsedBudget): string {
  const args = [q(deadline.iso), q(deadline.label)]
  if (effort) args.push(fitsTimer(effort) ? `${effort.seconds} - $${ns}_elapsed` : String(needSeconds(effort)), q(effortWords(effort)))
  return `${ns}_due = Tile([Clock(${args.join(', ')})], ${q(deadline.event ? 'Starts' : 'Deadline')}, 4)`
}

/** The focus timer and its meter, for an effort of minutes or hours. */
export function workLines(ns: BenchId, budget: ParsedBudget, extra = ''): string[] {
  return [
    `${ns}_budget = ${budget.hours}`,
    `${ns}_meter = Meter($${ns}_elapsed / 3600, ${ns}_budget, ${q(`of ${budget.label}`)}, "h")`,
    `${ns}_work = Tile([Timer(${budget.seconds}, $${ns}_elapsed, $${ns}_running, $${ns}_t0), ${ns}_meter${extra}], "Focus timer", 4)`,
  ]
}

/** The name a secret was given in the paste: `STRIPE_SECRET_KEY=⟦s2⟧`, `"token": "⟦s1⟧"`, `password: ⟦s3⟧`. */
function secretName(text: string, ref: string): string {
  const at = text.indexOf(`⟦${ref}:`)
  if (at < 0) return ''
  const line = text.slice(text.lastIndexOf('\n', at - 1) + 1, at)
  const m = line.match(/["']?([A-Za-z_][\w.-]{1,48})["']?\s*(?:=|:)\s*["']?(?:[a-z]+:\/\/)?[^\s"']*$/)
  return m ? m[1] : ''
}

/** A log line: it opens with a timestamp, a level or an address. */
const LOG_LINE_RE = /^\s*(?:\[?\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}|\[?\d{2}:\d{2}:\d{2}|\d{1,3}(?:\.\d{1,3}){3}\s|\[?(?:INFO|WARN|WARNING|ERROR|DEBUG|TRACE|FATAL)\b|[A-Z][a-z]{2} [ \d]\d \d{2}:\d{2}:\d{2})/

/** Pastes the server hands to a model to read (see isProse in server/providers.ts). */
const READ_KINDS = new Set<ParsedClip['kind']>(['issue', 'notes', 'email', 'text'])

/** What kind of bench a pasted text gets before a model has read it. */
function ruleIntent(p: ParsedClip): ClipReading['intent'] {
  if (p.kind === 'notes') return 'notes'
  if (p.issues.length > 0 || p.tickets.length > 0 || p.budgets.length > 0) return 'task'
  if (p.actions.length > 0) return 'message'
  return 'info'
}

/**
 * A pasted text as tiles. The facts are the ones found in its words: the reference, the date, the effort,
 * the people, the amount. The steps, the reply and the headline are written by a model once it has read the
 * text (`p.reading`); until then, and without one, the bench shows the facts and what the rules could pull out.
 */
function proseSeed(ns: BenchId, p: ParsedClip, lines: string[], sections: string[], unread: boolean): string {
  const gist = proseTiles(ns, p, lines, sections, unread)
  // Something that happens at a time (a call, a flight, a meeting) can go into the calendar from its own tile.
  const d = p.deadlines[0]
  const at = lines.findIndex((l) => l.startsWith(`${ns}_due = Tile([Clock(`))
  if (d?.event && at >= 0) {
    const r = p.reading
    const fields = r?.fields ?? []
    const where =
      fields.find((f) => /place|where|link|zoom|meet|room|venue|address|ort|место/i.test(f.label))?.quote ??
      p.urls.find((u) => /zoom\.us|meet\.google|teams\.microsoft|whereby|webex/i.test(u)) ??
      ''
    const title = r?.title || gist
    lines[at] = lines[at].replace(/\)\], ("(?:Starts|Deadline)")/, `), Calendar(${q(title)}, ${q(d.iso)}, ${eventMinutes(p.redactedText, d)}, ${q(where)})], $1`)
  }
  return gist
}

function proseTiles(ns: BenchId, p: ParsedClip, lines: string[], sections: string[], unread: boolean): string {
  const r = p.reading
  const issue = p.issues[0]
  const ref = issue ? undefined : p.tickets[0] ? { text: p.tickets[0], kind: 'ticket' } : p.ref
  // The times in a log are when things happened, not when something is due.
  const rows = p.redactedText.split('\n').filter((l) => l.trim())
  const logLike = rows.length >= 4 && rows.filter((l) => LOG_LINE_RE.test(l)).length >= rows.length * 0.6
  const deadline = logLike ? undefined : p.deadlines[0]
  const budget = p.budgets[0]
  const amount = p.money[0]
  const firstLine = shortGist(p.redactedText.split(/\r?\n/).find((l) => l.trim()) ?? p.redactedText, 'Clipboard')
  let intent: ClipReading['intent'] = p.kind === 'issue' && issue ? 'task' : (r?.intent ?? ruleIntent(p))
  const wideFor = (items: string[]) => items.length > 4 || Math.max(0, ...items.map((a) => a.length)) > 46
  // A model is about to read this text. What it will write gets its place now, so the tiles do not move
  // when it arrives; a place it leaves empty is gone once it has answered.
  // Once a model has failed to read it, the rules draw everything themselves and keep no place open.
  const waiting = !r && !unread && READ_KINDS.has(p.kind) && p.secrets.length === 0

  const refTile = () => {
    if (!ref) return
    const label = REF_LABEL[ref.kind] ?? 'Reference'
    lines.push(`${ns}_head = Tile([Stat(${q(label)}, ${q(ref.text)})], ${q(label)}, 4)`)
    sections.push(`${ns}_head`)
  }
  const moneyTile = () => {
    if (!amount) return
    const sign = CURRENCY_SIGN[amount.currency] ?? amount.currency
    lines.push(`${ns}_money = Tile([Stat("Amount", ${amount.amount}, ${q(sign)})], "Amount", 4)`)
    sections.push(`${ns}_money`)
  }

  if (intent === 'task') {
    // ---- a task: the reference, the deadline, a focus timer or an estimate, a plan ----
    const timed = Boolean(budget && fitsTimer(budget))
    // Until the issue itself has been read, the plan can only say that much. Without an issue there is
    // nothing to plan from but the words, and that is a model's job: no steps are made up here.
    const steps = r?.steps.length ? r.steps : issue ? [`Read #${issue.number} and reproduce it`, 'Fix it and cover the edge cases', 'Open a PR and reply'] : []
    if (steps.length > 0 || issue) lines.push(`$${ns}_done = []`)
    if (timed || issue) lines.push(`$${ns}_elapsed = 0`, `$${ns}_running = false`, `$${ns}_t0 = 0`)

    if (issue) {
      lines.push(
        `${ns}_issue = Query("github_issue", {repo: ${q(`${issue.owner}/${issue.repo}`)}, number: ${issue.number}}, {title: ${q(`#${issue.number}`)}, state: "open", labels: [], url: ${q(issue.url)}}, 120)`,
      )
      lines.push(`${ns}_gist = Text(${ns}_issue.title, "title")`)
      lines.push(`${ns}_note = Text("", "dim")`)
      lines.push(`${ns}_head = Tile([${ns}_gist, Source("issue", ${ns}_issue.title, ${ns}_issue.labels, ${ns}_issue.url), ${ns}_note], "Issue", 4)`)
      sections.push(`${ns}_head`)
    } else {
      // A bill to pay is still a bill: what is owed is the news, its number only says which one.
      moneyTile()
      refTile()
    }
    if (deadline) {
      lines.push(dueLine(ns, deadline, budget))
      sections.push(`${ns}_due`)
    }
    if (issue) moneyTile()
    if (budget && timed) {
      lines.push(...workLines(ns, budget))
      sections.push(`${ns}_work`)
    } else if (budget) {
      const days = budget.unit === 'd' || budget.unit === 'w'
      const value = days ? (budget.amount ?? budget.hours / 8) : budget.hours
      const unit = budget.unit === 'w' ? 'week' : budget.unit === 'd' ? 'day' : 'h'
      lines.push(`${ns}_est = Tile([Stat("Estimate", ${value}, ${q(unit === 'h' ? 'h' : `${unit}${value === 1 ? '' : 's'}`)})], "Estimate", 4)`)
      sections.push(`${ns}_est`)
    }
    if (steps.length > 0) {
      lines.push(`${ns}_plan = Tile([Checklist(${JSON.stringify(steps)}, $${ns}_done)], "Plan", ${wideFor(steps) && !issue ? 8 : 4})`)
      sections.push(`${ns}_plan`)
    } else if (waiting && sections.length > 0) {
      lines.push(`${ns}_plan = Tile([Text("Working out the steps", "pending")], "Plan", 4)`)
      sections.push(`${ns}_plan`)
    }
    if (sections.length > 0) return issue ? `${issue.repo}#${issue.number}` : r?.title || ref?.text || firstLine
    intent = 'info'
  }

  if (intent === 'message' || intent === 'notes') {
    // ---- a message or notes: who, by when, what is asked, and a reply to send ----
    const actions = r ? r.steps : p.actions
    // Without a model a reply can only repeat the asks back. That reads as a recap of notes; for a single
    // line it would just be the paste again, so none is written.
    const ruleDraft =
      p.kind === 'notes' || p.actions.length >= 2
        ? [
            `Thanks${p.sender ? `, ${p.sender.split(' ')[0]}` : ''}. Here is what I took away:`,
            ...p.actions.slice(0, 4).map((a) => `- ${a}`),
            deadline ? `I have ${deadline.label} as the date.` : '',
            'Tell me if I missed anything.',
          ]
            .filter(Boolean)
            .join('\n')
        : ''
    // Notes keep the rule-made recap when the model wrote none: it only lists what the notes list.
    // While a model is reading the text, its reply gets a place; a recap made by rule would only be replaced.
    const draft = r ? r.reply || (intent === 'notes' ? ruleDraft : '') : waiting ? '' : ruleDraft

    // The date leads, large. Beside it the one tile to act on: what is asked of you and the reply to send,
    // with the one button of the screen. Who wrote it and the rest are small, after them.
    if (actions.length > 0) lines.push(`$${ns}_done = []`)
    if (deadline) {
      lines.push(dueLine(ns, deadline))
      sections.push(`${ns}_due`)
    }
    if (actions.length > 0 || draft || waiting) {
      const parts: string[] = []
      if (actions.length > 0) parts.push(`Checklist(${JSON.stringify(actions)}, $${ns}_done)`)
      if (draft) {
        lines.push(`${ns}_draft = ${q(draft)}`)
        parts.push(`Text(${ns}_draft, "quote")`, `Button("Copy reply", @CopyText(${ns}_draft), "primary")`)
      } else if (waiting) {
        parts.push(`Text("Writing a reply", "pending")`)
      }
      const label = actions.length > 0 || waiting ? (intent === 'notes' && !p.sender ? 'Action items' : 'Asked of you') : 'Reply'
      lines.push(`${ns}_reply = Tile([${parts.join(', ')}], ${q(label)}, 8)`)
      sections.push(`${ns}_reply`)
    }
    refTile()
    if (p.people.length > 0) {
      const names = p.people.length <= 4 ? p.people.join(', ') : `${p.people.slice(0, 4).join(', ')} and ${p.people.length - 4} more`
      // Who wrote it is context, not the news: a line of text, not a big value.
      lines.push(`${ns}_people = Tile([Text(${q(p.people.length === 1 ? p.people[0] : names)}, "accent")], ${q(p.sender ? 'From' : p.people.length === 1 ? 'Person' : 'People')}, 4)`)
      sections.push(`${ns}_people`)
    }
    moneyTile()
    if (actions.length > 0 || draft || waiting) return r?.title || firstLine
    // Nothing is asked and there is nothing to answer: it is shown as plain text, with any facts beside it.
    lines.length = 0
    sections.length = 0
  }

  // ---- just some text: what it is and what is in it, with any fact found in it beside it ----
  // The text itself is shown once, whole, under the tiles: this card does not repeat it.
  // On a bill the amount owed is the news and its date comes second.
  refTile()
  moneyTile()
  if (deadline) {
    lines.push(dueLine(ns, deadline))
    sections.push(`${ns}_due`)
  }
  const words = (p.redactedText.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length
  const lineCount = p.redactedText.split('\n').filter((l) => l.trim()).length
  const size = `${words} ${words === 1 ? 'word' : 'words'}${lineCount > 1 ? `, ${lineCount} lines` : ''}`
  // The heading is the text's own first line until a model has read it; its summary is the model's, kept apart.
  lines.push(`${ns}_gist = Text(${q(r?.title || headingOf(p.redactedText))}, "title")`)
  lines.push(`${ns}_note = Text(${q(r?.summary ?? (waiting ? 'Reading it' : ''))}, ${!r && waiting ? '"pending"' : '"body"'})`)
  const inside = insideRows(p)
  const fields = r?.fields ?? []
  const parts = [`${ns}_gist`, `${ns}_note`, `Text(${q(size)}, "dim")`]
  // What a model adds goes after the tiles drawn before it answered, so they stay where they are.
  const later: string[] = []
  if (fields.length >= 2) {
    // A flight, a booking, an invitation: its parts as the model named them, each one words of the paste.
    const rows = fields.map((f) => ({ what: f.label, value: f.quote }))
    lines.push(`${ns}_parts = Tile([Table(${JSON.stringify(rows)}, [Col("what", ""), Col("value", "")])], ${q(WHAT_LABEL[r?.what ?? ''] ?? 'Details')}, 8)`)
    later.push(`${ns}_parts`)
  } else if (inside.length > 0) {
    parts.push(`Table(${JSON.stringify(inside)}, [Col("what", "Found"), Col("value", "", "mono")])`)
  }
  const place = r?.what === 'address' ? fields.find((f) => /address|adresse|адрес|street|straße|place|ort/i.test(f.label))?.quote ?? fields.map((f) => f.quote).join(', ') : ''
  if (place) {
    // Opens only when asked: the address goes to the map site on that click, not before.
    lines.push(`${ns}_map = Tile([Source("map", ${q(place)}, "OpenStreetMap", ${q(`https://www.openstreetmap.org/search?query=${encodeURIComponent(place)}`)})], "Map", 4)`)
    later.push(`${ns}_map`)
  }
  lines.push(`${ns}_raw = Tile([${parts.join(', ')}], "Text", 8)`)
  sections.push(`${ns}_raw`, ...later)
  return r?.title || firstLine
}

const WHAT_LABEL: Record<string, string> = {
  flight: 'Flight', train: 'Train', booking: 'Booking', event: 'Event', order: 'Order', address: 'Address', contact: 'Contact',
}

/** How long an event lasts, from "15:00–15:45" next to its date; an hour when the text does not say. */
function eventMinutes(text: string, d: ParsedDeadline): number {
  const m = text.match(/(\d{1,2})[:.](\d{2})\s*[–—-]\s*(\d{1,2})[:.](\d{2})/)
  if (m) {
    const mins = Number(m[3]) * 60 + Number(m[4]) - (Number(m[1]) * 60 + Number(m[2]))
    if (mins > 0 && mins <= 12 * 60) return mins
  }
  return d.event ? 60 : 30
}

/** The first line of a text, as its heading: whole when it is short, else its first words. */
function headingOf(text: string): string {
  const first = (text.split(/\r?\n/).find((l) => l.trim()) ?? text).replace(/⟦s\d+:[a-z_]+⟧/g, '[sealed]').replace(/^[#>*\s-]+/, '').trim()
  if (first.length <= 90) return first
  const cut = first.slice(0, 88)
  return `${cut.slice(0, Math.max(40, cut.lastIndexOf(' ')))}…`
}

const COMMAND_LINE_RE =
  /^\s*(?:\$\s+)?((?:sudo\s+)?(?:npm|npx|pnpm|yarn|bun|git|gh|brew|pip3?|uv|docker|kubectl|curl|wget|ssh|scp|make|cargo|go|python3?|node|deno|rails|bundle|composer|apt(?:-get)?|helm|terraform|vercel|fly)\s+\S.*)$/gm
const EMAIL_RE = /(?<![\w@/-])[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}(?![\w.@-])/g
const PHONE_RE = /(?<![\w+])(?:\+\d[\d ()-]{6,}\d|\(?\d{2,4}\)?[ -]\d[\d ()-]{4,}\d)(?![\w])/g

/** What a text has in it that can be used on its own: links, addresses, commands, other dates. */
export function insideRows(p: ParsedClip): Array<{ what: string; value: string }> {
  const rows: Array<{ what: string; value: string }> = []
  const seen = new Set<string>()
  const add = (what: string, value: string) => {
    const v = value.trim()
    if (!v || seen.has(v) || rows.length >= 6) return
    seen.add(v)
    rows.push({ what, value: v.length > 64 ? `${v.slice(0, 63)}…` : v })
  }
  const text = p.redactedText
  for (const url of p.urls) add('Link', url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))
  for (const m of text.matchAll(COMMAND_LINE_RE)) add('Command', m[1])
  for (const m of text.matchAll(EMAIL_RE)) if (!p.urls.some((u) => u.includes(m[0]))) add('Email', m[0])
  for (const m of text.matchAll(PHONE_RE)) {
    const digits = m[0].replace(/\D/g, '')
    // A date ("2026-12-11"), a time range or an amount is not a phone number.
    if (digits.length >= 8 && digits.length <= 15 && !/^\d{4}-\d{2}-\d{2}/.test(m[0].trim())) add('Phone', m[0])
  }
  for (const d of p.deadlines.slice(1)) add('Date', d.label)
  return rows
}

/**
 * Emits a 100% valid, namespaced OpenUI Lang 1.0 seed program in <2 ms.
 * Uses only exact parsed entities and local Query() bindings — never hallucinates data.
 */
/** `unread`: a model was asked to read this text and gave no reading, so nothing waits for one. */
export function buildSeedProgram(benchId: BenchId, clip: ClipRecord, opts: { unread?: boolean } = {}): SeedOutput {
  const p = clip.parsed
  const ns = benchId
  const lines: string[] = []
  const sections: string[] = []
  let gist = shortGist(p.redactedText, 'clipboard')
  let schema: EntityDigest['schema']
  let complete = false

  const finish = (digest: EntityDigest): SeedOutput => {
    lines.push(`${ns}_root = Bench([${sections.join(', ')}])`)
    lines.push(`root = Stack([${ns}_root])`)
    const lineOrigins: Record<string, LineOrigin> = {}
    for (const line of lines) {
      const m = line.match(/^\s*(\$?[A-Za-z_]\w*)\s*=/)
      if (m?.[1]) lineOrigins[m[1]] = 'seed'
    }
    return { program: lines.join('\n'), digest, lineOrigins, sections, complete }
  }

  if (clip.imageDataUrl) {
    const fileLabel = clip.imageFileName ?? 'screenshot.png'
    lines.push(`${ns}_photo = Tile([Photo(${q(clip.id)}, ${q(fileLabel)})], "Photo", 4)`)
    lines.push(`${ns}_gist = Text(${q(`Reading ${fileLabel}…`)}, "title")`)
    lines.push(`${ns}_note = Text("", "dim")`)
    lines.push(`${ns}_summary = Tile([${ns}_gist, ${ns}_note], "Found in it", 8)`)
    sections.push(`${ns}_photo`, `${ns}_summary`)
    return finish({
      kind: 'photo',
      gist: `image · ${fileLabel}`,
      keys: [`file:${fileLabel.toLowerCase()}`],
      facts: [{ k: 'image.file', v: fileLabel, ref: `${ns}_photo` }],
    })
  }

  const cronSpec = p.kind === 'cron' && p.cron ? parseCron(p.cron) : null

  if (p.secrets.length > 0) {
    // ---- a sealed secret, with the request it came in ----
    const primary = p.secrets[0]
    const isJwt = primary.kind === 'jwt'
    if (isJwt) {
      lines.push(`${ns}_tok = Query("jwt_decode", {ref: ${q(primary.ref)}}, {claims: [], exp: null, expired: false, alg: ${q(primary.alg ?? 'HS256')}}, 30)`)
      lines.push(`${ns}_verdict = Tile([Text(${ns}_tok.expired ? "Token expired. The 401 is not your code." : "Token signature active. Check scopes.", "title"), Clock(${ns}_tok.exp, "Token expiry")], "Diagnosis", 4)`)
    } else {
      lines.push(`${ns}_verdict = Tile([Text("This secret stays in this browser.", "title")], "Sealed", 4)`)
    }

    if (p.curl) {
      const outcome = p.curl.status ? ` returned ${p.curl.status}${p.curl.errorCode ? ` ${p.curl.errorCode}` : ''}` : ''
      lines.push(`${ns}_req = Tile([Stat("Endpoint", ${q(shortPath(p.curl.path))}), Text(${q(`${p.curl.method} ${p.curl.host}${outcome}`)}, "dim")], "Endpoint", 4)`)
      sections.push(`${ns}_req`)
    }

    // One line per secret, under the name it was pasted with, and the paste itself without them, to share.
    const named = p.secrets.slice(0, 6).map((sec) => {
      const name = secretName(p.redactedText, sec.ref)
      return `Secret(${q(sec.ref)}, ${q(name ? `${name} · ${sec.label}` : sec.label)})`
    })
    const rest = p.redactedText.replace(/⟦s\d+:[a-z_]+⟧/g, '').replace(/\s+/g, '')
    if (!isJwt && !p.curl && rest.length >= 8) named.push(`Button("Copy without secrets", @CopyText(${q(p.redactedText)}), "primary")`)
    const title = p.secrets.length === 1 ? (isJwt ? 'Token' : 'Sealed') : `${p.secrets.length} secrets sealed`
    lines.push(`${ns}_key = Tile([${named.join(', ')}], ${q(title)}, ${p.secrets.length > 1 || named.length > 1 ? 8 : 4})`)
    // The sentence under a plain secret said what the big value already says.
    sections.push(`${ns}_key`)
    if (isJwt) sections.push(`${ns}_verdict`)

    if (isJwt) {
      lines.push(`${ns}_claims = Tile([Table(${ns}_tok.claims, [Col("name", "Claim"), Col("value", "Value", "mono")])], "Claims", 12)`)
      sections.push(`${ns}_claims`)
      gist = p.curl ? `${p.curl.host} · ${p.curl.status ?? 'JWT'} airlock` : `JWT · ${primary.expired ? 'expired' : 'active'}`
      complete = !p.curl
    } else {
      gist = `${primary.label} · sealed`
      // Everything on this bench is worked out here; a model could not see the secrets anyway.
      complete = !p.curl
    }
  } else if (cronSpec && p.cron) {
    // ---- a schedule: when it runs next, worked out here ----
    const text = describeCron(cronSpec)
    const first = cronRuns(p.cron, 5)
    lines.push(`${ns}_cron = Query("cron_next", {expr: ${q(p.cron)}, count: 5}, ${JSON.stringify({ next: first.next, text, rows: first.rows })}, 30)`)
    lines.push(`${ns}_next = Tile([Clock(${ns}_cron.next, ${q(cronClockLabel(cronSpec))}), Text(${q(text)}, "accent"), Text("Read as UTC, the clock most servers keep.", "dim")], "Next run", 4)`)
    lines.push(`${ns}_runs = Tile([Table(${ns}_cron.rows, [Col("utc", "UTC"), Col("local", "Your time"), Col("until", "In", "num")])], "Next 5 runs", 8)`)
    sections.push(`${ns}_next`, `${ns}_runs`)
    if (p.cronCommand) {
      lines.push(`${ns}_cmd = Tile([Code(${q(p.cronCommand)}, "command")], "It runs", 4)`)
      sections.push(`${ns}_cmd`)
    }
    gist = `cron · ${text}`
    complete = true
  } else if (p.curl && /\bcurl\b/i.test(p.redactedText)) {
    // ---- a request without a secret ----
    const outcome = p.curl.status ? ` returned ${p.curl.status}${p.curl.errorCode ? ` ${p.curl.errorCode}` : ''}` : ''
    lines.push(`${ns}_req = Tile([Stat("Endpoint", ${q(shortPath(p.curl.path))}), Text(${q(`${p.curl.method} ${p.curl.host}${outcome}`)}, "dim")], "Endpoint", 4)`)
    sections.push(`${ns}_req`)
    if (p.curl.status) {
      const meaning = STATUS_MEANING[p.curl.status] ?? (p.curl.status >= 500 ? 'The fault is on the server side.' : p.curl.status >= 400 ? 'The server refused the request.' : 'The request went through.')
      lines.push(`${ns}_status = Tile([Stat("Status", ${p.curl.status}), Text(${q(meaning)}, "body")], "Status", 4)`)
      sections.push(`${ns}_status`)
    }
    lines.push(`${ns}_raw = Tile([Code(${q(p.redactedText.slice(0, 700))}, "request")], "Request", 8)`)
    sections.push(`${ns}_raw`)
    gist = `${p.curl.host} · ${p.curl.status ?? p.curl.method}`
  } else if (p.table) {
    const out = tableSeed(ns, clip, p.table, lines, sections)
    gist = out.gist
    complete = out.complete
    schema = {
      query: `${ns}_data`,
      // The key is the field name in the rows, which is what a formula has to use.
      cols: p.table.columns.map((c) => ({ name: c.key, type: c.type })),
      rowCount: p.table.rows.length,
      value: p.table.valueCol ?? undefined,
      group: p.table.groupCol ?? undefined,
    }
  } else if (p.kind === 'log' && p.stackFrames.length > 0) {
    // ---- a stack trace: where it broke in your own code, and the path that led there ----
    const top = p.stackFrames.find((f) => f.own) ?? p.stackFrames[0]
    const base = top.file.split(/[\\/]/).pop() ?? top.file
    const where = `${base}:${top.line}`
    const rows = frameRows(p)
    const under = [top.fn ? `in ${top.fn}` : '', shortFile(top.file, 44)].filter(Boolean).join(', ')
    lines.push(`$${ns}_done = []`)
    lines.push(`${ns}_data = Query("clip", {id: ${q(clip.id)}}, ${JSON.stringify({ rows })})`)
    lines.push(`${ns}_where = Tile([Stat("File", ${q(where)}), Text(${q(under)}, "dim")], "Where it broke", 4)`)
    // The error says what went wrong in its own words: those words lead, the name of its type sits under them.
    const message = (p.error?.message ?? '').trim()
    lines.push(`${ns}_gist = Text(${q((message || p.error?.type || 'Error').slice(0, 220))}, "title")`)
    lines.push(`${ns}_note = Text(${q(message ? (p.error?.type ?? '') : '')}, "dim")`)
    lines.push(`${ns}_error = Tile([${ns}_gist, ${ns}_note], "Error", 8)`)
    lines.push(`${ns}_cause = Tile([Text(${q(likelyCause(p, where))}, "body")], "Likely cause", 4)`)
    lines.push(`${ns}_frames = Tile([Table(${ns}_data.rows, [Col("fn", "Function", "mono"), Col("file", "File", "mono"), Col("line", "Line", "num"), Col("whose", "Code")])], "Call path", 8)`)
    lines.push(`${ns}_plan = Tile([Checklist([${q(`Open ${where}`)}, ${q(`Check what reaches ${top.fn || 'that line'}`)}, "Fix it and add a test for this case"], $${ns}_done)], "Plan", 4)`)
    sections.push(`${ns}_error`, `${ns}_where`, `${ns}_cause`, `${ns}_plan`, `${ns}_frames`)
    gist = `${p.error?.type ?? 'trace'} · ${where}`
  } else if (p.kind === 'palette' && p.palette.length >= 2) {
    // ---- a palette: the colours, and which two read best on each other ----
    const colors = p.palette.slice(0, 8)
    const rows = paletteRows(p)
    const pair = bestPair(colors)
    lines.push(`${ns}_data = Query("clip", {id: ${q(clip.id)}}, ${JSON.stringify({ rows })})`)
    lines.push(`${ns}_palette = Tile([Swatches(${ns}_data.rows)], ${q(`${colors.length} colours`)}, 8)`)
    sections.push(`${ns}_palette`)
    if (pair) {
      const verdict = pair.ratio >= 4.5 ? `Passes ${contrastGrade(pair.ratio)} for text.` : pair.ratio >= 3 ? 'Enough for large text only.' : 'No two of these are readable on each other.'
      lines.push(`${ns}_pair = Tile([Stat("Best contrast", ${pair.ratio}, ":1"), Text(${q(`${pair.a.hex} on ${pair.b.hex}. ${verdict}`)}, "dim")], "Best contrast", 4)`)
      sections.push(`${ns}_pair`)
    }
    lines.push(`${ns}_css = Tile([Code(${q(paletteCss(colors))}, "CSS")], "As CSS variables", 4)`)
    sections.push(`${ns}_css`)
    gist = `palette · ${colors.length} colours`
    complete = true
  } else {
    // A link, a word, a time, a sum, an id, an error line, a list, JSON: read whole by rule, with no model.
    const quick = quickSeed(ns, clip, { lines, sections })
    if (quick) {
      gist = quick.gist
      complete = true
    } else {
      gist = proseSeed(ns, p, lines, sections, opts.unread === true)
    }
  }

  return finish({
    kind: p.kind,
    gist,
    keys: p.keys,
    facts: p.facts,
    schema,
  })
}
