/**
 * The in-memory session of a board's log: the copy's state (chunk cache, windows in flight, fill queue, bounds, metadata
 * and records) and the low-level chunk reads and background fill over it. The public caching API is `logcache.ts`.
 */
import type { BootLine } from './boots.ts'
import type { BootRecord, LogMeta, LogResult } from 'boardlab-core/shared/types.ts'
import { CHUNK, MAX_BYTES, type LocalPage, type ReadWindow } from './logview.ts'
import { browserChunkStorage, chunkStorageNow, type ChunkStorage } from './logstore.ts'
import { windowOf } from './logapi.ts'

/** How far back a board's page prefetches: the range the 日志 tab opens on. */
export const PREPARE_MS = 24 * 60 * 60_000
/** Client chunks (1000 lines) fetched in one backend window: the backend's own chunk is 5000 lines. */
export const BATCH = 5
/** Lines in one backend window. */
export const BATCH_LINES = CHUNK * BATCH
/** How much text is kept in memory for one board, two bytes a character (the view's own bound, `MAX_BYTES`). */
const CACHE_BYTES = Math.max(MAX_BYTES, 128 * 1024 * 1024)
/** The whole copy is checked again rather than served after this long: a board's log can be busy while nobody watches. */
export const FRESH_MS = 10 * 60_000
/** Answers cached in memory: metadata revalidated after these, shown stale until the answer comes. */
export const META_TTL = 30_000
export const BOOTS_TTL = 15_000
export const RECORDS_TTL = 10_000
export const BOUNDS_TTL = 30_000

export interface BoundsBox { base: number, total: number, origin: string | null, at: number }

/** The copy a board's page has for its log: lines by chunk, from where it starts to the log's end. */
export interface LogCopy {
  board: string
  die: string | undefined
  /** The log's first line and how many it holds, as the copy's reads said. */
  base: number
  total: number
  origin: string | null
  /** The range the copy was read for, so a log view of the same range can serve from it. */
  span: { since?: string, until?: string }
  /** The copy's chunks, oldest kept first. */
  holds(page: number): boolean
  page(page: number): LocalPage | null
  /** Every boot line of the log (`api/logs?marks=1`), oldest first. */
  boots: readonly BootLine[]
  /** Every boot record of the log (`api/boots`), newest first. */
  records(): readonly BootRecord[]
  /** What the log is, as last reported: source, stamp pattern. */
  meta(): { source: LogMeta['source'], stamp: string | null } | null
  /** The cached bounds of a range (by its scope: `range:1440`, `boot:<id>`, `custom:<since>|<until>`), when known. */
  boundsFor(scope: string): BoundsBox | null
  /** The first line the copy holds. */
  first: number
  /** Whether the copy is still being read. */
  reading(): boolean
  /** The persistent store it also writes to (when open). */
  storage(): ChunkStorage | null
  /** Restoring the persistent store (null once done): a view waits for it after a reload before calling itself cold. */
  hydrating?: Promise<void> | null
  /** Reads begun are stopped, and what was read is let go: the board's page went away. */
  release(): void
}

/** One server-window read the scheduler owns: a foreground demand (the view shows these rows) or a background fill. */
export interface WindowJob {
  w: number
  gen: number
  /** 2: rows in view (a need); 1: rows read ahead by a view (a prefetch); 0: background fill of the selected range. */
  priority: 0 | 1 | 2
  /** When it was last asked for, newest first when slots are scarce. */
  at: number
  started: boolean
  /** Being cancelled to give its slot to rows now in view (its read is aborted, not treated as a failure). */
  aborting?: boolean
  /** Cancels the HTTP request when the job is dropped before it finishes (the view moved on, or it needs the slot). */
  abort: AbortController | null
  promise: Promise<boolean>
  resolve: (ok: boolean) => void
}

