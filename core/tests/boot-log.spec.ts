/** Splitting a console log by boot (`boot` / `--boot N`): boot marks grouped into boots, the last N boots cut from a
 * backend's log and from the console buffer, and the API and CLI that ask for them. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/core/db.ts'
import { BoardLab } from '../src/core/lab.ts'
import { BOOT_MARKS, bootMarks, findBootLines, type BootMark } from '../src/core/boot-marks.ts'
import { badBoot, bootOf, bootSliceLines, bootStartLine, groupBootLines, lastBoots } from '../src/core/boot-log.ts'
import { readLog } from '../src/core/consoles.ts'
import type { Backend, BoardTarget, LabConfig } from '../src/core/backend.ts'
import type { ConsoleSession } from '../src/core/console.ts'
import { serve } from '../src/server/http.ts'
import { main } from '../bare/boardlab.ts'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'boardlab-boot-log-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const ROM: BootMark = { id: 'rom', title: 'Boot ROM', pattern: 'sys: 0x10001200', flags: '', stage: 0, tone: 'rom' }

/** One K3 boot: boot ROM line, SPL, OpenSBI, U-Boot and Linux. */
const k3Boot = (stamp: string, suffix = '') => [
  `[${stamp}] sys: 0x10001200`,
  `[${stamp}] U-Boot SPL 2022.10-dirty (Nov 10 2026 - 08:00:00 +0800)`,
  `[${stamp}] OpenSBI v1.3`,
  `[${stamp}] U-Boot 2022.10-dirty (Nov 10 2026 - 08:00:00 +0800)`,
  `[${stamp}] [    0.000000] Linux version 6.6.36 (builder@host) (gcc 13.2) #1 SMP${suffix}`,
  `[${stamp}] login:`,
]
const k3Two = [...k3Boot('2026-11-10 08:00:00'), ...k3Boot('2026-11-10 09:00:00'), ...k3Boot('2026-11-10 10:00:00')]
const defs = bootMarks(BOOT_MARKS, [ROM])

/** A backend with an in-memory log (numbered from 0) and the boot marks its SoC adds. */
class LogBackend implements Backend {
  kind = 'boot-log-test'
  relay: Backend['relay'] = { reset: async () => {}, enterDownload: async () => {} }
  download: Backend['download'] = { stage: async () => '', present: async () => false }
  serial: Backend['serial']
  constructor(readonly lines: string[], readonly own: BootMark[] = [ROM], readonly withLogs = true) {
    this.serial = {
      open: async (_config, target) => ({
        hello: { alias: target.board, device: null, baud: 115200, transport: 'test' }, history: [...this.lines],
        send: () => {}, onOutput: () => () => {}, onClose: () => {}, close: () => {},
      }),
      bootMarks: () => this.own,
      ...(this.withLogs ? { logs: async (_config: LabConfig, _target: BoardTarget, query) => {
        if (query.meta) return { lines: [], matched: this.lines.length, truncated: false, total: this.lines.length, base: 0, origin: 'test:0' }
        return { ...readLog(this.lines, 0, 'be', query), origin: 'test:0', source: 'backend' }
      } } : {}),
    }
  }
}

function lab(backend: LogBackend) {
  const svc = new BoardLab({
    db: openDatabase(join(dir, 'lab.sqlite')), sleep: async () => {},
    modules: [{ id: 'boot-log', title: 'boot-log', setup: core => core.backends.register('local', backend, { configurable: false, isDefault: true }) }],
  })
  svc.boards.add('user:alice', { name: 'b1', slot: 1, product: 'k3_com260', chips: [{ serialPath: '/dev/ttyUSB0', alias: 'b1' }] })
  return svc
}

const list = (lines: string[]) => ({ length: lines.length, at: (index: number) => lines[index]! })

