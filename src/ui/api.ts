/**
 * Browser access to boardd's API, for every frontend and for modules' UI parts. The page acts as the local user, so it
 * never handles lease tokens. Paths are relative, so a page also works behind a reverse proxy under `/boardlab/`.
 */
import type { Action, BoardChannels, BoardDetail, BuildMethod, DiscoveryContext, DiscoveryMethod, FilesUsage, FlashPlan, LabPorts, LabSettings, Lease, LockResult, Market, MarketListing, MarketSearch, MarketTarget, Run, RunLog, SendResult, SerialConfigResult, SerialConfigState, State } from 'boardlab-core/shared/types.ts'

/**
 * The page state: the core's own (`State`), and the parts modules add beside it, filed by module id (`lab.addState`
 * on the server side). A frontend reads only the core's fields; each module's part reaches that module's views through
 * `ModuleUi.own` (`context.own` in `src/ui/contract.ts`), never a frontend.
 */
export type PageState = State
/** Actions and locks, and whatever modules add (`scans`). */
export type History = { actions: Action[], leases: Lease[] } & Record<string, unknown>

/** The frontends this boardd offers, and selecting the one it serves to every browser (the page then reloads). */
export interface FrontendList { default: string | null, current: string | null, frontends: Array<{ name: string, title: string }> }
export const frontends = {
  list: () => call<FrontendList>('GET', 'api/frontends'),
  choose: async (name: string) => { await call('POST', `api/frontends?name=${encodeURIComponent(name)}`); location.reload() },
}

/** What boardd answered when it refused: its HTTP status, its message, and its code (`cancelled`, `locked`, …) when it gave one. */
export class ApiError extends Error { constructor(readonly status: number, message: string, readonly code: string | null = null) { super(message) } }
/** Whether `error` is boardd saying the operation was cancelled: not a failure to show as one. */
export const isCancelled = (error: unknown) => error instanceof ApiError && error.code === 'cancelled'
/** boardd's error body: its message and its code. */
export function refusal(status: number, text: string): ApiError {
  try { const body = JSON.parse(text); return new ApiError(status, body.error ?? text, typeof body.code === 'string' ? body.code : null) } catch { return new ApiError(status, text) }
}

const USER_KEY = 'boards.user'
/** The name this browser acts under; empty means boardd's local user. */
export const identity = {
  get: () => localStorage.getItem(USER_KEY) ?? '',
  set: (name: string) => name ? localStorage.setItem(USER_KEY, name) : localStorage.removeItem(USER_KEY),
}

// A view that fetched data of its own (a module's settings, say) must draw it when it arrives: after every call the
// page is told, and draws again from what the module kept.
const fetched = new Set<() => void>()
export function onFetched(listener: () => void): () => void { fetched.add(listener); return () => { fetched.delete(listener) } }
const tellFetched = () => queueMicrotask(() => { for (const listener of fetched) listener() })

/**
 * The waits before a read is tried again while boardd is away (the connection failed, or a proxy in front answered
 * 502-504 while a boardd worker restarts): about 30 s in all. A write is never tried again, since it may have been done.
 */
const READ_RETRY_MS = [200, 300, 500, 1000, 2000, 3000, 5000, 8000, 10_000]
const AWAY = new Set([502, 503, 504])

/**
 * `signal` stops a read the page no longer wants (a search the words moved on from): the request is dropped, and its
 * answer, if it comes, is not read.
 *
 * A write that may be a run (`follow`: a reset, a flash, a boot) is sent under an id this page chose (`x-boards-run`);
 * when its connection drops before the answer (boardd's worker restarted), the run goes on there and the page follows it
 * by that id until it ends, so the person sees its outcome, not a lost connection. A request boardd never took (a read,
 * or one whose connection dropped before it was handled) has no such run: the error stands, as before.
 */
/**
 * The endpoints this boardd serves, from `GET /api`: `null` where that answer cannot be read (an older boardd), which
 * a caller takes as "everything", so a feature is never lost to a list that did not arrive.
 */
let served: Promise<Set<string> | null> | null = null
function servedEndpoints(): Promise<Set<string> | null> {
  return served ??= call<{ endpoints?: unknown }>('GET', 'api').then(
    // A boardd that does not list its endpoints (an older one, or a page served without them) is not one that serves
    // none: the answer says nothing, and every feature stays on.
    answer => Array.isArray(answer?.endpoints) ? new Set(answer.endpoints.map(String)) : null,
    () => null,
  )
}

