/** The log service in front of a backend's log: meta, aligned chunk cache, single flight, read-ahead, LRU, marks, hits, tail. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/core/db.ts'
import { BoardLab } from '../src/core/lab.ts'
import type { Backend } from '../src/core/backend.ts'
import type { LogRange, BootMark } from '../src/shared/types.ts'
import { LOG_CHUNK } from '../src/core/logs.ts'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'boardlab-logs-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const MARKS: BootMark[] = [
  { id: 'spl', title: 'U-Boot SPL', pattern: 'U-Boot SPL \\d', stage: 1, tone: 'spl' },
  { id: 'linux', title: 'Linux', pattern: 'Linux version \\d', stage: 4, tone: 'kernel' },
]

/** A backend with an indexed log of `total` lines, numbered from `base`, anchored at `origin`. */
class LogBackend implements Backend {
  kind = 'log-test'
  relay: Backend['relay'] = { reset: async () => {}, enterDownload: async () => {} }
  download: Backend['download'] = { stage: async () => '', present: async () => false }
  serial: Backend['serial'] = {
    open: async () => { throw new Error('no console') },
    logs: async (_config, _target, query) => this.logs(query),
    bootMarks: () => MARKS,
  }
  base = 0
  total = 5000
  origin: string | null = '2026-12-15:0'
  asks: string[] = []
  waits: Array<{ at: string, release: () => void, promise: Promise<void> }> = []
  hold: string | null = null
  line(number: number): string {
    if (number === 10) return `[2026-12-15 10:00:00] U-Boot SPL 2022.10`
    if (number === 20) return `[2026-12-15 10:00:05] Linux version 6.6.0`
    if (number === 2000) return `[2026-12-15 11:00:00] U-Boot SPL 2022.10`
    if (number === 2010) return `[2026-12-15 11:00:02] Linux version 6.6.0`
    if (number === 3000) return `[2026-12-15 12:00:00] U-Boot SPL 2022.10`
    return `[2026-12-15 09:${String(Math.floor(number / 60) % 60).padStart(2, '0')}:${String(number % 60).padStart(2, '0')}] line ${number}`
  }
  async logs(query: any): Promise<LogRange> {
    const key = JSON.stringify(query)
    this.asks.push(key)
    if (query.meta) {
      return { lines: [], matched: this.total, truncated: false, total: this.total, base: this.base, origin: this.origin }
    }
    if (this.hold && key.includes(this.hold)) {
      let release!: () => void
      const promise = new Promise<void>(resolve => { release = resolve })
      this.waits.push({ at: key, release, promise })
      await promise
    }
    const end = this.base + this.total
    if (query.marks) {
      const all = [
        { line: 10, id: 'spl', text: this.line(10), position: `d:${10}` },
        { line: 20, id: 'linux', text: this.line(20), position: `d:${20}` },
        { line: 2000, id: 'spl', text: this.line(2000), position: `d:${2000}` },
        { line: 2010, id: 'linux', text: this.line(2010), position: `d:${2010}` },
        { line: 3000, id: 'spl', text: this.line(3000), position: `d:${3000}` },
      ].filter(mark => mark.line >= this.base && mark.line < end && mark.line >= (query.fromLine ?? 0))
      return { lines: [], matched: 0, truncated: false, total: this.total, base: this.base, origin: this.origin, marks: all, marksTruncated: false }
    }
    if (query.hits) {
      const lines: number[] = []
      for (let n = Math.max(this.base, query.fromLine ?? this.base); n < end; n++) {
        if (!query.grep || this.line(n).toLowerCase().includes(String(query.grep).toLowerCase())) lines.push(n)
      }
      return { lines: [], matched: lines.length, truncated: false, total: this.total, base: this.base, origin: this.origin, hits: lines.slice(0, query.maxHits ?? 200000) }
    }
    if (query.at != null) {
      const n = Math.max(this.base, Math.min(end - 1, Number(String(query.at).replace('line:', ''))))
      const from = Math.max(this.base, n - (query.before ?? 0)), to = Math.min(end, n + (query.after ?? 0) + 1)
      const numbers = Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i)
      return { lines: numbers.map(i => this.line(i)), numbers, positions: numbers.map(i => `d:${i}`), matched: numbers.length, truncated: false, total: this.total, base: this.base, origin: this.origin }
    }
    const numbers = Array.from({ length: Math.min(this.total, query.limit ?? 2000) }, (_, i) => this.base + i)
    return { lines: numbers.map(i => this.line(i)), numbers, positions: numbers.map(i => `d:${i}`), matched: numbers.length, truncated: false, total: this.total, base: this.base, origin: this.origin }
  }
}

