/**
 * A long console log as a page shows it: as tall as the log, with only the lines in view read from boardd, a page of
 * lines at a time. Lines are numbered as boardd numbers them (`base` to `base + total - 1`), so a line's place on the
 * page is its number times the row height, and a match boardd found is scrolled to exactly.
 *
 * Every frontend can use it: it knows nothing of the page, only of numbers, pages and matches.
 */
import type { LogResult } from 'boardlab-core/shared/types.ts'

/** Lines read at a time: a window of the log, aligned so the same page is never read twice. */
export const PAGE = 200
/** Pages kept: about this many times `PAGE` lines stay in the browser, the oldest read first forgotten. */
export const KEEP_PAGES = 40

export interface LogLine { number: number, text: string, position: string | null }

/** Reads a window of the log: `before` lines before line `at`, the line, and `after` past it. */
export type ReadWindow = (at: string, before: number, after: number) => Promise<LogResult>

/**
 * The lines of a log read so far, by page, and how big the log is. `need` reads the pages a range of line numbers
 * covers (each once, however often it is asked); `line` gives a line read already, or null while it is not.
 */
export class LogPages {
  base = 0
  total = 0
  private readonly pages = new Map<number, LogLine[]>()
  private readonly reading = new Map<number, Promise<void>>()
  /** Bumped when what was read no longer holds (the log was cut, or read again): reads begun before are dropped. */
  private generation = 0

  constructor(private readonly read: ReadWindow, private readonly onChange: () => void = () => {}) {}

  /** The first and one past the last line number of the log. */
  get end(): number { return this.base + this.total }

  /** Take what an answer says of the log's size; when the oldest lines moved, what was read of them is forgotten. */
  size(result: Pick<LogResult, 'base' | 'total'>): void {
    const base = result.base ?? 0, total = result.total ?? 0
    if (base === this.base && total === this.total) return
    if (base !== this.base || base + total < this.end) this.forget()
    // The page that held the last line may have grown: read it again when it is next needed.
    else this.pages.delete(this.pageOf(this.end - 1))
    this.base = base
    this.total = total
    this.onChange()
  }

  /** Forget every line read: the next `need` reads them again. */
  forget(): void { this.pages.clear(); this.reading.clear(); this.generation++ }

  line(number: number): LogLine | null {
    const page = this.pages.get(this.pageOf(number))
    if (!page) return null
    // Touch the page, so the pages read longest ago are the first forgotten.
    const key = this.pageOf(number)
    this.pages.delete(key); this.pages.set(key, page)
    return page[number - key * PAGE] ?? null
  }

  /** Read the pages covering line numbers `from` to `to` (not included) that are not read yet. */
  async need(from: number, to: number): Promise<void> {
    const lo = Math.max(from, this.base), hi = Math.min(to, this.end)
    if (hi <= lo) return
    const reads: Array<Promise<void>> = []
    for (let page = this.pageOf(lo); page <= this.pageOf(hi - 1); page++) {
      if (this.pages.has(page)) continue
      reads.push(this.reading.get(page) ?? this.readPage(page))
    }
    await Promise.all(reads)
  }

  private pageOf(number: number): number { return Math.floor(number / PAGE) }

  private readPage(page: number): Promise<void> {
    const generation = this.generation
    const start = page * PAGE
    const reading = this.read(`line:${start}`, 0, PAGE - 1).then(result => {
      if (generation !== this.generation) return
      this.reading.delete(page)
      const lines: LogLine[] = result.lines.map((text, index) => ({ number: result.numbers?.[index] ?? start + index, text, position: result.positions?.[index] ?? null }))
      // A page boardd answered from elsewhere (the line asked for was gone): its lines go where their numbers say.
      const slots: Array<LogLine | null> = new Array(PAGE).fill(null)
      for (const line of lines) if (this.pageOf(line.number) === page) slots[line.number - start] = line
      this.pages.set(page, slots as LogLine[])
      while (this.pages.size > KEEP_PAGES) this.pages.delete(this.pages.keys().next().value!)
      this.size(result)
      this.onChange()
    }, error => { if (generation === this.generation) this.reading.delete(page); throw error })
    this.reading.set(page, reading)
    return reading
  }
}

/** The line numbers in view, for a scroll position, plus `spare` lines on either side so a short scroll is ready. */
export function inView(scrollTop: number, height: number, row: number, base: number, total: number, spare = PAGE / 2): { from: number, to: number } {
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
