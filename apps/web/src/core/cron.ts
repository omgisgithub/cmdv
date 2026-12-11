/**
 * Five-field cron, read exactly: no model is involved in saying when a job runs.
 * Times are UTC, the clock most servers and CI runners keep.
 */
export interface CronField {
  values: number[]
  any: boolean
  /** Set when the field is a bare step, a star followed by a slash and a number. */
  step: number | null
}

export interface CronSpec {
  source: string
  minute: CronField
  hour: CronField
  dom: CronField
  month: CronField
  dow: CronField
}

const MACROS: Record<string, string> = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const MONTH_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAY_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function parseField(src: string, min: number, max: number, names?: string[]): CronField | null {
  const out = new Set<number>()
  const num = (raw: string): number | null => {
    const t = raw.toLowerCase()
    if (names) {
      const idx = names.indexOf(t.slice(0, 3))
      if (idx >= 0 && /^[a-z]+$/.test(t)) return idx + (names === MONTHS ? 1 : 0)
    }
    if (!/^\d+$/.test(t)) return null
    return Number(t)
  }

  for (const part of src.split(',')) {
    const [range, stepRaw] = part.split('/')
    if (range === undefined || range === '') return null
    const step = stepRaw === undefined ? 1 : Number(stepRaw)
    if (!Number.isInteger(step) || step < 1) return null

    let lo: number
    let hi: number
    if (range === '*') {
      lo = min
      hi = max
    } else if (range.includes('-')) {
      const [a, b] = range.split('-')
      const na = num(a ?? '')
      const nb = num(b ?? '')
      if (na === null || nb === null) return null
      lo = na
      hi = nb
    } else {
      const n = num(range)
      if (n === null) return null
      lo = n
      // "5/15" means from 5 to the end, every 15.
      hi = stepRaw === undefined ? n : max
    }
    // Sunday is both 0 and 7.
    const top = names === DAYS ? 7 : max
    if (lo < min || hi > top || lo > hi) return null
    for (let v = lo; v <= hi; v += step) out.add(names === DAYS && v === 7 ? 0 : v)
  }

  const values = Array.from(out).sort((a, b) => a - b)
  if (values.length === 0) return null
  const stepOnly = src.match(/^\*\/(\d+)$/)
  return { values, any: src === '*', step: stepOnly ? Number(stepOnly[1]) : null }
}

export function parseCron(expr: string): CronSpec | null {
  const clean = expr.trim().toLowerCase()
  const source = MACROS[clean] ?? expr.trim()
  const parts = source.split(/\s+/)
  if (parts.length !== 5) return null
  const minute = parseField(parts[0], 0, 59)
  const hour = parseField(parts[1], 0, 23)
  const dom = parseField(parts[2], 1, 31)
  const month = parseField(parts[3], 1, 12, MONTHS)
  const dow = parseField(parts[4], 0, 6, DAYS)
  if (!minute || !hour || !dom || !month || !dow) return null
  return { source, minute, hour, dom, month, dow }
}

/** The next run times after `fromMs`, as UTC epoch milliseconds. */
export function nextCronRuns(spec: CronSpec, fromMs: number, count = 5): number[] {
  const out: number[] = []
  const from = new Date(fromMs)
  let day = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate())
  // Eight years covers a 29 February schedule.
  for (let i = 0; i < 366 * 8 && out.length < count; i += 1, day += 86_400_000) {
    const d = new Date(day)
    if (!spec.month.values.includes(d.getUTCMonth() + 1)) continue
    const domOk = spec.dom.values.includes(d.getUTCDate())
    const dowOk = spec.dow.values.includes(d.getUTCDay())
    // When both the day of the month and the weekday are given, cron runs on either.
    const dayOk = spec.dom.any ? dowOk : spec.dow.any ? domOk : domOk || dowOk
    if (!dayOk) continue
    for (const h of spec.hour.values) {
      for (const m of spec.minute.values) {
        const t = day + h * 3_600_000 + m * 60_000
        if (t > fromMs) {
          out.push(t)
          if (out.length >= count) return out
        }
      }
    }
  }
  return out
}

const two = (n: number) => String(n).padStart(2, '0')

