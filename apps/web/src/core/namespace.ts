import type { BenchId } from './types'

const RESERVED = new Set([
  'true',
  'false',
  'null',
  'root',
  'Query',
  'Mutation',
  'Action',
])

/**
 * Extracts LHS statement names from an OpenUI Lang program.
 */
export function extractStatementNames(program: string): Set<string> {
  const names = new Set<string>()
  for (const line of program.split('\n')) {
    const m = line.match(/^\s*(\$?[A-Za-z_]\w*)\s*=/)
    if (m?.[1]) names.add(m[1])
  }
  return names
}

/**
 * Extracts statement map id -> full line.
 */
export function extractStatementMap(program: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const line of program.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const m = trimmed.match(/^(\$?[A-Za-z_]\w*)\s*=/)
    if (m?.[1]) map.set(m[1], trimmed)
  }
  return map
}

/**
 * Prefixes un-namespaced identifiers in an LLM patch with `<ns>_`, preserving
 * string literals, property accesses (`.field`), function/action names (`@Fn`),
 * object keys (`key:`), PascalCase component calls (`Tile(`), and already-namespaced
 * identifiers (`k1_...`, `$k1_...`).
 */
export function namespacePatch(src: string, ns: BenchId, knownNames: Set<string>): string {
  const lines = src
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('```'))

  const declared = new Set<string>()
  for (const line of lines) {
    const m = line.match(/^(\$?[A-Za-z_]\w*)\s*=/)
    if (m?.[1] && m[1] !== 'root') declared.add(m[1])
  }

  const shouldPrefix = (ident: string): boolean => {
    if (RESERVED.has(ident)) return false
    if (/^\$?k\d+_/.test(ident)) return false
    const clean = ident.startsWith('$') ? ident.slice(1) : ident
    if (/^[A-Z]/.test(clean)) return false
    const prefixed = ident.startsWith('$') ? `$${ns}_${clean}` : `${ns}_${clean}`
    return declared.has(ident) || knownNames.has(prefixed)
  }

  const prefixIdent = (ident: string): string => {
    if (!shouldPrefix(ident)) return ident
    return ident.startsWith('$') ? `$${ns}_${ident.slice(1)}` : `${ns}_${ident}`
  }

  const rewriteLine = (line: string): string => {
    let out = ''
    let i = 0
    while (i < line.length) {
      const ch = line[i]
      // String literal — keep opaque
      if (ch === '"' || ch === "'") {
        const quote = ch
        out += ch
        i += 1
        while (i < line.length) {
          const c = line[i]
          out += c
          i += 1
          if (c === '\\' && i < line.length) {
            out += line[i]
            i += 1
          } else if (c === quote) {
            break
          }
        }
        continue
      }

      // Identifier or $variable
      if (ch === '$' || /[A-Za-z_]/.test(ch)) {
        const prev = i > 0 ? line[i - 1] : ''
        let j = i + 1
        while (j < line.length && /[A-Za-z0-9_]/.test(line[j])) j += 1
        const token = line.slice(i, j)
        const nextNonSpace = line.slice(j).match(/^\s*(.)/)?.[1] ?? ''

        const isPropAccess = prev === '.'
        const isBuiltin = prev === '@'
        const isObjKey = nextNonSpace === ':' && !token.startsWith('$') && !line.slice(0, i).includes('?')
        const isCall = nextNonSpace === '('

        if (isPropAccess || isBuiltin || isObjKey || isCall) {
          out += token
        } else {
          out += prefixIdent(token)
        }
        i = j
        continue
      }

      out += ch
      i += 1
    }
    return out
  }

  return lines.map(rewriteLine).join('\n')
}

/**
 * Rewrites `$var = default` declaration lines in an OpenUI Lang program to reflect
 * live runtime values (so freshly mounted merged/restored Renderers start hydrated
 * without needing `initialState` to fight subsequent patches).
 */
export function bakeLiveState(program: string, state: Record<string, unknown>): string {
  const entries = Object.entries(state).filter(([k]) => k.startsWith('$'))
  if (entries.length === 0) return program
  const map = new Map(entries)
  return program
    .split('\n')
    .map((line) => {
      const m = line.match(/^(\s*)(\$[A-Za-z_]\w*)\s*=/)
      if (!m) return line
      const varName = m[2]
      if (!map.has(varName)) return line
      const val = map.get(varName)
      if (val === undefined) return line
      return `${m[1]}${varName} = ${JSON.stringify(val)}`
    })
    .join('\n')
}

/**
 * Extracts `sections` from `<id>_root = Bench([...])` or `Stack([...])`.
 */
export function extractSections(program: string, benchId: BenchId): string[] {
  const re = new RegExp(`^\\s*${benchId}_root\\s*=\\s*(?:Bench|Stack)\\(\\[([^\\]]*)\\]`, 'm')
  const m = program.match(re)
  if (!m?.[1]) return []
  return m[1]
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[A-Za-z_]\w*$/.test(s))
}

/**
 * Extracts `$variable` names and primitive types declared in a program.
 */
export function extractVarTypes(program: string): Record<string, 'number' | 'string' | 'boolean' | 'array'> {
  const vars: Record<string, 'number' | 'string' | 'boolean' | 'array'> = {}
  for (const line of program.split('\n')) {
    const m = line.match(/^\s*(\$[A-Za-z_]\w*)\s*=\s*(.+)$/)
    if (!m) continue
    const rhs = m[2].trim()
    if (rhs === 'true' || rhs === 'false') vars[m[1]] = 'boolean'
    else if (rhs.startsWith('[')) vars[m[1]] = 'array'
    else if (/^-?\d+(?:\.\d+)?$/.test(rhs)) vars[m[1]] = 'number'
    else vars[m[1]] = 'string'
  }
  return vars
}
