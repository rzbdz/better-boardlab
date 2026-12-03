/**
 * The module-facing UI layer: what a module offers the people using a boardlab page, as an in-process BFF ("backend
 * for frontend"). A module never draws anything. It hands the page *views*: named regions (a settings section, a way
 * to scan, a result, a history) made of a small set of abstract elements, with *operations* the page can call: quick
 * actions, long-running jobs that report progress and finish with a result, and live streams. A frontend (a whole page
 * with its own look) renders the elements its way and calls the operations; it knows nothing of the module's API
 * paths, and the module nothing of the frontend.
 *
 *   module  --views(state)-->  View[] of Element trees     (what to show, recomputed from the page state)
 *   page    --op.run(input)-->  Promise<Outcome>            (quick action: done, a message, maybe data)
 *   page    --op.start(input, sink)-->                      (job: progress lines and a fraction, then a result)
 *   page    --stream.open(sink)-->  stop()                  (live data: lines or values as they come)
 *
 * Frontends map each element kind to their components. Beyond the common kinds, a module can hand any frontend
 * something of its own (`custom` elements, `extra` on views and operations): a frontend that knows the module may
 * render it specially; every other one renders the common `fallback` the module gives with it.
 */
import type { History, PageState as BasePageState } from './api.ts'

/**
 * A module's own state, as its views read it: that module's part of what boardd reported, under the names the module
 * chose (`lab.addState` on the server side) and read by its `own` (see `ModuleUi`). The page keeps it apart from the
 * core state (`PageState`), so a frontend never reads a field of a module it does not know.
 */
export type ModuleState = Record<string, unknown>

// ---------- where a view goes ----------

/** The page regions a module can fill. A frontend puts each where it fits its layout. */
export type Slot =
  | 'settings'      // a section of the settings page
  | 'scan'          // a way to find boards, on the scan page
  | 'scan-result'   // what the latest finding run found, beside the ways to scan
  | 'history'       // a section of the history page
  | 'board'         // extra lines on every board's card, given the board (`views(state, { board })`)
  | 'board-meta'    // what a frontend's board card says around the board (its empty slots, what a slot can do)
  | 'page'          // a page of its own, beside boards, discover, history and settings (its `title` names the tab)

/**
 * What the page knows when it asks: the state, and for `board` views the board in question. `own` is the module's own
 * part of boardd's state, read once when the module's views are computed (`ModuleUi.own`), under the names that
 * module chose: a view of one module never sees another's fields.
 */
export interface ViewContext { board?: string, own?: ModuleState }

/** One region a module fills. */
export interface View {
  /** Stable within the module (`ha`, `scan`): frontends keep UI state (an open panel, a form) by it. */
  id: string
  slot: Slot
  title?: string
  /** A badge beside the title: how this part stands. */
  status?: Badge
  body: Element[]
  /**
   * A help page about this part, by name: `docs/help/<name>.md` shipped with the distribution (`api/docs/<name>`), or a
   * page a market module brings, which answers to `<module>/<name>`. Frontends offer it beside the title.
   */
  help?: string
  /** What an AI assistant needs to help someone set this part up (see Hint). */
  hint?: Hint
  /**
   * For a settings view: where it belongs in the list — a lower number first — and, with it, one line on what setting
   * this part up is for (a frontend may lead someone through it). A module names its own place (setting a lab up
   * starts with its hosts, say) so that a frontend never has to know which module a section comes from.
   */
  order?: number
  summary?: string
  /**
   * Whether what this view sets up is done, for the steps a frontend leads someone through (`order`). A module says
   * so itself: `status` is how it stands (a badge may be `warn` for something installed but needing attention), and
   * only the module knows whether that is finished. A frontend reads this and never guesses it from the tone.
   */
  done?: boolean
  /**
   * A view that is a resource over the page rather than a tab of its own (a bench tool, a debugger): a frontend that
   * can float it draws it as a window, one that cannot draws it as an ordinary tab. When it floats is the frontend's
   * to choose: modern draws it while the thing it belongs to is in view (a `board` view's window is drawn on that
   * board's page only), so a floating view that is not a board's is not reachable there. Off unless set.
   */
  floating?: boolean
  /** Anything else this module wants a frontend that knows it to have (see Extra). */
  extra?: Extra
}

/**
 * For a prompt a person copies into an AI assistant to get help with a part of the page: the part's help page (the
 * view's `help`) and these, with where boardd is (see help.ts). Nothing secret goes in.
 */
export interface Hint {
  /** The `boardlab` CLI commands that do what this part does. */
  commands?: string[]
  /** How this part is set up now, as text (YAML, a list): nothing secret. */
  context?: () => string | Promise<string>
  /** What the assistant should produce in the end: `the YAML of a build server`, `the commands to run`. */
  produce?: string
}

