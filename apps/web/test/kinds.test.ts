import { beforeEach, describe, expect, it } from 'vitest'
import { vault } from '@/core/airlock'
import { bestPair, contrast } from '@/core/color'
import { cronRuns, describeCron, parseCron } from '@/core/cron'
import { buildClipView, guardFirstPass, keepPlanItems } from '@/core/facts'
import { validateProgram } from '@/core/merge'
import { parseClip } from '@/core/parse'
import { buildSeedProgram } from '@/core/seed'
import { EXTRA_EXAMPLES, SHOWCASES } from '@/brain/showcases'
import { cmdvJsonSchema } from '@/lang/library'

const NOW = new Date('2026-12-11T10:00:00Z')

// What the rules draw on their own: no model is reading the text, so nothing waits for one.
function bench(text: string, n = 1) {
  const clip = parseClip(text, `c${n}`, undefined, NOW)
  vault.putClip(clip)
  const seed = buildSeedProgram(`k${n}`, clip, { unread: true })
  const view = buildClipView(clip, `k${n}`, new Set(seed.sections), 110)
  return { clip, p: clip.parsed, seed, view, valid: validateProgram(seed.program, cmdvJsonSchema) }
}

const marks = (view: ReturnType<typeof bench>['view']) =>
  view.segs.filter((s) => s.tile).map((s) => `${s.ink}:${s.bar ? 'bar' : s.text}>${s.tile?.replace(/^k\d+_/, '')}`)

describe('a table is read by its columns', () => {
  beforeEach(() => vault.clear())

  it('hours make a timesheet with an invoice', () => {
    const b = bench(SHOWCASES[1].getPaste1())
    expect(b.p.kind).toBe('timesheet')
    expect(b.p.table?.kind).toBe('hours')
    expect(b.p.table?.groupedHours?.openui).toBe(3.25)
    expect(b.seed.program).toContain('Stat("Invoice"')
    expect(b.valid.ok).toBe(true)
    expect(marks(b.view)).toEqual(['time:2026-12-08>period', 'ref:openui>shape', 'amount:2.5>total'])
  })

  it('a price and a quantity make a costed list with line totals worked out', () => {
    const b = bench(EXTRA_EXAMPLES.find((e) => e.id === 'costs')!.getPaste1())
    expect(b.p.kind).toBe('costs')
    expect(b.p.table?.currency).toBe('€')
    expect(b.p.table?.numericSums[b.p.table.valueCol!]).toBe(5148)
    expect(b.seed.program).not.toContain('Invoice')
    expect(b.seed.program).toContain('Stat("Total"')
    expect(b.seed.complete).toBe(true)
    expect(b.valid.ok).toBe(true)
    // The mark sits on what was pasted, with its currency sign.
    expect(marks(b.view)).toEqual(['ref:Design system audit>shape', 'amount:€1,800.00>total'])
    // Prices and totals are set as money in the table; the quantity stays a number.
    expect(b.seed.program).toMatch(/Col\("Qty", "Qty", "num"\), Col\("Price", "Price", "€"\), Col\("\w+", "Total", "€"\)/)
  })

  it('a Markdown budget is money, and its second money column gets its own total', () => {
    const b = bench('| Category | Budget | Spent |\n|---|---|---|\n| Marketing | $5,000 | $3,200 |\n| Hosting | $800 | $640 |\n| Tools | $1,200 | $1,450 |')
    expect(b.p.kind).toBe('costs')
    expect(b.p.table?.currency).toBe('$')
    expect(b.p.table?.numericSums.Budget).toBe(7000)
    expect(b.p.table?.moreCols).toEqual(['Spent'])
    expect(b.seed.program).toContain('Col("Budget", "Budget", "$"), Col("Spent", "Spent", "$")')
    expect(b.valid.ok).toBe(true)
  })

  it('hours with a rate and an amount are an estimate, not a timesheet, and the Total row is not a row', () => {
    const b = bench('Service;Hours;Rate;Amount\nDiscovery;8;90;720\nDesign;24;90;2160\nBuild;40;95;3800\nTotal;72;;6680')
    expect(b.p.kind).toBe('costs')
    expect(b.p.table?.rows.length).toBe(3)
    expect(b.p.table?.numericSums.Amount).toBe(6680)
    expect(b.valid.ok).toBe(true)
  })

  it('any other numbers get a chart and an average; no numbers get a count by status', () => {
    const scores = bench('name,score,city\nAnna,82,Vienna\nBen,91,Graz\nCara,77,Linz\nDan,88,Vienna', 1)
    expect(scores.p.kind).toBe('table')
    expect(scores.seed.program).toContain('Stat("Average"')
    expect(scores.seed.program).not.toContain('Invoice')
    expect(scores.valid.ok).toBe(true)

    const todo = bench('Task\tOwner\tStatus\nLogin page\tMaya\tDone\nBilling\tTom\tIn progress\nDocs\tPriya\tDone\nSearch\tTom\tTodo', 2)
    expect(todo.p.kind).toBe('table')
    expect(todo.seed.program).toContain('Rows by status')
    expect(todo.valid.ok).toBe(true)
  })

  it('prose with commas is not a table', () => {
    const b = bench('Hello team, here is the update, as promised.\nWe shipped it, tested it, and wrote it up.\nNext week, more of the same, probably.')
    expect(b.p.table).toBeNull()
  })
})