export interface Copy {
  key: string
  board: string
  die: string | undefined
  base: number
  total: number
  origin: string | null
  /** The lines read, by client chunk: chunk `n` holds lines `n * CHUNK` .. `n * CHUNK + CHUNK - 1`. */
  chunks: Map<number, LocalPage['lines']>
  bytes: number
  boots: BootLine[]
  bootsAt: number
  bootsFailed: boolean
  records: BootRecord[]
  recordsAt: number
  meta: LogMeta | null
  metaAt: number
  /** The log's own base/total as window answers report (the whole log, not the selected range). */
  logBase: number
  logTotal: number
  /** Cached bounds by range scope (`range:1440`, `boot:<id>`, `custom:<since>|<until>`). */
  bounds: Map<string, BoundsBox>
  span: { since?: string, until?: string }
  generation: number
  at: number
  refreshed: number
  ready: Promise<void> | null
  stop: boolean
  storage: ChunkStorage | null
  hydrated: boolean
  /** Server-aligned windows (5000 lines) known to the scheduler: in flight or waiting for a slot. */
  jobs: Map<number, WindowJob>
  /** Window loads actually running right now (bounded by TOTAL_LIMIT, background by BG_LIMIT). */
  active: number
  /** Windows that failed, with exponential backoff: a failure is retried later, never in a tight loop. */
  failures: Map<number, { attempts: number, until: number }>
  /** The timer for the next retry of a failed window, so a failure never spins the page. */
  retryTimer: ReturnType<typeof setTimeout> | null
  /** Counter ordering foreground requests: the newest one (where the person is looking now) goes first. */
  demands: number
  /** The range the background fill is working on. */
  target: { base: number, total: number, origin?: string | null, generation: number } | null
  /** A line the person is looking at / jumped to: the fill reads that window next. */
  focus: number | null
  /** The range/boot last picked in the log view, restored when the view mounts again (tab switches, reloads). */
  view: ViewState | null
  /** The promise of restoring the persistent store, so a view can wait for it before calling itself cold. */
  hydrating: Promise<void> | null
}

/** What a log view last showed: its range, custom bounds and boot picked (the dropdown's date filter too). */
export interface ViewState { range: string, since: string, until: string, bootId: string, bootDate: string }

export const keyOf = (board: string, die?: string) => `${board}\0${die ?? ''}`

