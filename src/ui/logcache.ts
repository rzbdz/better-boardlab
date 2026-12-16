/**
 * A board's log kept in the browser for the session, and across reloads in the persistent chunk store:
 *
 * - `meta`, the bounds of time ranges, the boot lines and the boot records are cached in memory (stale-while-revalidate)
 *   and in IndexedDB, so opening the log tab again — after another tab, another page, or a reload — draws at once and
 *   fails nothing over the network to do it;
 * - lines are cached in aligned chunks of `CHUNK` lines, read from boardd in server-aligned windows (up to `BATCH`
 *   chunks, 5000 lines, per backend call), shared across every view of the same board, written to memory and in batches
 *   to IndexedDB;
 * - a selected range (the last day when a board's page opens, or the range/boot picked in the log tab) is filled in the
 *   background from the newest chunk back, after the newest screen is there: a person scrolling anywhere in the range
 *   finds rows already cached;
 * - a generation (`origin`) of the log owns its chunks: while the log only grows the numbering holds; when its oldest
 *   lines are purged (origin moves) the old chunks are dropped.
 *
 * Every frontend can use it: it knows nothing of pages, only boards, ranges, chunks and boot records.
 */
import type { BootLine } from './boots.ts'
import type { BootRecord, LogMeta, LogResult } from 'boardlab-core/shared/types.ts'
import { bootMarks } from './boots.ts'
import { CHUNK } from './logview.ts'
import { browserChunkStorage, chunkStorageNow, type ChunkStorage } from './logstore.ts'
import { boundsOf, bootsOf, logsMeta, recordsOf } from './logapi.ts'

/** A range's bounds read in flight (per scope): a view and `prepareLog` asking at once share one request. */
const boundsReads = new Map<string, Promise<BoundsBox | null>>()
import {
  BATCH, BATCH_LINES, BOOTS_TTL, BOUNDS_TTL, FRESH_MS, META_TTL, PREPARE_MS, RECORDS_TTL,
  alive, appendTailLines as appendTail, cachedPage, copyOf, copies, fill, focusLine, invalidate, keyOf, lineOf, makeCopy, notify, onCopyCreated,
  sessionReader, stopCopy, view, windowContaining, type BoundsBox, type Copy, type LogCopy, type ViewState,
} from './logsession.ts'

export { BATCH, BATCH_LINES, PREPARE_MS, cachedPage, focusLine, onLogCopy, sessionReader } from './logsession.ts'
export type { BoundsBox, LogCopy, ViewState } from './logsession.ts'
export { fillRange } from './logsession.ts'

/** Lines that arrived at the log's tail: keep them in the session's chunks so the view draws them without a read. */
export function appendTailLines(board: string, die: string | undefined, base: number, total: number, lines: string[], numbers?: number[], positions?: Array<string | null>): void {
  const copy = copies.get(keyOf(board, die))
  if (copy && !copy.stop) appendTail(copy, base, total, lines, numbers, positions)
}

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


/** Waits for the persistent store (memory-only after the first time). A view mounting after a reload waits on this
 *  before treating itself as a cold start, so restored bounds and lines draw without a veil. */
export function whenHydrated(board: string, die?: string): Promise<void> {
  const copy = copies.get(keyOf(board, die))
  if (!copy) return Promise.resolve()
  return copy.hydrating ?? Promise.resolve()
}
export function cachedView(board: string, die?: string): ViewState | null {
  return copies.get(keyOf(board, die))?.view ?? null
}
export function noteView(board: string, die: string | undefined, view: ViewState): void {
  const copy = copyOf(board, die)
  const prev = copy.view
  if (prev && prev.range === view.range && prev.since === view.since && prev.until === view.until && prev.bootId === view.bootId && prev.bootDate === view.bootDate) return
  copy.view = { ...view }
  if (copy.storage?.putMeta) void copy.storage.putMeta(copy.key, 'view', copy.view).catch(() => {})
}
export function metaFresh(board: string, die?: string): boolean {
  const copy = copies.get(keyOf(board, die))
  return !!copy?.meta && Date.now() - copy.metaAt < META_TTL
}

