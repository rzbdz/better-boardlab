/**
 * The page's renderer for module views (src/ui/contract.ts). Actions spin and toast, jobs show their lines and progress
 * under their button, `open` operations a dialog, confirmations ask first. A view is a panel.
 */
import { Component, createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ErrorInfo, type ReactNode } from 'react'
import { plain, type Badge, type Element, type Field, type Inline, type ModuleUi, type Operation, type PageState, type Rich, type Values, type View, type ViewContext } from '../../src/ui/contract.ts'
import { stamp } from '../../src/ui/format.ts'
import { TerminalPage, TerminalScreen } from '../../src/ui/terminal.tsx'
import { clearButtonPlaces, isPanel, PanelBoundary, PanelButton, PanelOverlay } from './panel.tsx'
import { HelpButtons } from './help.tsx'
import { Confirm, Icon, refreshNow, useUI } from './kit.tsx'
import { Celebration } from './celebrate.tsx'
import { AppearanceElement } from './appearance.tsx'

/**
 * A module's view that throws says so in its own panel: a market module is replaced without restarting boardd, and one
 * bad view must cost only that panel, never the page around it.
 */
class ViewBoundary extends Component<{ title: string, children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) { return { error } }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error(`视图「${this.props.title}」出错了`, error, info.componentStack) }
  render() {
    if (!this.state.error) return this.props.children
    return <div className="mv-note error view-error"><b>「{this.props.title}」没能画出来</b><p>页面其余部分不受影响。</p><pre>{this.state.error.message}</pre></div>
  }
}

/**
 * The page parts in play (the build's own, then the market's as it imports them). A part that arrives after the page is
 * drawn changes these, so they are a store: the shell subscribes and is redrawn, and a market module's tab and page
 * appear without waiting for the next state read (which may be a minute away). `viewsFor` reads the same list.
 */
const moduleUis = {
  list: [] as ModuleUi[],
  listeners: new Set<() => void>(),
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } },
  snapshot() { return this.list },
}
export function registerModuleUis(uis: ModuleUi[]) {
  if (uis === moduleUis.list) return
  moduleUis.list = uis
  for (const fn of moduleUis.listeners) fn()
}
/** The page parts in play, as the page draws them: a change re-renders whoever asks (the shell draws the module tabs). */
export function useModuleUis(): ModuleUi[] {
  return useSyncExternalStore(moduleUis.subscribe.bind(moduleUis), moduleUis.snapshot.bind(moduleUis))
}
/**
 * The views one module offers for a slot. It is asked with the core state and the module's own part of boardd's state
 * (`api.state()` carries it under the module's id), read through the module's `own`; a module that offers no `own` has
 * none, and no other module's state is ever in front of it.
 */
export function viewsFor(state: PageState, slot: View['slot'], context: ViewContext = {}): View[] {
  return moduleUis.list.filter(ui => state.modules.some(module => module.id === ui.module))
    .flatMap(ui => {
      try {
        const own = ui.own ? ui.own(state) : undefined
        return ui.views(state, { ...context, ...(own ? { own } : {}) })
      } catch { return [] }
    }).filter(view => view.slot === slot)
}

const TAG: Record<Badge['tone'], string> = { neutral: '', ok: 'ok', info: 'info', warn: 'warn', error: 'bad', mine: 'info' }
const badge = (b?: Badge) => b ? <span className={`tag ${TAG[b.tone]}`}>{b.text}</span> : null
function inline(part: Inline, key: number): ReactNode {
  if (typeof part === 'string') return part
  if ('code' in part) return <code key={key} className="mono">{part.code}</code>
  if ('strong' in part) return <b key={key}>{part.strong}</b>
  if ('link' in part) return <a key={key} href={part.href} target="_blank" rel="noreferrer">{part.link}</a>
  if ('muted' in part) return <span key={key} className="sub">{part.muted}</span>
  return <span key={key} className="mono">{stamp(part.time)}</span>
}
export const rich = (value: Rich): ReactNode => Array.isArray(value) ? value.map(inline) : inline(value, 0)

interface Ctx { selections: Record<string, string[]>, setSelection: (id: string, values: string[]) => void, defaults: Record<string, string[]> }