export const copies = new Map<string, Copy>()
const listeners = new Set<(board: string, die?: string) => void>()
/** Told whenever a board's session changed (a chunk, meta, bounds, boots or records arrived). Returns the unsubscribe. */
export function onLogCopy(fn: (board: string, die?: string) => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
export const notify = (copy: Copy) => { for (const fn of listeners) fn(copy.board, copy.die) }

let created: (copy: Copy) => void = () => {}
/** The public session layer (`logcache.ts`) registers how a new session restores its persistent metadata. */
export function onCopyCreated(fn: (copy: Copy) => void): void { created = fn }

export function makeCopy(board: string, die: string | undefined): Copy {
  const key = keyOf(board, die)
  const copy: Copy = {
    key, board, die, base: 0, total: 0, origin: null, chunks: new Map(), bytes: 0, boots: [], bootsAt: 0, bootsFailed: false,
    records: [], recordsAt: 0, meta: null, metaAt: 0, logBase: 0, logTotal: 0, bounds: new Map(), span: {},
    generation: 0, at: Date.now(), refreshed: 0, ready: null, stop: false, storage: chunkStorageNow(), hydrated: false,
    jobs: new Map(), active: 0, failures: new Map(), retryTimer: null, demands: 0,
    target: null, focus: null, view: null, hydrating: null,
  }
  copies.set(key, copy)
  created(copy)
  return copy
}

/** Get (or create) the session of a board's log. Keeping it over page switches and tabs is the point: memory first. */
export function sessionOf(board: string, die?: string): LogCopy {
  const key = keyOf(board, die)
  let copy = copies.get(key)
  if (!copy || copy.stop) copy = makeCopy(board, die)
  return view(copy)
}

/** The copy of a board's log, if a session exists for it. */
export function logCopy(board: string, die?: string): LogCopy | null {
  const copy = copies.get(keyOf(board, die))
  return copy && !copy.stop ? view(copy) : null
}

export function copyOf(board: string, die?: string): Copy {
  const key = keyOf(board, die)
  let copy = copies.get(key)
  if (!copy || copy.stop) copy = makeCopy(board, die)
  return copy
}

export function view(copy: Copy): LogCopy {
  return {
    board: copy.board, die: copy.die,
    base: copy.base, total: copy.total, origin: copy.origin, span: copy.span, boots: copy.boots, first: 0,
    holds: page => hasPage(copy, page),
    page(page) {
      const lines = copy.chunks.get(page)
      if (!lines) return null
      return { base: copy.base, total: copy.total, origin: copy.origin, lines }
    },
    records: () => copy.records,
    meta: () => copy.meta ? { source: copy.meta.source, stamp: copy.meta.stamp ?? null } : null,
    boundsFor: scope => copy.bounds.get(scope) ?? null,
    reading: () => !!copy.ready && !copy.stop,
    storage: () => copy.storage,
    hydrating: copy.hydrating,
    release: () => { stopCopy(copy); copies.delete(copy.key) },
  }
}


export function alive(copy: Copy, gen: number): boolean { return !copy.stop && copy.generation === gen }

/** A chunk is held only when it has lines: an empty chunk is never a finished read. */
function hasPage(copy: Copy, page: number): boolean {
  return !!copy.chunks.get(page)?.length
}

/** Stop a session: nothing more is read, timers are cleared and what was held is let go. */
export function stopCopy(copy: Copy): void {
  copy.stop = true
  if (copy.retryTimer) { clearTimeout(copy.retryTimer); copy.retryTimer = null }
  copy.failures.clear()
  for (const job of copy.jobs.values()) {
    if (job.started) { job.aborting = true; job.abort?.abort() }
    else job.resolve(false)
  }
  copy.jobs.clear()
}

export function invalidate(copy: Copy, base: number, origin: string | null): void {
  copy.chunks.clear(); copy.bytes = 0
  for (const job of copy.jobs.values()) { if (!job.started) job.resolve(false); else job.abort?.abort() }
  copy.jobs.clear(); copy.failures.clear()
  if (copy.retryTimer) { clearTimeout(copy.retryTimer); copy.retryTimer = null }
  copy.base = base; copy.origin = origin
  copy.generation++
  copy.target = null
  copy.view = null
}

export function whenHydrated(board: string, die?: string): Promise<void> {
  const copy = copies.get(keyOf(board, die))
  if (!copy) return Promise.resolve()
  return copy.hydrating ?? Promise.resolve()
}

// --------------------------------------------------------- chunks & fill --
/** Synchronously take any chunk the session already holds (for a view's first paint). */
export function cachedPage(board: string, die: string | undefined, page: number): LocalPage | null {
  const copy = copies.get(keyOf(board, die))
  const lines = copy?.chunks.get(page)
  if (!copy || !lines || !lines.length) return null
  return { base: copy.logBase || copy.base, total: copy.logTotal || copy.total, origin: copy.origin, lines }
}

/** Remember the bounds of a range scope (a boot picked by its line, or any range the view read itself). */
/** Read a window of the log for a view: served from the session's chunks (memory/IDB) and filled in server chunks.
 *  A view's read is foreground: the background fill waits for it, and a failed window rejects instead of being cached
 *  as an empty chunk (the session retries it later with backoff). */
export function sessionReader(board: string, die?: string): ReadWindow {
  const reader = (async (at, before, after, options) => {
    const urgent = options?.urgent !== false
    const copy = copyOf(board, die)
    const gen = copy.generation
    const numeric = /^line:(\d+)$/.exec(at)
    const start = numeric ? Number(numeric[1]) : at === 'end' ? Math.max(copy.logBase, copy.logBase + copy.logTotal - 1) : copy.logBase
    const from = Math.max(0, start - before)
    const to = start + after
    const firstPage = Math.floor(from / CHUNK), lastPage = Math.floor(to / CHUNK)
    // A view's chunk is 1000 lines and a backend window 5000: the view is answered from the window that holds its
    // first page first; only a range that spans several windows (a jump or a long visible range) asks for the rest.
    // This keeps a scroll from starting more window reads than it can show.
    const windowsWanted = new Set<number>()
    for (let page = firstPage; page <= lastPage; page++) windowsWanted.add(Math.floor(page / BATCH))
    await Promise.all([...windowsWanted].map(w => windowContaining(copy, w * BATCH, gen, { urgent }).catch(() => false)))
    if (!alive(copy, gen)) throw new Error('日志已经变了，请重试')
    const logBase = copy.logBase || copy.meta?.base || 0
    const logEnd = copy.logTotal ? logBase + copy.logTotal : Infinity
    for (let page = firstPage; page <= lastPage; page++) {
      if (page * CHUNK + CHUNK <= logBase || page * CHUNK >= logEnd) continue
      if (!copy.chunks.get(page)?.length) throw new Error('这一段日志还没读到')
    }
    const lines: string[] = [], positions: string[] = [], numbers: number[] = []
    for (let number = from; number <= to; number++) {
      const line = lineOf(copy, number)
      if (!line) continue
      lines.push(line.text); positions.push(line.position ?? `line:${number}`); numbers.push(number)
    }
    const meta = copy.meta
    return {
      lines, numbers, positions, matched: lines.length, truncated: false,
      total: meta?.total ?? copy.logTotal, base: meta?.base ?? copy.logBase, origin: meta?.origin ?? copy.origin,
      ...(meta?.stamp !== undefined ? { stamp: meta.stamp } : {}),
      source: meta?.source ?? 'backend',
    } as LogResult
  }) as ReadWindow
  // Rows the view now shows: raise a queued window read from prefetch to foreground before its promise is waited on.
  reader.prefer = (at, before, after) => {
    const numeric = /^line:(\d+)$/.exec(at)
    if (!numeric) return
    const start = Number(numeric[1])
    const copy = copies.get(keyOf(board, die))
    if (!copy || copy.stop) return
    const from = Math.max(0, start - before), to = start + after
    const wanted = new Set<number>()
    for (let page = Math.floor(from / CHUNK); page <= Math.floor(to / CHUNK); page++) wanted.add(Math.floor(page / BATCH))
    for (const w of wanted) requestWindow(copy, w, copy.generation, { urgent: true })
  }
  // A new viewport replaces the old one: reads it queued for rows no longer in view become prefetches, so the current
  // viewport's needs start first and stale queued reads never starve the background fill.
  reader.demote = () => {
    const copy = copies.get(keyOf(board, die))
    if (!copy || copy.stop) return
    demote(copy)
    trimQueue(copy, copy.generation)
    pump(copy)
  }
  return reader
}

/** Lines that arrived at the log's tail: grow the partial last chunk a view holds, and drop a last chunk that was not
 *  complete before the log grew (it is read again when the view gets there). */
export function appendTailLines(copy: Copy, base: number, total: number, lines: string[], numbers?: number[], positions?: Array<string | null>): void {
  const oldBase = copy.logBase || copy.meta?.base || 0
  const oldTotal = copy.logTotal || copy.meta?.total || 0
  const oldEnd = oldBase + oldTotal
  // Take the lines into chunks the copy already holds (a view reads from them without another window read).
  if (numbers?.length) {
    lines.forEach((raw, index) => {
      const number = numbers[index]
      if (number === undefined) return
      const page = Math.floor(number / CHUNK)
      const held = copy.chunks.get(page)
      if (!held || held.some(line => line.number === number)) return
      const text = raw.length > 32 * 1024 ? `${raw.slice(0, 32 * 1024)} …` : raw
      held.push({ number, text, position: positions?.[index] ?? null })
      copy.bytes += 2 * text.length
    })
  }
  const newEnd = base + total
  if (newEnd > oldEnd && oldEnd > 0) {
    const page = Math.floor((oldEnd - 1) / CHUNK)
    const held = copy.chunks.get(page)
    if (held?.length) {
      const expected = Math.min(newEnd - 1, (page + 1) * CHUNK - 1)
      const last = held[held.length - 1]?.number ?? -1
      if (last < expected) {
        copy.chunks.delete(page)
        copy.bytes -= held.reduce((sum, line) => sum + 2 * line.text.length, 0)
      }
    }
  }
}

export function lineOf(copy: Copy, number: number): { number: number, text: string, position: string | null } | null {
  const lines = copy.chunks.get(Math.floor(number / CHUNK))
  if (!lines || !lines.length) return null
  // Binary search by line number (a chunk is ordered, and its first line need not be the page's first when the log's
  // base is not aligned to a chunk).
  let lo = 0, hi = lines.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const at = lines[mid]!.number
    if (at === number) return lines[mid]!
    if (at < number) lo = mid + 1
    else hi = mid - 1
  }
  return null
}

