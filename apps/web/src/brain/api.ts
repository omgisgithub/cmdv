import type { BenchDigest, ConsolidationVerdict, ParsedClip } from '@/core/types'

let cachedDeviceId: string | null = null
export function getDeviceId(): string {
  if (cachedDeviceId) return cachedDeviceId
  try {
    const existing = sessionStorage.getItem('cmdv_device_id')
    if (existing) {
      cachedDeviceId = existing
      return existing
    }
    const fresh = `d_${Math.random().toString(36).slice(2, 10)}`
    sessionStorage.setItem('cmdv_device_id', fresh)
    cachedDeviceId = fresh
    return fresh
  } catch {
    cachedDeviceId = 'd_local'
    return cachedDeviceId
  }
}

let prewarmedAt = 0
export function prewarmApi(): void {
  const now = Date.now()
  if (now - prewarmedAt < 30_000) return
  prewarmedAt = now
  fetch('/api/health', { method: 'GET' }).catch(() => {})
}

export interface ReflexStreamResult {
  patch: string
  brain: 'cerebras' | 'groq' | 'haiku' | 'local-fallback'
  ttftMs: number
  totalMs: number
}

export async function requestReflexStream(opts: {
  benchId: string
  clipId: string
  mode: 'initial' | 'patch'
  redactedText: string
  currentProgram: string
  parsed: ParsedClip
  signal: AbortSignal
  onDelta?: (partial: string, brain: string) => void
}): Promise<ReflexStreamResult> {
  const res = await fetch('/api/reflex', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Device-Id': getDeviceId(),
    },
    body: JSON.stringify({
      benchId: opts.benchId,
      clipId: opts.clipId,
      mode: opts.mode,
      redactedText: opts.redactedText,
      currentProgram: opts.currentProgram,
      parsed: {
        kind: opts.parsed.kind,
        issues: opts.parsed.issues,
        deadlines: opts.parsed.deadlines,
        budgets: opts.parsed.budgets,
        secrets: opts.parsed.secrets,
        facts: opts.parsed.facts,
      },
    }),
    signal: opts.signal,
  })

  if (!res.ok || !res.body) {
    throw new Error(`Reflex HTTP ${res.status}`)
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  let currentEvent = ''
  let accum = ''
  let finalResult: ReflexStreamResult | null = null

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    const lines = buf.split('\n')
    buf = lines.pop() ?? ''

    for (const rawLine of lines) {
      const line = rawLine.trimEnd()
      if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim()
      } else if (line.startsWith('data:')) {
        const dataStr = line.slice(5).trim()
        if (!dataStr) continue
        try {
          const data = JSON.parse(dataStr) as Record<string, unknown>
          if (currentEvent === 'delta' && typeof data.delta === 'string') {
            accum += data.delta
            opts.onDelta?.(accum, String(data.brain ?? 'cerebras'))
          } else if (currentEvent === 'done') {
            finalResult = {
              patch: String(data.patch ?? accum),
              brain: (data.brain as ReflexStreamResult['brain']) ?? 'cerebras',
              ttftMs: Number(data.ttftMs ?? 0),
              totalMs: Number(data.totalMs ?? 0),
            }
          }
        } catch {
          // ignore malformed SSE chunk
        }
      }
    }
  }

  return (
    finalResult ?? {
      patch: accum,
      brain: 'local-fallback',
      ttftMs: 0,
      totalMs: 0,
    }
  )
}

export interface ConsolidateApiResponse {
  verdict: ConsolidationVerdict
  latencyMs: number
  brain: 'haiku' | 'local-fallback'
  cacheReadTokens: number
}

export interface VisionApiResponse {
  gist: string
  keys: string[]
  facts: Array<{ k: string; v: unknown; ref: string }>
  patch: string
  latencyMs: number
  brain: 'haiku' | 'local-fallback'
}

export async function requestVisionAnalyze(opts: {
  benchId: string
  clipId: string
  fileName?: string
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp'
  base64: string
  signal: AbortSignal
}): Promise<VisionApiResponse> {
  const res = await fetch('/api/vision', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Device-Id': getDeviceId(),
    },
    body: JSON.stringify({
      benchId: opts.benchId,
      clipId: opts.clipId,
      fileName: opts.fileName,
      mediaType: opts.mediaType,
      base64: opts.base64,
    }),
    signal: opts.signal,
  })
  if (!res.ok) throw new Error(`Vision HTTP ${res.status}`)
  return (await res.json()) as VisionApiResponse
}

export async function requestConsolidation(opts: {
  focus: string
  dismissed: string[]
  benches: BenchDigest[]
  signal: AbortSignal
}): Promise<ConsolidateApiResponse> {
  const res = await fetch('/api/consolidate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Device-Id': getDeviceId(),
    },
    body: JSON.stringify({
      v: 1,
      device: getDeviceId(),
      focus: opts.focus,
      dismissed: opts.dismissed,
      benches: opts.benches,
    }),
    signal: opts.signal,
  })
  if (!res.ok) throw new Error(`Consolidate HTTP ${res.status}`)
  return (await res.json()) as ConsolidateApiResponse
}
