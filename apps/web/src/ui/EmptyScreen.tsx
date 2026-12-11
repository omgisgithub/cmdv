import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { SHOWCASES, type ShowcaseSpec } from '@/brain/showcases'
import { INK_VAR, type Ink, type SourceSeg } from '@/core/facts'
import { CmdGlyph, SourceLine, Stems, cx } from './Marker'

interface ExampleOut {
  id: string
  label: string
  value: string
  ink: Ink
}

interface Example {
  key: string
  showcase: ShowcaseSpec['id']
  name: string
  layout: 'text' | 'row'
  segs: SourceSeg[]
  outs: ExampleOut[]
  note: string
}

/** Time left until the next Thursday 3pm PST, the deadline in the first example. */
function untilThursday(now = Date.now()): string {
  const d = new Date(now)
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 0, 0))
  while (target.getUTCDay() !== 4 || target.getTime() <= now) target.setUTCDate(target.getUTCDate() + 1)
  const total = Math.floor((target.getTime() - now) / 1000)
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const mins = Math.floor((total % 3600) / 60)
  return days > 0 ? `${days}d ${String(hours).padStart(2, '0')}h` : `${hours}h ${String(mins).padStart(2, '0')}m`
}

function buildExamples(): Example[] {
  return [
    {
      key: '1',
      showcase: 'slack',
      name: 'Slack message',
      layout: 'text',
      segs: [
        { text: 'Fix this before ' },
        { text: 'Thu 3pm PST', ink: 'time', tile: 'a' },
        { text: ' pls: ' },
        { text: 'thesysdev/openui#1869', ink: 'ref', tile: 'b' },
        { text: '. Budget ' },
        { text: '4h', ink: 'amount', tile: 'c' },
        { text: '.' },
      ],
      outs: [
        { id: 'a', label: 'Deadline', value: untilThursday(), ink: 'time' },
        { id: 'b', label: 'Issue', value: '#1869', ink: 'ref' },
        { id: 'c', label: 'Focus timer', value: '4h', ink: 'amount' },
      ],
      note: 'A task with a deadline and a focus timer.',
    },
    {
      key: '2',
      showcase: 'timesheet',
      name: 'Timesheet rows',
      layout: 'row',
      segs: [
        { text: '2026-12-08', ink: 'time', tile: 'a' },
        { text: 'openui', ink: 'ref', tile: 'b' },
        { text: 'Slider validation audit' },
        { text: '2.5', ink: 'amount', tile: 'c' },
        { text: '+ 4 rows', soft: true },
      ],
      outs: [
        { id: 'a', label: 'Period', value: '8 to 11 Dec', ink: 'time' },
        { id: 'b', label: 'Where the time went', value: 'openui', ink: 'ref' },
        { id: 'c', label: 'Invoice', value: '€2,167.50', ink: 'amount' },
      ],
      note: 'An invoice you can adjust.',
    },
    {
      key: '3',
      showcase: 'airlock',
      name: 'Failing request',
      layout: 'text',
      segs: [
        { text: 'curl ' },
        { text: 'api.acme.dev/v2/invoices', ink: 'ref', tile: 'a' },
        { text: ' ' },
        { text: '', bar: true, ink: 'secret', tile: 'b' },
        { text: ' 401 invalid_token' },
      ],
      outs: [
        { id: 'a', label: 'Endpoint', value: 'v2/invoices', ink: 'ref' },
        { id: 'b', label: 'Token', value: 'stays here', ink: 'secret' },
      ],
      note: 'A token check. The token never leaves this browser.',
    },
  ]
}

const outFor = (id: string) => `.out[data-out="${id}"]`

interface EmptyScreenProps {
  /** 0 = at rest, 1 = ⌘ held, 2 = ⌘V pressed. */
  press: 0 | 1 | 2
  onTry: (spec: ShowcaseSpec) => void
  /** A short message, such as a file that could not be read. */
  toast?: string | null
}

export function EmptyScreen({ press, onTry, toast = null }: EmptyScreenProps) {
  const examples = useMemo(buildExamples, [])
  const [active, setActive] = useState('1')
  const [right, setRight] = useState<HTMLDivElement | null>(null)
  const example = examples.find((e) => e.key === active) ?? examples[0]

  const run = (ex: Example) => {
    const spec = SHOWCASES.find((s) => s.id === ex.showcase)
    if (spec) onTry(spec)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === '1' || e.key === '2' || e.key === '3') setActive(e.key)
      if (e.key === 'Enter' && document.activeElement?.tagName !== 'BUTTON') {
        e.preventDefault()
        run(example)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [example])

  return (
    <main className="page">
      <div className="empty">
        <div className="e-left">
          <div className="herokey" data-press={press} role="img" aria-label="Command V">
            <span className="skirt" />
            <span className="top">
              <span className="fill" />
              <span className="legend">
                <CmdGlyph strokeWidth={2.9} />
                <b>V</b>
              </span>
            </span>
          </div>
          <h1>Paste anything.</h1>
          <p className="lede">Whatever is on your clipboard turns into the tool for it.</p>
          <p className="trust">
            <span className="redact" aria-hidden />
            Passwords and tokens stay in this browser.
          </p>
        </div>

        <div className="e-right fresh born" ref={setRight}>
          <div className="tabs" role="tablist" aria-label="Examples">
            {examples.map((ex) => (
              <button
                key={ex.key}
                type="button"
                role="tab"
                aria-selected={ex.key === active}
                className={cx('try', ex.key === active && 'on')}
                onClick={() => setActive(ex.key)}
              >
                <span className="k">{ex.key}</span>
                {ex.name}
              </button>
            ))}
          </div>

          <div className="ex" key={example.key} role="tabpanel">
            <SourceLine
              view={{ layout: example.layout, segs: example.segs }}
              className="raw"
              attr="data-to"
              baseDelay={0.1}
              step={0.16}
            />
            <div className="outs">
              {example.outs.map((out, i) => (
                <div
                  key={out.id}
                  className="out rise"
                  data-out={out.id}
                  style={{ '--d': `${(0.4 + i * 0.16).toFixed(2)}s` } as CSSProperties}
                >
                  <span className="label">{out.label}</span>
                  <span
                    className={cx('val', out.ink === 'secret' && 'dark')}
                    style={{ '--c': INK_VAR[out.ink], '--d': `${(0.5 + i * 0.16).toFixed(2)}s` } as CSSProperties}
                  >
                    <i className="ink" aria-hidden />
                    {out.value}
                  </span>
                </div>
              ))}
            </div>
            <p className="note rise" style={{ '--d': '0.9s' } as CSSProperties}>
              {example.note}
            </p>
            <div className="actions rise" style={{ '--d': '1s' } as CSSProperties}>
              <button type="button" className="btn" onClick={() => run(example)}>
                Try this one <span className="k">↵</span>
              </button>
            </div>
          </div>

          <Stems root={right} marks=".raw [data-to]" attr="data-to" target={outFor} watch={example.key} drawKey={example.key} baseDelay={0.26} step={0.16} />
        </div>
      </div>
      {toast && (
        <footer className="proof">
          <p className="said" role="status">
            <span className="k" aria-hidden>
              !
            </span>
            {toast}
          </p>
        </footer>
      )}
    </main>
  )
}