/**
 * Whether boardd serves `method` `path`, asked before a call that not every boardd has: the boot records and boot
 * marks of a console log, the file store, the notification bus, the release source. A boardd that lists its endpoints
 * without this one answers 404 to the call, so the question is asked first rather than failing where a person sees it.
 */
export async function serves(method: 'GET' | 'POST', path: string): Promise<boolean> {
  const list = await servedEndpoints()
  return !list || list.has(`${method} ${path}`)
}

export async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown, signal?: AbortSignal, options: { follow?: boolean, quiet?: boolean } = {}): Promise<T> {
  const user = identity.get()
  const run = options.follow ? newRunId() : null
  const send = () => fetch(path, {
    method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(user ? { 'X-Boards-User': user } : {}), ...(run ? { 'x-boards-run': run } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body), ...(signal ? { signal } : {}),
  })
  let response: Response
  let text: string | null = null
  for (let attempt = 0; ; attempt++) {
    const last = method !== 'GET' || attempt >= READ_RETRY_MS.length
    try { response = await send() }
    catch (error) {
      // The run may have been taken and keep going: follow it; one boardd never took leaves the error, never resent.
      if (run && !signal?.aborted) {
        const ended = await followRun(run, undefined, signal)
        // The run's own outcome, in the shape both a boot's `output` and a lab's `message` are read from.
        if (ended) { if (!options.quiet) tellFetched(); return { output: ended.message, message: ended.message, followed: run } as T }
      }
      if (signal?.aborted) throw error
      if (last) throw error
      await new Promise(resolve => setTimeout(resolve, READ_RETRY_MS[attempt])); continue
    }
    if (last || !AWAY.has(response.status)) break
    // boardd's own answer (a board host that failed is a 502 with its code): an answer, not boardd being away.
    text = await response.text()
    if (signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError')
    if (refusal(response.status, text).code) break
    text = null
    await new Promise(resolve => setTimeout(resolve, READ_RETRY_MS[attempt]))
  }
  text ??= await response.text()
  if (!response.ok) throw refusal(response.status, text)
  const value = (response.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) as T : text as T
  if (!options.quiet) tellFetched()
  return value
}

/** The waits before a job's stream is opened again after boardd dropped it (a worker being replaced), about 30 s in all. */
const STREAM_RETRY_MS = [300, 700, 1500, 3000, 6000, 10_000, 10_000]

/** How often a page follows a run it lost its stream for, and how long it may go without a new line. */
const FOLLOW_MS = 2000
const FOLLOW_QUIET_MS = 10 * 60_000
/** The id a page chooses for the run its next job starts (`x-boards-run`), so a stream that drops can be followed. */
const newRunId = () => Array.from({ length: 24 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[Math.floor(Math.random() * 64)]).join('')

/**
 * Follow run `id` to its end after the connection that started it dropped: its outcome (`ok`, `message`), or null when
 * there is no run to follow (boardd never took the request, or the endpoint runs nothing through `Kernel.doing`; an
 * older boardd has no `GET /api/run`). Other errors (boardd refused to answer) stand.
 */
async function followRun(id: string, sink: { line(text: string): void } = { line: () => {} }, signal?: AbortSignal): Promise<{ ok: boolean, message: string } | null> {
  let said: string | null | undefined, heard = Date.now()
  for (;;) {
    if (signal?.aborted) return null
    let run: Run
    try { run = await call<Run>('GET', `api/run?id=${encodeURIComponent(id)}`, undefined, signal) }
    catch (error) {
      // boardd never started it (the connection dropped before the run began): nothing is going on to follow.
      if (error instanceof ApiError && (error.status === 404 || error.status === 501)) return null
      throw error
    }
    // An answer that is not a run (an older boardd, or a proxy's own page): nothing to follow either.
    if (typeof run?.status !== 'string') return null
    if (run.status === 'succeeded') return { ok: true, message: run.message ?? '' }
    if (run.status === 'cancelled') throw new ApiError(409, run.message ?? '已取消', 'cancelled')
    if (run.status === 'failed') throw new ApiError(502, run.message ?? '失败了', 'hardware')
    if (run.status === 'interrupted') throw new ApiError(503, run.message ?? '被打断了', 'interrupted')
    // The run's latest line, as the stream would have shown it. Its board is busy until it ends, so a page that comes
    // back to it sees the same run (`Run` on the board), and nothing starts a second one.
    if (run.line !== null && run.line !== said) { sink.line(run.line); said = run.line; heard = Date.now() }
    else if (Date.now() - heard > FOLLOW_QUIET_MS) throw new ApiError(504, `这次运行 ${Math.round(FOLLOW_QUIET_MS / 60_000)} 分钟没有新进展了；它在 boardd 里接着跑，不用再等这个页面`, 'timeout')
    await new Promise(resolve => setTimeout(resolve, FOLLOW_MS))
  }
}

/**
 * POST to an endpoint that answers with events (a long job): its `out` lines go to `sink` as they come, its `exit`
 * ({ok, message}) is the result, failing with the message when not ok.
 *
 * A stream that never opened because boardd is away (a proxy answered 502-504 while a worker is replaced) is requested
 * again after a wait, as a read is tried again; a refusal that says why is not, nor is a request that failed without an
 * answer (a job is a write: it may have been taken). A job is started under an id this page chose (`x-boards-run`), so a
 * stream that drops after opening is followed by that id (`GET /api/run`) instead of asking again: the run goes on in
 * boardd, and the page shows its outcome. A job an endpoint does not keep as a run (it runs nothing through
 * `Kernel.doing`) has no run to follow, and a lost stream is an error with no result, as before.
 */
export async function stream(path: string, body: unknown, sink: { line(text: string): void }, signal?: AbortSignal): Promise<{ ok: boolean, message: string }> {
  const user = identity.get()
  const run = newRunId()
  const headers = { 'Content-Type': 'application/json', ...(user ? { 'X-Boards-User': user } : {}), 'x-boards-run': run }
  const response = await (async (): Promise<Response & { body: ReadableStream<Uint8Array> }> => {
    // The body is a string every time: a stream request sent once cannot be a stream sent again otherwise.
    const text = JSON.stringify(body)
    for (let attempt = 0; ; attempt++) {
      // Only an answer says the request did not start: it is tried again when a proxy answered for a boardd that is
      // away (502-504 with no code of boardd's). A request that failed without an answer may have been taken — a job is
      // a write, and `call` never sends one again for the same reason.
      let answer: Response
      try { answer = await fetch(path, { method: 'POST', headers, body: text, signal }) }
      catch (error) {
        if (signal?.aborted) throw error
        // It may have been taken: follow the run it would have started; one boardd never started leaves the error.
        const ended = await followRun(run, sink, signal)
        if (ended) return ended as never
        throw error
      }
      if (answer.ok && answer.body) return answer as Response & { body: ReadableStream<Uint8Array> }
      const said = await answer.text()
      if (attempt >= STREAM_RETRY_MS.length || !AWAY.has(answer.status) || refusal(answer.status, said).code) throw refusal(answer.status, said)
      await new Promise(resolve => setTimeout(resolve, STREAM_RETRY_MS[attempt]))
    }
  })()
  const reader = response.body.getReader(), decoder = new TextDecoder()
  let buffer = ''
  // A job's own `exit` is its result (a failure included), never a stream to follow: only a stream cut off is.
  let exited = false
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let at: number
      while ((at = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, at); buffer = buffer.slice(at + 2)
        const event = /^event: (.*)$/m.exec(block)?.[1]
        const data = block.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n')
        if (!data) continue
        const parsed = JSON.parse(data)
        if (event === 'out') sink.line(String(parsed.text ?? ''))
        else if (event === 'exit') { exited = true; if (!parsed.ok) throw new Error(parsed.message); return parsed }
      }
    }
  } catch (error) {
    // A job that said how it ended, or a stream the page itself stopped (取消, or a page going away), is that: only a
    // stream cut off is followed.
    if (exited || signal?.aborted) throw error
    const ended = await followRun(run, sink, signal)
    if (ended) return ended
    throw error
  }
  const ended = await followRun(run, sink, signal)
  if (ended) return ended
  throw new Error('连接断了，没收到结果')
}

