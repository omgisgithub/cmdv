import type { ClipId, ClipRecord, ParsedSecret, SecretRef } from './types'
import { collectSecretHits, maskForModel, maskPasteForModel, maskProgramForModel, MODEL_MASK } from './secrets/detect'
import { looksMachineMadeLoose } from './secrets/cred-context'

// The six shapes this file has always known. Detection proper lives in ./secrets (generated from cmdv-engine);
// these stay as a second pass over what it leaves, and as the cheap first test of the outbound check.
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\b/g
const SECRET_PATTERNS: Array<{ kind: ParsedSecret['kind']; label: string; re: RegExp }> = [
  { kind: 'pem', label: 'Private key (PEM)', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { kind: 'api_key', label: 'Anthropic key', re: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g },
  { kind: 'api_key', label: 'OpenAI/Cerebras key', re: /\b(?:sk-|csk-|gsk_)[A-Za-z0-9_-]{16,}\b/g },
  { kind: 'token', label: 'GitHub token', re: /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{16,}\b/g },
  { kind: 'api_key', label: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/g },
]

export interface VaultEntry {
  kind: ParsedSecret['kind']
  value: string
  label: string
  clipId: ClipId
}

/**
 * In-memory-only clipboard & secret vault. Never serialized to localStorage, never transmitted over network.
 */
class AirlockVault {
  private clips = new Map<ClipId, ClipRecord>()
  private secrets = new Map<SecretRef, VaultEntry>()
  private seq = 0

  nextSecretRef(): SecretRef {
    this.seq += 1
    return `s${this.seq}`
  }

  putSecret(ref: SecretRef, entry: VaultEntry): void {
    this.secrets.set(ref, entry)
  }

  getSecret(ref: SecretRef): VaultEntry | undefined {
    return this.secrets.get(ref)
  }

  putClip(record: ClipRecord): void {
    this.clips.set(record.id, record)
  }

  getClip(id: ClipId): ClipRecord | undefined {
    return this.clips.get(id)
  }

  getAllClips(): ClipRecord[] {
    return Array.from(this.clips.values())
  }

  clear(): void {
    this.clips.clear()
    this.secrets.clear()
    this.seq = 0
  }
}

export const vault = new AirlockVault()

function base64UrlDecode(segment: string): string | null {
  try {
    const padded = segment.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(segment.length / 4) * 4, '=')
    if (typeof atob === 'function') {
      const bin = atob(padded)
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
      return new TextDecoder().decode(bytes)
    }
    return Buffer.from(padded, 'base64').toString('utf8')
  } catch {
    return null
  }
}

export interface DecodedJwtResult {
  valid: boolean
  alg: string
  header: Record<string, unknown>
  claims: Array<{ name: string; value: string }>
  exp: string | null
  iat: string | null
  expired: boolean
  sub: string | null
  scope: string | null
}