/** Fill a range in the background: newest window first, then backwards, jumping to where the person looks. */
export function fillRange(board: string, die: string | undefined, box: { base: number, total: number, origin?: string | null }): void {
  const copy = copyOf(board, die)
  fill(copy, box)
}

/** Tell the session where the person is looking, so the background fill reads that window next. */
export function focusLine(board: string, die: string | undefined, line: number | null): void {
  const copy = copies.get(keyOf(board, die))
  if (!copy) return
  copy.focus = line
  pump(copy)
}

export function fill(copy: Copy, box: { base: number, total: number, origin?: string | null }): void {
  if (box.total <= 0) { copy.target = { base: box.base, total: 0, origin: box.origin, generation: copy.generation }; return }
  copy.target = { base: box.base, total: box.total, origin: box.origin, generation: copy.generation }
  pump(copy)
}

export function neededPages(copy: Copy): { pages: number[], first: number, last: number } {
  const t = copy.target
  if (!t || t.total <= 0) return { pages: [], first: 0, last: -1 }
  const first = Math.floor(t.base / CHUNK)
  const last = Math.floor((t.base + t.total - 1) / CHUNK)
  const pages: number[] = []
  for (let page = first; page <= last; page++) if (!hasPage(copy, page)) pages.push(page)
  return { pages, first, last }
}

