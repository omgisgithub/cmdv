import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { z } from 'zod/v4'
import { containsUnredactedSecret } from '../src/core/airlock'
import { canSpendProvider, recordProviderCall } from './guard'
import { CONSOLIDATOR_SYSTEM, REFLEX_SYSTEM } from './prompts'
import { parseReading, READER_SYSTEM, readerUserContent } from './reader'
import { fetchGitHubIssue, type GitHubIssueData } from './tools'
import type { Reading } from '../src/core/reading'
import { dueLine, workLines } from '../src/core/seed'
import type { ConsolidationVerdict, ParsedClip } from '../src/core/types'
import { fitsTimer } from '../src/core/when'
import { buildDeterministicConsolidation, type ConsolidateRequestPayload } from '../src/core/consolidate'

export type BrainId = 'cerebras' | 'groq' | 'haiku' | 'local-fallback'

// Circuit breaker for Cerebras (3 failures in 60s -> skip for 2m). Only the provider failing counts:
// an HTTP error, a timeout, a dropped stream. A model that answers "nothing to change" has answered.
let cerebrasFailTimes: number[] = []
let cerebrasSkipUntil = 0

/** A provider that answered, but with nothing usable for this question: not a reason to stop asking it. */
class UnusableAnswer extends Error {}

/** For tests: forget the failures counted so far. */
export function resetProviderBreaker() {
  cerebrasFailTimes = []
  cerebrasSkipUntil = 0
}

/** For tests and the health check: whether the fast model is being skipped right now. */
export function fastModelSkipped(): boolean {
  return Date.now() < cerebrasSkipUntil
}

function recordCerebrasFailure() {
  const now = Date.now()
  cerebrasFailTimes = cerebrasFailTimes.filter((t) => now - t < 60_000)
  // Two questions asked at the same moment that fail together are one slow moment, not two.
  if (cerebrasFailTimes.some((t) => now - t < 1500)) return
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
  /** The clock and the time zone of the browser that pasted, for a model that reads "today" and "tonight". */
  now?: string
  tz?: string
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
  reasoningEffort?: 'low' | 'medium' | 'high'
  onChunk: (text: string) => void
  /** The instructions; the OpenUI Lang composer when not given. */
  system?: string
  /** Return the answer as written, for an answer that is not OpenUI Lang. */
  raw?: boolean
  /** Swapped in for tests. */
  fetchImpl?: typeof fetch
}): Promise<{ text: string; finish: string }> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs)
  try {
    const body: Record<string, unknown> = {
      model: opts.model,
      max_completion_tokens: opts.reasoningEffort ? 1400 : 700,
      stream: true,
      messages: [
        { role: 'system', content: opts.system ?? REFLEX_SYSTEM },
        { role: 'user', content: opts.userContent },
      ],
    }
    if (opts.reasoningEffort) {
      body.reasoning_effort = opts.reasoningEffort
    }
    const res = await (opts.fetchImpl ?? fetch)(opts.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${opts.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })

    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status}`)
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    let full = ''
    let finish = ''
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
            choices?: Array<{ delta?: { content?: string }; finish_reason?: string | null }>
          }
          const delta = parsed.choices?.[0]?.delta?.content
          if (delta) {
            full += delta
            opts.onChunk(delta)
          }
          const why = parsed.choices?.[0]?.finish_reason
          if (why) finish = why
        } catch {
          // ignore partial SSE line
        }
      }
    }
    return { text: opts.raw ? full : stripFences(full), finish }
  } finally {
    clearTimeout(timer)
  }
}

async function callHaikuReflexStream(
  userContent: string,
  onChunk: (text: string) => void,
  system: string = REFLEX_SYSTEM,
  raw = false,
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
          text: system,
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
  return raw ? full : stripFences(full)
}

function clipWords(text: string, max: number): string {
  const clean = text.replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  const cut = clean.slice(0, max - 1)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 14)).trimEnd()}…`
}

/** "The action fires" -> "the action fires"; a name such as RadioGroup or API keeps its capitals. */
function lowerFirst(text: string): string {
  return /^[A-Z][a-z]+\b/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text
}

