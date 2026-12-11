import { beforeEach, describe, expect, it } from 'vitest'
import { containsUnredactedSecret, isLonePassword, vault } from '@/core/airlock'
import { buildReceipt } from '@/core/facts'
import { validateProgram } from '@/core/merge'
import { parseClip } from '@/core/parse'
import { buildSeedProgram } from '@/core/seed'
import { buildReflexBody, headOf } from '@/brain/outbound'
import { buildIcs } from '@/lang/components'
import { cmdvJsonSchema } from '@/lang/library'

const NOW = new Date('2026-12-11T10:00:00Z')

function bench(text: string) {
  const clip = parseClip(text, 'c1', undefined, NOW)
  vault.putClip(clip)
  const seed = buildSeedProgram('k1', clip)
  return { clip, p: clip.parsed, seed, valid: validateProgram(seed.program, cmdvJsonSchema) }
}

describe('what leaves the browser', () => {
  beforeEach(() => vault.clear())

  it('cuts a long text on a line break and says how much was left out', () => {
    const text = Array.from({ length: 400 }, (_, i) => `line ${i} of a long log`).join('\n')
    const head = headOf(text, 3000)
    expect(head.length).toBeLessThan(3100)
    expect(head).toMatch(/\n\[… \d+ more lines not sent\]$/)
    expect(head.split('\n').slice(0, -1).every((l) => /^line \d+ of a long log$/.test(l))).toBe(true)
    expect(headOf('short', 3000)).toBe('short')
  })

  it('seals a lone password with no label, and keeps it out of the request', () => {
    const b = bench('Xk29!fjq0Lz')
    expect(b.p.secrets).toHaveLength(1)
    expect(b.clip.redactedText).toBe('⟦s1:token⟧')
    expect(b.seed.complete).toBe(true)
    const body = JSON.stringify(buildReflexBody({ benchId: 'k1', clipId: 'c1', mode: 'initial', redactedText: b.clip.redactedText, currentProgram: b.seed.program, parsed: b.p }))
    expect(body).not.toContain('Xk29')
    expect(containsUnredactedSecret(body)).toBe(false)
  })

  it('tells a password from the other single strings people copy', () => {
    for (const v of ['Xk29!fjq0Lz', 'Gast-2026!', 'q8XvT2mL0pRz', 'P@ssw0rd2026']) expect(isLonePassword(v), v).toBe(true)
    for (const v of [
      'iPhone15',
      'MacBookPro16',
      'PORT=3000',
      'v2.4.1',
      'JIRA-2291',
      '#FF00AAFF',
      'ticket#12345',
      'f(x)=2x+1',
      '2026-12-11T10:00:00Z',
      '€1,426.80',
      'report_2026.pdf',
      'hello@example.com',
      '550e8400-e29b-41d4-a716-446655440000',
      'node:20-alpine',
      'python3.12',
      '{"id":"evt_3Pq","type":"invoice.payment_failed","created":1797000000}',
      '[1,2,3,"a"]',
      'Math.max(1,2)',
      'node>=18.0.0',
      'Cmd+Shift+4',
      'www.google.com?q=1',
    ])
      expect(isLonePassword(v), v).toBe(false)
  })

  it('copies a text without its secrets, and the program holds only the placeholder', () => {
    const b = bench('hey, the staging db password is X6hMnW2aBZEgCiJtYyh please do not share')
    expect(b.seed.program).toContain('Button("Copy without secrets", @CopyText("hey, the staging db password is ⟦s1:token⟧ please do not share"), "primary")')
    expect(b.seed.program).not.toContain('X6hMnW2a')
    expect(b.valid.ok).toBe(true)
  })
})

describe('amounts', () => {
  beforeEach(() => vault.clear())

  it('reads decimal commas: three euro amounts add up to 18.80, not 180', () => {
    const b = bench('Kaffee 3,50 €\nBrötchen 2,80 €\nMittag 12,50 €')
    expect(b.p.kind).toBe('costs')
    expect(b.p.table?.rows).toEqual([
      { Item: 'Kaffee', Amount: 3.5 },
      { Item: 'Brötchen', Amount: 2.8 },
      { Item: 'Mittag', Amount: 12.5 },
    ])
  })

  it('does not count the sum line of a list as one more item', () => {
    const b = bench('Kaffee 3,50 €\nBrot 2,80 €\nKäse 12,50 €\nSumme 18,80 €')
    expect(b.p.table?.rows.map((r) => r.Item)).toEqual(['Kaffee', 'Brot', 'Käse'])
  })

  it('takes the total of an invoice as its amount, not the hourly rate', () => {
    const b = bench('Invoice #2026-118\nAcme GmbH\nDesign sprint 12h x €95 = €1,140\nHosting €49\nVAT 20% €237.80\nTotal €1,426.80\nDue 31 Dec 2026\nIBAN AT61 1904 3002 3457 3201')
    expect(b.p.money?.[0]).toMatchObject({ amount: 1426.8, currency: 'EUR' })
    expect(b.seed.program).toContain('Stat("Amount", 1426.8, "€")')
    // Hours that are billed are not work to time; the invoice number is not an issue.
    expect(b.seed.program).not.toContain('Timer(')
    expect(b.p.issues).toEqual([])
  })

  it('does not make a table of lines that only end in numbers', () => {
    expect(bench('Room 101\nGate 23\nDesk 7').p.table).toBeFalsy()
  })
})

