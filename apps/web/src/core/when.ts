import * as chrono from 'chrono-node'

/**
 * Dates and durations read out of pasted words by rule: no model, no network.
 * English and Russian are read here; any other language reaches these rules through the
 * plain-English wording a model gives for the date it found (see reading.ts).
 */

/** Minutes east of UTC for the zone names people type after an hour. */
const TZ_MAP: Record<string, number> = {
  UTC: 0, GMT: 0, WET: 0, WEST: 60, BST: 60, CET: 60, CEST: 120, EET: 120, EEST: 180, MSK: 180, GST: 240,
  IST: 330, SGT: 480, HKT: 480, JST: 540, KST: 540, AEST: 600, AEDT: 660, NZST: 720, NZDT: 780,
  PST: -480, PDT: -420, PT: -480, MST: -420, MDT: -360, MT: -420, CST: -360, CDT: -300, CT: -360, EST: -300, EDT: -240, ET: -300,
}

const TZ_ABBR_RE = /^[ \t]*\(?([A-Z]{2,5})\)?(?![\p{L}\p{N}])/u
const TZ_OFFSET_RE = /^[ \t]*\(?(?:UTC|GMT)[ \t]*([+-])[ \t]*(\d{1,2})(?::?(\d{2}))?\)?/
const TZ_MOSCOW_RE = /^[ \t]*\(?(?:по[ \t]+)?(?:мск|москве|московскому(?:[ \t]+времени)?|moscow(?:[ \t]+time)?)\)?(?![\p{L}\p{N}])/iu

/** "EOD", "close of business", "к концу дня": the end of a working day, with no hour given. */
const EOD_SRC = String.raw`(?<![\p{L}\p{N}])(?:eod|cob|eob|end of (?:the )?(?:business |working |work )?day|close of (?:business|play)|(?:к|до)\s+конц[ау]\s+(?:рабочего\s+)?дня|в\s+конце\s+(?:рабочего\s+)?дня|конец\s+(?:рабочего\s+)?дня)(?![\p{L}\p{N}])`
const EOW_SRC = String.raw`(?<![\p{L}\p{N}])(?:eow|end of (?:the |this )?week|(?:к|до)\s+конц[ау]\s+(?:этой\s+)?недели|в\s+конце\s+(?:этой\s+)?недели)(?![\p{L}\p{N}])`

const PART_OF_DAY_RE = /\b(?:morning|afternoon|evening|night|noon|midnight|tonight|midday|lunchtime)\b|утр|дн[её]м|вечер|ноч|полдень|полноч|обед/iu
const MORNING_RE = /\bmorning\b|утр/iu
/** "3d", "45m", "2 часа": a length of time on its own is not a moment. */
const BARE_DURATION_RE = /^[~≈]?\s*\d+(?:[.,]\d+)?\s*\p{L}+\.?$/u
const NOW_RE = /^(?:now|right now|сейчас|щас)$/iu
const LEAD_WORD_RE = /^(?:on|by|at|before|until|till|due|в|во|на|к|ко|до)\s+/iu
const DEADLINE_CUE_RE =
  /\b(?:by|before|due|deadline|until|till|no later than|not later than)\b|(?<![\p{L}])(?:до|к|ко|дедлайн\p{L}*|срок\p{L}*|не\s+позже|не\s+позднее)(?![\p{L}])/iu

const END_OF_DAY_HOUR = 18

export interface Moment {
  iso: string
  /** Where the words sit in the text. */
  start: number
  end: number
  text: string
  /** The words say this is a date someone is held to ("by", "due", "до", "EOD"). */
  cued: boolean
  weight: number
}

export interface MomentsRead {
  moments: Moment[]
  /** Every stretch a date was read from, kept or not: a duration inside one ("in 2 hours") is not an effort. */
  taken: Array<{ start: number; end: number }>
}

function localeFor(text: string) {
  if (!/[а-яёіїєґ]/i.test(text)) return [chrono.casual]
  const cyr = /[іїєґ]/i.test(text) ? chrono.uk.casual : chrono.ru.casual
  // Russian text often carries English date words ("дедлайн Friday 5pm PST").
  return /[a-z]{3,}/i.test(text) ? [cyr, chrono.casual] : [cyr]
}

function zoneAfter(rest: string): { offset: number; length: number } | null {
  const off = TZ_OFFSET_RE.exec(rest)
  if (off) {
    const mins = Number(off[2]) * 60 + Number(off[3] ?? 0)
    return { offset: off[1] === '-' ? -mins : mins, length: off[0].length }
  }
  const msk = TZ_MOSCOW_RE.exec(rest)
  if (msk) return { offset: 180, length: msk[0].length }
  const abbr = TZ_ABBR_RE.exec(rest)
  if (abbr && TZ_MAP[abbr[1]] !== undefined) return { offset: TZ_MAP[abbr[1]], length: abbr[0].length }
  return null
}

