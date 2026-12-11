import type { BenchDigest, ConsolidationVerdict } from './types'

export interface ConsolidateRequestPayload {
  v: number
  device: string
  focus: string
  dismissed: string[]
  benches: BenchDigest[]
}

/**
 * The pairs a rule can merge exactly: a task and a timesheet that share a project. It runs in the browser first,
 * so that pair never needs the network, and on the server as the fallback and the floor under the model.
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
      const projCol = b.schema?.group ?? b.schema?.cols.find((c) => /project|task/i.test(c.name))?.name ?? 'Project'
      const hoursCol = b.schema?.value ?? b.schema?.cols.find((c) => /hour|hrs|^h$/i.test(c.name))?.name ?? 'Hours'
      const groupedFact = b.facts.find((f) => f.k === 'hours.sum_by_project')?.v as Record<string, number> | undefined
      const logged = groupedFact?.[projName] ?? 0
      // A later paste can change the budget: the program holds the live value, the facts hold every value seen.
      const liveBudget = Number(a.program?.match(new RegExp(`^${a.id}_budget\\s*=\\s*([0-9]+(?:\\.[0-9]+)?)\\s*$`, 'm'))?.[1])
      const budgetFact = [...a.facts].reverse().find((f) => f.k === 'budget.hours')?.v
      const budget = Number.isFinite(liveBudget) && liveBudget > 0 ? liveBudget : typeof budgetFact === 'number' ? budgetFact : 4
      const leftMins = Math.max(0, Math.round((budget - logged) * 60))
      const leftStr = leftMins >= 60 ? `${Math.floor(leftMins / 60)}h ${leftMins % 60}m` : `${leftMins}m`
      const aSections = a.sections.join(', ')
      const bSections = b.sections.filter((s) => !s.endsWith('_shape') && !s.endsWith('_period')).join(', ')

      return {
        verdict: 'merge',
        a: a.id,
        b: b.id,
        kind: 'link',
        confidence: 'high',
        why: `${leftStr} of the ${budget} h budget would be left`,
        headline: `Your timesheet already has ${logged} h on ${projName}`,
        patch: [
          `m_rows = @Filter(${b.id}_data.rows, ${JSON.stringify(projCol)}, "contains", ${JSON.stringify(projName)})`,
          `m_logged = @Sum(m_rows.${hoursCol})`,
          `m_spent = m_logged + $${a.id}_elapsed / 3600`,
          `${a.id}_meter = Meter(m_spent, ${a.id}_budget, ${JSON.stringify(`of ${budget}h, timesheet included`)}, "h")`,
          `${a.id}_note = Text(@Hm(${a.id}_budget - m_spent) + " left. " + m_logged + " h were already logged.", "accent")`,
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