function useOperation(op: Operation, ctx: Ctx, values: () => Values, onDone?: () => void) {
  const ui = useUI()
  const [busy, setBusy] = useState(false)
  const [lines, setLines] = useState<string[]>([])
  const [fraction, setFraction] = useState<number | null>(null)
  const [step, setStep] = useState<string | null>(null)
  // The running job's controller: its 取消 aborts the signal the job was started with (the contract's `signal`). Only a
  // cancellable job offers it, and only a 取消 pressed here is told as one.
  const abort = useRef<AbortController | null>(null)
  const cancelled = useRef<AbortController | null>(null)
  // A line `[n/N] …` says the job is at step n of N (Sink in src/ui/contract.ts).
  const line = (text: string) => {
    const at = /^\[(\d+)\/(\d+)\]/.exec(text)
    if (at && Number(at[2]) > 0) { setStep(`${at[1]}/${at[2]}`); setFraction(Math.min(1, Number(at[1]) / Number(at[2]))) }
    setLines(list => [...list.slice(-200), text])
  }
  const input = () => ({ ...values(), ...Object.fromEntries((op.using ?? []).map(id => [id, ctx.selections[id] ?? ctx.defaults[id] ?? []])) })
  // An operation that rebuilds a panel's session (a debugger's reset) says so in its `extra`: the window covers its
  // content while it runs, so nothing typed lands in the session that is going away.
  const veil = typeof op.extra?.panel === 'string' ? op.extra.panel : null
  const go = async () => {
    if (op.kind === 'open') { ui.layer(close => <><h2>{op.title}</h2><div className="mv layer-body"><OpenBody op={op} ctx={ctx} onDone={close} /></div></>, 'wide'); return }
    setBusy(true)
    if (veil) markPanel(veil, typeof op.extra?.veil === 'string' ? op.extra.veil : `${op.label}…`)
    const controller = new AbortController()
    try {
      let out
      if (op.kind === 'action') out = await op.run(input())
      else { abort.current = controller; setLines([]); setFraction(null); setStep(null); out = await op.start(input(), { line, progress: setFraction }, controller.signal) }
      ui.toast(out.message || `${op.label}：操作成功`); onDone?.()
    } catch (error) {
      if (cancelled.current === controller) ui.toast(`${op.label}：已取消`)
      else ui.fail(`${op.label}失败`, error)
    } finally { if (abort.current === controller) abort.current = null; await refreshNow().catch(() => {}); if (veil) markPanel(veil, null); setBusy(false) }
  }
  const cancel = () => { if (!abort.current) return; cancelled.current = abort.current; abort.current.abort(new Error('已取消')) }
  const trigger = () => op.confirm
    ? ui.layer(close => <Confirm title={op.confirm!.title} ok={op.confirm!.action} danger={op.intent === 'danger'} close={close} onOk={() => void go()}>{plain(op.confirm!.body)}</Confirm>)
    : void go()
  return { trigger, busy, lines, fraction, step, cancel }
}

function OpenBody({ op, ctx, onDone }: { op: Extract<Operation, { kind: 'open' }>, ctx: Ctx, onDone: () => void }) {
  const [body, setBody] = useState<Element[] | null>(op.load ? null : op.body())
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    if (op.load) void op.load().then(next => { if (live) setBody(next) }, reason => { if (live) setError((reason as Error).message) })
    return () => { live = false }
  }, [op])
  if (error) return <p className="error">{error}</p>
  return body ? <Elements body={body} ctx={ctx} onDone={onDone} /> : <p className="sub">正在更新选项…</p>
}

function OpButton({ op, ctx, values = () => ({}), onDone }: { op: Operation, ctx: Ctx, values?: () => Values, onDone?: () => void }) {
  const run = useOperation(op, ctx, values, onDone)
  return (
    <>
      <button className={`pill sm${op.intent === 'primary' ? ' dark' : op.intent === 'danger' ? ' danger-o' : ''}`} disabled={!!op.blocked || run.busy} title={op.blocked} onClick={run.trigger}>{run.busy && <span className="spin" />}{op.label}</button>
      {op.kind === 'job' && op.cancellable && run.busy && <button className="pill sm" onClick={run.cancel}><Icon name="x" />取消</button>}
      {op.kind === 'job' && (run.busy || run.lines.length > 0) && (
        <div className="mv-run">
          {run.step && <span className="sub small">步骤 {run.step}</span>}
          {run.fraction !== null && <div className="mv-progress"><i style={{ width: `${Math.round(run.fraction * 100)}%` }} /></div>}
          <pre className="mv-pre">{run.lines.slice(-30).join('\n')}</pre>
        </div>
      )}
    </>
  )
}

