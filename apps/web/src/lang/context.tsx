import { createContext, useContext, type ReactNode } from 'react'
import type { Ink, TileLink } from '@/core/facts'
import type { ClipId } from '@/core/types'

export interface BenchRuntimeContextValue {
  benchId: string
  clipIds: ClipId[]
  changedStatements: Set<string>
  /** Tile statement id → the pasted fact it was built from. */
  links: Map<string, TileLink>
  /** Changes whenever the program is patched: marker ink behind a changed value is drawn again. */
  swipeKey: string
  /** A suggestion card that sits in the grid, under the third column. */
  tip: ReactNode
  onCopyText: (text: string, label?: string) => void
  onDataArrived: (ms: number) => void
  /** A model is still reading the paste: places kept for its answer show that they are waiting. */
  streaming: boolean
}

export const BenchRuntimeContext = createContext<BenchRuntimeContextValue>({
  benchId: '',
  clipIds: [],
  changedStatements: new Set(),
  links: new Map(),
  swipeKey: '',
  tip: null,
  onCopyText: () => {},
  onDataArrived: () => {},
  streaming: false,
})

export function useBenchRuntime() {
  return useContext(BenchRuntimeContext)
}

/** What a Tile tells the components inside it. */
export interface TileContextValue {
  inTile: boolean
  /** Ink of the fact this tile was built from, if any. */
  ink: Ink | null
  /** The words of that fact as pasted. */
  factText: string
  label: string
  /** Where a component puts its one control or counter: the right end of the tile's heading row. */
  slot: HTMLElement | null
  /** The tile holds a reference card, so a separate title line would repeat it. */
  hasSource: boolean
  /** Redraw key for the ink behind the big value. */
  swipeKey: string
}

export const TileContext = createContext<TileContextValue>({
  inTile: false,
  ink: null,
  factText: '',
  label: '',
  slot: null,
  hasSource: false,
  swipeKey: '',
})

export function useTile() {
  return useContext(TileContext)
}

/** True for the one child of a tile that is drawn as its big value. */
export const HeroContext = createContext(false)

/** True inside the one tile of a bench whose big value is drawn large. Every other big value is smaller. */
export const LeadContext = createContext(false)

export function useIsLead() {
  return useContext(LeadContext)
}

export function useIsHero() {
  return useContext(HeroContext)
}