/** A scheduler of window reads for one session (bounded concurrency, foreground first, no retry spin):
 *  - a view's rows are foreground (`requestWindow(..., true)`): they start ahead of the background fill and never
 *    wait behind it, up to the session's total read bound;
 *  - the background fill (the rest of the selected range) reads the window nearest the focus (or the newest end)
 *    with a small pool, yielding whenever the view is waiting;
 *  - a failed window backs off exponentially and the scheduler keeps going on the other windows;
 *  - each window is read once however many callers wait for it. */

/** Remember a failed window and arrange one retry after a growing backoff. Never retries immediately: a slow or
 *  refused read must not spin the page's event loop (which is what a tight retry loop does in a browser). */
function failed(copy: Copy, w: number, gen: number): boolean {
  if (!alive(copy, gen)) return false
  const previous = copy.failures.get(w)
  const attempts = (previous?.attempts ?? 0) + 1
  const delay = Math.min(30_000, 500 * 2 ** Math.min(attempts - 1, 6))
  copy.failures.set(w, { attempts, until: Date.now() + delay })
  scheduleRetry(copy, gen)
  return false
}

function scheduleRetry(copy: Copy, gen: number): void {
  if (copy.retryTimer || copy.stop) return
  const now = Date.now()
  let next = Infinity
  // Only future retries get a timer; an entry that is already due is attempted now by `pump` or by the view's next
  // demand (and a failure there schedules the next, longer wait itself).
  for (const item of copy.failures.values()) if (item.until > now && item.until < next) next = item.until
  if (!Number.isFinite(next)) return
  const wait = Math.max(0, next - now)
  copy.retryTimer = setTimeout(() => {
    copy.retryTimer = null
    if (!alive(copy, gen)) return
    scheduleRetry(copy, gen)
    notify(copy)
    pump(copy)
  }, wait)
  // Node tests: do not keep the process alive for a retry timer.
  ;(copy.retryTimer as unknown as { unref?: () => void }).unref?.()
}

/** Total window reads running at once for a session, and how many of them may be background fill. */
const READ_LIMIT = 4
const BG_LIMIT = 2
/** Queued (not yet started) prefetch windows kept at once; farther ones are dropped and asked for again if needed. */
const QUEUED_PREFETCH = 4

/** A newer viewport arrived: earlier demands that have not started are only read-ahead now, so the new rows go first. */
function demote(copy: Copy): void {
  for (const job of copy.jobs.values()) if (job.priority === 2) job.priority = 1
}

/** Keep the queue short: drop the oldest queued prefetches when too many are waiting. */
function wantWindow(copy: Copy, w: number, gen: number, priority: 0 | 1 | 2, demand = false): WindowJob {
  let job = copy.jobs.get(w)
  if (!job || job.gen !== gen) {
    let resolve!: (ok: boolean) => void
    const promise = new Promise<boolean>(done => { resolve = done })
    job = { w, gen, priority: 0, at: 0, started: false, abort: null, promise, resolve }
    copy.jobs.set(w, job)
  }
  if (priority > job.priority && demand) job.at = ++copy.demands
  if (priority > job.priority) job.priority = priority
  return job
}

function trimQueue(copy: Copy, gen: number): void {
  const queued = [...copy.jobs.values()].filter(job => !job.started && job.gen === gen && job.priority === 1)
  if (queued.length <= QUEUED_PREFETCH) return
  queued.sort((a, b) => b.at - a.at)
  for (const job of queued.slice(QUEUED_PREFETCH)) {
    if (copy.jobs.get(job.w) === job) copy.jobs.delete(job.w)
    job.resolve(false)
  }
}

