import { createParser, mergeStatements, type LibraryJSONSchema } from '@openuidev/lang-core'
import { bakeLiveState, extractStatementMap, extractStatementNames } from './namespace'
import type { BenchId, BenchRecord, LineOrigin } from './types'

export interface ValidationReport {
  ok: boolean
  reason?: string
  statementCount: number
}

/**
 * Validates an OpenUI Lang program against the library JSON schema and checks that
 * every user-touched `$variable` remains referenced in the program.
 */
export function validateProgram(
  program: string,
  schema: LibraryJSONSchema,
  touchedVars: string[] = [],
): ValidationReport {
  try {
    const parser = createParser(schema, 'root')
    const parsed = parser.parse(program)
    if (!parsed.root) {
      return { ok: false, reason: 'Program produced null root', statementCount: parsed.meta.statementCount }
    }
    const fatalErrors = parsed.meta.errors.filter((e) => e.severity !== 'warning')
    if (fatalErrors.length > 0) {
      return {
        ok: false,
        reason: fatalErrors.map((e) => `${e.code}: ${e.message}`).join('; '),
        statementCount: parsed.meta.statementCount,
      }
    }
    if (parsed.meta.unresolved.length > 0) {
      return {
        ok: false,
        reason: `Unresolved references: ${parsed.meta.unresolved.join(', ')}`,
        statementCount: parsed.meta.statementCount,
      }
    }
    for (const v of touchedVars) {
      // Must still appear in at least one non-declaration RHS so user's touched control isn't orphaned
      const nonDeclLines = program
        .split('\n')
        .filter((l) => !l.trim().startsWith(`${v} =`) && !l.trim().startsWith(`${v}=`))
        .join('\n')
      if (!nonDeclLines.includes(v)) {
        return {
          ok: false,
          reason: `Touched variable ${v} was orphaned by patch`,
          statementCount: parsed.meta.statementCount,
        }
      }
    }
    return { ok: true, statementCount: parsed.meta.statementCount }
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : 'Parser exception',
      statementCount: 0,
    }
  }
}

export interface PatchSafetyCheck {
  ok: boolean
  reason?: string
}

/**
 * Validates a consolidator patch before merging (blocks forbidden root/Query/Mutation/$var redeclarations).
 */
export function checkConsolidatorPatchSafety(
  patch: string,
  allowedExistingNames: Set<string>,
): PatchSafetyCheck {
  const lines = patch
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('```'))

  if (lines.length === 0 || lines.length > 24) {
    return { ok: false, reason: `Patch line count out of bounds (${lines.length})` }
  }
  for (const line of lines) {
    if (/^\s*root\s*=/.test(line)) return { ok: false, reason: 'Patch must not define root' }
    if (/\b(?:Query|Mutation)\s*\(/.test(line)) return { ok: false, reason: 'Patch must not create new Query/Mutation' }
    const m = line.match(/^(\$?[A-Za-z_]\w*)\s*=/)
    if (!m?.[1]) return { ok: false, reason: `Malformed statement: ${line.slice(0, 40)}` }
    const lhs = m[1]
    if (lhs.startsWith('$')) return { ok: false, reason: `Consolidator patch cannot redefine $var ${lhs}` }
    if (!lhs.startsWith('m_') && !allowedExistingNames.has(lhs)) {
      return { ok: false, reason: `Consolidator LHS must be m_* or existing name, got ${lhs}` }
    }
  }
  return { ok: true }
}

export interface MergeDiffResult {
  program: string
  added: string[]
  updated: string[]
  kept: number
  lineOrigins: Record<string, LineOrigin>
}

/**
 * Merges a reflex or refine patch onto a single bench and computes exact diff + origins.
 */
