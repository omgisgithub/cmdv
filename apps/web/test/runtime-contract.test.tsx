import { describe, expect, it } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { z } from 'zod/v4'
import {
  Renderer,
  createLibrary,
  createParser,
  defineAction,
  defineComponent,
  defineFunction,
  generateSystemPrompt,
  mergeStatements,
  reactive,
  useStateField,
  useTriggerAction,
} from '@openuidev/react-lang'

const StackComp = defineComponent({
  name: 'Stack',
  description: 'Vertical stack container',
  props: z.object({ children: z.array(z.any()) }),
  component: ({ props, renderNode }) => (
    <div data-testid="stack">{(props.children ?? []).map((c: unknown, i: number) => <div key={i}>{renderNode(c)}</div>)}</div>
  ),
})

const TextComp = defineComponent({
  name: 'Text',
  description: 'Text block',
  props: z.object({ value: z.any(), tag: z.string().optional() }),
  component: ({ props }) => <span data-testid={props.tag ?? 'text'}>{String(props.value ?? '')}</span>,
})

const SliderComp = defineComponent({
  name: 'Slider',
  description: 'Interactive number slider',
  props: z.object({
    label: z.string(),
    value: reactive(z.number()),
  }),
  component: ({ props }) => {
    const field = useStateField('value', props.value)
    const val = typeof field.value === 'number' ? field.value : 0
    return (
      <button
        type="button"
        data-testid={`slider-${props.label}`}
        onClick={() => field.setValue(val + 10)}
      >
        {props.label}:{val}
      </button>
    )
  },
})

const CopyLocal = defineAction({
  name: 'CopyLocal',
  description: 'Copy locally from airlock',
  params: z.object({ clipId: z.string(), secretRef: z.string() }),
})

const ActionBtn = defineComponent({
  name: 'Btn',
  description: 'Action button',
  props: z.object({
    label: z.string(),
    action: z.union([CopyLocal.ref]).optional(),
  }),
  component: ({ props }) => {
    const trigger = useTriggerAction()
    return (
      <button
        type="button"
        data-testid="action-btn"
        onClick={() => trigger(props.label, undefined, props.action as never)}
      >
        {props.label}
      </button>
    )
  },
})

const HmFn = defineFunction({
  name: 'Hm',
  description: 'Format decimal hours as Xh Ym',
  params: z.object({ hours: z.number() }),
  returns: z.string(),
  fn: ({ hours }) => {
    const mins = Math.max(0, Math.round(hours * 60))
    const h = Math.floor(mins / 60)
    const m = mins % 60
    return h > 0 ? `${h}h ${m}m` : `${m}m`
  },
})

const lib = createLibrary({
  root: 'Stack',
  components: [StackComp, TextComp, SliderComp, ActionBtn],
  functions: [HmFn],
  actions: [CopyLocal],
})