/** Give a slot to a waiting foreground demand by cancelling a lower-priority read that is running now. */
function preemptFor(copy: Copy, waiting: WindowJob): void {
  if (copy.active < READ_LIMIT || waiting.priority < 2) return
  // One cancellation is in flight at a time: its slot is freed as soon as the read ends, and another waiting demand
  // is served then without throwing away more reads than the view needs.
  for (const job of copy.jobs.values()) if (job.aborting) return
  const victim = [...copy.jobs.values()]
    .filter(job => job.started && job.gen === waiting.gen && job.priority < waiting.priority)
    .sort((a, b) => a.priority - b.priority || a.at - b.at)[0]
  if (!victim) return
  victim.aborting = true
  victim.abort?.abort()
}
/** Start every job there is room for: foreground (newest demand first), then background windows nearest the focus. */
function pump(copy: Copy): void {
  if (copy.stop) return
  const gen = copy.generation
  trimQueue(copy, gen)
  // 1. View demands already asked for: rows in view first, then rows read ahead.
  const demanded = [...copy.jobs.values()]
    .filter(job => !job.started && job.gen === gen && job.priority > 0)
    .sort((a, b) => b.priority - a.priority || b.at - a.at)
  for (const job of demanded) {
    if (copy.active >= READ_LIMIT) { preemptFor(copy, job); continue }
    startJob(copy, job)
  }
  // A waiting demand the total bound could not start (all slots are busy) leaves the background alone; while total
  // capacity remains, a view demand did start above, and the background pool fills its own slots beside it.
  if (demanded.some(job => !job.started)) return
  // 2. Background fill: only into its own slots.
  let bg = 0
  for (const job of copy.jobs.values()) if (job.started && job.gen === gen && job.priority === 0) bg++
  if (bg >= BG_LIMIT || copy.active >= READ_LIMIT) return
  const t = copy.target
  if (!t || t.generation !== gen || t.total <= 0) return
  const missing = neededPages(copy).pages
  if (!missing.length) return
  const now = Date.now()
  const around = copy.focus !== null ? Math.floor(copy.focus / CHUNK) : Math.floor((t.base + t.total - 1) / CHUNK)
  const windows = [...new Set(missing.map(page => Math.floor(page / BATCH)))]
    .filter(w => {
      if (copy.jobs.has(w) || windowComplete(copy, w)) return false
      const f = copy.failures.get(w)
      return !f || f.until <= now
    })
    .sort((a, b) => Math.abs(a - Math.floor(around / BATCH)) - Math.abs(b - Math.floor(around / BATCH)) || b - a)
  for (const w of windows) {
    if (bg >= BG_LIMIT || copy.active >= READ_LIMIT) break
    if (copy.jobs.has(w)) continue
    const job = wantWindow(copy, w, gen, 0)
    startJob(copy, job)
    bg++
  }
}

function startJob(copy: Copy, job: WindowJob): void {
  if (job.started) return
  job.started = true
  job.abort = new AbortController()
  copy.active++
  void loadWindow(copy, job.w, job.gen, job.abort.signal).then(ok => {
    copy.active = Math.max(0, copy.active - 1)
    if (copy.jobs.get(job.w) === job) copy.jobs.delete(job.w)
    job.resolve(ok)
    // A cancelled read (the view moved on, or a foreground demand took its slot): the view still showing those rows
    // asks again for what it needs; nothing was recorded as a failure.
    if (job.aborting && alive(copy, job.gen)) notify(copy)
    pump(copy)
  })
  // Load a failed read never rejects; guard anyway so the scheduler cannot be left with a dead slot.
  void job.promise.catch(() => {})
}

/** Request the server window `w` (lines w*5000 ..): memory, persistent store, then boardd. Foreground reads jump the
 *  background queue; a failed window resolves false (its retry is scheduled with backoff). */
export function requestWindow(copy: Copy, w: number, gen: number, options: { urgent?: boolean } = {}): Promise<boolean> {
  if (!alive(copy, gen)) return Promise.resolve(false)
  if (windowComplete(copy, w)) return Promise.resolve(true)
  const failed = copy.failures.get(w)
  if (failed && failed.until > Date.now()) return Promise.resolve(false)
  const priority: 1 | 2 = options.urgent === false ? 1 : 2
  // Rows in view are asked for because the person is looking at them: a failure wait yields to that demand once;
  // the next failure still backs off, so a dead backend is never retried in a tight loop.
  if (priority === 2) copy.failures.delete(w)
  const existing = copy.jobs.get(w)
  if (existing && existing.gen === gen) {
    if (priority > existing.priority) {
      // Even a read already running becomes a foreground read: rows in view are waiting on it, and it must not be
      // chosen as the read to cancel for another viewport's demand while they do.
      wantWindow(copy, w, gen, priority, true)
      pump(copy)
    }
    return existing.promise
  }
  const job = wantWindow(copy, w, gen, priority, true)
  pump(copy)
  return job.promise
}