/**
 * A module's own data or behaviour for frontends that choose to adapt to it: arbitrary values and callbacks under
 * names the module documents (`{ "local.slots": {...}, "local.onHover": (slot) => ... }`). Frontends that do not know a
 * name ignore it. Namespaced by the module's id, so two modules never collide.
 */
export type Extra = Record<string, unknown>

// ---------- elements ----------

export type Tone = 'neutral' | 'ok' | 'info' | 'warn' | 'error' | 'mine'
export interface Badge { tone: Tone, text: string }

/** Text with a little structure: plain, code, a link, emphasis. Frontends keep it readable at any width. */
export type Inline = string | { code: string } | { strong: string } | { link: string, href: string } | { muted: string } | { time: string }
export type Rich = Inline | Inline[]

export type Element =
  /** A paragraph. `tone` other than neutral reads as a notice (warn: something to fix; error: it failed). */
  | { kind: 'text', text: Rich, tone?: Tone }
  /** Facts as label/value pairs (a summary of the thing). */
  | { kind: 'facts', items: Array<{ label: string, value: Rich, tone?: Tone }> }
  /** A form; `submit` runs with the field values. Fields keep the values the user typed until it succeeds. */
  | { kind: 'form', fields: Field[], submit: Operation, submitLabel: string, secondary?: Operation[], note?: Rich }
  /** Buttons on their own row. */
  | { kind: 'actions', actions: Operation[] }
  /** A list of things, each with its own actions. */
  | { kind: 'list', items: ListItem[], empty?: Rich }
  /** A table: columns and rows of rich cells. */
  | { kind: 'table', columns: Array<{ key: string, title: string, width?: 'narrow' | 'wide' }>, rows: Array<{ key: string, cells: Record<string, Rich>, tone?: Tone, actions?: Operation[] }>, empty?: Rich }
  /** Several choices at once, from a fixed set (which slots to scan). Its value goes with the operations in `using`. */
  | { kind: 'select-many', id: string, label: string, options: Array<{ value: string, label: string, note?: string }>, initial: string[], disabled?: boolean }
  /** Steps of a run so far, newest last. */
  | { kind: 'timeline', items: Array<{ key: string, at?: string, tag?: string, text: Rich, tone?: Tone }> }
  /** A job's progress: what it is doing now and, if known, how far it is. */
  | { kind: 'progress', label: Rich, fraction?: number | null, tone?: Tone }
  /** Live output from a stream, shown as it arrives (lines of text). */
  | { kind: 'live', stream: Stream, height?: 'small' | 'large' }
  /** More detail behind a disclosure (raw evidence): loaded when opened. */
  | { kind: 'details', summary: Rich, load: () => Promise<Element[]> }
  /** A group of elements, side by side when there is room. `help`: a help page about it, as a view's. */
  | { kind: 'group', title?: string, status?: Badge, body: Element[], layout?: 'stack' | 'columns', help?: string }
  /**
   * Something only some frontends render: `type` names it (`<module>.<what>`, documented by the module), `data` is
   * whatever it is (a tree, values, callbacks). Every frontend that does not know `type` renders `fallback` instead.
   */
  | { kind: 'custom', type: string, data: unknown, fallback: Element[] }

export interface ListItem {
  key: string
  title: Rich
  description?: Rich
  tag?: string
  status?: Badge
  actions?: Operation[]
  extra?: Extra
}

/** `doc`: a help page about the field, by name, as a view's `help`. */
export type Field = ({ doc?: string }) & (
  | { kind: 'text', id: string, label: string, initial?: string, placeholder?: string, required?: boolean, help?: Rich, pattern?: string, disabled?: boolean, wide?: boolean }
  /** A secret: never shown back. `stored` says one is kept (left empty, it stays). */
  | { kind: 'secret', id: string, label: string, stored?: boolean, placeholder?: string, help?: Rich }
  | { kind: 'number', id: string, label: string, initial?: number, min?: number, max?: number, required?: boolean, disabled?: boolean }
  /** Several lines (scripts): monospaced. */
  | { kind: 'code', id: string, label: string, initial?: string, placeholder?: string, required?: boolean, rows?: number, help?: Rich }
  | { kind: 'switch', id: string, label: string, initial?: boolean, help?: Rich }
  | { kind: 'choice', id: string, label: string, options: Array<{ value: string, label: string }>, initial?: string }
)

export type Values = Record<string, string | number | boolean | string[]>

// ---------- operations ----------

/** What happened, for the page to tell the person. `data` is for operations whose result a view shows. */
export interface Outcome { message?: string, data?: unknown }

/** Where a job reports while it runs. */
export interface Sink {
  /** A line of what it is doing now; one starting `[n/N]` says it is at step n of N (frontends may show that). */
  line(text: string): void
  /** How far it is (0..1), when it can tell. */
  progress(fraction: number): void
}