const initial = (fields: Field[]): Values => Object.fromEntries(fields.map(f => [f.id, f.kind === 'secret' ? '' : f.kind === 'switch' ? !!f.initial : f.kind === 'choice' ? f.initial ?? f.options[0]?.value ?? '' : f.initial ?? '']))

function FieldInput({ field, values, set }: { field: Field, values: Values, set: (id: string, value: Values[string]) => void }) {
  const value = values[field.id]
  const label = field.doc ? <span className="field-label">{field.label}<HelpButtons view={{ title: field.label, help: field.doc }} ai={false} /></span> : field.label
  const wrap = (control: ReactNode, wide = false) => <label className={`field${wide ? ' wide' : ''}`}>{label}{control}{'help' in field && field.help && <span className="sub small field-help">{rich(field.help)}</span>}</label>
  switch (field.kind) {
    case 'switch': return <div className="toggle wide"><span>{field.label}</span><button type="button" className={`sw${value ? ' on' : ''}`} aria-label={field.label} onClick={() => set(field.id, !value)} /></div>
    case 'choice': return wrap(<select className="select" value={String(value ?? '')} onChange={e => set(field.id, e.target.value)}>{field.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>)
    case 'code': return wrap(<textarea className="textarea" rows={field.rows ?? 4} spellCheck={false} required={field.required} placeholder={field.placeholder} value={String(value ?? '')} onChange={e => set(field.id, e.target.value)} />, true)
    case 'number': return wrap(<input className="input" type="number" min={field.min} max={field.max} required={field.required} disabled={field.disabled} value={value === undefined ? '' : String(value)} onChange={e => set(field.id, e.target.value)} />)
    case 'secret': return wrap(<input className="input" type="password" autoComplete="off" placeholder={field.placeholder} value={String(value ?? '')} onChange={e => set(field.id, e.target.value)} />)
    default: return wrap(<input className="input" required={field.required} disabled={field.disabled} pattern={field.pattern} placeholder={field.placeholder} value={String(value ?? '')} onChange={e => set(field.id, e.target.value)} />, field.wide)
  }
}

function Form({ element, ctx, onDone }: { element: Extract<Element, { kind: 'form' }>, ctx: Ctx, onDone?: () => void }) {
  const [values, setValues] = useState<Values>(() => initial(element.fields))
  const set = (id: string, value: Values[string]) => setValues(current => ({ ...current, [id]: value }))
  const submit = useOperation(element.submit, ctx, () => values, () => { setValues(initial(element.fields)); onDone?.() })
  return (
    <form className="form" onSubmit={e => { e.preventDefault(); submit.trigger() }}>
      {element.fields.map(f => <FieldInput key={f.id} field={f} values={values} set={set} />)}
      <div className="row-acts">
        <button className="pill sm dark" type="submit" disabled={submit.busy || !!element.submit.blocked}>{submit.busy && <span className="spin" />}{element.submitLabel}</button>
        {element.secondary?.map(op => <OpButton key={op.id} op={op} ctx={ctx} values={() => values} />)}
        {element.note && <span className="sub small">{rich(element.note)}</span>}
      </div>
    </form>
  )
}

function Details({ element, ctx }: { element: Extract<Element, { kind: 'details' }>, ctx: Ctx }) {
  const [body, setBody] = useState<Element[] | null>(null)
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button className="sub small detail-toggle" onClick={async () => { setOpen(!open); if (!body) setBody(await element.load()) }}>
        <Icon name="chev" className={open ? 'rot' : ''} />{rich(element.summary)}
      </button>
      {open && body && <div className="details-body"><Elements body={body} ctx={ctx} /></div>}
    </div>
  )
}

function Live({ element }: { element: Extract<Element, { kind: 'live' }> }) {
  const [lines, setLines] = useState<string[]>([])
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => element.stream.open({ line: text => setLines(list => [...list.slice(-800), text]) }), [element.stream.id])
  useEffect(() => { box.current?.scrollTo?.({ top: box.current.scrollHeight }) }, [lines])
  return <pre ref={box} className={`mv-pre${element.height === 'large' ? ' large' : ''}`}>{lines.join('\n')}</pre>
}