/** The server-aligned window `w` (lines w*5000 .. w*5000+4999): memory, then the persistent store, then boardd. */
export function windowContaining(copy: Copy, page: number, gen: number, options: { urgent?: boolean } = {}): Promise<boolean> {
  return requestWindow(copy, Math.floor(page / BATCH), gen, options)
}

function beyondLog(copy: Copy, page: number): boolean {
  const total = copy.logTotal || (copy.meta?.total ?? 0)
  const base = copy.logBase || copy.meta?.base || 0
  // A page entirely before the log's first line (a buffer trimmed by the backend) has no lines to read either.
  if (page * CHUNK + CHUNK <= base) return true
  if (!total) return false
  return page * CHUNK >= base + total
}

/** Every client chunk of window `w` is already held (or lies past the log's end). */
function windowComplete(copy: Copy, w: number): boolean {
  const start = w * BATCH
  for (let p = start; p < start + BATCH; p++) if (!hasPage(copy, p) && !beyondLog(copy, p)) return false
  return true
}

async function loadWindow(copy: Copy, w: number, gen: number, signal: AbortSignal): Promise<boolean> {
  try {
    return await readWindow(copy, w, gen, signal)
  } catch (error) {
    if (!alive(copy, gen)) return false
    // A read cancelled to free its slot (the view moved, or foreground rows need it) is not a failure: no retry wait.
    if (signal.aborted) return false
    // Keep the failure quiet in the background (the view has its own hint); the retry timer will wake both.
    if (debugLogs()) console.warn('[logs] window read failed', w, (error as Error)?.message)
    return failed(copy, w, gen)
  }
}
const debugLogs = () => typeof localStorage !== 'undefined' && localStorage.getItem('boardlab.logs.debug') === '1'

