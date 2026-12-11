import { containsUnredactedSecret } from '../src/core/airlock'

interface WindowCounter {
  hits: number[]
}

const deviceWindows = new Map<string, WindowCounter>()
const ipHourWindows = new Map<string, WindowCounter>()
const ipDayWindows = new Map<string, WindowCounter>()

let dayKey = new Date().toISOString().slice(0, 10)
let cerebrasToday = 0
let haikuToday = 0

function rollDayIfNeeded() {
  const today = new Date().toISOString().slice(0, 10)
  if (today !== dayKey) {
    dayKey = today
    cerebrasToday = 0
    haikuToday = 0
  }
}

function checkWindow(map: Map<string, WindowCounter>, key: string, windowMs: number, limit: number): boolean {
  const now = Date.now()
  let entry = map.get(key)
  if (!entry) {
    entry = { hits: [] }
    map.set(key, entry)
  }
  entry.hits = entry.hits.filter((t) => now - t < windowMs)
  if (entry.hits.length >= limit) return false
  entry.hits.push(now)
  return true
}

export interface GuardResult {
  ok: true
}

export interface GuardError {
  ok: false
  status: 413 | 422 | 429 | 503
  error: string
}

export function checkProxyGuards(opts: {
  route: 'reflex' | 'consolidate' | 'vision'
  ip: string
  deviceId: string
  rawBody: string
}): GuardResult | GuardError {
  const maxBytes = opts.route === 'vision' ? 1_800_000 : opts.route === 'reflex' ? 24 * 1024 : 16 * 1024
  if (Buffer.byteLength(opts.rawBody, 'utf8') > maxBytes) {
    return { ok: false, status: 413, error: `Payload exceeds ${maxBytes} bytes` }
  }

  // Second-line defense behind browser Airlock: reject any unredacted secret before touching any LLM
  if (opts.route !== 'vision' && containsUnredactedSecret(opts.rawBody)) {
    return { ok: false, status: 422, error: 'Unredacted secret detected; airlock must redact locally first' }
  }

  const devLimit = opts.route === 'reflex' ? 30 : opts.route === 'vision' ? 12 : 15
  const ipHourLimit = opts.route === 'reflex' ? 180 : opts.route === 'vision' ? 50 : 90
  const ipDayLimit = opts.route === 'reflex' ? 800 : opts.route === 'vision' ? 200 : 400

  if (!checkWindow(deviceWindows, `${opts.route}:${opts.ip}:${opts.deviceId}`, 60_000, devLimit)) {
    return { ok: false, status: 429, error: 'Rate limit exceeded (per-minute device quota)' }
  }
  if (!checkWindow(ipHourWindows, `${opts.route}:${opts.ip}`, 3_600_000, ipHourLimit)) {
    return { ok: false, status: 429, error: 'Rate limit exceeded (hourly IP quota)' }
  }
  if (!checkWindow(ipDayWindows, `${opts.route}:${opts.ip}`, 86_400_000, ipDayLimit)) {
    return { ok: false, status: 429, error: 'Rate limit exceeded (daily IP quota)' }
  }

  return { ok: true }
}

export function canSpendProvider(provider: 'cerebras' | 'groq' | 'haiku'): boolean {
  rollDayIfNeeded()
  if (provider === 'cerebras' || provider === 'groq') return cerebrasToday < 2500
  return haikuToday < 6000
}

export function recordProviderCall(provider: 'cerebras' | 'groq' | 'haiku'): void {
  rollDayIfNeeded()
  if (provider === 'cerebras' || provider === 'groq') cerebrasToday += 1
  else haikuToday += 1
}

export function getSpendSnapshot() {
  rollDayIfNeeded()
  return { dayKey, cerebrasToday, haikuToday }
}
