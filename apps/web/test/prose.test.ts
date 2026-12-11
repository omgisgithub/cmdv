import { beforeEach, describe, expect, it } from 'vitest'
import { vault } from '@/core/airlock'
import { buildClipView } from '@/core/facts'
import { validateProgram } from '@/core/merge'
import { parseClip } from '@/core/parse'
import { applyReading, sanitizeReading } from '@/core/reading'
import { buildSeedProgram } from '@/core/seed'
import { readEfforts, readMoments } from '@/core/when'
import { cmdvJsonSchema } from '@/lang/library'
import { parseReading, readerUserContent } from '../server/reader'

// Friday 11 December 2026, 11:12 in Vienna: the moment the three pastes below were first tried.
const NOW = new Date('2026-12-11T10:12:00Z')
const localIso = (y: number, m: number, d: number, h: number, min = 0) => new Date(y, m - 1, d, h, min).toISOString()

// With no reading given, the bench is what the rules draw once no model will read the text.
function bench(text: string, reading?: unknown, unread = !reading) {
  let clip = parseClip(text, 'c1', undefined, NOW)
  if (reading) clip = applyReading(clip, reading) ?? clip
  vault.putClip(clip)
  const seed = buildSeedProgram('k1', clip, { unread })
  const view = buildClipView(clip, 'k1', new Set(seed.sections), 110)
  const marks = view.segs.filter((s) => s.tile).map((s) => `${s.ink}:${s.text}>${s.tile?.replace(/^k\d+_/, '')}`)
  const tiles = seed.sections.map((s) => s.replace(/^k\d+_/, ''))
  return { clip, p: clip.parsed, seed, tiles, marks, valid: validateProgram(seed.program, cmdvJsonSchema) }
}

const RU_CALL = 'Созвон перенесли на пятницу 14:30 МСК, подготовь слайды за 2 часа'
const PR_ASK = 'Can you review the PR by tomorrow 10am CET? acme/web#4521, should take ~45m'
const EOD_ASK = 'EOD Friday pls — JIRA-2291, estimate 3d'

