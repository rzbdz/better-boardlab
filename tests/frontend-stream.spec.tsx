// @vitest-environment jsdom
/**
 * A job's stream that cannot be opened because boardd is away (a worker being replaced answers 502 a moment) is asked
 * again, as a read is tried again, so the page's flash plan is not lost to it. A refusal that says why (a board held)
 * is not tried again, and a job's own failure is told as one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { stream } from '../src/ui/api.ts'

const sse = (plan: unknown) => `event: out\ndata: ${JSON.stringify({ text: 'fetching new.zip 100%' })}\n\nevent: exit\ndata: ${JSON.stringify({ ok: true, plan })}\n\n`

afterEach(() => vi.unstubAllGlobals())

describe('a job stream that drops before its exit', () => {
  it('is opened again while boardd is away, and the job\'s answer is read', async () => {
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
      calls++
      // The first two attempts find boardd's worker being replaced (a proxy's 502), then it answers.
      if (calls <= 2) return new Response('{"error":"<html>502</html>"}', { status: 502, headers: { 'content-type': 'application/json' } })
      expect(path).toBe('api/flash/plan')
      expect(JSON.parse(String(init?.body))).toEqual({ board: 'b1' })
      return new Response(sse({ package: 'new.zip' }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }))
    const lines: string[] = []
    const out = await stream('api/flash/plan', { board: 'b1' }, { line: text => lines.push(text) })
    expect(out).toEqual({ ok: true, plan: { package: 'new.zip' } })
    expect(lines).toEqual(['fetching new.zip 100%'])
    expect(calls).toBe(3)
  })

  it('is not tried again when boardd answers why, and a job that failed is a failure', async () => {
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async () => { calls++; return new Response('{"error":"b1 正被别人用着","code":"locked"}', { status: 423, headers: { 'content-type': 'application/json' } }) }))
    await expect(stream('api/flash/plan', { board: 'b1' }, { line: () => {} })).rejects.toThrow('b1 正被别人用着')
    expect(calls).toBe(1)
    vi.stubGlobal('fetch', vi.fn(async () => new Response('event: exit\ndata: {"ok":false,"message":"刷机包读不了"}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })))
    await expect(stream('api/flash/plan', { board: 'b1' }, { line: () => {} })).rejects.toThrow('刷机包读不了')
  })
})

describe('a job stream that drops after it opened', () => {
  /** A body that sends `chunks` and then ends (or errors), as a stream cut off mid-job looks to the reader. */
  const cut = (chunks: string[], after: 'end' | 'error' = 'end') => new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
      if (after === 'error') controller.error(new Error('network error')); else controller.close()
    },
  })

  it('is followed by the run id the page chose, and says how the run ended', async () => {
    vi.useFakeTimers()
    const sent: string[] = []
    let id = ''
    let reads = 0
    vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
      if (path.startsWith('api/run')) {
        reads++
        // The job goes on in boardd: its latest line, then its outcome.
        if (reads === 1) return new Response(JSON.stringify({ id, boards: ['b1'], kind: 'boot', label: '启动中', by: 'user:alice', since: '2026-12-04T00:00:00Z', line: 'step 2 of 3', status: 'running', message: null, endedAt: null }), { headers: { 'content-type': 'application/json' } })
        return new Response(JSON.stringify({ id, boards: ['b1'], kind: 'boot', label: '启动中', by: 'user:alice', since: '2026-12-04T00:00:00Z', line: 'step 3 of 3', status: 'succeeded', message: '起来了', endedAt: '2026-12-04T00:01:00Z' }), { headers: { 'content-type': 'application/json' } })
      }
      sent.push(String((init?.headers as Record<string, string>)['x-boards-run']))
      id = sent[0]!
      return new Response(cut(['event: out\ndata: {"text":"step 1 of 3"}\n\n']), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }))
    const lines: string[] = []
    const out = stream('api/boot/sdk', { board: 'b1', sdk: 'sdk-a' }, { line: text => lines.push(text) })
    // The stream drops; the page follows the run it started, by the id it put in the header.
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(out).resolves.toEqual({ ok: true, message: '起来了' })
    expect(sent).toEqual([id])
    expect(lines).toEqual(['step 1 of 3', 'step 2 of 3'])
    vi.useRealTimers()
  })

  it('keeps the error when the endpoint runs nothing boardd keeps as a run', async () => {
    vi.stubGlobal('fetch', vi.fn(async (path: string) => path.startsWith('api/run')
      ? new Response('{"error":"没有这次运行：x","code":"not-found"}', { status: 404, headers: { 'content-type': 'application/json' } })
      : new Response(cut([], 'error'), { status: 200, headers: { 'content-type': 'text/event-stream' } })))
    await expect(stream('api/clients/install', { id: 'm1' }, { line: () => {} })).rejects.toThrow('network error')
  })

  it('does not follow when the page stopped it itself', async () => {
    const stop = new AbortController()
    const fetch = vi.fn(async () => { stop.abort(); return new Response(cut([], 'error'), { status: 200, headers: { 'content-type': 'text/event-stream' } }) })
    vi.stubGlobal('fetch', fetch)
    await expect(stream('api/boot/sdk', { board: 'b1' }, { line: () => {} }, stop.signal)).rejects.toThrow('network error')
    expect(fetch.mock.calls.every(([path]) => !String(path).startsWith('api/run'))).toBe(true)
  })
})