/** The dates in a text, the one someone is held to first. */
export function readMoments(text: string, ref: Date = new Date()): MomentsRead {
  const taken: MomentsRead['taken'] = []
  const moments: Moment[] = []
  const eods = Array.from(text.matchAll(new RegExp(EOD_SRC, 'giu')), (m) => ({ start: m.index, end: m.index + m[0].length, used: false }))
  const eows = Array.from(text.matchAll(new RegExp(EOW_SRC, 'giu')), (m) => ({ start: m.index, end: m.index + m[0].length }))
  const dayStart = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate()).getTime()
  const within = (list: Array<{ start: number; end: number }>, s: number, e: number) => list.some((x) => s >= x.start && e <= x.end)

  for (const parser of localeFor(text)) {
    for (const res of parser.parse(text, ref, { forwardDate: true })) {
      // The matched words sometimes carry the comma or full stop that follows them.
      const whole = res.text.replace(/[\s,.;:!?]+$/, '')
      const lead = LEAD_WORD_RE.exec(whole)?.[0].length ?? 0
      let start = res.index + lead
      let end = res.index + whole.length
      const piece = text.slice(start, end)
      if (piece.trim().length < 3 || /^\d+$/.test(piece.trim())) continue
      if (taken.some((t) => start < t.end && end > t.start)) continue
      if (BARE_DURATION_RE.test(piece.trim()) || NOW_RE.test(piece.trim())) continue
      // "дня" inside "к концу дня" is part of the phrase, not a date.
      if (within(eods, start, end) || within(eows, start, end)) continue
      taken.push({ start: res.index, end })

      const c = res.start
      const year = c.get('year') ?? ref.getFullYear()
      const month = (c.get('month') ?? ref.getMonth() + 1) - 1
      const day = c.get('day') ?? ref.getDate()
      let hour = c.get('hour') ?? 12
      let minute = c.get('minute') ?? 0
      const hourGiven = c.isCertain('hour')

      // The zone: read by the parser, or typed right after the hour ("14:30 МСК", "10:00 (UTC+3)").
      let offset: number | undefined = c.isCertain('timezoneOffset') ? (c.get('timezoneOffset') ?? undefined) : undefined
      if (offset === undefined && hourGiven) {
        const zone = zoneAfter(text.slice(end))
        if (zone) {
          offset = zone.offset
          end += zone.length
        }
      }

      // A day with no hour is the end of that working day; "EOD Friday" says so in words.
      const eod = eods.find((e) => (e.end <= start && start - e.end <= 4) || (e.start >= end && e.start - end <= 4))
      if (!hourGiven) {
        if (eod) {
          eod.used = true
          start = Math.min(start, eod.start)
          end = Math.max(end, eod.end)
          hour = END_OF_DAY_HOUR
          minute = 0
        } else if (PART_OF_DAY_RE.test(piece)) {
          if (MORNING_RE.test(piece) && hour < 9) hour = 9
        } else {
          hour = END_OF_DAY_HOUR
          minute = 0
        }
      }

      const at = offset !== undefined ? new Date(Date.UTC(year, month, day, hour, minute) - offset * 60_000) : new Date(year, month, day, hour, minute)
      if (!Number.isFinite(at.getTime()) || at.getTime() < dayStart) continue

      const before = text.slice(Math.max(0, start - 26), start)
      const cued = Boolean(eod) || DEADLINE_CUE_RE.test(before)
      // A month on its own ("in March") is a date only when the words hold someone to it.
      if (!cued && !c.isCertain('day') && !c.isCertain('weekday') && !hourGiven) continue
      moments.push({ iso: at.toISOString(), start, end, text: text.slice(start, end), cued, weight: (cued ? 2 : 0) + (hourGiven || eod ? 1 : 0) })
    }
  }

  // "Need it EOD", "к концу недели": no day named, so today, or this Friday.
  for (const e of eods) {
    if (e.used || moments.some((m) => e.start < m.end && e.end > m.start)) continue
    const at = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate(), END_OF_DAY_HOUR, 0)
    moments.push({ iso: at.toISOString(), start: e.start, end: e.end, text: text.slice(e.start, e.end), cued: true, weight: 3 })
  }
  for (const e of eows) {
    if (moments.some((m) => e.start < m.end && e.end > m.start)) continue
    const toFriday = (5 - ref.getDay() + 7) % 7
    const at = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + toFriday, END_OF_DAY_HOUR, 0)
    moments.push({ iso: at.toISOString(), start: e.start, end: e.end, text: text.slice(e.start, e.end), cued: true, weight: 3 })
  }

  moments.sort((a, b) => b.weight - a.weight || a.start - b.start)
  return { moments, taken }
}

// ---- how long the work takes --------------------------------------------------------------------
export type EffortUnit = 'm' | 'h' | 'd' | 'w'

/** A working day is eight hours and a working week is five of them: an estimate of "3d" is 24 hours of work. */
const UNIT_SECONDS: Record<EffortUnit, number> = { m: 60, h: 3600, d: 8 * 3600, w: 5 * 8 * 3600 }

