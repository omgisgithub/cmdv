import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { z } from 'zod/v4'
import { canSpendProvider, recordProviderCall } from './guard'
import { CONSOLIDATOR_SYSTEM, REFLEX_SYSTEM } from './prompts'
import type { BenchDigest, ConsolidationVerdict, ParsedClip } from '../src/core/types'

export type BrainId = 'cerebras' | 'groq' | 'haiku' | 'local-fallback'

// Circuit breaker for Cerebras (3 failures in 60s -> skip for 2m)
let cerebrasFailTimes: number[] = []
let cerebrasSkipUntil = 0

function recordCerebrasFailure() {
  const now = Date.now()
  cerebrasFailTimes = cerebrasFailTimes.filter((t) => now - t < 60_000)
  cerebrasFailTimes.push(now)
  if (cerebrasFailTimes.length >= 3) {
    cerebrasSkipUntil = now + 120_000
  }
}

function getAnthropicClient(): Anthropic | null {
  const key = process.env.ANTHROPIC_API_KEY?.trim()
  if (!key) return null
  return new Anthropic({ apiKey: key })
}

export function getProviderCapabilities() {
  const hasCerebras = Boolean(process.env.CEREBRAS_API_KEY?.trim())
  const hasGroq = Boolean(process.env.GROQ_API_KEY?.trim())
  const hasAnthropic = Boolean(process.env.ANTHROPIC_API_KEY?.trim())
  const preferred = (process.env.LLM_PROVIDER?.trim().toLowerCase() || 'auto') as
    | 'auto'
    | 'cerebras'
    | 'groq'
    | 'anthropic'
  return { hasCerebras, hasGroq, hasAnthropic, preferred }
}

export interface ReflexRequestPayload {
  benchId: string
  clipId: string
  mode: 'initial' | 'patch'
  redactedText: string
  currentProgram: string
  parsed: Partial<ParsedClip>
}

