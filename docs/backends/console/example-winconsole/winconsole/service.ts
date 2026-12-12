/**
 * The console service's client: the HTTP calls of `../README.md` §3, and the `ConsoleSession` boardlab reads them
 * through.
 *
 * Two directions, two requests: `GET /v1/ports/<port>/console` is a newline-delimited JSON stream of output, and
 * `POST /v1/ports/<port>/input` types bytes. Both are plain HTTP a service in any language can implement. Output and
 * input bytes are base64, so a port's binary or 8-bit data survives JSON.
 *
 * It is written for Node 24's own `fetch` (the runtime boardd has) and nothing else: no package, so a market can carry it.
 */
import { BoardError, type ConsoleSession } from 'boardlab'

/** Where a lab's console service is, and the token it wants. */
export interface Service { url: string, token: string | null }

const headers = (service: Service): Record<string, string> => ({
  accept: 'application/json',
  ...(service.token ? { 'X-Console-Token': service.token } : {}),
})

/** One line of the console stream (`GET /v1/ports/<port>/console`). */
type Frame =
  | { t: 'hello', port: string, device?: string, baud?: number, stamp?: string }
  | { t: 'history', lines: string[] }
  | { t: 'o', d: string }               // output, base64
  | { t: 'lost', reason?: string }
  | { t: 'error', message?: string }

export interface ServicePort { id: string, device: string, baud: number, state: 'open' | 'closed' | 'error', usb?: string | null, note?: string | null }
export interface ServiceHealth { ok: boolean, hosts: number, ports: number, detail?: string }

async function json<T>(service: Service, path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try { response = await fetch(`${service.url}${path}`, { ...init, headers: { ...headers(service), ...(init?.headers as Record<string, string> | undefined) } }) }
  catch (error) { throw new BoardError('hardware', `连不上串口服务 ${service.url}：${(error as Error).message}`) }
  const text = await response.text()
  if (!response.ok) {
    let message = text
    try { message = (JSON.parse(text) as { error?: string }).error ?? text } catch { /* not JSON: take it as it is */ }
    throw new BoardError('hardware', `串口服务 ${path}：${message || `HTTP ${response.status}`}`)
  }
  try { return JSON.parse(text) as T } catch { throw new BoardError('hardware', `串口服务 ${path} 的回答不是 JSON`) }
}

/**
 * A console on one port. The stream's hello is waited for before the session is returned, so a port the service cannot
 * open is a thrown error rather than a session that never speaks. `history: false` is a typing session: it opens the
 * same stream without `?history=1`, so no backlog is sent.
 */
export async function openConsole(service: Service, port: string, name: string, history: boolean): Promise<ConsoleSession> {
  const controller = new AbortController()
  const url = `${service.url}/v1/ports/${encodeURIComponent(port)}/console${history ? '?history=1' : ''}`
  let response: Response
  try { response = await fetch(url, { headers: { ...headers(service), accept: 'application/x-ndjson' }, signal: controller.signal }) }
  catch (error) { throw new BoardError('hardware', `打不开 ${name} 的串口：${(error as Error).message}`) }
  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => '')
    let message = text
    try { message = (JSON.parse(text) as { error?: string }).error ?? text } catch { /* as it is */ }
    throw new BoardError('hardware', `打不开 ${name} 的串口：${message || `HTTP ${response.status}`}`)
  }

  const outputs = new Set<(data: Buffer) => void>()
  const closes = new Set<(reason: string) => void>()
  let hello: ConsoleSession['hello'] | null = null
  let backlog: string[] = []
  let closed = false
  const end = (reason: string) => {
    if (closed) return
    closed = true
    for (const fn of closes) fn(reason)
    controller.abort()
  }

  // The stream: split on newlines, parse each frame. Frames before the hello (the hello, a history) are collected; the
  // first hello resolves the open below. Output frames after it go to the listeners.
  let settle: { resolve: () => void, reject: (error: Error) => void } | null = null
  const opened = new Promise<void>((resolve, reject) => { settle = { resolve, reject } })
  let pending = ''
  void (async () => {
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        pending += decoder.decode(value, { stream: true })
        const lines = pending.split('\n')
        pending = lines.pop() ?? ''
        for (const line of lines) if (line.trim()) handle(line)
      }
    } catch (error) {
      // Our own close aborts the stream; anything else is the connection gone.
      if ((error as Error).name !== 'AbortError') end(`${name} 的串口连接断了：${(error as Error).message}`)
    }
    if (!closed) end(`${name} 的串口连接关了`)
  })()

  function handle(line: string) {
    let frame: Frame
    try { frame = JSON.parse(line) as Frame } catch { return }   // a line that is not a frame is ignored
    if (frame.t === 'hello') {
      hello = { alias: name, device: frame.device ?? name, baud: frame.baud ?? 0, transport: 'winconsole', ...(frame.stamp ? { stamp: frame.stamp } : {}) }
      settle?.resolve()
    } else if (frame.t === 'history') {
      backlog = frame.lines ?? []
    } else if (frame.t === 'o') {
      const data = Buffer.from(frame.d, 'base64')
      for (const fn of outputs) fn(data)
    } else if (frame.t === 'lost') { end(`${name} 的串口连接断了${frame.reason ? `：${frame.reason}` : ''}`) }
    else if (frame.t === 'error') { end(`${name} 的串口服务出错${frame.message ? `：${frame.message}` : ''}`) }
  }

  // The stream can close before a hello (a port that failed): that is an open failure, not a session.
  closes.add(reason => { if (!hello) settle?.reject(new BoardError('hardware', `打不开 ${name} 的串口：${reason}`)) })
  await opened

  return {
    get hello() { return hello ?? { alias: name, device: name, baud: 0, transport: 'winconsole' } },
    get history() { return backlog },
    send(data: string | Uint8Array) {
      const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
      if (!bytes.length) return
      // Input has its own request: a console stream is a GET, and its body cannot be written after it opens. A port going
      // away takes the keystroke with it; the console's close says so.
      void fetch(`${service.url}/v1/ports/${encodeURIComponent(port)}/input`, {
        method: 'POST',
        headers: { ...headers(service), 'content-type': 'application/json' },
        body: JSON.stringify({ t: 'i', d: bytes.toString('base64') }),
      }).catch(() => {})
    },
    onOutput: listener => { outputs.add(listener); return () => outputs.delete(listener) },
    onClose: listener => { closes.add(listener); if (closed) listener(`${name} 的串口连接关了`) },
    close: () => { controller.abort() },
  }
}

/** What the service says about itself (`GET /v1/health`), for a lab's 重新验证. */
export const service = (value: Service) => ({
  health: () => json<ServiceHealth>(value, '/v1/health'),
  ports: async () => (await json<{ ports?: ServicePort[] }>(value, '/v1/ports')).ports ?? [],
  hosts: async () => (await json<{ hosts?: Array<{ id: string, title?: string }> }>(value, '/v1/hosts')).hosts ?? [],
})
