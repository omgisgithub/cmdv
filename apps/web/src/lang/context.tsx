import { createContext, useContext } from 'react'
import type { ClipId } from '@/core/types'

export interface BenchRuntimeContextValue {
  benchId: string
  clipIds: ClipId[]
  changedStatements: Set<string>
  onCopyText: (text: string, label?: string) => void
  onDataArrived: (ms: number) => void
}

export const BenchRuntimeContext = createContext<BenchRuntimeContextValue>({
  benchId: '',
  clipIds: [],
  changedStatements: new Set(),
  onCopyText: () => {},
  onDataArrived: () => {},
})

export function useBenchRuntime() {
  return useContext(BenchRuntimeContext)
}
