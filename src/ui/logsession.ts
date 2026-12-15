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
/** Chunks read at once in the background fill (bounded, so the first screen is never queued behind the rest). */
const FILL_INFLIGHT = 2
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
  /** Server-aligned chunks (5000 lines) being fetched, and those already complete in memory. */
  windows: Map<number, Promise<boolean>>
  /** The range the background fill is working on. */
  target: { base: number, total: number, origin?: string | null, generation: number } | null
  filling: boolean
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
    windows: new Map(), target: null, filling: false, focus: null, view: null, hydrating: null,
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
    holds: page => copy.chunks.has(page),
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
    release: () => { copy.stop = true; copies.delete(copy.key) },
  }
}


export function alive(copy: Copy, gen: number): boolean { return !copy.stop && copy.generation === gen }

export function invalidate(copy: Copy, base: number, origin: string | null): void {
  copy.chunks.clear(); copy.bytes = 0; copy.windows.clear()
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
  if (!copy || !lines) return null
  return { base: copy.logBase || copy.base, total: copy.logTotal || copy.total, origin: copy.origin, lines }
}

/** Remember the bounds of a range scope (a boot picked by its line, or any range the view read itself). */
/** Read a window of the log for a view: served from the session's chunks (memory/IDB) and filled in server chunks. */
export function sessionReader(board: string, die?: string): ReadWindow {
  return async (at, before, after) => {
    const copy = copyOf(board, die)
    const gen = copy.generation
    const numeric = /^line:(\d+)$/.exec(at)
    const start = numeric ? Number(numeric[1]) : at === 'end' ? Math.max(copy.logBase, copy.logBase + copy.logTotal - 1) : copy.logBase
    const from = Math.max(0, start - before)
    const to = start + after
    const firstPage = Math.floor(from / CHUNK), lastPage = Math.floor(to / CHUNK)
    for (let page = firstPage; page <= lastPage; page++) await windowContaining(copy, page, gen).catch(() => false)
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
  kickFill(copy)
}

export function fill(copy: Copy, box: { base: number, total: number, origin?: string | null }): void {
  if (box.total <= 0) { copy.target = { base: box.base, total: 0, origin: box.origin, generation: copy.generation }; return }
  const same = copy.target && copy.target.base === box.base && copy.target.total === box.total && copy.target.generation === copy.generation
  copy.target = { base: box.base, total: box.total, origin: box.origin, generation: copy.generation }
  if (!same) kickFill(copy)
  else kickFill(copy)
}

export function neededPages(copy: Copy): { pages: number[], first: number, last: number } {
  const t = copy.target
  if (!t || t.total <= 0) return { pages: [], first: 0, last: -1 }
  const first = Math.floor(t.base / CHUNK)
  const last = Math.floor((t.base + t.total - 1) / CHUNK)
  const pages: number[] = []
  for (let page = first; page <= last; page++) if (!copy.chunks.has(page)) pages.push(page)
  return { pages, first, last }
}

/** One background pass: fetch missing windows nearest to the focus (or newest first), bounded concurrency. */
function kickFill(copy: Copy): void {
  if (copy.filling || copy.stop) return
  copy.filling = true
  const gen = copy.generation
  const run = async () => {
    try {
      for (;;) {
        if (copy.stop || copy.generation !== gen) return
        const t = copy.target
        if (!t || t.generation !== gen || t.total <= 0) return
        const { pages } = neededPages(copy)
        if (!pages.length) return
        // Group missing pages by server window and rank by distance from the focus (or the newest end).
        const around = copy.focus !== null ? Math.floor(copy.focus / CHUNK) : Math.floor((t.base + t.total - 1) / CHUNK)
        const windows = [...new Set(pages.map(page => Math.floor(page / BATCH)))]
          .sort((a, b) => Math.abs(a - Math.floor(around / BATCH)) - Math.abs(b - Math.floor(around / BATCH)) || b - a)
        const batch = windows.slice(0, FILL_INFLIGHT)
        const results = await Promise.all(batch.map(w => windowContaining(copy, w * BATCH, gen).catch(() => false)))
        if (!results.some(Boolean)) return
      }
    } finally { copy.filling = false }
  }
  void run().then(() => { if (!copy.stop && copy.generation === gen && neededPages(copy).pages.length && copy.target) kickFill(copy) })
}

/** The server-aligned window `w` (lines w*5000 .. w*5000+4999): memory, then the persistent store, then boardd. */
export function windowContaining(copy: Copy, page: number, gen: number): Promise<boolean> {
  const w = Math.floor(page / BATCH)
  if (alive(copy, gen)) {
    // Fast path: every client chunk of the window is already in memory.
    const startPage = w * BATCH
    let complete = true
    for (let p = startPage; p < startPage + BATCH; p++) {
      if (!copy.chunks.has(p) && !beyondLog(copy, p)) { complete = false; break }
    }
    if (complete && copy.chunks.has(page)) return Promise.resolve(true)
  }
  let running = copy.windows.get(w)
  if (!running) {
    running = loadWindow(copy, w, gen).finally(() => { if (copy.windows.get(w) === running) copy.windows.delete(w) })
    copy.windows.set(w, running)
  }
  return running
}
function beyondLog(copy: Copy, page: number): boolean {
  const total = copy.logTotal || (copy.meta?.total ?? 0)
  if (!total) return false
  const base = copy.logBase || copy.meta?.base || 0
  return page * CHUNK >= base + total
}

async function loadWindow(copy: Copy, w: number, gen: number): Promise<boolean> {
  const storage = copy.storage ?? chunkStorageNow()
  if (storage) copy.storage = storage
  // The whole server-aligned window, even before the log's size is known: the answer says its base and total too.
  const startLine = w * BATCH_LINES
  const startPage = w * BATCH
  const wanted: number[] = []
  for (let page = startPage; page < startPage + BATCH; page++) if (!copy.chunks.has(page) && !beyondLog(copy, page)) wanted.push(page)
  if (!wanted.length) return true
  // 1. Persistent store (keyed by generation `origin`).
  let missing = wanted
  if (storage?.get && copy.origin) {
    const got = await Promise.all(wanted.map(page => storage.get!(copy.key, copy.origin!, page).catch(() => null)))
    if (!alive(copy, gen)) return false
    const before = missing.length
    got.forEach((stored, i) => {
      if (!stored || stored.origin !== copy.origin) return
      putPage(copy, wanted[i]!, stored.lines, false)
    })
    missing = wanted.filter(page => !copy.chunks.has(page))
    if (missing.length < before) notify(copy)
  }
  if (!missing.length) return true
  // 2. boardd: the whole server window in one request, split into client chunks.
  const meta = copy.meta
  const logBase = copy.logBase || meta?.base || 0
  const logTotal = copy.logTotal || meta?.total || 0
  if (logTotal && startLine >= logBase + logTotal) return true
  const after = logTotal ? Math.max(0, Math.min(BATCH_LINES - 1, logBase + logTotal - 1 - startLine)) : BATCH_LINES - 1
  const result: LogResult = await windowOf(copy.board, copy.die, `line:${startLine}`, 0, after)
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
    if (copy.logTotal && nextTotal < copy.logTotal) {
      // The log was cut (its oldest lines went): what we hold is another log's numbering.
      invalidate(copy, nextBase, responseOrigin)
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
  const stored: Array<{ page: number, chunk: { base: number, total: number, origin: string, lines: LocalPage['lines'] } }> = []
  for (const [page, lines] of buckets) {
    putPage(copy, page, lines, true)
    if (copy.origin) stored.push({ page, chunk: { base: copy.logBase, total: copy.logTotal, origin: copy.origin, lines } })
  }
  copy.at = Date.now()
  notify(copy)
  if (storage && stored.length) {
    if (storage.putMany) void storage.putMany(copy.key, copy.origin!, stored).catch(() => {})
    else for (const { page, chunk } of stored) void storage.put!(copy.key, copy.origin!, page, chunk).catch(() => {})
  }
  return buckets.size > 0
}

/** One client chunk (1000 lines): for a log whose size is not known yet (an older boardd), it answers the shape too. */
async function loadChunk(copy: Copy, page: number, gen: number): Promise<boolean> {
  const storage = copy.storage
  const startLine = page * CHUNK
  if (storage?.get && copy.origin) {
    const stored = await storage.get(copy.key, copy.origin, page).catch(() => null)
    if (!alive(copy, gen)) return false
    if (stored && stored.origin === copy.origin) { putPage(copy, page, stored.lines, false); notify(copy); return true }
  }
  if (!alive(copy, gen)) return false
  const result = await windowOf(copy.board, copy.die, `line:${startLine}`, 0, CHUNK - 1)
  if (!alive(copy, gen)) return false
  const responseOrigin = result.origin ?? copy.origin
  if (result.origin !== undefined && copy.origin !== null && result.origin !== copy.origin) {
    invalidate(copy, result.base ?? copy.base, result.origin ?? null)
    notify(copy)
    return false
  }
  const nextBase = result.base ?? copy.logBase, nextTotal = result.total ?? copy.logTotal
  if (copy.logTotal && nextTotal < copy.logTotal) invalidate(copy, nextBase, responseOrigin)
  copy.logBase = nextBase; copy.logTotal = nextTotal
  if (result.origin !== undefined) copy.origin = result.origin
  if (copy.base === 0 && copy.total === 0 && nextTotal) { copy.base = nextBase; copy.total = nextTotal }
  if (copy.meta) copy.meta = { ...copy.meta, base: nextBase, total: nextTotal, ...(responseOrigin !== null ? { origin: responseOrigin } : {}), ...(result.stamp !== undefined ? { stamp: result.stamp } : {}) }
  else copy.meta = { source: result.source, base: nextBase, total: nextTotal, origin: responseOrigin, ...(result.stamp !== undefined ? { stamp: result.stamp } : {}) }
  copy.metaAt ||= Date.now()
  const lines: LocalPage['lines'] = []
  result.lines.forEach((text, at) => {
    const number = result.numbers?.[at] ?? startLine + at
    if (Math.floor(number / CHUNK) === page) lines.push({ number, text, position: result.positions?.[at] ?? null })
  })
  if (!lines.length) return false
  putPage(copy, page, lines, true)
  copy.at = Date.now()
  notify(copy)
  if (storage && copy.origin) {
    void storage.put(copy.key, copy.origin, page, { base: copy.logBase, total: copy.logTotal, origin: copy.origin, lines }).catch(() => {})
  }
  return true
}

export function putPage(copy: Copy, page: number, lines: LocalPage['lines'], touch: boolean): void {
  if (copy.chunks.has(page)) return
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
