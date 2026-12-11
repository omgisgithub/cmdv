import { extractSections, extractVarTypes } from './namespace'
import type { BenchDigest, BenchRecord } from './types'

/**
 * Builds the compact, post-airlock BenchDigest sent to /api/consolidate (Haiku 5.5).
 * Raw table rows and vault secrets are NEVER included.
 */
export function buildBenchDigest(bench: BenchRecord): BenchDigest {
  return {
    id: bench.id,
    rev: bench.rev,
    refined: bench.refined,
    kind: bench.digest.kind,
    gist: bench.digest.gist.slice(0, 60),
    keys: bench.digest.keys.slice(0, 12),
    facts: bench.digest.facts.slice(0, 12),
    schema: bench.digest.schema,
    sections: extractSections(bench.program, bench.id),
    vars: extractVarTypes(bench.program),
    program: bench.program.slice(0, 2500),
  }
}

/**
 * Deterministic fingerprint of active benches' (id, rev) state so Haiku never re-runs
 * on an unchanged set of benches.
 */
export function computeBenchesFingerprint(benches: BenchRecord[]): string {
  return benches
    .filter((b) => !b.archived)
    .map((b) => `${b.id}:${b.rev}`)
    .sort()
    .join('|')
}

export function pairKeyOf(a: string, b: string): string {
  return [a, b].sort().join('+')
}
