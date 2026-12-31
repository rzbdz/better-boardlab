import { createServer, request as httpRequest } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BoardsClient, BoardsApiError } from '../src/shared/client.ts'
import { exitCode } from '../src/cli/main.ts'

describe('the client while boardd is away', () => {
  it('tries a read again until boardd is back, and never a write', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'boardlab-client-'))
    const socket = join(dir, 'boardd.sock')
    const server = createServer((_request, response) => { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{"ok":true}') })
    try {
      const client = new BoardsClient(socket)
      // Nothing listens yet: a write fails at once, a read waits for boardd.
      await expect(client.call('POST', '/api/reset', {})).rejects.toMatchObject({ code: 'unavailable' })
      const read = client.call('GET', '/api/state')
      setTimeout(() => server.listen(socket), 600)
      await expect(read).resolves.toEqual({ ok: true })
    } finally { server.close(); rmSync(dir, { recursive: true, force: true }) }
  })

  it('says a run a boardd restart interrupted apart from a failure, with an outcome of its own', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'boardlab-client-'))
    const socket = join(dir, 'boardd.sock')
    let id = ''
    const server = createServer((request, response) => {
      if (request.method === 'POST') { id = String(request.headers['x-boards-run']); request.resume(); return void request.socket.destroy() }
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ id, status: 'interrupted', message: 'boardd 重启时这块板正在刷机，没跟到结束', line: null }))
    })
    await new Promise<void>(resolve => server.listen(socket, resolve))
    try {
      const client = new BoardsClient(socket)
      const error = await client.flashPackage('b1', { url: 'https://images.test/pkg.zip' }).catch(failed => failed as BoardsApiError)
      expect(error).toMatchObject({ code: 'interrupted', message: 'boardd 重启时这块板正在刷机，没跟到结束' })
      // The CLI leaves an interrupted run with a code of its own: not a failure's 1, nor a cancel's 4.
      expect([exitCode(error), exitCode(new BoardsApiError(500, 'the flasher broke', 'hardware')), exitCode(new BoardsApiError(409, '已取消', 'cancelled')), exitCode(new BoardsApiError(423, '在用', null))]).toEqual([5, 1, 4, 3])
    } finally { server.close(); rmSync(dir, { recursive: true, force: true }) }
  })

  it('gives up soon on a read when boardd has no socket at all', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'boardlab-client-'))
    try {
      const client = new BoardsClient(join(dir, 'boardd.sock'))
      const started = Date.now()
      await expect(client.call('GET', '/api/state')).rejects.toMatchObject({ code: 'unavailable' })
      // A boardd that is not there is said in a few seconds, not after the half minute a restarting one gets.
      expect(Date.now() - started).toBeLessThan(6_000)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('sends a write again when boardd says nothing ran, and never when it says nothing at all', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'boardlab-client-'))
    try {
      // A draining worker's answer: `unavailable` — the command ran nowhere — once, then the worker serving now.
      let asked = 0
      const handover = createServer((request, response) => {
        asked++
        request.resume()
        if (asked === 1) { response.writeHead(503, { 'Content-Type': 'application/json', Connection: 'close' }); response.end('{"error":"boardd 正在换到新版本，这条命令没有执行，请重试","code":"unavailable"}'); return }
        response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{"ok":true}')
      })
      await new Promise<void>(resolve => handover.listen(join(dir, 'boardd.sock'), resolve))
      try {
        const client = new BoardsClient(join(dir, 'boardd.sock'))
        client.retryMs = [10, 10, 10]
        await expect(client.call('POST', '/api/reset', {})).resolves.toEqual({ ok: true })
        expect(asked).toBe(2)
      } finally { handover.close() }
      // A connection dropped with no answer is not boardd's word that nothing ran: a write is not sent again.
      let dropped = 0
      const dying = createServer((request, response) => { dropped++; request.resume(); response.destroy() })
      await new Promise<void>(resolve => dying.listen(join(dir, 'dying.sock'), resolve))
      try {
        const client = new BoardsClient(join(dir, 'dying.sock'))
        client.retryMs = [10, 10, 10]
        await expect(client.call('POST', '/api/reset', {})).rejects.toBeTruthy()
        expect(dropped).toBe(1)
      } finally { dying.close() }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('sends a streamed command again when boardd says nothing ran, since its answer carries the code', async () => {
    // A streamed command (`/api/cli`, a module's own streaming endpoint) answers errors as a JSON body too; the body's
    // `code` is what tells a draining worker's answer from a real refusal. It used to be dropped, so the retry the
    // comment promises never ran and the command failed spuriously in the middle of a handover.
    const dir = mkdtempSync(join(tmpdir(), 'boardlab-client-'))
    try {
      let asked = 0
      const handover = createServer((request, response) => {
        asked++
        request.resume()
        if (asked === 1) { response.writeHead(503, { 'Content-Type': 'application/json', Connection: 'close' }); response.end('{"error":"boardd 正在换到新版本，这条命令没有执行，请重试","code":"unavailable"}'); return }
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        response.end('event: exit\ndata: {"code":0,"download":null}\n\n')
      })
      await new Promise<void>(resolve => handover.listen(join(dir, 'boardd.sock'), resolve))
      try {
        const client = new BoardsClient(join(dir, 'boardd.sock'))
        client.retryMs = [10, 10, 10]
        const out: string[] = []
        await expect(client.proxy(['help'], false, (stream, text) => out.push(`${stream}:${text}`))).resolves.toEqual({ code: 0, download: null })
        expect(asked).toBe(2)
      } finally { handover.close() }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('carries the caller\'s working directory to the command it has boardd run', async () => {
    // A command that answers about "here" (`boardlab sdk where` with no path) is run by boardd's CLI, in boardd's own
    // directory; the caller's cwd has to travel with it, or the answer is about the wrong machine's tree.
    const dir = mkdtempSync(join(tmpdir(), 'boardlab-client-'))
    try {
      let body: { cwd?: string } = {}
      const server = createServer((request, response) => {
        let text = ''
        request.on('data', chunk => { text += chunk })
        request.on('end', () => {
          try { body = JSON.parse(text) } catch {}
          response.writeHead(200, { 'Content-Type': 'text/event-stream' })
          response.end('event: exit\ndata: {"code":0,"download":null}\n\n')
        })
      })
      await new Promise<void>(resolve => server.listen(join(dir, 'boardd.sock'), resolve))
      try {
        const client = new BoardsClient(join(dir, 'boardd.sock'))
        await client.proxy(['sdk', 'where'], false, () => {})
        expect(body.cwd).toBe(process.cwd())
      } finally { server.close() }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('fails a read at once when its caller asks for no waits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'boardlab-client-'))
    try {
      const client = new BoardsClient(join(dir, 'boardd.sock'))
      client.retryMs = []
      const started = Date.now()
      await expect(client.call('GET', '/api/state')).rejects.toMatchObject({ code: 'unavailable' })
      expect(Date.now() - started).toBeLessThan(150)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('a run whose connection drops', () => {
  it('follows the run by the id it chose until it ends, and never sends the request again', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'boardlab-client-'))
    const socket = join(dir, 'boardd.sock')
    const posts: string[] = [], reads: string[] = []
    let status = 'running'
    const server = createServer((request, response) => {
      if (request.method === 'POST') {
        posts.push(String(request.headers['x-boards-run']))
        // The worker died mid-flash: the connection drops with no answer.
        request.resume(); return void request.socket.destroy()
      }
      reads.push(request.url!)
      const id = new URL(request.url!, 'http://x').searchParams.get('id')
      if (id !== posts[0]) { response.writeHead(404, { 'Content-Type': 'application/json' }); return void response.end('{"error":"没有这次运行","code":"not-found"}') }
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ id, status, message: status === 'succeeded' ? 'written' : status === 'cancelled' ? '已取消：b1' : null }))
    })
    await new Promise<void>(resolve => server.listen(socket, resolve))
    try {
      const client = new BoardsClient(socket)
      client.followMs = 10
      const told: string[] = []
      client.onReconnect = id => told.push(id)
      const flashing = client.flashPackage('b1', { url: 'https://images.test/pkg.zip' })
      setTimeout(() => { status = 'succeeded' }, 60)
      await expect(flashing).resolves.toEqual({ output: 'written' })
      expect(posts).toHaveLength(1)
      expect(posts[0]).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
      expect(told).toEqual(posts)
      expect(reads.every(url => url === `/api/run?id=${posts[0]}`)).toBe(true)

      // A run that ended otherwise fails with its own outcome; a cancelled one as cancelled.
      status = 'cancelled'; posts.length = 0
      await expect(client.flashPackage('b1', { url: 'https://images.test/pkg.zip' })).rejects.toMatchObject({ code: 'cancelled', message: '已取消：b1' })
      status = 'interrupted'; posts.length = 0
      await expect(client.bootSdk('b1', { sdk: 'x' })).rejects.toMatchObject({ code: 'interrupted' })
      // Each run has its own id.
      expect(told[1]).not.toBe(told[2])
      // A chosen id is used once.
      client.nextRun = 'chosen-run-id-1'; posts.length = 0; status = 'succeeded'
      await client.boot('b1', ['Image'])
      expect(posts).toEqual(['chosen-run-id-1'])
    } finally { server.close(); rmSync(dir, { recursive: true, force: true }) }
  })

  it('stops following a run that makes no progress for too long, and says it goes on in boardd', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'boardlab-client-'))
    const socket = join(dir, 'boardd.sock')
    let id = ''
    const server = createServer((request, response) => {
      if (request.method === 'POST') { id = String(request.headers['x-boards-run']); request.resume(); return void request.socket.destroy() }
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ id, status: 'running', line: 'writing 10%', message: null }))
    })
    await new Promise<void>(resolve => server.listen(socket, resolve))
    try {
      const client = new BoardsClient(socket)
      client.followMs = 10
      client.followQuietMs = 80
      await expect(client.flashPackage('b1', { url: 'https://images.test/pkg.zip' })).rejects.toMatchObject({ code: 'timeout', message: expect.stringContaining('接着跑') })
    } finally { server.close(); rmSync(dir, { recursive: true, force: true }) }
  })

  it('gives the dropped connection back when boardd never started the run', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'boardlab-client-'))
    const socket = join(dir, 'boardd.sock')
    const server = createServer((request, response) => {
      if (request.method === 'POST') { request.resume(); return void request.socket.destroy() }
      response.writeHead(404, { 'Content-Type': 'application/json' }); response.end('{"error":"没有这次运行","code":"not-found"}')
    })
    await new Promise<void>(resolve => server.listen(socket, resolve))
    try {
      const client = new BoardsClient(socket)
      await expect(client.flashPackage('b1', { url: 'https://images.test/pkg.zip' })).rejects.toThrow(/socket hang up|ECONNRESET/)
    } finally { server.close(); rmSync(dir, { recursive: true, force: true }) }
  })

  it('hands a run\'s progress lines as boardd reports them while the request that started it waits', async () => {
    // A flash request stays open until the run ends, so its answer says nothing while it goes: the client reads the run
    // by the id it chose (`GET /api/run`) and gives each new `line` to `onLine`, until the request answers at last.
    const dir = mkdtempSync(join(tmpdir(), 'boardlab-client-'))
    const socket = join(dir, 'boardd.sock')
    let id = '', polls = 0
    let finish!: () => void
    const server = createServer((request, response) => {
      if (request.method === 'POST') {
        id = String(request.headers['x-boards-run']); request.resume()
        finish = () => { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{"output":"written"}') }
        return
      }
      polls++
      response.writeHead(200, { 'Content-Type': 'application/json' })
      const line = polls < 3 ? 'flash pkg.tar.gz: reading' : polls < 5 ? 'unpack pkg.tar.gz 40%' : 'flash rootfs 80%'
      response.end(JSON.stringify({ id, status: 'running', line, message: null }))
    })
    await new Promise<void>(resolve => server.listen(socket, resolve))
    try {
      const client = new BoardsClient(socket)
      client.followMs = 10
      const lines: string[] = []
      const flashing = client.flashPackage('b1', { url: 'https://images.test/pkg.tar.gz' }, null, line => lines.push(line))
      // Let the polls read the changing run line, then finish the request.
      for (const deadline = Date.now() + 1000; lines.length < 3 && Date.now() < deadline;) await new Promise(resolve => setTimeout(resolve, 5))
      expect(lines).toEqual(['flash pkg.tar.gz: reading', 'unpack pkg.tar.gz 40%', 'flash rootfs 80%'])
      finish()
      await expect(flashing).resolves.toEqual({ output: 'written' })
      // Once the request answered, no more polling: a run that ended is not asked about again.
      const seen = polls
      await new Promise(resolve => setTimeout(resolve, 60))
      expect(polls).toBe(seen)
    } finally { server.close(); rmSync(dir, { recursive: true, force: true }) }
  })

  it('hands the lines too while following a run whose connection dropped', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'boardlab-client-'))
    const socket = join(dir, 'boardd.sock')
    let id = '', posts = 0, reads = 0
    const server = createServer((request, response) => {
      if (request.method === 'POST') {
        posts++; id = String(request.headers['x-boards-run']); request.resume()
        // The worker died mid-flash: the connection drops once a progress line was there to read.
        if (posts === 1) setTimeout(() => request.socket.destroy(), 60)
        return
      }
      reads++
      response.writeHead(200, { 'Content-Type': 'application/json' })
      // After the drop, the followed run goes on: a line, then its end. The first run line is only read before the drop
      // if a poll happened to land in those 60 ms; the followed read always gives its own lines.
      const dropped = posts === 1 && reads < 3
      response.end(JSON.stringify(dropped
        ? { id, status: 'running', line: 'flash pkg.tar.gz: reading', message: null }
        : { id, status: 'succeeded', line: 'flash rootfs 50%', message: 'written' }))
    })
    await new Promise<void>(resolve => server.listen(socket, resolve))
    try {
      const client = new BoardsClient(socket)
      client.followMs = 10
      const lines: string[] = []
      await expect(client.flashPackage('b1', { url: 'https://images.test/pkg.tar.gz' }, null, line => lines.push(line))).resolves.toEqual({ output: 'written' })
      expect(lines).toContain('flash rootfs 50%')
      // No line is given twice, whichever read saw it first.
      expect(new Set(lines).size).toBe(lines.length)
    } finally { server.close(); rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('sending a file when boardd has no room', () => {
  /** The same client against a boardd that answers usage and tickets, with a copy that fails the way a full disk does. */
  async function lab(answer: { usage: unknown, copyFails?: string }) {
    const dir = mkdtempSync(join(tmpdir(), 'boardlab-client-'))
    const socket = join(dir, 'boardd.sock')
    const seen: Array<{ path: string, body: Record<string, unknown> }> = []
    const server = createServer((request, response) => {
      let text = ''
      request.on('data', chunk => { text += chunk })
      request.on('end', () => {
        const body = text ? JSON.parse(text) as Record<string, unknown> : {}
        seen.push({ path: request.url!, body })
        response.writeHead(200, { 'Content-Type': 'application/json' })
        if (request.url === '/api/files/usage') return void response.end(JSON.stringify(answer.usage))
        if (request.url === '/api/files/ticket') return void response.end(JSON.stringify({ id: 'a'.repeat(32), path: '/files/.incoming/x/Image.itb' }))
        if (request.url === '/api/files/adopt') return void response.end(JSON.stringify({ sha256: body.sha256 }))
        if (request.url?.startsWith('/api/files/')) return void response.end(JSON.stringify({ present: false }))
        response.end('{}')
      })
    })
    await new Promise<void>(resolve => server.listen(socket, resolve))
    const client = new BoardsClient({
      label: 'ssh://lab.example', kind: 'ssh',
      request: (method, path, headers) => httpRequest({ socketPath: socket, method, path, headers }),
      copyFile: async () => { if (answer.copyFails) throw new Error(answer.copyFails) },
    }, 'user:alice')
    const file = join(dir, 'Image.itb')
    writeFileSync(file, Buffer.alloc(4096, 1))
    return { client, file, seen, close: () => { server.close(); rmSync(dir, { recursive: true, force: true }) } }
  }

  it('sends the file size with the ticket, so boardd can refuse a file the store could not hold before any copy', async () => {
    const { client, file, seen, close } = await lab({ usage: { used: 0, files: 0, pending: 0, max: 20 * 2 ** 30, free: 100 * 2 ** 30, keepDays: 3 } })
    try {
      await client.sendFile(file)
      expect(seen.find(item => item.path === '/api/files/ticket')!.body).toMatchObject({ name: 'Image.itb', size: 4096 })
    } finally { close() }
  })

  it('tells a copy that failed on a full disk from one that failed for another reason', async () => {
    // The reporter saw only sftp's "Failure": when the disk beside the store has no room for the file, say so. (feedback #131)
    const full = await lab({ usage: { used: 1000, files: 1, pending: 0, max: 20 * 2 ** 30, free: 1024, keepDays: 3 }, copyFails: "Couldn't write to remote file \"/files/.incoming/x/Image.itb\": Failure" })
    try {
      await expect(full.client.sendFile(full.file)).rejects.toThrow(/磁盘满了或快满了：要传 4 KiB，磁盘只剩 1 KiB.*boardlab files/)
    } finally { full.close() }
    // Plenty of room, yet the copy failed: the copy's own words stand, with no made-up disk story.
    const roomy = await lab({ usage: { used: 0, files: 0, pending: 0, max: 20 * 2 ** 30, free: 100 * 2 ** 30, keepDays: 3 }, copyFails: 'Permission denied' })
    try {
      await expect(roomy.client.sendFile(roomy.file)).rejects.toThrow(/^把 .* 传到 boardd 所在机器失败：Permission denied$/)
    } finally { roomy.close() }
  })

  it('names the store bound instead of the disk when the file is larger than files.maxBytes', async () => {
    const bounded = await lab({ usage: { used: 0, files: 0, pending: 0, max: 1024, free: 100 * 2 ** 30, keepDays: 3 }, copyFails: 'Failure' })
    try {
      await expect(bounded.client.sendFile(bounded.file)).rejects.toThrow(/超过了 boardd 文件库的上限.*files\.maxBytes/)
    } finally { bounded.close() }
  })
})