function stripFences(raw: string): string {
  return raw
    .replace(/^```[a-z-]*\s*/i, '')
    .replace(/```\s*$/i, '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('```') && !l.startsWith('//') && !/^root\s*=/.test(l))
    .join('\n')
}

async function callOpenAICompatible(opts: {
  url: string
  apiKey: string
  model: string
  userContent: string
  timeoutMs: number
  onChunk: (text: string) => void
}): Promise<string> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs)
  try {
    const res = await fetch(opts.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${opts.apiKey}`,
      },
      body: JSON.stringify({
        model: opts.model,
        max_completion_tokens: 600,
        stream: true,
        messages: [
          { role: 'system', content: REFLEX_SYSTEM },
          { role: 'user', content: opts.userContent },
        ],
      }),
      signal: ctrl.signal,
    })

    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status}`)
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    let full = ''
    let gotFirstByte = false

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (!gotFirstByte) {
        gotFirstByte = true
        clearTimeout(timer)
      }
      buf += decoder.decode(value, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const payload = trimmed.slice(5).trim()
        if (payload === '[DONE]') continue
        try {
          const parsed = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string } }>
          }
          const delta = parsed.choices?.[0]?.delta?.content
          if (delta) {
            full += delta
            opts.onChunk(delta)
          }
        } catch {
          // ignore partial SSE line
        }
      }
    }
    return stripFences(full)
  } finally {
    clearTimeout(timer)
  }
}

async function callHaikuReflexStream(
  userContent: string,
  onChunk: (text: string) => void,
): Promise<string> {
  const client = getAnthropicClient()
  if (!client) throw new Error('ANTHROPIC_API_KEY not configured')
  const model = process.env.ANTHROPIC_MODEL?.trim() || 'claude-haiku-5-5'

  const stream = client.messages.stream(
    {
      model,
      max_tokens: 650,
      thinking: { type: 'disabled' },
      system: [
        {
          type: 'text',
          text: REFLEX_SYSTEM,
          cache_control: { type: 'ephemeral', ttl: '1h' },
        },
      ],
      messages: [{ role: 'user', content: userContent }],
    },
    { timeout: 10_000, maxRetries: 0 },
  )

  let full = ''
  for await (const event of stream) {
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      full += event.delta.text
      onChunk(event.delta.text)
    }
  }
  return stripFences(full)
}

/**
 * Deterministic reflex fallback when zero API keys are configured (or both cloud providers fail).
 */
export function buildDeterministicReflexFallback(req: ReflexRequestPayload): string {
  const ns = req.benchId
  const text = req.redactedText
  const lower = text.toLowerCase()

  // Follow-up #2 on Slack ask (adds second issue / shifts deadline / updates budget)
  if (req.mode === 'patch' && req.currentProgram.includes(`${ns}_issue = Query("github_issue"`)) {
    const out: string[] = []
    const newIssues = req.parsed.issues ?? []
    const bareMatch = text.match(/#(\d{1,6})/)
    const repoMatch = req.currentProgram.match(/repo:\s*"([^"]+)"/)
    const repo = newIssues[0] ? `${newIssues[0].owner}/${newIssues[0].repo}` : (repoMatch?.[1] ?? 'acme/checkout')
    const secondNum = newIssues[0]?.number ?? (bareMatch ? Number(bareMatch[1]) : null)

    if (secondNum && !req.currentProgram.includes(`number: ${secondNum}`)) {
      out.push(
        `${ns}_issue2 = Query("github_issue", {repo: ${JSON.stringify(repo)}, number: ${secondNum}}, {title: ${JSON.stringify(`#${secondNum}`)}, state: "open", labels: [], url: ${JSON.stringify(`https://github.com/${repo}/issues/${secondNum}`)}}, 120)`,
      )
      out.push(
        `${ns}_head = Tile([${ns}_gist, Source("issue", ${ns}_issue.title, ${ns}_issue.labels, ${ns}_issue.url), Source("issue", ${ns}_issue2.title, ${ns}_issue2.labels, ${ns}_issue2.url), ${ns}_note], ${JSON.stringify(`${repo} · + #${secondNum}`)}, 8)`,
      )
    }
    const deadline = req.parsed.deadlines?.[0]
    if (deadline) {
      out.push(`${ns}_due = Tile([Clock(${JSON.stringify(deadline.iso)}, ${JSON.stringify(deadline.label)})], "due", 4)`)
    }
    const budget = req.parsed.budgets?.[0]
    if (budget) {
      out.push(`${ns}_budget = ${budget.hours}`)
      out.push(`${ns}_meter = Meter($${ns}_elapsed / 3600, ${ns}_budget, ${JSON.stringify(`of ${budget.label}`)}, "h")`)
      out.push(`${ns}_work = Tile([Timer(${budget.seconds}, $${ns}_elapsed, $${ns}_running, $${ns}_t0), ${ns}_meter], "budget", 4)`)
    }
    if (out.length > 0) return out.join('\n')
  }

  // Follow-up #2 on Timesheet (USD + discount %)
  if (req.mode === 'patch' && req.currentProgram.includes(`${ns}_dials = Tile([Slider("Rate"`)) {
    const discMatch = text.match(/(\d{1,2})\s*%/)
    const discount = discMatch ? Number(discMatch[1]) : 10
    const wantUsd = /\busd\b|\$/i.test(text)
    const out: string[] = [`$${ns}_discount = ${discount}`]
    if (wantUsd) {
      out.push(`${ns}_fx = Query("fx", {from: "EUR", to: "USD"}, {rate: 1.08}, 300)`)
    }
    out.push(
      `${ns}_dials = Tile([Slider("Rate", $${ns}_rate, 40, 180, 5, "€/h"), Slider("VAT", $${ns}_vat, 0, 25, 1, "%"), Slider("Discount", $${ns}_discount, 0, 30, 1, "%")], "dials", 5)`,
    )
    if (wantUsd) {
      out.push(
        `${ns}_total = Tile([Stat("Invoice", @Round2(${ns}_hours * $${ns}_rate * (1 - $${ns}_discount / 100) * (1 + $${ns}_vat / 100) * ${ns}_fx.rate), "$"), Text("EUR→USD " + ${ns}_fx.rate + " · " + $${ns}_discount + "% off", "dim")], "total", 5)`,
      )
    } else {
      out.push(
        `${ns}_total = Tile([Stat("Invoice", @Round2(${ns}_hours * $${ns}_rate * (1 - $${ns}_discount / 100) * (1 + $${ns}_vat / 100)), "€"), Text($${ns}_discount + "% discount applied", "dim")], "total", 5)`,
      )
    }
    return out.join('\n')
  }

  // Follow-up #2 on Airlock (fresh JWT token)
  if (req.mode === 'patch' && req.currentProgram.includes(`${ns}_tok = Query("jwt_decode"`) && req.parsed.secrets?.[0]) {
    const fresh = req.parsed.secrets[0]
    const clipIdMatch = req.currentProgram.match(/clipId:\s*"([^"]+)"/)
    const originalClipId = clipIdMatch?.[1] ?? req.clipId
    return [
      `${ns}_tok = Query("jwt_decode", {ref: ${JSON.stringify(fresh.ref)}}, {claims: [], exp: null, expired: false, alg: ${JSON.stringify(fresh.alg ?? 'HS256')}}, 30)`,
      `${ns}_verdict = Tile([Text(${ns}_tok.expired ? "Token still expired. Check issuer clock." : "Fresh token active. Ready to retry request.", ${ns}_tok.expired ? "alert" : "ok"), Clock(${ns}_tok.exp, "exp")], "diagnosis", 12)`,
      `${ns}_key = Tile([Secret(${JSON.stringify(fresh.ref)}, ${JSON.stringify(fresh.label)}), Button("Copy curl with new token", @CopyLocal(${JSON.stringify(originalClipId)}, ${JSON.stringify(fresh.ref)}), "primary")], "airlock", 5)`,
    ].join('\n')
  }

  // Initial Slack ask enrichment
  if (req.mode === 'initial' && req.currentProgram.includes(`${ns}_issue = Query("github_issue"`)) {
    const budgetSec = req.parsed.budgets?.[0]?.seconds ?? 14400
    const warnThreshold = Math.round(budgetSec * 0.75)
    return [
      `${ns}_note = Text("Live GitHub sync · focus timer armed", "dim")`,
      `${ns}_risk = $${ns}_elapsed > ${warnThreshold} && @Count($${ns}_done) < 2 ? Text("75% budget spent, under half done", "alert") : null`,
      `${ns}_work = Tile([Timer(${budgetSec}, $${ns}_elapsed, $${ns}_running, $${ns}_t0), ${ns}_meter, ${ns}_risk], "budget", 4)`,
      `${ns}_plan = Tile([Checklist(["Inspect issue reproduction steps", "Implement core fix & edge cases", "Verify tests pass locally", "Open PR & reply in Slack"], $${ns}_done), Text(@Count($${ns}_done) + " of 4 done", "dim")], "plan", 8)`,
    ].join('\n')
  }

  // Initial Airlock enrichment
  if (req.mode === 'initial' && lower.includes('401') && req.parsed.secrets?.[0]?.kind === 'jwt') {
    const sec = req.parsed.secrets[0]
    return [
      `${ns}_verdict = Tile([Text(${ns}_tok.expired ? "Token expired. The 401 is not your code." : "Token active. Check endpoint scope.", ${ns}_tok.expired ? "title" : "ok"), Clock(${ns}_tok.exp, "exp")], "diagnosis", 12)`,
      `${ns}_key = Tile([Secret(${JSON.stringify(sec.ref)}, ${JSON.stringify(sec.label)}), Text("Paste a fresh JWT to rebuild curl locally", "dim")], "airlock", 5)`,
    ].join('\n')
  }

  return ''
}

export async function runReflexBrain(
  req: ReflexRequestPayload,
  onChunk: (delta: string, brain: BrainId) => void,
): Promise<{ patch: string; brain: BrainId; ttftMs: number; totalMs: number }> {
  const started = performance.now()
  let ttftMs = 0
  const userContent = JSON.stringify({
    benchId: req.benchId,
    clipId: req.clipId,
    mode: req.mode,
    redactedText: req.redactedText.slice(0, 1800),
    facts: req.parsed.facts ?? [],
    issues: req.parsed.issues ?? [],
    deadlines: req.parsed.deadlines ?? [],
    budgets: req.parsed.budgets ?? [],
    secrets: req.parsed.secrets ?? [],
    currentProgram: req.currentProgram.slice(0, 2600),
  })

  const { hasCerebras, hasGroq, hasAnthropic, preferred } = getProviderCapabilities()
  const now = Date.now()

  const order: Array<'cerebras' | 'groq' | 'haiku'> =
    preferred === 'anthropic'
      ? ['haiku']
      : preferred === 'groq'
        ? ['groq', 'haiku']
        : preferred === 'cerebras'
          ? ['cerebras', 'haiku']
          : ['cerebras', 'groq', 'haiku']

  for (const provider of order) {
    if (provider === 'cerebras' && hasCerebras && now >= cerebrasSkipUntil && canSpendProvider('cerebras')) {
      try {
        recordProviderCall('cerebras')
        const patch = await callOpenAICompatible({
          url: 'https://api.cerebras.ai/v1/chat/completions',
          apiKey: process.env.CEREBRAS_API_KEY!.trim(),
          model: process.env.CEREBRAS_MODEL?.trim() || 'gpt-oss-120b',
          userContent,
          timeoutMs: 2200,
          onChunk: (delta) => {
            if (!ttftMs) ttftMs = Math.round(performance.now() - started)
            onChunk(delta, 'cerebras')
          },
        })
        return { patch, brain: 'cerebras', ttftMs: ttftMs || Math.round(performance.now() - started), totalMs: Math.round(performance.now() - started) }
      } catch {
        recordCerebrasFailure()
      }
    }

    if (provider === 'groq' && hasGroq && canSpendProvider('groq')) {
      try {
        recordProviderCall('groq')
        const patch = await callOpenAICompatible({
          url: 'https://api.groq.com/openai/v1/chat/completions',
          apiKey: process.env.GROQ_API_KEY!.trim(),
          model: process.env.GROQ_MODEL?.trim() || 'openai/gpt-oss-120b',
          userContent,
          timeoutMs: 2500,
          onChunk: (delta) => {
            if (!ttftMs) ttftMs = Math.round(performance.now() - started)
            onChunk(delta, 'groq')
          },
        })
        return { patch, brain: 'groq', ttftMs: ttftMs || Math.round(performance.now() - started), totalMs: Math.round(performance.now() - started) }
      } catch {
        // fall through to Haiku
      }
    }

    if (provider === 'haiku' && hasAnthropic && canSpendProvider('haiku')) {
      try {
        recordProviderCall('haiku')
        const patch = await callHaikuReflexStream(userContent, (delta) => {
          if (!ttftMs) ttftMs = Math.round(performance.now() - started)
          onChunk(delta, 'haiku')
        })
        return { patch, brain: 'haiku', ttftMs: ttftMs || Math.round(performance.now() - started), totalMs: Math.round(performance.now() - started) }
      } catch {
        // fall through to deterministic fallback
      }
    }
  }

  const fallbackPatch = buildDeterministicReflexFallback(req)
  const totalMs = Math.max(1, Math.round(performance.now() - started))
  return { patch: fallbackPatch, brain: 'local-fallback', ttftMs: totalMs, totalMs }
}

// ---- Background Idle Consolidator (Claude Haiku 5.5 + 1h prompt cache) --------------------------

const VerdictSchema = z.object({
  verdict: z.enum(['none', 'merge', 'refine']),
  a: z.string().nullable(),
  b: z.string().nullable(),
  kind: z.enum(['link', 'update']).nullable(),
  confidence: z.enum(['high', 'low']),
  why: z.string(),
  headline: z.string(),
  patch: z.string(),
})

export interface ConsolidateRequestPayload {
  v: number
  device: string
  focus: string
  dismissed: string[]
  benches: BenchDigest[]
}

/**
 * Deterministic fallback consolidator (also used if Anthropic API key is absent/offline).
 */
export function buildDeterministicConsolidation(req: ConsolidateRequestPayload): ConsolidationVerdict {
  const dismissed = new Set(req.dismissed ?? [])
  const benches = req.benches ?? []
  const pairKey = (x: string, y: string) => [x, y].sort().join('+')

  // Look for issue + timesheet sharing a project key (e.g. proj:checkout)
  for (const a of benches) {
    if (a.kind !== 'issue') continue
    for (const b of benches) {
      if (b.id === a.id || b.kind !== 'timesheet') continue
      if (dismissed.has(pairKey(a.id, b.id))) continue
      const sharedProj = a.keys.find((k) => k.startsWith('proj:') && b.keys.includes(k))
      if (!sharedProj) continue
      const projName = sharedProj.slice(5)
      const projCol = b.schema?.cols.find((c) => /project|task/i.test(c.name))?.name ?? 'Project'
      const hoursCol = b.schema?.cols.find((c) => /hour|hrs|^h$/i.test(c.name))?.name ?? 'Hours'
      const groupedFact = b.facts.find((f) => f.k === 'hours.sum_by_project')?.v as Record<string, number> | undefined
      const logged = groupedFact?.[projName] ?? 0
      const budgetFact = a.facts.find((f) => f.k === 'budget.hours')?.v
      const budget = typeof budgetFact === 'number' ? budgetFact : 4
      const leftMins = Math.max(0, Math.round((budget - logged) * 60))
      const leftStr = leftMins >= 60 ? `${Math.floor(leftMins / 60)}h ${leftMins % 60}m` : `${leftMins}m`
      const aSections = a.sections.join(', ')
      const bSections = b.sections.filter((s) => !s.endsWith('_shape')).join(', ')

      return {
        verdict: 'merge',
        a: a.id,
        b: b.id,
        kind: 'link',
        confidence: 'high',
        why: `same project · ${projName}`,
        headline: `${logged}h of ${budget}h already logged — ${leftStr} left`,
        patch: [
          `m_rows = @Filter(${b.id}_data.rows, ${JSON.stringify(projCol)}, "contains", ${JSON.stringify(projName)})`,
          `m_logged = @Sum(m_rows.${hoursCol})`,
          `m_spent = m_logged + $${a.id}_elapsed / 3600`,
          `${a.id}_meter = Meter(m_spent, ${a.id}_budget, ${JSON.stringify(`of ${budget}h (incl. timesheet)`)}, "h")`,
          `${a.id}_note = Text(@Hm(${a.id}_budget - m_spent) + " left · " + m_logged + "h already logged", "accent")`,
          `m_root = Bench([${aSections}, ${bSections}])`,
        ].join('\n'),
      }
    }
  }

  return {
    verdict: 'none',
    a: null,
    b: null,
    kind: null,
    confidence: 'low',
    why: '',
    headline: '',
    patch: '',
  }
}

export interface VisionRequestPayload {
  benchId: string
  clipId: string
  fileName?: string
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp'
  base64: string
}

const VisionOutputSchema = z.object({
  gist: z.string(),
  keys: z.array(z.string()),
  facts: z.array(z.object({ k: z.string(), v: z.string() })),
  patch: z.string(),
})

export async function runVisionBrain(req: VisionRequestPayload): Promise<{
  gist: string
  keys: string[]
  facts: Array<{ k: string; v: unknown; ref: string }>
  patch: string
  latencyMs: number
  brain: 'haiku' | 'local-fallback'
}> {
  const started = performance.now()
  const ns = req.benchId
  const fileLabel = req.fileName ?? 'screenshot.png'
  const client = getAnthropicClient()

  if (!client || !canSpendProvider('haiku')) {
    return {
      gist: `Extracted · ${fileLabel}`,
      keys: [`file:${fileLabel.toLowerCase()}`],
      facts: [{ k: 'image.file', v: fileLabel, ref: `${ns}_photo` }],
      patch: [
        `${ns}_gist = Text(${JSON.stringify(`Captured ${fileLabel}`)}, "title")`,
        `${ns}_note = Text("Local preview ready (connect ANTHROPIC_API_KEY for live Vision extraction)", "dim")`,
      ].join('\n'),
      latencyMs: Math.max(1, Math.round(performance.now() - started)),
      brain: 'local-fallback',
    }
  }

  const model = process.env.ANTHROPIC_MODEL?.trim() || 'claude-haiku-5-5'
  try {
    recordProviderCall('haiku')
    const response = await client.messages.parse(
      {
        model,
        max_tokens: 750,
        thinking: { type: 'disabled' },
        output_config: {
          effort: 'medium',
          format: zodOutputFormat(VisionOutputSchema),
        },
        system: [
          {
            type: 'text',
            text: `${REFLEX_SYSTEM}\n\n## Vision Image Extraction Rules\nYou receive a dropped photo or screenshot (e.g., receipt, invoice, Slack message, error dialog, flight ticket, palette). Keep \`${ns}_photo = Tile([Photo("${req.clipId}", "${fileLabel}")], "image", 5)\` in \`${ns}_root = Bench([...])\` and generate rich interactive OpenUI Lang tiles (Stat for amounts/totals, Slider for tip/split, Checklist for action items, Clock for deadlines, Code for errors, Button with @CopyText for expense/reply summary) prefixed with \`${ns}_\`. Never write \`root =\`. Return JSON matching the schema.`,
          },
        ],
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: req.mediaType,
                  data: req.base64,
                },
              },
              {
                type: 'text',
                text: `Extract structured facts from this image (benchId="${ns}", clipId="${req.clipId}", fileName="${fileLabel}") and emit OpenUI Lang statements prefixed with "${ns}_" to replace "${ns}_summary" and update "${ns}_root = Bench([${ns}_photo, ...])".`,
              },
            ],
          },
        ],
      },
      { timeout: 12_000, maxRetries: 0 },
    )

    const out = response.parsed_output
    if (!out) throw new Error('Empty vision output')
    return {
      gist: out.gist.slice(0, 60),
      keys: out.keys.slice(0, 8),
      facts: out.facts.slice(0, 10).map((f) => ({ k: f.k, v: f.v, ref: `${ns}_summary` })),
      patch: stripFences(out.patch),
      latencyMs: Math.round(performance.now() - started),
      brain: 'haiku',
    }
  } catch {
    return {
      gist: `Image · ${fileLabel}`,
      keys: [`file:${fileLabel.toLowerCase()}`],
      facts: [{ k: 'image.file', v: fileLabel, ref: `${ns}_photo` }],
      patch: [
        `${ns}_gist = Text(${JSON.stringify(fileLabel)}, "title")`,
        `${ns}_note = Text("Could not extract text from image — kept visual preview", "dim")`,
      ].join('\n'),
      latencyMs: Math.round(performance.now() - started),
      brain: 'local-fallback',
    }
  }
}