describe('a cron line', () => {
  it('is read, described and scheduled without a model', () => {
    const b = bench('0 9 * * 1-5 /usr/local/bin/backup.sh --full')
    expect(b.p.kind).toBe('cron')
    expect(b.p.cronCommand).toBe('/usr/local/bin/backup.sh --full')
    expect(b.seed.complete).toBe(true)
    expect(b.valid.ok).toBe(true)
    expect(marks(b.view)).toEqual(['time:0 9 * * 1-5>next'])
  })

  it('gives the same five runs for the same moment', () => {
    // Friday 11 Dec 2026, 10:00 UTC: today's 09:00 has passed, so the next run is Monday.
    const runs = cronRuns('0 9 * * 1-5', 5, NOW.getTime())
    expect(runs.next).toBe('2026-12-14T09:00:00.000Z')
    expect(runs.rows.map((r) => r.utc)).toEqual(['Mon 14 Dec, 09:00', 'Tue 15 Dec, 09:00', 'Wed 16 Dec, 09:00', 'Thu 17 Dec, 09:00', 'Fri 18 Dec, 09:00'])
    expect(runs.text).toBe('At 09:00, Monday to Friday')
    expect(cronRuns('*/15 * * * *', 2, NOW.getTime()).rows.map((r) => r.utc)).toEqual(['Fri 11 Dec, 10:15', 'Fri 11 Dec, 10:30'])
    expect(describeCron(parseCron('@daily')!)).toBe('At 00:00 every day')
  })

  it('is not seen in five plain numbers or in a sentence', () => {
    expect(parseClip('1 2 3 4 5', 'c1').parsed.kind).not.toBe('cron')
    expect(parseClip('We scored 3 2 1 0 5 in the last five games', 'c2').parsed.kind).not.toBe('cron')
    expect(parseCron('61 9 * * *')).toBeNull()
  })
})

describe('a stack trace', () => {
  beforeEach(() => vault.clear())

  it('points at the first line of your own code', () => {
    const b = bench(EXTRA_EXAMPLES.find((e) => e.id === 'trace')!.getPaste1())
    expect(b.p.kind).toBe('log')
    expect(b.p.error).toEqual({ type: 'TypeError', message: "Cannot read properties of undefined (reading 'total')" })
    expect(b.p.stackFrames.map((f) => f.own)).toEqual([true, true, false, false, false])
    expect(b.seed.program).toContain('Stat("File", "format.ts:42")')
    expect(b.seed.program).toContain('"Likely cause"')
    expect(b.valid.ok).toBe(true)
    expect(marks(b.view)).toEqual(['ref:format.ts:42>where'])
  })

  it('reads a Python traceback from the bottom', () => {
    const b = bench(
      'Traceback (most recent call last):\n  File "/srv/app/main.py", line 88, in <module>\n    run()\n  File "/srv/app/jobs/sync.py", line 31, in run\n    total = rows[0]["total"]\nKeyError: \'total\'',
    )
    expect(b.p.kind).toBe('log')
    expect(b.p.error?.type).toBe('KeyError')
    expect(b.seed.program).toContain('Stat("File", "sync.py:31")')
    expect(b.valid.ok).toBe(true)
  })
})