describe('splitting a log by boot', () => {
  it('validates a boot count and reads it from a request', () => {
    for (const bad of [0, -1, 1.5, NaN, Infinity, '1', null, undefined]) expect(badBoot(bad)).toMatch(/正整数/)
    for (const good of [1, 2, 100000]) expect(badBoot(good)).toBeNull()
    expect(bootOf('1')).toBe(1)
    expect(bootOf('42')).toBe(42)
    for (const bad of ['0', '-1', '01', '1.5', 'abc', '', '1e3', '99999999999999999999']) expect(bootOf(bad)).toBeNull()
  })

  it('groups boot marks into boots and picks the last N, with the same rule as the page and boot records', () => {
    const marks = findBootLines(list(k3Two), 0, defs).marks
    expect(groupBootLines(marks, defs).map(boot => boot.map(mark => mark.line))).toEqual([
      [0, 1, 2, 3, 4], [6, 7, 8, 9, 10], [12, 13, 14, 15, 16],
    ])
    expect(lastBoots(marks, defs, 1).map(boot => boot[0]!.line)).toEqual([12])
    expect(lastBoots(marks, defs, 2).map(boot => boot[0]!.line)).toEqual([6, 12])
    expect(lastBoots(marks, defs, 99).map(boot => boot[0]!.line)).toEqual([0, 6, 12])
    expect(lastBoots(marks, defs, 3).flat().length).toBe(marks.length)
    // A stage no later than the one before it starts a new boot: a Linux restart with no ROM is a new boot, and a
    // second Linux within one boot (kexec) is too.
    const mixed = findBootLines(list(['U-Boot SPL 2022.10 (x)', 'OpenSBI v1.3', 'Linux version 6.6.36 (b) (g) #1', 'Linux version 6.6.36 (b) (g) #1']), 0, BOOT_MARKS).marks
    expect(groupBootLines(mixed, BOOT_MARKS).map(boot => boot.map(mark => mark.id))).toEqual([['spl', 'opensbi', 'linux'], ['linux']])
    expect(bootStartLine(marks, defs, 1)).toBe(12)
    expect(bootStartLine(marks, defs, 2)).toBe(6)
    expect(bootStartLine([], defs, 1)).toBeNull()
    expect(bootSliceLines(k3Two, defs, 1)).toEqual(k3Boot('2026-11-10 10:00:00'))
    expect(bootSliceLines(k3Two, defs, 2)).toEqual([...k3Boot('2026-11-10 09:00:00'), ...k3Boot('2026-11-10 10:00:00')])
  })

  it('cuts a backend log at the first selected boot and returns the lines with their real line numbers', async () => {
    const backend = new LogBackend(k3Two, [ROM], true)
    const svc = lab(backend)
    const last = await svc.consoles.logs('b1', undefined, { boot: 1 })
    expect(last).toMatchObject({ source: 'backend', lines: k3Boot('2026-11-10 10:00:00'), numbers: [12, 13, 14, 15, 16, 17], total: 18 })
    const two = await svc.logs.query('b1', undefined, { boot: 2 })
    expect(two).toMatchObject({ lines: [...k3Boot('2026-11-10 09:00:00'), ...k3Boot('2026-11-10 10:00:00')], numbers: [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17] })
    // N larger than the number of boots is all of them; no boot line is the whole log, not an empty answer.
    expect((await svc.consoles.logs('b1', undefined, { boot: 9 })).lines).toEqual(k3Two)
    expect((await svc.consoles.logs('b1', undefined, { boot: 1, grep: 'opensbi', regex: false })).lines).toEqual([
      '[2026-11-10 10:00:00] OpenSBI v1.3',
    ])
    expect((await svc.consoles.logs('b1', undefined, { boot: 1, hits: true, grep: 'login' }))).toMatchObject({ lines: [], hits: [17], matched: 1 })
    // A boot read and a window/search read are different reads.
    await expect(svc.consoles.logs('b1', undefined, { boot: 1, at: 'line:0' })).rejects.toThrow(/不能一起用/)
    await expect(svc.consoles.logs('b1', undefined, { boot: 1, bounds: true })).rejects.toThrow(/不能一起用/)
    await expect(svc.consoles.logs('b1', undefined, { boot: 0 })).rejects.toThrow(/正整数/)
    // The query without boot is unchanged: still a plain search.
    expect(await svc.consoles.logs('b1', undefined, { grep: 'login' })).toMatchObject({ lines: [k3Two[5], k3Two[11], k3Two[17]] })
  })

  it('cuts a console-buffer log (a backend with no log of its own) at the first selected boot too', async () => {
    const backend = new LogBackend(k3Two, [ROM], false)
    const svc = lab(backend)
    const last = await svc.consoles.logs('b1', undefined, { boot: 1 })
    expect(last).toMatchObject({ source: 'buffer', lines: k3Boot('2026-11-10 10:00:00') })
    const two = await svc.logs.query('b1', undefined, { boot: 2 })
    expect(two).toMatchObject({ source: 'buffer', lines: [...k3Boot('2026-11-10 09:00:00'), ...k3Boot('2026-11-10 10:00:00')] })
    expect((await svc.consoles.logs('b1', undefined, { boot: 1, grep: 'OpenSBI' })).lines).toEqual(['[2026-11-10 10:00:00] OpenSBI v1.3'])
  })

  it('falls back to the core boot banners when the SoC adds no ROM line', async () => {
    const lines = [
      ...k3Boot('2026-11-10 08:00:00').slice(1),
      'noise',
      ...k3Boot('2026-11-10 09:00:00').slice(1),
    ]
    const backend = new LogBackend(lines, [], true)
    const svc = lab(backend)
    expect((await svc.consoles.logs('b1', undefined, { boot: 1 })).lines).toEqual(k3Boot('2026-11-10 09:00:00').slice(1))
    expect((await svc.consoles.logs('b1', undefined, { boot: 2 })).lines).toHaveLength(lines.length)
  })
})