export async function runConsolidatorBrain(req: ConsolidateRequestPayload): Promise<{
  verdict: ConsolidationVerdict
  latencyMs: number
  brain: 'haiku' | 'local-fallback'
  cacheReadTokens: number
}> {
  const started = performance.now()
  const client = getAnthropicClient()
  if (!client || !canSpendProvider('haiku')) {
    return {
      verdict: buildDeterministicConsolidation(req),
      latencyMs: Math.max(1, Math.round(performance.now() - started)),
      brain: 'local-fallback',
      cacheReadTokens: 0,
    }
  }

  const model = process.env.ANTHROPIC_MODEL?.trim() || 'claude-haiku-5-5'
  try {
    recordProviderCall('haiku')
    const response = await client.messages.parse(
      {
        model,
        max_tokens: 700,
        thinking: { type: 'disabled' },
        output_config: {
          effort: 'medium',
          format: zodOutputFormat(VerdictSchema),
        },
        system: [
          {
            type: 'text',
            text: CONSOLIDATOR_SYSTEM,
            cache_control: { type: 'ephemeral', ttl: '1h' },
          },
        ],
        messages: [
          {
            role: 'user',
            content: JSON.stringify({
              focus: req.focus,
              dismissed: req.dismissed,
              benches: req.benches,
            }),
          },
        ],
      },
      { timeout: 6000, maxRetries: 0 },
    )

    const cacheReadTokens =
      (response.usage as { cache_read_input_tokens?: number } | undefined)?.cache_read_input_tokens ?? 0

    if (response.stop_reason === 'refusal' || response.stop_reason === 'max_tokens' || !response.parsed_output) {
      return {
        verdict: { verdict: 'none', a: null, b: null, kind: null, confidence: 'low', why: '', headline: '', patch: '' },
        latencyMs: Math.round(performance.now() - started),
        brain: 'haiku',
        cacheReadTokens,
      }
    }

    const parsed = response.parsed_output
    return {
      verdict: {
        ...parsed,
        patch: stripFences(parsed.patch),
      },
      latencyMs: Math.round(performance.now() - started),
      brain: 'haiku',
      cacheReadTokens,
    }
  } catch {
    return {
      verdict: buildDeterministicConsolidation(req),
      latencyMs: Math.round(performance.now() - started),
      brain: 'local-fallback',
      cacheReadTokens: 0,
    }
  }
}
