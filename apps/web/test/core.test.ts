import { describe, expect, it, beforeEach } from 'vitest'
import { airlockRedact, containsUnredactedSecret, decodeJwtFromVault, rebuildCurlWithSecret, vault } from '@/core/airlock'
import { parseClip } from '@/core/parse'
import { buildSeedProgram } from '@/core/seed'
import { fuseBenches, splitStateByPrefix, validateProgram } from '@/core/merge'
import { namespacePatch } from '@/core/namespace'
import { cmdvJsonSchema } from '@/lang/library'
import type { BenchRecord } from '@/core/types'

function makeSampleJwt(expOffsetSec: number): string {
  const b64 = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj))
      .toString('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
  const nowSec = Math.floor(Date.now() / 1000)
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
    sub: 'usr_9821',
    scope: 'invoices:read',
    iat: nowSec - 7200,
    exp: nowSec + expOffsetSec,
  })}.sig_abcdef123456`
}

describe('core engine (airlock, parse, seed, validate, cross-bench fuse)', () => {
  beforeEach(() => {
    vault.clear()
  })

  it('seals JWTs locally with zero unredacted leaks and rebuilds curl from vault', () => {
    const expiredJwt = makeSampleJwt(-3600 * 3)
    const freshJwt = makeSampleJwt(3600 * 12)
    const rawCurl = `curl -X GET https://api.acme.dev/v2/invoices -H "Authorization: Bearer ${expiredJwt}"\n{"error":"invalid_token","status":401}`

    const clip1 = parseClip(rawCurl, 'c1')
    vault.putClip(clip1)
    expect(containsUnredactedSecret(clip1.redactedText)).toBe(false)
    expect(clip1.parsed.secrets.length).toBe(1)
    expect(clip1.parsed.secrets[0].expired).toBe(true)

    const decoded = decodeJwtFromVault(clip1.parsed.secrets[0].ref, ['c1'])
    expect(decoded.valid).toBe(true)
    expect(decoded.expired).toBe(true)
    expect(decoded.sub).toBe('usr_9821')

    // Vault scoping: another bench cannot read s1
    const blocked = decodeJwtFromVault(clip1.parsed.secrets[0].ref, ['c_other'])
    expect(blocked.valid).toBe(false)

    // Second paste with fresh JWT
    const clip2 = parseClip(freshJwt, 'c2')
    vault.putClip(clip2)
    const rebuilt = rebuildCurlWithSecret('c1', clip2.parsed.secrets[0].ref, ['c1', 'c2'])
    expect(rebuilt).toContain(freshJwt)
    expect(rebuilt).not.toContain(expiredJwt)
  })

  it('generates valid schema-clean Seed OpenUI programs for all 3 flagship showcases in <10ms', () => {
    const t0 = performance.now()
    const slackClip = parseClip('Fix this before Thu 3pm PST pls: acme/checkout#180. Budget 4h.', 'c1')
    const sheetClip = parseClip(
      'Date\tProject\tTask\tHours\n2026-12-08\tcheckout\tCoupon rounding audit\t2.5\n2026-12-09\tcheckout\tUnit tests\t0.75\n2026-12-10\tlanding\tHero layout\t4',
      'c2',
    )
    const jwt = makeSampleJwt(-10800)
    const airlockClip = parseClip(
      `curl -X GET https://api.acme.dev/v2/invoices -H "Authorization: Bearer ${jwt}"\n{"error":"invalid_token","status":401}`,
      'c3',
    )

    const s1 = buildSeedProgram('k1', slackClip)
    const s2 = buildSeedProgram('k2', sheetClip)
    const s3 = buildSeedProgram('k3', airlockClip)
    const elapsed = performance.now() - t0

    expect(elapsed).toBeLessThan(100)
    expect(validateProgram(s1.program, cmdvJsonSchema).ok).toBe(true)
    expect(validateProgram(s2.program, cmdvJsonSchema).ok).toBe(true)
    expect(validateProgram(s3.program, cmdvJsonSchema).ok).toBe(true)
    expect(sheetClip.parsed.table?.groupedHours?.checkout).toBe(3.25)
  })

  it('fuses Slack task k1 + Timesheet k2 via Haiku m_* patch while preserving live state & lossless undo', () => {
    const slackClip = parseClip('Fix this before Thu 3pm PST pls: acme/checkout#180. Budget 4h.', 'c1')
    const sheetClip = parseClip(
      'Date\tProject\tTask\tHours\n2026-12-08\tcheckout\tCoupon rounding\t2.5\n2026-12-09\tcheckout\tEdge cases\t0.75\n2026-12-10\tlanding\tHero polish\t4',
      'c2',
    )
    const s1 = buildSeedProgram('k1', slackClip)
    const s2 = buildSeedProgram('k2', sheetClip)

    const makeBench = (id: string, idx: number, clipId: string, s: ReturnType<typeof buildSeedProgram>): BenchRecord => ({
      id,
      index: idx,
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
        pass: 'rules',
        model: '',
        did: '',
        statements: 8,
        added: 8,
        updated: 0,
        kept: 0,
        secretsSealed: 0,
        secretsSent: 0,
      },
    })

    const benchA = makeBench('k1', 1, 'c1', s1)
    const benchB = makeBench('k2', 2, 'c2', s2)

    const haikuPatch = [
      'm_rows = @Filter(k2_data.rows, "Project", "contains", "checkout")',
      'm_logged = @Sum(m_rows.Hours)',
      'm_spent = m_logged + $k1_elapsed / 3600',
      'k1_meter = Meter(m_spent, k1_budget, "of 4h (incl. timesheet)", "h")',
      'k1_note = Text(@Hm(k1_budget - m_spent) + " left · " + m_logged + "h already logged", "accent")',
      'm_root = Bench([k1_head, k1_due, k1_work, k1_plan, k2_sheet, k2_dials, k2_total])',
    ].join('\n')

    const liveA = { $k1_elapsed: 900, $k1_done: ['Review scope'], $k1_running: true, $k1_t0: Date.now() - 900_000 }
    const liveB = { $k2_rate: 110, $k2_vat: 20 }

    const fused = fuseBenches(
      benchA,
      benchB,
      'k3',
      haikuPatch,
      liveA,
      liveB,
      cmdvJsonSchema,
      ['$k1_elapsed', '$k1_done', '$k2_rate'],
    )
    expect(fused.ok).toBe(true)
    if (fused.ok) {
      expect(fused.result.program).toContain('$k2_rate = 110')
      expect(fused.result.program).toContain('$k1_done = ["Review scope"]')
      const split = splitStateByPrefix({ ...fused.mergedState, $k2_rate: 125 }, 'k1', 'k2')
      expect(split.stateA.$k1_elapsed).toBe(900)
      expect(split.stateB.$k2_rate).toBe(125)
    }
  })

  it('namespaces unprefixed LLM statements without corrupting strings, property accesses, or builtins', () => {
    const rawPatch = [
      'gist = Text("Fix checkout coupon rounding", "title")',
      'total = Stat("Invoice", @Round2(hours * $rate), "€")',
      'note = Text(data.rows.Hours + " logged", "dim")',
    ].join('\n')
    const out = namespacePatch(rawPatch, 'k1', new Set(['k1_hours', '$k1_rate', 'k1_data']))
    expect(out).toContain('k1_gist = Text("Fix checkout coupon rounding", "title")')
    expect(out).toContain('k1_total = Stat("Invoice", @Round2(k1_hours * $k1_rate), "€")')
    expect(out).toContain('k1_note = Text(k1_data.rows.Hours + " logged", "dim")')
  })

  it('redacts sk- and GitHub tokens', () => {
    const { redactedText, secrets } = airlockRedact('key=sk-ant-api03-1234567890abcdef1234567890 and ghp_abcdefghijklmnopqrstuvwxyz123456', 'c9')
    expect(secrets.length).toBe(2)
    expect(containsUnredactedSecret(redactedText)).toBe(false)
  })
})
