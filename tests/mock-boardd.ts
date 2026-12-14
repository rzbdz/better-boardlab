/**
 * A mock boardd for frontend tests and design work: it serves a built frontend directory and answers the API with a
 * fake lab (boards in every state, a lab that can discover and rebuild, the local module's slots and a scan, Home
 * Assistant, proposals, history), events and a console that talks back. No hardware, no boardd.
 *
 *   node --experimental-strip-types tests/mock-boardd.ts [port] [dist/ui]      (or import { startMock })
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import type { Board, State } from 'boardlab-core/shared/types.ts'

const now = '2026-11-10T09:30:00.000Z'
const lease = (board: string, holder: string, purpose: string) => ({ id: `l-${board}`, board, holder, purpose, startedAt: now, status: 'held' as const, endedAt: null, endReason: null })
const chip = (board: string, online = true) => ({ board, die: 'die0', serialPath: null, baud: 115200, alias: board, downloadUsbPath: '2-1.4', usbId: null, lastSeenAt: now, online, gateError: null })
const inLab = (device: string, extra: Partial<NonNullable<Board['lab']>> = {}): Board['lab'] => ({
  id: 'boardctrl', device, online: false, ip: null, stale: null, heldBy: null, leaseError: null, leaseLapsedAt: null, attention: null, attentionRequest: null, canConfirm: true, empty: false, slotGone: false,
  canRefresh: true, mediaBoot: { method: 'reset', available: true, why: null }, sdks: ['k1x-2.0', 'upstream-k1'], progress: null, canFlashPackage: true, packages: null, ...extra,
})
const board = (name: string, extra: Partial<Board>): Board => ({
  name, slot: null, serial: null, product: null, baseMac: null, soc: null, notes: null, source: 'lab', mode: 'normal', chips: [chip(name)],
  lease: null, waiters: [], busy: null, lastSeenAt: now, backend: 'boardctrl', slotRef: null, lab: null, ...extra,
} as Board)

export function mockState(you = 'user:alice'): State {
  return {
    you, now,
    markets: [{ id: 'shelf', kind: 'shelf', kindTitle: '书架', about: '', title: 'Test images', source: 'site' }],
    yields: [{ id: 'y1', board: 'boardctrl-k1-musecard', holder: 'claude:kernel-bisect-mmc', purpose: 'bisect the mmc0 timeout', owner: you, at: now, until: now }],
    // What waits for a person, as boardd reports it (the page shows it and answers it; it reads no module's fields).
    attention: [{ target: 'boardctrl-k1-pico', message: '请按一下 k1-pico 的 RESET 键，然后点「我已完成」', request: 'req-pico' }],
    modules: [{ id: 'local', title: '本机' }, { id: 'home-assistant', title: 'Home Assistant' }, { id: 'script-slots', title: '脚本槽位' }, { id: 'boardctrl', title: 'boardctrl 板卡主机' }, { id: 'clients', title: '客户端配置' }, { id: 'modern', title: 'Modern' }, { id: 'system', title: '系统' }, { id: 'shelf', title: '货架' },
      // The modules with a page of their own (not a settings section): the market, the notification bus, the watchers.
      { id: 'market', title: '模块市场' }, { id: 'alerts', title: '通知' }, { id: 'console-watch', title: '串口监控' }, { id: 'human', title: '人工请求' }],
    boards: [
      board('boardctrl-k1-musecard', { product: 'k1-x_MUSE-Card', soc: 'k1', slotRef: 'boardctrl/host-a/s1',
        lab: inLab('k1-musecard', { debug: { provider: 'my-swd', title: 'SWD over GPIO', kinds: ['halt', 'run', 'step', 'regs', 'trace'] } }) }),
      board('boardctrl-k1-deb1', { product: 'k1_deb1', soc: 'k1', slotRef: 'boardctrl/host-b/s3', lease: lease('boardctrl-k1-deb1', you, '临时调试'), lab: inLab('k1-deb1', { mediaBoot: { method: 'rom-handoff', available: true, why: null }, packages: { schemes: ['https'], suffixes: ['.zip'] }, canPlan: true }) }),
      board('boardctrl-k1-cm1', { product: 'k1_deb1', soc: 'k1', slotRef: 'boardctrl/host-b/s4', lease: lease('boardctrl-k1-cm1', 'user:bob', '跑启动回归'), waiters: [{ id: 'w1', board: 'boardctrl-k1-cm1', holder: 'user:carol', purpose: '临时开发任务', queuedAt: now }], lab: inLab('k1-cm1') }),
      board('boardctrl-k1-pico', { product: 'k1-x_pico', soc: 'k1', slotRef: 'boardctrl/host-a/s2', lab: inLab('k1-pico', { attention: '请按一下 k1-pico 的 RESET 键，然后点「我已完成」' }) }),
      board('boardctrl-k3-gone', { product: 'k3_deb1', soc: 'k3', slotRef: 'boardctrl/host-b/s1', chips: [chip('boardctrl-k3-gone', false)], lab: inLab('k3-gone', { slotGone: true }) }),
      board('boardctrl-host-b-s6', { slotRef: 'boardctrl/host-b/s6', lab: inLab('host-b-s6', { empty: true, canRefresh: false, mediaBoot: null, sdks: [], canFlashPackage: false }) }),
      board('boardctrl-host-a-s7', { slotRef: 'boardctrl/host-a/s7', busy: { id: 'run-discover-s7', kind: 'discover', label: '发现中', by: 'user:bob', since: now, line: 'P13：没有串口反应', cancellable: true }, lab: inLab('host-a-s7', { empty: true, canRefresh: false, mediaBoot: null, sdks: [], canFlashPackage: false }) }),
      board('boardctrl-k1-flash', { product: 'k1-x_deb1', soc: 'k1', slotRef: 'boardctrl/host-a/s3', lease: lease('boardctrl-k1-flash', you, '刷机'), busy: { id: 'run-flash-k1', kind: 'flash', label: '刷机中', by: you, since: now, line: 'flash rootfs', cancellable: true }, lab: inLab('k1-flash') }),
      // A board registered by hand with only a debug path: not a lab's, so nothing in `lab` carries one.
      board('desk-k1', { product: 'k1-x_deb1', soc: 'k1', slot: 1, backend: 'local', source: 'scan', lab: null,
        debug: { provider: 'bitbang', title: '两颗 GPIO', kinds: ['halt', 'regs'] } }),
    ],
    labs: [{
      id: 'boardctrl', kind: 'boardctrl 板卡主机', about: 'boardd 用 boardctrl 命令行操作 boardctrl 管理的板子。', fields: { url: { label: 'boardctrl 主机 registry', placeholder: 'http://registry:8765', required: false } },
      canDiscover: true, canRebuild: true, canRediscover: true, canRemove: true, canListPorts: true, canRelay: true, hosts: ['host-a', 'host-b'],
      discovery: { running: false, line: '登记了 1 块：host-a/k1-musecard', at: now }, enabled: true, url: 'http://registry.example:8765', username: null,
      hasPassword: false, jump: null, defaultJump: null, devices: null, verifiedAt: now, verifyOk: true, verifyMessage: '2 台 boardctrl 主机（host-a、host-b），5 块板子',
      addedAs: 'boardctrl', module: 'boardctrl',
    }, {
      // A lab a module brought whose kind names it (a section of its own: the page gives a module that brought no
      // section one, under its kind). Its own settings include a custom one, drawn and saved like the rest.
      id: 'shelf', kind: '货架', module: 'shelf', about: '从货架上取板子。', fields: {
        url: { label: '地址', placeholder: 'http://shelf:8080', required: false },
        // A setting the lab's own driver declares beyond the four: drawn and saved like the rest (tests/frontend.spec.tsx).
        site: { label: '站点名', placeholder: 'lab-a', required: false, custom: true },
      }, values: { site: 'lab-a' },
      canDiscover: false, canRebuild: false, canRediscover: false, canRemove: true, canListPorts: false, canRelay: false, hosts: [],
      discovery: null, enabled: true, url: 'http://shelf:8080', username: null, hasPassword: false, jump: null, defaultJump: null, devices: null,
      verifiedAt: now, verifyOk: true, verifyMessage: '货架正常', addedAs: 'shelf',
    }],
    firmware: [{ soc: 'k3', purpose: 'fsbl', path: 'firmware/k3/FSBL.bin', sha256: 'a'.repeat(64), note: null }],
    proposals: [{ id: 'p1', scanId: 's1', kind: 'new-board', board: null, slot: 2, summary: '槽位 2 上的新板子：k1-x_deb1，串口 USB 1.3，下载口 1-1.2', change: { name: 'k1-deb1-2' }, status: 'pending' }],
    // A module's part is filed under its id (lab.addState in its setup): the local module's slots and last scan.
    local: {
      slots: [
        { slot: 1, kind: 'ha', label: null, resetEntity: 'switch.board_1_reset', fastbootEntity: 'button.board_1_fastboot_mode', resetScript: null, fastbootScript: null, device: null, confirmedAt: now, canReset: true, canFastboot: true },
        { slot: 5, kind: 'script', label: '米家插座 · 工位 3', resetEntity: null, fastbootEntity: null, resetScript: '#!/bin/bash\necho off-on', fastbootScript: null, device: null, confirmedAt: now, canReset: true, canFastboot: false },
      ],
      scan: { id: 's1', holder: you, scope: [1, 2], status: 'done', startedAt: now, finishedAt: now, message: null,
        steps: [{ seq: 1, at: now, slot: 1, summary: '按 fastboot：串口 USB 1.2 有反应' }, { seq: 2, at: now, slot: 2, summary: '新下载口 1-1.2，读到 k1-x_deb1' }],
        result: [{ slot: 1, board: 'desk-k1', chips: [{ die: 'die0', serialPath: '/dev/serial/by-path/pci-0000-usb-0:1.2:1.0-port0', downloadUsbPath: '1-1.1', usbId: '361c:1001', product: 'k1-x_deb1', pending: false }], flags: [] },
          { slot: 2, board: null, chips: [{ die: 'die0', serialPath: '/dev/serial/by-path/pci-0000-usb-0:1.3:1.0-port0', downloadUsbPath: '1-1.2', usbId: '361c:1001', product: 'k1-x_deb1', pending: true }], flags: [] }] },
    },
    'home-assistant': { ha: { enabled: true, url: 'http://homeassistant.local:8123', hasToken: true, verifiedAt: now, verifyOk: true, verifyMessage: '控制器 1 个槽位' } },
    // An agent's ask to a person at the bench, as the human module carries it (the title is made up for the test).
    human: { open: 1, items: [{ id: 7, at: now, actor: 'claude:bench-test', kind: 'task', title: '把测试板接到端口 2', body: '接好后板上的灯会常亮。', status: 'open', subject: null, source: 'ask', resolution: null }] },
  } as unknown as State
}

const history = {
  actions: [
    { id: 3, at: now, actor: 'user:alice', board: 'boardctrl-k1-deb1', kind: 'lock', detail: '临时调试', ok: true, message: null },
    { id: 2, at: now, actor: 'user:bob', board: 'boardctrl-k1-cm1', kind: 'reset', detail: null, ok: false, message: 'no sign of download mode within 30s' },
    { id: 1, at: now, actor: 'boardd', board: null, kind: 'lab-sync', detail: '列出 5 块', ok: true, message: null },
  ],
  leases: [{ id: 'l1', board: 'boardctrl-k1-deb1', holder: 'user:alice', purpose: '临时调试', startedAt: now, status: 'held', endedAt: null, endReason: null }],
  scans: [],
}

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.map': 'application/json' }

/** Start the mock on `port` (0: any), serving the frontend `name` in `uiDir` (or the one frontends.json picks). */
export async function startMock(uiDir: string, port = 0): Promise<{ url: string, calls: string[], state: State, close(): Promise<void> }> {
  const state = mockState()
  const calls: string[] = []
  const json = (res: ServerResponse, body: unknown, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
  const body = async (req: IncomingMessage) => { let data = ''; for await (const chunk of req) data += chunk; return data ? JSON.parse(data) : {} }
  const frontends = existsSync(join(uiDir, 'frontends.json')) ? JSON.parse(readFileSync(join(uiDir, 'frontends.json'), 'utf8')) : null
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://mock')
    const path = url.pathname
    if (path.startsWith('/api/')) calls.push(`${req.method} ${path}${url.search}`)
    if (path === '/api/state') return json(res, state)
    if (path === '/api/boot/methods') return json(res, { methods: [{ id: 'load', title: '内存启动', ready: true }, { id: 'download', title: '刷机', ready: true, writes: true }] })
    if (path === '/api/boot/options') return json(res, { breaks: ['uboot'], variants: [] })
    if (path === '/api/flash/tools') return json(res, { tools: [] })
    if (path === '/api/history') return json(res, history)
    // The kinds of lab a module offers, so a person adds another from the page (the settings page's 添加实验室).
    if (path === '/api/labs/kinds') return json(res, [{ kind: 'nyaterm', title: 'nyaterm 串口', about: '把 nyaterm 共享的串口当成只有串口的实验室。' }, { kind: 'shelf', title: '货架', about: '从货架上取板子。' }])
    if (path === '/api/board') { const b = state.boards.find(item => item.name === url.searchParams.get('name')); return json(res, { board: b, actions: history.actions.filter(a => a.board === b?.name), leases: [] }) }
    if (path === '/api/frontends') {
      const cookie = /boardlab-frontend=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]
      if (req.method === 'POST') { res.setHeader('Set-Cookie', `boardlab-frontend=${url.searchParams.get('name')}; Path=/`); return json(res, { current: url.searchParams.get('name') }) }
      return json(res, { ...(frontends ?? { default: null, frontends: [] }), current: cookie ?? frontends?.default ?? null })
    }
    if (path === '/api/events') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': ok\n\n'); return }
    if (path === '/api/console') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(`event: history\ndata: ${JSON.stringify(['U-Boot SPL 2022.10 (Nov 10 2026)', 'DDR: 8 GiB', 'Hit any key to stop autoboot:  0', 'root@k1:~# '])}\n\n`)
      return
    }
    if (path.startsWith('/api/files/')) {
      if (req.method === 'PUT') { let size = 0; for await (const chunk of req) size += chunk.length; return json(res, { sha256: path.slice('/api/files/'.length), size, stored: true }) }
      return json(res, { sha256: path.slice('/api/files/'.length), present: false })
    }
    if (req.method === 'POST') {
      const input = await body(req)
      if (path === '/api/flash/package') return json(res, { output: `[   0.0s] ${input.url ? `download ${input.url}` : 'upload package'}\n[  41.0s] flash done` })
      if (path === '/api/lock') { const b = state.boards.find(item => item.name === input.board)!; b.lease = lease(b.name, state.you, input.purpose) as Board['lease']; return json(res, { lease: b.lease, token: 't', gateToken: null, queued: null }) }
      if (path === '/api/unlock') { const b = state.boards.find(item => item.name === input.board)!; b.lease = null; return json(res, { leaseErrors: [] }) }
      if (path === '/api/labs/add') {
        const made = { ...state.labs[0]!, id: input.id, kind: input.kind, addedAs: input.kind, enabled: false, url: null, verifiedAt: null, verifyOk: null, verifyMessage: null, hosts: [] }
        state.labs.push(made)
        return json(res, made)
      }
      if (path === '/api/labs/remove') { state.labs = state.labs.filter(lab => lab.id !== input.id); return json(res, { ok: true }) }
      return json(res, { ok: true, message: 'ok' })
    }
    // The frontend: the one the cookie names, else the default.
    const cookie = /boardlab-frontend=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]
    const dir = frontends ? join(uiDir, cookie && frontends.frontends.some((f: { name: string }) => f.name === cookie) ? cookie : frontends.default) : uiDir
    const file = join(dir, path === '/' ? 'index.html' : path.slice(1))
    if (!existsSync(file) || file.includes('..')) { res.writeHead(404); return res.end() }
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  })
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  return { url: `http://127.0.0.1:${address.port}/`, calls, state, close: () => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()) }) }
}

if (process.argv[1]?.endsWith('mock-boardd.ts')) {
  const mock = await startMock(process.argv[3] ?? 'dist/ui', Number(process.argv[2] ?? 38199))
  console.log(`mock boardd: ${mock.url}`)
}
