import { describe, expect, it } from 'vitest'
import { BoardsApiError, type BoardsClient } from 'boardlab-core/shared/client.ts'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { existsSync } from 'node:fs'

function transport() {
  const calls: Array<{ method: string, path: string, body?: unknown }> = []
  const streams: Array<{ path: string, payload: unknown }> = []
  const client = {
    call: async <T>(method: string, path: string, body?: unknown): Promise<T> => { calls.push({ method, path, body }); return { ok: true } as T },
    streamCommand: async (path: string, payload: unknown) => { streams.push({ path, payload }); return { code: 0, download: null } },
  } as unknown as BoardsClient
  return { client, calls, streams }
}

/**
 * The public market's own module clients, as a machine's page and CLI reach them. This distribution keeps no copy: a
 * copy here would drift from the module that owns it. The market is whatever `BOARDLAB_PUB_MARKET` names, as the
 * page-parts test reads it.
 */
const MARKET = process.env.BOARDLAB_PUB_MARKET ?? join(process.cwd(), '..', 'boardlab-modules-pub')
// A machine without the market skips this file, like the page-parts test: the clients are the market's own, and this
// distribution keeps no copy of them.
const usable = existsSync(join(MARKET, 'market.json'))
const load = (file: string) => import(pathToFileURL(join(MARKET, file)).href)
// Each module's CLI accessor is its own `client.ts` (home-assistant's `api.ts`: its `client.ts` is the HA network one).
const { localClient } = usable ? await load('local/client.ts') : ({} as { localClient?: never })
const { scriptSlotsClient } = usable ? await load('script-slots/client.ts') : ({} as { scriptSlotsClient?: never })
const { homeAssistantClient } = usable ? await load('home-assistant/api.ts') : ({} as { homeAssistantClient?: never })
const { sdkCommand, sdkFollowing } = usable ? await load('boardctrl/client.ts') : ({} as { sdkCommand?: never, sdkFollowing?: never })
const { socFromProduct } = usable ? await load('local/shared.ts') : ({} as { socFromProduct?: never })

describe.skipIf(!usable)('module client contracts', () => {
  it('keeps the local scan routes and payloads', async () => {
    const { client, calls } = transport()
    const local = localClient(client)
    await local.scan({ slots: [1, 2], confirmed: true })
    await local.scanStatus('a scan/id')
    await local.cancelScan('scan-1')
    expect(calls).toEqual([
      { method: 'POST', path: '/api/scan', body: { slots: [1, 2], confirmed: true } },
      { method: 'GET', path: '/api/scan?id=a%20scan%2Fid', body: undefined },
      { method: 'POST', path: '/api/scan/cancel', body: { id: 'scan-1' } },
    ])
  })

  it('keeps the script-slot and Home Assistant routes and payloads', async () => {
    const { client, calls } = transport()
    const slots = scriptSlotsClient(client), ha = homeAssistantClient(client)
    await slots.save({ slot: 2, resetScript: 'reset', fastbootScript: null })
    await slots.remove(2)
    await ha.configure('http://ha:8123', 'secret')
    await ha.enabled(false)
    await ha.test()
    expect(calls).toEqual([
      { method: 'POST', path: '/api/slots/script', body: { slot: 2, resetScript: 'reset', fastbootScript: null } },
      { method: 'POST', path: '/api/slots/script/remove', body: { slot: 2 } },
      { method: 'POST', path: '/api/ha', body: { url: 'http://ha:8123', token: 'secret' } },
      { method: 'POST', path: '/api/ha/enabled', body: { enabled: false } },
      { method: 'POST', path: '/api/ha/test', body: undefined },
    ])
  })

  it('streams boardctrl commands through the generic client, with sdk as the default group', async () => {
    const { client, streams } = transport()
    const write = () => {}
    expect(await sdkCommand(client, ['build'], false, write)).toEqual({ code: 0, download: null })
    await sdkCommand(client, ['status'], true, write, 'raw')
    expect(streams).toEqual([
      { path: '/api/sdk', payload: { args: ['build'], json: false, group: 'sdk' } },
      { path: '/api/sdk', payload: { args: ['status'], json: true, group: 'raw' } },
    ])
  })

  it('follows a build again by its job id when the stream drops, and gives a drop before the id back', async () => {
    const asked: string[][] = [], told: string[] = []
    const answers: Array<(out: (stream: 'stdout' | 'stderr', text: string) => void) => Promise<{ code: number, download: null }>> = [
      async out => { out('stdout', 'build job j-42 on srv1: make linux\n'); throw new Error('socket hang up') },
      async () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) },
      async out => { out('stdout', '  | linking\n'); return { code: 3, download: null } },
    ]
    const client = {
      streamCommand: async (_path: string, payload: { args: string[] }, out: (stream: 'stdout' | 'stderr', text: string) => void) => { asked.push(payload.args); return answers.shift()!(out) },
    } as unknown as BoardsClient
    const result = await (sdkFollowing as (...args: any[]) => Promise<{ code: number, download: null }>)(client, ['build', 'k3-sdk', 'linux', '--timeout', '600'], false, (_stream: 'stdout' | 'stderr', text: string) => told.push(text), [1, 1])
    // The build's own exit code, from the follow that saw it end; the build was asked for once.
    expect(result).toEqual({ code: 3, download: null })
    expect(asked).toEqual([['build', 'k3-sdk', 'linux', '--timeout', '600'], ['job', 'k3-sdk', 'j-42', '--follow'], ['job', 'k3-sdk', 'j-42', '--follow']])
    expect(told.filter(line => line.includes('j-42 在构建服务器上继续'))).toHaveLength(2)

    // No job id yet: the drop is the caller's, and the build is not asked for again.
    asked.length = 0
    answers.push(async () => { throw new Error('socket hang up') })
    await expect(sdkFollowing(client, ['build', 'k3-sdk', 'linux'], false, () => {}, [1])).rejects.toThrow('socket hang up')
    expect(asked).toHaveLength(1)
    // A command that is not a follow is passed through as it is.
    answers.push(async () => { throw new Error('socket hang up') })
    await expect(sdkFollowing(client, ['status', 'k3-sdk'], false, () => {}, [1])).rejects.toThrow('socket hang up')
    // Answers from boardd itself end it.
    answers.push(async () => { throw new BoardsApiError(400, 'no such job', null) })
    await expect(sdkFollowing(client, ['job', 'k3-sdk', 'j-9', '--follow'], false, () => {}, [1])).rejects.toThrow('no such job')
  })

  it('keeps the scan product to SoC rules', () => {
    expect(socFromProduct('k1_deb1')).toBe('k1')
    expect(socFromProduct('K1-pegasus')).toBe('k1')
    expect(socFromProduct('any-board')).toBeNull()
  })
})
