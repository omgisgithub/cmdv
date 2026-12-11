// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { app } from '../server/index'
import { buildBenchDigest } from '@/core/digest'
import { fuseBenches, validateProgram } from '@/core/merge'
import { parseClip } from '@/core/parse'
import { buildSeedProgram } from '@/core/seed'
import { SHOWCASES } from '@/brain/showcases'
import { cmdvJsonSchema } from '@/lang/library'
import type { BenchRecord } from '@/core/types'

describe('server proxy & dual-brain API integration', () => {
  it('returns health with provider capabilities and spend snapshot', async () => {
    const res = await app.request('/api/health')
    expect(res.status).toBe(200)
    const data = (await res.json()) as { ok: boolean; providers: Record<string, unknown> }
    expect(data.ok).toBe(true)
    expect(typeof data.providers.hasAnthropic).toBe('boolean')
  })

  it('blocks unredacted secrets on /api/reflex with HTTP 422 (second-line Airlock guard)', async () => {
    const res = await app.request('/api/reflex', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        benchId: 'k1',
        clipId: 'c1',
        mode: 'initial',
        redactedText: 'Authorization: Bearer sk-ant-api03-1234567890abcdef1234567890',
        currentProgram: '',
        parsed: {},
      }),
    })
    expect(res.status).toBe(422)
  })

  it('serves github-issue and fx tools cleanly', async () => {
    const gh = await app.request('/api/tools/github-issue?repo=acme/checkout&number=180')
    expect(gh.status).toBe(200)
    const ghData = (await gh.json()) as { title: string; labels: string[] }
    expect(ghData.title).toContain('coupon')

    const fx = await app.request('/api/tools/fx?from=EUR&to=USD')
    expect(fx.status).toBe(200)
    const fxData = (await fx.json()) as { rate: number }
    expect(fxData.rate).toBeGreaterThan(0.5)
  })

  it('consolidates Showcase 01 (Slack #180) + Showcase 02 (Timesheet) into a schema-valid merged program', async () => {
    const c1 = parseClip(SHOWCASES[0].getPaste1(), 'c1')
    const c2 = parseClip(SHOWCASES[1].getPaste1(), 'c2')
    const s1 = buildSeedProgram('k1', c1)
    const s2 = buildSeedProgram('k2', c2)

    const mk = (id: string, index: number, clipId: string, s: ReturnType<typeof buildSeedProgram>): BenchRecord => ({
      id,
      index,
      clipIds: [clipId],
      program: s.program,
      rev: 1,
      origin: 'seed',
      phase: 'settled',
      epoch: 0,
      digest: s.digest,
      refined: false,
      createdAt: Date.now(),
      rawPreview: '',
      spans: [],
      lineOrigins: s.lineOrigins,
      changedStatements: [],
      telemetry: {
        seedMs: 1,
        paintMs: 16,
        dataMs: null,
        composedMs: null,
        brain: 'seed',
        statements: 8,
        added: 8,
        updated: 0,
        kept: 0,
        secretsSealed: 0,
        secretsSent: 0,
      },
    })

    const b1 = mk('k1', 1, 'c1', s1)
    const b2 = mk('k2', 2, 'c2', s2)

    const res = await app.request('/api/consolidate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Id': 'test-dev' },
      body: JSON.stringify({
        v: 1,
        device: 'test-dev',
        focus: 'k2',
        dismissed: [],
        benches: [buildBenchDigest(b1), buildBenchDigest(b2)],
      }),
    })
    expect(res.status).toBe(200)
    const data = (await res.json()) as {
      verdict: { verdict: string; a: string | null; b: string | null; patch: string; why: string; headline: string }
      brain: string
      latencyMs: number
    }
    expect(data.verdict.verdict).toBe('merge')
    expect(data.verdict.a).toBeTruthy()
    expect(data.verdict.b).toBeTruthy()
    const host = data.verdict.a === 'k1' ? b1 : b2
    const absorbed = data.verdict.a === 'k1' ? b2 : b1
    const fused = fuseBenches(
      host,
      absorbed,
      'k3',
      data.verdict.patch,
      { $k1_elapsed: 600, $k1_done: ['Review scope'] },
      { $k2_rate: 95, $k2_vat: 20 },
      cmdvJsonSchema,
      ['$k1_elapsed', '$k1_done', '$k2_rate'],
    )
    expect(fused.ok).toBe(true)
    if (fused.ok) {
      expect(validateProgram(fused.result.program, cmdvJsonSchema).ok).toBe(true)
    }
  }, 15_000)
})