function lab(backend: LogBackend, timing: Record<string, number> = {}) {
  const svc = new BoardLab({
    db: openDatabase(join(dir, 'lab.sqlite')), sleep: async () => {}, logTiming: timing,
    modules: [{ id: 'logs', title: 'logs', setup: core => core.backends.register('local', backend, { configurable: false, isDefault: true }) }],
  })
  svc.boards.add('user:alice', { name: 'b1', slot: 1, chips: [{ serialPath: '/dev/ttyUSB0', alias: 'b1' }] })
  return svc
}

describe('the log service', () => {
  it('reads meta once for a moment and answers a window from aligned chunks', async () => {
    const backend = new LogBackend()
    const svc = lab(backend, { readahead: 0, metaTtlMs: 60_000 })
    const meta = await svc.logs.meta('b1')
    expect(meta).toMatchObject({ base: 0, total: 5000, origin: '2026-12-15:0', source: 'backend' })
    await svc.logs.meta('b1')
    expect(backend.asks).toHaveLength(1)
    const window = await svc.logs.query('b1', undefined, { at: 'line:2000', before: 5, after: 5 })
    expect(window.lines).toHaveLength(11)
    expect(window.numbers).toEqual([1995, 1996, 1997, 1998, 1999, 2000, 2001, 2002, 2003, 2004, 2005])
    expect(window.origin).toBe('2026-12-15:0')
    // One aligned chunk of the log (0..4999) covers the whole 5000-line log, read once at its start.
    const windows = backend.asks.filter(item => item.includes('"at":"line:')).map(item => JSON.parse(item).at).sort()
    expect(windows).toEqual(['line:0'])
    // The same chunk again is answered from memory.
    const again = await svc.logs.query('b1', undefined, { at: 'line:1500', before: 0, after: 0 })
    expect(again.lines).toEqual([backend.line(1500)])
    expect(backend.asks.filter(item => item.includes('"at":"line:')).length).toBe(1)
  })

  it('reads a chunk once however many callers wait for it, and reads the chunks around it ahead', async () => {
    const backend = new LogBackend()
    const svc = lab(backend, { readahead: 2, readaheadInflight: 2, metaTtlMs: 60_000 })
    backend.total = 20_000
    await svc.logs.meta('b1')
    backend.hold = '"at":"line:5000"'
    const first = svc.logs.query('b1', undefined, { at: 'line:5100', before: 0, after: 0 })
    const second = svc.logs.query('b1', undefined, { at: 'line:5500', before: 0, after: 0 })
    await new Promise(done => setTimeout(done, 5))
    expect(backend.asks.filter(item => item.includes('"at":"line:5000"'))).toHaveLength(1)
    const held = backend.waits.find(item => item.at.includes('"at":"line:5000"'))!
    backend.hold = null
    held.release()
    const [a, b] = await Promise.all([first, second])
    expect(a.lines[0]).toBe(backend.line(5100))
    expect(b.lines[0]).toBe(backend.line(5500))
    await new Promise(done => setTimeout(done, 20))
    // Around chunk 1 (5000..9999): chunks 0 and 2 were fetched ahead without being asked for.
    const started = backend.asks.filter(item => item.includes('"at":"line:')).map(item => JSON.parse(item).at)
    expect(started).toContain('line:0')
    expect(started).toContain('line:10000')
  })

  it('drops its cached chunks when the oldest lines are purged (the origin changes), and renumbers them', async () => {
    const backend = new LogBackend()
    const svc = lab(backend, { readahead: 0, metaTtlMs: 0 })
    expect((await svc.logs.query('b1', undefined, { at: 'line:100', before: 0, after: 0 })).lines).toEqual([backend.line(100)])
    backend.base = 5000; backend.total = 4000; backend.origin = '2026-12-16:0'
    // A window reads the new log at the new numbering.
    const moved = await svc.logs.query('b1', undefined, { at: 'line:6100', before: 0, after: 0 })
    expect(moved.lines).toEqual([backend.line(6100)])
    expect(moved.origin).toBe('2026-12-16:0')
    // Chunk 1 (5000..9999) is read at line:5000: the new log's line 6100 is served from it.
    const chunkAsks = backend.asks.filter(item => item.includes('"at":"line:'))
    expect(JSON.parse(chunkAsks.at(-1)!).at).toBe('line:5000')
  })

  it('caches a search\'s hits, and moves them with the log when it grows', async () => {
    const backend = new LogBackend()
    const svc = lab(backend, { readahead: 0, metaTtlMs: 0, hitsTtlMs: 60_000 })
    const first = await svc.logs.query('b1', undefined, { grep: 'spl', hits: true })
    expect(first.hits).toEqual([10, 2000, 3000])
    const again = await svc.logs.query('b1', undefined, { grep: 'spl', hits: true })
    expect(again.hits).toEqual([10, 2000, 3000])
    expect(backend.asks.filter(item => item.includes('"hits":true') && !item.includes('"marks"'))).toHaveLength(1)
    // The log grew: the search runs again.
    backend.total = 6000
    const grown = await svc.logs.query('b1', undefined, { grep: 'spl', hits: true })
    expect(grown.hits).toEqual([10, 2000, 3000])
    expect(backend.asks.filter(item => item.includes('"hits":true') && !item.includes('"marks"'))).toHaveLength(2)
  })

  it('scans boot marks once and only the new tail after the log grows, and filters from fromLine', async () => {
    const backend = new LogBackend()
    const svc = lab(backend, { readahead: 0, metaTtlMs: 0, marksTtlMs: 60_000 })
    const first = await svc.logs.query('b1', undefined, { marks: MARKS })
    expect(first.marks?.map(mark => mark.line)).toEqual([10, 20, 2000, 2010, 3000])
    const from = await svc.logs.query('b1', undefined, { marks: MARKS, fromLine: 2001 })
    expect(from.marks?.map(mark => mark.line)).toEqual([2010, 3000])
    expect(backend.asks.filter(item => item.includes('"marks":')).filter(item => item.includes('"fromLine"') === false)).toHaveLength(1)
    backend.total = 5200
    const grown = await svc.logs.query('b1', undefined, { marks: MARKS })
    expect(grown.marks?.map(mark => mark.line)).toEqual([10, 20, 2000, 2010, 3000])
    const incremental = backend.asks.filter(item => item.includes('"marks":') && item.includes('"fromLine":5000'))
    expect(incremental).toHaveLength(1)
    expect(LOG_CHUNK).toBe(5000)
  })

  it('keeps chunks within its byte and count bounds, forgetting the least recently used', async () => {
    const backend = new LogBackend()
    backend.total = 10_000
    const svc = lab(backend, { readahead: 0, maxChunks: 3, maxBytes: 1024 * 1024, metaTtlMs: 60_000 })
    for (const line of [100, 1100, 2100, 3100, 4100]) await svc.logs.query('b1', undefined, { at: `line:${line}`, before: 0, after: 0 })
    // Keep 3, touch chunk 1 again, read chunk 5, then ask for chunk 1: still there.
    await svc.logs.query('b1', undefined, { at: 'line:1200', before: 0, after: 0 })
    await svc.logs.query('b1', undefined, { at: 'line:5100', before: 0, after: 0 })
    const asksBefore = backend.asks.filter(item => item.includes('"at":"line:')).length
    await svc.logs.query('b1', undefined, { at: 'line:1300', before: 0, after: 0 })
    expect(backend.asks.filter(item => item.includes('"at":"line:')).length).toBe(asksBefore)
  })

  it('serves a console buffer without caching and validates what it is given', async () => {
    const backend = new LogBackend()
    // No logs of its own: the console buffer answers.
    backend.serial.logs = undefined
    backend.serial.open = async () => ({
      hello: { alias: 'b1', device: null, baud: 115200, transport: 'test' }, history: ['[2026-12-15 09:00:00] U-Boot SPL 1'],
      send: () => {}, onOutput: () => () => {}, onClose: () => {}, close: () => {},
    })
    const svc = lab(backend)
    const meta = await svc.logs.meta('b1')
    expect(meta).toMatchObject({ source: 'buffer', base: 0, total: 1, origin: 'base:0' })
    await expect(svc.logs.query('b1', undefined, { at: 'line:1', grep: 'x' })).rejects.toThrow(/不能一起用/)
  })

  it('propagates an aborted log read to the backend and stops an export before writing more', async () => {
    const backend = new LogBackend()
    let seen: AbortSignal | undefined
    backend.serial.logs = async (_config: any, _target: any, query: any, signal?: AbortSignal) => {
      seen = signal
      if (query.meta) return { lines: [], matched: 1, truncated: false, total: 1, base: 0, origin: 'o', source: 'backend' }
      if (query.at != null) return { lines: ['x'], numbers: [0], positions: ['d:0'], matched: 1, truncated: false, base: 0, total: 1, origin: 'o', source: 'backend' }
      return new Promise((_resolve, reject) => {
        const stop = () => reject(new Error('aborted'))
        if (signal?.aborted) stop()
        else signal?.addEventListener('abort', stop, { once: true })
      })
    }
    const svc = lab(backend)
    const stop = new AbortController()
    const read = svc.logs.query('b1', undefined, { grep: 'never', regex: false }, stop.signal)
    await new Promise(done => setTimeout(done, 5))
    expect(seen).toBe(stop.signal)
    stop.abort()
    await expect(read).rejects.toThrow(/已取消|cancelled|aborted/)
    const stop2 = new AbortController()
    const lines: string[] = []
    stop2.abort()
    await expect((async () => { for await (const piece of svc.logs.exportLines('b1', undefined, { since: '2026-01-01 00:00:00' }, stop2.signal)) lines.push(piece) })()).rejects.toThrow()
    expect(lines).toEqual([])
  })
})
