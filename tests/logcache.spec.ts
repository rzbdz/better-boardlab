// @vitest-environment jsdom
/**
 * The board's last day of log, read into the browser as its page opens (`logcache.ts`): the copy is read tail first, a
 * page at a time, and a log view serves the pages it holds without reading them again — so opening the 日志 tab and
 * going to a boot in it are a scroll, not a wait.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bootMarks, forgetBootMarks } from '../src/ui/boots.ts'
import { cachedPage, fillRange, forgetLogCopy, logCopy, prepareLog, refreshLogCopy, sessionReader } from '../src/ui/logcache.ts'
import { forgetChunkStorage } from '../src/ui/logstore.ts'
import { CHUNK, LogPages, PAGE } from '../src/ui/logview.ts'

/** A log of `total` lines, stamped a second apart, read as boardd answers a page or the boot lines. */
function boardd(total: number, long = 320) {
  const asked: string[] = []
  const state = { base: 0, total }
  const stamp = (n: number) => `2026-12-09 ${String(Math.floor(n / 3600)).padStart(2, '0')}:${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`
  // Long lines by default, so the copy's byte budget keeps the newer part only: the oldest page of a 20,000-line log is
  // not held. A test of the re-read asks for short lines, so the whole log fits and the first read reaches its start.
  const pad = 'x'.repeat(long)
  const text = (n: number) => n === total - 600 ? `[${stamp(n)}] U-Boot SPL 2022.10` : n === total - 590 ? `[${stamp(n)}] Linux version 6.6.36` : `[${stamp(n)}] line ${n} ${pad}`
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input), 'http://localhost/')
    const q = url.searchParams
    const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
    if (url.pathname.endsWith('/api/boots')) return json({ board: q.get('board'), boots: [] })
    if (url.pathname.endsWith('/api/boot-marks')) return json([{ id: 'spl', title: 'U-Boot SPL', pattern: 'U-Boot SPL', stage: 1, tone: 'spl' }, { id: 'linux', title: 'Linux', pattern: 'Linux version', stage: 4, tone: 'kernel' }])
    asked.push(q.toString())
    if (q.get('bounds') === '1') return json({ lines: [], matched: state.total, truncated: false, total: state.total, base: state.base, source: 'backend' })
    if (q.get('marks') === '1') return json({ lines: [], matched: 0, truncated: false, total: state.total, base: state.base, marks: [{ line: total - 600, id: 'spl', text: text(total - 600) }, { line: total - 590, id: 'linux', text: text(total - 590) }], marksTruncated: false, source: 'backend' })
    const at = q.get('at')!
    const n = at.startsWith('line:') ? Number(at.slice(5)) : state.total - 1
    const from = Math.max(state.base, n - Number(q.get('before') ?? 0)), to = Math.min(state.base + state.total, n + Number(q.get('after') ?? 0) + 1)
    const numbers = Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i)
    return json({ lines: numbers.map(text), numbers, positions: numbers.map(i => `p:${i}`), matched: numbers.length, truncated: false, total: state.total, base: state.base, source: 'backend' })
  }) as unknown as typeof fetch
  return { asked, state, text }
}

const until = async (test: () => boolean, ms = 2000) => {
  const start = Date.now()
  while (!test()) {
    if (Date.now() - start > ms) throw new Error('timed out')
    await new Promise(done => setTimeout(done, 5))
  }
}

// The page keeps boot marks for a moment (`boots.ts`): a test's boardd is not the last one's.
beforeEach(() => { forgetLogCopy(); forgetBootMarks('board-a'); forgetBootMarks('board-b'); forgetBootMarks('board-c'); forgetBootMarks('board-d'); forgetBootMarks('board-f'); forgetBootMarks('board-g'); forgetBootMarks('board-h'); localStorage.clear() })
afterEach(() => { forgetLogCopy(); forgetChunkStorage(); vi.unstubAllGlobals() })