describe('notes and email', () => {
  beforeEach(() => vault.clear())

  it('meeting notes give people, the deadline someone is held to, action items and a reply to copy', () => {
    const b = bench(EXTRA_EXAMPLES.find((e) => e.id === 'notes')!.getPaste1())
    expect(b.p.kind).toBe('notes')
    expect(b.p.people).toEqual(['Maya', 'Tom', 'Priya'])
    expect(b.p.actions).toEqual(['Maya to send the final copy to legal', 'Tom to fix the checkout redirect on mobile', 'Priya to book the demo slot with Acme'])
    // "Tuesday" is when the notes were taken; "Friday 5pm CET" is the deadline.
    expect(b.p.deadlines[0].label).toBe('Friday 5pm CET')
    expect(b.seed.program).toContain('Button("Copy reply", @CopyText(k1_draft), "primary")')
    expect(b.valid.ok).toBe(true)
    expect(marks(b.view)).toEqual(['ref:Maya, Tom, Priya>people', 'time:Friday 5pm CET>due', 'amount:€4,500>money'])
    // The line shows the opening and the lines a fact came from; headings and bullets are counted, not shown.
    expect(b.view.plain.startsWith('Launch sync, Tuesday · Attendees: Maya, Tom, Priya · ')).toBe(true)
    expect(b.view.plain).toMatch(/€4,500 \+ 5 lines$/)
    expect(b.view.plain).not.toMatch(/Decisions|Action items|- /)
  })

  it('an email gives who it is from and what it asks, as things to do', () => {
    const b = bench(
      'Hi Alex,\n\nThanks for the call today. Could you send the signed contract by Friday 12:00 CET? We also need the updated invoice for €2,400 and the logo files.\n\nPlease confirm the kickoff date.\n\nBest,\nMaya Chen',
    )
    expect(b.p.kind).toBe('notes')
    expect(b.p.sender).toBe('Maya Chen')
    expect(b.p.actions).toEqual([
      'Send the signed contract by Friday 12:00 CET',
      'We also need the updated invoice for €2,400 and the logo files',
      'Confirm the kickoff date',
    ])
    expect(b.seed.program).toContain('"From", 4)')
    expect(b.seed.program).toContain('"Copy reply"')
    expect(b.valid.ok).toBe(true)
  })

  it('the one-line task with an issue stays a task', () => {
    const b = bench(SHOWCASES[0].getPaste1())
    expect(b.p.kind).toBe('issue')
    expect(b.p.issues[0].fullRef).toBe('thesysdev/openui#1869')
    expect(b.seed.program).toContain('Query("github_issue", {repo: "thesysdev/openui", number: 1869}')
    expect(b.seed.program).not.toContain('Review scope')
    expect(marks(b.view)).toEqual(['time:Thu 3pm PST>due', 'ref:thesysdev/openui#1869>head', 'amount:4h>work'])
  })
})

describe('a palette', () => {
  beforeEach(() => vault.clear())

  it('becomes swatches, a best pair by WCAG contrast and CSS variables', () => {
    const b = bench(EXTRA_EXAMPLES.find((e) => e.id === 'palette')!.getPaste1())
    expect(b.p.kind).toBe('palette')
    expect(b.p.palette.map((c) => c.name)).toEqual(['ink', 'paper', 'sky', 'lilac', 'lime'])
    expect(b.seed.program).toContain('Swatches(k1_data.rows)')
    expect(b.seed.program).toContain('Stat("Best contrast", 18.05, ":1")')
    expect(b.seed.complete).toBe(true)
    expect(b.valid.ok).toBe(true)
    expect(b.view.segs.filter((s) => s.chip).map((s) => s.chip)).toEqual(['#15161C', '#FFFFFF', '#9BD8FF', '#D9C7FF', '#C9F36A'])
  })

  it('computes contrast as WCAG does', () => {
    expect(contrast('#000000', '#FFFFFF')).toBe(21)
    expect(contrast('#777777', '#FFFFFF')).toBe(4.48)
    expect(bestPair([{ hex: '#FF0000', name: 'a' }, { hex: '#FFFFFF', name: 'b' }, { hex: '#000000', name: 'c' }])?.ratio).toBe(21)
  })

  it('does not mistake issue numbers for colours', () => {
    const p = parseClip('see acme/site#180 and #1869', 'c1').parsed
    expect(p.palette).toEqual([])
    expect(p.issues.map((i) => i.number)).toEqual([180, 1869])
  })
})