describe('boot slicing over the API and CLI', () => {
  async function served() {
    const backend = new LogBackend(k3Two, [ROM], true)
    const svc = lab(backend)
    const running = await serve(svc, { port: 0, socketPath: join(dir, 'boardd.sock'), uiDir: null })
    const port = (running.http[0]!.address() as { port: number }).port
    return { svc, running, url: `http://127.0.0.1:${port}`, socketPath: join(dir, 'boardd.sock') }
  }

  it('serves /api/logs?boot=N, validates it, and keeps marks=1 working', async () => {
    const { running, url } = await served()
    try {
      const get = async (path: string) => { const res = await fetch(`${url}${path}`); return { status: res.status, body: await res.json() as Record<string, unknown> } }
      const one = await get('/api/logs?board=b1&boot=1')
      expect(one.status).toBe(200)
      expect(one.body.lines).toEqual(k3Boot('2026-11-10 10:00:00'))
      expect(one.body.numbers).toEqual([12, 13, 14, 15, 16, 17])
      expect((await get('/api/logs?board=b1&boot=2')).body.lines).toHaveLength(12)
      expect((await get('/api/logs?board=b1&boot=1&grep=OpenSBI')).body.lines).toEqual(['[2026-11-10 10:00:00] OpenSBI v1.3'])
      // Marks still answer marks; with boot they are only the selected boots' marks.
      const marked = await get('/api/logs?board=b1&marks=1')
      expect((marked.body.marks as unknown[]).length).toBe(15)
      const selected = await get('/api/logs?board=b1&boot=1&marks=1')
      expect((selected.body.marks as Array<{ line: number, id: string }>).map(mark => [mark.line, mark.id])).toEqual([[12, 'rom'], [13, 'spl'], [14, 'opensbi'], [15, 'uboot'], [16, 'linux']])
      // Invalid boot values are refused, before meta or download.
      for (const bad of ['0', '-1', 'abc', '1.5', '01']) expect((await get(`/api/logs?board=b1&boot=${bad}`)).status).toBe(400)
      expect((await get('/api/logs?board=b1&meta=1&boot=0')).status).toBe(400)
      expect((await get('/api/logs?board=b1&boot=1&at=line:0')).status).toBe(400)
      expect((await get('/api/logs?board=b1&boot=1&bounds=1')).status).toBe(400)
    } finally { await running.close() }
  })

  it('serves /api/console?boot=N as the selected history and ends; raw=1 and times=1 keep their shapes', async () => {
    const lines = ['[2026-11-10 08:00:00] \x1b[31mU-Boot SPL 2022.10 (x)\x1b[0m', '[2026-11-10 09:00:00] U-Boot SPL 2022.10 (x)', '[2026-11-10 09:00:01] login:']
    const backend = new LogBackend(lines, [], true)
    const svc = lab(backend)
    const running = await serve(svc, { port: 0, socketPath: join(dir, 'console.sock'), uiDir: null })
    const port = (running.http[0]!.address() as { port: number }).port
    try {
      const read = async (path: string) => (await (await fetch(`http://127.0.0.1:${port}${path}`, { headers: { Accept: 'text/event-stream' } })).text())
      const plain = await read('/api/console?board=b1&boot=1')
      expect(plain).toContain('event: hello\ndata: ' + JSON.stringify({ boot: svc.kernel.boot, stamp: null, times: false }))
      expect(plain).toContain('event: history\ndata: ' + JSON.stringify(['[2026-11-10 09:00:00] U-Boot SPL 2022.10 (x)', '[2026-11-10 09:00:01] login:']))
      expect(plain).toContain('event: place\ndata: {"epoch":"boot","at":0,"lost":null}')
      expect(plain).not.toContain('event: output')
      expect(plain).not.toContain('event: closed')
      const raw = await read('/api/console?board=b1&boot=1&raw=1&times=1')
      expect(raw).toContain('event: history\ndata: ' + JSON.stringify([
        { line: '[2026-11-10 09:00:00] U-Boot SPL 2022.10 (x)', at: null }, { line: '[2026-11-10 09:00:01] login:', at: null },
      ]))
      expect(raw).toContain('event: hello\ndata: ' + JSON.stringify({ boot: svc.kernel.boot, stamp: null, times: true }))
      expect((await fetch(`http://127.0.0.1:${port}/api/console?board=b1&boot=0`)).status).toBe(400)
    } finally { await running.close() }
  })

  it('runs `boardlab logs --boot N`, `serial --boot N` and `console --boot N`, and refuses bad values', async () => {
    const { running } = await served()
    const printed: string[] = []
    const log = console.log, error = console.error
    console.log = (text: string) => printed.push(String(text))
    console.error = () => {}
    let consoleOut = ''
    const write = process.stdout.write.bind(process.stdout)
    ;(process.stdout as { write: typeof process.stdout.write }).write = ((text: string | Uint8Array) => { consoleOut += typeof text === 'string' ? text : Buffer.from(text).toString(); return true }) as typeof process.stdout.write
    try {
      await main(['logs', 'b1', '--boot', '1', '--state-dir', dir, '--as', 'user:alice'])
      expect(printed).toEqual(k3Boot('2026-11-10 10:00:00'))
      printed.length = 0
      await main(['serial', 'b1', '--boot', '1', '--state-dir', dir, '--as', 'user:alice'])
      expect(printed).toEqual(k3Boot('2026-11-10 10:00:00'))
      printed.length = 0
      await main(['console', 'b1', '--boot', '1', '--state-dir', dir, '--as', 'user:alice'])
      expect(consoleOut).toContain('[2026-11-10 10:00:00] sys: 0x10001200')
      expect(consoleOut).toContain('[2026-11-10 10:00:00] login:')
      expect(consoleOut).not.toContain('2026-11-10 08:00:00')
      await expect(main(['logs', 'b1', '--boot', '0', '--state-dir', dir, '--as', 'user:alice'])).rejects.toThrow(/正整数/)
      await expect(main(['logs', 'b1', '--boot', '--state-dir', dir, '--as', 'user:alice'])).rejects.toThrow(/正整数/)
      await expect(main(['logs', 'b1', '--boot', '1', '--line', '1', '--state-dir', dir, '--as', 'user:alice'])).rejects.toThrow(/不能一起用/)
      await expect(main(['serial', 'b1', '--boot', '1', '921600', '--state-dir', dir, '--as', 'user:alice'])).rejects.toThrow(/不能一起用/)
      await expect(main(['serial', 'b1', '--boot', 'abc', '--state-dir', dir, '--as', 'user:alice'])).rejects.toThrow(/正整数/)
      await expect(main(['console', 'b1', '--boot', 'abc', '--state-dir', dir, '--as', 'user:alice'])).rejects.toThrow(/正整数/)
    } finally { console.log = log; console.error = error; process.stdout.write = write; await running.close() }
  })
})