function joinWords(items: string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  if (items.length === 2) return `${items[0]} and ${items[1]}`
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

/** "Monday to Friday" for an unbroken run, "Monday and Thursday" otherwise. */
function nameRun(values: number[], names: string[], offset = 0): string {
  const unbroken = values.length >= 3 && values.every((v, i) => i === 0 || v === values[i - 1] + 1)
  if (unbroken) return `${names[values[0] - offset]} to ${names[values[values.length - 1] - offset]}`
  return joinWords(values.map((v) => names[v - offset] ?? String(v)))
}

function timePart(spec: CronSpec): { text: string; fixed: boolean } {
  const { minute, hour } = spec
  if (minute.any && hour.any) return { text: 'Every minute', fixed: false }
  if (minute.step && hour.any) return { text: `Every ${minute.step} minutes`, fixed: false }
  if (hour.any && minute.values.length === 1) {
    return { text: minute.values[0] === 0 ? 'Every hour, on the hour' : `Every hour, at minute ${minute.values[0]}`, fixed: false }
  }
  if (hour.step && minute.values.length === 1) {
    const at = minute.values[0] === 0 ? '' : `, at minute ${minute.values[0]}`
    return { text: `Every ${hour.step} hours${at}`, fixed: false }
  }
  if (minute.values.length === 1 && hour.values.length <= 4) {
    return { text: `At ${joinWords(hour.values.map((h) => `${two(h)}:${two(minute.values[0])}`))}`, fixed: true }
  }
  if (minute.step && hour.values.length === 1) {
    return { text: `Every ${minute.step} minutes from ${two(hour.values[0])}:00 to ${two(hour.values[0])}:59`, fixed: false }
  }
  if (minute.any && hour.values.length === 1) {
    return { text: `Every minute from ${two(hour.values[0])}:00 to ${two(hour.values[0])}:59`, fixed: false }
  }
  const mins = minute.any ? 'every minute' : minute.step ? `every ${minute.step} minutes` : `minute ${joinWords(minute.values.map(String))}`
  const hrs = hour.step ? `every ${hour.step} hours` : `hour ${joinWords(hour.values.map((h) => two(h)))}`
  return { text: `At ${mins} of ${hrs}`, fixed: false }
}

/** A cron expression in plain words, e.g. "At 09:00, Monday to Friday". */
export function describeCron(spec: CronSpec): string {
  const time = timePart(spec)
  const days: string[] = []
  if (!spec.dow.any) {
    const run = nameRun(spec.dow.values, DAY_FULL)
    days.push(run.includes(' to ') ? run : `on ${run}`)
  }
  if (!spec.dom.any) {
    const list = joinWords(spec.dom.values.map(String))
    days.push(`on ${spec.dom.values.length === 1 ? 'day' : 'days'} ${list} of the month`)
  }
  const dayText = days.join(' or ')
  const monthText = spec.month.any ? '' : `in ${nameRun(spec.month.values, MONTH_FULL, 1)}`

  let out = time.text
  if (dayText) out += dayText.startsWith('on ') ? ` ${dayText}` : `, ${dayText}`
  else if (time.fixed && !monthText) out += ' every day'
  if (monthText) out += ` ${monthText}`
  return out
}

/** The clock time of a schedule that always fires at one time of day, e.g. "09:00 UTC". */
export function cronClockLabel(spec: CronSpec): string {
  if (spec.minute.values.length === 1 && spec.hour.values.length === 1 && !spec.hour.any) {
    return `${two(spec.hour.values[0])}:${two(spec.minute.values[0])} UTC`
  }
  return 'The next run'
}

function utcStamp(ms: number): string {
  const d = new Date(ms)
  return `${DAY_SHORT[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH_SHORT[d.getUTCMonth()]}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`
}

function localStamp(ms: number): string {
  const d = new Date(ms)
  return `${DAY_SHORT[d.getDay()]} ${d.getDate()} ${MONTH_SHORT[d.getMonth()]}, ${two(d.getHours())}:${two(d.getMinutes())}`
}

function untilText(ms: number, now: number): string {
  const total = Math.max(0, Math.round((ms - now) / 60_000))
  const days = Math.floor(total / 1440)
  const hours = Math.floor((total % 1440) / 60)
  const mins = total % 60
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${two(mins)}m`
  return `${mins}m`
}

export interface CronRunsResult {
  next: string | null
  text: string
  rows: Array<{ utc: string; local: string; until: string }>
}

/** What the bench shows for a cron line: the next run and the runs after it, in UTC and in the viewer's own time. */
export function cronRuns(expr: string, count = 5, now = Date.now()): CronRunsResult {
  const spec = parseCron(expr)
  if (!spec) return { next: null, text: '', rows: [] }
  const runs = nextCronRuns(spec, now, count)
  return {
    next: runs[0] !== undefined ? new Date(runs[0]).toISOString() : null,
    text: describeCron(spec),
    rows: runs.map((t) => ({ utc: utcStamp(t), local: localStamp(t), until: untilText(t, now) })),
  }
}