/** Synchronous cache views: what the session already knows, without waiting on the network. */
export function cachedMeta(board: string, die?: string): LogMeta | null {
  return copies.get(keyOf(board, die))?.meta ?? null
}
export function cachedBounds(board: string, die: string | undefined, scope: string): BoundsBox | null {
  return copies.get(keyOf(board, die))?.bounds.get(scope) ?? null
}
export function cachedRecords(board: string, die?: string): readonly BootRecord[] {
  return copies.get(keyOf(board, die))?.records ?? []
}
export function cachedBoots(board: string, die?: string): readonly BootLine[] {
  return copies.get(keyOf(board, die))?.boots ?? []
}
/** The session's load state (`at` when it last read anything): tells a view whether the cache holds lines to show. */
export function sessionHasLines(board: string, die?: string): boolean {
  const copy = copies.get(keyOf(board, die))
  return !!copy && copy.chunks.size > 0
}

/** Whether the session holds lines for a range's rows (at least one chunk covering it), for a veil that lifts at once. */
export function sessionHasRange(board: string, die?: string, base = 0, total = 0): boolean {
  const copy = copies.get(keyOf(board, die))
  if (!copy || !copy.chunks.size) return false
  if (total <= 0) return false
  return copy.chunks.has(Math.floor(base / CHUNK)) || copy.chunks.has(Math.floor((base + total - 1) / CHUNK))
}

/** Whether the session has metadata for the board's log (its first paint knows how long it is). */
export function sessionHasMeta(board: string, die?: string): boolean {
  return !!copies.get(keyOf(board, die))?.meta
}

/**
 * Show a range (or boot) in the session: its bounds come from the cache when fresh, else from boardd; once known the
 * range becomes the copy's shown range and the background fill reads it, newest first. Returns the bounds (or the old
 * cached one when the read failed).
 */
export async function selectRange(board: string, die: string | undefined, span: { since?: string, until?: string }, scope: string, force = false): Promise<BoundsBox | null> {
  const copy = copyOf(board, die)
  const gen = copy.generation
  copy.span = span
  const box = await loadBounds(copy, span, scope, gen, force)
  if (box && alive(copy, gen)) applyRange(copy, box)
  return box ?? copy.bounds.get(scope) ?? null
}

/** Show a cached range at once (a tab reopened on the same range): sets the shown range and starts its fill. */
export function showCachedRange(board: string, die: string | undefined, scope: string): BoundsBox | null {
  const copy = copies.get(keyOf(board, die))
  if (!copy || copy.stop) return null
  const box = copy.bounds.get(scope)
  if (!box) return null
  applyRange(copy, box)
  return box
}

function applyRange(copy: Copy, box: BoundsBox): void {
  const nextOrigin = box.origin ?? copy.origin
  const moved = copy.base !== box.base || copy.total !== box.total || copy.origin !== nextOrigin
  copy.base = box.base; copy.total = box.total; copy.origin = nextOrigin
  fill(copy, { base: box.base, total: box.total, origin: box.origin })
  if (moved) notify(copy)
}

/** Keep the session in step with the tail stream's meta (the log grew, or was cut): returns whether the log moved. */
export function noteTail(board: string, die: string | undefined, meta: { base?: number, total?: number, origin?: string | null, source?: LogMeta['source'], stamp?: string | null }): boolean {
  const copy = copies.get(keyOf(board, die))
  if (!copy || copy.stop) return false
  const base = meta.base ?? copy.logBase, total = meta.total ?? copy.logTotal
  const origin = meta.origin !== undefined ? meta.origin : copy.origin
  const moved = (copy.origin !== null && origin !== null && origin !== copy.origin) || (copy.logTotal > 0 && total < copy.logTotal)
  if (moved) {
    invalidate(copy, base, origin ?? null)
    copy.base = Math.max(base, copy.base); copy.total = Math.max(0, base + total - copy.base)
    notify(copy)
    return true
  }
  copy.logBase = base; copy.logTotal = total
  if (origin !== null && copy.origin === null) copy.origin = origin
  if (copy.meta) {
    const next = { ...copy.meta, base, total, origin: origin ?? copy.meta.origin, ...(meta.source ? { source: meta.source } : {}), ...(meta.stamp !== undefined ? { stamp: meta.stamp } : {}) }
    const changed = next.base !== copy.meta.base || next.total !== copy.meta.total || next.origin !== copy.meta.origin || next.source !== copy.meta.source || next.stamp !== copy.meta.stamp
    copy.meta = next; copy.metaAt = Date.now()
    if (changed) notify(copy)
  }
  return false
}

/** Write the meta a view's own `/api/logs?meta=1` answer reported into the session. */
export function noteMeta(board: string, die: string | undefined, meta: LogMeta): void {
  const copy = copyOf(board, die)
  const prev = copy.meta
  copy.meta = meta; copy.metaAt = Date.now()
  copy.logBase = meta.base; copy.logTotal = meta.total
  if (meta.origin != null && copy.origin === null) copy.origin = meta.origin
  if (prev && ((prev.origin ?? null) !== (meta.origin ?? null) || prev.base !== meta.base || meta.total < prev.total)) {
    copy.chunks.clear(); copy.bytes = 0
  }
  if (copy.storage?.putMeta) void copy.storage.putMeta(copy.key, 'meta', meta).catch(() => {})
  notify(copy)
}

