/**
 * A board's last day of log, read into the browser as the board's page opens, so the 日志 tab and the boot jump are
 * there when a person asks for them instead of reading chunk after chunk from boardd first.
 *
 * The copy is per board (and chip) and lives in this module as chunks (`logview.ts`'s CHUNK), keyed by the log's
 * generation (`origin`, the stable position of its oldest kept line): the log grows at its end without changing its
 * numbering, and only when its oldest lines are purged (or the log is cut) does the generation change and the copy
 * become another log's. The copy is read tail first (the lines a person opens a log for) and then backwards, a few
 * chunks at a time, until it reaches the day or its budget; what it read is also written to the page's persistent
 * chunk store, so the next visit renders at once without a request.
 */
import type { LogResult } from 'boardlab-core/shared/types.ts'
import { call } from './api.ts'
import { bootMarks, type BootLine } from './boots.ts'
import { CHUNK, MAX_BYTES, type LocalPage } from './logview.ts'
import { browserChunkStorage, chunkStorageNow, type ChunkStorage } from './logstore.ts'

/** How far back a board's page prefetches: the range the 日志 tab opens on. */
export const PREPARE_MS = 24 * 60 * 60_000
/** At most this much text is kept for one board, two bytes a character (the view's own bound, `MAX_BYTES`). */
const CACHE_BYTES = MAX_BYTES
/** The whole copy is checked again rather than served after this long: a board's log can be busy while nobody watches. */
const FRESH_MS = 10 * 60_000
/** Chunks read at once in the background (bounded, so the first screen is never queued behind the rest). */
const FILL_INFLIGHT = 3

const copies = new Map<string, Copy>()

interface Copy {
  key: string
  board: string
  die: string | undefined
  /** The log's first line and how many it holds, as the copy's reads said. */
  base: number
  total: number
  origin: string | null
  /** The lines read, by chunk: chunk `n` holds lines `n * CHUNK` .. `n * CHUNK + CHUNK - 1`. */
  chunks: Map<number, LocalPage['lines']>
  /** Every boot line of the log, as `api/logs?marks=1` lists them: a jump to a boot needs no read of its own. */
  boots: BootLine[]
  bytes: number
  /** Where the copy begins: the first line read (tail first, so this is the later part of the window). */
  from: number
  /** The time range it was read for, and when (a range's own answer, not `since` recomputed). */
  span: { since?: string, until?: string }
  /** Bumped every time the range is read afresh: reads begun under an older number write nothing. */
  generation: number
  at: number
  /** When its size and boot lines were last asked for again (`refreshLogCopy`). */
  refreshed: number
  ready: Promise<void> | null
  /** Stops the reads of a copy the page no longer wants (another board, or this one read again). */
  stop: boolean
  storage: ChunkStorage | null
}

const keyOf = (board: string, die?: string) => `${board}\0${die ?? ''}`
const listeners = new Set<(board: string, die?: string) => void>()

