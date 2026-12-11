// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askModel, fastModelSkipped, resetProviderBreaker } from '../server/providers'

// Only the fast model is configured: no hedge, no second provider, no network.
const KEYS = ['CEREBRAS_API_KEY', 'GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'LLM_PROVIDER'] as const
const saved: Record<string, string | undefined> = {}

/** A provider that streams the given text and stops with the given reason. */
function streaming(text: string, finish = 'stop'): typeof fetch {
  return (async () => {
    const chunks = [
      ...(text ? [`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: null }] })}\n\n`] : []),
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }] })}\n\n`,
      'data: [DONE]\n\n',
    ]
    const body = new ReadableStream({
      start(c) {
        for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk))
        c.close()
      },
    })
    return new Response(body, { status: 200 })
  }) as typeof fetch
}

const failing: typeof fetch = (async () => new Response('boom', { status: 500 })) as typeof fetch

describe('asking the fast model', () => {
  beforeEach(() => {
    for (const k of KEYS) saved[k] = process.env[k]
    for (const k of KEYS) delete process.env[k]
    process.env.CEREBRAS_API_KEY = 'test-key'
    resetProviderBreaker()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-11T10:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
    resetProviderBreaker()
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  })

  it('takes an empty edit with a normal stop as "nothing to change", and does not count it against the provider', async () => {
    for (let i = 0; i < 4; i += 1) {
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 11, 10, 0, i * 5)))
      const answer = await askModel({ system: 's', userContent: 'u', fetchImpl: streaming('') })
      expect(answer).toMatchObject({ text: '', brain: 'cerebras' })
    }
    expect(fastModelSkipped()).toBe(false)
  })

  it('does not use an empty reading, and still does not count it as the provider failing', async () => {
    for (let i = 0; i < 4; i += 1) {
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 11, 10, 0, i * 5)))
      expect(await askModel({ system: 's', userContent: 'u', raw: true, fetchImpl: streaming('') })).toBeNull()
    }
    // An answer cut off before it said anything is not used either, and is not a failure.
    expect(await askModel({ system: 's', userContent: 'u', fetchImpl: streaming('', 'length') })).toBeNull()
    expect(fastModelSkipped()).toBe(false)
  })

  it('stops asking a provider that fails three times in a minute, and two failures at the same moment count once', async () => {
    for (const second of [0, 1]) {
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 11, 10, 0, second)))
      expect(await askModel({ system: 's', userContent: 'u', fetchImpl: failing })).toBeNull()
    }
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 11, 10, 0, 10)))
    await askModel({ system: 's', userContent: 'u', fetchImpl: failing })
    expect(fastModelSkipped()).toBe(false)
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 11, 10, 0, 20)))
    await askModel({ system: 's', userContent: 'u', fetchImpl: failing })
    expect(fastModelSkipped()).toBe(true)
  })

  it('uses what the model wrote', async () => {
    const answer = await askModel({ system: 's', userContent: 'u', fetchImpl: streaming('k1_note = Text("ok", "body")') })
    expect(answer).toMatchObject({ text: 'k1_note = Text("ok", "body")', brain: 'cerebras', model: 'gpt-oss-120b' })
  })
})
