/** A long log as a page shows it: pages read once by line number, the lines in view, and going from match to match. */
import { describe, expect, it } from 'vitest'
import type { LogResult } from 'boardlab-core/shared/types.ts'
import { inView, isHit, KEEP_PAGES, LogPages, nextHit, PAGE } from '../src/ui/logview.ts'

/** A log of `total` lines numbered from `base`, read as boardd reads a window; every read is counted. */
function log(total: number, base = 0) {
  const asked: string[] = []
  const state = { base, total }
  const read = async (at: string, before: number, after: number): Promise<LogResult> => {
    asked.push(at)
    const n = Number(at.slice('line:'.length))
    const from = Math.max(state.base, n - before), to = Math.min(state.base + state.total, n + after + 1)
    const numbers = Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i)
    return { lines: numbers.map(i => `line ${i}`), numbers, positions: numbers.map(i => `p${i}`), matched: numbers.length, truncated: false, base: state.base, total: state.total, source: 'backend' }
  }
  return { asked, state, read }
}

describe('the pages of a log', () => {
  it('reads only the pages a range covers, each once however often it is asked', async () => {
    const fake = log(10_000)
    const pages = new LogPages(fake.read)
    pages.size({ base: 0, total: 10_000 })
    await Promise.all([pages.need(150, 450), pages.need(190, 210)])
    expect(fake.asked).toEqual(['line:0', 'line:200', 'line:400'])
    expect(pages.line(399)).toEqual({ number: 399, text: 'line 399', position: 'p399' })
    expect(pages.line(600)).toBeNull()
    await pages.need(300, 350)
    expect(fake.asked).toHaveLength(3)
    // The end of the log is read in its own page, however long the log is.
    await pages.need(9_990, 10_000)
    expect(fake.asked.at(-1)).toBe(`line:${Math.floor(9_999 / PAGE) * PAGE}`)
  })

  it('keeps a bounded number of pages, the ones used longest ago forgotten first', async () => {
    const fake = log(PAGE * (KEEP_PAGES + 10))
    const pages = new LogPages(fake.read)
    pages.size({ base: 0, total: PAGE * (KEEP_PAGES + 10) })
    await pages.need(0, PAGE)
    for (let page = 1; page <= KEEP_PAGES + 5; page++) { pages.line(0); await pages.need(page * PAGE, page * PAGE + 1) }
    // The first page was used all along, so it stays; the ones read and left behind went.
    expect(pages.line(0)).not.toBeNull()
    expect(pages.line(PAGE)).toBeNull()
  })

  it('reads the last page again when the log grows, and everything again when its oldest lines go', async () => {
    const fake = log(250)
    const pages = new LogPages(fake.read)
    pages.size({ base: 0, total: 250 })
    await pages.need(0, 250)
    fake.state.total = 260
    pages.size({ base: 0, total: 260 })
    await pages.need(0, 260)
    expect(fake.asked).toEqual(['line:0', 'line:200', 'line:200'])
    expect(pages.line(259)?.text).toBe('line 259')
    fake.state.base = 100; fake.state.total = 200
    pages.size({ base: 100, total: 200 })
    expect(pages.line(150)).toBeNull()
  })
})

describe('the lines in view and the matches', () => {
  it('says which lines a scroll position shows, with some to spare on either side', () => {
    expect(inView(0, 400, 20, 0, 1000, 10)).toEqual({ from: 0, to: 30 })
    expect(inView(2000, 400, 20, 0, 1000, 10)).toEqual({ from: 90, to: 130 })
    expect(inView(19_900, 400, 20, 0, 1000, 10)).toEqual({ from: 985, to: 1000 })
    expect(inView(0, 400, 20, 500, 1000, 0)).toEqual({ from: 500, to: 520 })
  })

  it('goes to the next or previous match from where the page is, round at the ends', () => {
    const hits = [5, 40, 41, 900]
    expect([nextHit(hits, 0, 'next'), nextHit(hits, 5, 'next'), nextHit(hits, 41, 'next'), nextHit(hits, 900, 'next')]).toEqual([0, 1, 3, 0])
    expect([nextHit(hits, 41, 'previous'), nextHit(hits, 6, 'previous'), nextHit(hits, 5, 'previous')]).toEqual([1, 0, 3])
    expect(nextHit([], 3, 'next')).toBe(-1)
    expect([isHit(hits, 40), isHit(hits, 42), isHit([], 1)]).toEqual([true, false, false])
  })

  it('finds a match among a million in microseconds', () => {
    const hits = Array.from({ length: 1_000_000 }, (_, i) => i * 3)
    const start = performance.now()
    for (let i = 0; i < 10_000; i++) nextHit(hits, i * 97, 'next')
    expect(performance.now() - start).toBeLessThan(50)
  })
})
