// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { app } from '../server/index'
import { buildDeterministicReflexFallback, enforceReflexPatch, planFromIssue, ungroundedNames, type ReflexRequestPayload } from '../server/providers'
import { clearIssueCache, fetchGitHubIssue, issueSnapshot } from '../server/tools'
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
    // Live when GitHub answers, the saved copy when it does not: either way a real issue with a working link.
    const gh = await app.request('/api/tools/github-issue?repo=thesysdev/openui&number=1869')
    expect(gh.status).toBe(200)
    const ghData = (await gh.json()) as { title: string; labels: string[]; url: string; found: boolean; body?: string }
    expect(ghData.url).toBe('https://github.com/thesysdev/openui/issues/1869')
    expect(ghData.found).toBe(true)
    expect(ghData.title.length).toBeGreaterThan(10)
    // The description is used on the server only.
    expect(ghData.body).toBeUndefined()

    const fx = await app.request('/api/tools/fx?from=EUR&to=USD')
    expect(fx.status).toBe(200)
    const fxData = (await fx.json()) as { rate: number }
    expect(fxData.rate).toBeGreaterThan(0.5)
  })

  it('consolidates Showcase 01 (Slack #1869) + Showcase 02 (Timesheet) into a schema-valid merged program', async () => {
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

  it('reads an issue live, shows no link for one that does not exist, and falls back to a saved copy', async () => {
    const reply = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

    clearIssueCache()
    const live = await fetchGitHubIssue('octo/repo', 7, reply(200, { title: 'Crash on save', state: 'open', html_url: 'https://github.com/octo/repo/issues/7', body: 'Steps to reproduce: open src/save.ts', labels: [{ name: 'bug' }] }))
    expect(live).toMatchObject({ title: 'Crash on save', labels: ['bug'], url: 'https://github.com/octo/repo/issues/7', live: true, found: true })
    expect(live.body).toContain('src/save.ts')

    clearIssueCache()
    const missing = await fetchGitHubIssue('acme/checkout', 180, reply(404, { message: 'Not Found' }))
    expect(missing).toMatchObject({ title: '#180', url: '', found: false, labels: ['Private, or not on GitHub'] })

    clearIssueCache()
    const limited = await fetchGitHubIssue('thesysdev/openui', 1869, reply(403, { message: 'rate limit' }))
    expect(limited).toMatchObject({ live: false, found: true, url: 'https://github.com/thesysdev/openui/issues/1869' })
    expect(limited.title).toContain('RadioGroup')

    clearIssueCache()
    const unknown = await fetchGitHubIssue('octo/repo', 9, async () => {
      throw new Error('offline')
    })
    expect(unknown).toMatchObject({ title: '#9', live: false, labels: [] })
    clearIssueCache()
  })

  it('plans from what the issue says, not from a template', () => {
    const steps = planFromIssue(issueSnapshot('thesysdev/openui', 1896)!)
    expect(steps).toContain('Start in Slider/index.tsx')
    expect(steps[steps.length - 1]).toBe('Open a PR that closes #1896')
    expect(steps.join(' ')).not.toMatch(/Review scope|Implement fix|Verify & ship/)
    // The goal is the first sentence of what the issue expects, not a clipped half of it.
    expect(steps).toContain('Fix it so that the volume form submits')
    expect(steps[0]).toBe('Reproduce #1896: Slider rules check the wrong value')
    expect(steps.every((st) => st.length <= 80)).toBe(true)

    const clip = parseClip(SHOWCASES[0].getPaste1(), 'c1')
    const seed = buildSeedProgram('k1', clip)
    const req: ReflexRequestPayload = { benchId: 'k1', clipId: 'c1', mode: 'initial', redactedText: clip.redactedText, currentProgram: seed.program, parsed: clip.parsed }
    const issue = issueSnapshot('thesysdev/openui', 1869)!
    // A model that forgot the plan still ends up with one, and it is the issue's.
    const enforced = enforceReflexPatch(req, 'k1_gist = Text("Required fields reject shown defaults", "title")', issue)
    expect(enforced).toContain('k1_plan = Tile([Checklist(["Follow the repro steps in #1869"')
    expect(enforced).toContain('Fix it so that the action fires and the form payload contains time: \\"morning\\"')
    const merged = `${seed.program}\n${buildDeterministicReflexFallback(req, issue)}`
    expect(merged).toContain('Open a PR that closes #1869')
  })

  it('fills in what a model left out of a follow-up on a task: the meter of the new budget, the step for the second issue', () => {
    const first = parseClip(SHOWCASES[0].getPaste1(), 'c1')
    const seed = buildSeedProgram('k1', first)
    const second = parseClip(SHOWCASES[0].getPaste2(), 'c2')
    const req: ReflexRequestPayload = { benchId: 'k1', clipId: 'c2', mode: 'patch', redactedText: second.redactedText, currentProgram: seed.program, parsed: second.parsed }
    // A model that moved the budget but forgot the meter and the plan.
    const model = ['k1_budget = 6', 'k1_work = Tile([Timer(21600, $k1_elapsed, $k1_running, $k1_t0), k1_meter], "Focus timer", 4)'].join('\n')
    const out = enforceReflexPatch(req, model, issueSnapshot('thesysdev/openui', 1896)!)
    expect(out).toContain('k1_meter = Meter($k1_elapsed / 3600, k1_budget, "of 6h", "h")')
    expect(out).toContain('k1_issue2 = Query("github_issue", {repo: "thesysdev/openui", number: 1896}')
    expect(out).toMatch(/k1_plan = .*"Also fix #1896: Slider rules check the wrong value"/)
    // What the model did write is kept as written, once.
    expect(out.split('\n').filter((l) => l.startsWith('k1_budget =')).length).toBe(1)
    expect(validateProgram(`${seed.program}\n${out}`, cmdvJsonSchema).ok).toBe(true)

    // A date is a fact read from the pasted words: where a model wrote its own, the rule-made line stands.
    const wrongDate = enforceReflexPatch(req, 'k1_due = Tile([Clock("2026-01-01T00:00:00Z", "Fri noon PST")], "Deadline", 4)', issueSnapshot('thesysdev/openui', 1896)!)
    expect(wrongDate).not.toContain('2026-01-01')
    expect(wrongDate).toContain(`k1_due = Tile([Clock("${second.parsed.deadlines[0].iso}", "Fri noon PST", 21600 - $k1_elapsed, "6h")], "Deadline", 4)`)
  })

  it('drops a plan that names a file or a function found nowhere in the paste or the issue', () => {
    const clip = parseClip(SHOWCASES[0].getPaste1(), 'c1')
    const seed = buildSeedProgram('k1', clip)
    const req: ReflexRequestPayload = { benchId: 'k1', clipId: 'c1', mode: 'initial', redactedText: clip.redactedText, currentProgram: seed.program, parsed: clip.parsed }
    const issue = issueSnapshot('thesysdev/openui', 1869)!

    // Copied from a prompt example about a stack trace: nothing in #1869 mentions format.ts or formatInvoice.
    const leaked = 'k1_plan = Tile([Checklist(["Open formatInvoice at src/billing/format.ts:42 and log the invoice", "Add a guard", "Open a PR"], $k1_done)], "Plan", 4)'
    const out = enforceReflexPatch(req, leaked, issue)
    expect(out).not.toMatch(/format\.ts|formatInvoice/)
    expect(out).toContain('k1_plan = Tile([Checklist(["Follow the repro steps in #1869"')
    // Without the issue to plan from, the leaked plan is still dropped: the bench keeps its own steps.
    expect(enforceReflexPatch(req, leaked, null)).toBe('')

    // A plan read from the issue names what the issue names, and stays as the model wrote it.
    const grounded = 'k1_plan = Tile([Checklist(["Open RadioGroup and log defaultValue", "Mirror the OptionCards pattern in Slider", "Check useStateField() gets the default", "Open a PR for #1869 on GitHub"], $k1_done)], "Plan", 4)'
    expect(enforceReflexPatch(req, grounded, issue)).toBe(grounded)
    expect(ungroundedNames(grounded, `#1869 ${issue.title}\n${issue.body}`)).toEqual([])
    expect(ungroundedNames(leaked, `${issue.title}\n${issue.body}`).sort()).toEqual(['format.ts', 'formatInvoice'])

    // On a trace the same names are in the paste, so the same step is fine there.
    const trace = parseClip("TypeError: Cannot read properties of undefined (reading 'total')\n    at formatInvoice (/app/src/billing/format.ts:42:27)\n    at buildSummary (/app/src/billing/summary.ts:18:12)", 'c2')
    const traceSeed = buildSeedProgram('k2', trace)
    const traceReq: ReflexRequestPayload = { benchId: 'k2', clipId: 'c2', mode: 'initial', redactedText: trace.redactedText, currentProgram: traceSeed.program, parsed: trace.parsed }
    const tracePlan = 'k2_plan = Tile([Checklist(["Open format.ts:42 and log the invoice argument", "Check buildSummary at summary.ts:18"], $k2_done)], "Plan", 4)'
    const wrongCause = 'k2_cause = Tile([Text("parseOrder in orders.py returns None.", "body")], "Likely cause", 4)'
    expect(enforceReflexPatch(traceReq, `${wrongCause}\n${tracePlan}`, null)).toBe(tracePlan)
  })

  it('always offers to copy the request once a fresh token is pasted, whatever the model wrote', () => {
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
    const jwt = (exp: number) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'u1', exp })}.sig_abcdef123456`
    const nowSec = Math.floor(Date.now() / 1000)
    const first = parseClip(`curl -X GET https://api.acme.dev/v2/invoices -H "Authorization: Bearer ${jwt(nowSec - 3600)}"\n{"error":"invalid_token","status":401}`, 'c1')
    const seed = buildSeedProgram('k1', first)
    const fresh = parseClip(jwt(nowSec + 3600), 'c2')
    const req: ReflexRequestPayload = { benchId: 'k1', clipId: 'c1', mode: 'patch', redactedText: fresh.redactedText, currentProgram: seed.program, parsed: fresh.parsed }
    const ref = fresh.parsed.secrets[0].ref

    // The model changed the verdict and left the button out.
    const fromModel = 'k1_verdict = Tile([Text("Token looks fine now.", "ok")], "Diagnosis", 4)'
    const enforced = enforceReflexPatch(req, fromModel)
    expect(enforced).toContain(`Button("Copy curl with new token", @CopyLocal("c1", "${ref}"), "primary")`)
    expect(enforced).toContain(`k1_tok = Query("jwt_decode", {ref: "${ref}"}`)
    expect(enforced).not.toContain('Token looks fine now.')
    expect(enforced.split('\n').filter((l) => l.startsWith('k1_verdict =')).length).toBe(1)

    const program = `${seed.program}\n${enforced}`
    expect(validateProgram(program.replace(/^root = .*$/m, '') + '\nroot = Stack([k1_root])', cmdvJsonSchema).ok).toBe(true)
    expect(buildDeterministicReflexFallback(req)).toContain('@CopyLocal("c1"')
  })
})