/** Take a `/api/boots` answer from a view (or read it through the session's cache path). */
export function noteRecords(board: string, die: string | undefined, records: BootRecord[]): void {
  const copy = copyOf(board, die)
  copy.records = records; copy.recordsAt = Date.now()
  if (copy.storage?.putMeta) void copy.storage.putMeta(copy.key, 'records', { list: records }).catch(() => {})
  notify(copy)
}
export function noteBoots(board: string, die: string | undefined, boots: BootLine[]): void {
  const copy = copyOf(board, die)
  copy.boots = boots; copy.bootsAt = Date.now()
  if (copy.storage?.putMeta) void copy.storage.putMeta(copy.key, 'boots', { list: boots }).catch(() => {})
  notify(copy)
}

/** Restore metadata kept from an earlier visit (a reload): the first paint then knows the shape and ranges at once. */
async function hydrate(copy: Copy): Promise<void> {
  if (copy.hydrated) return
  try {
    copy.storage ??= chunkStorageNow() ?? await browserChunkStorage().catch(() => null)
    const storage = copy.storage
    if (!storage?.getMeta) return
    const [meta, bounds, boots, records, view] = await Promise.all([
      storage.getMeta(copy.key, 'meta').catch(() => null),
      storage.getMeta(copy.key, 'bounds').catch(() => null),
      storage.getMeta(copy.key, 'boots').catch(() => null),
      storage.getMeta(copy.key, 'records').catch(() => null),
      storage.getMeta(copy.key, 'view').catch(() => null),
    ])
    if (copy.stop) return
    let changed = false
    const savedMeta = meta as (LogMeta & { metaAt?: number } | null)
    if (savedMeta && typeof savedMeta === 'object' && !copy.meta) {
      copy.meta = savedMeta; copy.metaAt = Date.now() - META_TTL // stale: shown now, refreshed in the background
      copy.logBase = savedMeta.base ?? 0; copy.logTotal = savedMeta.total ?? 0
      changed = true
    }
    const savedBounds = bounds as { map?: Record<string, BoundsBox> } | null
    if (savedBounds?.map && !copy.bounds.size) {
      for (const [key, box] of Object.entries(savedBounds.map)) if (box && typeof box.base === 'number') copy.bounds.set(key, { ...box, at: Date.now() - BOUNDS_TTL })
      changed = true
    }
    const savedBoots = boots as { list?: BootLine[], base?: number } | null
    if (savedBoots?.list && !copy.boots.length) { copy.boots = savedBoots.list; copy.bootsAt = 0; changed = true }
    const savedRecords = records as { list?: BootRecord[] } | null
    if (savedRecords?.list && !copy.records.length) { copy.records = savedRecords.list; copy.recordsAt = 0; changed = true }
    const savedView = view as ViewState | null
    if (savedView && !copy.view && typeof savedView.range === 'string') { copy.view = savedView; changed = true }
    if (changed) notify(copy)
  } catch { /* the store is a cache: no metadata is only a slower first paint */ }
  finally { copy.hydrated = true }
}

/**
 * Start reading the last day of a board's log into the browser (a board's page opening): bounds, the newest window,
 * then the rest of the range in the background. A copy read a moment ago is kept and only added to. The promise settles
 * when this start's first window is there (it does not wait for the whole range).
 */