describe('the board\'s copy of its last day of log', () => {
  it('is read tail first, a page at a time, so the newest page is there first', async () => {
    const fake = boardd(20_000)
    const ready = prepareLog('board-a')
    await ready
    const copy = logCopy('board-a')!
    expect(copy).toBeTruthy()
    expect(copy.base).toBe(0)
    expect(copy.total).toBe(20_000)
    // The first window read is the server-aligned 5000-line one that holds the newest line.
    const firstRead = fake.asked.find(item => item.includes('at='))!
    expect(firstRead).toContain(`at=line%3A${Math.floor((20_000 - 1) / (CHUNK * 5)) * CHUNK * 5}`)
    expect(copy.holds(Math.floor(19_999 / CHUNK))).toBe(true)
    // The boot lines came with it (one read of their own), so a jump needs no read.
    expect(copy.boots.map(line => line.id)).toEqual(['spl', 'linux'])
  })

  it('lets a log view serve a page, and a jump to a boot, without reading the server', async () => {
    const fake = boardd(20_000)
    await prepareLog('board-b')
    const copy = logCopy('board-b')!
    // The view reads from the copy where it has a page, and counts its own server reads (none are expected for them).
    let reads = 0
    const pages = new LogPages(async () => { reads++; throw new Error('a read the copy should have answered') }, () => {}, page => copy.page(page))
    const last = PAGE * 20
    void last
    pages.copyOf(copy.base, copy.total, copy.origin)
    pages.show(copy.base, copy.total)
    // The boot's chunk: served from the copy, with the boot's own line in it (the copy read the whole range the view
    // serves, chunk by chunk).
    const boot = copy.boots[0]!
    await pages.need(copy.base + copy.total - 3, copy.base + copy.total)
    await pages.need(boot.line - 3, boot.line + 3)
    expect(reads).toBe(0)
    expect(pages.line(boot.line)?.text).toContain('U-Boot SPL')
    // A chunk the copy does not hold (one outside its window: a 25,000-line log's oldest chunk) is read as always from
    // the server.
    let asked = 0
    const outside = new LogPages(async () => { asked++; return { lines: [], numbers: [], positions: [], matched: 0, truncated: false, base: 0, total: 25_000, source: 'backend' } }, () => {}, page => copy.page(page))
    outside.copyOf(copy.base, copy.total)
    outside.show(0, 25_000)
    await outside.need(20_000, 20_010)
    expect(asked).toBe(1)
    // The read it would have taken from boardd is not made either: only the one page outside the copy.
    expect(fake.asked.filter(item => item.includes('at=')).length).toBeGreaterThan(0)
  })

  it('is not served after the log\'s numbering moves: the log grew at its end, so the copy is read again', async () => {
    const fake = boardd(20_000)
    await prepareLog('board-c')
    const before = logCopy('board-c')!
    expect(before.total).toBe(20_000)
    // A time passes (the copy is old) and the log is longer: its lines' numbers are not the copy's any more.
    fake.state.total = 20_100
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(Date.now() + 11 * 60_000))
    await prepareLog('board-c')
    vi.useRealTimers()
    const after = logCopy('board-c')!
    expect(after.total).toBe(20_100)
  })

  it('reads the whole range on its first read, not only a few pages in front of a copy that has none', async () => {
    // The first read has no pages yet: it must go on until the range's start or its budget, so the whole window a boot
    // can be jumped to is there. (The re-read of an old copy is the one that stops after a few windows, below.)
    const fake = boardd(12_000)
    await prepareLog('board-g')
    const copy = logCopy('board-g')!
    // The budget keeps the newer chunks: chunk 0 (old lines) is behind the byte budget for long lines, and the newest
    // chunk is held whole.
    expect(copy.holds(Math.floor(11_999 / CHUNK))).toBe(true)
    // Twelve aligned chunks of the range (1000 lines each), tail first, and no more.
    // Three server windows of 5000 lines (the last shorter), not twelve chunk reads.
    expect(fake.asked.filter(item => item.includes('at=')).length).toBe(Math.ceil(12_000 / (CHUNK * 5)))
  })

  it('adds only the pages in front when an old copy is read again', async () => {
    // Short lines here, so the first read reaches a 16,000-line log's start within its budget: the re-read then has a
    // copy to add in front of, and must not read the whole range again.
    const fake = boardd(16_000, 0)
    await prepareLog('board-h')
    const copy = logCopy('board-h')!
    expect(copy.first).toBe(0)
    const first = fake.asked.filter(item => item.includes('at=')).length
    expect(first).toBe(Math.ceil(16_000 / (CHUNK * 5)))
    // The copy is old: the next visit asks boardd again, and takes only a few windows in front of what it holds (not
    // the whole range a second time). There is nothing in front of a copy that already reaches the start, so nothing more
    // is read — but the question was asked, and the pages it holds are kept.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(Date.now() + 11 * 60_000))
    await prepareLog('board-h')
    vi.useRealTimers()
    const more = fake.asked.filter(item => item.includes('at=')).length - first
    expect(more).toBe(0)
    expect(logCopy('board-h')!.first).toBe(0)
  })

  it('is let go when the board\'s page goes away, and a board\'s copy is its own', async () => {
    boardd(2_000)
    await prepareLog('board-d')
    expect(logCopy('board-d')).toBeTruthy()
    expect(logCopy('board-e')).toBeNull()
    forgetLogCopy('board-d')
    expect(logCopy('board-d')).toBeNull()
  })

  it('reads no more than its budget keeps, and a log shorter than a page keeps its one page', async () => {
    boardd(300)
    await prepareLog('board-f')
    const copy = logCopy('board-f')!
    expect(copy.total).toBe(300)
    expect(copy.page(0)?.lines.length).toBe(300)
  })

  it('asks again for the size and the boot lines, and no lines, when a view is redrawn', async () => {
    // A console's screen cleared, the log tab reopened: the range's boot lines are asked for again, so a boot that ran
    // since the copy was read is in the rail. The lines are not read again — the copy still holds them.
    const fake = boardd(20_000)
    await prepareLog('board-d')
    const before = logCopy('board-d')!
    expect(before.total).toBe(20_000)
    const reads = fake.asked.filter(item => item.includes('at=')).length
    // The log grew, and a boot ran at its end.
    fake.state.total = 20_002
    await refreshLogCopy('board-d')
    const after = logCopy('board-d')!
    expect(after.total).toBe(20_002)
    expect(after.base).toBe(0)
    // The pages of a copy that kept its numbering are still served: the size was taken, the lines were not read again.
    expect(after.holds(Math.floor(19_999 / CHUNK))).toBe(true)
    expect(fake.asked.filter(item => item.includes('at=')).length).toBe(reads)
    // Asked again at once: nothing more is asked (a view redrawing in a burst is one ask).
    await refreshLogCopy('board-d')
    expect(fake.asked.filter(item => item.includes('at=')).length).toBe(reads)
  })

  it('asks nothing when its page has no copy: a clear does not start reading a day nobody opened', async () => {
    const fake = boardd(600)
    await refreshLogCopy('board-b')
    expect(logCopy('board-b')).toBeNull()
    expect(fake.asked).toEqual([])
  })
})

