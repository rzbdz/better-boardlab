/**
 * A board's last day of log, read into the browser as the board's page opens, so the 日志 tab and the boot jump are
 * there when a person asks for them instead of reading page after page from boardd first.
 *
 * The copy is per board (and chip) and lives in this module, not in storage: it is a cache of what boardd said a moment
 * ago, as big as the lines it holds. It is keyed by page (`logview.ts`'s PAGE), the same pages a log view keeps, so a
 * view serves them from here rather than reading them again — and a boot jump to any line of the copy is a scroll, not
 * a wait.
 *
 * The log grows at its end and its oldest lines fall off its start, which moves every line's number. The copy is
 * therefore read tail first (the lines a person opens a log for), and what it holds is checked against the log's own
 * size when the page opens: `boots` tells how big the log was when the copy was read, and any change to how many lines
 * the log holds before the copy's first page renumbers the lot, so the copy is dropped rather than serving a line that
 * is now another one.
 */
import type { LogResult } from 'boardlab-core/shared/types.ts'
import { call } from './api.ts'
import { bootMarks, type BootLine } from './boots.ts'
import { MAX_BYTES, PAGE, type LocalPage } from './logview.ts'

/** How far back a board's page prefetches: the range the 日志 tab opens on. */
export const PREPARE_MS = 24 * 60 * 60_000
/** At most this much text is kept for one board, two bytes a character (the view's own bound, `MAX_BYTES`). */
const CACHE_BYTES = MAX_BYTES
/** The whole copy is read again rather than served after this long: a board's log can be busy while nobody watches. */
const FRESH_MS = 10 * 60_000
/** A re-read of an old copy asks bounds and boot lines again, and takes this many more pages in front of it. */
const READ_MORE_PAGES = 8
/** Lines asked for in one read: a few pages a request, so a day of log is tens of requests, not hundreds. */
const COPY_WINDOW = PAGE * 4

const copies = new Map<string, Copy>()

interface Copy {
  key: string
  /** The log's first line and how many it holds, as the copy's reads said. */
  base: number
  total: number
  /** The lines read, by page: page `n` holds lines `n * PAGE` .. `n * PAGE + PAGE - 1`. */
  pages: Map<number, LocalPage['lines']>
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
  /** When its size and boot lines were last asked for again (`refreshLogCopy`): one ask a moment, however often asked. */
  refreshed: number
  ready: Promise<void> | null
  /** Stops the reads of a copy the page no longer wants (another board, or this one read again). */
  stop: boolean
}

const keyOf = (board: string, die?: string) => `${board}\0${die ?? ''}`
let listeners = new Set<(board: string, die?: string) => void>()

/** Told whenever a board's copy has more lines (so a view drawing it can take them). Returns the unsubscribe. */
export function onLogCopy(fn: (board: string, die?: string) => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/** The copy a board's page has for its log: lines by page, from where it starts to the log's end. */
export interface LogCopy {
  /** The log's size when the copy was read: line `n` of the log is line `n` of the copy. */
  base: number
  total: number
  /** The range the copy was read for, so a log view of the same range can serve from it. */
  span: { since?: string, until?: string }
  /** The copy's pages, oldest kept first. */
  holds(page: number): boolean
  page(page: number): LocalPage | null
  /** Every boot line of the log (`api/logs?marks=1`), oldest first. */
  boots: readonly BootLine[]
  /** The first line the copy holds. */
  first: number
  /** Whether the copy is still being read. */
  reading(): boolean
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
    base: copy.base, total: copy.total, span: copy.span, boots: copy.boots, first: copy.from,
    holds: page => copy.pages.has(page),
    page(page) {
      const lines = copy.pages.get(page)
      return lines ? { base: copy.base, total: copy.total, lines } : null
    },

    reading: () => !!copy.ready && !copy.stop,
    release: () => { copy.stop = true; copies.delete(copy.key) },
  }
}

/**
 * Start reading the last day of a board's log into the browser (a board's page opening): the boot marks, and the lines
 * tail first, a page at a time, until the window or the copy's budget is reached. A copy read a moment ago is kept and
 * only added to. The promise settles when this start's reads have begun (it does not wait for the whole log).
 */
export function prepareLog(board: string, die?: string): Promise<void> {
  const key = keyOf(board, die)
  const known = copies.get(key)
  if (known && !known.stop) {
    // A copy still being read is left to finish; one read before is read again only when it is old, and never over the
    // pages it holds (a re-read of the range takes `READ_MORE_PAGES` more off its front).
    if (known.ready) return known.ready
    if (Date.now() - known.at < FRESH_MS) return Promise.resolve()
    return readMore(known)
  }
  const since = new Date(Date.now() - PREPARE_MS)
  const copy: Copy = {
    key, base: 0, total: 0, pages: new Map(), boots: [], bytes: 0, from: Infinity,
    span: { since: stampOf(since) }, generation: 0, at: Date.now(), refreshed: 0, ready: null, stop: false,
  }
  copies.set(key, copy)
  const ready = readRange(copy).finally(() => { copy.ready = null })
  copy.ready = ready
  return ready
}

/** An old copy of the same range: read again, adding `READ_MORE_PAGES` pages in front of the ones it holds. */
function readMore(copy: Copy): Promise<void> {
  const ready = readRange(copy).finally(() => { copy.ready = null })
  copy.ready = ready
  return ready
}