function lineId(line: string): string | null {
  return line.match(/^\s*(\$?[A-Za-z_]\w*)\s*=/)?.[1] ?? null
}

/** The issue a paste is about: the one it names, or a bare "#184" read against the repo the bench already has. */
function issueRefOf(req: ReflexRequestPayload): { repo: string; number: number } | null {
  const named = req.parsed.issues?.[0]
  if (named) return { repo: `${named.owner}/${named.repo}`, number: named.number }
  if (req.mode !== 'patch') return null
  const repo = req.currentProgram.match(/Query\("github_issue",\s*\{repo:\s*"([^"]+)"/)?.[1]
  const bare = req.redactedText.match(/(?:^|[\s(])#(\d{1,6})\b/)?.[1]
  return repo && bare ? { repo, number: Number(bare) } : null
}

/** A long title says the bug before its first colon; the detail after it is in the issue. */
function issueHeadline(title: string): string {
  return title.length > 44 ? title.split(/:\s|\s[-–—]\s/)[0] : title
}

/**
 * Steps for a task, taken from what its issue says: how to reproduce it, where the code is,
 * what should happen instead. Used when no model is available, and as the plan a model's answer must beat.
 */
export function planFromIssue(issue: Pick<GitHubIssueData, 'number' | 'title' | 'body'>): string[] {
  const n = issue.number
  const body = issue.body ?? ''
  const steps: string[] = []
  const headline = issueHeadline(issue.title)
  steps.push(/\b(?:repro|to reproduce|steps to reproduce)\b/i.test(body) ? `Follow the repro steps in #${n}` : `Reproduce #${n}: ${clipWords(headline, 44)}`)
  const file = body.match(/(?:[\w.@-]+\/)+[\w.-]+\.(?:tsx?|jsx?|mjs|py|go|rs|rb|java|kt|swift|css|scss|vue|svelte|cpp|c|h)\b/)?.[0]
  if (file) steps.push(`Start in ${file.split('/').slice(-2).join('/')}`)
  const expected = body.match(/expected(?:\s+behaviou?r)?\**\s*:?\**\s*(?:\n\s*)*(?:[-*]\s*)?([^\n]{8,200})/i)?.[1]
  // The first sentence of what the issue expects is the goal of the fix.
  const goal = expected?.split(/\.\s+(?=[A-Z"'`(])/)[0].replace(/[.\s]+$/, '')
  steps.push(goal ? `Fix it so that ${clipWords(lowerFirst(goal), 62)}` : 'Fix it and cover the edge cases')
  steps.push(/\btests?\b/i.test(body) ? 'Add the test the issue asks for' : 'Add a test for this case')
  steps.push(`Open a PR that closes #${n}`)
  return steps
}

/**
 * The same change a model would write, worked out by rule. It is the answer when no model is configured
 * or every provider fails, and it is the floor under the model's answer.
 */
export function buildDeterministicReflexFallback(req: ReflexRequestPayload, issue: GitHubIssueData | null = null): string {
  const ns = req.benchId
  const text = req.redactedText
  const lower = text.toLowerCase()
  const grounded = issue && issue.found && (issue.body ?? '').trim().length > 0 ? issue : null

  // Follow-up on a task (adds a second issue, moves the deadline, changes the budget)
  if (req.mode === 'patch' && req.currentProgram.includes(`${ns}_issue = Query("github_issue"`)) {
    const out: string[] = []
    const ref = issueRefOf(req)

    if (ref && !req.currentProgram.includes(`number: ${ref.number}`)) {
      out.push(
        `${ns}_issue2 = Query("github_issue", {repo: ${JSON.stringify(ref.repo)}, number: ${ref.number}}, {title: ${JSON.stringify(`#${ref.number}`)}, state: "open", labels: [], url: ${JSON.stringify(`https://github.com/${ref.repo}/issues/${ref.number}`)}}, 120)`,
      )
      out.push(
        `${ns}_head = Tile([${ns}_gist, Source("issue", ${ns}_issue.title, ${ns}_issue.labels, ${ns}_issue.url), Source("issue", ${ns}_issue2.title, ${ns}_issue2.labels, ${ns}_issue2.url), ${ns}_note], "Issues", 4)`,
      )
      // The plan grows by the second issue; the steps already there, and their ticks, stay.
      const planned = req.currentProgram.match(new RegExp(`^${ns}_plan = Tile\\(\\[Checklist\\((\\[.*?\\]), \\$${ns}_done\\)\\]`, 'm'))?.[1]
      if (planned) {
        try {
          const items = JSON.parse(planned) as string[]
          const extra = grounded ? `Also fix #${ref.number}: ${clipWords(issueHeadline(grounded.title), 44)}` : `Also fix #${ref.number} in the same PR`
          if (!items.some((it) => it.includes(`#${ref.number}`))) {
            const at = items.findIndex((it) => /\bPR\b|pull request/i.test(it))
            const next = at >= 0 ? [...items.slice(0, at), extra, ...items.slice(at)] : [...items, extra]
            out.push(`${ns}_plan = Tile([Checklist(${JSON.stringify(next.slice(0, 7))}, $${ns}_done)], "Plan", 4)`)
          }
        } catch {
          // the plan is left as it is
        }
      }
    }
    const deadline = req.parsed.deadlines?.[0]
    const budget = req.parsed.budgets?.[0]
    const timed = budget && fitsTimer(budget) ? budget : undefined
    // The clock is told how long the work takes, so it can say when that no longer fits.
    if (deadline) out.push(dueLine(ns, deadline, timed))
    if (timed) out.push(...workLines(ns, timed))
    if (out.length > 0) return out.join('\n')
  }

  // Follow-up on a timesheet (USD, a discount)
  if (req.mode === 'patch' && req.currentProgram.includes(`${ns}_dials = Tile([Slider("Rate"`)) {
    const discMatch = text.match(/(\d{1,2})\s*%/)
    const discount = discMatch ? Number(discMatch[1]) : 10
    const wantUsd = /\busd\b|\$/i.test(text)
    const out: string[] = [`$${ns}_discount = ${discount}`]
    if (wantUsd) {
      out.push(`${ns}_fx = Query("fx", {from: "EUR", to: "USD"}, {rate: 1.08}, 300)`)
    }
    out.push(
      `${ns}_dials = Tile([Slider("Rate", $${ns}_rate, 40, 180, 5, "€/h"), Slider("VAT", $${ns}_vat, 0, 25, 1, "%"), Slider("Discount", $${ns}_discount, 0, 30, 1, "%")], "Rate, VAT and discount", 4)`,
    )
    if (wantUsd) {
      out.push(
        `${ns}_total = Tile([Stat("Invoice", @Round2(${ns}_hours * $${ns}_rate * (1 - $${ns}_discount / 100) * (1 + $${ns}_vat / 100) * ${ns}_fx.rate), "$"), Text("In USD at " + ${ns}_fx.rate + ", with " + $${ns}_discount + "% off", "dim")], "Invoice", 4)`,
      )
    } else {
      out.push(
        `${ns}_total = Tile([Stat("Invoice", @Round2(${ns}_hours * $${ns}_rate * (1 - $${ns}_discount / 100) * (1 + $${ns}_vat / 100)), "€"), Text("With " + $${ns}_discount + "% off", "dim")], "Invoice", 4)`,
      )
    }
    return out.join('\n')
  }

  // Follow-up on a sealed secret: a fresh one is pasted
  const freshLines = freshSecretLines(req)
  if (freshLines) return freshLines.join('\n')

  // A task, first pass: the timer warns when the budget runs out, and the plan follows the issue
  if (req.mode === 'initial' && req.currentProgram.includes(`${ns}_issue = Query("github_issue"`)) {
    const budgetSec = req.parsed.budgets?.[0]?.seconds
    const out: string[] = []
    if (budgetSec && req.currentProgram.includes(`${ns}_meter =`)) {
      const warnThreshold = Math.round(budgetSec * 0.75)
      out.push(
        `${ns}_risk = $${ns}_elapsed > ${warnThreshold} && @Count($${ns}_done) < 2 ? Text("Most of the budget is spent and less than half is done", "alert") : null`,
        `${ns}_work = Tile([Timer(${budgetSec}, $${ns}_elapsed, $${ns}_running, $${ns}_t0), ${ns}_meter, ${ns}_risk], "Focus timer", 4)`,
      )
    }
    if (grounded) out.push(`${ns}_plan = Tile([Checklist(${JSON.stringify(planFromIssue(grounded))}, $${ns}_done)], "Plan", 4)`)
    return out.join('\n')
  }

  // A failing request with a token, first pass
  if (req.mode === 'initial' && lower.includes('401') && req.parsed.secrets?.[0]?.kind === 'jwt') {
    const sec = req.parsed.secrets[0]
    return [
      `${ns}_verdict = Tile([Text(${ns}_tok.expired ? "Token expired. The 401 is not your code." : "The token is valid. Check the scope of the endpoint.", ${ns}_tok.expired ? "title" : "ok"), Clock(${ns}_tok.exp, "Token expiry")], "Diagnosis", 4)`,
      `${ns}_key = Tile([Secret(${JSON.stringify(sec.ref)}, ${JSON.stringify(sec.label)}), Text("Paste a fresh token and the request is rebuilt here.", "dim")], "Token", 4)`,
    ].join('\n')
  }

  return ''
}

/**
 * What a freshly pasted secret changes on a sealed-secret bench: the token is swapped, the verdict is
 * read again, and the request can be copied with the new secret. Null when the paste is not that.
 */
function freshSecretLines(req: ReflexRequestPayload): string[] | null {
  const ns = req.benchId
  const fresh = req.parsed.secrets?.[0]
  if (req.mode !== 'patch' || !fresh || !req.currentProgram.includes(`${ns}_key = Tile([Secret(`)) return null
  const hasRequest = req.currentProgram.split('\n').some((l) => l.startsWith(`${ns}_req =`))
  const secret = `Secret(${JSON.stringify(fresh.ref)}, ${JSON.stringify(fresh.label)})`
  // The request is rebuilt in the browser from the first clip of the bench, which is the one sent as clipId.
  const key = hasRequest
    ? `${ns}_key = Tile([${secret}, Button("Copy curl with new token", @CopyLocal(${JSON.stringify(req.clipId)}, ${JSON.stringify(fresh.ref)}), "primary")], "Token", 4)`
    : `${ns}_key = Tile([${secret}], "Token", 4)`
  if (fresh.kind === 'jwt' && req.currentProgram.includes(`${ns}_tok = Query("jwt_decode"`)) {
    return [
      `${ns}_tok = Query("jwt_decode", {ref: ${JSON.stringify(fresh.ref)}}, {claims: [], exp: null, expired: false, alg: ${JSON.stringify(fresh.alg ?? 'HS256')}}, 30)`,
      `${ns}_verdict = Tile([Text(${ns}_tok.expired ? "This token has expired too. Check the issuer clock." : "The new token is valid. Retry the request.", ${ns}_tok.expired ? "alert" : "ok"), Clock(${ns}_tok.exp, "Token expiry")], "Diagnosis", 4)`,
      key,
    ]
  }
  return [`${ns}_verdict = Tile([Text("The new secret is sealed. Retry the request with it.", "ok")], "Diagnosis", 4)`, key]
}

/** Words that look like code names but are ordinary product names. */
const KNOWN_NAMES = new Set([
  'github', 'gitlab', 'javascript', 'typescript', 'openui', 'openai', 'macos', 'ios', 'iphone', 'ipad', 'readme', 'devtools',
  'graphql', 'postgresql', 'mysql', 'nodejs', 'webkit', 'youtube', 'whatsapp', 'paypal', 'linkedin', 'eslint', 'vscode',
])

const CODE_FILE_RE = /[\w./-]*[\w-]+\.(?:tsx?|jsx?|mjs|cjs|py|go|rs|rb|java|kt|swift|css|scss|vue|svelte|php|cs|cpp|c|h|json|ya?ml|sql|sh)\b/g
const CODE_NAME_RE = /\b[a-z]+[A-Z][A-Za-z0-9]*\b|\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+\b|\b[a-z]{2,}_[a-z][a-z_]*\b/g

/**
 * The files, code names and issue numbers that the words of a statement name and that appear nowhere in what
 * the model was given: the paste, the issue, the bench as it stands. A plan that sends someone to "format.ts:42"
 * for an issue about a slider was copied from an example, not read from the issue.
 */
export function ungroundedNames(line: string, corpus: string): string[] {
  const known = corpus.toLowerCase()
  const said = Array.from(line.matchAll(/"((?:[^"\\]|\\.)*)"/g), (m) => m[1]).join(' \n ')
  const names = new Set<string>()
  for (const m of said.matchAll(CODE_FILE_RE)) names.add(m[0].split('/').pop() ?? m[0])
  for (const m of said.replace(CODE_FILE_RE, ' ').matchAll(CODE_NAME_RE)) names.add(m[0])
  for (const m of said.matchAll(/#\d{1,6}\b/g)) names.add(m[0])
  return [...names].filter((name) => !KNOWN_NAMES.has(name.toLowerCase()) && !known.includes(name.toLowerCase()))
}

/**
 * What a model wrote, with the parts that must not be left to chance put in by rule:
 * after a fresh secret the token, the verdict and the copy button are always there,
 * and a task whose issue could be read always gets a plan.
 */
export function enforceReflexPatch(req: ReflexRequestPayload, modelPatch: string, issue: GitHubIssueData | null = null): string {
  const ns = req.benchId
  // What the model was given to read. A plan or a diagnosis that names a file, a function or an issue found
  // nowhere in it is dropped: the bench keeps the steps it has, or gets the ones made by rule below.
  const corpus = [req.redactedText, req.currentProgram, issue?.found ? `#${issue.number} ${issue.title}\n${issue.body ?? ''}` : ''].join('\n')
  const lines = modelPatch
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .filter((l) => {
      const id = lineId(l)
      return (id !== `${ns}_plan` && id !== `${ns}_cause`) || ungroundedNames(l, corpus).length === 0
    })

  const fresh = freshSecretLines(req)
  if (fresh) {
    const owned = new Set(fresh.map(lineId))
    return [...lines.filter((l) => !owned.has(lineId(l))), ...fresh].join('\n')
  }

  const isTask = req.currentProgram.includes(`${ns}_issue = Query("github_issue"`)
  // A follow-up on a task changes several tiles at once (the second issue, the deadline, the budget and its meter,
  // the plan). Whatever the model left out of that set is filled in by rule, so the tiles never disagree.
  if (req.mode === 'patch' && isTask && lines.length > 0) {
    // The date and the budget are facts read from the pasted words: there the rule-made line wins.
    const facts = new Set([`${ns}_due`, `${ns}_budget`, `${ns}_meter`])
    for (const line of buildDeterministicReflexFallback(req, issue).split('\n')) {
      const id = lineId(line)
      if (!line.trim() || !id) continue
      const at = lines.findIndex((l) => lineId(l) === id)
      if (at < 0) lines.push(line)
      else if (facts.has(id)) lines[at] = line
    }
  }
  if (req.mode === 'initial' && isTask && issue?.found && (issue.body ?? '').trim() && !lines.some((l) => lineId(l) === `${ns}_plan`)) {
    lines.push(`${ns}_plan = Tile([Checklist(${JSON.stringify(planFromIssue(issue))}, $${ns}_done)], "Plan", 4)`)
  }
  return lines.join('\n')
}

export interface ReflexResult {
  patch: string
  /** The rule-made version of the same change, for the browser to fall back on if the model's patch does not hold. */
  fallbackPatch: string
  brain: BrainId
  /** The model that wrote `patch`, when one did. */
  model?: string
  /** What a model read in a pasted text: its kind, its date and effort, steps and a reply. */
  reading?: Reading | null
  /** The model that read it. */
  readModel?: string
  ttftMs: number
  totalMs: number
}

/** The issue a paste names, read from GitHub. Waits a moment at most: the bench is already on screen. */
async function readIssueContext(req: ReflexRequestPayload): Promise<GitHubIssueData | null> {
  const ref = issueRefOf(req)
  if (!ref) return null
  try {
    return await Promise.race([
      fetchGitHubIssue(ref.repo, ref.number),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
    ])
  } catch {
    return null
  }
}

/** A pasted text a model should read: prose, with no table, request, trace or secret in it. */
function isProse(req: ReflexRequestPayload): boolean {
  const kind = req.parsed.kind
  return (kind === 'issue' || kind === 'notes' || kind === 'email' || kind === 'text') && (req.parsed.secrets?.length ?? 0) === 0
}

export interface ModelAnswer {
  text: string
  brain: Exclude<BrainId, 'local-fallback'>
  model: string
}

/** How long the fast model may stay silent before Claude Haiku is asked the same question alongside it. */
const HEDGE_MS = 1200

/**
 * One question to the fastest model that answers. The fast model (gpt-oss on Cerebras, then on Groq) is asked
 * first. If it has said nothing after a moment, or has failed, Claude Haiku is asked too, and the first usable
 * answer wins: one slow provider does not hold the bench up. Null when none is configured or none answers.
 */
/**
 * Whether an answer can be used. An empty edit with a normal stop is the answer "nothing to change" (the seed is
 * already right): it is used, and it costs nothing. An empty reading, or an answer cut off by the token limit before
 * it said anything, is not usable, but the provider worked: it is not counted against it.
 */
function checkUsable(out: { text: string; finish: string }, raw?: boolean) {
  if (out.text.trim()) return
  if (raw) throw new UnusableAnswer('empty reading')
  if (out.finish === 'length') throw new UnusableAnswer('cut off before it said anything')
}

export async function askModel(opts: {
  system: string
  userContent: string
  raw?: boolean
  onChunk?: (delta: string, brain: BrainId) => void
  /** Swapped in for tests. */
  fetchImpl?: typeof fetch
}): Promise<ModelAnswer | null> {
  const { hasCerebras, hasGroq, hasAnthropic, preferred } = getProviderCapabilities()
  const now = Date.now()
  const useCerebras = (preferred === 'auto' || preferred === 'cerebras') && hasCerebras && now >= cerebrasSkipUntil && canSpendProvider('cerebras')
  const useGroq = (preferred === 'auto' || preferred === 'groq') && hasGroq && canSpendProvider('groq')
  const useHaiku = hasAnthropic && canSpendProvider('haiku')
  const why = (who: string, err: unknown) => {
    // DEBUG_PROVIDERS=1 says why a provider was skipped. Never the request, never a key.
    if (process.env.DEBUG_PROVIDERS) console.error(`[cmdv] ${who} failed: ${err instanceof Error ? err.message : String(err)}`)
  }

  const fast = async (): Promise<ModelAnswer | null> => {
    if (useCerebras) {
      try {
        recordProviderCall('cerebras')
        const model = process.env.CEREBRAS_MODEL?.trim() || 'gpt-oss-120b'
        const out = await callOpenAICompatible({
          url: 'https://api.cerebras.ai/v1/chat/completions',
          apiKey: process.env.CEREBRAS_API_KEY!.trim(),
          model,
          system: opts.system,
          raw: opts.raw,
          userContent: opts.userContent,
          timeoutMs: 3000,
          reasoningEffort: /gpt-oss/i.test(model) ? 'low' : undefined,
          onChunk: (delta) => opts.onChunk?.(delta, 'cerebras'),
          fetchImpl: opts.fetchImpl,
        })
        checkUsable(out, opts.raw)
        return { text: out.text, brain: 'cerebras', model }
      } catch (err) {
        why('cerebras', err)
        // A model that had nothing usable to say for this paste is not a provider that is down.
        if (!(err instanceof UnusableAnswer)) recordCerebrasFailure()
      }
    }
    if (useGroq) {
      try {
        recordProviderCall('groq')
        const model = process.env.GROQ_MODEL?.trim() || 'openai/gpt-oss-120b'
        const out = await callOpenAICompatible({
          url: 'https://api.groq.com/openai/v1/chat/completions',
          apiKey: process.env.GROQ_API_KEY!.trim(),
          model,
          system: opts.system,
          raw: opts.raw,
          userContent: opts.userContent,
          timeoutMs: 2500,
          onChunk: (delta) => opts.onChunk?.(delta, 'groq'),
          fetchImpl: opts.fetchImpl,
        })
        checkUsable(out, opts.raw)
        return { text: out.text, brain: 'groq', model: model.split('/').pop() ?? model }
      } catch (err) {
        why('groq', err)
      }
    }
    return null
  }

  let haiku: Promise<ModelAnswer | null> | null = null
  const askHaiku = (): Promise<ModelAnswer | null> => {
    if (!useHaiku) return Promise.resolve(null)
    haiku ??= (async () => {
      try {
        recordProviderCall('haiku')
        const text = await callHaikuReflexStream(opts.userContent, (delta) => opts.onChunk?.(delta, 'haiku'), opts.system, opts.raw)
        // An empty edit means "nothing to change"; an empty reading is no reading.
        if (!text.trim() && opts.raw) throw new Error('Empty Haiku reading')
        return { text, brain: 'haiku' as const, model: process.env.ANTHROPIC_MODEL?.trim() || 'claude-haiku-5-5' }
      } catch (err) {
        why('haiku', err)
        return null
      }
    })()
    return haiku
  }

  if (!useCerebras && !useGroq) return askHaiku()

  return new Promise<ModelAnswer | null>((resolve) => {
    let done = false
    let pending = 1 // the fast model
    const finish = (answer: ModelAnswer | null) => {
      if (done) return
      if (answer) {
        done = true
        resolve(answer)
        return
      }
      pending -= 1
      if (pending === 0) {
        done = true
        resolve(null)
      }
    }
    const startHaiku = () => {
      if (haiku || !useHaiku) return
      pending += 1
      void askHaiku().then(finish)
    }
    const hedge = setTimeout(startHaiku, HEDGE_MS)
    void fast().then((answer) => {
      clearTimeout(hedge)
      // The fast model failed before the hedge fired: Haiku is asked now.
      if (!answer) startHaiku()
      finish(answer)
    })
  })
}

/** A model reads a pasted text and says what is in it. Null when no model answers or the answer cannot be used. */
async function readPaste(req: ReflexRequestPayload): Promise<{ reading: Reading; model: string } | null> {
  const answer = await askModel({ system: READER_SYSTEM, userContent: readerUserContent(req.redactedText, req.now, req.tz), raw: true })
  if (!answer) return null
  const reading = parseReading(answer.text, req.redactedText)
  if (!reading) return null
  // A step that names a file, a tool or a code name found nowhere in the text was not read from it.
  reading.steps = reading.steps.filter((step) => ungroundedNames(JSON.stringify(step), req.redactedText).length === 0)
  return { reading, model: answer.model }
}

/**
 * What the server adds to a paste the browser has already drawn by rule.
 *
 * A pasted text (a message, a task, notes) is READ by a model: it says what kind of thing it is, points at the
 * words that carry the date, the effort and the reference, and writes the steps and the reply. The browser
 * checks those words against the text and rebuilds the bench from them.
 *
 * OpenUI Lang is COMPOSED by a model where the bench itself changes shape: a follow-up paste onto a bench,
 * a stack trace, a sealed token, and the plan of a task whose GitHub issue could be read.
 */
export async function runReflexBrain(
  req: ReflexRequestPayload,
  onChunk: (delta: string, brain: BrainId) => void,
): Promise<ReflexResult> {
  const started = performance.now()
  let ttftMs = 0

  const prose = req.mode === 'initial' && isProse(req)
  const reader = prose ? readPaste(req).catch(() => null) : Promise.resolve(null)

  const issue = await readIssueContext(req)
  // What the issue says, for the model to plan from. It is public text, but it is still checked for secrets.
  const excerpt = issue?.found ? (issue.body ?? '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').slice(0, 900) : ''
  const issueForModel =
    issue?.found && !containsUnredactedSecret(`${issue.title}\n${excerpt}`)
      ? { number: issue.number, title: issue.title, state: issue.state, labels: issue.labels, body: excerpt }
      : undefined

  const fallbackPatch = buildDeterministicReflexFallback(req, issue)
  // A pasted text is rebuilt from its reading. Only the plan of a task with a readable issue is composed on top.
  const compose = !prose || Boolean(issueForModel && excerpt.trim())

  const userContent = JSON.stringify({
    benchId: req.benchId,
    clipId: req.clipId,
    mode: req.mode,
    kind: req.parsed.kind,
    redactedText: req.redactedText.slice(0, 1800),
    facts: req.parsed.facts ?? [],
    issues: req.parsed.issues ?? [],
    issue: issueForModel,
    deadlines: req.parsed.deadlines ?? [],
    budgets: req.parsed.budgets ?? [],
    secrets: req.parsed.secrets ?? [],
    people: req.parsed.people ?? [],
    actions: req.parsed.actions ?? [],
    error: req.parsed.error ?? undefined,
    currentProgram: req.currentProgram.slice(0, 2600),
  })

  const [answer, read] = await Promise.all([
    compose
      ? askModel({
          system: REFLEX_SYSTEM,
          userContent,
          onChunk: (delta, brain) => {
            if (!ttftMs) ttftMs = Math.round(performance.now() - started)
            onChunk(delta, brain)
          },
        })
      : Promise.resolve(null),
    reader,
  ])

  const totalMs = Math.max(1, Math.round(performance.now() - started))
  return {
    patch: answer ? enforceReflexPatch(req, answer.text, issue) : fallbackPatch,
    fallbackPatch,
    brain: answer?.brain ?? 'local-fallback',
    model: answer?.model,
    reading: read?.reading ?? null,
    readModel: read?.model,
    ttftMs: ttftMs || totalMs,
    totalMs,
  }
}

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

export type { ConsolidateRequestPayload }

export { buildDeterministicConsolidation }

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
      gist: fileLabel,
      keys: [`file:${fileLabel.toLowerCase()}`],
      facts: [{ k: 'image.file', v: fileLabel, ref: `${ns}_photo` }],
      patch: [
        `${ns}_gist = Text("The photo is saved here.", "title")`,
        `${ns}_note = Text("Reading what is in it needs a model key on the server.", "dim")`,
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
            text: `${REFLEX_SYSTEM}\n\n## Vision Image Extraction Rules\nYou receive a dropped photo or screenshot (e.g., receipt, invoice, Slack message, error dialog, flight ticket, palette). Keep \`${ns}_photo = Tile([Photo("${req.clipId}", "${fileLabel}")], "Photo", 4)\` in \`${ns}_root = Bench([...])\` and add at most four more Tiles, each span 4 with a 1-3 word sentence-case label and ONE main fact (Stat for an amount or total, Clock for a deadline, Slider for tip or split, Checklist for action items, Code for an error, Button with @CopyText for a summary to send) prefixed with \`${ns}_\`. Never write \`root =\`. Return JSON matching the schema.`,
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
      gist: fileLabel,
      keys: [`file:${fileLabel.toLowerCase()}`],
      facts: [{ k: 'image.file', v: fileLabel, ref: `${ns}_photo` }],
      patch: [
        `${ns}_gist = Text("The photo is saved here.", "title")`,
        `${ns}_note = Text("It could not be read this time.", "dim")`,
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
    // A task and a timesheet that share a project are a pair the local rule knows exactly:
    // its numbers are computed, not written, and it respects what the user already dismissed.
    // The model sometimes passes on that pair or misstates the hours, so the local verdict wins there.
    const local = buildDeterministicConsolidation(req)
    if (local.verdict === 'merge') {
      const samePair =
        parsed.verdict === 'merge' &&
        [parsed.a, parsed.b].sort().join('+') === [local.a, local.b].sort().join('+')
      if (parsed.verdict !== 'merge' || samePair) {
        return {
          verdict: local,
          latencyMs: Math.round(performance.now() - started),
          brain: 'local-fallback',
          cacheReadTokens,
        }
      }
    }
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
