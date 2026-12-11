function encodeJwt(payload: Record<string, unknown>): string {
  const b64 = (obj: unknown) => {
    const json = JSON.stringify(obj)
    const raw = typeof btoa === 'function' ? btoa(json) : Buffer.from(json).toString('base64')
    return raw.replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
  }
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.k9xQ_demo_sig_7f2a`
}

export interface ShowcaseSpec {
  id: 'slack' | 'timesheet' | 'airlock'
  index: string
  label: string
  hint: string
  getPaste1: () => string
  followUpLabel: string
  getPaste2: () => string
}

export const SHOWCASES: ShowcaseSpec[] = [
  {
    id: 'slack',
    index: '01',
    label: 'Slack message',
    hint: 'Issue + deadline + 4h focus timer',
    getPaste1: () => 'Fix this before Thu 3pm PST pls: thesysdev/openui#1869. Budget 4h.',
    followUpLabel: 'The client update',
    getPaste2: () =>
      "client update: also needs #1896 in the same PR. deadline moved to Fri noon PST, budget's 6h now",
  },
  {
    id: 'timesheet',
    index: '02',
    label: 'Timesheet rows',
    hint: '5 rows → live invoice (links with #1869!)',
    getPaste1: () =>
      [
        'Date\tProject\tTask\tHours',
        '2026-12-08\topenui\tSlider validation audit\t2.5',
        '2026-12-09\topenui\tRequired-field edge tests\t0.75',
        '2026-12-10\tbilling\tStripe webhook retries\t6.5',
        '2026-12-10\tlanding\tPricing table layout\t5.5',
        '2026-12-11\tplatform\tOpenUI stream telemetry\t6',
      ].join('\n'),
    followUpLabel: 'A reply asking for USD and 10% off',
    getPaste2: () => 'Looks good. Can you bill in USD and knock 10% off for the retainer?',
  },
  {
    id: 'airlock',
    index: '03',
    label: 'Failing request',
    hint: 'Expired token sealed locally · 0 sent',
    getPaste1: () => {
      const nowSec = Math.floor(Date.now() / 1000)
      const expiredToken = encodeJwt({
        sub: 'usr_9821',
        org: 'acme-prod',
        scope: 'invoices:read',
        iat: nowSec - 18_000,
        exp: nowSec - 11_520, // expired 3h 12m ago
      })
      return `curl -X GET https://api.acme.dev/v2/invoices \\\n  -H "Authorization: Bearer ${expiredToken}"\n\n{"error":"invalid_token","status":401}`
    },
    followUpLabel: 'A fresh token',
    getPaste2: () => {
      const nowSec = Math.floor(Date.now() / 1000)
      return encodeJwt({
        sub: 'usr_9821',
        org: 'acme-prod',
        scope: 'invoices:read',
        iat: nowSec,
        exp: nowSec + 43_200, // valid for 12h
      })
    },
  },
]

/** More kinds of paste, offered from a bench. Each is plain text someone could have on their clipboard. */
export interface ExtraExample {
  id: string
  label: string
  getPaste1: () => string
}

export const EXTRA_EXAMPLES: ExtraExample[] = [
  {
    id: 'notes',
    label: 'Meeting notes',
    getPaste1: () =>
      [
        'Launch sync, Tuesday',
        'Attendees: Maya, Tom, Priya',
        '',
        'Decisions:',
        '- Ship the pricing page on Friday 5pm CET',
        '- Keep the launch budget at €4,500',
        '',
        'Action items:',
        '- Maya to send the final copy to legal',
        '- Tom to fix the checkout redirect on mobile',
        '- Priya to book the demo slot with Acme',
      ].join('\n'),
  },
  {
    id: 'cron',
    label: 'Cron line',
    getPaste1: () => '0 9 * * 1-5 /usr/local/bin/backup.sh --full',
  },
  {
    id: 'trace',
    label: 'Stack trace',
    getPaste1: () =>
      [
        "TypeError: Cannot read properties of undefined (reading 'total')",
        '    at formatInvoice (/app/src/billing/format.ts:42:27)',
        '    at buildSummary (/app/src/billing/summary.ts:18:12)',
        '    at Layer.handle [as handle_request] (/app/node_modules/express/lib/router/layer.js:95:5)',
        '    at next (/app/node_modules/express/lib/router/route.js:144:13)',
        '    at processTicksAndRejections (node:internal/process/task_queues:95:5)',
      ].join('\n'),
  },
  {
    id: 'palette',
    label: 'Colour palette',
    getPaste1: () => ['--ink: #15161C;', '--paper: #FFFFFF;', '--sky: #9BD8FF;', '--lilac: #D9C7FF;', '--lime: #C9F36A;'].join('\n'),
  },
  {
    id: 'costs',
    label: 'Price list',
    getPaste1: () =>
      [
        'Item\tQty\tPrice',
        'Design system audit\t1\t€1,800.00',
        'Landing page build\t1\t€2,400.00',
        'Illustration set\t6\t€120.00',
        'Hosting, 12 months\t12\t€19.00',
      ].join('\n'),
  },
]