/**
 * "boardlab 0.5.2rc4（…）": clicking the version three times brings back the celebration for this release — the same card an
 * update shows, with the version, revision and notes boardd carries (`api/system/version`, the tarball's changelog), not
 * a text of its own. Anywhere else the text is drawn as it is.
 */
function VersionText({ text, tone }: { text: Rich, tone?: string }) {
  const ui = useUI()
  const seen = useRef(0), last = useRef(0)
  const body = tone && tone !== 'neutral' ? <div className={`mv-note ${tone === 'error' ? 'error' : tone === 'warn' ? 'warn' : ''}`}>{rich(text)}</div> : <p className="mv-text">{rich(text)}</p>
  const parts = typeof text === 'string' ? text.match(/^(boardlab\s+)([^\s（(]+)(.*)$/s) : null
  if (!parts) return body
  const celebrate = async () => {
    try {
      const answer = await fetch('api/system/version')
      if (!answer.ok) return
      const v = await answer.json() as { version?: string, revision?: string, notes?: string | null }
      if (!v?.version || !v.revision) return
      ui.celebrate(<Celebration version={v.version} revision={v.revision} notes={v.notes} close={() => ui.stopCelebrating()} />)
    } catch { /* boardd did not say: the version text stays, and nothing is shown in its place */ }
  }
  return <p className="mv-text">{parts[1]}<button type='button' className='version-tag' title='点三下' onClick={() => {
    const now = Date.now()
    if (now - last.current > 1200) seen.current = 0
    last.current = now
    if (++seen.current < 3) return
    seen.current = 0
    void celebrate()
  }}>{parts[2]}</button>{parts[3]}</p>
}

function One({ element, ctx, onDone }: { element: Element, ctx: Ctx, onDone?: () => void }): ReactNode {
  switch (element.kind) {
    case 'text': return <VersionText text={element.text} tone={element.tone} />
    case 'facts': return <dl className="mv-facts">{element.items.map(item => <div key={item.label}><dt>{item.label}</dt><dd>{rich(item.value)}</dd></div>)}</dl>
    case 'form': return <Form element={element} ctx={ctx} onDone={onDone} />
    case 'actions': return <div className="acts first">{element.actions.map(op => <OpButton key={op.id} op={op} ctx={ctx} onDone={onDone} />)}</div>
    case 'list': return element.items.length ? (
      <div className="mv-list">{element.items.map(item => (
        <div key={item.key}>
          {item.tag && <span className="tag">{item.tag}</span>}
          <div className="mv-li-text"><div className="mv-li-title">{rich(item.title)}</div>{item.description && <div className="mv-li-desc">{rich(item.description)}</div>}</div>
          {badge(item.status)}{item.actions?.map(op => <OpButton key={op.id} op={op} ctx={ctx} />)}
        </div>
      ))}</div>
    ) : element.empty ? <p className="mv-text">{rich(element.empty)}</p> : null
    case 'table': return element.rows.length ? (
      <div style={{ overflow: 'auto' }}><table className="mv-table">
        <thead><tr>{element.columns.map(c => <th key={c.key}>{c.title}</th>)}{element.rows.some(r => r.actions?.length) && <th />}</tr></thead>
        <tbody>{element.rows.map(row => <tr key={row.key} className={row.tone === 'warn' ? 'warn-t' : row.tone === 'error' ? 'bad-t' : undefined}>
          {element.columns.map(c => <td key={c.key}>{rich(row.cells[c.key] ?? '')}</td>)}
          {row.actions?.length ? <td style={{ textAlign: 'right' }}>{row.actions.map(op => <OpButton key={op.id} op={op} ctx={ctx} />)}</td> : null}
        </tr>)}</tbody>
      </table></div>
    ) : element.empty ? <p className="mv-text">{rich(element.empty)}</p> : null
    case 'select-many': {
      // A selection nobody touched is the element's own initial list: the operation must send that, not nothing.
      ctx.defaults[element.id] = element.initial
      const chosen = ctx.selections[element.id] ?? element.initial
      return (
        <fieldset className="mv-fieldset" disabled={element.disabled}>
          <legend className="sub small legend">{element.label}</legend>
          <div className="mv-pick">{element.options.map(option => (
            <label key={option.value} className={chosen.includes(option.value) ? 'on' : ''}>
              <input type="checkbox" checked={chosen.includes(option.value)} onChange={e => ctx.setSelection(element.id, e.target.checked ? [...chosen, option.value] : chosen.filter(v => v !== option.value))} />
              {option.label}{option.note && <span className="sub">{option.note}</span>}
            </label>
          ))}</div>
        </fieldset>
      )
    }
    case 'timeline': return <ol className="mv-timeline">{element.items.map(item => (
      <li key={item.key} className={item.tone === 'error' ? 'error' : item.tone === 'warn' ? 'warn' : ''}><span className="mono faint tl-at">{item.at ? stamp(item.at, false) : ''}</span>{item.tag && <span className="tag tl-tag">{item.tag}</span>}{rich(item.text)}</li>
    ))}</ol>
    case 'progress': return <div style={{ display: 'grid', gap: 5 }}><span className="sub small">{rich(element.label)}</span>{element.fraction != null && <div className="mv-progress"><i style={{ width: `${Math.round(element.fraction * 100)}%` }} /></div>}</div>
    case 'live': return <Live element={element} />
    case 'details': return <Details element={element} ctx={ctx} />
    case 'group': return element.layout === 'columns'
      ? <div className="mv-cols"><Elements body={element.body} ctx={ctx} onDone={onDone} /></div>
      : <div className="mv-group">{element.title && <div className="mv-title">{element.title}{badge(element.status)}{element.help && <HelpButtons view={{ title: element.title, help: element.help }} ai={false} />}</div>}<Elements body={element.body} ctx={ctx} onDone={onDone} /></div>
    case 'custom':
      if (element.type === 'terminal.page') return <TerminalWithToasts api={String((element.data as { api?: string }).api ?? 'api/terminals')} />
      // The modern module's 外观 controls: this page knows the element and draws it in place of its fallback.
      if (element.type === 'modern.appearance') return <AppearanceElement data={element.data} />
      // A module's floating panel is a page-level thing, not an element of a board's panel: a body that happens to be
      // rendered here only registers it, and the page draws it once, in <PanelLayer /> (see main.tsx).
      if (isPanel(element)) return <PanelSlot element={element} />
      return <Elements body={element.fallback} ctx={ctx} onDone={onDone} />
  }
}

export function Elements({ body, ctx, onDone }: { body: Element[], ctx: Ctx, onDone?: () => void }) {
  return <>{body.map((element, index) => <One key={index} element={element} ctx={ctx} onDone={onDone} />)}</>
}

/**
 * The panels modules ask the page for: a `custom('<module>.panel')` element registers one while it renders, wherever it
 * rendered, and the page draws the button and window itself (see `PanelLayer`) — a debugger is a resource over the page,
 * not a part of the board panel it was declared in.
 */
export interface PanelSpec {
  type: string
  title: string
  icon: string
  /** The board whose page it was declared on, if any: the window offers to attach to it, and follows the page. */
  board?: string
  /** A terminal at an api path (a debugger's shell): the window draws it as its own "shell" tab. */
  terminal?: { api: string, id: string }
  /** What the module's own tab is called (`管理` when unset). */
  tabTitle?: string
  /** The module's content for the window, kept here (not only in the element) so the panel layer draws it where it is. */
  fallback: Element[]
  /** Elements the window shows in its title bar (`data.toolbar`): the module's own buttons, drawn the usual way. */
  toolbar?: Element[]
}
const panelStore = {
  specs: new Map<string, PanelSpec>(),
  /**
   * What the layer draws: a copy replaced on every change. `useSyncExternalStore` re-renders only when the snapshot it
   * is handed is a new value, so handing back the live map would leave an open window showing the module's first
   * answer for ever — the debugger read that arrives a moment after the window opened would never be seen.
   */
  view: new Map<string, PanelSpec>(),
  listeners: new Set<() => void>(),
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } },
  snapshot() { return this.view },
  changed() { this.view = new Map(this.specs); for (const fn of this.listeners) fn() },
  put(spec: PanelSpec) { this.specs.set(spec.type, spec); this.changed() },
  drop(type: string) { if (this.specs.delete(type)) this.changed() },
}
/** A panel element, rendered by a module view: invisible where it stands; the page's panel layer draws it. */
function PanelSlot({ element }: { element: Extract<Element, { kind: 'custom' }> }) {
  const data = (element.data ?? {}) as { title?: string, icon?: string, board?: string, tabTitle?: string, terminal?: { api: string, id: string }, toolbar?: Element[] }
  const title = data.title ?? '面板'
  const icon = data.icon ?? 'plug'
  // The fallback is the module's content and changes with the module's data (a debugger that was just read): the window
  // has to draw the new one. It is a fresh array on every draw, so this effect runs with each of the page's renders.
  useEffect(() => {
    panelStore.put({ type: element.type, title, icon, board: data.board, tabTitle: data.tabTitle, terminal: data.terminal, toolbar: Array.isArray(data.toolbar) ? data.toolbar : undefined, fallback: element.fallback })
    return () => panelStore.drop(element.type)
  }, [element.type, title, icon, data.board, data.tabTitle, data.terminal?.api, data.terminal?.id, element.fallback])
  return null
}
/**
 * The views a module asks the page to float (`view.floating`): their panel elements register with the panel layer, and
 * the layer draws the button and window. A floating view is a board's: it shows only while a board's own page is open,
 * with that board passed to it, so a debugger's plug is on the bench's page and nowhere else. A
 * frontend that does not float views draws the body as an ordinary page view instead.
 */
