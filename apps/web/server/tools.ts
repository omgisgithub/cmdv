interface CachedEntry<T> {
  value: T
  expiresAt: number
  etag?: string
}

const ghCache = new Map<string, CachedEntry<GitHubIssueData>>()
const fxCache = new Map<string, CachedEntry<{ from: string; to: string; rate: number }>>()

export interface GitHubIssueData {
  repo: string
  number: number
  title: string
  state: 'open' | 'closed'
  labels: string[]
  url: string
  live: boolean
}

const DEMO_ISSUES: Record<string, GitHubIssueData> = {
  'acme/checkout#180': {
    repo: 'acme/checkout',
    number: 180,
    title: 'Fix coupon cent rounding on multi-currency carts',
    state: 'open',
    labels: ['bug', 'checkout', 'p1'],
    url: 'https://github.com/acme/checkout/issues/180',
    live: false,
  },
  'acme/checkout#184': {
    repo: 'acme/checkout',
    number: 184,
    title: 'Preserve tax-exempt promo code when switching EUR → USD',
    state: 'open',
    labels: ['checkout', 'billing'],
    url: 'https://github.com/acme/checkout/issues/184',
    live: false,
  },
}

export async function fetchGitHubIssue(repo: string, number: number): Promise<GitHubIssueData> {
  const cleanRepo = repo.replace(/[^A-Za-z0-9_.-/]/g, '')
  const key = `${cleanRepo.toLowerCase()}#${number}`
  if (DEMO_ISSUES[key]) return DEMO_ISSUES[key]

  const now = Date.now()
  const cached = ghCache.get(key)
  if (cached && cached.expiresAt > now) return cached.value

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'cmdv-openui-app',
  }
  const token = process.env.GITHUB_TOKEN?.trim()
  if (token) headers.Authorization = `Bearer ${token}`
  if (cached?.etag) headers['If-None-Match'] = cached.etag

  try {
    const res = await fetch(`https://api.github.com/repos/${cleanRepo}/issues/${number}`, {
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
        labels?: Array<{ name?: string }>
      }
      const value: GitHubIssueData = {
        repo: cleanRepo,
        number,
        title: data.title || `${cleanRepo}#${number}`,
        state: data.state === 'closed' ? 'closed' : 'open',
        labels: (data.labels ?? []).map((l) => l.name).filter((n): n is string => Boolean(n)).slice(0, 4),
        url: data.html_url || `https://github.com/${cleanRepo}/issues/${number}`,
        live: true,
      }
      ghCache.set(key, { value, expiresAt: now + 300_000, etag: res.headers.get('etag') ?? undefined })
      return value
    }
  } catch {
    // fallback below
  }

  return {
    repo: cleanRepo,
    number,
    title: `${cleanRepo}#${number}`,
    state: 'open',
    labels: ['github'],
    url: `https://github.com/${cleanRepo}/issues/${number}`,
    live: false,
  }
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