/** Told whenever a board's copy has more lines (so a view drawing it can take them). Returns the unsubscribe. */
export function onLogCopy(fn: (board: string, die?: string) => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/** The copy a board's page has for its log: lines by chunk, from where it starts to the log's end. */
export interface LogCopy {
  /** The log's size when the copy was read: line `n` of the log is line `n` of the copy. */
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
  /** The first line the copy holds. */
  first: number
  /** Whether the copy is still being read. */
  reading(): boolean
  /** The persistent store it also writes to (when open). */
  storage(): ChunkStorage | null
  /** Reads begun are stopped, and what was read is let go: the board's page went away. */
  release(): void
}

/** The copy of a board's log, if its page has begun one. */
export function logCopy(board: string, die?: string): LogCopy | null {
  const copy = copies.get(keyOf(board, die))
  return copy ? view(copy) : null
}

function view(copy: Copy): LogCopy {
  return {
    base: copy.base, total: copy.total, origin: copy.origin, span: copy.span, boots: copy.boots, first: copy.from,
    holds: page => copy.chunks.has(page),
    page(page) {
      const lines = copy.chunks.get(page)
      return lines ? { base: copy.base, total: copy.total, origin: copy.origin, lines } : null
    },
    reading: () => !!copy.ready && !copy.stop,
    storage: () => copy.storage,
    release: () => { copy.stop = true; copies.delete(copy.key) },
  }
}

/**
 * Start reading the last day of a board's log into the browser (a board's page opening): first its meta and the newest
 * chunk (so the log's first screen is there at once), then the chunks before it, a few at a time, until the window or
 * the copy's budget is reached. A copy read a moment ago is kept and only added to. The promise settles when this
 * start's reads have begun (it does not wait for the whole log).
 */
export function prepareLog(board: string, die?: string): Promise<void> {
  const key = keyOf(board, die)
  const known = copies.get(key)
  if (known && !known.stop) {
    if (known.ready) return known.ready
    if (Date.now() - known.at < FRESH_MS) return Promise.resolve()
    return readMore(known)
  }
  const since = new Date(Date.now() - PREPARE_MS)
  const copy: Copy = {
    key, board, die, base: 0, total: 0, origin: null, chunks: new Map(), boots: [], bytes: 0, from: Infinity,
    span: { since: stampOf(since) }, generation: 0, at: Date.now(), refreshed: 0, ready: null, stop: false, storage: chunkStorageNow(),
  }
  copies.set(key, copy)
  const ready = readRange(copy).finally(() => { copy.ready = null })
  copy.ready = ready
  return ready
}

/** An old copy of the same range: checked afresh, adding chunks in front of the ones it holds. */
function readMore(copy: Copy): Promise<void> {
  const ready = readRange(copy).finally(() => { copy.ready = null })
  copy.ready = ready
  return ready
}

const REFRESH_MS = 15_000
/**
 * Ask boardd again for the copy's size and its boot lines, and no lines: small answers, so a view redrawn at once (the
 * console's screen cleared, the log tab reopened) draws the boots the log has now, without waiting for the whole range
 * to be read again. A copy read a moment ago is left as it is.
 */
export function refreshLogCopy(board: string, die?: string): Promise<void> {
  const copy = copies.get(keyOf(board, die))
  // No copy: the board's page has not read one (or let it go), and a console's clear must not start reading a day of log
  // for a view nobody opened. The log tab prepares its own copy when it is shown.
  if (!copy || copy.stop) return Promise.resolve()
  const now = Date.now()
  if (copy.ready || now - copy.refreshed < REFRESH_MS) return copy.ready ?? Promise.resolve()
  copy.refreshed = now
  const generation = copy.generation
  const alive = () => !copy.stop && copy.generation === generation
  return Promise.all([
    boundsOf(board, die, copy.span).then(bounds => {
      if (!alive()) return
      const total = bounds.total ?? 0, base = bounds.base ?? 0, origin = bounds.origin ?? null
      copy.at = Date.now()
      // The range moved (the log grew into it, or its start fell off): what was read by number no longer holds.
      if (base !== copy.base || origin !== copy.origin) { copy.chunks.clear(); copy.bytes = 0; copy.from = Infinity; copy.base = base; copy.total = total; copy.origin = origin }
      else if (total !== copy.total) copy.total = total
      else return
      for (const fn of listeners) fn(board, die)
    }),
    bootsOf(board, die).then(result => {
      if (!alive() || !Array.isArray(result.marks)) return
      copy.boots = result.marks
      for (const fn of listeners) fn(board, die)
    }),
  ]).then(() => undefined, () => undefined)
}

/** The stamp a range is written in, as `logs.rangeOf` writes it. */
function stampOf(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`
}

/**
 * Read the copy's time range: the meta of its bounds, then the newest chunk first, then the chunks before it in a
 * small window of concurrent reads, until the window's start or the budget is reached. Chunks the persistent store
 * already holds are taken from there (no request); the rest are read once and stored.
 */
async function readRange(copy: Copy): Promise<void> {
  const { board, die } = copy
  const generation = ++copy.generation
  const alive = () => !copy.stop && copy.generation === generation
  try {
    copy.storage ??= chunkStorageNow()
    const bounds = await boundsOf(board, die, copy.span)
    if (!alive()) return
    const total = bounds.total ?? 0
    const base = bounds.base ?? 0
    const origin = bounds.origin ?? null
    if (base !== copy.base || origin !== copy.origin) { copy.chunks.clear(); copy.bytes = 0; copy.from = Infinity }
    copy.base = base
    copy.total = total
    copy.origin = origin
    void bootsOf(board, die).then(result => {
      if (!alive() || !Array.isArray(result.marks)) return
      copy.boots = result.marks
      for (const fn of listeners) fn(board, die)
    }, () => undefined)
    void bootMarks(board, die).catch(() => undefined)
    if (!total) return
    const firstChunk = Math.floor(copy.base / CHUNK)
    const lastChunk = Math.floor((copy.base + copy.total - 1) / CHUNK)
    patchStorage(copy)
    // The newest chunk first, so the log's first screen is there as soon as possible.
    const newest = await ensureChunk(copy, lastChunk, alive)
    if (!alive()) return
    if (!newest) return
    // The chunks before it, a few at a time from the newest back, until the window's start or the budget.
    let chunk = lastChunk - 1
    while (alive() && chunk >= firstChunk && copy.bytes < CACHE_BYTES) {
      const batch: number[] = []
      for (let i = 0; i < FILL_INFLIGHT && chunk - i >= firstChunk; i++) {
        const index = chunk - i
        if (!copy.chunks.has(index)) batch.push(index)
      }
      if (!batch.length) { chunk -= FILL_INFLIGHT; continue }
      const got = await Promise.all(batch.map(index => ensureChunk(copy, index, alive)))
      if (!alive()) return
      if (got.every(item => !item)) break
      chunk -= batch.length
    }
  } catch {
    // boardd did not answer (an older one with no window read, a log too large to carry): the copy is what it is, and
    // the log view reads what it does not hold as it always did.
  }
}

/** Keep the persistent store in step with this generation: chunks of an older one of this log are dropped. */
function patchStorage(copy: Copy): void {
  const storage = copy.storage
  if (!storage || !copy.origin) return
  void storage.keep(copy.key, copy.origin).catch(() => {})
}

/** One chunk of the copy (from memory, the persistent store or boardd); null when it could not be had. */
async function ensureChunk(copy: Copy, index: number, alive: () => boolean): Promise<boolean> {
  const held = copy.chunks.get(index)
  if (held) return true
  const start = index * CHUNK
  if (start >= copy.base + copy.total) return false
  const storage = copy.storage
  if (storage && copy.origin) {
    try {
      const stored = await storage.get(copy.key, copy.origin, index)
      if (!alive()) return false
      if (stored && stored.origin === copy.origin && stored.base === copy.base && stored.total <= copy.total) {
        copy.chunks.set(index, stored.lines)
        copy.bytes += stored.lines.reduce((sum, line) => sum + 2 * line.text.length, 0)
        copy.from = Math.min(copy.from, stored.lines[0]?.number ?? copy.from)
        notify(copy)
        return true
      }
    } catch { /* fall through to boardd */ }
  }
  const result = await windowOf(copy.board, copy.die, `line:${start}`, 0, CHUNK - 1)
  if (!alive()) return false
  if ((result.base ?? 0) !== copy.base || (result.origin ?? null) !== copy.origin) {
    // The log moved under the read: the copy's numbering no longer holds.
    copy.chunks.clear(); copy.bytes = 0; copy.from = Infinity
    return false
  }
  const lines = (result.lines ?? []).flatMap((text, at) => {
    const number = result.numbers?.[at]
    return number === undefined ? [] : [{ number, text, position: result.positions?.[at] ?? null }]
  }).filter(line => Math.floor(line.number / CHUNK) === index)
  if (!lines.length) return false
  copy.chunks.set(index, lines)
  copy.bytes += lines.reduce((sum, line) => sum + 2 * line.text.length, 0)
  copy.from = Math.min(copy.from, lines[0]!.number)
  copy.at = Date.now()
  if (storage && copy.origin) void storage.put(copy.key, copy.origin, index, { base: copy.base, total: copy.total, origin: copy.origin, lines }).catch(() => {})
  notify(copy)
  return true
}

function notify(copy: Copy): void { for (const fn of listeners) fn(copy.board, copy.die) }

/** Forget a board's copy (its page went away, or a test starts clean). */
export function forgetLogCopy(board?: string, die?: string): void {
  if (board === undefined) { for (const copy of copies.values()) copy.stop = true; copies.clear(); return }
  const copy = copies.get(keyOf(board, die))
  if (copy) copy.stop = true
  copies.delete(keyOf(board, die))
}

const at = (board: string, die?: string) => `board=${encodeURIComponent(board)}${die ? `&die=${encodeURIComponent(die)}` : ''}`
/** Where the copy's range's lines are (`api/logs?bounds=1`): its first line number, how many it holds, the log's size. */
const boundsOf = (board: string, die: string | undefined, span: { since?: string, until?: string }) => {
  const p = new URLSearchParams({ board, ...(die ? { die } : {}), bounds: '1' })
  if (span.since) p.set('since', span.since)
  if (span.until) p.set('until', span.until)
  return call<LogResult>('GET', `api/logs?${p}`)
}
/** Every boot line of the log (`api/logs?marks=1`), read once with the copy so a jump to a boot needs no read. */
const bootsOf = (board: string, die?: string) => call<LogResult & { marks?: BootLine[] }>('GET', `api/logs?board=${encodeURIComponent(board)}${die ? `&die=${encodeURIComponent(die)}` : ''}&marks=1`)
/** The lines of one chunk: `after` lines from `at`. */
const windowOf = (board: string, die: string | undefined, at: string, before: number, after: number) => {
  const p = new URLSearchParams({ board, ...(die ? { die } : {}), at, before: String(before), after: String(after) })
  return call<LogResult>('GET', `api/logs?${p}`)
}

/** Open the page's persistent store ahead of a view that will want it (the board page opening). */
export function openLogStorage(): Promise<ChunkStorage> { return browserChunkStorage() }