export function applySingleBenchPatch(
  existingProgram: string,
  existingOrigins: Record<string, LineOrigin>,
  patch: string,
  origin: LineOrigin,
  schema: LibraryJSONSchema,
  touchedVars: string[] = [],
): { ok: true; result: MergeDiffResult } | { ok: false; reason: string } {
  const beforeMap = extractStatementMap(existingProgram)
  const merged = mergeStatements(existingProgram, patch, 'root')
  const check = validateProgram(merged, schema, touchedVars)
  if (!check.ok) return { ok: false, reason: check.reason ?? 'Invalid merged program' }

  const afterMap = extractStatementMap(merged)
  const added: string[] = []
  const updated: string[] = []
  let kept = 0
  const nextOrigins: Record<string, LineOrigin> = {}

  for (const [id, line] of afterMap) {
    const prev = beforeMap.get(id)
    if (prev === undefined) {
      added.push(id)
      nextOrigins[id] = origin
    } else if (prev !== line) {
      updated.push(id)
      nextOrigins[id] = origin
    } else {
      kept += 1
      nextOrigins[id] = existingOrigins[id] ?? 'seed'
    }
  }

  return {
    ok: true,
    result: { program: merged, added, updated, kept, lineOrigins: nextOrigins },
  }
}

/**
 * Fuses two disjointly-namespaced benches A + B using Haiku's `m_*` patch,
 * baking both benches' live `$variables` directly into the fused program so the
 * newly mounted Renderer hydrates seamlessly with zero state loss.
 */
export function fuseBenches(
  benchA: BenchRecord,
  benchB: BenchRecord,
  newId: BenchId,
  haikuPatch: string,
  liveStateA: Record<string, unknown>,
  liveStateB: Record<string, unknown>,
  schema: LibraryJSONSchema,
  touchedVars: string[] = [],
): { ok: true; result: MergeDiffResult; mergedState: Record<string, unknown> } | { ok: false; reason: string } {
  const existingNames = new Set<string>([
    ...extractStatementNames(benchA.program),
    ...extractStatementNames(benchB.program),
  ])
  const safety = checkConsolidatorPatchSafety(haikuPatch, existingNames)
  if (!safety.ok) return { ok: false, reason: safety.reason ?? 'Unsafe patch' }

  const renamedPatch = haikuPatch.replace(/\bm_([A-Za-z0-9_]+)/g, `${newId}_$1`)
  const fullPatch = `${renamedPatch}\nroot = Stack([${newId}_root])`

  const combined = `${benchA.program}\n${benchB.program}`
  const mergedState = { ...liveStateA, ...liveStateB }
  const rawMerged = mergeStatements(combined, fullPatch, 'root')
  const bakedMerged = bakeLiveState(rawMerged, mergedState)

  const check = validateProgram(bakedMerged, schema, touchedVars)
  if (!check.ok) return { ok: false, reason: check.reason ?? 'Merged program failed validation' }

  const beforeMap = extractStatementMap(combined)
  const afterMap = extractStatementMap(bakedMerged)
  const added: string[] = []
  const updated: string[] = []
  let kept = 0
  const nextOrigins: Record<string, LineOrigin> = {}

  for (const [id, line] of afterMap) {
    const prev = beforeMap.get(id)
    if (prev === undefined) {
      added.push(id)
      nextOrigins[id] = 'merge'
    } else if (prev !== line) {
      updated.push(id)
      nextOrigins[id] = 'merge'
    } else {
      kept += 1
      nextOrigins[id] = benchA.lineOrigins[id] ?? benchB.lineOrigins[id] ?? 'seed'
    }
  }

  return {
    ok: true,
    result: { program: bakedMerged, added, updated, kept, lineOrigins: nextOrigins },
    mergedState,
  }
}

/**
 * Splits a merged bench's live `$state` back into its parent prefixes for lossless ⌘Z undo.
 */
export function splitStateByPrefix(
  mergedState: Record<string, unknown>,
  parentA: BenchId,
  parentB: BenchId,
): { stateA: Record<string, unknown>; stateB: Record<string, unknown> } {
  const stateA: Record<string, unknown> = {}
  const stateB: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(mergedState)) {
    if (k.startsWith(`$${parentA}_`)) stateA[k] = v
    else if (k.startsWith(`$${parentB}_`)) stateB[k] = v
  }
  return { stateA, stateB }
}