interface OperationBase {
  id: string
  label: string
  /** How it looks: the main thing to do, an ordinary action, or one that destroys or disrupts. */
  intent?: 'primary' | 'default' | 'danger'
  /** Why it cannot run now (it shows, disabled, with this as the reason); absent when it can. */
  blocked?: string
  /** Ask before running: what will happen. */
  confirm?: { title: string, body: Rich, action: string }
  /** Values of `select-many` elements (by id) this operation takes with its input. */
  using?: string[]
  /** The module's own hints for frontends that know it (an icon, a shortcut key, a keyboard binding). */
  extra?: Extra
}

export type Operation =
  /** Quick: the page waits for it (a second or two), then says the message. */
  | (OperationBase & { kind: 'action', run(input: Values): Promise<Outcome> })
  /**
   * Long: it reports progress through the sink while it runs, and the page stays usable. The page shows the lines and
   * fraction (in a drawer, on the card, wherever it fits) and the outcome at the end.
   *
   * `cancellable`: aborting `signal` really stops the work, on the server too, and the job then settles (it rejects,
   * or returns what it got to). Only then does the page offer 取消. A job that is not cancellable may still see its
   * signal abort (the page going away): it stops reporting, and must not undo what the server goes on doing.
   */
  | (OperationBase & { kind: 'job', cancellable?: boolean, start(input: Values, sink: Sink, signal: AbortSignal): Promise<Outcome> })
  /** Opens more of the page over it (a dialog, a drawer): elements whose operations close it when they succeed. */
  | (OperationBase & { kind: 'open', title: string, body(): Element[], load?(): Promise<Element[]> })

/** Live data the page shows as it arrives, until it stops listening. */
export interface Stream {
  id: string
  open(sink: { line(text: string): void, value?(data: unknown): void }): () => void
}

// ---------- what a module hands the page ----------

/**
 * A module's part of the page: views computed from the state, and anything else it offers frontends.
 *
 * The state a view is given is the core's, the one every frontend reads (`PageState`); the module's own part of what
 * boardd reported comes through `context.own`, and a view of one module never sees another's fields.
 */
export interface ModuleUi {
  /** The module whose part this is; its views show only while boardd has the module loaded. */
  module: string
  /**
   * The module's own part of `GET /api/state`, read once per state and as the names the module chose (it adds them with
   * `lab.addState` on the server side, and boardd files them under the module's id). The page hands it to the
   * module's views as `context.own`. Without it, a module has none (an older one computes nothing from its own state).
   */
  own?(state: unknown): ModuleState | Record<string, unknown>
  views(state: PageState, context: ViewContext): View[]
  /** Module-wide extras for frontends that know this module (services, data sources, callbacks). */
  extra?: Extra
}

/** A frontend's renderer for one custom type (or a frontend's adapter for one module's extras). */
export const custom = (type: string, data: unknown, fallback: Element[]): Element => ({ kind: 'custom', type, data, fallback })

/** The state as the page has it (see api.ts), with the history for `history` views once the page has loaded it. */
export type PageState = BasePageState & { history?: History }

// ---------- helpers modules use to build views ----------

export const text = (value: Rich, tone?: Tone): Element => ({ kind: 'text', text: value, tone })
export const notice = (value: Rich, tone: Tone = 'warn'): Element => ({ kind: 'text', text: value, tone })

/** An action whose run is an async function returning the message to show (or nothing). */
export function action(id: string, label: string, run: (input: Values) => Promise<string | Outcome | void>, extra: Omit<OperationBase, 'id' | 'label'> = {}): Operation {
  return { kind: 'action', id, label, ...extra, async run(input) { const out = await run(input); return typeof out === 'string' ? { message: out } : out ?? {} } }
}

/** An operation that opens `body` over the page, titled `title`. */
export function open(id: string, label: string, title: string, body: () => Element[], extra: Omit<OperationBase, 'id' | 'label'> & { load?(): Promise<Element[]> } = {}): Operation {
  return { kind: 'open', id, label, title, body, ...extra }
}

/** A job whose start reports through the sink and returns the message to show at the end (or nothing); see `cancellable`. */
export function job(id: string, label: string, start: (input: Values, sink: Sink, signal: AbortSignal) => Promise<string | Outcome | void>, extra: Omit<OperationBase, 'id' | 'label'> & { cancellable?: boolean } = {}): Operation {
  return { kind: 'job', id, label, ...extra, async start(input, sink, signal) { const out = await start(input, sink, signal); return typeof out === 'string' ? { message: out } : out ?? {} } }
}

/** Plain text of rich text, for frontends' fallbacks (titles, tooltips). */
export function plain(value: Rich): string {
  const one = (part: Inline) => typeof part === 'string' ? part : 'code' in part ? part.code : 'strong' in part ? part.strong : 'link' in part ? part.link : 'muted' in part ? part.muted : part.time
  return Array.isArray(value) ? value.map(one).join('') : one(value)
}
