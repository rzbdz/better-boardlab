/** HTTP API on 127.0.0.1 for the web page and on a Unix socket for the CLI and DSH plugin. */
import { spawn } from 'node:child_process'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { chmodSync, createReadStream, existsSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { userInfo } from 'node:os'
import { extname, join } from 'node:path'
import type { BoardEvent } from '../shared/types.ts'
import { BoardError } from '../core/errors.ts'
import type { BoardLab } from '../core/lab.ts'
import { stripAnsi } from '../core/text.ts'
import type { BspApi } from '../modules/bsp/index.ts'
import type { HomeAssistantApi } from '../modules/home-assistant/index.ts'
import type { LocalApi } from '../modules/local/index.ts'
import type { ScriptSlotsApi } from '../modules/script-slots/index.ts'

const STATUS: Record<BoardError['code'], number> = { 'not-found': 404, invalid: 400, locked: 423, forbidden: 403, conflict: 409, hardware: 502 }
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.map': 'application/json' }
const HOLDER_HEADER = 'x-boards-holder'
const USER_HEADER = 'x-boards-user'
const AGENT = /^(user|claude|dsh|workspace):[^\s]{1,120}$/

/**
 * `origins` are the addresses the page is also served at through a reverse proxy (`https://example.org`), whose
 * writes are accepted; the proxy forwards with `Host: 127.0.0.1:<port>`.
 */
export interface ServeOptions { port: number, hosts?: string[], origins?: string[], socketPath: string, uiDir: string | null, cli?: string, stateDir?: string }
/** What the API needs from how boardd runs: its own CLI (to run commands for older clients) and state directory. */
type ApiOptions = { cli?: string, stateDir?: string }

type Caller = { holder: string, local: boolean }
type Handler = (input: { body: any, query: URLSearchParams, caller: Caller, request: IncomingMessage, response: ServerResponse }) => unknown

export function createApi(service: BoardLab, options: ApiOptions = {}): (request: IncomingMessage, response: ServerResponse, caller: Caller) => Promise<void> {
  const token = (body: any) => typeof body?.token === 'string' ? body.token : null
  const who = (caller: Caller, body: any) => ({ holder: caller.holder, token: token(body) })
  const mod = <T>(id: string): T => { if (!service.has(id)) throw new BoardError('not-found', `这个 boardd 没有装 ${id} 模块`); return service.module<T>(id) }
  const scanner = () => mod<LocalApi>('local').scanner
  const ha = () => mod<HomeAssistantApi>('home-assistant')
  const scripts = () => mod<ScriptSlotsApi>('script-slots')
  const routes: Record<string, Handler> = {
    'GET /api/state': ({ caller }) => service.state(caller.holder),
    'GET /api/board': ({ query }) => service.boards.detail(required(query.get('name'), 'name')),
    'GET /api/history': () => service.history(),
    'GET /api/consoles': () => service.consoles.reap(),
    'GET /api/scan': ({ query }) => scanner().get(required(query.get('id'), 'id')),
    'GET /api/scan/evidence': ({ query }) => scanner().evidence(required(query.get('id'), 'id')),
    'GET /api/log': async ({ query }) => ({ lines: (await service.consoles.log(required(query.get('board'), 'board'), query.get('die') ?? undefined, Number(query.get('lines') ?? 200))).map(stripAnsi) }),
    'GET /api/export.toml': ({ response }) => { response.setHeader('Content-Type', 'text/plain; charset=utf-8'); return service.boards.exportToml() },
    'POST /api/lock': ({ body, caller, request }) => {
      const abort = new AbortController()
      request.socket.once('close', () => abort.abort())
      return service.locks.lock(required(body.board, 'board'), caller.holder, String(body.purpose ?? ''), { queue: body.queue === 'join' || body.queue === 'wait' ? body.queue : 'none', signal: abort.signal })
    },
    'POST /api/unlock': ({ body, caller }) => { service.locks.unlock(required(body.board, 'board'), who(caller, body)); return { ok: true } },
    'POST /api/unqueue': ({ body, caller }) => { service.locks.unqueue(required(body.board, 'board'), caller.holder); return { ok: true } },
    'POST /api/steal': ({ body, caller }) => service.locks.steal(required(body.board, 'board'), caller.holder, String(body.reason ?? '')),
    'POST /api/reset': async ({ body, caller }) => { await service.relay.reset(required(body.board, 'board'), who(caller, body)); return { ok: true } },
    'POST /api/confirm': async ({ body, caller }) => ({ message: await service.relay.confirm(required(body.board, 'board'), caller.holder, typeof body.note === 'string' ? body.note : '') }),
    'POST /api/fastboot': async ({ body, caller }) => { await service.relay.fastboot(required(body.board, 'board'), who(caller, body)); return { ok: true } },
    'POST /api/console/input': async ({ body, caller }) => { await service.consoles.input(required(body.board, 'board'), who(caller, body), { die: body.die, data: String(body.data ?? ''), human: body.human === true }); return { ok: true } },
    'POST /api/send': ({ body, caller }) => service.consoles.send(required(body.board, 'board'), who(caller, body), { die: body.die, text: String(body.text ?? ''), newline: body.newline, wait: body.wait, timeoutMs: body.timeoutMs }),
    'POST /api/stage': async ({ body, caller }) => ({ output: await service.download.stage(required(body.board, 'board'), who(caller, body), { die: body.die, firmware: required(body.firmware, 'firmware') }) }),
    'POST /api/boot/sdk': async ({ body, caller }) => ({ output: await service.download.build(required(body.board, 'board'), who(caller, body), { sdk: required(body.sdk, 'sdk'), method: body.method === 'download' ? 'download' : 'load', variant: optional(body.variant) }) }),
    'POST /api/boot': async ({ body, caller }) => {
      if (!Array.isArray(body.files) || body.files.some((file: unknown) => typeof file !== 'string')) throw new BoardError('invalid', 'files 要是文件路径数组')
      return { output: await service.download.boot(required(body.board, 'board'), who(caller, body), { die: body.die, files: body.files }) }
    },
    'POST /api/scan': ({ body, caller }) => scanner().start(caller.holder, { slots: body.slots, boards: body.boards, confirmed: body.confirmed === true }),
    'POST /api/scan/cancel': ({ body, caller }) => { scanner().cancel(caller.holder, required(body.id, 'id')); return { ok: true } },
    'POST /api/proposals': async ({ body, caller }) => { await service.proposals.resolve(caller.holder, body.ids ?? [], body.decision === 'apply' ? 'apply' : 'reject', body.names && typeof body.names === 'object' ? body.names : {}); return { ok: true } },
    'POST /api/slots/script': ({ body, caller }) => scripts().save(caller.holder, { slot: Number(body.slot), label: typeof body.label === 'string' ? body.label : null, resetScript: String(body.resetScript ?? ''), fastbootScript: typeof body.fastbootScript === 'string' ? body.fastbootScript : null }),
    'POST /api/slots/script/remove': ({ body, caller }) => { scripts().remove(caller.holder, Number(body.slot)); return { ok: true } },
    'POST /api/ha': ({ body, caller }) => ha().configure(caller.holder, { url: required(body.url, 'url'), token: body.token }),
    'POST /api/ha/enabled': ({ body, caller }) => ha().setEnabled(caller.holder, body.enabled === true),
    'POST /api/ha/test': ({ caller }) => ha().test(caller.holder),
    'POST /api/labs': ({ body, caller }) => service.backends.configure(caller.holder, required(body.id, 'id'), {
      enabled: body.enabled === true, url: optional(body.url), username: optional(body.username), password: optional(body.password), jump: optional(body.jump), devices: optional(body.devices),
    }),
    'POST /api/labs/test': ({ body, caller }) => service.backends.test(caller.holder, required(body.id, 'id')),
    'GET /api/labs/slots': ({ query }) => service.backends.ports(required(query.get('id'), 'id'), { fresh: query.get('fresh') === '1' }),
    'POST /api/labs/bind': async ({ body, caller }) => ({ board: await service.backends.bind(caller.holder, required(body.id, 'id'), { host: required(body.host, 'host'), console: required(body.console, 'console'), usb: required(body.usb, 'usb'), name: optional(body.name) }) }),
    'POST /api/labs/discover': ({ body, caller }) => service.backends.discover(caller.holder, required(body.id, 'id'), body.confirmed === true, { human: body.human === true, host: optional(body.host) }),
    'POST /api/boards/add': ({ body, caller }) => { service.boards.add(caller.holder, body); return { ok: true } },
    'POST /api/boards/remove': async ({ body, caller }) => { await service.boards.remove(caller.holder, required(body.name, 'name')); return { ok: true } },
    'POST /api/board': ({ body, caller }) => { service.boards.update(caller.holder, required(body.name, 'name'), { notes: body.notes, slot: body.slot }); return { ok: true } },
  }

  // Every endpoint, for programs finding their way around (GET /api).
  const streams = ['GET /api/events', 'GET /api/console', 'POST /api/sdk', 'POST /api/cli', 'GET /api/files/<sha256>', 'PUT /api/files/<sha256>']
  routes['GET /api'] = () => ({ endpoints: [...Object.keys(routes), ...streams].sort((a, b) => a.split(' ')[1]!.localeCompare(b.split(' ')[1]!)) })

  return async (request, response, caller) => {
    const url = new URL(request.url ?? '/', 'http://boardd')
    if (request.method === 'GET' && url.pathname === '/api/events') return streamEvents(service, response)
    if (request.method === 'GET' && url.pathname === '/api/console') return streamConsole(service, url.searchParams, request, response)
    if (request.method === 'POST' && url.pathname === '/api/sdk') return streamSdk(service, request, response, caller)
    if (request.method === 'POST' && url.pathname === '/api/cli') return streamCli(request, response, caller, options)
    const file = url.pathname.match(/^\/api\/files\/([0-9a-f]{64})$/)
    if (file) return files(service, file[1]!, url.searchParams.get('name') ?? 'file', request, response, caller)
    const route = routes[`${request.method} ${url.pathname}`]
    response.setHeader('Cache-Control', 'no-store')
    if (!route) return void send(response, 404, { error: '没有这个接口' })
    try {
      const body = request.method === 'POST' ? await readJson(request) : {}
      const result = await route({ body, query: url.searchParams, caller, request, response })
      if (typeof result === 'string') response.end(result)
      else send(response, 200, result ?? { ok: true })
    } catch (error) {
      if (error instanceof BoardError) send(response, STATUS[error.code], { error: error.message, code: error.code })
      else send(response, 500, { error: (error as Error).message })
    }
  }
}

/** Boot files from remote CLIs: GET says whether boardd has one, PUT sends it (the body is the file). */
async function files(service: BoardLab, sha256: string, name: string, request: IncomingMessage, response: ServerResponse, caller: Caller) {
  try {
    if (request.method === 'GET' && new URL(request.url ?? '/', 'http://boardd').searchParams.get('download') === '1') {
      const file = service.files.get(sha256)
      if (!file) return send(response, 404, { error: '没有这个文件' })
      response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(statSync(file.path).size) })
      return void createReadStream(file.path).pipe(response)
    }
    if (request.method === 'GET') return send(response, 200, { sha256, present: !!service.files.get(sha256) })
    if (request.method !== 'PUT') return send(response, 405, { error: '只能 GET 或 PUT' })
    send(response, 200, await service.files.put(caller.holder, sha256, name, request))
  } catch (error) {
    request.resume()
    if (error instanceof BoardError) send(response, STATUS[error.code], { error: error.message, code: error.code })
    else send(response, 500, { error: (error as Error).message })
  }
}

