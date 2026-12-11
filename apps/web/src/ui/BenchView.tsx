import { Component, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react'
import { Renderer } from '@openuidev/react-lang'
import { rebuildCurlWithSecret } from '@/core/airlock'
import type { TileLink } from '@/core/facts'
import type { BenchRecord } from '@/core/types'
import { BenchRuntimeContext } from '@/lang/context'
import { cmdvLibrary } from '@/lang/library'
import { createScopedToolProvider } from '@/lang/tools'
import { recordBenchState } from '@/store/useCmdvStore'
import { surface } from '@/surface'

interface BoundaryProps {
  resetKey: string
  onCrash: () => void
  children: ReactNode
}

class BenchErrorBoundary extends Component<BoundaryProps, { crashed: boolean }> {
  state = { crashed: false }

  static getDerivedStateFromError() {
    return { crashed: true }
  }

  componentDidCatch() {
    this.props.onCrash()
  }

  componentDidUpdate(prev: BoundaryProps) {
    if (prev.resetKey !== this.props.resetKey && this.state.crashed) {
      this.setState({ crashed: false })
    }
  }

  render() {
    if (this.state.crashed) {
      return <p className="fault">This bench could not be drawn. The last working version is kept.</p>
    }
    return this.props.children
  }
}

interface BenchViewProps {
  bench: BenchRecord
  /** Tile statement id → the pasted fact it was built from. */
  links: Map<string, TileLink>
  /** A suggestion card to place in the grid. */
  tip?: ReactNode
  onCopyText: (text: string, label?: string) => void
  onDataArrived: (benchId: string, ms: number) => void
  onRevertMerged: (benchId: string) => void
}

export function BenchView({ bench, links, tip = null, onCopyText, onDataArrived, onRevertMerged }: BenchViewProps) {
  const clipKey = bench.clipIds.join(',')
  const toolProvider = useMemo(
    () =>
      createScopedToolProvider(bench.clipIds, {
        onDataArrived: (ms) => onDataArrived(bench.id, ms),
      }),
    [bench.id, clipKey, onDataArrived],
  )

  // Tiles a paste has just changed. They are marked for a moment, then the bench is quiet again.
  const [recent, setRecent] = useState<string[]>([])
  useEffect(() => {
    if (bench.origin === 'seed') return
    setRecent(bench.changedStatements)
    const t = window.setTimeout(() => setRecent([]), 1400)
    return () => window.clearTimeout(t)
  }, [bench.id, bench.rev, bench.origin])

  const runtimeCtx = useMemo(
    () => ({
      benchId: bench.id,
      clipIds: bench.clipIds,
      changedStatements: new Set(recent),
      links,
      swipeKey: `${bench.id}:${bench.rev}`,
      tip,
      onCopyText,
      onDataArrived: (ms: number) => onDataArrived(bench.id, ms),
      streaming: bench.phase === 'streaming',
    }),
    [bench.id, bench.rev, bench.phase, clipKey, recent, links, tip, onCopyText, onDataArrived],
  )

  const handleAction = (ev: { type: string; params?: Record<string, unknown> }) => {
    const params = ev.params ?? {}
    if (ev.type === 'CopyLocal') {
      const clipId = String(params.clipId ?? bench.clipIds[0] ?? '')
      const secretRef = String(params.secretRef ?? '')
      const rebuilt = rebuildCurlWithSecret(clipId, secretRef, bench.clipIds)
      if (rebuilt) {
        onCopyText(rebuilt, 'the request, rebuilt in this browser')
      }
    } else if (ev.type === 'CopyText') {
      // A sealed spot is copied as a word, never as its value: the program only ever holds the placeholder.
      const text = String(params.text ?? '').replace(/⟦s\d+:[a-z_]+⟧/g, '[hidden]')
      if (text) onCopyText(text)
    } else if (ev.type === 'open_url' && typeof params.url === 'string' && /^https?:\/\//i.test(params.url)) {
      surface.openUrl(params.url)
    }
  }

  // Links open in the browser the same way everywhere: in the notch panel a new window would go nowhere.
  const openLinks = (e: MouseEvent) => {
    const a = (e.target as Element).closest?.('a[href]') as HTMLAnchorElement | null
    if (!a || !/^https?:\/\//i.test(a.href) || e.defaultPrevented || e.button !== 0) return
    e.preventDefault()
    surface.openUrl(a.href)
  }

  return (
    <BenchErrorBoundary
      resetKey={`${bench.id}:${bench.epoch}:${bench.rev}`}
      onCrash={() => {
        if (bench.parents) onRevertMerged(bench.id)
      }}
    >
      <BenchRuntimeContext.Provider value={runtimeCtx}>
        <div style={{ display: 'contents' }} onClick={openLinks}>
        <Renderer
          key={`${bench.id}:${bench.epoch}`}
          response={bench.program}
          library={cmdvLibrary}
          toolProvider={toolProvider}
          onStateUpdate={(st) => recordBenchState(bench.id, st)}
          onAction={handleAction as never}
        />
        </div>
      </BenchRuntimeContext.Provider>
    </BenchErrorBoundary>
  )
}
