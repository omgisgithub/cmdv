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
    label: 'SLACK #180',
    hint: 'Issue + deadline + 4h focus timer',
    getPaste1: () => 'Fix this before Thu 3pm PST pls: acme/checkout#180. Budget 4h.',
    followUpLabel: '⌘V follow-up: + #184, Fri noon, 6h',
    getPaste2: () =>
      "client update: also needs #184 in the same PR. deadline moved to Fri noon PST, budget's 6h now",
  },
  {
    id: 'timesheet',
    index: '02',
    label: 'TIMESHEET',
    hint: '5 rows → live invoice (links with #180!)',
    getPaste1: () =>
      [
        'Date\tProject\tTask\tHours',
        '2026-12-08\tcheckout\tCoupon cent rounding audit\t2.5',
        '2026-12-09\tcheckout\tMulti-currency edge tests\t0.75',
        '2026-12-10\tbilling\tStripe webhook retries\t6.5',
        '2026-12-10\tlanding\tPricing table layout\t5.5',
        '2026-12-11\tplatform\tOpenUI stream telemetry\t6',
      ].join('\n'),
    followUpLabel: '⌘V follow-up: USD + 10% retainer off',
    getPaste2: () => 'Looks good. Can you bill in USD and knock 10% off for the retainer?',
  },
  {
    id: 'airlock',
    index: '03',
    label: '401 JWT AIRLOCK',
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
    followUpLabel: '⌘V follow-up: paste fresh JWT',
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
