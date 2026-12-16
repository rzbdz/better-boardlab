/**
 * A long console log as a page shows it: as tall as the log, with only the lines in view drawn, read from boardd in
 * aligned chunks (`CHUNK` lines each). Lines are numbered as boardd numbers them (`base` to `base + total - 1`), so a
 * line's place on the page is its number times the row height, and a match boardd found is scrolled to exactly.
 *
 * Caching: chunks are kept in memory (LRU bounded by bytes and count) and looked up in the browser's persistent
 * storage (`logstore.ts`, keyed by the log's generation `origin`) before the network is asked. The same chunk is read
 * once however often it is asked (single flight). `prefetch` starts the chunks about to be shown without waiting, so a
 * flick of the scrollwheel or a jump finds its lines read already; `need` waits for the chunks in view.
 *
 * Every frontend can use it: it knows nothing of the page, only of numbers, chunks, lines and matches.
 */
import type { LogResult } from 'boardlab-core/shared/types.ts'
import type { ChunkStorage } from './logstore.ts'

/** Lines in one chunk: the same alignment boardd caches its chunks by, so a chunk is never read twice. */
export const CHUNK = 1000
/** Kept for callers that still name the old page size: a page is one chunk. */
export const PAGE = CHUNK
/** Chunks kept in the page: about this many chunks stay in memory, the least recently used forgotten. */
export const KEEP_PAGES = 64
/** The bytes of lines kept in memory (a character counted two bytes). */
export const MAX_BYTES = 64 * 1024 * 1024
/** What one chunk may hold: a quarter of the budget, so the chunks a view spans always fit and never thrash. */
export const PAGE_BYTES = Math.floor(MAX_BYTES / 4)
/** Reads in flight at once: a fast scroll asks for many chunks, and boardd is not asked for more than this at a time. */
export const MAX_INFLIGHT = 6
/** The longest a line is kept: a line longer than this is a dump, cut short for the page (the file keeps it whole). */
export const LINE_MAX = 32 * 1024
/** The shortest a line is cut to when a chunk of long lines has to fit its share: a readable piece, not a stub. */
const LINE_FLOOR = 512

export interface LogLine { number: number, text: string, position: string | null }

/** Reads a window of the log: `before` lines before line `at`, the line, and `after` past it. `urgent` marks rows the
 *  view is showing now (a need) rather than rows it is only reading ahead (a prefetch). A reader that schedules its
 *  reads may also offer `prefer` (raise a queued read for rows now in view) and `demote` (a new viewport replaced the
 *  old one, so its queued needs are only read-ahead). */
export type ReadWindow = ((at: string, before: number, after: number, options?: { urgent?: boolean }) => Promise<LogResult>) & {
  prefer?: (at: string, before: number, after: number) => void
  demote?: () => void
}

/** A chunk the browser already holds (`logcache.ts`): its lines by number, and how big the log was when they were read. */
export interface LocalPage { base: number, total: number, origin?: string | null, lines: LogLine[] }
/** Reads a chunk from the browser's own copy instead of boardd, or null when this copy does not hold it. */
export type ReadLocal = (page: number) => LocalPage | null

/** A line as the page keeps it: cut to `LINE_MAX` characters, with a mark saying so. */
function kept(text: string): string {
  return text.length > LINE_MAX ? `${text.slice(0, LINE_MAX)} …` : text
}

interface Chunk {
  start: number
  lines: Map<number, LogLine>
  bytes: number
}

export interface LogPagesOptions {
  /** Where read chunks are kept across page loads (keyed by the log and its generation). */
  storage?: ChunkStorage | null
  /** The log's key (`board\0die`) for `storage`. */
  logKey?: string
  maxBytes?: number, keepChunks?: number, maxInflight?: number
}

/**
 * The lines of a log read so far, by chunk, and how big the log is. `need` reads the chunks a range of line numbers
 * covers (each once, however often it is asked); `prefetch` starts them without waiting; `line` gives a line read
 * already, or null while it is not. A chunk the browser holds a copy of (`logcache.ts`, `local`) or its persistent
 * storage (`storage`) answers before the network is asked, so a log read before costs no read at all.
 */
