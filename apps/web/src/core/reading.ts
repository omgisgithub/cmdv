import type { ClipReading, ClipRecord, EntityDigest, EntitySpan, ParsedBudget, ParsedClip, ParsedDeadline } from './types'
import { effortOf, fitsTimer, isBilledHours, readMoments, type EffortUnit } from './when'

/**
 * What a model says is in a pasted text. Every fact comes with the pasted words it was read from (`quote`):
 * a fact whose words are not in the text is thrown away, so nothing on the bench is made up.
 * The model never does date arithmetic: it gives the date in plain English (`when`) and the rules work it out.
 */
export interface Reading {
  lang: string
  intent: ClipReading['intent']
  title: string
  deadline: { quote: string; when: string; kind: 'deadline' | 'event' } | null
  effort: { quote: string; amount: number; unit: EffortUnit } | null
  refs: Array<{ quote: string; kind: string }>
  people: string[]
  money: { quote: string; amount: number; currency: string } | null
  steps: string[]
  reply: string
  summary: string
  /** What the text describes, when it is one thing with parts: a flight, a booking, an address… */
  what: ClipWhat | null
  /** Up to six of its parts, each pinned to the pasted words. */
  fields: Array<{ label: string; quote: string }>
}

export type ClipWhat = 'flight' | 'train' | 'booking' | 'event' | 'order' | 'address' | 'contact'
const WHATS = new Set<ClipWhat>(['flight', 'train', 'booking', 'event', 'order', 'address', 'contact'])

const INTENTS = new Set(['task', 'message', 'notes', 'info'])
const REF_KINDS = new Set(['ticket', 'pr', 'issue', 'invoice', 'order', 'doc', 'other'])
const SEALED_RE = /⟦|⟧/

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

/** Where a quote sits in the text: as written, or with different capitals or spacing. */
export function locate(text: string, quote: string): { start: number; end: number } | null {
  const want = quote.trim()
  if (want.length < 2) return null
  const exact = text.indexOf(want)
  if (exact >= 0) return { start: exact, end: exact + want.length }
  const escaped = want
    .split(/\s+/)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s+')
  const m = new RegExp(escaped, 'iu').exec(text)
  return m ? { start: m.index, end: m.index + m[0].length } : null
}

/** Numbers of two digits or more that a sentence states and the text does not. */
function inventedNumbers(sentence: string, text: string): string[] {
  const have = new Set(text.match(/\d+/g) ?? [])
  return (sentence.match(/\d{2,}/g) ?? []).filter((n) => !have.has(n))
}

/**
 * A model's answer made safe to use: the right shape, nothing longer than a tile can hold,
 * and no fact, step or reply that cites words or numbers the pasted text does not contain.
 */