/** The gap between two asks for a copy's size and boot lines (`refreshLogCopy`): a view redrawn at once asks once. */
const REFRESH_MS = 15_000
/**
 * Ask boardd again for the copy's size and its boot lines, and no lines: two small answers, so a view redrawn at once
 * (the console's screen cleared, the log tab reopened) draws the boots the log has now, without waiting for the whole
 * range to be read again. A copy read a moment ago is left as it is.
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
      const total = bounds.total ?? 0, base = bounds.base ?? 0
      copy.at = Date.now()
      // The range moved (the log grew into it, or its start fell off): what was read by number no longer holds.
      if (base !== copy.base) { copy.pages.clear(); copy.bytes = 0; copy.from = Infinity; copy.base = base; copy.total = total }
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

/** Read the copy's time range, tail first, until it reaches the window's start or the copy's budget. */
async function readRange(copy: Copy): Promise<void> {
  const { board, die } = split(copy.key)
  const generation = ++copy.generation
  const alive = () => !copy.stop && copy.generation === generation
  try {
    // Where the range's lines are, and how big the log is: one small answer, and the copy's numbering from it.
    const bounds = await boundsOf(board, die, copy.span)
    if (!alive()) return
    const total = bounds.total ?? 0
    // The range moved (the log grew into it, or its start fell off the log): what was held by number no longer holds.
    if ((bounds.base ?? 0) !== copy.base) { copy.pages.clear(); copy.bytes = 0; copy.from = Infinity }
    copy.base = bounds.base ?? 0
    copy.total = total
    let first = copy.from === Infinity ? copy.base : copy.from
    // The boot lines and the marks the rail needs: reads of their own, once, so a boot jump is a scroll within the copy.
    void bootsOf(board, die).then(result => {
      if (!alive() || !Array.isArray(result.marks)) return
      copy.boots = result.marks
      for (const fn of listeners) fn(board, die)
    }, () => undefined)
    void bootMarks(board, die).catch(() => undefined)
    // A range with no lines is nothing to read; a range that is all of it (a short log) is read from its start.
    if (!total) return
    // The lines, a page at a time from the end: the page that holds the newest line first, then the ones before it. A
    // re-read begins where the copy begins and reads on into the window, so a long log's cache grows with each visit.
    // How many windows this read may take: a first read takes the whole range (until its budget stops it); a re-read of
    // a copy that already holds pages adds `READ_MORE_PAGES` more in front, so a visit does not re-read a day each time.
    const reread = copy.pages.size > 0
    const end = copy.base + total - 1
    let high = reread ? Math.floor(copy.from / COPY_WINDOW) * COPY_WINDOW : end + 1
    let read = 0
    while (alive() && copy.bytes < CACHE_BYTES) {
      if (high <= copy.base) break
      const from = Math.max(copy.base, high - COPY_WINDOW)
      const want = high - from
      if (!want) break
      // A window already held (a re-read reaches what the last visit read) is skipped whole, one request at a time.
      const pages = []
      for (let page = Math.floor(from / PAGE); page <= Math.floor((high - 1) / PAGE); page++) pages.push(page)
      if (pages.every(page => copy.pages.has(page))) { high = from; continue }
      if (read >= READ_MORE_PAGES * 4 && reread) break
      const result = await windowOf(board, die, `line:${high - 1}`, want - 1)
      if (!alive()) return
      const lines = (result.lines ?? []).flatMap((text, index) => {
        const number = result.numbers?.[index]
        return number === undefined ? [] : [{ number, text, position: result.positions?.[index] ?? null }]
      })
      if (!lines.length) break
      // The log moved under the read (its oldest lines fell off, or it was cut): the copy's numbering no longer holds,
      // and the pages read under the old one go.
      if ((result.base ?? 0) !== copy.base) {
        copy.pages.clear(); copy.bytes = 0
        copy.base = result.base ?? 0; copy.total = result.total ?? 0
        high = Math.min(high, copy.base + copy.total)
        continue
      }
      // The lines go into their pages (a page `logview.ts` serves is 500 lines: this read covers a few of them).
      for (const page of pages) {
        const low = page * PAGE, top = low + PAGE
        const own = lines.filter(line => line.number >= low && line.number < top)
        if (!own.length) continue
        copy.pages.set(page, own)
        copy.bytes += own.reduce((sum, line) => sum + 2 * line.text.length, 0)
        first = Math.min(first, own[0]!.number)
      }
      read++
      copy.from = first
      copy.at = Date.now()
      for (const fn of listeners) fn(board, die)
      high = from
      if (copy.bytes >= CACHE_BYTES) break
    }
  } catch {
    // boardd did not answer (an older one with no window read, a log too large to carry): the copy is what it is, and
    // the log view reads what it does not hold as it always did.
  }
}

function split(key: string): { board: string, die?: string } {
  const [board, die] = key.split('\0')
  return die ? { board: board!, die } : { board: board! }
}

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
/** The `before` lines ending at `at` (`api/logs?at=line:<n>`): one page of the copy's range. */
const windowOf = (board: string, die: string | undefined, at: string, before: number) => {
  const p = new URLSearchParams({ board, ...(die ? { die } : {}), at, before: String(before), after: '0' })
  return call<LogResult>('GET', `api/logs?${p}`)
}