export class LogPages {
  /** What the list shows: line numbers `base` to `base + total - 1` — the whole log, or a time range of it. */
  base = 0
  total = 0
  /** The stable anchor of the log's oldest kept line, when boardd named one. */
  origin: string | null = null
  /** What the log itself is, as its last window answer said: a window says how big the log is, not what the list shows. */
  private logBase = 0
  private logTotal = 0
  private logOrigin: string | null = null
  /** Where a chunk the page's own copy holds comes from, when the frontend gave one (a prefetched log). */
  private readonly local: ReadLocal | null
  private readonly chunks = new Map<number, Chunk>()
  private readonly reading = new Map<number, Promise<void>>()
  private bytes = 0
  /** Bumped when what was read no longer holds (the log was cut, or read again): reads begun before are dropped. */
  private generation = 0
  /** What the browser's copy of the log is (`logcache.ts`, `local`), as its view said it when it was given. */
  private copy: { base: number, total: number, origin?: string | null } | null = null
  private storage: ChunkStorage | null
  private readonly logKey: string
  private readonly maxBytes: number
  private readonly keepChunks: number
  private readonly maxInflight: number
  private released = false
  /** How long the last network read took, smoothed: how far ahead a fast scroll should prefetch. */
  private latency = 0
  /** The latest viewport demand (`need`): an older one still waiting does not start a retry of its stale rows. */
  private needSeq = 0
  /** The chunks the last `need` showed: a new viewport demotes the old viewport's queued demands, not a redraw of the same rows. */
  private needSpan = ''
  /** Chunks the view is waiting on: a read started as read-ahead is treated as urgent once the view needs it. */
  private readonly urged = new Set<number>()
  /** Chunks whose last read failed: the next demand starts a fresh read rather than waiting on that promise. */
  private readonly failedChunks = new Set<number>()
  /** Why the chunks the last `need` showed could not be read, and the quick retry after a failure. */
  private readError: string | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private retryAttempt = 0

  constructor(private readonly read: ReadWindow, private readonly onChange: () => void = () => {}, local: ReadLocal | null = null, options: LogPagesOptions = {}) {
    this.local = local
    this.storage = options.storage ?? null
    this.logKey = options.logKey ?? ''
    this.maxBytes = options.maxBytes ?? MAX_BYTES
    this.keepChunks = options.keepChunks ?? KEEP_PAGES
    this.maxInflight = options.maxInflight ?? MAX_INFLIGHT
  }

  /** The first and one past the last line number the list shows. */
  get end(): number { return this.base + this.total }
  /** The smoothed network read time (ms), for choosing how many screens to read ahead. */
  get latencyMs(): number { return this.latency }
  /** Whether the panel let this store go: no further reads are made. */
  get dead(): boolean { return this.released }
  /** Why the rows the view needs are not there yet (a failed read), or null while none failed. */
  get needError(): string | null { return this.readError }

  /** Keep read chunks in this persistent store from now on (the page's IndexedDB opens lazily). */
  setStorage(storage: ChunkStorage | null): void { this.storage = storage }

  /** The browser's copy the view reads from is this one (`logcache.ts`): chunks of it are served where they are the log's. */
  copyOf(base: number, total: number, origin?: string | null): void { this.copy = { base, total, ...(origin !== undefined ? { origin } : {}) } }

  /**
   * Show these lines: `total` of them from `base`. Only a page that draws a time range says this — a window answer
   * says how big the log is (`size`), and taking it as the view would put the whole log back the first time a chunk of
   * the range was read.
   */
  show(base: number, total: number, origin?: string | null): void {
    const nextOrigin = origin === undefined ? this.origin : origin
    if (base === this.base && total === this.total && nextOrigin === this.origin) return
    // Other lines than before: what was read at these numbers may not be what is there now.
    if (base !== this.base || nextOrigin !== this.origin || base + total < this.end) this.forget()
    // The chunk that held the last line may have grown: read it again when it is next needed, unless the chunk
    // already holds the new last line (a full chunk that a later chunk follows, or lines appended from the tail).
    else if (total !== this.total) this.dropIfGrown(this.chunkOf(this.end - 1), base + total - 1)
    this.base = base
    this.total = total
    this.origin = nextOrigin
    this.onChange()
  }