describe('a one-line ask, read by rule alone', () => {
  beforeEach(() => vault.clear())

  it('reads a Russian date with its Moscow time, and "за 2 часа" as the time the work takes', () => {
    const b = bench(RU_CALL)
    expect(b.p.deadlines[0]).toMatchObject({ iso: '2026-12-11T11:30:00.000Z', label: 'пятницу 14:30 МСК' })
    expect(b.p.budgets[0]).toMatchObject({ seconds: 7200, label: '2h', unit: 'h' })
    expect(b.tiles).toEqual(['due', 'work'])
    expect(b.marks).toEqual(['time:пятницу 14:30 МСК>due', 'amount:2 часа>work'])
    // The clock is told how long the work takes, less what the timer has already counted.
    expect(b.seed.program).toContain('Clock("2026-12-11T11:30:00.000Z", "пятницу 14:30 МСК", 7200 - $k1_elapsed, "2h")')
    // No tile that repeats the paste, no plan made of filler.
    expect(b.seed.program).not.toMatch(/"Task"|Scope it|Do the work/)
    expect(b.valid.ok).toBe(true)
  })

  it('keeps the issue, the deadline with its zone and the 45 minutes of a chat ask', () => {
    const b = bench(PR_ASK)
    expect(b.p.issues[0].fullRef).toBe('acme/web#4521')
    expect(b.p.deadlines[0]).toMatchObject({ iso: '2026-12-12T09:00:00.000Z', label: 'tomorrow 10am CET', cued: true })
    expect(b.p.deadlines).toHaveLength(1) // "45m" is not a second date
    expect(b.p.budgets[0]).toMatchObject({ seconds: 2700, label: '45m' })
    expect(b.tiles).toEqual(['head', 'due', 'work', 'plan'])
    expect(b.valid.ok).toBe(true)
  })

  it('reads EOD as the end of the working day, the ticket key as a reference, and 3d as an estimate', () => {
    const b = bench(EOD_ASK)
    expect(b.p.kind).toBe('issue')
    expect(b.p.deadlines[0]).toMatchObject({ iso: localIso(2026, 12, 11, 18), label: 'EOD Friday', cued: true })
    expect(b.p.deadlines).toHaveLength(1) // "3d" is not a date
    expect(b.p.tickets).toEqual(['JIRA-2291'])
    expect(b.p.budgets[0]).toMatchObject({ seconds: 86400, label: '3d', unit: 'd' })
    expect(b.tiles).toEqual(['head', 'due', 'est'])
    expect(b.marks).toEqual(['time:EOD Friday>due', 'ref:JIRA-2291>head', 'amount:3d>est'])
    expect(b.seed.program).toContain('k1_head = Tile([Stat("Ticket", "JIRA-2291")], "Ticket", 4)')
    expect(b.seed.program).toContain('k1_est = Tile([Stat("Estimate", 3, "days")], "Estimate", 4)')
    // Three days of work against a deadline today: the clock is given the three days to say so.
    expect(b.seed.program).toContain(', 259200, "3 days")')
    // Not a message to answer: no checklist of the paste itself, no reply that repeats it.
    expect(b.seed.program).not.toMatch(/_reply|_plan|Here is what I took away/)
    expect(b.valid.ok).toBe(true)
  })

  it('writes no reply by rule for a single ask: it could only repeat the paste', () => {
    const b = bench('Could you send me the Q3 report by Friday?')
    expect(b.p.deadlines[0]).toMatchObject({ iso: localIso(2026, 12, 11, 18), cued: true })
    // The ask is the tile to act on; there is no draft and no button that would copy the paste back.
    expect(b.tiles).toEqual(['due', 'reply'])
    expect(b.seed.program).toContain('"Asked of you", 8)')
    expect(b.seed.program).not.toMatch(/_draft|Copy reply|"pending"/)
  })

  it('keeps a place for what a model will write while it reads, so nothing moves when it lands', () => {
    const waiting = bench('Could you send me the Q3 report by Friday?', undefined, false)
    expect(waiting.tiles).toEqual(['due', 'reply'])
    expect(waiting.seed.program).toContain('Text("Writing a reply", "pending")')
    expect(waiting.valid.ok).toBe(true)
    // A task waits for its plan the same way; once no reading will come, the place is gone.
    expect(bench(RU_CALL, undefined, false).tiles).toEqual(['due', 'work', 'plan'])
    expect(bench(RU_CALL).tiles).toEqual(['due', 'work'])
  })

  it('does not take a bare duration, a past day or a month in passing for a deadline', () => {
    expect(readMoments('We shipped v2 yesterday, 3 days ago it was broken.', NOW).moments).toEqual([])
    expect(readMoments('Mark may come in March.', NOW).moments).toEqual([])
    expect(readMoments('Can you do it now?', NOW).moments).toEqual([])
    expect(readMoments('need it EOD', NOW).moments[0]).toMatchObject({ iso: localIso(2026, 12, 11, 18), text: 'EOD' })
    expect(readMoments('сделай к концу дня пятницы', NOW).moments[0]).toMatchObject({ iso: localIso(2026, 12, 11, 18), cued: true })
    expect(readMoments('встреча 15 декабря в 10 утра по Москве', NOW).moments[0].iso).toBe('2026-12-15T07:00:00.000Z')
    expect(readMoments('Dinner on Saturday 19:30 (UTC+3)', NOW).moments[0].iso).toBe('2026-12-12T16:30:00.000Z')
  })

  it('tells an effort from other lengths of time', () => {
    const efforts = (t: string) => readEfforts(t, readMoments(t, NOW).taken).map((e) => e.label)
    expect(efforts('budget 4h')).toEqual(['4h'])
    expect(efforts('до конца недели, уйдёт 2-3 дня')).toEqual(['3d'])
    expect(efforts('takes 1,5 часа')).toEqual(['1.5h'])
    expect(efforts('ship it in 2 hours')).toEqual([]) // a deadline
    expect(efforts('it broke 3 days ago')).toEqual([])
    expect(efforts('The 3D model is 25 m long')).toEqual([])
    expect(efforts('бассейн 25м')).toEqual([])
  })

  it('does not take UTF-8 or COVID-19 for a ticket', () => {
    expect(bench('Save the file as UTF-8, the COVID-19 report is in SHA-256').p.tickets).toEqual([])
    expect(bench('see PAY-311 and ENG-88').p.tickets).toEqual(['PAY-311', 'ENG-88'])
  })
})

