import { useMemo, useRef, useState, type ReactNode } from 'react'
import { EXTRA_EXAMPLES, SHOWCASES, type ExtraExample, type ShowcaseSpec } from '@/brain/showcases'
import { buildBenchSource } from '@/core/facts'
import type { BenchRecord, ConsolidationProposal, LineOrigin } from '@/core/types'
import { BenchView } from './BenchView'
import { CmdGlyph, PasteReceipt, cx } from './Marker'

// ---- helpers ------------------------------------------------------------------------------------
function sentence(text: string): string {
  const t = text.trim()
  if (!t) return ''
  const cap = t.charAt(0).toUpperCase() + t.slice(1)
  return /[.!?…]$/.test(cap) ? cap : `${cap}.`
}

/** A short name for a bench, for its key in the top bar. */
function benchTitle(bench: BenchRecord): string {
  const keys = bench.digest.keys
  if (bench.digest.kind === 'issue') {
    const repo = keys.find((k) => k.startsWith('repo:'))?.slice(5).split('/').pop()
    const num = keys.find((k) => k.startsWith('issue:'))?.slice(6)
    if (repo && num) return `${repo}#${num}`
    if (num) return `#${num}`
  }
  if (bench.digest.kind === 'timesheet') return 'Timesheet'
  if (bench.digest.kind === 'costs') return 'Costs'
  if (bench.digest.kind === 'table') return 'Table'
  if (bench.digest.kind === 'cron') return 'Schedule'
  if (bench.digest.kind === 'palette') return 'Palette'
  if (bench.digest.kind === 'log') return bench.digest.gist.split(' · ')[0] || 'Stack trace'
  if (bench.digest.kind === 'notes') return 'Notes'
  if (bench.digest.kind === 'airlock') return keys.find((k) => k.startsWith('host:'))?.slice(5) ?? 'Token'
  if (bench.digest.kind === 'photo') return bench.digest.gist.replace(/^image · /i, '')
  return bench.digest.gist
}

