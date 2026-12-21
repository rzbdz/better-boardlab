/**
 * Reading a board's log for pages and clients, with caching in front of the backend:
 *
 * - `meta` (where the numbering starts and how long the log is, and the stable anchor of its oldest line) is read from
 *   the backend's index (one line, no scan) and cached for a short moment, so opening a log and following it do not
 *   each ask the backend for its index again;
 * - lines are cached in aligned chunks (`LOG_CHUNK` lines): a page asks for a chunk by line number, a missing chunk is
 *   read once however many callers wait for it (single flight), and the chunks around the one just read are fetched
 *   ahead in the background. Chunks are kept in an LRU bounded by bytes and count, and dropped when the log's anchor
 *   changes (the oldest lines were purged, or its numbering was cut: every line number means another line then);
 * - boot marks (the lines that open a boot stage) are cached per log and scanned incrementally from the first line not
 *   scanned yet; matches of a `hits` search are cached for a moment;
 * - followers (`follow`) share one poller per log while anyone is subscribed, and are told of new lines, of the log
 *   resetting, and nothing while it is quiet.
 *
 * A console's own buffer (a backend with no log of its own) is passed through: it is already in memory.
 */
import type { BootLine, LogMeta, LogResult } from '../shared/types.ts'
import type { LogQuery } from './backend.ts'
import type { BootMark } from './boot-marks.ts'
import { badMark } from './boot-marks.ts'
import { badBoot } from './boot-log.ts'
import { BoardError } from './errors.ts'
import type { BoardLab } from './lab.ts'

/** Lines in one cached chunk: a window read is aligned to it, so the same chunk is never read twice. */
export const LOG_CHUNK = 5000
export interface LogTiming {
  /** Bytes of chunks kept across the lab (LRU). */
  maxBytes: number
  /** Chunks kept across the lab (LRU). */
  maxChunks: number
  /** How long a log's meta is trusted before the backend is asked again. */
  metaTtlMs: number
  /** Chunks fetched ahead on either side of a chunk that was read. */
  readahead: number
  /** Chunks being read in the background at once (read-ahead). */
  readaheadInflight: number
  /** How often a log with followers is checked for new lines. */
  tailMs: number
  /** How long a search's match numbers are cached. */
  hitsTtlMs: number
  /** How long a backend's boot mark definitions are cached. */
  marksTtlMs: number
}
export const LOG_TIMING: LogTiming = {
  maxBytes: 128 * 1024 * 1024, maxChunks: 512, metaTtlMs: 30_000, readahead: 0, readaheadInflight: 2,
  tailMs: 1000, hitsTtlMs: 15_000, marksTtlMs: 60_000,
}

interface ServerChunk {
  start: number
  lines: Map<number, string>
  positions: Map<number, string>
  bytes: number
  touched: number
}

interface MarksCache {
  signature: string
  origin: string | null
  base: number
  lines: BootLine[]
  /** One past the last line scanned for marks. */
  scannedTo: number
  truncated: boolean
  maxMarks: number
}

interface HitsCache {
  at: number
  key: string
  origin: string | null
  base: number
  total: number
  result: LogResult
}

interface TailSubscriber {
  emit: (event: string, data: unknown) => void
  initialized: boolean
  next: number
  origin: string | null
  base: number
  closed: boolean
}

interface LogState {
  key: string
  board: string
  die: string | undefined
  meta: LogMeta | null
  metaAt: number
  metaInflight: Promise<LogMeta> | null
  marksDefs: { at: number, value: BootMark[] } | null
  chunks: Map<number, ServerChunk>
  inflight: Map<number, Promise<ServerChunk>>
  bytes: number
  generation: number
  marks: MarksCache | null
  hits: HitsCache[]
  tails: Set<TailSubscriber>
  tailTimer: ReturnType<typeof setInterval> | null
  tailPoll: Promise<void> | null
}

/** A stable identity for a log generation: its anchor (the oldest kept line's position) or, without one, its base. */
const generationOf = (meta: Pick<LogMeta, 'base' | 'origin'>) => meta.origin ?? `base:${meta.base}`
const span = (value: number | undefined) => Math.max(0, Math.min(Math.floor(Number(value) || 0), 5000))

