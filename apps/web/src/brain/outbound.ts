// Relative imports on purpose: this module is also loaded by tools outside the app's bundler.
import { MASK, maskProgramTextForModel, maskTextForModel } from '../core/airlock'
import type { BenchDigest, ParsedClip } from '../core/types'

/**
 * What leaves the browser for a model. Sealing (the airlock) has already replaced every secret it recognised with a
 * placeholder. Here the outbound copy passes the last net as well: strings that stand next to a credential word and
 * strings that look machine-made are masked, in the text, in the program built from it and in every fact read from it.
 * Nothing here changes what is on screen or in the vault.
 */

/** Every text inside a value, masked; numbers, flags and the shape are left as they are. */
export function maskedForModel<T>(value: T): T {
  if (typeof value === 'string') return maskTextForModel(value) as T
  if (Array.isArray(value)) return value.map((v) => maskedForModel(v)) as T
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskedForModel(v)])) as T
  }
  return value
}

export interface ReflexRequest {
  benchId: string
  clipId: string
  mode: 'initial' | 'patch'
  redactedText: string
  currentProgram: string
  parsed: ParsedClip
}

/**
 * How much of a paste goes to the server. The server reads the start of a text only (1,800 characters to compose,
 * 2,400 to read), and it refuses a body over 24 KB: a 2,000-line log sent whole got no answer at all.
 * The cut is made here, on a line break, and says how much was left out.
 */
export const OUTBOUND_TEXT_MAX = 3000
export const OUTBOUND_PROGRAM_MAX = 2600

/** The start of a text, cut on a line break (or a space) and marked as cut. */
export function headOf(text: string, max: number): string {
  if (text.length <= max) return text
  let end = text.lastIndexOf('\n', max)
  if (end < max * 0.6) end = text.lastIndexOf(' ', max)
  if (end < max * 0.6) end = max
  const rest = text.slice(end).split('\n').filter((l) => l.trim()).length
  return `${text.slice(0, end).trimEnd()}\n[… ${rest} more ${rest === 1 ? 'line' : 'lines'} not sent]`
}

/** The first lines of a program, whole lines only. */
function programHead(program: string, max: number): string {
  if (program.length <= max) return program
  const out: string[] = []
  let used = 0
  for (const line of program.split('\n')) {
    if (used + line.length + 1 > max) break
    out.push(line)
    used += line.length + 1
  }
  return out.join('\n')
}

/** The body of a reflex request, as it is sent. */
export function buildReflexBody(opts: ReflexRequest, now = new Date(), tz = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  return {
    benchId: opts.benchId,
    clipId: opts.clipId,
    mode: opts.mode,
    // Cut before masking: the mask reads every character, and a long paste would make the paste wait for it.
    redactedText: maskTextForModel(headOf(opts.redactedText, OUTBOUND_TEXT_MAX)),
    currentProgram: maskProgramTextForModel(programHead(opts.currentProgram, OUTBOUND_PROGRAM_MAX)),
    // The reader's clock, so a model knows what "today" and "tonight" mean. Dates are still worked out here.
    now: now.toISOString(),
    tz,
    parsed: maskedForModel({
      kind: opts.parsed.kind,
      issues: opts.parsed.issues.slice(0, 4),
      deadlines: opts.parsed.deadlines.slice(0, 2),
      budgets: opts.parsed.budgets.slice(0, 2),
      secrets: opts.parsed.secrets.slice(0, 8),
      facts: opts.parsed.facts.slice(0, 12),
      people: opts.parsed.people.slice(0, 6),
      actions: opts.parsed.actions.slice(0, 6),
      sender: opts.parsed.sender,
      error: opts.parsed.error ? { type: opts.parsed.error.type, message: opts.parsed.error.message.slice(0, 300) } : null,
    }),
  }
}

/** The body of a consolidation request, as it is sent. */
export function buildConsolidateBody(opts: { device: string; focus: string; dismissed: string[]; benches: BenchDigest[] }) {
  return {
    v: 1,
    device: opts.device,
    focus: maskTextForModel(opts.focus),
    dismissed: opts.dismissed,
    benches: maskedForModel(opts.benches),
  }
}

/**
 * A model that was shown a masked string may echo the mask. A statement that carries it must not replace one the
 * rules built from the real text, so it is dropped from the patch.
 */
export function dropMaskedStatements(patch: string): string {
  if (!patch.includes(MASK)) return patch
  return patch
    .split('\n')
    .filter((line) => !line.includes(MASK))
    .join('\n')
}