export function sanitizeReading(raw: unknown, text: string): Reading | null {
  const o = obj(raw)
  if (!o) return null
  const quoted = (v: unknown, max = 80): string => {
    const q = str(v, max)
    if (!q || SEALED_RE.test(q)) return ''
    const at = locate(text, q)
    return at ? text.slice(at.start, at.end) : ''
  }
  const said = (v: unknown, max: number): string => {
    const s = str(v, max)
    return s && !SEALED_RE.test(s) ? s : ''
  }

  const intent = INTENTS.has(String(o.intent)) ? (o.intent as Reading['intent']) : 'info'

  let deadline: Reading['deadline'] = null
  const d = obj(o.deadline)
  if (d) {
    const quote = quoted(d.quote)
    if (quote) deadline = { quote, when: str(d.when, 80), kind: d.kind === 'event' ? 'event' : 'deadline' }
  }

  let effort: Reading['effort'] = null
  const e = obj(o.effort)
  if (e) {
    const quote = quoted(e.quote, 40)
    const amount = Number(e.amount)
    const unit = String(e.unit) as EffortUnit
    // Hours on an invoice line ("12h x €95") were billed, they are not work still to do.
    const at = quote ? locate(text, quote) : null
    const billed = Boolean(at && isBilledHours(text, at.end))
    if (quote && !billed && /\d/.test(quote) && Number.isFinite(amount) && amount > 0 && amount <= 999 && ['m', 'h', 'd', 'w'].includes(unit)) effort = { quote, amount, unit }
  }

  let money: Reading['money'] = null
  const mo = obj(o.money)
  if (mo) {
    const quote = quoted(mo.quote, 40)
    const amount = Number(mo.amount)
    const currency = str(mo.currency, 4).toUpperCase()
    if (quote && /\d/.test(quote) && Number.isFinite(amount) && amount > 0 && /^[A-Z€$£₽¥]{1,4}$/.test(currency)) money = { quote, amount, currency }
  }

  const refs: Reading['refs'] = []
  for (const item of Array.isArray(o.refs) ? o.refs.slice(0, 4) : []) {
    const r = obj(item)
    const quote = r ? quoted(r.quote, 40) : ''
    if (quote && !refs.some((x) => x.quote === quote)) refs.push({ quote, kind: REF_KINDS.has(String(r?.kind)) ? String(r?.kind) : 'other' })
  }

  const people: string[] = []
  for (const item of Array.isArray(o.people) ? o.people.slice(0, 6) : []) {
    const name = quoted(item, 30)
    if (name && !people.includes(name)) people.push(name)
  }

  const steps: string[] = []
  for (const item of Array.isArray(o.steps) ? o.steps.slice(0, 6) : []) {
    const step = said(item, 96).replace(/^[-*•\d.)\s]+/, '').replace(/[.;]+$/, '')
    if (step.length >= 4 && !steps.includes(step) && inventedNumbers(step, text).length === 0) steps.push(step)
  }

  // A reply that states a number the text does not is not sent on anyone's behalf.
  let reply = typeof o.reply === 'string' ? o.reply.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, 600) : ''
  if (SEALED_RE.test(reply) || inventedNumbers(reply, text).length > 0) reply = ''

  // A headline or a summary that is the pasted text again says nothing.
  const bare = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const fresh = (v: string) => (v && bare(v) !== bare(text) ? v : '')

  // The parts of the thing: only those whose value stands in the text as quoted.
  const what = WHATS.has(o.what as ClipWhat) ? (o.what as ClipWhat) : null
  const fields: Reading['fields'] = []
  for (const item of what && Array.isArray(o.fields) ? o.fields.slice(0, 8) : []) {
    const f = obj(item)
    const label = f ? said(f.label, 24).replace(/[:.]+$/, '') : ''
    const quote = f ? quoted(f.quote, 90) : ''
    if (label && quote && fields.length < 6 && !fields.some((x) => x.quote === quote || x.label === label)) fields.push({ label, quote })
  }

  return {
    lang: /^[a-z]{2}$/.test(String(o.lang)) ? String(o.lang) : 'en',
    intent,
    title: fresh(said(o.title, 60).replace(/[.:;,]+$/, '')),
    deadline,
    effort,
    refs,
    people,
    money,
    steps: intent === 'info' ? [] : steps,
    reply: intent === 'message' || intent === 'notes' ? reply : '',
    summary: intent === 'info' ? fresh(said(o.summary, 200)) : '',
    what: fields.length > 0 ? what : null,
    fields,
  }
}

const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end

/**
 * A pasted clip with a model's reading folded in. The facts the rules found stay where the model agrees
 * or where the words themselves say so ("by Friday", "budget 4h"); what the rules could not read comes
 * from the model, pinned to the pasted words; a date or a duration the model does not see as a deadline
 * or an effort is dropped. Null when the reading cannot be used.
 */