export function FloatingViews({ state, board }: { state: PageState, board?: string }) {
  // No board page is open: nothing floats. (The views are kept out of the layer entirely, not drawn hidden, so a
  // window left open on a board's page closes when the person leaves that page.)
  if (!board) return null
  const ctx = { selections: {}, setSelection: () => {}, defaults: {} }
  return <div hidden>{viewsFor(state, 'page', { board }).filter(view => view.floating).map(view => <Elements key={view.id} body={view.body} ctx={ctx} />)}</div>
}

/** The page's panel buttons and windows, once, over everything (`main.tsx` renders it inside the shell). */
export function PanelLayer() {
  const specs = useSyncExternalStore(panelStore.subscribe.bind(panelStore), panelStore.snapshot.bind(panelStore))
  // The layer is the page's: when it goes (a test's page is thrown away, the whole app unmounts), the buttons' places
  // go with it, so the next page's first panel is arranged from its own corner rather than where the last one's sat.
  useEffect(() => () => clearButtonPlaces(), [])
  return (
    <div className="panel-stack">
      {[...specs.values()].map(spec => <PanelWindow key={spec.type} spec={spec} />)}
    </div>
  )
}

/**
 * What each panel's window is in the middle of, by panel type, while a module's own action that rebuilds it (a
 * debugger's reset) runs: the window covers its content with a progress veil, because what is inside is about to be
 * replaced underneath the person — typing into it, or reading a screen that is going away, is never what they want.
 */