export function prepareLog(board: string, die?: string): Promise<void> {
  const copy = copyOf(board, die)
  // The session outlives the board page: a copy read a moment ago (a page reopened, a tab switched) is kept as it is,
  // and the log is read again only when its last read is old.
  if (copy.ready) return copy.ready
  if (Date.now() - copy.at < FRESH_MS && !copy.stop && copy.chunks.size > 0) return Promise.resolve()
  const since = new Date(Date.now() - PREPARE_MS)
  const prevSpan = copy.span
  copy.span = { since: stampOf(since) }
  const gen = ++copy.generation
  const stale = Date.now() - copy.at >= FRESH_MS
  const ready = (async () => {
    try {
      copy.storage ??= chunkStorageNow() ?? await browserChunkStorage().catch(() => null)
      // Bounds restored from the persistent store draw at once; the network revalidates them in the background.
      const had = copy.bounds.get('range:1440')
      if (had && had.total > 0) {
        copy.base = had.base; copy.total = had.total; copy.origin = had.origin
        fill(copy, { base: had.base, total: had.total, origin: had.origin })
      }
      const box = had && !stale ? had : await loadBounds(copy, copy.span, 'range:1440', gen, true)
      if (!box || !alive(copy, gen)) return
      const { base, total } = box
      const moved = copy.base !== base || copy.total !== total || copy.origin !== box.origin
      copy.base = base; copy.total = total; copy.origin = box.origin
      if (moved || !had) fill(copy, { base, total, origin: box.origin })
      if (!total) return
      // The newest window first, so the log's first screen is there as soon as possible; the rest is background.
      const last = Math.floor((base + total - 1) / CHUNK)
      await windowContaining(copy, last, gen).catch(() => false)
    } catch { /* the log view reads what the copy does not hold */ }
  })().finally(() => { if (copy.ready === ready) copy.ready = null })
  copy.ready = ready
  void loadMeta(copy, gen).catch(() => {})
  void loadBoots(copy, gen).catch(() => {})
  void bootMarks(board, die).catch(() => undefined)
  return ready
}


/** An old copy of the same range: checked afresh, adding chunks in front of the ones it holds. */
export function refreshLogCopy(board: string, die?: string): Promise<void> {
  const copy = copies.get(keyOf(board, die))
  if (!copy || copy.stop) return Promise.resolve()
  const now = Date.now()
  if (copy.ready || now - copy.refreshed < 15_000) return copy.ready ?? Promise.resolve()
  copy.refreshed = now
  const gen = copy.generation
  return Promise.all([
    loadBounds(copy, copy.span, 'range:1440', gen, true).then(box => {
      if (!box || !alive(copy, gen)) return
      if (box.base !== copy.base || box.origin !== copy.origin) { invalidate(copy, box.base, box.origin) }
      copy.base = box.base; copy.total = box.total; copy.origin = box.origin
      notify(copy)
    }),
    loadBoots(copy, gen, true).then(() => { if (alive(copy, gen)) notify(copy) }),
    loadRecords(copy, gen, true).then(() => { if (alive(copy, gen)) notify(copy) }),
  ]).then(() => undefined, () => undefined)
}