export class LogService {
  private readonly states = new Map<string, LogState>()
  private readonly timing: LogTiming
  private tick = 0

  constructor(private readonly lab: BoardLab, timing: Partial<LogTiming> = {}) {
    this.timing = { ...LOG_TIMING, ...timing }
  }
  get options(): LogTiming { return this.timing }

  private stateOf(board: string, die?: string): LogState {
    const chip = this.lab.boards.chip(board, die)
    const key = `${board}\0${chip.die}`
    let state = this.states.get(key)
    if (!state) {
      state = {
        key, board, die: chip.die, meta: null, metaAt: 0, metaInflight: null, marksDefs: null,
        chunks: new Map(), inflight: new Map(), bytes: 0, generation: 0,
        marks: null, hits: [], tails: new Set(), tailTimer: null, tailPoll: null,
      }
      this.states.set(key, state)
    }
    return state
  }

  private hasBackend(state: LogState): boolean {
    return !!this.lab.backends.route(state.board, state.die).backend.serial.logs
  }

  /**
   * What a log is now, read from the backend's index (or the console's buffer) and cached briefly: where its numbering
   * starts, how many lines it holds, and the position of its oldest line (`origin`), which changes only when the oldest
   * lines are purged or the numbering is cut.
   */
  async meta(board: string, die?: string, options: { fresh?: boolean, signal?: AbortSignal } = {}): Promise<LogMeta> {
    const state = this.stateOf(board, die)
    if (!options.fresh && state.meta && this.lab.kernel.now() - state.metaAt < this.timing.metaTtlMs) return state.meta
    if (state.metaInflight) return state.metaInflight
    const read = (async () => {
      const result = await this.raw(state.board, state.die, { meta: true, at: 'start', before: 0, after: 0 }, options.signal)
      const origin = result.origin ?? result.positions?.[0] ?? null
      const meta: LogMeta = {
        source: result.source, base: result.base ?? 0, total: result.total ?? result.matched ?? 0,
        origin, ...(result.stamp !== undefined ? { stamp: result.stamp } : {}),
      }
      this.applyMeta(state, meta)
      return meta
    })()
    state.metaInflight = read
    try { return await read } finally { if (state.metaInflight === read) state.metaInflight = null }
  }

  /** Remember a log's meta; when its numbering generation changed, every cached chunk/mark/search of it is dropped. */
  private applyMeta(state: LogState, meta: LogMeta): void {
    const prev = state.meta
    state.meta = meta
    state.metaAt = this.lab.kernel.now()
    if (!prev) return
    const changed = generationOf(prev) !== generationOf(meta) || meta.total < prev.total
    if (changed) {
      state.generation++
      state.chunks.clear()
      state.inflight.clear()
      state.bytes = 0
      state.marks = null
      state.hits = []
      return
    }
    // The log only grew: the chunk that held its last line may have grown, so it is read again when next needed.
    if (meta.total > prev.total && prev.total > 0) this.dropChunk(state, Math.floor((prev.base + prev.total - 1) / LOG_CHUNK))
  }

  private dropChunk(state: LogState, index: number): void {
    const chunk = state.chunks.get(index)
    if (!chunk) return
    state.chunks.delete(index)
    state.bytes -= chunk.bytes
  }

  private trimChunks(state: LogState, keep: number): void {
    while (state.chunks.size > this.timing.maxChunks || (state.bytes > this.timing.maxBytes && state.chunks.size > 1)) {
      let oldest: number | null = null, touched = Infinity
      for (const [index, chunk] of state.chunks) {
        if (index === keep) continue
        if (chunk.touched < touched) { touched = chunk.touched; oldest = index }
      }
      if (oldest === null) break
      this.dropChunk(state, oldest)
    }
  }

  private async raw(board: string, die: string | undefined, query: LogQuery, signal?: AbortSignal): Promise<LogResult> {
    try { return await this.lab.consoles.logs(board, die, query, signal) }
    catch (error) { throw error instanceof BoardError ? error : new BoardError('hardware', (error as Error).message) }
  }