async function readWindow(copy: Copy, w: number, gen: number, signal: AbortSignal): Promise<boolean> {
  const storage = copy.storage ?? chunkStorageNow()
  if (storage) copy.storage = storage
  // The whole server-aligned window, even before the log's size is known: the answer says its base and total too.
  const startLine = w * BATCH_LINES
  const startPage = w * BATCH
  const wanted: number[] = []
  for (let page = startPage; page < startPage + BATCH; page++) if (!hasPage(copy, page) && !beyondLog(copy, page)) wanted.push(page)
  if (!wanted.length) {
    if (windowComplete(copy, w)) return true
    return failed(copy, w, gen)
  }
  // 1. Persistent store (keyed by generation `origin`).
  let missing = wanted
  if (storage?.get && copy.origin) {
    const got = await Promise.all(wanted.map(page => storage.get!(copy.key, copy.origin!, page).catch(() => null)))
    if (!alive(copy, gen)) return false
    const before = missing.length
    got.forEach((stored, i) => {
      if (!stored || stored.origin !== copy.origin || !stored.lines?.length) return
      putPage(copy, wanted[i]!, stored.lines, false)
    })
    missing = wanted.filter(page => !hasPage(copy, page))
    if (missing.length < before) notify(copy)
  }
  if (!missing.length) { copy.failures.delete(w); return true }
  // 2. boardd: the whole server window in one request, split into client chunks.
  const meta = copy.meta
  const logBase = copy.logBase || meta?.base || 0
  const logTotal = copy.logTotal || meta?.total || 0
  if (logTotal && startLine >= logBase + logTotal) return true
  const after = logTotal ? Math.max(0, Math.min(BATCH_LINES - 1, logBase + logTotal - 1 - startLine)) : BATCH_LINES - 1
  const result: LogResult = await windowOf(copy.board, copy.die, `line:${startLine}`, 0, after, signal)
  if (!alive(copy, gen)) return false
  const responseOrigin = result.origin ?? copy.origin
  if (result.origin !== undefined && copy.origin !== null && result.origin !== copy.origin) {
    // The log moved under the read: its numbering is another log's now.
    invalidate(copy, result.base ?? copy.base, result.origin ?? null)
    notify(copy)
    return false
  }
  if (result.total !== undefined || result.base !== undefined) {
    const nextBase = result.base ?? copy.logBase, nextTotal = result.total ?? copy.logTotal
    const previousBase = copy.logBase || copy.meta?.base || 0, previousTotal = copy.logTotal || copy.meta?.total || 0
    if (copy.logTotal && nextTotal < copy.logTotal) {
      // The log was cut (its oldest lines went): what we hold is another log's numbering.
      invalidate(copy, nextBase, responseOrigin)
    } else if (previousTotal > 0 && nextBase === previousBase && nextTotal > previousTotal) {
      // The log grew: a partial last chunk held before the growth is no longer the whole page.
      const lastPage = Math.floor((previousBase + previousTotal - 1) / CHUNK)
      const held = copy.chunks.get(lastPage)
      const expected = Math.min(nextBase + nextTotal - 1, (lastPage + 1) * CHUNK - 1)
      if (held?.length && (held[held.length - 1]?.number ?? -1) < expected) {
        copy.chunks.delete(lastPage)
        copy.bytes -= held.reduce((sum, line) => sum + 2 * line.text.length, 0)
      }
    }
    copy.logBase = nextBase; copy.logTotal = nextTotal
    if (copy.meta) { copy.meta = { ...copy.meta, base: nextBase, total: nextTotal, ...(result.origin !== undefined ? { origin: responseOrigin } : {}) }; copy.metaAt = Date.now() }
  }
  if (result.origin !== undefined) copy.origin = result.origin
  if (copy.meta?.stamp === undefined && result.stamp !== undefined && copy.meta) copy.meta = { ...copy.meta, stamp: result.stamp }
  // Split the lines into client chunks (by line number), store each, and batch-write them to IndexedDB.
  const buckets = new Map<number, LocalPage['lines']>()
  result.lines.forEach((text, at) => {
    const number = result.numbers?.[at] ?? startLine + at
    const page = Math.floor(number / CHUNK)
    if (page < startPage || page >= startPage + BATCH) return
    let list = buckets.get(page)
    if (!list) { list = []; buckets.set(page, list) }
    list.push({ number, text, position: result.positions?.[at] ?? null })
  })
  if (!buckets.size) {
    // A window inside the log with no lines in it is a failed read, not an empty log: let the retry timer try again.
    const stillMissing = wanted.some(page => !hasPage(copy, page) && !beyondLog(copy, page))
    if (stillMissing) return failed(copy, w, gen)
  }
  const stored: Array<{ page: number, chunk: { base: number, total: number, origin: string, lines: LocalPage['lines'] } }> = []
  for (const [page, lines] of buckets) {
    putPage(copy, page, lines, true)
    if (copy.origin) stored.push({ page, chunk: { base: copy.logBase, total: copy.logTotal, origin: copy.origin, lines } })
  }
  copy.failures.delete(w)
  copy.at = Date.now()
  notify(copy)
  if (storage && stored.length) {
    if (storage.putMany) void storage.putMany(copy.key, copy.origin!, stored).catch(() => {})
    else for (const { page, chunk } of stored) void storage.put!(copy.key, copy.origin!, page, chunk).catch(() => {})
  }
  return buckets.size > 0 || !wanted.some(page => !hasPage(copy, page) && !beyondLog(copy, page))
}

export function putPage(copy: Copy, page: number, lines: LocalPage['lines'], touch: boolean): void {
  if (!lines.length) return
  const existing = copy.chunks.get(page)
  if (existing?.length) {
    // A grown chunk at the log's tail replaces the partial one; an equally full or fuller one is kept.
    if (existing.length >= lines.length) return
    copy.bytes -= existing.reduce((sum, line) => sum + 2 * line.text.length, 0)
    copy.chunks.delete(page)
  }
  copy.chunks.set(page, lines)
  copy.bytes += lines.reduce((sum, line) => sum + 2 * line.text.length, 0)
  if (touch) copy.at = Date.now()
  // Keep the memory bound: drop the oldest-inserted chunks when over it (the persistent store still holds them).
  if (copy.bytes > CACHE_BYTES) {
    for (const key of copy.chunks.keys()) {
      if (key === page) continue
      const list = copy.chunks.get(key)!
      copy.chunks.delete(key)
      copy.bytes -= list.reduce((sum, line) => sum + 2 * line.text.length, 0)
      if (copy.bytes <= CACHE_BYTES * 0.8) break
    }
  }
}

/** Forget a board's copy (its page went away, or a test starts clean). */
