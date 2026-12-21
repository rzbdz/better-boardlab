/**
 * Serial baud configuration: the core reads a chip's config without changing anything, switches once under the board's
 * lock, persists only a verified speed, records result and rollback, and keeps a watched console and its rings alive
 * across the brief drop. Backends without the capability are reported as unsupported, never as an error.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/core/db.ts'
import { BoardLab } from '../src/core/lab.ts'
import type { Backend, LabConfig, BoardTarget, SerialConfigResult } from '../src/core/backend.ts'
import type { ConsoleSession } from '../src/core/console.ts'
import { serve } from '../src/server/http.ts'
import { BoardsClient } from '../src/shared/client.ts'
import { main } from '../bare/boardlab.ts'
import { BoardError } from '../src/core/errors.ts'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'boardlab-serial-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

class SerialFake implements Backend {
  kind = 'fake serial'
  calls: string[] = []
  opens = 0
  baud = 115200
  /** How setBaud answers: verified success, rollback after a failed try, a thrown failure, or slow to hold the busy state. */
  mode: 'ok' | 'rollback' | 'throw' | 'slow' = 'ok'
  failPersist = false
  private outputs = new Set<(data: Buffer) => void>()
  relay: Backend['relay'] = { reset: async () => {}, enterDownload: async () => {} }
  download: Backend['download'] = { stage: async () => '', present: async () => false }
  serial!: Backend['serial']
  constructor() { this.serial = this.capability() }
  capability(): Backend['serial'] {
    const self = this
    return {
      async open(_config: LabConfig, target: BoardTarget): Promise<ConsoleSession> {
        self.opens++
        const listeners = new Set<(data: Buffer) => void>()
        self.outputs = listeners
        return {
          hello: { alias: target.board, device: null, baud: self.baud, transport: 'fake' }, history: ['before'],
          send: data => { self.calls.push(`send ${data}`); setTimeout(() => listeners.forEach(fn => fn(Buffer.from(`echo ${data}\n`))), 1) },
          onOutput: fn => { listeners.add(fn); return () => listeners.delete(fn) }, onClose: () => {}, close: () => listeners.clear(),
        }
      },
      async config() { self.calls.push('config'); return { supported: true, reason: null, baud: self.baud, presets: [115200, 921600, 1500000, 3000000] } },
      async setBaud(_config, target, baud, options): Promise<SerialConfigResult> {
        self.calls.push(`set ${baud}`)
        if (self.mode === 'slow') await new Promise(resolve => setTimeout(resolve, 80))
        if (options?.signal?.aborted) throw new BoardError('cancelled', '已取消')
        if (self.mode === 'throw') throw new BoardError('hardware', '改不了波特率')
        const previous = self.baud
        if (self.mode === 'rollback') return { board: target.board, die: target.die, baud: previous, previous, verified: false, rolledBack: true, message: `切换失败，已回滚到 ${previous}` }
        self.baud = baud
        return { board: target.board, die: target.die, baud, previous, verified: true, rolledBack: false, message: `已切换到 ${baud}` }
      },
    }
  }
  say(text: string) { this.outputs.forEach(fn => fn(Buffer.from(text))) }
}

/** A backend like an older one: a console only, no serial config capability. */
class PlainOnly extends SerialFake {
  override capability(): Backend['serial'] {
    return {
      async open(_config, target): Promise<ConsoleSession> {
        return { hello: { alias: target.board, device: null, baud: 115200, transport: 'fake' }, history: [], send: () => {}, onOutput: () => () => {}, onClose: () => {}, close: () => {} }
      },
    }
  }
}

function make(backend: Backend = new SerialFake()) {
  const svc = new BoardLab({
    db: openDatabase(join(dir, 'serial.sqlite')), sleep: async () => {},
    modules: [{ id: 'fake', title: 'fake', setup: lab => lab.backends.register('local', backend, { configurable: false, isDefault: true }) }],
  })
  svc.boards.add('user:alice', { name: 'com260', slot: 1, chips: [{ serialPath: '/dev/ttyUSB1', alias: 'com260' }] })
  return { svc, backend }
}