/** The stamp a range is written in, as `logs.rangeOf` writes it. */
function stampOf(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`
}

// ------------------------------------------------------------- metadata --
/** Read the log's meta (shape, origin, stamp): cached for a moment and revalidated in the background. */
export function loadMeta(copy: Copy, gen = copy.generation, force = false): Promise<LogMeta | null> {
  return loadMetaOf(copy, gen, force)
}

export async function ensureMeta(board: string, die?: string, force = false): Promise<LogMeta | null> {
  const copy = copyOf(board, die)
  return loadMetaOf(copy, copy.generation, force)
}

async function loadMetaOf(copy: Copy, gen: number, force: boolean): Promise<LogMeta | null> {
  const now = Date.now()
  if (!force && copy.meta && now - copy.metaAt < META_TTL) return copy.meta
  if (!force && copy.meta && copy.metaAt >= now - META_TTL) return copy.meta
  try {
    const meta = await logsMeta(copy.board, copy.die)
    if (!alive(copy, gen)) return copy.meta
    const prev = copy.meta
    copy.meta = meta; copy.metaAt = Date.now()
    copy.logBase = meta.base; copy.logTotal = meta.total
    if (prev && (prev.origin !== meta.origin || prev.base !== meta.base || meta.total < prev.total)) {
      // The numbering generation changed: chunks of the old one are another log's.
      copy.chunks.clear(); copy.bytes = 0
    }
    if (copy.storage?.putMeta) void copy.storage.putMeta(copy.key, 'meta', meta).catch(() => {})
    notify(copy)
  } catch { /* keep the old metadata */ }
  return copy.meta
}

export async function ensureBounds(board: string, die: string | undefined, span: { since?: string, until?: string }, scope: string, force = false): Promise<BoundsBox | null> {
  const copy = copyOf(board, die)
  return loadBounds(copy, span, scope, copy.generation, force)
}

async function loadBounds(copy: Copy, span: { since?: string, until?: string }, scope: string, gen: number, force = false): Promise<BoundsBox | null> {
  const had = copy.bounds.get(scope)
  const now = Date.now()
  if (!force && had && now - had.at < BOUNDS_TTL) return had
  const flight = `${copy.key}\0${scope}`
  let running = boundsReads.get(flight)
  if (!running) {
    running = boundsOf(copy.board, copy.die, span).then(got => {
      if (copy.stop) return had ?? null
      const box: BoundsBox = { base: got.total ? got.base ?? 0 : 0, total: got.total ?? 0, origin: got.origin ?? null, at: Date.now() }
      copy.bounds.set(scope, box)
      if (copy.storage?.putMeta) {
        const map: Record<string, BoundsBox> = {}
        for (const [k, v] of copy.bounds) map[k] = v
        void copy.storage.putMeta(copy.key, 'bounds', { map }).catch(() => {})
      }
      notify(copy)
      return box
    }, () => had ?? null).finally(() => { if (boundsReads.get(flight) === running) boundsReads.delete(flight) })
    boundsReads.set(flight, running)
  }
  const box = await running
  return box ?? copy.bounds.get(scope) ?? null
}

/** Boot lines (`api/logs?marks=1`): shown stale, refreshed in the background; appended incrementally from this base. */
export async function ensureBoots(board: string, die?: string, force = false): Promise<BootLine[]> {
  const copy = copyOf(board, die)
  const now = Date.now()
  if (!force && copy.bootsAt && now - copy.bootsAt < BOOTS_TTL) return copy.boots
  return loadBoots(copy, copy.generation, force).then(() => copy.boots)
}
async function loadBoots(copy: Copy, gen: number, force = false): Promise<void> {
  const now = Date.now()
  if (!force && copy.bootsAt && now - copy.bootsAt < BOOTS_TTL) return
  if (copy.bootsFailed) return
  try {
    const result = await bootsOf(copy.board, copy.die)
    if (!alive(copy, gen)) return
    const base = result.base ?? 0, total = result.total ?? 0
    if (copy.logTotal && (base !== copy.logBase || total < copy.logTotal)) copy.boots = []
    copy.boots = (result.marks ?? []).filter(mark => mark.line >= base && mark.line < base + total)
    copy.bootsAt = Date.now()
    if (copy.storage?.putMeta) void copy.storage.putMeta(copy.key, 'boots', { list: copy.boots, base, total }).catch(() => {})
    notify(copy)
  } catch { copy.bootsFailed = true; copy.bootsAt = Date.now() }
}

/** `api/boots` records: shown stale, refreshed in memory and IndexedDB. */
export async function ensureRecords(board: string, die?: string, force = false): Promise<BootRecord[]> {
  const copy = copyOf(board, die)
  const now = Date.now()
  if (!force && copy.recordsAt && now - copy.recordsAt < RECORDS_TTL && copy.records.length) return copy.records
  return loadRecords(copy, copy.generation, force).then(() => copy.records)
}
async function loadRecords(copy: Copy, gen: number, force = false): Promise<void> {
  const now = Date.now()
  if (!force && copy.recordsAt && now - copy.recordsAt < RECORDS_TTL && copy.records.length) return
  if (copy.recordsAt && now - copy.recordsAt < RECORDS_TTL) return
  try {
    const got = await recordsOf(copy.board, copy.die)
    if (!alive(copy, gen)) return
    copy.records = got.boots ?? []
    copy.recordsAt = Date.now()
    if (copy.storage?.putMeta) void copy.storage.putMeta(copy.key, 'records', { list: copy.records }).catch(() => {})
    notify(copy)
  } catch { copy.recordsAt = Date.now() - RECORDS_TTL + 5000 }
}

export function noteBounds(board: string, die: string | undefined, scope: string, box: { base: number, total: number, origin: string | null }): void {
  const copy = copyOf(board, die)
  const stored: BoundsBox = { ...box, at: Date.now() }
  copy.bounds.set(scope, stored)
  if (copy.storage?.putMeta) {
    const map: Record<string, BoundsBox> = {}
    for (const [k, v] of copy.bounds) map[k] = v
    void copy.storage.putMeta(copy.key, 'bounds', { map }).catch(() => {})
  }
  notify(copy)
}

export function forgetLogCopy(board?: string, die?: string): void {
  if (board === undefined) { for (const copy of copies.values()) stopCopy(copy); copies.clear(); return }
  const copy = copies.get(keyOf(board, die))
  if (copy) stopCopy(copy)
  copies.delete(keyOf(board, die))
}


/** Open the page's persistent store ahead of a view that will want it (the board page opening). */
export function openLogStorage(): Promise<ChunkStorage> { return browserChunkStorage() }


onCopyCreated(copy => {
  const own = hydrate(copy)
  copy.hydrating = own
  void own.finally(() => { if (copy.hydrating === own) copy.hydrating = null })
})
