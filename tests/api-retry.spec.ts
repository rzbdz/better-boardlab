// @vitest-environment jsdom
/** The page's calls while boardd is away: a read waits for it to come back, a write is never sent twice. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, call, onFetched } from '../src/ui/api.ts'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('the page while boardd restarts', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

  it('tries a read again after a failed connection or a proxy 502, and gives a write one try', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(json(502, { error: 'bad gateway' }))
      .mockResolvedValueOnce(json(200, { ok: true }))
    vi.stubGlobal('fetch', fetch)
    const read = call('GET', 'api/state')
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(read).resolves.toEqual({ ok: true })
    expect(fetch).toHaveBeenCalledTimes(3)

    fetch.mockReset().mockResolvedValue(json(502, { error: 'bad gateway' }))
    await expect(call('POST', 'api/reset', { board: 'b1' })).rejects.toMatchObject({ status: 502 })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('takes boardd\'s own 502 (a board host that failed, with its code) as the answer, without trying again', async () => {
    const fetch = vi.fn().mockResolvedValue(json(502, { error: '主机没有回答', code: 'hardware' }))
    vi.stubGlobal('fetch', fetch)
    await expect(call('GET', 'api/boards/b1/config')).rejects.toMatchObject({ status: 502, code: 'hardware', message: '主机没有回答' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('a write that is a run, when its connection drops', () => {
  it('is followed by the run id it was sent under, instead of being sent again', async () => {
    vi.useFakeTimers()
    const posts: string[] = []
    let id = ''
    let reads = 0
    vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
      if (String(path).startsWith('api/run')) {
        reads++
        return json(200, reads === 1
          ? { id, boards: ['b1'], kind: 'boot', label: '启动中', by: 'user:alice', since: '2026-12-04T00:00:00Z', line: 'step 2 of 3', status: 'running', message: null, endedAt: null }
          : { id, boards: ['b1'], kind: 'boot', label: '启动中', by: 'user:alice', since: '2026-12-04T00:00:00Z', line: 'step 3 of 3', status: 'succeeded', message: '起来了', endedAt: '2026-12-04T00:01:00Z' })
      }
      id = String((init?.headers as Record<string, string>)['x-boards-run'])
      posts.push(id)
      throw new TypeError('Failed to fetch')
    }))
    const out = call<{ output: string }>('POST', 'api/boot/sdk', { board: 'b1', sdk: 'sdk-a' }, undefined, { follow: true })
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(out).resolves.toMatchObject({ output: '起来了' })
    // Sent once, never again.
    expect(posts.length).toBe(1)
    vi.useRealTimers()
  })

  it('keeps the error when boardd never took it (a read has no run)', async () => {
    const fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetch)
    await expect(call('POST', 'api/lock', { board: 'b1', purpose: '调试' })).rejects.toThrow('Failed to fetch')
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('a page drawing its own data', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('is not asked to redraw by the history it reads itself', async () => {
    // The history page reads `api/history` on every refresh. Announcing that read as a fetch would bump the refresh
    // key the read is made on: the page would redraw itself straight back into the same read, forever.
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(json(200, { actions: [], leases: [] })))
    vi.stubGlobal('fetch', fetch)
    const told: string[] = []
    const stop = onFetched(() => told.push('fetch'))
    try {
      await call('GET', 'api/history')
      await Promise.resolve()
      expect(told).toEqual(['fetch'])
      told.length = 0
      await api.history({ kind: 'flash' })
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(told).toEqual([])
    } finally { stop() }
  })
})