function required(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value) throw new BoardError('invalid', `缺少参数 ${name}`)
  return value
}

function optional(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function send(response: ServerResponse, status: number, body: unknown): void {
  if (response.headersSent) { response.end(); return }
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(body))
}

async function readJson(request: IncomingMessage): Promise<any> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > 1024 * 1024) throw new BoardError('invalid', '请求太大')
    chunks.push(chunk)
  }
  if (!size) return {}
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new BoardError('invalid', '请求不是合法 JSON') }
}

function sse(response: ServerResponse) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
  const ping = setInterval(() => response.write(': ping\n\n'), 15000)
  response.on('close', () => clearInterval(ping))
  return (event: string, data: unknown) => response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function streamEvents(service: BoardLab, response: ServerResponse) {
  const write = sse(response)
  const listener = (event: BoardEvent) => write(event.type, event)
  service.events.on('event', listener)
  response.on('close', () => service.events.off('event', listener))
  write('hello', { ok: true })
}

/**
 * Commands an older CLI does not know: boardd runs its own CLI with them for the caller, against itself, and streams the
 * output back, so new commands reach every client without updating it. Commands that only make sense on the caller's
 * machine (an interactive console, installing, choosing a boardd, running one) are refused.
 */
export const CLI_LOCAL_ONLY = new Set(['serve', 'install', 'remote', 'console'])
async function streamCli(request: IncomingMessage, response: ServerResponse, caller: Caller, options: ApiOptions) {
  let body: any
  try { body = await readJson(request) } catch (error) { return send(response, 400, { error: (error as Error).message }) }
  const args: unknown = body.args
  if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) return send(response, 400, { error: 'args 要是字符串数组' })
  if (!options.cli || !options.stateDir) return send(response, 501, { error: '这个 boardd 不代跑命令' })
  const command = (args as string[]).find(arg => !arg.startsWith('-'))
  if (command && CLI_LOCAL_ONLY.has(command)) return send(response, 400, { error: `boardlab ${command} 要在你自己的机器上跑，请更新本机的 boardlab` })
  if ((args as string[]).some(arg => arg === '--as' || arg.startsWith('--as=') || arg === '--state-dir' || arg.startsWith('--state-dir='))) {
    return send(response, 400, { error: '代跑的命令以调用者的身份执行，不能带 --as 或 --state-dir' })
  }
  const write = sse(response)
  // The same Node flags as boardd itself (on some CPUs it needs --no-sparkplug to run at all).
  const child = spawn(process.execPath, [...process.execArgv, options.cli, ...(args as string[]), ...(body.json === true ? ['--json'] : [])], {
    env: { ...process.env, BOARDS_HOLDER: caller.holder, BOARDS_STATE_DIR: options.stateDir, BOARDS_REMOTE: '', BOARDS_PROXIED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.setEncoding('utf8').on('data', text => write('out', { stream: 'stdout', text }))
  child.stderr.setEncoding('utf8').on('data', text => write('out', { stream: 'stderr', text }))
  response.on('close', () => { if (child.exitCode === null) child.kill('SIGTERM') })
  child.on('close', (code, signal) => {
    if (signal) write('out', { stream: 'stderr', text: `boardd 那边的命令被信号 ${signal} 结束了\n` })
    write('exit', { code: code ?? 1, download: null })
    response.end()
  })
  child.on('error', error => { write('error', { message: error.message }); response.end() })
}

/** `boardlab sdk`: the arguments go in as JSON; bsp's output comes back as it is written, then its exit code. */
async function streamSdk(service: BoardLab, request: IncomingMessage, response: ServerResponse, caller: Caller) {
  let body: any
  try { body = await readJson(request) } catch (error) { return send(response, 400, { error: (error as Error).message }) }
  if (!Array.isArray(body.args) || body.args.some((arg: unknown) => typeof arg !== 'string')) return send(response, 400, { error: 'args 要是字符串数组' })
  const abort = new AbortController()
  response.on('close', () => { if (!response.writableFinished) abort.abort() })
  const write = sse(response)
  try {
    if (!service.has('bsp')) throw new BoardError('not-found', '这个 boardd 没有装 bsp 模块')
    const result = await service.module<BspApi>('bsp').sdk(caller.holder, body.args, { json: body.json === true, group: body.group === 'catalog' || body.group === 'raw' ? body.group : 'sdk', signal: abort.signal, onOutput: (stream, text) => write('out', { stream, text }) })
    write('exit', result)
  } catch (error) {
    write('error', { message: (error as Error).message })
  }
  response.end()
}

/** Read-only console stream. Input always goes through /api/send under a lease. */
async function streamConsole(service: BoardLab, query: URLSearchParams, request: IncomingMessage, response: ServerResponse) {
  let session
  try { session = await service.consoles.open(query.get('board') ?? '', query.get('die') ?? undefined) }
  catch (error) { return send(response, error instanceof BoardError ? STATUS[error.code] : 502, { error: (error as Error).message }) }
  const write = sse(response)
  // `raw=1` keeps escape sequences for a terminal emulator; otherwise the text is cleaned for plain display.
  const clean = query.get('raw') === '1' ? (text: string) => text : stripAnsi
  write('history', session.history.slice(-500).map(clean))
  const decoder = new TextDecoder()
  session.onOutput(data => write('output', clean(decoder.decode(data, { stream: true }))))
  session.onClose(reason => { write('closed', reason); response.end() })
  // A viewer that vanished (a proxy keeping the connection, a sleeping laptop) is noticed when a ping cannot be written.
  const check = setInterval(() => { if (response.destroyed || !response.writable) { clearInterval(check); session.close() } }, 20_000)
  const leave = () => { clearInterval(check); session.close() }
  request.on('close', leave)
  response.on('close', leave)
}

function serveStatic(uiDir: string, pathname: string, response: ServerResponse) {
  const file = pathname === '/' ? 'index.html' : pathname.slice(1)
  const path = join(uiDir, file)
  if (file.includes('..') || !existsSync(path)) return send(response, 404, { error: 'not found' })
  response.writeHead(200, { 'Content-Type': MIME[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
  response.end(readFileSync(path))
}

/** The page always listens on loopback; extra hosts (such as a Tailscale address) are opt-in. */
export async function serve(service: BoardLab, options: ServeOptions): Promise<{ http: Server[], unix: Server, close(): Promise<void> }> {
  const api = createApi(service, { cli: options.cli, stateDir: options.stateDir })
  const human = `user:${userInfo().username}`
  const hosts = [...new Set(['127.0.0.1', ...(options.hosts ?? [])])]
  const allowed = new Set([...hosts, 'localhost'].map(host => `${host}:${options.port}`))
  const origins = new Set((options.origins ?? []).map(origin => origin.replace(/\/+$/, '')))

  const handle = (request: IncomingMessage, response: ServerResponse) => {
    // Refuse rebinding hosts and cross-site writes.
    if (!allowed.has(request.headers.host ?? '')) return send(response, 403, { error: '不接受这个地址的访问' })
    const origin = request.headers.origin
    if (request.method !== 'GET' && origin && !allowed.has(origin.replace(/^https?:\/\//, '')) && !origins.has(origin)) return send(response, 403, { error: '拒绝跨站请求' })
    const pathname = new URL(request.url ?? '/', 'http://boardd').pathname
    // People on the page name themselves so several of them can queue for one board; the default is the local user.
    const name = String(request.headers[USER_HEADER] ?? '')
    const person = /^[A-Za-z0-9_.@-]{1,40}$/.test(name) ? `user:${name}` : human
    // A remote `boardlab` CLI (through a tunnel or a proxy) acts for an agent of that person: `claude:<session>` and the
    // like. It may not act as some other person.
    const agent = String(request.headers[HOLDER_HEADER] ?? '')
    if (agent && (!AGENT.test(agent) || (agent.startsWith('user:') && agent !== person))) return send(response, 403, { error: `不能以 ${agent} 的身份操作` })
    const holder = agent || person
    if (pathname.startsWith('/api/')) return void api(request, response, { holder, local: false })
    if (!options.uiDir) return send(response, 404, { error: '网页没有构建' })
    serveStatic(options.uiDir, pathname, response)
  }
  const unix = createServer((request, response) => {
    const holder = String(request.headers[HOLDER_HEADER] ?? human)
    void api(request, response, { holder, local: true })
  })

  const http: Server[] = []
  for (const host of hosts) {
    const server = createServer(handle)
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(options.port, host, resolve) })
    http.push(server)
  }
  if (existsSync(options.socketPath)) unlinkSync(options.socketPath)
  await new Promise<void>(resolve => unix.listen(options.socketPath, resolve))
  chmodSync(options.socketPath, 0o600)
  const closeServer = (server: Server) => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()) })
  return { http, unix, close: async () => { await Promise.all([...http, unix].map(closeServer)) } }
}
