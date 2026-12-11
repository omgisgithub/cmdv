import type { ClipId, ClipRecord, ParsedSecret, SecretRef } from './types'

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
  let redacted = raw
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

  return { redactedText: redacted, secrets, vaultMap }
}

/**
 * Quick server/client safety check confirming no unredacted secret pattern appears in outbound text.
 */
export function containsUnredactedSecret(text: string): boolean {
  JWT_RE.lastIndex = 0
  if (JWT_RE.test(text)) return true
  for (const pat of SECRET_PATTERNS) {
    pat.re.lastIndex = 0
    if (pat.re.test(text)) return true
  }
  return false
}
