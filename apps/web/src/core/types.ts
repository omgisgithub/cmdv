export type BenchId = string // 'k1', 'k2', ...
export type ClipId = string // 'c_1', 'c_2', ...
export type SecretRef = string // 's1', 's2', ...

export type EntityKind =
  | 'github_issue'
  | 'deadline'
  | 'budget'
  | 'table'
  | 'curl'
  | 'http_error'
  | 'jwt'
  | 'secret'
  | 'cron'
  | 'color'
  | 'money'
  | 'stacktrace'
  | 'url'

export interface EntitySpan {
  id: string
  kind: EntityKind
  label: string
  start: number
  end: number
  raw: string
  tileHint: string
}

export interface GitHubIssueRef {
  owner: string
  repo: string
  number: number
  fullRef: string // e.g. 'thesysdev/openui#180'
  url: string
}

export interface ParsedDeadline {
  iso: string
  label: string // e.g. 'Thu 3pm PST'
  raw: string
}

export interface ParsedBudget {
  seconds: number
  hours: number
  label: string // e.g. '4h'
}

export interface ParsedTable {
  columns: Array<{ name: string; type: 'string' | 'number' | 'date' }>
  rows: Array<Record<string, string | number>>
  numericSums: Record<string, number>
  groupedHours?: Record<string, number>
}

export interface ParsedCurl {
  method: string
  url: string
  host: string
  path: string
  headers: Record<string, string>
  secretRef?: SecretRef
  status?: number
  errorCode?: string
  errorBody?: string
}

export interface ParsedSecret {
  ref: SecretRef
  kind: 'jwt' | 'api_key' | 'token' | 'pem'
  label: string
  alg?: string
  claimNames?: string[]
  expIso?: string | null
  expired?: boolean
}

export interface ParsedClip {
  redactedText: string
  kind: EntityDigest['kind']
  spans: EntitySpan[]
  issues: GitHubIssueRef[]
  deadlines: ParsedDeadline[]
  budgets: ParsedBudget[]
  table: ParsedTable | null
  curl: ParsedCurl | null
  secrets: ParsedSecret[]
  cron: string | null
  colors: string[]
  money: Array<{ amount: number; currency: string; raw: string }>
  stackFrames: Array<{ fn: string; file: string; line: number }>
  urls: string[]
  keys: string[]
  facts: Array<{ k: string; v: unknown; ref: string }>
}

export interface ClipRecord {
  id: ClipId
  at: number
  raw: string
  html?: string
  imageDataUrl?: string
  imageFileName?: string
  redactedText: string
  parsed: ParsedClip
  secrets: Record<SecretRef, { kind: ParsedSecret['kind']; value: string; label: string }>
}

export interface EntityDigest {
  kind: 'issue' | 'timesheet' | 'airlock' | 'photo' | 'cron' | 'palette' | 'log' | 'email' | 'text'
  gist: string
  keys: string[]
  facts: Array<{ k: string; v: unknown; ref: string }>
  schema?: {
    query: string
    cols: Array<{ name: string; type: string }>
    rowCount: number
  }
}

export interface BenchDigest extends EntityDigest {
  id: BenchId
  rev: number
  refined: boolean
  sections: string[]
  vars: Record<string, 'number' | 'string' | 'boolean' | 'array'>
  program: string
}

export type LineOrigin = 'seed' | 'reflex' | 'haiku' | 'merge'

export interface BenchTelemetry {
  seedMs: number
  paintMs: number
  dataMs: number | null
  composedMs: number | null
  brain: 'seed' | 'cerebras' | 'groq' | 'haiku' | 'merge'
  statements: number
  added: number
  updated: number
  kept: number
  secretsSealed: number
  secretsSent: 0
}

export interface BenchRecord {
  id: BenchId
  index: number // 1..99 display index
  clipIds: ClipId[]
  program: string
  rev: number
  origin: LineOrigin
  phase: 'seed' | 'streaming' | 'settled'
  epoch: number
  digest: EntityDigest
  refined: boolean
  parents?: [BenchId, BenchId]
  archived?: boolean
  createdAt: number
  rawPreview: string
  spans: EntitySpan[]
  lineOrigins: Record<string, LineOrigin>
  changedStatements: string[]
  telemetry: BenchTelemetry
}

export interface ConsolidationVerdict {
  verdict: 'none' | 'merge' | 'refine'
  a: string | null
  b: string | null
  kind: 'link' | 'update' | null
  confidence: 'high' | 'low'
  why: string
  headline: string
  patch: string
}

export interface ConsolidationProposal extends ConsolidationVerdict {
  id: string
  pairKey: string
  revs: Record<BenchId, number>
  latencyMs: number
  receivedAt: number
}

export type UndoEntry =
  | {
      t: 'merge'
      merged: BenchId
      parents: [BenchId, BenchId]
      orderBefore: BenchId[]
      focusedBefore: BenchId | null
      pairKey: string
    }
  | {
      t: 'patch'
      benchId: BenchId
      programBefore: string
      revBefore: number
      digestBefore: EntityDigest
      lineOriginsBefore: Record<string, LineOrigin>
    }
  | {
      t: 'close'
      bench: BenchRecord
      index: number
      focusedBefore: BenchId | null
    }