export function decodeJwtString(token: string, nowMs = Date.now()): DecodedJwtResult {
  const parts = token.trim().split('.')
  if (parts.length !== 3) {
    return { valid: false, alg: 'unknown', header: {}, claims: [], exp: null, iat: null, expired: false, sub: null, scope: null }
  }
  const headerRaw = base64UrlDecode(parts[0] ?? '')
  const payloadRaw = base64UrlDecode(parts[1] ?? '')
  try {
    const header = headerRaw ? (JSON.parse(headerRaw) as Record<string, unknown>) : {}
    const payload = payloadRaw ? (JSON.parse(payloadRaw) as Record<string, unknown>) : {}
    const alg = typeof header.alg === 'string' ? header.alg : 'HS256'
    const expNum = typeof payload.exp === 'number' ? payload.exp : null
    const iatNum = typeof payload.iat === 'number' ? payload.iat : null
    const expIso = expNum != null ? new Date(expNum * 1000).toISOString() : null
    const iatIso = iatNum != null ? new Date(iatNum * 1000).toISOString() : null
    const expired = expNum != null ? expNum * 1000 < nowMs : false
    const claims: Array<{ name: string; value: string }> = Object.entries(payload).map(([k, v]) => {
      if ((k === 'exp' || k === 'iat' || k === 'nbf') && typeof v === 'number') {
        return { name: k, value: new Date(v * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' }
      }
      return { name: k, value: typeof v === 'string' ? v : JSON.stringify(v) }
    })
    return {
      valid: true,
      alg,
      header,
      claims,
      exp: expIso,
      iat: iatIso,
      expired,
      sub: typeof payload.sub === 'string' ? payload.sub : null,
      scope: typeof payload.scope === 'string' ? payload.scope : Array.isArray(payload.roles) ? payload.roles.join(', ') : null,
    }
  } catch {
    return { valid: false, alg: 'unknown', header: {}, claims: [], exp: null, iat: null, expired: false, sub: null, scope: null }
  }
}

export function decodeJwtFromVault(ref: SecretRef, allowedClipIds?: ClipId[]): DecodedJwtResult {
  const entry = vault.getSecret(ref)
  if (!entry || (allowedClipIds && !allowedClipIds.includes(entry.clipId))) {
    return { valid: false, alg: 'sealed', header: {}, claims: [], exp: null, iat: null, expired: false, sub: null, scope: null }
  }
  return decodeJwtString(entry.value)
}

/**
 * Rebuild a curl snippet from a clip using a replacement secret from the vault,
 * keeping secret values 100% local in the browser.
 */
export function rebuildCurlWithSecret(clipId: ClipId, newSecretRef: SecretRef, allowedClipIds?: ClipId[]): string | null {
  const clip = vault.getClip(clipId)
  const secret = vault.getSecret(newSecretRef)
  if (!clip || !secret) return null
  if (allowedClipIds && (!allowedClipIds.includes(clipId) || !allowedClipIds.includes(secret.clipId))) {
    return null
  }
  const lines = clip.raw.split('\n')
  const curlLines: string[] = []
  let inCurl = false
  for (const line of lines) {
    if (/^\s*curl\b/i.test(line)) {
      inCurl = true
    }
    if (inCurl) {
      if (/^\s*(?:HTTP\/|\{|\[|response:|status:)/i.test(line) && curlLines.length > 0) break
      curlLines.push(line)
      if (!line.trimEnd().endsWith('\\')) {
        // Keep reading consecutive header flags if user pasted without backslash
        continue
      }
    }
  }
  const base = (curlLines.length > 0 ? curlLines.join('\n') : clip.raw).trim()
  if (JWT_RE.test(base)) {
    JWT_RE.lastIndex = 0
    return base.replace(JWT_RE, secret.value)
  }
  if (/Bearer\s+\S+/i.test(base)) {
    return base.replace(/Bearer\s+\S+/i, `Bearer ${secret.value}`)
  }
  return `${base} -H "Authorization: Bearer ${secret.value}"`
}

export interface RedactOutput {
  redactedText: string
  secrets: ParsedSecret[]
  vaultMap: Record<SecretRef, { kind: ParsedSecret['kind']; value: string; label: string }>
}

export function airlockRedact(raw: string, clipId: ClipId): RedactOutput {
  let redacted = ''
  const secrets: ParsedSecret[] = []
  const vaultMap: Record<SecretRef, { kind: ParsedSecret['kind']; value: string; label: string }> = {}
  const seenValues = new Map<string, SecretRef>()

  const registerSecret = (value: string, kind: ParsedSecret['kind'], label: string): SecretRef => {
    const existing = seenValues.get(value)
    if (existing) return existing
    const ref = vault.nextSecretRef()
    seenValues.set(value, ref)
    vaultMap[ref] = { kind, value, label }
    vault.putSecret(ref, { kind, value, label, clipId })
    if (kind === 'jwt') {
      const dec = decodeJwtString(value)
      secrets.push({
        ref,
        kind: 'jwt',
        label: `Bearer · ${dec.alg}`,
        alg: dec.alg,
        claimNames: dec.claims.map((c) => c.name),
        expIso: dec.exp,
        expired: dec.expired,
      })
    } else {
      secrets.push({ ref, kind, label })
    }
    return ref
  }

  // 1. Everything the detection engine recognises, by position: vendor tokens, passwords in URLs, in config files
  //    and in sentences, keys next to their label. Hits come sorted and do not overlap.
  let cursor = 0
  for (const hit of collectSecretHits(raw, new Date())) {
    if (hit.start < cursor) continue
    const ref = registerSecret(hit.value, hit.kind, hit.label)
    redacted += `${raw.slice(cursor, hit.start)}⟦${ref}:${hit.kind}⟧`
    cursor = hit.end
  }
  redacted += raw.slice(cursor)

  // 2. The shapes this file has always known, over what is left.
  JWT_RE.lastIndex = 0
  redacted = redacted.replace(JWT_RE, (match) => {
    const ref = registerSecret(match, 'jwt', 'JWT token')
    return `⟦${ref}:jwt⟧`
  })

  for (const pat of SECRET_PATTERNS) {
    pat.re.lastIndex = 0
    redacted = redacted.replace(pat.re, (match) => {
      const ref = registerSecret(match, pat.kind, pat.label)
      return `⟦${ref}:${pat.kind}⟧`
    })
  }

  // 3. A paste that is one made-up string and nothing else: a password copied from a password manager has no
  //    label next to it, and is the thing most worth keeping in the browser.
  const lone = redacted.trim()
  if (!secrets.length && isLonePassword(lone)) {
    const at = redacted.indexOf(lone)
    const ref = registerSecret(lone, 'token', 'Password')
    redacted = `${redacted.slice(0, at)}⟦${ref}:token⟧${redacted.slice(at + lone.length)}`
  }

  return { redactedText: redacted, secrets, vaultMap }
}

/**
 * One string with no spaces that reads as made up: letters and digits with a symbol a word would not have
 * ("Xk29!fjq0Lz", "Gast-2026!"), or letters and digits too choppy to be words ("q8XvT2mL0pRz").
 * Links, paths, addresses, numbers, dates, ids, colours, assignments and formulas are not passwords.
 */
export function isLonePassword(v: string): boolean {
  // A password someone types or shares is short. A longer string is a machine token, which the rules above catch.
  if (v.length < 8 || v.length > 64 || /\s/.test(v)) return false
  // Code and data written on one line: a JSON record, a list, a tag, a call, quoted strings.
  if (/^[{[<]/.test(v) && /[}\]>]$/.test(v)) return false
  if (/"[^"]*"\s*:|<\/?[a-z][\w-]*[\s>/]|=>|::|;$/i.test(v) || (v.match(/["'`]/g) ?? []).length >= 2) return false
  if (/^[\p{L}_$][\w$.]*\(.*\)$/u.test(v)) return false // a call: Math.max(1,2)
  if (/^[\w.@-]+(?:>=|<=|==|!=|~=|>|<)v?\d/.test(v)) return false // a version range: node>=18
  if (/^(?:(?:cmd|command|ctrl|control|shift|alt|option|opt|meta|win|super|fn)\+)+[\w-]+$/i.test(v)) return false // a shortcut
  if (/\?[\w-]+=/.test(v) || /^www\./i.test(v)) return false // an address with its query
  if (v.includes('://') || v.includes('/') || v.includes('\\') || /^[@~#$]/.test(v)) return false
  if (/@[\p{L}\p{N}-]+\.[\p{L}]{2,}/u.test(v)) return false // e-mail
  if (/^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+$/u.test(v) && /\.[a-z]{2,}$/i.test(v)) return false // domain, file name
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) return false // uuid
  if (/^[0-9a-f]+$/i.test(v)) return false // a hash or an id
  if (/^[A-Za-z_][\w.-]*\s*[:=]/.test(v)) return false // NAME=value, key:value
  if (/[()]/.test(v) && /[=+*^]/.test(v)) return false // a formula
  if (/[⟦⟧]/.test(v)) return false
  const letters = /\p{L}/u.test(v)
  const digits = (v.match(/\d/g) ?? []).length
  if (!letters || digits === 0) return false
  const odd = /[^\p{L}\p{N}\-._:,]/u.test(v.replace(/#\d+/g, ''))
  if (odd) return true
  if (/\p{Ll}/u.test(v) && /\p{Lu}/u.test(v) && digits >= 2 && looksMachineMadeLoose(v)) return true
  return v.length >= 16 && digits >= 3 && looksMachineMadeLoose(v)
}

const PROGRAM_LITERAL_RE = /"((?:[^"\\]|\\.)*)"/g

/**
 * The texts inside a request body. A body is JSON: its strings are judged one by one, with their real line breaks.
 * Of an OpenUI program only the string literals are text; `ns_key = SecretChip(…)` is a statement of ours,
 * not an assignment of a key.
 */
function textsOf(text: string): string[] {
  const t = text.trimStart()
  if (!t.startsWith('{') && !t.startsWith('[')) return [text]
  try {
    const out: string[] = []
    const walk = (v: unknown, key: string): void => {
      if (typeof v === 'string') {
        if (v.length < 6) return
        if (/program$|^patch$/i.test(key)) {
          for (const m of v.matchAll(PROGRAM_LITERAL_RE)) if (m[1].length >= 6) out.push(m[1].replace(/\\n/g, '\n').replace(/\\"/g, '"'))
        } else out.push(v)
      } else if (Array.isArray(v)) v.forEach((x) => walk(x, key))
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k)
    }
    walk(JSON.parse(text), '')
    return out
  } catch {
    return [text]
  }
}

/**
 * Server/client safety check confirming no unredacted secret appears in outbound text: the same detection that
 * seals a paste, run on what is about to leave. Sealed placeholders (⟦s1:token⟧) and masked strings (⟦masked⟧) pass.
 */
export function containsUnredactedSecret(text: string): boolean {
  JWT_RE.lastIndex = 0
  if (JWT_RE.test(text)) return true
  for (const pat of SECRET_PATTERNS) {
    pat.re.lastIndex = 0
    if (pat.re.test(text)) return true
  }
  const now = new Date()
  return textsOf(text).some((piece) => collectSecretHits(piece, now).length > 0)
}

/** What stands in for a hidden string in the copy of a text that goes to a model. */
export const MASK = MODEL_MASK

/**
 * The last net, for text that is about to be sent to a model. Sealing hides what the rules recognise; this also
 * hides what they did not: every string next to a credential word, and every string that looks machine-made.
 * It is for the outbound copy only. On screen and in the vault the paste stays as it is.
 */
export function maskTextForModel(text: string): string {
  return maskForModel(maskPasteForModel(text))
}

/** The same for an OpenUI program: only inside its string literals, so statement names stay whole. */
export function maskProgramTextForModel(program: string): string {
  return maskForModel(maskProgramForModel(program))
}

/** Compiles the detection rules ahead of the first paste, so that paste is not the one that pays for it. */
export function warmAirlock(): void {
  // Ordinary pastes of each kind, with placeholders where a secret would be. Two passes: the first compiles the
  // rules, the second lets the engine's optimiser see them run.
  const samples = [
    'Rotate the deploy token for acme/api#412 by Friday 17:00, ~2h. password: ⟦s0:token⟧',
    'postgres://app:⟦s0:token⟧@db.internal:5432/main\nAuthorization: Bearer ⟦s0:jwt⟧\nAPI_KEY=⟦s0:api_key⟧',
    'Notes from standup\n- Dana: ship the export by Wednesday\n- Lee: the wifi password changed, ask at the desk',
    'curl -X POST https://api.example.com/v1/orders -H "Content-Type: application/json" --data \'{"sku":"A-12"}\'',
    'TypeError: Cannot read properties of undefined (reading "id")\n    at getUser (src/users.ts:42:17)\n    at main (src/index.ts:9:3)',
  ]
  for (let pass = 0; pass < 2; pass += 1) {
    for (const sample of samples) {
      collectSecretHits(sample, new Date())
      maskTextForModel(sample)
    }
  }
}

// In the browser the rules are compiled while the page is idle, before the first paste.
if (typeof window !== 'undefined') {
  const idle: (fn: () => void) => unknown =
    typeof window.requestIdleCallback === 'function' ? (fn) => window.requestIdleCallback(fn) : (fn) => window.setTimeout(fn, 200)
  idle(() => warmAirlock())
}