const panelWork = { marks: new Map<string, string>(), mark: new Map<string, string>(), listeners: new Set<() => void>() }
export function markPanel(type: string, what: string | null) {
  if (what) panelWork.marks.set(type, what); else panelWork.marks.delete(type)
  // A copy, as the panel layer keeps one: `useSyncExternalStore` re-renders only when the snapshot is a new value, and
  // handing back the live map would leave the veil up (or down) until some unrelated render came along.
  panelWork.mark = new Map(panelWork.marks)
  for (const fn of panelWork.listeners) fn()
}
function usePanelWork(type: string): string | undefined {
  const map = useSyncExternalStore(
    listener => { panelWork.listeners.add(listener); return () => { panelWork.listeners.delete(listener) } },
    () => panelWork.mark,
  )
  return map.get(type)
}
/**
 * A panel's window: the module's content, and — when the module has a live one — its terminal, as the window's own
 * tabs ("content" and "shell"), each filling the window. A module that names tabs (`data.tabs`) gets exactly those.
 */
/** The veil over a window whose session is being rebuilt: a spinner, what is happening, and no input reaches below. */
function PanelVeil({ text }: { text: string }) {
  return (
    <div className="float-veil" role="status" aria-live="polite">
      <span className="spin" />
      <span>{text}</span>
      <span className="sub small">重建好以后窗口会自己刷新，稍等</span>
    </div>
  )
}

