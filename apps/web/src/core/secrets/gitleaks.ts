// GENERATED from cmdv-engine/src/gitleaks.ts by cmdv-engine/scripts/port-secrets-to-app.mjs. Do not edit here.
/**
 * Vendor token formats from the gitleaks default rule set (see gitleaks-rules.gen.ts for source and licence).
 * A port of the matching logic, for text pasted in a browser: keyword pre-filter, regex, entropy floor, allowlists.
 * Rules are compiled on first use, and only when one of their keywords is in the text.
 */
import { GITLEAKS_GLOBAL_ALLOW, GITLEAKS_RULES, type GitleaksAllow } from './gitleaks-rules.gen'

export interface GitleaksHit {
  start: number
  end: number
  value: string
  /** gitleaks rule id, e.g. `gitlab-pat`, `generic-api-key` */
  id: string
}

interface CompiledAllow {
  res: RegExp[]
  stop: string[]
  target?: 'match' | 'line'
  and?: boolean
}

interface CompiledRule {
  re: RegExp
  allow: CompiledAllow[]
}

const compiled = new Map<number, CompiledRule | null>()
let globalAllow: CompiledAllow | null = null

function compileAllow(a: GitleaksAllow): CompiledAllow {
  const out: CompiledAllow = { res: (a.res ?? []).map(([src, fl]) => new RegExp(src, fl)), stop: a.stop ?? [] }
  if (a.target) out.target = a.target
  if (a.and) out.and = true
  return out
}

function ruleAt(i: number): CompiledRule | null {
  const hit = compiled.get(i)
  if (hit !== undefined) return hit
  const r = GITLEAKS_RULES[i]
  let c: CompiledRule | null = null
  try {
    c = { re: new RegExp(r.re, `${r.fl}gd`), allow: (r.allow ?? []).map(compileAllow) }
  } catch {
    c = null // a rule this engine cannot run is skipped, never fatal
  }
  compiled.set(i, c)
  return c
}

export function shannonEntropy(s: string): number {
  const counts = new Map<string, number>()
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  let h = 0
  for (const n of counts.values()) {
    const p = n / s.length
    h -= p * Math.log2(p)
  }
  return h
}

function allowed(a: CompiledAllow, secret: string, match: string, line: () => string): boolean {
  const target = a.target === 'match' ? match : a.target === 'line' ? line() : secret
  const byRegex = a.res.length > 0 && a.res.some((re) => re.test(target))
  const lower = secret.toLowerCase()
  const byStop = a.stop.length > 0 && a.stop.some((w) => lower.includes(w))
  if (a.and) return (a.res.length === 0 || byRegex) && (a.stop.length === 0 || byStop)
  return byRegex || byStop
}

/** Secrets the gitleaks rules find in `text`, with their offsets. Overlaps are left to the caller. */
export function gitleaksHits(text: string): GitleaksHit[] {
  if (text.length < 12) return []
  const hits: GitleaksHit[] = []
  const lower = text.toLowerCase()
  globalAllow ??= compileAllow(GITLEAKS_GLOBAL_ALLOW)
  for (let i = 0; i < GITLEAKS_RULES.length; i += 1) {
    const r = GITLEAKS_RULES[i]
    if (r.kw.length > 0 && !r.kw.some((k) => lower.includes(k))) continue
    const c = ruleAt(i)
    if (!c) continue
    c.re.lastIndex = 0
    for (const m of text.matchAll(c.re)) {
      // the secret is the named group, else the first group that matched, else the whole match
      let g = 0
      if (r.grp && m[r.grp] !== undefined) g = r.grp
      else {
        for (let k = 1; k < m.length; k += 1) {
          if (m[k]) {
            g = k
            break
          }
        }
      }
      const span = m.indices?.[g]
      const secret = m[g]
      if (!span || !secret) continue
      if (r.ent !== undefined && shannonEntropy(secret) <= r.ent) continue
      // gitleaks: a generic finding with no digit in it is noise
      if (r.id.startsWith('generic') && !/\d/.test(secret)) continue
      const line = () => {
        const from = text.lastIndexOf('\n', m.index) + 1
        const to = text.indexOf('\n', m.index + m[0].length)
        return text.slice(from, to < 0 ? text.length : to)
      }
      if (c.allow.some((a) => allowed(a, secret, m[0], line))) continue
      if (allowed(globalAllow, secret, m[0], line)) continue
      hits.push({ start: span[0], end: span[1], value: secret, id: r.id })
    }
  }
  return hits
}
