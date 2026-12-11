interface CachedEntry<T> {
  value: T
  expiresAt: number
  etag?: string
}

const ghCache = new Map<string, CachedEntry<GitHubIssueData>>()
const ghInFlight = new Map<string, Promise<GitHubIssueData>>()
const fxCache = new Map<string, CachedEntry<{ from: string; to: string; rate: number }>>()

export interface GitHubIssueData {
  repo: string
  number: number
  title: string
  state: 'open' | 'closed'
  labels: string[]
  /** Empty when GitHub says there is no such issue: a link that leads nowhere is not shown. */
  url: string
  /** True when this came from GitHub just now, false when it is a saved copy or could not be checked. */
  live: boolean
  found: boolean
  /** The description of the issue. Used on the server to ground the plan; never sent to the browser. */
  body?: string
}

/**
 * Saved copies of the two public issues the built-in example points at, as GitHub returned them.
 * Used only when GitHub cannot be reached or its hourly limit for anonymous reads is spent.
 */
const SNAPSHOTS: Record<string, GitHubIssueData> = {
  'thesysdev/openui#1869': {
    repo: 'thesysdev/openui',
    number: 1869,
    title: 'Required RadioGroup and Slider reject their displayed defaultValue',
    state: 'open',
    labels: ['bug'],
    url: 'https://github.com/thesysdev/openui/issues/1869',
    live: false,
    found: true,
    body: [
      'A required `RadioGroup` or `Slider` can display a valid `defaultValue` while validation still sees `undefined`. The first primary-button click is swallowed by validation even though the control visibly has a value.',
      'Repro: 1. Render a form containing `RadioGroup("time", items, "morning", {required: true})`. 2. Do not touch the radio group. 3. Click the primary `@ToAssistant` button once.',
      'Expected: the action fires and the form payload contains `time: "morning"`. Actual: validation fails because `useStateField()` has no stored value.',
      'The same split exists in `Slider`. `OptionCards` already uses the correct pattern: it hydrates the default into form state and validates the displayed/default value.',
      'Suggested root fix: make validation and submission use the same value the control displays. The behavior test should assert that one click submits the displayed default for both `RadioGroup` and `Slider`.',
    ].join('\n\n'),
  },
  'thesysdev/openui#1896': {
    repo: 'thesysdev/openui',
    number: 1896,
    title: 'Slider rules check the wrong value: numeric rejects any slider that has a value, and max ignores the upper end of a range',
    state: 'open',
    labels: ['bug'],
    url: 'https://github.com/thesysdev/openui/issues/1896',
    live: false,
    found: true,
    body: [
      '`Slider` stores its value as an array of numbers (`[40]`, or `[20, 80]` for a range), but its validation rules are checked against the wrong value.',
      'On submit, the form validates the whole array. The `numeric` rule rejects an array, so once a slider with `{numeric: true}` has a value, the form cannot be submitted. When the user moves the slider, `onValueCommit` validates only `vals[0]`. On a range slider the upper number is never checked. So `{max: 50}` on a range slider accepts `[20, 80]`.',
      'The code is in `packages/react-ui/src/genui-lib/Slider/index.tsx`.',
      'Expected behavior: the volume form submits. The price form shows "Must be no more than 50" and does not submit.',
    ].join('\n\n'),
  },
}

export function issueSnapshot(repo: string, number: number): GitHubIssueData | null {
  return SNAPSHOTS[`${repo.toLowerCase()}#${number}`] ?? null
}

type FetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>

/**
 * A GitHub issue, read live. One read per issue at a time, kept for five minutes.
 * A missing issue comes back without a link; an unreachable GitHub comes back as a saved copy when there is one.
 */