function PanelWindow({ spec }: { spec: PanelSpec }) {
  const [open, setOpen] = useState(false)
  const working = usePanelWork(spec.type)
  const ui = useUI()
  const tabs = spec.terminal ? [{ id: 'main', label: spec.tabTitle ?? '管理' }, { id: 'shell', label: 'Shell' }] : [{ id: 'main', label: spec.tabTitle ?? '管理' }]
  // With a shell running, the window opens on it: that is what the person came for once the probe is attached. The
  // choice is sticky — a window that gains its shell later (the probe was just marked attached) is taken to it too,
  // unless the person has picked a tab themselves in this window.
  const chosen = useRef(false)
  const [tab, setTab] = useState(spec.terminal ? 'shell' : 'main')
  useEffect(() => { if (!tabs.some(item => item.id === tab)) setTab('main') }, [tabs.length])
  useEffect(() => { if (spec.terminal && !chosen.current) setTab('shell') }, [!!spec.terminal])
  // Both panels stay mounted, the hidden one only hidden: switching tabs must not tear down the xterm and its stream,
  // which would reconnect and redraw the whole screen (the "wait a moment on every tab change" problem). It also keeps
  // A debugger's output flowing into a shell that is not on screen, so coming back shows what happened meanwhile.
  // Over both panes, and positioned in the window (the window is the nearest positioned ancestor), so a rebuild covers
  // the whole content — the shell tab too, since that is the session being rebuilt.
  const body = <>
    {tabs.length > 1 && <div className="float-tabs">{tabs.map(item => <button key={item.id} className={`tab${tab === item.id ? ' on' : ''}`} onClick={() => { chosen.current = true; setTab(item.id) }}>{item.label}</button>)}</div>}
    <div className="float-pane" hidden={tab !== 'main'}><Elements body={spec.fallback} ctx={{ selections: {}, setSelection: () => {}, defaults: {} }} /></div>
    {spec.terminal && <div className="float-pane float-shell" hidden={tab !== 'shell'}><TerminalScreen palette="debug" base={spec.terminal.api} terminal={{ id: spec.terminal.id, name: spec.title, session: '', createdAt: '', createdBy: '', alive: true, viewers: 0 }} onStatus={() => {}} /><div className="float-shell-cover" /></div>}
  </>
  return <PanelOverlay
    id={spec.type}
    title={spec.title}
    open={open}
    wide={!!spec.terminal}
    bodyClass={tab === 'shell' && spec.terminal ? 'shell-only' : undefined}
    button={<PanelButton type={spec.type} open={open} onClick={() => setOpen(value => !value)} label={spec.title} icon={spec.icon} />}
    tools={spec.toolbar?.length ? <Elements body={spec.toolbar} ctx={{ selections: {}, setSelection: () => {}, defaults: {} }} /> : undefined}
    body={<PanelBoundary title={spec.title}>{body}</PanelBoundary>}
    veil={working ? <PanelVeil text={working} /> : undefined}
    onClose={() => setOpen(false)}
  />
}

function TerminalWithToasts({ api }: { api: string }) {
  const ui = useUI()
  return <TerminalPage base={api} onError={(title, error) => ui.fail(title, error)} />
}

/**
 * A module's page (a `page` view). One that draws itself (the terminal's custom element) fills the window; any other is
 * a page like the others: a title, then its body in a panel.
 */
export function ViewPage({ view }: { view: View }) {
  const [selections, setSelections] = useState<Record<string, string[]>>({})
  const defaults = useRef<Record<string, string[]>>({}).current
  const ctx: Ctx = { selections, setSelection: (id, values) => setSelections(current => ({ ...current, [id]: values })), defaults }
  if (view.body.some(element => element.kind === 'custom')) return <div className="module-page"><Elements body={view.body} ctx={ctx} /></div>
  return (
    <div className="page">
      <section className="hero"><h1>{view.title ?? view.id}</h1></section>
      <section className="panel"><Elements body={view.body} ctx={ctx} /></section>
    </div>
  )
}

/** A module's view as a panel. */
export function ViewPanel({ view }: { view: View }) {
  const [selections, setSelections] = useState<Record<string, string[]>>({})
  const defaults = useRef<Record<string, string[]>>({}).current
  const ctx: Ctx = { selections, setSelection: (id, values) => setSelections(current => ({ ...current, [id]: values })), defaults }
  return (
    <section className="panel">
      {view.title && <h2>{view.title}{badge(view.status)}<HelpButtons view={view} /></h2>}
      <div className="mv"><ViewBoundary title={view.title ?? view.id}><Elements body={view.body} ctx={ctx} /></ViewBoundary></div>
    </section>
  )
}