  /** A chunk of the log (lines `index * LOG_CHUNK` .. + `LOG_CHUNK`), from the cache or read from the backend once. */
  private async chunk(state: LogState, index: number, options: { readahead?: boolean, signal?: AbortSignal } = {}): Promise<ServerChunk> {
    const cached = state.chunks.get(index)
    if (cached) { cached.touched = ++this.tick; return cached }
    const running = state.inflight.get(index)
    if (running) return running
    const loading = (async () => {
      let retried = false
      for (;;) {
        const meta = state.meta ?? await this.meta(state.board, state.die)
        const start = index * LOG_CHUNK
        if (start >= meta.base + meta.total) {
          const empty: ServerChunk = { start, lines: new Map(), positions: new Map(), bytes: 0, touched: ++this.tick }
          state.chunks.set(index, empty)
          this.trimChunks(state, index)
          return empty
        }
        const generation = state.generation
        if (options.signal?.aborted) throw new BoardError('cancelled', '已取消')
        const result = await this.raw(state.board, state.die, { at: `line:${start}`, before: 0, after: LOG_CHUNK - 1 }, options.signal)
        // The chunk's first line is not the log's first line: only a backend's own `origin` says where the log starts.
        const origin = result.origin ?? state.meta?.origin ?? null
        if (result.total !== undefined || result.base !== undefined) {
          this.applyMeta(state, {
            source: result.source, base: result.base ?? meta.base, total: result.total ?? meta.total,
            origin, ...(result.stamp !== undefined ? { stamp: result.stamp } : {}),
          })
        }
        if (generation !== state.generation) {
          if (retried) throw new BoardError('conflict', '日志在读取时变了，请重试')
          retried = true
          continue
        }
        const lines = new Map<number, string>(), positions = new Map<number, string>()
        let bytes = 0
        result.lines.forEach((text, at) => {
          const number = result.numbers?.[at] ?? start + at
          if (number < start || number >= start + LOG_CHUNK) return
          lines.set(number, text)
          const position = result.positions?.[at]
          if (position !== undefined) positions.set(number, position)
          bytes += Buffer.byteLength(text, 'utf8')
        })
        const chunk: ServerChunk = { start, lines, positions, bytes, touched: ++this.tick }
        state.chunks.set(index, chunk)
        state.bytes += bytes
        this.trimChunks(state, index)
        return chunk
      }
    })()
    state.inflight.set(index, loading)
    try {
      const chunk = await loading
      if (options.readahead !== false && this.timing.readahead > 0) this.readahead(state, index)
      return chunk
    } finally { if (state.inflight.get(index) === loading) state.inflight.delete(index) }
  }

  /** Fetch the chunks around `index` ahead, without waiting, within the background read bound. */
  private readahead(state: LogState, index: number): void {
    let started = 0
    for (const step of [1, -1, 2, -2, 3, -3]) {
      if (started >= this.timing.readahead * 2) break
      const around = index + step
      if (around < 0 || state.chunks.has(around) || state.inflight.has(around)) continue
      const meta = state.meta
      if (meta && around * LOG_CHUNK >= meta.base + meta.total) continue
      if (state.inflight.size >= this.timing.readaheadInflight + 1) break
      started++
      void this.chunk(state, around, { readahead: false }).catch(() => {})
    }
  }

  /**
   * A log export: the requested lines, read from the backend once with the request's abort signal. A backend that can
   * stream its log answers with the lines themselves; any backend answers through its search. A cancelled export stops
   * there: nothing more is read and the backend's connection is freed (the signal reaches it).
   */
  async download(board: string, die: string | undefined, query: LogQuery, signal?: AbortSignal): Promise<LogResult> {
    return await this.raw(board, die, query, signal)
  }