export async function fetchGitHubIssue(repo: string, number: number, fetchImpl: FetchLike = fetch): Promise<GitHubIssueData> {
  const cleanRepo = repo.replace(/[^A-Za-z0-9_.\-/]/g, '')
  const key = `${cleanRepo.toLowerCase()}#${number}`

  const now = Date.now()
  const cached = ghCache.get(key)
  if (cached && cached.expiresAt > now) return cached.value
  const running = ghInFlight.get(key)
  if (running) return running

  const read = (async (): Promise<GitHubIssueData> => {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'cmdv-openui-app',
    }
    const token = process.env.GITHUB_TOKEN?.trim()
    if (token) headers.Authorization = `Bearer ${token}`
    if (cached?.etag) headers['If-None-Match'] = cached.etag

    try {
      const res = await fetchImpl(`https://api.github.com/repos/${cleanRepo}/issues/${number}`, {
        headers,
        signal: AbortSignal.timeout(3500),
      })
      if (res.status === 304 && cached) {
        cached.expiresAt = now + 300_000
        return cached.value
      }
      if (res.ok) {
        const data = (await res.json()) as {
          title?: string
          state?: string
          html_url?: string
          body?: string | null
          labels?: Array<{ name?: string } | string>
        }
        const value: GitHubIssueData = {
          repo: cleanRepo,
          number,
          // Shown as plain text: the code ticks of a Markdown title would only be noise.
          title: (data.title || `#${number}`).replace(/`/g, ''),
          state: data.state === 'closed' ? 'closed' : 'open',
          labels: (data.labels ?? [])
            .map((l) => (typeof l === 'string' ? l : l.name))
            .filter((n): n is string => Boolean(n))
            .slice(0, 4),
          url: data.html_url || `https://github.com/${cleanRepo}/issues/${number}`,
          live: true,
          found: true,
          body: (data.body ?? '').slice(0, 6000),
        }
        ghCache.set(key, { value, expiresAt: now + 300_000, etag: res.headers.get('etag') ?? undefined })
        return value
      }
      if (res.status === 404 || res.status === 410) {
        const value: GitHubIssueData = {
          repo: cleanRepo,
          number,
          title: `#${number}`,
          state: 'open',
          labels: ['Private, or not on GitHub'],
          url: '',
          live: true,
          found: false,
        }
        ghCache.set(key, { value, expiresAt: now + 300_000 })
        return value
      }
    } catch {
      // GitHub could not be reached: fall through to what is known without it.
    }

    const saved = SNAPSHOTS[key]
    if (saved) return saved
    // Not checked, so nothing is claimed about it: the number, and a link the reader can try.
    return {
      repo: cleanRepo,
      number,
      title: `#${number}`,
      state: 'open',
      labels: [],
      url: `https://github.com/${cleanRepo}/issues/${number}`,
      live: false,
      found: true,
    }
  })()

  ghInFlight.set(key, read)
  try {
    return await read
  } finally {
    ghInFlight.delete(key)
  }
}

/** Forgets every issue read so far. For tests. */
export function clearIssueCache(): void {
  ghCache.clear()
  ghInFlight.clear()
}

const FALLBACK_FX: Record<string, number> = {
  'EUR:USD': 1.08,
  'USD:EUR': 0.93,
  'EUR:GBP': 0.85,
  'GBP:EUR': 1.18,
  'USD:GBP': 0.79,
  'GBP:USD': 1.27,
}

export async function fetchFxRate(fromRaw: string, toRaw: string): Promise<{ from: string; to: string; rate: number }> {
  const from = fromRaw.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || 'EUR'
  const to = toRaw.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || 'USD'
  if (from === to) return { from, to, rate: 1 }

  const key = `${from}:${to}`
  const now = Date.now()
  const cached = fxCache.get(key)
  if (cached && cached.expiresAt > now) return cached.value

  try {
    const res = await fetch(`https://api.frankfurter.app/latest?from=${from}&to=${to}`, {
      signal: AbortSignal.timeout(3000),
    })
    if (res.ok) {
      const data = (await res.json()) as { rates?: Record<string, number> }
      const rate = data.rates?.[to]
      if (typeof rate === 'number' && Number.isFinite(rate)) {
        const value = { from, to, rate: Math.round(rate * 1000) / 1000 }
        fxCache.set(key, { value, expiresAt: now + 3_600_000 })
        return value
      }
    }
  } catch {
    // fallback
  }

  return { from, to, rate: FALLBACK_FX[key] ?? 1 }
}