  /**
   * Take what a window says of the log's own size; when the oldest lines moved (the origin or base changed), what was
   * read of them is forgotten. `justRead` is the chunk that answer came for: it holds the log as it is now, so it is
   * not dropped as the old last chunk.
   */
  size(result: Pick<LogResult, 'base' | 'total' | 'origin'>, justRead?: number): void {
    const base = result.base ?? 0, total = result.total ?? 0, origin = result.origin ?? null
    const changed = base !== this.logBase || origin !== this.logOrigin || total < this.logTotal
    if (!changed && total === this.logTotal) return
    const last = this.chunkOf(this.logBase + this.logTotal - 1)
    if (changed) this.forget()
    // The chunk that held the last line may have grown: read it again when it is next needed, unless it already
    // holds the new last line of the chunk.
    else if (last !== justRead) this.dropIfGrown(last, base + total - 1)
    this.logBase = base
    this.logTotal = total
    this.logOrigin = origin
    this.onChange()
  }

  /** Forget every line read in memory: the next `need` reads them again (persistent storage and the local copy stay). */
  forget(): void {
    this.chunks.clear(); this.bytes = 0; this.reading.clear(); this.urged.clear(); this.failedChunks.clear()
    this.clearRetry(); this.readError = null
    this.generation++; this.needSpan = ''
  }

  /** Stop all reads and forget what was kept: the view went away. */
  release(): void { this.released = true; this.forget() }

  /** Drop a chunk the log grew past its old end within: it holds fewer lines than the page now does. */
  private dropIfGrown(page: number, newLast: number): void {
    const held = this.chunks.get(page)
    if (!held) return
    // The line that ends this page now: the new last line when the log ends inside the page, else the page's own
    // last line. Lines appended to the tail stream arrive with their text (`append`), so a chunk that already holds
    // that line is whole; one read before the growth is not and has to be read again.
    const end = (page + 1) * CHUNK - 1
    const expected = Math.min(newLast, end)
    if (!held.lines.has(expected)) this.drop(page)
  }

  /** Take lines that arrived with the tail stream into chunks already held: a partial last chunk grows without a re-read. */
  append(lines: string[], numbers?: number[], positions?: Array<string | null>): boolean {
    if (this.released || !lines.length) return false
    let changed = false
    let lastPage = -1
    lines.forEach((raw, index) => {
      const number = numbers?.[index]
      if (number === undefined) return
      const page = this.chunkOf(number)
      const held = this.chunks.get(page)
      if (!held || held.lines.has(number)) return
      const text = kept(raw)
      held.lines.set(number, { number, text, position: positions?.[index] ?? null })
      held.bytes += 2 * text.length
      this.bytes += 2 * text.length
      changed = true
      lastPage = page
    })
    if (changed) { this.trim(lastPage); this.urged.delete(lastPage) }
    return changed
  }