describe('pastes finished by rule, with no model', () => {
  beforeEach(() => vault.clear())

  const done = (text: string) => {
    const b = bench(text)
    expect(b.seed.complete, text).toBe(true)
    expect(b.valid.ok, text).toBe(true)
    return b.seed.program
  }

  it('a JSON record: its type, its times as dates, its fields; and where broken JSON breaks', () => {
    const json = done('{"id":"evt_3Pq","type":"invoice.payment_failed","created":1797000000,"data":{"object":{"customer":"cus_9xA","amount_due":4900}}}')
    expect(json).toContain('Text("invoice.payment_failed", "title")')
    expect(json).toContain('Clock("2026-12-11T14:40:00.000Z", "created")')
    expect(json).toContain('{"key":"data.object.customer","value":"cus_9xA"}')
    expect(done('{"id": 1,\n "name": "x",\n}')).toMatch(/Text\("Not JSON: line 3, column 1", "title"\)/)
  })

  it('a link to a repository: the source and the command to get it', () => {
    const p = done('https://github.com/thesysdev/openui')
    expect(p).toContain('Source("link", "thesysdev/openui", "GitHub repository", "https://github.com/thesysdev/openui")')
    expect(p).toContain('Code("git clone https://github.com/thesysdev/openui.git", "command")')
  })

  it('a number that is a time, and a sum', () => {
    expect(done('1797000000')).toContain('Clock("2026-12-11T14:40:00.000Z", "Fri, 11 Dec 2026, 14:40 UTC")')
    const sum = done('12*4 + 3.5')
    expect(sum).toContain('Stat("Result", 51.5)')
    expect(sum).toContain('Code("51.5", "result")')
  })

  it('a list becomes a checklist; ticked items of a markdown list stay ticked', () => {
    expect(done('milk\neggs\nbread\nbutter')).toContain('Checklist(["milk","eggs","bread","butter"], $k1_done, true)')
    const todo = done('- [x] write tests\n- [ ] ship it\n- [ ] tell Dana')
    expect(todo).toContain('$k1_done = ["write tests"]')
    expect(todo).toContain('"To do", 8)')
  })

  it('a contact card is not a checklist', () => {
    const b = bench('Maya Chen\nmaya@acme.com\n+43 660 1234567')
    expect(b.seed.program).not.toContain('Checklist(')
    expect(b.seed.program).toContain('{"what":"Email","value":"maya@acme.com"}')
  })

  it('one word gets a calm line, and an error line its message first, then where it is', () => {
    expect(done('serendipity')).toContain('Text("One word. There is nothing to work out, so no model was asked.", "dim")')
    const ts = done("src/app.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.")
    expect(ts).toContain(`k1_error = Tile([Text("Type 'string' is not assignable to type 'number'.", "title"), Text("TypeScript TS2322", "dim")], "Error", 8)`)
    expect(ts).toContain('Stat("File", "app.ts:12")')
  })
})

describe('the pasted text under the tiles', () => {
  beforeEach(() => vault.clear())

  it('is the whole text, with a secret drawn as a bar and never as its value', () => {
    const b = bench('DATABASE_URL=postgres://app:Xk29!fjq0Lz@db.internal:5432/prod\nNODE_ENV=production\nPORT=3000')
    const r = buildReceipt(b.clip, 'k1', new Map(), null, 'now')
    expect(r.segs.some((s) => s.bar)).toBe(true)
    expect(r.segs.map((s) => s.text).join('')).not.toContain('Xk29')
    expect(r.lines).toBe(3)
    expect(r.mono).toBe(true)
  })

  it('sets prose in the reading face and code in a fixed one', () => {
    expect(buildReceipt(bench('Thanks for the call today.\n\nTalk soon,\nMaya').clip, 'k1', new Map(), null, 'now').mono).toBe(false)
    expect(buildReceipt(bench('{"a":1,"b":[2,3]}').clip, 'k1', new Map(), null, 'now').mono).toBe(true)
  })
})

describe('a calendar entry made in the browser', () => {
  it('is RFC 5545: UTC times, CRLF lines, escaped text, lines folded at 75 octets', () => {
    const ics = buildIcs('Flight OS 87 Vienna → New York; gate B, seat 14A, über alles and a long title that goes on', '2026-12-20T09:15:00.000Z', 90, 'Vienna International Airport, Terminal 3', new Date('2026-12-11T10:00:00Z'))!
    expect(ics.endsWith('\r\n')).toBe(true)
    expect(ics.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true)
    expect(ics).toContain('DTSTART:20261220T091500Z')
    expect(ics).toContain('DTEND:20261220T104500Z')
    expect(ics).toContain('DTSTAMP:20261211T100000Z')
    // Unfolded, the summary is whole and its commas and semicolons are escaped.
    const unfolded = ics.replace(/\r\n /g, '')
    expect(unfolded).toContain('SUMMARY:Flight OS 87 Vienna → New York\\; gate B\\, seat 14A\\, über alles and a long title that goes on')
    expect(unfolded).toContain('LOCATION:Vienna International Airport\\, Terminal 3')
    expect(buildIcs('x', 'not a date', 30, '')).toBeNull()
  })
})