describe('a text read by a model', () => {
  beforeEach(() => vault.clear())

  it('gets its steps from the model, in the language of the paste, on the tiles the rules built', () => {
    const b = bench(RU_CALL, {
      lang: 'ru',
      intent: 'task',
      title: 'Слайды к созвону',
      deadline: { quote: 'пятницу 14:30 МСК', when: 'Friday 14:30 MSK', kind: 'deadline' },
      effort: { quote: 'за 2 часа', amount: 2, unit: 'h' },
      refs: [],
      steps: ['Набросать структуру слайдов', 'Собрать слайды', 'Прогнать их один раз до созвона'],
      reply: null,
    })
    expect(b.tiles).toEqual(['due', 'work', 'plan'])
    expect(b.p.deadlines[0].iso).toBe('2026-12-11T11:30:00.000Z') // still worked out by rule
    expect(b.seed.program).toContain('Checklist(["Набросать структуру слайдов","Собрать слайды","Прогнать их один раз до созвона"], $k1_done)')
    expect(b.seed.digest.gist).toBe('Слайды к созвону')
    expect(b.valid.ok).toBe(true)
  })

  it('reads a date and an effort the rules cannot: the model points at the words, the rules work out the moment', () => {
    const text = 'Kannst du das Angebot bis Freitag 15 Uhr fertig machen? Dauert etwa zwei Stunden.'
    expect(bench(text).p.deadlines).toEqual([])
    vault.clear()
    const b = bench(text, {
      lang: 'de',
      intent: 'task',
      title: 'Angebot fertig machen',
      deadline: { quote: 'Freitag 15 Uhr', when: 'Friday 15:00', kind: 'deadline' },
      effort: { quote: 'zwei Stunden', amount: 2, unit: 'h' }, // no digit in the quote: not accepted as an effort
      steps: ['Angebot durchgehen', 'Preise prüfen', 'Angebot abschicken'],
    })
    expect(b.p.deadlines[0]).toMatchObject({ iso: localIso(2026, 12, 11, 15), label: 'Freitag 15 Uhr' })
    expect(b.p.budgets).toEqual([])
    expect(b.marks).toEqual(['time:Freitag 15 Uhr>due'])
    expect(b.tiles).toEqual(['due', 'plan'])
  })

  it('throws away a fact whose words are not in the text', () => {
    const b = bench('Please look at the new landing page when you can', {
      intent: 'task',
      title: 'Landing page review',
      deadline: { quote: 'by Monday 9am', when: 'Monday 9:00', kind: 'deadline' },
      effort: { quote: '30 min', amount: 30, unit: 'm' },
      refs: [{ quote: 'LAND-12', kind: 'ticket' }],
      steps: ['Open the landing page', 'Spend 30 minutes on notes', 'Send the notes'],
    })
    expect(b.p.deadlines).toEqual([])
    expect(b.p.budgets).toEqual([])
    expect(b.p.ref).toBeUndefined()
    // A step that states a number the text does not is dropped with it.
    expect(b.p.reading?.steps).toEqual(['Open the landing page', 'Send the notes'])
    expect(b.tiles).toEqual(['plan'])
  })

  it('drops a date the rules took for a deadline when the model sees none, and shows the text with a headline', () => {
    const text = 'We moved the pricing page to the new CMS on Monday and nothing broke.'
    expect(bench(text).tiles).toContain('due')
    vault.clear()
    const b = bench(text, { intent: 'info', title: 'Pricing page moved', deadline: null, summary: 'The pricing page was moved to the new CMS without problems.' })
    expect(b.p.deadlines).toEqual([])
    expect(b.tiles).toEqual(['raw'])
    expect(b.seed.program).toContain('k1_gist = Text("Pricing page moved", "title")')
    expect(b.seed.program).toContain('The pricing page was moved to the new CMS without problems.')
  })

  it('keeps a date the words themselves hold someone to, whatever the model leaves out', () => {
    const b = bench('Report is due by Friday 5pm CET', { intent: 'task', title: 'Report', deadline: null, steps: [] })
    expect(b.p.deadlines[0].iso).toBe('2026-12-11T16:00:00.000Z')
  })

  it('a message gets the reply a model wrote, and a reply that states a number of its own is not used', () => {
    const text = 'Could you send me the Q3 report by Friday?'
    const b = bench(text, {
      lang: 'en',
      intent: 'message',
      title: 'Q3 report',
      deadline: { quote: 'Friday', when: 'Friday', kind: 'deadline' },
      steps: ['Send the Q3 report'],
      reply: 'Sure, I will send you the Q3 report by Friday.',
    })
    // What is asked and the reply to it are one tile, the one to act on, with the one button of the screen.
    expect(b.tiles).toEqual(['due', 'reply'])
    expect(b.seed.program).toContain('k1_draft = "Sure, I will send you the Q3 report by Friday."')
    expect(b.seed.program).toContain('k1_reply = Tile([Checklist(["Send the Q3 report"], $k1_done), Text(k1_draft, "quote"), Button("Copy reply", @CopyText(k1_draft), "primary")], "Asked of you", 8)')
    expect(b.valid.ok).toBe(true)

    const invented = sanitizeReading({ intent: 'message', title: 'Q3 report', steps: ['Send the Q3 report'], reply: 'Sure, you will have it by 17:00 on Friday.' }, text)
    expect(invented?.reply).toBe('')
  })

  it('a ticket named only in words becomes the reference tile', () => {
    const b = bench('Please pay invoice 2024-0042 for €1,250 within 7 days', {
      intent: 'task',
      title: 'Pay an invoice',
      deadline: { quote: 'within 7 days', when: 'in 7 days', kind: 'deadline' },
      refs: [{ quote: 'invoice 2024-0042', kind: 'invoice' }],
      steps: ['Pay invoice 2024-0042'],
    })
    expect(b.seed.program).toContain('k1_head = Tile([Stat("Invoice", "invoice 2024-0042")], "Invoice", 4)')
    expect(b.marks).toContain('ref:invoice 2024-0042>head')
    // Read as a task, a bill keeps what is owed, and that leads.
    expect(b.tiles.slice(0, 3)).toEqual(['money', 'head', 'due'])
    expect(b.seed.program).toContain('Stat("Amount", 1250, "€")')
  })

  it('a headline or a summary that is the paste again is left out', () => {
    const r = sanitizeReading({ intent: 'info', title: 'Lol ok', summary: 'lol ok.' }, 'lol ok')
    expect(r).toMatchObject({ title: '', summary: '' })
  })

  it('takes the JSON out of whatever a model wrapped it in, and tells the model the day of the week', () => {
    const r = parseReading('```json\n{"intent":"task","title":"Review PR","steps":["Read the description"]}\n```', PR_ASK)
    expect(r).toMatchObject({ intent: 'task', title: 'Review PR', steps: ['Read the description'] })
    expect(parseReading('I cannot help with that.', PR_ASK)).toBeNull()
    expect(readerUserContent('hi', '2026-12-11T10:12:00Z', 'Europe/Vienna')).toContain('Friday, 11 December 2026 at 11:12 (Europe/Vienna)')
  })
})