  /**
   * A log export as it is read: the backend still answers one read (its lines), so the whole export is produced there
   * and passed on in pieces as the caller drains them; a caller that goes away stops the read through `signal` before
   * anything is sent. Kept as an iterable so the HTTP gateway can stream and report progress without buffering the
   * file a second time; a backend with a streaming export can produce pieces as it reads.
   */
  async *exportLines(board: string, die: string | undefined, query: LogQuery, signal?: AbortSignal): AsyncIterable<string> {
    const result = await this.download(board, die, query, signal)
    let batch: string[] = [], bytes = 0
    for (const line of result.lines) {
      if (signal?.aborted) throw new BoardError('cancelled', '已取消')
      const piece = `${line}\n`
      batch.push(piece)
      bytes += piece.length
      if (bytes >= 256 * 1024) { yield batch.join(''); batch = []; bytes = 0 }
    }
    if (batch.length) yield batch.join('')
    else if (!result.lines.length) yield ''
  }

  /**
   * A log query as `/api/logs` serves it: a window by line number is assembled from cached chunks when the backend has
   * a log of its own; a search's matches and boot marks are cached; everything else is passed through.
   */
  async query(board: string, die: string | undefined, query: LogQuery, signal?: AbortSignal): Promise<LogResult> {
    const state = this.stateOf(board, die)
    if (query.regex && query.grep) { try { new RegExp(query.grep) } catch (error) { throw new BoardError('invalid', `不是合法的正则：${(error as Error).message}`) } }
    if (query.at != null && !/^[\x21-\x7e]{1,80}$/.test(query.at)) throw new BoardError('invalid', `at 不对：${query.at}`)
    if (query.at != null) {
      const together = [query.grep ? 'grep' : null, query.regex ? 'regex' : null, query.hits ? 'hits' : null, query.since ? 'since' : null, query.until ? 'until' : null].filter(Boolean)
      if (together.length) throw new BoardError('invalid', `at（一段窗口）和 ${together.join('、')}（一次搜索）不能一起用：看某一行前后用 at 加 before、after，搜日志用 grep 加可选的 since、until`)
    }
    if (query.marks) for (const mark of query.marks) { const bad = badMark(mark); if (bad) throw new BoardError('invalid', bad) }
    if (query.fromLine !== undefined && !(Number.isInteger(query.fromLine) && query.fromLine >= 0)) throw new BoardError('invalid', `fromLine 要写行号：${query.fromLine}`)
    if (query.boot !== undefined) {
      const bad = badBoot(query.boot)
      if (bad) throw new BoardError('invalid', bad)
      if (query.at != null) throw new BoardError('invalid', 'boot（最近 N 次启动）和 at（一段窗口）不能一起用：要读某一行前后用 at，要最近 N 次启动用 boot')
      if (query.bounds === true) throw new BoardError('invalid', 'boot（最近 N 次启动）和 bounds（时间范围占哪几行）不能一起用')
    }
    if (signal?.aborted) throw new BoardError('cancelled', '已取消')
    if (!this.hasBackend(state)) return await this.raw(board, die, query, signal)
    if (query.bounds === true) return await this.raw(board, die, query, signal)
    // A boot read is a read of a slice of the log, not a mark scan: the slice is cut at the first line of the selected
    // boots, so a marks-only or hits read carries the cut too.
    if (query.marks && !query.grep && !query.hits && query.at == null && query.boot === undefined) return await this.marks(board, die, query, signal)
    if (query.hits && query.at == null) return await this.hits(board, die, query, signal)
    if (query.at != null) {
      const windowed = await this.window(board, die, query, signal)
      if (windowed) return windowed
    }
    return await this.raw(board, die, query, signal)
  }