// The models people have typed in change only when one is saved; one read serves the page until it is refreshed.
let modelsCache: string[] | null = null, modelsRead: Promise<string[]> | null = null, modelsEpoch = 0
function readModels(): Promise<string[]> {
  if (modelsCache) return Promise.resolve(modelsCache)
  if (modelsRead) return modelsRead
  const epoch = modelsEpoch
  modelsRead = call<{ models?: string[] }>('GET', 'api/models').then(out => {
    const list = out?.models ?? []
    if (epoch === modelsEpoch) { modelsCache = list; modelsRead = null }
    return list
  }).catch(error => { if (epoch === modelsEpoch) modelsRead = null; throw error })
  return modelsRead
}

export type { FilesUsage } from 'boardlab-core/shared/types.ts'

export const api = {
  /**
   * boardd's whole state: the core's `State`, and each module's own part under its id (`lab.addState` on the server
   * side). A frontend hands the whole thing to the modules' views; each module's `own` picks its part.
   */
  state: () => call<State & Record<string, unknown>>('GET', 'api/state'),
  board: (name: string) => call<BoardDetail>('GET', `api/board?name=${encodeURIComponent(name)}`),
  /** A run's complete log (backend-reported command sequences and output), the lines after `since`. */
  runLog: (id: string, since = 0) => call<RunLog>('GET', `api/run/log?id=${encodeURIComponent(id)}&since=${since}`, undefined, undefined, { quiet: true }),
  /** A run's state by its id. */
  run: (id: string) => call<Run>('GET', `api/run?id=${encodeURIComponent(id)}`, undefined, undefined, { quiet: true }),
  /** Models people typed in themselves, most recent first: read once per page, `refresh` to read again. */
  models: (refresh = false) => { if (refresh) { modelsEpoch++; modelsCache = null; modelsRead = null } return readModels() },
  /** Rename a board everywhere (backend names, lock, queue, history); returns the name it has afterwards. */
  renameBoard: (name: string, to: string) => call<{ board: string, message: string }>('POST', 'api/board/rename', { board: name, name: to }),
  /** Set a board's model, or clear it with null; a set one is remembered for the model list. */
  setModel: async (name: string, product: string | null) => {
    const out = await call<{ ok: true }>('POST', 'api/board', { name, product })
    modelsEpoch++; modelsCache = null; modelsRead = null
    return out
  },
  /** Set a board's note (what it is being used for right now), or clear it with null. */
  setNotes: (name: string, notes: string | null) => call<{ ok: true }>('POST', 'api/board', { name, notes: notes?.trim() ? notes.trim() : null }),
  /** Recent actions and leases; `kind` keeps one kind (a flash's history, say). A page that shows the history reads it on
   *  every refresh, so the read is not announced as a fetch: that announcement is what a read of the page's own data
   *  uses to redraw, and a history page redrawing on its own read would ask again, forever. */
  history: (options: { limit?: number, kind?: string } = {}) => {
    const query = new URLSearchParams({ ...(options.limit ? { limit: String(options.limit) } : {}), ...(options.kind ? { kind: options.kind } : {}) })
    return call<History>('GET', `api/history${query.size ? `?${query}` : ''}`, undefined, undefined, { quiet: true })
  },
  lock: (board: string, purpose: string) => call<LockResult>('POST', 'api/lock', { board, purpose }),
  queue: (board: string, purpose: string) => call<LockResult>('POST', 'api/lock', { board, purpose, queue: 'join' }),
  unqueue: (board: string) => call('POST', 'api/unqueue', { board }),
  unlock: (board: string) => call<{ leaseErrors?: string[], sessions?: string[] }>('POST', 'api/unlock', { board }),
  steal: (board: string, reason: string) => call<LockResult>('POST', 'api/steal', { board, reason }),
  /** A person takes a board someone else holds, for one operation: boardd gives it back to nobody once that ends. */
  /** Step in on a board for one operation beside whoever holds it: the lock stays theirs, and this ends with that one operation. */
  takeOver: (board: string) => call<{ lease: Lease, token: string }>('POST', 'api/take-over', { board }),
  /** The old name of `takeOver`, for pages loaded from a boardd that has not restarted since it was renamed. */
  forceTake: (board: string) => call<{ lease: Lease, token: string }>('POST', 'api/take-over', { board }),
  /** A run boardd keeps: a connection cut under it is followed by its run id. */
  reset: (board: string) => call('POST', 'api/reset', { board }, undefined, { follow: true }),
  channels: (board: string) => call<BoardChannels>('GET', `api/relay?board=${encodeURIComponent(board)}`),
  setChannel: (board: string, channel: string, action: string, ms: number | null) => call<{ message: string }>('POST', 'api/relay', { board, channel, action, ms: ms ?? undefined }),
  /** A chip's serial configuration: its current speed, presets, and whether its backend can change it (read-only). */
  serialConfig: (board: string, die?: string) => {
    const query = new URLSearchParams({ board })
    if (die) query.set('die', die)
    return call<{ serial: SerialConfigState }>('GET', `api/serial/config?${query}`)
  },
  /** Switch a chip's serial line speed once under the board's lock; the backend verifies and rolls back on failure. */
  setSerialBaud: (board: string, baud: number, die?: string) => call<{ serial: SerialConfigResult }>('POST', 'api/serial/config', { board, die, baud }),
  confirm: (board: string, request?: string | null) => call<{ message: string }>('POST', 'api/confirm', { board, request: request ?? undefined }),
  /** Answer an agent waiting for a board a person holds: let it have the board, or keep it. */
  answerYield: (board: string, action: 'yield' | 'deny') => call<{ message: string }>('POST', 'api/yields', { board, action }),
  /** Stop what boardd is doing to a board or a lab (`lab:<id>`): whatever `busy.cancellable` says can be stopped. */
  /** It says it stops once the current step ends: `message` says so in boardd's words. */
  cancel: (target: string) => call<{ message: string, cancelled: true }>('POST', 'api/cancel', { target }),
  cancelBoard: (board: string) => call<{ message: string }>('POST', 'api/board/cancel', { board }),
  /** The ways a board's backend starts an SDK, as it reports them: id, title, ready, why not, whether it writes storage. */
  bootMethods: (board: string, sdk: string) => call<{ methods: BuildMethod[] }>('GET', `api/boot/methods?board=${encodeURIComponent(board)}&sdk=${encodeURIComponent(sdk)}`),
  /** Start a board from an SDK's build in a way the backend names (`BootMethod.id`), optionally stopping early (`brk`). */
  bootSdk: (board: string, sdk: string, method: string, brk?: string, variant?: string) => call<{ output: string }>('POST', 'api/boot/sdk', { board, sdk, method, ...(brk ? { brk } : {}), ...(variant ? { variant } : {}) }, undefined, { follow: true }),
  /** What a way offers: where it can stop early and its variants (both empty when it has none). */
  bootOptions: (board: string, sdk: string, method?: string) => call<{ breaks: string[], variants: Array<{ id: string, title: string, about?: string | null }> }>('GET', `api/boot/options?board=${encodeURIComponent(board)}&sdk=${encodeURIComponent(sdk)}${method ? `&method=${encodeURIComponent(method)}` : ''}`),
  /** The tools a board's backend can write a package with (empty: the backend picks one, and a person names none). */
  flashTools: (board: string) => call<{ tools: Array<{ id: string, title: string, ready?: boolean, why?: string | null }> }>('GET', `api/flash/tools?board=${encodeURIComponent(board)}`),
  /** Flash a package: a `url` the board's backend downloads itself, a file sent to boardd (its `sha256`, see upload.ts), or an image of a market by its place there; only the chosen partitions when given, and a reset after when asked. Which layouts the board's media get is the backend's own choice. */
  flashPackage: (board: string, input: { url?: string, sha256?: string, image?: { market: string, path: string }, flasher?: string, partitions?: string[], reset?: boolean }) => call<{ output: string }>('POST', 'api/flash/package', { board, ...input }, undefined, { follow: true }),
  /** What a package would write, medium by medium, without touching the board: the backend's progress (fetching the package) goes to `line`. */
  flashPlan: async (board: string, input: { url?: string, sha256?: string, image?: { market: string, path: string }, flasher?: string }, line: (text: string) => void, signal?: AbortSignal): Promise<FlashPlan> => {
    const done = await stream('api/flash/plan', { board, ...input }, { line }, signal) as unknown as { plan?: FlashPlan }
    if (!done.plan) throw new Error('看不了刷机包里有什么')
    return done.plan
  },
  /** How much boardd's file store holds: kept files, what is still arriving, its bound, the disk's free space. */
  filesUsage: () => call<FilesUsage>('GET', 'api/files/usage'),
  /** The image markets that are set up, and why one cannot be used when it cannot. */
  markets: () => call<Array<Market & { error: string | null }>>('GET', 'api/markets'),
  /** One folder of a market, newest first; `soc` keeps that SoC's entries, `board` marks what that board cannot take, `refresh` reads the market again instead of using the minute's cache. */
  marketFolder: (market: string, path = '', options: { soc?: string | null, refresh?: boolean, board?: string | null } = {}) => {
    const query = new URLSearchParams({ path })
    if (options.soc) query.set('soc', options.soc)
    if (options.refresh) query.set('refresh', '1')
    // For a board: each image says why that board cannot take it (`refused`), as boardd decides.
    if (options.board) query.set('board', options.board)
    return call<MarketListing>('GET', `api/markets/${encodeURIComponent(market)}/list?${query}`)
  },
  /** A market searched whole: the images whose name has `text`, and the folders leading to them, in the tree's order. */
  marketSearch: (market: string, text: string, options: { soc?: string | null, board?: string | null, refresh?: boolean, signal?: AbortSignal } = {}) => {
    const query = new URLSearchParams({ q: text })
    if (options.soc) query.set('soc', options.soc)
    if (options.board) query.set('board', options.board)
    if (options.refresh) query.set('refresh', '1')
    return call<MarketSearch>('GET', `api/markets/${encodeURIComponent(market)}/search?${query}`, undefined, options.signal)
  },
  /** The boards an image could be flashed onto: yours first, then free ones, then the rest with why not. */
  marketTargets: (market: string, path: string) => call<MarketTarget[]>('GET', `api/markets/${encodeURIComponent(market)}/targets?path=${encodeURIComponent(path)}`),
  /** Restart a board into its boot ROM's download mode. */
  download: (board: string) => call('POST', 'api/download', { board }, undefined, { follow: true }),
  /** Keystrokes for the online console, sent as they are. */
  // People on the page type without the lock (agents use the CLI and need it).
  input: (board: string, die: string | undefined, data: string) => call('POST', 'api/console/input', { board, die, data, human: true }),
  // Fire and forget: the console stream already shows the output, so the request does not wait for any.
  send: (board: string, die: string | undefined, text: string) => call<SendResult>('POST', 'api/send', { board, die, text, newline: true, timeoutMs: 0 }),
  proposals: (ids: string[], decision: 'apply' | 'reject', names?: Record<string, string>) => call('POST', 'api/proposals', { ids, decision, names }),
  /** A person saw that boardd restored its database from a copy: the state stops reporting it. */
  acknowledgeRestore: () => call('POST', 'api/database/acknowledge', {}),
  // The password goes only when typed; leaving it empty keeps the stored one.
  configureLab: (input: { id: string, enabled: boolean, url: string, username: string, password?: string, jump: string, devices: string, fields?: Record<string, string | null> }) => call<LabSettings>('POST', 'api/labs', { ...input, password: input.password || undefined }),
  testLab: (id: string) => call<LabSettings>('POST', 'api/labs/test', { id }),
  /** The kinds of lab modules offer, and which module offers each (so a module lists only its own when adding one). */
  labKinds: () => call<Array<{ kind: string, title: string, about: string, module: string | null }>>('GET', 'api/labs/kinds'),
  /** Add a lab of a kind under a new id; it starts off, for its module to set up on the same page. */
  addLab: (id: string, kind: string) => call<LabSettings>('POST', 'api/labs/add', { id, kind }),
  /** Remove a lab added at runtime: its boards go with it, so none may be held. */
  removeLab: (id: string) => call<{ ok: true }>('POST', 'api/labs/remove', { id }),
  refresh: (board: string, options: { name?: string, rename?: boolean }) => call<{ board: string, message: string }>('POST', 'api/boards/refresh', { board, ...options }),
  rebuildLab: (id: string, host: string, keepInUse = false) => call<{ message: string }>('POST', 'api/labs/rebuild', { id, host, confirmed: true, keepInUse }, undefined, { follow: true }),
  discoverMethods: (id: string, context: DiscoveryContext = {}) => {
    const query = new URLSearchParams({ id })
    if (context.host) query.set('host', context.host)
    if (context.slot) query.set('slot', context.slot)
    return call<DiscoveryMethod[]>('GET', `api/labs/discover/methods?${query}`)
  },
  discoverLab: (id: string, request: { method: string, values?: Record<string, string>, host?: string, slot?: string }) =>
    call<{ message: string, proposals: number, registered?: string[] }>('POST', 'api/labs/discover', { id, confirmed: true, ...request }),
  cancelDiscovery: (id: string) => call<{ message: string }>('POST', 'api/labs/discover/cancel', { id }),
  /** Register a board a scan cannot see, from a backend's `compose` method (a person says what each role is). */
  composeBoard: (id: string, request: { method: string, values?: Record<string, string>, host?: string, slot?: string }) =>
    call<{ name: string, message: string }>('POST', 'api/labs/compose', { id, ...request }),
  labPorts: (id: string, fresh = false) => call<LabPorts>('GET', `api/labs/slots?id=${encodeURIComponent(id)}${fresh ? '&fresh=1' : ''}`),
  removeBoard: (name: string) => call('POST', 'api/boards/remove', { name }),
}