function ms(value: number): string {
  return value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(1)} s`
}

// ---- one bench: the result first, then what was pasted, as a check ------------------------------
interface SheetProps {
  bench: BenchRecord
  active: boolean
  tip: ReactNode
  onCopyText: (text: string, label?: string) => void
  onDataArrived: (benchId: string, ms: number) => void
  onRevertMerged: (benchId: string) => void
}

function BenchSheet({ bench, active, tip, onCopyText, onDataArrived, onRevertMerged }: SheetProps) {
  const [root, setRoot] = useState<HTMLElement | null>(null)
  const clipKey = bench.clipIds.join(',')
  const source = useMemo(() => buildBenchSource(bench), [bench.id, bench.program, clipKey])

  // A fact in the paste and the tile built from it light up together, by colour; there are no lines between them.
  const lit = useRef<string | null>(null)
  const light = (id: string | null) => {
    if (!root || lit.current === id) return
    lit.current = id
    root.querySelectorAll('.lit').forEach((n) => n.classList.remove('lit'))
    root.classList.toggle('focus', Boolean(id))
    if (id) root.querySelectorAll(`[data-fact="${id}"]`).forEach((n) => n.classList.add('lit'))
  }

  return (
    <section
      ref={setRoot}
      className="sheet"
      hidden={!active}
      aria-label={benchTitle(bench)}
      onPointerOver={(e) => light((e.target as Element).closest?.('[data-fact]')?.getAttribute('data-fact') ?? null)}
      onPointerLeave={() => light(null)}
    >
      <div className="cols-wrap">
        <BenchView
          bench={bench}
          links={source.links}
          tip={tip}
          onCopyText={onCopyText}
          onDataArrived={onDataArrived}
          onRevertMerged={onRevertMerged}
        />
      </div>
      {source.receipt.length > 0 && <PasteReceipt receipt={source.receipt} dropped={bench.digest.kind === 'photo'} />}
    </section>
  )
}

// ---- the suggestion: two pastes that belong together --------------------------------------------
function Tip({
  proposal,
  benches,
  activeId,
  onAccept,
  onDismiss,
}: {
  proposal: ConsolidationProposal
  benches: BenchRecord[]
  activeId: string
  onAccept: () => void
  onDismiss: () => void
}) {
  const here = benches.find((b) => b.id === activeId)
  const otherId = proposal.a === activeId ? proposal.b : proposal.b === activeId ? proposal.a : null
  const other = otherId ? benches.find((b) => b.id === otherId) : undefined
  const label =
    here && other
      ? other.createdAt <= here.createdAt
        ? 'Found in an earlier paste'
        : 'Found in a later paste'
      : 'Two of your pastes belong together'

  return (
    <aside className="tile more tip" aria-label="Suggestion">
      <div className="head">
        <h2 className="label">{label}</h2>
      </div>
      <p>{sentence(proposal.headline)}</p>
      {proposal.why && <p className="why">{sentence(proposal.why)}</p>}
      <div className="actions">
        <button type="button" className="btn" onClick={onAccept}>
          {proposal.kind === 'update' ? 'Fold in' : 'Merge'} <span className="k">↵</span>
        </button>
        <button type="button" className="link" onClick={onDismiss}>
          Not now
        </button>
      </div>
    </aside>
  )
}

// ---- proof: how fast, and what stayed here ------------------------------------------------------
const WHO: Record<LineOrigin, string> = {
  seed: 'rules',
  reflex: 'model',
  haiku: 'idle model',
  merge: 'merge',
}

function LangSheet({ bench, onClose }: { bench: BenchRecord; onClose: () => void }) {
  const lines = bench.program.split('\n')
  return (
    <aside className="lang-sheet" aria-label="OpenUI Lang source">
      <div className="in">
        <div className="head">
          <h2 className="label">The OpenUI Lang behind this bench</h2>
          <span className="legend">Grey lines were written by rules in your browser, black lines by the model, bold lines by a merge.</span>
          <button type="button" className="link" onClick={onClose}>
            Close
          </button>
        </div>
        {lines.map((line, i) => {
          const id = line.match(/^\s*(\$?[A-Za-z_]\w*)\s*=/)?.[1]
          const origin: LineOrigin = (id && bench.lineOrigins[id]) || 'seed'
          return (
            <div key={`${i}-${id ?? ''}`} className={cx('line', origin !== 'seed' && 'later', origin === 'merge' && 'merged')}>
              <span className="who">{WHO[origin]}</span>
              <code>{line}</code>
            </div>
          )
        })}
      </div>
    </aside>
  )
}

function Proof({
  bench,
  toast,
  toastTone = 'ok',
  undoDepth,
  linking,
  langOpen,
  onUndo,
  onToggleLang,
}: {
  bench: BenchRecord
  toast: string | null
  toastTone?: 'ok' | 'warn'
  undoDepth: number
  linking: boolean
  langOpen: boolean
  onUndo: () => void
  onToggleLang: () => void
}) {
  const [long, setLong] = useState(false)
  const t = bench.telemetry
  const sealed = t.secretsSealed
  const streaming = bench.phase === 'streaming'
  const fromModel = Object.values(bench.lineOrigins).filter((o) => o !== 'seed').length
  // Who did what after the rules drew the bench: said the same way in the short line and in the numbers.
  const modelName = t.model || 'a model'
  const verb = t.did === 'read' ? 'Read' : t.did === 'checked' ? 'Checked' : 'Finished'

  return (
    <footer className="proof">
      {toast ? (
        <p className="said" role="status">
          <span className="k" aria-hidden>
            {toastTone === 'warn' ? '!' : '✓'}
          </span>
          {toast}
        </p>
      ) : long ? (
        <dl>
          <div>
            <dt>rules, in your browser</dt>
            <dd>{t.seedMs} ms</dd>
          </div>
          <div>
            <dt>first paint</dt>
            <dd>{ms(t.paintMs)}</dd>
          </div>
          {t.dataMs !== null && (
            <div>
              <dt>live data</dt>
              <dd>{ms(t.dataMs)}</dd>
            </div>
          )}
          <div>
            <dt>{t.brain === 'merge' ? 'merged' : t.pass === 'model' ? `${verb.toLowerCase()} by ${modelName}, on the server` : 'model, on the server'}</dt>
            <dd>
              {streaming
                ? 'working'
                : t.pass === 'model' && t.composedMs !== null
                  ? ms(t.composedMs)
                  : t.pass === 'rules'
                    ? 'not needed'
                    : 'no answer'}
            </dd>
          </div>
          <div>
            <dt>lines of OpenUI Lang</dt>
            <dd>
              {t.statements}
              {fromModel > 0 ? `, ${fromModel} from the model` : ', all by rule'}
            </dd>
          </div>
          <div>
            <dt>secrets sent</dt>
            <dd>0</dd>
          </div>
        </dl>
      ) : (
        <p>
          Drawn by rules in your browser in <strong>{ms(t.paintMs)}</strong>.{' '}
          {streaming ? (
            <span data-composing>A model is reading it. </span>
          ) : t.brain === 'merge' && t.composedMs !== null ? (
            <>
              Merged in <strong>{ms(t.composedMs)}</strong>.{' '}
            </>
          ) : t.pass === 'model' && t.composedMs !== null ? (
            <span data-model>
              {verb} by <strong>{modelName}</strong> in <strong>{ms(t.composedMs)}</strong>
              {t.did === 'checked' ? ', nothing to add' : ''}.{' '}
            </span>
          ) : t.pass === 'rules' ? (
            <span data-model>No model was needed. </span>
          ) : t.pass === 'none' ? (
            <span data-model>No model answered, so this is the rule-made version. </span>
          ) : null}
          <span className="kept">
            {sealed > 0 && (
              <>
                <strong>{sealed}</strong> {sealed === 1 ? 'secret' : 'secrets'} sealed,{' '}
              </>
            )}
            <strong>0</strong> secrets left the browser.
          </span>
        </p>
      )}
      <span className="spacer" />
      {linking && <span className="busy">Checking your other pastes</span>}
      {undoDepth > 0 && (
        <button type="button" className="link" onClick={onUndo}>
          Undo ⌘Z
        </button>
      )}
      {long && (
        <button type="button" className="link" onClick={onToggleLang}>
          {langOpen ? 'Hide the OpenUI Lang' : 'View the OpenUI Lang'}
        </button>
      )}
      <button type="button" className="link" onClick={() => setLong((v) => !v)}>
        {long ? 'Fewer numbers' : 'Show the numbers'}
      </button>
    </footer>
  )
}

// ---- the screen ---------------------------------------------------------------------------------
export interface VoiceControl {
  available: boolean
  listening: boolean
  interim: string
  toggle: () => void
}

interface BenchScreenProps {
  benches: BenchRecord[]
  activeId: string
  proposal: ConsolidationProposal | null
  linking: boolean
  toast: string | null
  toastTone?: 'ok' | 'warn'
  undoDepth: number
  langOpen: boolean
  followUp: ShowcaseSpec | null
  voice: VoiceControl
  onFocus: (id: string) => void
  onClose: (id: string) => void
  onClear: () => void
  onAccept: () => void
  onDismiss: () => void
  onUndo: () => void
  onToggleLang: () => void
  onExample: (spec: ShowcaseSpec | ExtraExample) => void
  onFollowUp: (spec: ShowcaseSpec) => void
  onCopyText: (text: string, label?: string) => void
  onDataArrived: (benchId: string, ms: number) => void
  onRevertMerged: (benchId: string) => void
}

export function BenchScreen(props: BenchScreenProps) {
  const { benches, activeId, proposal, voice } = props
  const [examplesOpen, setExamplesOpen] = useState(false)
  const active = benches.find((b) => b.id === activeId) ?? benches[benches.length - 1]

  const tip = proposal ? (
    <Tip
      proposal={proposal}
      benches={benches}
      activeId={active.id}
      onAccept={props.onAccept}
      onDismiss={props.onDismiss}
    />
  ) : null

  return (
    <main className="page">
      <header className="bar-top">
        <span className="mark" aria-label="Command V">
          <CmdGlyph strokeWidth={2.6} />V
        </span>
        {benches.length > 1 ? (
          <nav className="tabs" aria-label="Benches">
            {benches.map((b, i) => (
              <span key={b.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                <button
                  type="button"
                  className={cx('try tab', b.id === active.id && 'on')}
                  aria-current={b.id === active.id}
                  onClick={() => props.onFocus(b.id)}
                >
                  <span className="k">{i + 1}</span>
                  <span>{benchTitle(b)}</span>
                </button>
                {b.id === active.id && (
                  <button type="button" className="x" aria-label={`Close ${benchTitle(b)}`} onClick={() => props.onClose(b.id)}>
                    ×
                  </button>
                )}
              </span>
            ))}
          </nav>
        ) : (
          <span className="hint">Paste again to add more</span>
        )}
        <span className="spacer" />
        {voice.available && (
          <button
            type="button"
            className={cx('try', voice.listening && 'on')}
            onClick={voice.toggle}
            title="Say what to change, for example: bill in USD and take 10% off"
          >
            <span className="k" aria-hidden>
              ●
            </span>
            {voice.listening ? voice.interim || 'Listening' : 'Say a change'}
          </button>
        )}
        <button
          type="button"
          className="link quiet"
          aria-expanded={examplesOpen}
          onClick={() => setExamplesOpen((v) => !v)}
        >
          Examples
        </button>
        <button type="button" className="link quiet" onClick={props.onClear}>
          Clear
        </button>
        {examplesOpen && (
          <div className="demo-row">
            <span>Paste one of these:</span>
            {SHOWCASES.map((s) => (
              <button key={s.id} type="button" className="link" onClick={() => props.onExample(s)}>
                {s.label}
              </button>
            ))}
            <span>Or:</span>
            {EXTRA_EXAMPLES.map((s) => (
              <button key={s.id} type="button" className="link" onClick={() => props.onExample(s)}>
                {s.label}
              </button>
            ))}
            {props.followUp && (
              <>
                <span>Onto this bench:</span>
                <button type="button" className="link" onClick={() => props.onFollowUp(props.followUp!)}>
                  {props.followUp.followUpLabel}
                </button>
              </>
            )}
          </div>
        )}
      </header>

      {benches.map((b) => (
        <BenchSheet
          key={b.id}
          bench={b}
          active={b.id === active.id}
          tip={b.id === active.id ? tip : null}
          onCopyText={props.onCopyText}
          onDataArrived={props.onDataArrived}
          onRevertMerged={props.onRevertMerged}
        />
      ))}

      <Proof
        bench={active}
        toast={props.toast}
        toastTone={props.toastTone}
        undoDepth={props.undoDepth}
        linking={props.linking}
        langOpen={props.langOpen}
        onUndo={props.onUndo}
        onToggleLang={props.onToggleLang}
      />

      {props.langOpen && <LangSheet bench={active} onClose={props.onToggleLang} />}
    </main>
  )
}