  /** A window around `at` assembled from chunks, or null when `at` names a backend position that must be resolved there. */
  private async window(board: string, die: string | undefined, query: LogQuery, signal?: AbortSignal): Promise<LogResult | null> {
    const at = query.at!
    const numeric = /^line:(\d+)$/.exec(at)
    if (!numeric && at !== 'start' && at !== 'end') return null
    const state = this.stateOf(board, die)
    const before = span(query.before), after = span(query.after)
    for (let attempt = 0; attempt < 2; attempt++) {
      const meta = await this.meta(board, die)
      const end = meta.base + meta.total
      let center: number | null = null, snapped = false
      if (at !== 'start' && at !== 'end') {
        const number = Number(numeric![1])
        snapped = number < meta.base || number >= end || meta.total === 0
        center = meta.total > 0 ? Math.max(meta.base, Math.min(end - 1, number)) : null
      }
      let from: number, to: number
      if (at === 'start') { from = meta.base; to = Math.min(end, meta.base + after) }
      else if (at === 'end') { from = Math.max(meta.base, end - before); to = end }
      else if (center === null) { from = meta.base; to = meta.base }
      else { from = Math.max(meta.base, center - before); to = Math.min(end, center + after + 1) }
      const generation = state.generation
      const chunks = new Map<number, ServerChunk>()
      if (to > from) {
        const indexes: number[] = []
        for (let index = Math.floor(from / LOG_CHUNK); index <= Math.floor((to - 1) / LOG_CHUNK); index++) indexes.push(index)
        if (signal?.aborted) throw new BoardError('cancelled', '已取消')
        const loaded = await Promise.all(indexes.map(index => this.chunk(state, index, { signal })))
        indexes.forEach((index, position) => chunks.set(index, loaded[position]!))
      }
      if (generation !== state.generation) { if (attempt === 0) continue; throw new BoardError('conflict', '日志在读取时变了，请重试') }
      const lines: string[] = [], positions: string[] = [], numbers: number[] = []
      for (let number = from; number < to; number++) {
        const chunk = chunks.get(Math.floor(number / LOG_CHUNK))
        const text = chunk?.lines.get(number)
        if (text === undefined) continue
        lines.push(text)
        numbers.push(number)
        positions.push(chunk!.positions.get(number) ?? `line:${number}`)
      }
      // Nothing at all where lines should be: the log moved under the read. A fresh meta says whether the numbering
      // changed (then the loop retries); a log that only emptied answers with what it has.
      if (to > from && lines.length === 0) {
        const fresh = await this.meta(board, die, { fresh: true })
        if (generation !== state.generation) continue
        if (fresh.total === meta.total) return this.raw(board, die, query)
      }
      let atPosition: string | null = null
      if (center !== null) atPosition = chunks.get(Math.floor(center / LOG_CHUNK))?.positions.get(center) ?? null
      return {
        lines, matched: lines.length, truncated: false, total: meta.total, base: meta.base, origin: meta.origin ?? null,
        positions, numbers, at: atPosition, moreBefore: from > meta.base, moreAfter: to < end, snapped,
        source: 'backend', ...(meta.stamp !== undefined ? { stamp: meta.stamp } : {}),
      }
    }
    throw new BoardError('conflict', '日志在读取时变了，请重试')
  }

  /** The backend's boot mark definitions, cached for a little while. */
  private async markDefs(state: LogState): Promise<BootMark[]> {
    const now = this.lab.kernel.now()
    if (state.marksDefs && now - state.marksDefs.at < this.timing.marksTtlMs) return state.marksDefs.value
    const value = await this.lab.consoles.bootMarks(state.board, state.die)
    state.marksDefs = { at: now, value }
    return value
  }

