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
