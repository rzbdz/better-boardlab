/** Per-boot records: naming from the lock and cause, grouping by boot marks, provider extension, filtering, persistence. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/core/db.ts'
import { BoardLab } from '../src/core/lab.ts'
import type { Backend } from '../src/core/backend.ts'
import type { BootMark, LogRange } from '../src/shared/types.ts'
import { bootName, Boots, groupBootLines, parseStamp, slug } from '../src/core/boots.ts'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'boardlab-boots-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const MARKS: BootMark[] = [
  { id: 'spl', title: 'U-Boot SPL', pattern: 'U-Boot SPL \\d', stage: 1, tone: 'spl' },
  { id: 'linux', title: 'Linux', pattern: 'Linux version \\d', stage: 4, tone: 'kernel' },
]

class BotBackend implements Backend {
  kind = 'boot-test'
  relay: Backend['relay'] = { reset: async () => {}, enterDownload: async () => {} }
  download: Backend['download'] = { stage: async () => '', present: async () => false }
  lines: string[] = []
  serial: Backend['serial'] = {
    open: async () => { throw new Error('no console') },
    bootMarks: () => MARKS,
    logs: async (_config, _target, query): Promise<LogRange> => {
      const total = this.lines.length
      if (query.meta) return { lines: [], matched: total, truncated: false, total, base: 0, origin: '2026-12-15:0' }
      if (query.marks) {
        const all = this.lines.flatMap((text, line) => {
          const id = /U-Boot SPL/.test(text) ? 'spl' : /Linux version/.test(text) ? 'linux' : null
          return id && line >= (query.fromLine ?? 0) ? [{ line, id, text, position: `2026-12-15:${line * 10}` }] : []
        })
        return { lines: [], matched: 0, truncated: false, total, base: 0, origin: '2026-12-15:0', marks: all, marksTruncated: false }
      }
      const at = String(query.at ?? 'line:0')
      if (at.startsWith('line:')) {
        const start = Number(at.slice(5)), to = Math.min(total, start + (query.after ?? 0) + 1)
        const numbers = Array.from({ length: Math.max(0, to - start) }, (_, i) => start + i)
        return { lines: numbers.map(i => this.lines[i]!), numbers, positions: numbers.map(i => `2026-12-15:${i * 10}`), matched: numbers.length, truncated: false, total, base: 0, origin: '2026-12-15:0' }
      }
      return { lines: this.lines, numbers: this.lines.map((_, i) => i), positions: this.lines.map((_, i) => `2026-12-15:${i * 10}`), matched: total, truncated: false, total, base: 0, origin: '2026-12-15:0' }
    },
  }
}

function lab(backend: BotBackend, now: () => number) {
  const svc = new BoardLab({
    db: openDatabase(join(dir, 'lab.sqlite')), now, sleep: async () => {},
    modules: [{ id: 'boots', title: 'boots', setup: core => core.backends.register('local', backend, { configurable: false, isDefault: true }) }],
  })
  svc.boards.add('user:alice', { name: 'b1', slot: 1, chips: [{ serialPath: '/dev/ttyUSB0', alias: 'b1' }] })
  return svc
}

describe('boot naming', () => {
  it('names a boot date-time-lock-bootinfo, from the lock holder and the cause', () => {
    const lock = { holder: 'user:alice', purpose: '调试 mmc' }
    const at = '2026-12-15 10:00:00'
    expect(bootName(at, lock, { kind: 'reset', title: '复位', detail: null, by: 'user:alice', at: '' }))
      .toBe('2026-12-15_10-00-00-alice-reset-调试-mmc')
    expect(bootName(at, lock, { kind: 'boot', title: '内存启动', detail: null, by: 'user:alice', at: '' }, { sdk: 'k1x-2.0', method: 'load' }))
      .toBe('2026-12-15_10-00-00-alice-sdk-k1x-2.0-load-调试-mmc')
    expect(bootName(at, { holder: 'claude:abc-123', purpose: '' }, { kind: 'download', title: '进入下载模式', detail: null, by: '', at: '' }))
      .toBe('2026-12-15_10-00-00-claude-abc-123-download')
    // No lock and no cause: still named, with `unknown` and `manual`.
    expect(bootName(at, null, null)).toBe('2026-12-15_10-00-00-unknown-manual')
    expect(slug('  A B/C  ')).toBe('a-b-c')
    expect(parseStamp('2026-12-15 10:20:30')).toBe(new Date(2026, 11, 15, 10, 20, 30).getTime())
  })

  it('groups boot lines by stage order: a stage no later than the one before starts a new boot', () => {
    const lines = [
      { line: 1, id: 'spl', text: 's' },
      { line: 2, id: 'linux', text: 'l' },
      { line: 3, id: 'spl', text: 's' },
      { line: 4, id: 'linux', text: 'l' },
      { line: 5, id: 'linux', text: 'l' },
    ]
    expect(groupBootLines(lines, MARKS).map(boot => boot.map(line => line.line))).toEqual([[1, 2], [3, 4], [5]])
  })
})

describe('the records of a board\'s boots', () => {
  it('lists boots newest first, matched to the operation that started them, with the lock holder and purpose', async () => {
    const backend = new BotBackend()
    backend.lines = [
      '[2026-12-15 09:00:00] U-Boot SPL 2022.10',
      '[2026-12-15 09:00:02] Linux version 6.6.0',
      '[2026-12-15 10:00:00] U-Boot SPL 2022.10',
      '[2026-12-15 10:00:02] Linux version 6.6.0',
      '[2026-12-15 11:00:00] Linux version 6.6.0',
    ]
    let now = new Date(2026, 11, 15, 10, 0, 1).getTime()
    const svc = lab(backend, () => now)
    svc.boots.trigger('b1', { holder: 'user:alice', purpose: '调试 mmc' }, { kind: 'reset', title: '复位', detail: 'local b1' })
    const list = await svc.boots.list('b1')
    expect(list.map(item => item.at)).toEqual(['2026-12-15 11:00:00', '2026-12-15 10:00:00', '2026-12-15 09:00:00'])
    const matched = list.find(item => item.at === '2026-12-15 10:00:00')!
    expect(matched).toMatchObject({
      board: 'b1', die: 'die0', at: '2026-12-15 10:00:00', line: 2, position: '2026-12-15:20',
      name: '2026-12-15_10-00-00-alice-reset-调试-mmc',
      lock: { holder: 'user:alice', purpose: '调试 mmc' },
      cause: { kind: 'reset', title: '复位', detail: 'local b1', by: 'user:alice' },
    })
    expect(matched.marks.map(mark => mark.id)).toEqual(['spl', 'linux'])
    // A boot with no recorded operation (a button pressed by hand) still has a record.
    const manual = list.find(item => item.at === '2026-12-15 09:00:00')!
    expect(manual.lock).toBeNull()
    expect(manual.cause).toBeNull()
    expect(manual.name).toBe('2026-12-15_09-00-00-unknown-manual')
  })

  it('names an SDK boot with its sdk and method, and lets a module add extra fields by the extension point', async () => {
    const backend = new BotBackend()
    backend.lines = ['[2026-12-15 10:00:00] U-Boot SPL 2022.10', '[2026-12-15 10:00:02] Linux version 6.6.0']
    const svc = lab(backend, () => new Date(2026, 11, 15, 10, 0, 1).getTime())
    svc.boots.trigger('b1', { holder: 'user:bob', purpose: '刷内核' }, { kind: 'boot', title: '内存启动', detail: 'k1x load', fields: { sdk: 'k1x', method: 'load' } })
    const undo = svc.boots.addProvider(boot => boot.cause?.kind === 'boot' ? { model: 'K1', variant: 'debug' } : null)
    const first = await svc.boots.list('b1')
    expect(first[0]!.name).toBe('2026-12-15_10-00-00-bob-sdk-k1x-load-刷内核')
    expect(first[0]!.extra).toMatchObject({ sdk: 'k1x', method: 'load', model: 'K1', variant: 'debug' })
    // Taking the provider back stops its fields; records already stored keep what they had until refreshed.
    undo()
    const after = await svc.boots.list('b1')
    expect(after[0]!.extra).toMatchObject({ sdk: 'k1x', method: 'load' })
    expect(after[0]!.extra).not.toHaveProperty('model')
  })

  it('filters by the date range of the boot\'s first line, and keeps records of lines since purged', async () => {
    const backend = new BotBackend()
    backend.lines = ['[2026-12-14 23:00:00] U-Boot SPL 2022.10', '[2026-12-15 01:00:00] U-Boot SPL 2022.10']
    const svc = lab(backend, () => Date.now())
    await svc.boots.list('b1')
    expect((await svc.boots.list('b1', undefined, { since: '2026-12-15 00:00:00' })).map(item => item.at)).toEqual(['2026-12-15 01:00:00'])
    expect((await svc.boots.list('b1', undefined, { until: '2026-12-14 23:59:59' })).map(item => item.at)).toEqual(['2026-12-14 23:00:00'])
    expect(svc.boots.stored('b1').map(item => item.at)).toEqual(['2026-12-15 01:00:00', '2026-12-14 23:00:00'])
  })

  it('recovers the lock and the cause of a boot from the action log and leases when no trigger row was recorded', async () => {
    const backend = new BotBackend()
    backend.lines = ['[2026-12-15 10:00:00] U-Boot SPL 2022.10', '[2026-12-15 10:00:02] Linux version 6.6.0']
    const svc = lab(backend, () => new Date(2026, 11, 15, 10, 0, 1).getTime())
    const db = svc.kernel.db
    db.prepare('INSERT INTO leases(id, board, holder, purpose, token_hash, started_at, status, ended_at) VALUES(?,?,?,?,?,?,?,?)')
      .run('l1', 'b1', 'user:alice', '调试 mmc', 'x', '2026-12-15T01:55:00.000Z', 'released', '2026-12-15T02:05:00.000Z')
    db.prepare('INSERT INTO actions(at, actor, board, kind, detail, ok, message, data, title) VALUES(?,?,?,?,?,?,?,?,?)')
      .run('2026-12-15T02:00:00.000Z', 'user:alice', 'b1', 'reset', 'local b1', 1, null, null, '复位')
    const list = await svc.boots.list('b1')
    const boot = list.find(item => item.at === '2026-12-15 10:00:00')!
    expect(boot.name).toBe('2026-12-15_10-00-00-alice-reset-调试-mmc')
    expect(boot.lock).toEqual({ holder: 'user:alice', purpose: '调试 mmc' })
    expect(boot.cause).toMatchObject({ kind: 'reset', title: '复位', by: 'user:alice' })
  })

  it('a module registers a boot info provider through the plugin context and takes it away with itself', async () => {
    const backend = new BotBackend()
    backend.lines = ['[2026-12-15 10:00:00] U-Boot SPL 2022.10']
    const svc = lab(backend, () => new Date(2026, 11, 15, 10, 0, 1).getTime())
    svc.use({
      id: 'extra', title: 'extra',
      setup: (_lab, ctx) => {
        ctx.bootInfo(() => ({ fromModule: true }) as Record<string, unknown>)
        return {}
      },
    })
    const withModule = await svc.boots.list('b1')
    expect(withModule[0]!.extra).toMatchObject({ fromModule: true })
    await svc.loader.remove('extra')
    const without = await svc.boots.list('b1')
    expect(without[0]!.extra ?? {}).not.toHaveProperty('fromModule')
  })
})