  /** Boot lines of the log (`LogQuery.marks`), cached per generation and scanned incrementally as the log grows. */
  async marks(board: string, die: string | undefined, query: LogQuery, signal?: AbortSignal): Promise<LogResult> {
    const state = this.stateOf(board, die)
    const defs = query.marks?.length ? query.marks : await this.markDefs(state)
    const maxMarks = Math.max(1, Math.min(query.maxMarks ?? 100_000, 100_000))
    const signature = defs.map(mark => `${mark.id}:${mark.pattern}:${mark.flags ?? ''}`).join('|')
    const meta = await this.meta(board, die)
    const valid = state.marks && state.marks.signature === signature && state.marks.origin === (meta.origin ?? null)
      && state.marks.base === meta.base && state.marks.maxMarks >= maxMarks && state.marks.scannedTo <= meta.base + meta.total
    let cache = valid ? state.marks! : null
    if (!cache) {
      const result = await this.raw(board, die, { marks: defs, maxMarks }, signal)
      const fresh = state.meta!
      cache = {
        signature, origin: fresh.origin ?? null, base: fresh.base,
        lines: (result.marks ?? []).filter(mark => mark.line >= fresh.base && mark.line < fresh.base + fresh.total),
        scannedTo: fresh.base + fresh.total, truncated: !!result.marksTruncated, maxMarks,
      }
      state.marks = cache
    } else {
      const end = meta.base + meta.total
      if (cache.scannedTo < end && !cache.truncated) {
        const result = await this.raw(board, die, { marks: defs, maxMarks, fromLine: cache.scannedTo }, signal)
        const fresh = state.meta!
        if (fresh.origin === (cache.origin ?? null) && fresh.base === cache.base && generationOf(fresh) === generationOf(meta)) {
          const seen = new Set(cache.lines.map(mark => `${mark.line}\0${mark.id}`))
          for (const mark of result.marks ?? []) {
            if (mark.line < cache.base || mark.line >= fresh.base + fresh.total) continue
            const key = `${mark.line}\0${mark.id}`
            if (!seen.has(key)) { seen.add(key); cache.lines.push(mark) }
          }
          cache.lines.sort((a, b) => a.line - b.line)
          cache.scannedTo = fresh.base + fresh.total
          cache.truncated = cache.truncated || !!result.marksTruncated
          if (cache.lines.length > maxMarks) { cache.lines.length = maxMarks; cache.truncated = true }
        } else { state.marks = null; return await this.marks(board, die, query, signal) }
      }
    }
    const fromLine = query.fromLine
    const lines = fromLine === undefined ? cache.lines : cache.lines.filter(mark => mark.line >= fromLine)
    const kept = lines.slice(0, maxMarks)
    return {
      lines: [], matched: 0, truncated: false, total: meta.total, base: meta.base, origin: meta.origin ?? null,
      positions: [], numbers: [], marks: kept, marksTruncated: cache.truncated || lines.length > kept.length,
      source: 'backend', ...(meta.stamp !== undefined ? { stamp: meta.stamp } : {}),
    }
  }

  /** A `hits` search, cached for a moment against the same log generation and size. */
  private async hits(board: string, die: string | undefined, query: LogQuery, signal?: AbortSignal): Promise<LogResult> {
    const state = this.stateOf(board, die)
    const now = this.lab.kernel.now()
    const meta = await this.meta(board, die)
    const key = JSON.stringify({ since: query.since ?? null, until: query.until ?? null, grep: query.grep ?? null, regex: !!query.regex, maxHits: query.maxHits ?? null, fromLine: query.fromLine ?? null, boot: query.boot ?? null, marks: query.marks?.length ? query.marks.map(mark => `${mark.id}:${mark.pattern}:${mark.flags ?? ''}`) : null, base: meta.base, total: meta.total, origin: meta.origin ?? null })
    state.hits = state.hits.filter(item => now - item.at < this.timing.hitsTtlMs)
    const found = state.hits.find(item => item.key === key)
    if (found) return found.result
    // `Consoles.logs` cuts a boot slice for every backend before it reads the log, so a hits+boot answer is already
    // numbered in the selected boots only.
    const result = await this.raw(board, die, query, signal)
    const after = state.meta ?? meta
    const stamped: LogResult = {
      ...result,
      ...(result.origin === undefined ? { origin: after.origin ?? null } : {}),
      ...(result.stamp === undefined && after.stamp !== undefined ? { stamp: after.stamp } : {}),
    }
    const cacheKey = JSON.stringify({ ...JSON.parse(key), base: after.base, total: after.total, origin: after.origin ?? null })
    state.hits.push({ at: now, key: cacheKey, origin: after.origin ?? null, base: after.base, total: after.total, result: stamped })
    if (state.hits.length > 32) state.hits.splice(0, state.hits.length - 32)
    return stamped
  }

