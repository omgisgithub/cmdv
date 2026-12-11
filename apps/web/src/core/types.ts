export type BenchId = string // 'k1', 'k2', ...
export type ClipId = string // 'c_1', 'c_2', ...
export type SecretRef = string // 's1', 's2', ...

export type EntityKind =
  | 'github_issue'
  | 'ticket'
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
  | 'person'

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
  /** The words hold someone to this date ("by", "due", "EOD"). */
  cued?: boolean
  /** When something happens (a call, a flight), not a date work is due. */
  event?: boolean
}

export interface ParsedBudget {
  /** Working time: a day is eight hours, a week is five days. */
  seconds: number
  hours: number
  label: string // e.g. '4h', '3d'
  unit?: 'm' | 'h' | 'd' | 'w'
  amount?: number
  /** The words say it is a budget or an estimate ("budget", "should take", "за"). */
  cued?: boolean
}

/**
 * What a model read in a pasted text: what kind of thing it is and the words a person would write about it.
 * The facts it found (the date, the effort, the references) are checked against the pasted words and
 * folded into the fields above; these are the parts only a model can write.
 */
export interface ClipReading {
  intent: 'task' | 'message' | 'notes' | 'info'
  /** ISO 639-1 code of the language the text is in. */
  lang: string
  title: string
  steps: string[]
  reply: string
  summary: string
  /** What the text describes, when it is one thing with parts. */
  what?: 'flight' | 'train' | 'booking' | 'event' | 'order' | 'address' | 'contact' | null
  /** Its parts, as label and the pasted words. */
  fields?: Array<{ label: string; quote: string }>
}

export interface ParsedTable {
  /** `name` is the header as pasted; `key` is the same thing made safe to use as a field name. */
  columns: Array<{ name: string; key: string; type: 'string' | 'number' | 'date'; /** Worked out here, not pasted. */ computed?: boolean; /** An amount of money: a price, a cost, a total. */ money?: boolean }>
  /** Rows by column key. */
  rows: Array<Record<string, string | number>>
  /** The first row as it was pasted, by column key: "€1,200.50", not 1200.5. */
  sample: Record<string, string>
  /** Sums by column key. */
  numericSums: Record<string, number>
  groupedHours?: Record<string, number>
  /** What the columns say the table is: logged hours, money, or anything else. */
  kind: 'hours' | 'money' | 'generic'
  /** Key of the column the bench totals, if the table has a number column worth totalling. */
  valueCol: string | null
  labelCol: string | null
  dateCol: string | null
  /** Key of the column the hours are grouped by (project, client), for linking a timesheet to a task. */
  groupCol: string | null
  /** Keys of other money columns that get a total of their own, such as "Spent" beside "Budget". */
  moreCols: string[]
  /** "€", "$", "£" or "" when the money has no stated currency. */
  currency: string
  /** For a table that is neither hours nor money: whether its numbers add up to something, or are better averaged. */
  summary: 'sum' | 'avg'
}

export interface StackFrame {
  fn: string
  file: string
  line: number
  /** False for frames inside a runtime or a dependency. */
  own: boolean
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
  /** Ticket keys such as "JIRA-2291". */
  tickets: string[]
  /** Another kind of reference a model found ("PR 212", "order 4500123"), when there is no issue and no ticket. */
  ref?: { text: string; kind: string }
  /** Set once a model has read the text. */
  reading?: ClipReading
  deadlines: ParsedDeadline[]
  budgets: ParsedBudget[]
  table: ParsedTable | null
  curl: ParsedCurl | null
  secrets: ParsedSecret[]
  cron: string | null
  /** What follows the schedule on a crontab line. */
  cronCommand: string
  colors: string[]
  /** The same colours with the names they were pasted with ("--brand", "primary"), in pasted order. */
  palette: Array<{ hex: string; name: string }>
  money: Array<{ amount: number; currency: string; raw: string }>
  stackFrames: StackFrame[]
  /** The error a stack trace belongs to. */
  error: { type: string; message: string } | null
  /** People named in notes or an email. */
  people: string[]
  /** Lines of notes or an email that ask for something to be done. */
  actions: string[]
  /** Who an email is from, when it is signed. */
  sender: string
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
  kind:
    | 'issue'
    | 'timesheet'
    | 'costs'
    | 'table'
    | 'airlock'
    | 'photo'
    | 'cron'
    | 'palette'
    | 'log'
    | 'notes'
    | 'email'
    | 'text'
  gist: string
  keys: string[]
  facts: Array<{ k: string; v: unknown; ref: string }>
  schema?: {
    query: string
    cols: Array<{ name: string; type: string }>
    rowCount: number
    /** Field names of the column that is totalled and of the column it is grouped by. */
    value?: string
    group?: string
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
  /**
   * What happened after the rules drew the bench: nothing was needed ('rules'), a model is still at it ('asked'),
   * a model read the text or changed the bench ('model'), or no model answered and the rule-made version stands ('none').
   */
  pass: 'rules' | 'asked' | 'model' | 'none'
  /** The model that answered, e.g. "gpt-oss-120b". */
  model: string
  /** What it did: read a pasted text, or composed OpenUI Lang for the bench. */
  did: 'read' | 'composed' | 'checked' | ''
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