export interface Effort {
  seconds: number
  amount: number
  unit: EffortUnit
  /** "2h", "45m", "3d" */
  label: string
  start: number
  end: number
  text: string
  /** The words say it is a budget or an estimate ("budget", "should take", "за", "оценка"). */
  cued: boolean
}

const EFFORT_RE =
  /(?<![\p{L}\p{N}.,:/#$€£])(?:\d+(?:[.,]\d+)?\s*[-–]\s*)?(\d+(?:[.,]\d+)?)(\s*)(hours?|hrs?|h|minutes?|mins?|m|days?|d|weeks?|wks?|w|час(?:а|ов)?|ч|минут[аыу]?|мин|м|дней|дня|день|дн|д|суток|сутки|недел[яиьюе]|нед)(?![\p{L}\p{N}])/giu
const EFFORT_CUE_RE =
  /(?:\b(?:budget(?:'s| is| of)?|cap|est(?:imated?|imate)?\.?|limit|(?:should|will|would|might|may) take|takes?|took|needs?|for|about|around|approx\.?|roughly)|(?<![\p{L}])(?:за|на|оценка|оцениваю в|бюджет|займ[её]т|уйд[её]т|нужно|надо|примерно|около))\s*[:~≈]?\s*$|[~≈]\s*$/iu
const NOT_EFFORT_AFTER_RE = /^\s*(?:ago|old|long|late|early|earlier|later|before|after|prior|from now|назад|до\s|после|раньше|позже|спустя)/iu
const NOT_EFFORT_BEFORE_RE = /(?:\b(?:in|within|after|every|each|last|past|for the last)|(?<![\p{L}])(?:через|спустя|кажды[ейх]|последни[ейх]))\s*$/iu

/** "12h x €95", "3 h à 80 €", "40 hrs @ $120": hours that are billed at a rate, not time someone has to spend. */
const RATE_AFTER_RE = /^\s*(?:[x×*@à]|at|zu je|по)\s*(?:[€$£]\s*)?\d/iu

/** Whether the duration that ends at `end` is multiplied by a rate in the words after it: an invoice line. */
export function isBilledHours(text: string, end: number): boolean {
  return RATE_AFTER_RE.test(text.slice(end, end + 16))
}

function unitOf(raw: string): EffortUnit | null {
  const u = raw.toLowerCase()
  if (/^(?:h|hr|hrs|hours?|ч|час|часа|часов)$/.test(u)) return 'h'
  if (/^(?:m|min|mins|minutes?|м|мин|минут[аыу]?)$/.test(u)) return 'm'
  if (/^(?:d|days?|д|дн|дня|дней|день|сутки|суток)$/.test(u)) return 'd'
  if (/^(?:w|wk|wks|weeks?|нед|недел[яиьюе])$/.test(u)) return 'w'
  return null
}

export function effortOf(amount: number, unit: EffortUnit): Pick<Effort, 'seconds' | 'amount' | 'unit' | 'label'> {
  return { seconds: Math.round(amount * UNIT_SECONDS[unit]), amount, unit, label: `${Math.round(amount * 100) / 100}${unit}` }
}

/** An effort a focus timer can count down: minutes or hours, at most a long working day. */
export function fitsTimer(e: { seconds: number; unit?: EffortUnit }): boolean {
  return e.seconds <= 12 * 3600 && e.unit !== 'd' && e.unit !== 'w'
}

/** The durations in a text that say how long the work takes, the ones announced as such first. */
export function readEfforts(text: string, taken: Array<{ start: number; end: number }> = []): Effort[] {
  const out: Effort[] = []
  EFFORT_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = EFFORT_RE.exec(text)) !== null) {
    const amount = Number(m[1].replace(',', '.'))
    const unit = unitOf(m[3])
    if (!unit || !Number.isFinite(amount) || amount <= 0 || amount > 999) continue
    const start = m.index
    const end = m.index + m[0].length
    const before = text.slice(Math.max(0, m.index - 22), m.index)
    const cued = EFFORT_CUE_RE.test(before)
    const single = m[3].length === 1
    // "3D" is not three days, "25 m" is metres, and a lone Cyrillic "м" or "д" needs words that announce a time.
    if (single && /[A-Z]/.test(m[3]) && m[3] !== 'H') continue
    if (single && m[2] && !/^[hчHЧ]$/.test(m[3])) continue
    if (single && /[мд]/i.test(m[3]) && !cued) continue
    if (taken.some((t) => m!.index < t.end && end > t.start)) continue
    if (NOT_EFFORT_AFTER_RE.test(text.slice(end, end + 12)) || NOT_EFFORT_BEFORE_RE.test(before)) continue
    if (isBilledHours(text, end)) continue
    out.push({ ...effortOf(amount, unit), start, end, text: text.slice(start, end), cued })
  }
  return out.sort((a, b) => Number(b.cued) - Number(a.cued) || a.start - b.start)
}