  /** Lines of `[from, to)` from the chunk cache (reading missing chunks). */
  private async linesOf(state: LogState, from: number, to: number): Promise<{ lines: string[], numbers: number[], positions: string[] }> {
    const lines: string[] = [], numbers: number[] = [], positions: string[] = []
    if (to <= from) return { lines, numbers, positions }
    const indexes: number[] = []
    for (let index = Math.floor(from / LOG_CHUNK); index <= Math.floor((to - 1) / LOG_CHUNK); index++) indexes.push(index)
    const loaded = await Promise.all(indexes.map(index => this.chunk(state, index, { readahead: false }).catch(() => null)))
    const chunks = new Map<number, ServerChunk>()
    indexes.forEach((index, at) => { const chunk = loaded[at]; if (chunk) chunks.set(index, chunk) })
    for (let number = from; number < to; number++) {
      const chunk = chunks.get(Math.floor(number / LOG_CHUNK))
      const text = chunk?.lines.get(number)
      if (text === undefined) continue
      lines.push(text)
      numbers.push(number)
      positions.push(chunk!.positions.get(number) ?? `line:${number}`)
    }
    return { lines, numbers, positions }
  }

  /**
   * Follow a log as it grows: the returned function stops the subscriber. Events: `hello` (meta), `lines` (new lines
   * with their numbers and positions), `reset` (the log's numbering changed: the oldest lines were purged or it was cut).
   * `fromLine` says where the follower is now; the newest lines after it are sent at once.
   */
  follow(board: string, die: string | undefined, options: { fromLine?: number }, onEvent: (event: string, data: unknown) => void): () => void {
    const state = this.stateOf(board, die)
    const subscriber: TailSubscriber = { emit: onEvent, initialized: false, next: options.fromLine ?? 0, origin: null, base: 0, closed: false }
    state.tails.add(subscriber)
    if (!state.tailTimer) {
      state.tailTimer = setInterval(() => { void this.pollTail(state) }, this.timing.tailMs)
      state.tailTimer.unref?.()
    }
    void this.pollTail(state)
    return () => {
      subscriber.closed = true
      state.tails.delete(subscriber)
      if (!state.tails.size && state.tailTimer) { clearInterval(state.tailTimer); state.tailTimer = null }
    }
  }

  private async pollTail(state: LogState): Promise<void> {
    if (state.tailPoll) return state.tailPoll
    const running = (async () => {
      let meta: LogMeta
      try { meta = await this.meta(state.board, state.die, { fresh: true }) } catch { return }
      if (!state.tails.size) return
      const end = meta.base + meta.total
      const hello = { source: meta.source, base: meta.base, total: meta.total, origin: meta.origin ?? null, stamp: meta.stamp ?? null }
      for (const subscriber of [...state.tails]) {
        if (subscriber.closed) continue
        if (!subscriber.initialized) {
          subscriber.initialized = true
          subscriber.origin = meta.origin ?? null
          subscriber.base = meta.base
          subscriber.emit('hello', hello)
          const start = Math.max(meta.base, Math.min(end, subscriber.next))
          if (start < end) {
            const got = await this.linesOf(state, start, end)
            if (subscriber.closed) continue
            if (got.lines.length) subscriber.emit('lines', { ...got, total: meta.total, base: meta.base, origin: meta.origin ?? null })
          }
          subscriber.next = end
          continue
        }
        const changed = generationOf(meta) !== (subscriber.origin ?? `base:${subscriber.base}`) || end < subscriber.next
        if (changed) {
          subscriber.origin = meta.origin ?? null
          subscriber.base = meta.base
          subscriber.next = end
          subscriber.emit('reset', hello)
          continue
        }
        if (end > subscriber.next) {
          const got = await this.linesOf(state, subscriber.next, end)
          if (subscriber.closed) continue
          if (got.lines.length) subscriber.emit('lines', { ...got, total: meta.total, base: meta.base, origin: meta.origin ?? null })
          subscriber.next = end
        }
      }
    })()
    state.tailPoll = running
    try { await running } finally { if (state.tailPoll === running) state.tailPoll = null }
  }
}