describe('serial configuration', () => {
  it('reads the current speed and presets without changing the console or the saved speed', async () => {
    const backend = new SerialFake(), { svc } = make(backend)
    const config = await svc.serial.config('com260')
    expect(config).toMatchObject({ board: 'com260', die: 'die0', supported: true, baud: 115200, presets: [115200, 921600, 1500000, 3000000] })
    expect(backend.calls).toEqual(['config'])
    expect(svc.boards.get('com260').chips[0]!.baud).toBe(115200)
  })

  it('reports an unsupported backend without touching its console or log', async () => {
    const { svc } = make(new PlainOnly())
    expect(await svc.serial.config('com260')).toMatchObject({ supported: false, baud: 115200 })
    expect((await svc.serial.config('com260')).reason).toMatch(/不支持/)
    await svc.locks.lock('com260', 'user:alice', '调试')
    await expect(svc.serial.setBaud('com260', { holder: 'user:alice' }, { baud: 921600 })).rejects.toMatchObject({ code: 'invalid' })
    expect(svc.boards.get('com260').chips[0]!.baud).toBe(115200)
    // Console still opens exactly as before.
    const watch = await svc.consoles.open('com260')
    expect(watch.hello.baud).toBe(115200)
    watch.close()
  })

  it('needs the board lock and rejects invalid speeds before touching the backend', async () => {
    const backend = new SerialFake(), { svc } = make(backend)
    await expect(svc.serial.setBaud('com260', { holder: 'user:alice' }, { baud: 921600 })).rejects.toMatchObject({ code: 'locked' })
    await svc.locks.lock('com260', 'user:alice', '调试')
    await expect(svc.serial.setBaud('com260', { holder: 'user:alice' }, { baud: 0 })).rejects.toMatchObject({ code: 'invalid' })
    await expect(svc.serial.setBaud('com260', { holder: 'user:alice' }, { baud: 11_000_000 })).rejects.toMatchObject({ code: 'invalid' })
    await expect(svc.serial.setBaud('com260', { holder: 'user:alice' }, { baud: 921600.5 })).rejects.toMatchObject({ code: 'invalid' })
    expect(backend.calls).not.toContain('set 921600')
  })

  it('switches once under the lock, persists the verified speed, and records the action', async () => {
    const backend = new SerialFake(), { svc } = make(backend)
    const { token } = await svc.locks.lock('com260', 'claude:baud', '切换波特率')
    const result = await svc.serial.setBaud('com260', { holder: 'claude:baud', token }, { baud: 1500000 })
    expect(result).toEqual({ board: 'com260', die: 'die0', baud: 1500000, previous: 115200, verified: true, rolledBack: false, message: '已切换到 1500000' })
    expect(backend.calls).toEqual(['set 1500000'])
    expect(svc.boards.get('com260').chips[0]!.baud).toBe(1500000)
    // The persisted speed goes to the backend's next route.
    const route = svc.backends.route('com260', 'die0')
    expect(route.target.baud).toBe(1500000)
    const actions = svc.boards.detail('com260').actions.filter(action => action.kind === 'serial-config')
    expect(actions).toMatchObject([{ ok: true, detail: 'die0 115200→1500000', message: '已切换到 1500000' }])
  })

  it('keeps the previous speed and records a rollback result when the backend rolled back', async () => {
    const backend = new SerialFake(); backend.mode = 'rollback'
    const { svc } = make(backend)
    const { token } = await svc.locks.lock('com260', 'user:alice', '切换')
    const result = await svc.serial.setBaud('com260', { holder: 'user:alice', token }, { baud: 3000000 })
    expect(result).toMatchObject({ verified: false, rolledBack: true, baud: 115200, previous: 115200 })
    expect(svc.boards.get('com260').chips[0]!.baud).toBe(115200)
    const action = svc.boards.detail('com260').actions.find(item => item.kind === 'serial-config')!
    expect(action).toMatchObject({ ok: false, detail: 'die0 115200→3000000（失败，已回滚）' })
  })

  it('does not persist a speed when the backend throws and records the failure', async () => {
    const backend = new SerialFake(); backend.mode = 'throw'
    const { svc } = make(backend)
    const { token } = await svc.locks.lock('com260', 'user:alice', '切换')
    await expect(svc.serial.setBaud('com260', { holder: 'user:alice', token }, { baud: 921600 })).rejects.toMatchObject({ code: 'hardware', message: '改不了波特率' })
    expect(svc.boards.get('com260').chips[0]!.baud).toBe(115200)
    expect(svc.boards.detail('com260').actions.find(item => item.kind === 'serial-config')).toMatchObject({ ok: false, detail: 'die0 → 921600' })
  })

  it('keeps a watched console and its log rings, history and output alive across a verified switch', async () => {
    const backend = new SerialFake(), { svc } = make(backend)
    const before = await svc.consoles.open('com260')
    backend.say('line before\n')
    const place = before.from(null).place
    expect(before.from(null).lines).toEqual(['before', 'line before'])
    backend.say('line during\n')
    expect(before.from(place).lines).toEqual(['line during'])
    expect(before.hello.baud).toBe(115200)
    const { token } = await svc.locks.lock('com260', 'user:alice', '看串口')
    const result = await svc.serial.setBaud('com260', { holder: 'user:alice', token }, { baud: 921600 })
    expect(result.verified).toBe(true)
    // The watch was never reopened; its rings, history and the already-attached viewer keep receiving the same watch.
    expect(backend.opens).toBe(1)
    expect(before.hello.baud).toBe(921600)
    const later = await svc.consoles.open('com260')
    expect(later.hello.baud).toBe(921600)
    expect(later.from(null).lines).toEqual(['before', 'line before', 'line during'])
    backend.say('line after\n')
    expect(later.from(place).lines).toEqual(['line during', 'line after'])
    expect(later.history).toEqual(['before', 'line before', 'line during'])
    later.close(); before.close()
  })

  it('shows the switch as the board busy state and refuses a concurrent operation', async () => {
    const backend = new SerialFake(); backend.mode = 'slow'
    const { svc } = make(backend)
    await svc.locks.lock('com260', 'user:alice', '切换')
    const running = svc.serial.setBaud('com260', { holder: 'user:alice' }, { baud: 921600 })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(svc.kernel.busy.get('com260')).toMatchObject({ kind: 'serial-config', label: '切换串口波特率中', cancellable: true })
    await expect(svc.kernel.doing(['com260'], 'reset', '复位中', 'user:alice', async () => {})).rejects.toThrow(/正在切换串口波特率/)
    await running
    expect(svc.kernel.busy.get('com260')).toBeUndefined()
  })

  it('aborts the backend switch when the lock ends or the caller cancels', async () => {
    const backend = new SerialFake()
    backend.mode = 'slow'
    const { svc } = make(backend)
    const { token } = await svc.locks.lock('com260', 'user:alice', '切换')
    const controller = new AbortController()
    const running = svc.serial.setBaud('com260', { holder: 'user:alice', token }, { baud: 921600, signal: controller.signal })
    await new Promise(resolve => setTimeout(resolve, 5))
    controller.abort()
    await expect(running).rejects.toMatchObject({ code: 'cancelled' })
    expect(svc.boards.get('com260').chips[0]!.baud).toBe(115200)
  })

  it('serves the config endpoints and the CLI, including rollback output', async () => {
    const backend = new SerialFake(), { svc } = make(backend)
    const running = await serve(svc, { port: 0, socketPath: join(dir, 'boardd.sock'), uiDir: null })
    try {
      const client = new BoardsClient(join(dir, 'boardd.sock'), 'user:alice')
      expect((await client.serialConfig('com260')).serial).toMatchObject({ board: 'com260', supported: true, baud: 115200 })
      await svc.locks.lock('com260', 'user:alice', '切换')
      const switched = await client.setSerialBaud('com260', 460800, 'die0', null)
      expect(switched.serial).toMatchObject({ baud: 460800, verified: true })
      backend.mode = 'rollback'
      const rolled = await client.setSerialBaud('com260', 921600, 'die0', null)
      expect(rolled.serial).toMatchObject({ verified: false, rolledBack: true, baud: 460800 })
      backend.mode = 'ok'
      // The CLI reads without the lock, applies with the stored lock token.
      const out: string[] = []
      const log = console.log, err = console.error
      console.log = (...args: unknown[]) => { out.push(args.join(' ')) }
      console.error = (...args: unknown[]) => { out.push(args.join(' ')) }
      try {
        await main(['serial', 'com260', '460800', '--state-dir', dir, '--as', 'user:alice'])
      } finally { console.log = log; console.error = err }
      expect(out.join('\n')).toContain('已切换到 460800')
    } finally { await running.close() }
  })
})