describe('a request without a secret', () => {
  it('still gets its endpoint and what the status means', () => {
    vault.clear()
    const b = bench('curl -X POST https://api.example.com/v1/orders -H "Content-Type: application/json"\n\nHTTP/1.1 422 Unprocessable Entity\n{"error":"invalid_sku","status":422}')
    expect(b.seed.program).toContain('Stat("Endpoint", "v1/orders")')
    expect(b.seed.program).toContain('Stat("Status", 422)')
    expect(b.valid.ok).toBe(true)
  })
})

describe('guards around a model patch', () => {
  it('the first pass cannot rewrite a tile built from a pasted fact, or the reply button', () => {
    const patch = ['k1_due = Tile([Text("soon", "title")], "Deadline", 4)', 'k1_reply = Tile([Text("hi", "body")], "Reply", 8)', 'k1_draft = "Thanks all."', 'k1_plan = Tile([Checklist(["A"], $k1_done)], "Plan", 4)'].join('\n')
    expect(guardFirstPass(patch, 'k1').split('\n')).toEqual(['k1_draft = "Thanks all."', 'k1_plan = Tile([Checklist(["A"], $k1_done)], "Plan", 4)'])
  })

  it('on notes the first pass may reword the steps and the reply, not add a recap tile', () => {
    const b = bench(EXTRA_EXAMPLES.find((e) => e.id === 'notes')!.getPaste1())
    const patch = ['k1_gist = Tile([Text("Launch sync meeting recap", "title")], "Summary", 4)', 'k1_root = Bench([k1_gist, k1_due, k1_people, k1_money, k1_plan, k1_reply])', 'k1_draft = "Thanks all. Noted for Friday."'].join('\n')
    expect(guardFirstPass(patch, 'k1', b.seed.program)).toBe('k1_draft = "Thanks all. Noted for Friday."')
  })

  it('the first pass adds no tile to a bench built from facts, and drops what nothing would show', () => {
    const sheet = bench(SHOWCASES[1].getPaste1())
    // A timesheet is arithmetic: it is finished without a model.
    expect(sheet.seed.complete).toBe(true)
    const recap = ['k1_gist = Tile([Text("OpenUI timesheet", "title")], "Summary", 4)', 'k1_root = Bench([k1_gist, k1_period, k1_shape, k1_total, k1_sheet, k1_dials])'].join('\n')
    expect(guardFirstPass(recap, 'k1', sheet.seed.program)).toBe('')

    vault.clear()
    const task = bench(SHOWCASES[0].getPaste1())
    const patch = ['k1_extra = Tile([Text("Unused", "body")], "Extra", 4)', 'k1_risk = Text("Tight", "alert")', 'k1_work = Tile([Timer(14400, $k1_elapsed, $k1_running, $k1_t0), k1_meter, k1_risk], "Focus timer", 4)'].join('\n')
    expect(guardFirstPass(patch, 'k1', task.seed.program).split('\n')).toEqual(['k1_risk = Text("Tight", "alert")', 'k1_work = Tile([Timer(14400, $k1_elapsed, $k1_running, $k1_t0), k1_meter, k1_risk], "Focus timer", 4)'])
  })

  it('a rewritten plan keeps the steps that are already ticked', () => {
    const patch = 'k1_plan = Tile([Checklist(["Reproduce the default bug", "Open a PR"], $k1_done)], "Plan", 4)'
    const out = keepPlanItems(patch, { $k1_done: ['Read #1869 and reproduce it'] })
    expect(out).toContain('["Read #1869 and reproduce it","Reproduce the default bug","Open a PR"]')
    expect(keepPlanItems(patch, { $k1_done: [] })).toBe(patch)
  })
})