export function applyReading(clip: ClipRecord, raw: unknown): ClipRecord | null {
  const p = clip.parsed
  const text = p.redactedText
  const r = sanitizeReading(raw, text)
  if (!r) return null
  const ref = new Date(clip.at)

  let spanSeq = p.spans.length
  const span = (kind: EntitySpan['kind'], at: { start: number; end: number }, tileHint: string): EntitySpan => {
    spanSeq += 1
    const piece = text.slice(at.start, at.end)
    return { id: `sp_m${spanSeq}`, kind, label: piece, start: at.start, end: at.end, raw: piece, tileHint }
  }
  let spans = p.spans.slice()
  const drop = (kind: EntitySpan['kind']) => {
    spans = spans.filter((s) => s.kind !== kind)
  }

  // The date
  let deadlines: ParsedDeadline[] = p.deadlines
  const ruleDue = p.spans.find((s) => s.kind === 'deadline')
  if (r.deadline) {
    const at = locate(text, r.deadline.quote)!
    const event = r.deadline.kind === 'event'
    if (ruleDue && overlaps(ruleDue, at) && p.deadlines[0]) {
      deadlines = [{ ...p.deadlines[0], cued: true, event }, ...p.deadlines.slice(1)]
    } else {
      // Another date than the one the rules picked: one they read too, or one only the model could read.
      const read = readMoments(text, ref).moments.find((m) => overlaps(m, at))
      const iso = read?.iso ?? readMoments(r.deadline.when, ref).moments[0]?.iso ?? readMoments(r.deadline.quote, ref).moments[0]?.iso
      if (iso) {
        const where = read ?? at
        const label = text.slice(where.start, where.end)
        deadlines = [{ iso, label, raw: label, cued: true, event }]
        drop('deadline')
        spans.push(span('deadline', where, 'due'))
      }
    }
  } else if (p.deadlines[0] && !p.deadlines[0].cued) {
    deadlines = []
    drop('deadline')
  }

  // How long it takes
  let budgets: ParsedBudget[] = p.budgets
  const ruleWork = p.spans.find((s) => s.kind === 'budget')
  if (r.effort) {
    const at = locate(text, r.effort.quote)!
    if (ruleWork && overlaps(ruleWork, at) && p.budgets[0]) {
      budgets = [{ ...p.budgets[0], cued: true }, ...p.budgets.slice(1)]
    } else {
      const e = effortOf(r.effort.amount, r.effort.unit)
      const budget: ParsedBudget = { seconds: e.seconds, hours: Math.round((e.seconds / 3600) * 100) / 100, label: e.label, unit: e.unit, amount: e.amount, cued: true }
      budgets = [budget]
      drop('budget')
      spans.push(span('budget', at, fitsTimer(budget) ? 'work' : 'est'))
    }
  } else if (p.budgets[0] && !p.budgets[0].cued) {
    budgets = []
    drop('budget')
  }

  // A reference that is neither a GitHub issue nor a ticket key
  let refFound = p.ref
  if (p.issues.length === 0 && p.tickets.length === 0 && !p.ref) {
    const first = r.refs.find((x) => x.quote.length <= 28 && !/^https?:/i.test(x.quote))
    if (first) {
      refFound = { text: first.quote, kind: first.kind }
      spans.push(span('ticket', locate(text, first.quote)!, 'head'))
    }
  }

  // The people in notes
  let people = p.people
  if (people.length === 0 && r.intent === 'notes' && r.people.length > 0) {
    people = r.people
    spans.push(span('person', locate(text, r.people[0])!, 'people'))
  }

  // An amount the rules did not catch ("4,5 тыс. евро")
  let money = p.money
  if (money.length === 0 && r.money) {
    const code = { '€': 'EUR', $: 'USD', '£': 'GBP', '₽': 'RUB', '¥': 'JPY' }[r.money.currency] ?? r.money.currency
    money = [{ amount: r.money.amount, currency: code, raw: r.money.quote }]
    spans.push(span('money', locate(text, r.money.quote)!, 'money'))
  }

  // A GitHub issue on a one-line ask is always a task: its tiles are the issue, the deadline, the timer and the plan.
  const intent: ClipReading['intent'] = p.kind === 'issue' && p.issues.length > 0 ? 'task' : r.intent
  const kind: EntityDigest['kind'] = intent === 'task' ? 'issue' : intent === 'notes' ? 'notes' : intent === 'message' ? 'email' : 'text'

  const facts = p.facts.filter((f) => f.k !== 'deadline.iso' && f.k !== 'budget.hours')
  if (deadlines[0]) facts.push({ k: 'deadline.iso', v: deadlines[0].iso, ref: 'due' })
  if (budgets[0]) facts.push({ k: 'budget.hours', v: budgets[0].hours, ref: 'work' })

  spans.sort((a, b) => a.start - b.start)
  const parsed: ParsedClip = {
    ...p,
    kind,
    spans,
    deadlines,
    budgets,
    ref: refFound,
    people,
    money,
    facts: facts.slice(0, 12),
    reading: { intent, lang: r.lang, title: r.title, steps: r.steps, reply: r.reply, summary: r.summary, what: r.what, fields: r.fields },
  }
  return { ...clip, parsed }
}