  private clearRetry(): void {
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null }
    this.retryAttempt = 0
  }
  private scheduleRetry(from: number, to: number): void {
    if (this.released || this.retryTimer) return
    const wait = Math.min(30_000, 500 * 2 ** Math.min(this.retryAttempt, 6))
    this.retryAttempt++
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      if (this.released) return
      void this.need(from, to).catch(() => {})
    }, wait)
    ;(this.retryTimer as unknown as { unref?: () => void }).unref?.()
  }

  /** Whether every chunk covering `from` to `to` is read (nothing to read counts as read). */
  have(from: number, to: number): boolean {
    const lo = Math.max(from, this.base), hi = Math.min(to, this.end)
    if (hi <= lo) return true
    for (let chunk = this.chunkOf(lo); chunk <= this.chunkOf(hi - 1); chunk++) if (!this.chunks.get(chunk)?.lines.size) return false
    return true
  }

  /** A line read already, or null while it is not (does not touch the LRU order: called while drawing). */
  line(number: number): LogLine | null {
    return this.chunks.get(this.chunkOf(number))?.lines.get(number) ?? null
  }

  /** Whether chunks around `from`..`to` are read (for a veil or a hint). */
  ready(from: number, to: number): boolean { return this.have(from, to) }

  /** Read the chunks covering line numbers `from` to `to` (not included) that are not read yet. */
  async need(from: number, to: number): Promise<void> {
    if (this.released) return
    const lo = Math.max(from, this.base), hi = Math.min(to, this.end)
    if (hi <= lo) { this.clearRetry(); this.readError = null; return }
    // A new viewport is being shown: reads queued for the one it replaced become read-ahead, so these rows start first,
    // and an older `need` that is still waiting does not start a second pass for rows nobody shows.
    const demand = ++this.needSeq
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null }
    const spanKey = `${this.chunkOf(lo)}:${this.chunkOf(hi - 1)}`
    if (spanKey !== this.needSpan) {
      this.needSpan = spanKey
      this.read.demote?.()
    }
    let failure: string | null = null
    // A chunk read may push another out of the budget: the range asked for is read again, once, so the view is never
    // left with blanks because a neighbour arrived after it. A read cancelled for a newer viewport is retried once as
    // the view's own demand; a failed read leaves its error for the hint and is retried after a backoff (never fast).
    for (let pass = 0; pass < 2; pass++) {
      if (pass > 0 && demand !== this.needSeq) return
      const reads: Array<Promise<void>> = []
      for (let chunk = this.chunkOf(lo); chunk <= this.chunkOf(hi - 1); chunk++) {
        if (this.chunks.get(chunk)?.lines.size) { this.touch(chunk); continue }
        this.urged.add(chunk)
        const running = this.reading.get(chunk)
        if (running) {
          // A read started as a prefetch is now for rows in view: raise its priority instead of starting another.
          this.read.prefer?.(`line:${chunk * CHUNK}`, 0, CHUNK - 1)
          // After a failure the earlier read is stale by the time the backoff lets the view ask again: start a new
          // one instead of waiting on the failed promise still in `reading`.
          if (!this.failedChunks.has(chunk)) reads.push(running)
          else reads.push(this.readChunk(chunk, true))
        } else reads.push(this.readChunk(chunk, true))
      }
      if (!reads.length) { this.readError = null; this.clearRetry(); return }
      // One failed chunk must not reject the view's whole wait, which the page would show as an error over the rows it
      // does have; its reason is kept for the hint instead.
      const settled = await Promise.allSettled(reads)
      if (demand !== this.needSeq) return
      const rejected = settled.find((item): item is PromiseRejectedResult => item.status === 'rejected')
      if (rejected) { failure = (rejected.reason as Error)?.message ?? '读不到这一段日志'; break }
    }
    if (demand !== this.needSeq) return
    for (let chunk = this.chunkOf(lo); chunk <= this.chunkOf(hi - 1); chunk++) if (!this.chunks.get(chunk)?.lines.size) {
      const next = failure ?? this.readError ?? '这一段日志还没读到'
      if (next !== this.readError) { this.readError = next; this.onChange() }
      // The rows are in view but not there: retry with a backoff, never in a tight loop. A read that failed is
      // reported by `needError`; the view's hint stays until a read succeeds or the rows leave the viewport.
      this.scheduleRetry(from, to)
      return
    }
    if (this.readError !== null) { this.readError = null; this.onChange() }
    this.clearRetry()
  }

  /** The current rows in view could not be read: ask for them again now (the hint's retry button). */
  retry(from: number, to: number): Promise<void> {
    this.clearRetry()
    this.readError = null
    return this.need(from, to)
  }

  /**
   * Start reading the chunks covering `from` to `to`, without waiting: what is about to be shown, so a jump or a fast
   * scroll finds its lines read. Chunks read already, being read, or beyond `maxInflight` are left alone; an error
   * leaves the chunk to be read again when it is needed.
   */
  prefetch(from: number, to: number): void {
    if (this.released) return
    const lo = Math.max(from, this.base), hi = Math.min(to, this.end)
    if (hi <= lo) return
    for (let chunk = this.chunkOf(lo); chunk <= this.chunkOf(hi - 1); chunk++) {
      if (this.chunks.get(chunk)?.lines.size || this.reading.has(chunk)) continue
      if (this.reading.size >= this.maxInflight) return
      this.readChunk(chunk, false).catch(() => {})
    }
  }

  /** Prefetch the chunks around a view in both directions, nearest first: what scrolling up or down will ask next.
   *  Only the chunks actually within the `extra` window on either side are asked for: no loop past that window, and
   *  prefetch never grows past `maxInflight` (the view's own `need` starts its chunk regardless of that bound). */
  prefetchAround(from: number, to: number, extra: number): void {
    if (this.released) return
    const lo = Math.max(this.base, from - extra), hi = Math.min(this.end, to + extra)
    if (hi > lo) this.prefetch(lo, hi)
  }

  private chunkOf(number: number): number { return Math.floor(number / CHUNK) }

  /** Move a chunk to the end of the LRU map (called on reads, never while drawing). */
  private touch(chunk: number): void {
    const found = this.chunks.get(chunk)
    if (!found) return
    this.chunks.delete(chunk)
    this.chunks.set(chunk, found)
  }

  /** Whether a page of the browser's copy is still the log's: its numbering is the same and the log did not move. */
  private matches(copy: { base: number, total: number, origin?: string | null }): boolean {
    const known = this.copy
    if (!known) return true
    if (copy.base !== known.base || copy.base + copy.total === known.base + known.total) {
      if (copy.base !== known.base || copy.base + copy.total !== known.base + known.total) return false
    }
    if (known.origin !== undefined && copy.origin !== undefined && copy.origin !== null && known.origin !== null && copy.origin !== known.origin) return false
    return true
  }

  /**
   * Take a chunk the browser already holds (`logcache.ts` or `storage`): put its lines where `need` and `line` look,
   * without asking boardd. `at` is the chunk's lines and the log's size that came with them. Returns whether it was
   * taken (the chunk read already, or the copy no longer matches the log, is not).
   */
  prime(page: number, at: LocalPage): boolean {
    if (this.chunks.has(page)) return false
    if (!this.matches(at)) return false
    const start = page * CHUNK
    const slots = new Map<number, LogLine>()
    let bytes = 0
    for (const line of at.lines) {
      if (this.chunkOf(line.number) !== page) continue
      const text = kept(line.text)
      slots.set(line.number, { number: line.number, text, position: line.position ?? null })
      bytes += 2 * text.length
    }
    if (!slots.size) return false
    void start
    // Size first: a log whose origin or base is not what the view last knew forgets what it held, and the chunk just
    // primed must not be among the forgotten.
    this.size({ base: at.base, total: at.total, origin: at.origin ?? null })
    this.putChunk(page, slots, bytes, page)
    this.onChange()
    return true
  }

  private putChunk(page: number, lines: Map<number, LogLine>, bytes: number, justRead: number): void {
    if (!lines.size) return
    this.failedChunks.delete(page)
    this.drop(page)
    this.chunks.set(page, { start: page * CHUNK, lines, bytes })
    this.bytes += bytes
    this.urged.delete(page)
    this.trim(justRead)
  }

  /** Drop a chunk read, and the bytes it held. */
  private drop(page: number): void {
    const found = this.chunks.get(page)
    if (!found) return
    this.chunks.delete(page)
    this.bytes -= found.bytes
  }

  /** Keep what is kept within its bounds, the chunk just read always in it: the least recently used goes first. */
  private trim(justRead: number): void {
    while (this.chunks.size > this.keepChunks || (this.bytes > this.maxBytes && this.chunks.size > 1)) {
      const oldest = this.chunks.keys().next().value
      if (oldest === undefined || oldest === justRead) {
        // The kept chunk is the oldest one: skip it once and take the next, so trimming still ends.
        const second = [...this.chunks.keys()][1]
        if (second === undefined) break
        this.drop(second)
        continue
      }
      this.drop(oldest)
    }
  }

  private readChunk(page: number, urgent: boolean): Promise<void> {
    if (this.released) return Promise.resolve()
    const generation = this.generation
    const start = page * CHUNK
    const reading = (async () => {
      // 1. The browser's in-memory copy (`logcache.ts`).
      const copy = this.local?.(page)
      if (copy && !this.chunks.has(page) && this.matches(copy)) {
        if (generation === this.generation && !this.released && (this.prime(page, copy) || this.chunks.has(page))) return
      }
      // 2. The persistent storage of the log's current generation (keyed by origin).
      if (this.storage && this.logKey && this.origin) {
        try {
          const stored = await this.storage.get(this.logKey, this.origin, page)
          if (generation !== this.generation || this.released) return
          if (stored && stored.origin === this.origin && stored.base === this.logBase && stored.total <= this.logTotal && stored.lines.length) {
            this.putChunk(page, new Map(stored.lines.map(line => [line.number, { number: line.number, text: kept(line.text), position: line.position }])),
              stored.lines.reduce((sum, line) => sum + 2 * kept(line.text).length, 0), page)
            this.onChange()
            return
          }
        } catch { /* storage is a cache: a failure only means reading from boardd */ }
      }
      if (generation !== this.generation || this.released) return
      // 3. boardd: the whole aligned chunk in one request. A read begun ahead of the view becomes urgent once the
      // view asks for its rows while storage was still answering.
      const began = Date.now()
      const result = await this.read(`line:${start}`, 0, CHUNK - 1, { urgent: urgent || this.urged.has(page) })
      this.latency = this.latency ? this.latency * 0.7 + (Date.now() - began) * 0.3 : Date.now() - began
      if (generation !== this.generation || this.released) return
      const freshOrigin = result.origin ?? this.origin
      if (result.origin !== undefined && this.origin !== null && result.origin !== this.origin) {
        // The log moved while we read: what we hold is another log's. Drop it and read again on the next need.
        this.origin = result.origin ?? null
        this.forget()
        return
      }
      const lines = new Map<number, LogLine>()
      let bytes = 0
      result.lines.forEach((text, index) => {
        const number = result.numbers?.[index] ?? start + index
        if (this.chunkOf(number) !== page) return
        const keptText = kept(text)
        lines.set(number, { number, text: keptText, position: result.positions?.[index] ?? null })
        bytes += 2 * keptText.length
      })
      // A chunk of very long lines is cut down to its share of the budget, evenly, so the chunks a view spans always
      // fit and no chunk can push its neighbour out. Ordinary lines are under the share and are kept whole.
      if (bytes > PAGE_BYTES && lines.size) {
        const share = Math.max(LINE_FLOOR, Math.floor(PAGE_BYTES / (2 * lines.size)))
        for (const line of lines.values()) if (line.text.length > share) line.text = `${line.text.slice(0, share)} …`
        bytes = 0
        for (const line of lines.values()) bytes += 2 * line.text.length
      }
      // A chunk with no line of this page is not a read chunk: it would make `have` true and `line` null forever.
      if (!lines.size) throw new Error('这一段日志还没读到')
      // Size first: a log whose origin or base changed forgets what it held, and the chunk just read stays.
      this.size(result, page)
      this.putChunk(page, lines, bytes, page)
      this.onChange()
      if (this.storage && this.logKey && this.origin && result.total !== undefined && lines.size) {
        // Keep it for the next visit, as a chunk of this generation.
        const origin = this.origin
        const base = result.base ?? this.base, total = result.total
        this.storage.put(this.logKey, origin, page, {
          base, total, origin, lines: [...lines.values()].map(line => ({ number: line.number, text: line.text, position: line.position })),
        }).catch(() => {})
      }
    })().then(value => { this.failedChunks.delete(page); return value }, error => {
      if (generation === this.generation) {
        // Whether cancelled for a newer demand or failed, the next demand starts a fresh read instead of waiting on
        // this settled promise.
        this.failedChunks.add(page)
      }
      throw error
    }).finally(() => { if (this.reading.get(page) === reading) this.reading.delete(page) })
    if (generation !== this.generation) return Promise.resolve()
    this.reading.set(page, reading)
    return reading
  }
}