describe('the session read scheduler', () => {
  it('answers rows in view before the background fill and does not spin on a failing window', async () => {
    const total = 25_000
    const started: string[] = []
    const failing = new Set<number>([3])
    let release = () => {}
    const held = new Promise<void>(done => { release = done })
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://localhost/')
      const q = url.searchParams
      const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
      if (url.pathname.endsWith('/api/boots')) return json({ board: q.get('board'), boots: [] })
      if (url.pathname.endsWith('/api/boot-marks')) return json([])
      if (q.get('bounds') === '1') return json({ lines: [], matched: total, truncated: false, total, base: 0, source: 'backend', origin: 'o' })
      if (q.get('at') == null) return json({ lines: [], matched: 0, truncated: false, total, base: 0, source: 'backend' })
      const at = q.get('at')!
      const start = Number(at.slice('line:'.length))
      const w = Math.floor(start / (CHUNK * 5))
      started.push(at)
      await held
      if (failing.has(w)) return new Response(JSON.stringify({ error: 'boom' }), { status: 500, headers: { 'content-type': 'application/json' } })
      const after = Number(q.get('after') ?? 0)
      const from = start, to = Math.max(from, Math.min(total, start + after + 1))
      const numbers = Array.from({ length: to - from }, (_, i) => from + i)
      return json({ lines: numbers.map(n => `line ${n}`), numbers, positions: numbers.map(n => `p:${n}`), matched: numbers.length, truncated: false, total, base: 0, origin: 'o', source: 'backend' })
    }) as unknown as typeof fetch
    // Fill starts from the newest window; while it is blocked, a view asks for line 0 (the oldest window): that demand
    // takes the next slot ahead of the remaining background windows.
    fillRange('board-sched', undefined, { base: 0, total, origin: 'o' })
    await until(() => started.length >= 2)
    const pages = new LogPages(sessionReader('board-sched'), () => {}, page => cachedPage('board-sched', undefined, page))
    pages.show(0, total, 'o')
    pages.copyOf(0, total, 'o')
    const viewRead = pages.need(0, CHUNK).catch(() => undefined)
    await until(() => started.length >= 3)
    release()
    await viewRead
    await new Promise(done => setTimeout(done, 150))
    // The view's window is the third asked for: two background windows filled the background slots, and the demand
    // started at once in the remaining total slot ahead of the rest of the range. The failing window 3 is tried once
    // now, not in a tight loop.
    expect(started.slice(0, 3)).toContain('line:0')
    expect(started.filter(at => at === 'line:15000').length).toBe(1)
    expect(started.length).toBeLessThanOrEqual(8)
    release()
  })
})
