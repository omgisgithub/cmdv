import { decodeJwtFromVault, vault } from '@/core/airlock'
import { cronRuns } from '@/core/cron'
import { frameRows, paletteRows } from '@/core/seed'
import type { ClipId } from '@/core/types'

export interface ToolProviderCallbacks {
  onDataArrived?: (ms: number) => void
}

/**
 * Creates a strictly scoped OpenUI `toolProvider` bound to a bench's `clipIds`.
 * A hallucinated or cross-bench clipId or secretRef returns safe empty defaults.
 */
export function createScopedToolProvider(
  allowedClipIds: ClipId[],
  callbacks?: ToolProviderCallbacks,
): Record<string, (args: Record<string, unknown>) => Promise<unknown>> {
  const startedAt = performance.now()
  let recordedNetworkData = false

  const markData = () => {
    if (!recordedNetworkData) {
      recordedNetworkData = true
      callbacks?.onDataArrived?.(Math.max(1, Math.round(performance.now() - startedAt)))
    }
  }

  return {
    clip: async (args) => {
      const id = typeof args.id === 'string' ? args.id : ''
      if (!id || !allowedClipIds.includes(id)) {
        return { rows: [], text: '' }
      }
      const clip = vault.getClip(id)
      if (!clip) return { rows: [], text: '' }
      if (clip.parsed.table) {
        return {
          rows: clip.parsed.table.rows,
          columns: clip.parsed.table.columns,
          sums: clip.parsed.table.numericSums,
        }
      }
      if (clip.parsed.stackFrames.length > 0) return { rows: frameRows(clip.parsed) }
      if (clip.parsed.palette.length >= 2) return { rows: paletteRows(clip.parsed) }
      return { rows: [], text: clip.redactedText }
    },

    // When a schedule runs next. Worked out in the browser, so it stays right as the minutes pass.
    cron_next: async (args) => {
      const expr = typeof args.expr === 'string' ? args.expr : ''
      const count = typeof args.count === 'number' && args.count > 0 ? Math.min(12, Math.round(args.count)) : 5
      return cronRuns(expr, count)
    },

    jwt_decode: async (args) => {
      const ref = typeof args.ref === 'string' ? args.ref : ''
      return decodeJwtFromVault(ref, allowedClipIds)
    },

    github_issue: async (args) => {
      const repo = typeof args.repo === 'string' ? args.repo.trim() : ''
      const number = typeof args.number === 'number' ? args.number : Number(args.number)
      if (!repo || !Number.isFinite(number)) {
        return { title: 'Invalid issue ref', state: 'open', labels: [], url: '' }
      }
      try {
        const res = await fetch(
          `/api/tools/github-issue?repo=${encodeURIComponent(repo)}&number=${encodeURIComponent(String(number))}`,
        )
        if (res.ok) {
          const data = await res.json()
          markData()
          return data
        }
      } catch {
        // Fallback below
      }
      markData()
      // The server could not be reached: the number is all that is known, and the link is not checked.
      return {
        title: `#${number}`,
        state: 'open',
        labels: [],
        url: `https://github.com/${repo}/issues/${number}`,
      }
    },

    fx: async (args) => {
      const from = typeof args.from === 'string' ? args.from.toUpperCase() : 'EUR'
      const to = typeof args.to === 'string' ? args.to.toUpperCase() : 'USD'
      if (from === to) return { from, to, rate: 1 }
      try {
        const res = await fetch(`/api/tools/fx?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)
        if (res.ok) {
          const data = await res.json()
          markData()
          return data
        }
      } catch {
        // Fallback below
      }
      markData()
      const fallbackRates: Record<string, number> = {
        'EUR:USD': 1.08,
        'USD:EUR': 0.93,
        'EUR:GBP': 0.85,
        'GBP:EUR': 1.18,
        'USD:GBP': 0.79,
        'GBP:USD': 1.27,
      }
      return { from, to, rate: fallbackRates[`${from}:${to}`] ?? 1 }
    },
  }
}