/** The line numbers in view, for a scroll position, plus `spare` lines on either side so a short scroll is ready. */
export function inView(scrollTop: number, height: number, row: number, base: number, total: number, spare = CHUNK / 2): { from: number, to: number } {
  const first = base + Math.floor(Math.max(0, scrollTop) / row), last = base + Math.ceil((Math.max(0, scrollTop) + height) / row)
  return { from: Math.max(base, first - spare), to: Math.min(base + total, last + spare) }
}

/**
 * Which match to go to: the first after line `from` (`next`) or the last before it, going round at the ends; -1 when
 * there are none. `hits` are line numbers in order, so this is a binary search however many there are.
 */
export function nextHit(hits: readonly number[], from: number, direction: 'next' | 'previous'): number {
  if (!hits.length) return -1
  let lo = 0, hi = hits.length
  if (direction === 'next') {
    while (lo < hi) { const mid = (lo + hi) >> 1; if (hits[mid]! <= from) lo = mid + 1; else hi = mid }
    return lo < hits.length ? lo : 0
  }
  while (lo < hi) { const mid = (lo + hi) >> 1; if (hits[mid]! < from) lo = mid + 1; else hi = mid }
  return lo > 0 ? lo - 1 : hits.length - 1
}

/** Whether line `number` is a match: a binary search of the match numbers. */
export function isHit(hits: readonly number[], number: number): boolean {
  let lo = 0, hi = hits.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (hits[mid]! < number) lo = mid + 1; else hi = mid }
  return lo < hits.length && hits[lo] === number
}