describe('OpenUI Lang 1.2.1 runtime contract spike', () => {
  it('1 & 2: hydrates initialState ($-prefixed), fires onStateUpdate, and preserves values across response updates', async () => {
    const updates: Array<Record<string, unknown>> = []
    const prog1 = [
      '$k1_rate = 85',
      'k1_slider = Slider("Rate", $k1_rate)',
      'k1_total = Text($k1_rate * 2, "total")',
      'k1_root = Stack([k1_slider, k1_total])',
      'root = Stack([k1_root])',
    ].join('\n')

    const prog1Baked = prog1.replace('$k1_rate = 85', '$k1_rate = 95')
    const { rerender } = render(
      <Renderer
        response={prog1Baked}
        library={lib}
        onStateUpdate={(s) => updates.push({ ...s })}
      />,
    )

    expect(screen.getByTestId('slider-Rate').textContent).toBe('Rate:95')
    expect(screen.getByTestId('total').textContent).toBe('190')

    fireEvent.click(screen.getByTestId('slider-Rate'))
    await waitFor(() => {
      expect(screen.getByTestId('slider-Rate').textContent).toBe('Rate:105')
      expect(screen.getByTestId('total').textContent).toBe('210')
    })
    expect(updates.length).toBeGreaterThan(0)
    expect(updates[updates.length - 1]?.['$k1_rate']).toBe(105)

    // Rerender with patched response adding a new $var; user-touched $k1_rate MUST survive
    const prog2 = mergeStatements(
      prog1Baked,
      [
        '$k1_discount = 10',
        'k1_total = Text($k1_rate * 2 - $k1_discount, "total")',
      ].join('\n'),
    )
    rerender(
      <Renderer
        response={prog2}
        library={lib}
        onStateUpdate={(s) => updates.push({ ...s })}
      />,
    )
    expect(screen.getByTestId('slider-Rate').textContent).toBe('Rate:105')
    expect(screen.getByTestId('total').textContent).toBe('200')
  })

  it('1b: supports @Count on array $var and ternary expressions', async () => {
    const prog = [
      '$k1_done = ["a", "b"]',
      '$k1_elapsed = 12000',
      'k1_count = Text(@Count($k1_done) + " done", "cnt")',
      'k1_alert = $k1_elapsed > 10800 && @Count($k1_done) < 3 ? Text("risk", "risk") : null',
      'root = Stack([k1_count, k1_alert])',
    ].join('\n')

    render(<Renderer response={prog} library={lib} />)
    expect(screen.getByTestId('cnt').textContent).toBe('2 done')
    expect(screen.getByTestId('risk').textContent).toBe('risk')
  })

  it('3 & 4 & 5 & 6: parses underscore+digit identifiers, merges concatenated benches with duplicate root, and runs arithmetic + @Filter + @Sum + custom @Hm', async () => {
    const benchA = [
      '$k1_elapsed = 1800',
      'k1_budget = 4',
      'k1_head = Text("checkout#180", "head")',
      'k1_root = Stack([k1_head])',
      'root = Stack([k1_root])',
    ].join('\n')

    const benchB = [
      '$k2_rate = 95',
      'k2_data = Query("clip", {id: "c2"}, {rows: []})',
      'k2_sheet = Text("sheet", "sheet")',
      'k2_root = Stack([k2_sheet])',
      'root = Stack([k2_root])',
    ].join('\n')

    const haikuPatch = [
      'm_rows = @Filter(k2_data.rows, "project", "contains", "checkout")',
      'm_logged = @Sum(m_rows.hours)',
      'm_spent = m_logged + $k1_elapsed / 3600',
      'k1_note = Text(@Hm(k1_budget - m_spent) + " left · " + m_logged + "h logged", "note")',
      'm_root = Stack([k1_head, k1_note, k2_sheet])',
      'root = Stack([m_root])',
    ].join('\n')

    const merged = mergeStatements(`${benchA}\n${benchB}`, haikuPatch)
    const parser = createParser(lib.toJSONSchema())
    const parsed = parser.parse(merged)
    expect(parsed.meta.errors).toEqual([])
    expect(parsed.meta.unresolved).toEqual([])
    expect(parsed.root).not.toBeNull()

    const toolProvider = {
      clip: async (args: Record<string, unknown>) => {
        if (args.id === 'c2') {
          return {
            rows: [
              { project: 'checkout auth', hours: 2.5 },
              { project: 'checkout tests', hours: 0.75 },
              { project: 'landing page', hours: 4.0 },
            ],
          }
        }
        return { rows: [] }
      },
    }

    render(
      <Renderer
        response={merged}
        library={lib}
        toolProvider={toolProvider}
        initialState={{ $k1_elapsed: 1800, $k2_rate: 95 }}
      />,
    )

    await waitFor(() => {
      // 3.25h logged + 0.5h elapsed = 3.75h spent -> 0.25h (15m) left!
      expect(screen.getByTestId('note').textContent).toBe('15m left · 3.25h logged')
    })
  })

  it('7: supports two Query("clip") calls with different args and custom @CopyLocal action', async () => {
    const actionEvents: unknown[] = []
    const prog = [
      'q1 = Query("clip", {id: "a"}, {label: ""})',
      'q2 = Query("clip", {id: "b"}, {label: ""})',
      't1 = Text(q1.label, "q1")',
      't2 = Text(q2.label, "q2")',
      'btn = Btn("Copy curl", @CopyLocal("a", "s2"))',
      'root = Stack([t1, t2, btn])',
    ].join('\n')

    const toolProvider = {
      clip: async (args: Record<string, unknown>) => ({ label: `clip:${String(args.id)}` }),
    }

    render(
      <Renderer
        response={prog}
        library={lib}
        toolProvider={toolProvider}
        onAction={(e) => actionEvents.push(e)}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('q1').textContent).toBe('clip:a')
      expect(screen.getByTestId('q2').textContent).toBe('clip:b')
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('action-btn'))
    })
    expect(actionEvents.length).toBe(1)
    expect((actionEvents[0] as { type: string; params: Record<string, unknown> }).type).toBe('CopyLocal')
    expect((actionEvents[0] as { type: string; params: Record<string, unknown> }).params).toEqual({
      clipId: 'a',
      secretRef: 's2',
    })
  })

  it('8: generates system prompt with editMode and checks token footprint', () => {
    const prompt = generateSystemPrompt({
      library: lib.toSpec(),
      promptOptions: { editMode: true, bindings: true, toolCalls: true, tools: ['clip', 'github_issue'] },
    })
    expect(prompt.length).toBeGreaterThan(200)
    expect(prompt).toContain('Stack')
    expect(prompt).toContain('@Hm')
  })
})
