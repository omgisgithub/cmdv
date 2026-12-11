import { Component, useMemo, type ReactNode } from 'react'
import { Renderer } from '@openuidev/react-lang'
import { rebuildCurlWithSecret } from '@/core/airlock'
import type { BenchRecord } from '@/core/types'
import { BenchRuntimeContext } from '@/lang/context'
import { cmdvLibrary } from '@/lang/library'
import { createScopedToolProvider } from '@/lang/tools'
import { recordBenchState } from '@/store/useCmdvStore'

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
      return (
        <div className="rounded-[6px] border border-[#FF3B30]/40 bg-[#121214] p-4 font-mono text-[12px] text-[#FF6961]">
          Render fault — safely reverted to previous valid program.
        </div>
      )
    }
    return this.props.children
  }
}

interface BenchViewProps {
  bench: BenchRecord
  onCopyText: (text: string, label?: string) => void
  onDataArrived: (benchId: string, ms: number) => void
  onRevertMerged: (benchId: string) => void
}

export function BenchView({ bench, onCopyText, onDataArrived, onRevertMerged }: BenchViewProps) {
  const clipKey = bench.clipIds.join(',')
  const toolProvider = useMemo(
    () =>
      createScopedToolProvider(bench.clipIds, {
        onDataArrived: (ms) => onDataArrived(bench.id, ms),
      }),
    [bench.id, clipKey, onDataArrived],
  )

  const runtimeCtx = useMemo(
    () => ({
      benchId: bench.id,
      clipIds: bench.clipIds,
      changedStatements: new Set(bench.changedStatements),
      onCopyText,
      onDataArrived: (ms: number) => onDataArrived(bench.id, ms),
    }),
    [bench.id, clipKey, bench.changedStatements, onCopyText, onDataArrived],
  )

  const handleAction = (ev: { type: string; params?: Record<string, unknown> }) => {
    const params = ev.params ?? {}
    if (ev.type === 'CopyLocal') {
      const clipId = String(params.clipId ?? bench.clipIds[0] ?? '')
      const secretRef = String(params.secretRef ?? '')
      const rebuilt = rebuildCurlWithSecret(clipId, secretRef, bench.clipIds)
      if (rebuilt) {
        onCopyText(rebuilt, 'curl rebuilt locally from Airlock')
      }
    } else if (ev.type === 'CopyText') {
      const text = String(params.text ?? '')
      if (text) onCopyText(text, 'copied')
    } else if (ev.type === 'open_url' && typeof params.url === 'string' && /^https?:\/\//i.test(params.url)) {
      window.open(params.url, '_blank', 'noopener,noreferrer')
    }
  }

  return (
    <BenchErrorBoundary
      resetKey={`${bench.id}:${bench.epoch}:${bench.rev}`}
      onCrash={() => {
        if (bench.parents) onRevertMerged(bench.id)
      }}
    >
      <BenchRuntimeContext.Provider value={runtimeCtx}>
        <Renderer
          key={`${bench.id}:${bench.epoch}`}
          response={bench.program}
          library={cmdvLibrary}
          toolProvider={toolProvider}
          onStateUpdate={(st) => recordBenchState(bench.id, st)}
          onAction={handleAction as never}
        />
      </BenchRuntimeContext.Provider>
    </BenchErrorBoundary>
  )
}
