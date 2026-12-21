/**
 * Setup for frontend tests in jsdom: what a browser has and jsdom lacks (matchMedia, ResizeObserver), and boardd
 * replaced by the mock state (tests/mock-boardd.ts) behind fetch and EventSource. Every request is recorded in
 * `calls`, so tests check what the page asked boardd to do.
 */
import { vi } from 'vitest'
import { mockState } from './mock-boardd.ts'
import { marketPagesAnswer } from './public-market.ts'
import { forgetLogCopy } from '../src/ui/logcache.ts'

/** A board whose debug session the fake host has started (and not stopped). */
const debugRunning = new Map<string, boolean>()

export const calls: Array<{ method: string, path: string, body: unknown }> = []
export let state = mockState()
// A log session outlives a board's page (tab switches, other pages): between tests it must not, or one test's copy would
// answer the next one.
export function resetMock() { state = mockState(); calls.length = 0; debugRunning.clear(); toolsFor.value = null; logsGate.open = null; serialFail.value = false; document.cookie = 'boardlab-frontend=; max-age=0'; forgetLogCopy() }
/** Tools one test has the backend report instead of the default pair, per board ('*' for every board). */
export const toolsFor: { value: Record<string, Array<{ id: string, title: string, ready?: boolean, why?: string }>> | null } = { value: null }

const history = {
  actions: [
    { id: 2, at: state.now, actor: 'user:bob', board: 'boardctrl-k1-flash', kind: 'flash', detail: '刷机包 https://example.test/other.zip', ok: true, message: '刷好了',
      data: { package: { url: 'https://example.test/other.zip', flasher: 'goflash' }, run: 'run-flash-k1' } },
    { id: 1, at: state.now, actor: 'user:bob', board: 'boardctrl-k1-cm1', kind: 'reset', title: '复位', detail: null, ok: false, message: 'no sign of download mode' },
  ],
  leases: [{ id: 'l1', board: 'boardctrl-k1-deb1', holder: 'user:alice', purpose: '临时调试', startedAt: state.now, status: 'held', endedAt: null, endReason: null }],
  scans: [],
}

// The boardctrl site: one build server with one SDK, one SDK on a source tree, a SoC whose probe image is not there.
const doc = (kind: string, id: string, fields: Record<string, string>, layer = 'site') => ({ kind, id, file: `sdk/${kind}/${id}.yaml`, layer, text: `id: ${id}\n`, fields })
const site = {
  source: 'managed', url: '', branch: 'main', ready: true, revision: 'abc1234', commit: { subject: 'Add SDK vendor-a', at: '2026-11-10T09:00:00Z' }, ahead: 0,
  docs: [
    doc('servers', 'build-a', { host: '192.0.2.10', user: 'dev' }),
    doc('instances', 'vendor-a', { family: 'make-bsp', server: 'build-a', path: '/home/dev/a', soc: 'k1', load: 'ready', download: 'todo' }),
    doc('instances', 'upstream', { family: 'make-bsp', workspace: 'tree', load: 'ready', download: 'todo' }),
    doc('workspaces', 'tree', { server: 'build-a', path: '/home/dev/tree' }),
    doc('families', 'make-bsp', { runner: 'make' }, 'spacemit'),
  ],
  socs: [{ soc: 'k1', layer: 'spacemit' }], problems: [], hosts: {}, syncing: false,
  images: { at: '2026-11-10T09:00:00Z', ok: true, message: '镜像 0 个在', fetched: [], present: [], failed: [], missing: [], optional: ['k1/fsbl（FSBL.bin）'] },
}

function reply(body: unknown) { return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }) }

// A lab's free ports and the methods its backend reports: the page renders both as they come.
const labHosts = [
  { host: 'host-a', consoles: [{ id: 'ttyUSB7', label: 'serial-mux a7' }], usb: [{ id: '1-1.2', label: '1-1.2 boot' }] },
  { host: 'host-b', consoles: [{ id: 'ttyUSB8', label: 'serial-mux b8' }, { id: 'ttyUSB9', label: 'serial-mux b9' }], usb: [{ id: '1-1.3', label: '1-1.3 boot' }, { id: '1-1.4', label: '1-1.4 boot' }] },
]
const uploads = new Map<string, { size: number, received: number, name: string }>()
/** A test sets this to keep an upload's pieces from landing (by its file name) until it lets them go. */
let uploadCount = 0
/** A test sets this to keep a log's lines from being read until it lets them go: the size arrives, the lines do not. */
export const logsGate: { open: Promise<void> | null } = { open: null }
/** A test sets this to make the next serial switch report a failed rollback. */
export const serialFail: { value: boolean } = { value: false }
/** A test sets this to answer a log export (`download=1`) itself (a stream, an error, or a held response). */
export const logDownload: { answer: ((url: URL, init?: RequestInit) => Promise<Response>) | null } = { answer: null }
export const uploadGate: { name: string | null, open: Promise<void> | null } = { name: null, open: null }
const sole = (items: Array<{ id: string }>) => items.length === 1 ? items[0]!.id : null

globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input), 'http://localhost/')
  const method = init?.method ?? 'GET'
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
  calls.push({ method, path: url.pathname.replace(/^\//, '') + url.search, body })
  const path = url.pathname
  // The core state, and each module's part under its id (lab.addState in the module's setup).
  if (path === '/api/state') return reply(state)
  // The ways a backend starts an SDK, and what a way offers. Only an SDK with a recipe stops early.
  if (path === '/api/boot/methods') return reply({ methods: [
    { id: 'load', title: '内存启动', ready: true }, { id: 'download', title: '刷机', ready: true, writes: true },
  ] })
  if (path === '/api/boot/options') return reply({ breaks: url.searchParams.get('sdk') === 'k1x-2.0' && url.searchParams.get('method') !== 'download' ? ['uboot'] : [], variants: [] })
  // The tools a board's backend can write with, for a test that wants none or one unusable; the default pair otherwise.
  if (path === '/api/flash/tools') { const board = url.searchParams.get('board') ?? ''; const told = toolsFor.value ? toolsFor.value[board] ?? toolsFor.value['*'] : null
    return reply({ tools: told ?? [{ id: 'tool-a', title: '工具 A' }, { id: 'tool-b', title: '工具 B' }] }) }
  // The release this mock boardd runs; a page remembers which one it has been served (tests/frontend-modern.spec.tsx).
  if (path === '/api/system/version') return reply({ version: '0.5.2rc4', revision: 'abc1234def5678', source: null, latest: null, checkedAt: state.now, error: null, updating: false, newer: false,
    notes: '# boardlab 0.5.2rc4 (abc1234)\n\n2026-12-03\n\n- The flash history offers the newest links again\n' })
  if (path === '/api/run/log') {
    const id = url.searchParams.get('id')
    if (id !== 'run-flash-k1') return new Response(JSON.stringify({ error: '没有这次运行的日志' }), { status: 404, headers: { 'content-type': 'application/json' } })
    const since = Number(url.searchParams.get('since') ?? 0)
    const all = [
      { seq: 1, at: state.now, source: 'goflash', text: '$ goflash -path pkg -port 2,1,3 --json' },
      { seq: 2, at: state.now, source: 'goflash', text: 'flash rootfs <- rootfs.ext4' },
    ]
    return reply({ id, status: 'succeeded', lines: all.filter(line => line.seq > since), next: all.at(-1)!.seq, truncated: false })
  }
  if (path === '/api/history') return reply(url.searchParams.get('kind') === 'flash'
    ? { actions: history.actions.filter(action => action.kind === 'flash'), leases: [] }
    : url.searchParams.get('kind') ? { actions: [], leases: [] } : history)
  if (path === '/api/board') {
    // Setting what is written on a board keeps it, so a page that reads the state again shows it.
    if (method === 'POST') {
      const board = state.boards.find(b => b.name === body.name)!
      if ('notes' in body) board.notes = body.notes ?? null
      if ('product' in body) board.product = body.product
      return reply({ ok: true })
    }
    return reply({ board: state.boards.find(b => b.name === url.searchParams.get('name')), actions: [], leases: [] })
  }
  if (path === '/api/frontends') return reply({ default: 'modern', current: 'modern', frontends: [{ name: 'modern', title: 'Modern' }] })
  if (path === '/api/boardctrl/site') return reply(site)
  // A board's debug path, as its backend reports it; starting the session makes it live until it is stopped, so a
  // page that re-reads the path after either sees what the host would say.
  if (path === '/api/debug' && method === 'POST') {
    const action = body?.action ?? 'path'
    const live = debugRunning.get(body?.board as string) ?? false
    const swd = { provider: 'my-swd', title: 'SWD over GPIO', about: '两颗 GPIO 位操作出来的链路。', kinds: ['halt', 'run', 'step', 'regs', 'trace'] }
    if (action === 'path') return reply({ debug: body.board === 'boardctrl-k1-musecard'
      ? { ...swd, running: live, endpoint: live ? '127.0.0.1:3334' : null }
      : body.board === 'desk-k1'
        ? { provider: 'bitbang', title: '两颗 GPIO', about: '', kinds: ['halt', 'regs'], running: live, endpoint: null, state: [] } : null })
    if (action === 'start') { debugRunning.set(body.board as string, true); return reply({ debug: { ...swd, running: true, endpoint: '127.0.0.1:3334' } }) }
    if (action === 'stop') { debugRunning.set(body.board as string, false); return reply({ debug: { message: '调试会话已停止' } }) }
    return reply({ debug: { message: `${action} 已完成`, data: [{ label: 'pc', value: '0x08000421' }] } })
  }
  if (path.startsWith('/api/docs/')) return reply({ name: path.slice('/api/docs/'.length), title: '帮助', text: `# 帮助：${path.slice('/api/docs/'.length)}\n\n说明文字，[看这里](https://example.com/a) 和 [别点](javascript:alert(1))。\n\n\`\`\`yaml\nid: x\n\`\`\`` })
  if (path === '/api/files/usage') return reply({ used: 3 * 2 ** 30, files: 4, pending: 0, max: 20 * 2 ** 30, free: 100 * 2 ** 30, keepDays: 3 })
  // A file sent in pieces: boardd keeps what arrived, and the seal says the sha256 it hashed to.
  if (path === '/api/files/uploads' && method === 'POST') { const id = `u${++uploadCount}`; uploads.set(id, { size: body.size, received: 0, name: body.name }); return reply({ id, piece: 8 * 1024 * 1024 }) }
  const upload = /^\/api\/files\/uploads\/([^/]+)(\/seal|\/abandon)?$/.exec(path)
  if (upload) {
    const at = uploads.get(upload[1]!)!
    if (upload[2] === '/seal') return reply({ sha256: at.name === 'local.zip' ? 'ab'.repeat(32) : 'cd'.repeat(32), size: at.size, name: at.name, done: true, stored: true, received: at.size })
    if (upload[2] === '/abandon') { uploads.delete(upload[1]!); return reply({ ok: true }) }
    if (method === 'PUT') {
      if (uploadGate.name === at.name && uploadGate.open) {
        // Held until the test lets go, or broken off when the page stops the upload.
        const signal = init?.signal
        await Promise.race([uploadGate.open, new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))])
      }
      const size = (init?.body as Blob).size; at.received += size; return reply({ received: at.received, size: at.size }) }
    return reply({ id: upload[1], name: at.name, size: at.size, received: at.received })
  }
  if (path.startsWith('/api/files/')) return reply({ sha256: path.slice('/api/files/'.length), present: false })
  if (/^\/api\/boardctrl\/hosts\/[^/]+\/cache$/.test(path)) return reply([
    { host: 'host-a', cache: { path: '/var/cache/a', used: 46 * 2 ** 30, entries: 12, held: 1, max_bytes: 50 * 2 ** 30, ttl_s: 7 * 86400, min_free_bytes: 5 * 2 ** 30, free: 80 * 2 ** 30 }, error: null },
    { host: 'host-b', cache: null, error: null },
  ])
  if (path === '/api/labs/slots') return reply({ hosts: labHosts, at: state.now, refreshing: false, error: null })
  // The kinds modules offer (boardd's answer carries the module that offers each; the page files a lab by it), and a
  // person adds another of one from its section.
  if (path === '/api/labs/kinds') return reply([
    { kind: 'boardctrl', title: 'boardctrl 板卡主机', about: '一台接着板子的 Linux 机器', module: 'boardctrl' },
    { kind: 'shelf', title: '货架', about: '从货架上取板子', module: 'shelf' },
  ])
  if (path === '/api/labs/add' && method === 'POST') {
    const made = { ...state.labs.find(lab => lab.module === (body as { kind: string }).kind)!, id: (body as { id: string }).id, addedAs: (body as { kind: string }).kind, enabled: false, url: null, verifiedAt: null, verifyOk: null, verifyMessage: null, hosts: [] }
    state.labs = [...state.labs, made]
    return reply(made)
  }
  if (path === '/api/labs/remove' && method === 'POST') { state.labs = state.labs.filter(lab => lab.id !== (body as { id: string }).id); return reply({ ok: true }) }
  if (path === '/api/labs' && method === 'POST') {
    // A save answers as boardd does: what it stored, and how reaching the lab went.
    const saved = state.labs.find(lab => lab.id === (body as { id?: string }).id)
    return reply({ ...saved, ...(body as object), hasPassword: !!(body as { password?: string }).password || saved?.hasPassword, verifyOk: true, verifyMessage: '货架正常' })
  }
  if (path === '/api/labs/discover/methods') {
    const host = url.searchParams.get('host') ?? '', slot = url.searchParams.get('slot') ?? ''
    const entry = labHosts.find(item => item.host === host)
    const probe = { id: 'probe', title: '自动刷机',
      about: slot ? '复位这个槽位的复位线，看串口反应与出现的下载口。只动这一个槽位。' : '实验室逐个拉还没用过的复位线，看串口和下载口。接在这些线上的板子会被复位。',
      fields: host ? [{ id: 'prefer', label: '先试这些复位线', kind: 'text', required: false, placeholder: '例如 12,13' }]
        : [{ id: 'host', label: '主机', kind: 'choice', required: true, initial: host ?? labHosts[0]!.host, options: labHosts.map(item => ({ value: item.host, label: item.host })) },
          { id: 'prefer', label: '先试这些复位线', kind: 'text', required: false, placeholder: '例如 12,13' }] }
    const bind = entry && { id: 'bind', title: '人工刷机', about: '板子没有复位线：你按住 BOOT 再按 RESET 让它进下载模式。请保证此时只有一块还没登记的板子处于下载模式。',
      fields: [
        { id: 'usb', label: '下载口', kind: 'choice', required: true, initial: sole(entry.usb), options: entry.usb.map(item => ({ value: item.id, label: item.label })) },
        { id: 'console', label: '串口', kind: 'choice', required: true, initial: sole(entry.consoles), options: entry.consoles.map(item => ({ value: item.id, label: item.label })) },
        { id: 'soc', label: 'SoC', kind: 'choice', required: true, initial: 'k3', options: [{ value: 'k3', label: 'K3' }] },
        { id: 'sdk', label: 'SDK（可选）', kind: 'choice', required: false, options: [{ value: 'vendor-a', label: 'vendor-a（K1）' }] },
        { id: 'board', label: '型号（可选）', kind: 'text', required: false },
        { id: 'name', label: '板名（可选）', kind: 'text', required: false },
      ] }
    // A method neither frontend has seen: its own title, explanation and one text field.
    const lookup = { id: 'lookup', title: '按编号找', about: '输入板子背面的编号，实验室按编号登记。', fields: [{ id: 'code', label: '编号', kind: 'text', required: true, placeholder: '例如 A-12' }] }
    return reply([probe, ...(bind ? [bind] : []), lookup])
  }
  if (path === '/api/flash/package' && method === 'POST') return reply({ output: 'job flash-1 succeeded' })
  // One image market with a made-up tree: its kind, folders and SoCs are only names to the page.
  if (path === '/api/markets') return reply([{ id: 'shelf', kind: 'shelf', kindTitle: '书架', about: '', title: 'Test images', source: 'site', error: null }])
  if (path === '/api/markets/shelf/list') {
    const at = url.searchParams.get('path') ?? ''
    const entries = at === '' ? [{ path: 'soc-a', name: 'soc-a', kind: 'folder', soc: 'k3' }]
      : at === 'soc-a' ? [{ path: 'soc-a/new.zip', name: 'new.zip', kind: 'image', soc: 'k3', size: 3 << 20, modified: '2026-11-20T08:00:00Z' }, { path: 'soc-a/disk.iso', name: 'disk.iso', kind: 'image', soc: 'k3', size: 1 << 20, modified: '2026-11-19T08:00:00Z' }]
      : []
    // For a board, boardd says which images it cannot take (here: anything but a .zip).
    if (url.searchParams.get('board')) for (const entry of entries as Array<Record<string, unknown>>) if (entry.kind === 'image') entry.refused = String(entry.name).endsWith('.zip') ? null : `${url.searchParams.get('board')} 的后端刷不了这种包`
    return reply({ market: 'shelf', path: at, entries, readAt: state.now })
  }
  // A search over the whole tree: only what leads to a matching image, as boardd answers it.
  if (path === '/api/markets/shelf/search') {
    const words = (url.searchParams.get('q') ?? '').trim().toLowerCase()
    const tree: Array<[string, string, string]> = [['soc-a', 'folder', 'soc-a'], ['soc-a/new.zip', 'image', 'new.zip'], ['soc-a/old', 'folder', 'soc-a/old'], ['soc-a/old/deep.zip', 'image', 'deep.zip'], ['soc-b', 'folder', 'soc-b'], ['soc-b/disk.iso', 'image', 'disk.iso']]
    const entries = words === 'nothing' ? [] : tree.filter(([at, kind, name]) => kind === 'image' ? name.includes(words) : tree.some(([below, k2]) => k2 === 'image' && below.startsWith(`${at}/`) && below.split('/').at(-1)!.includes(words)))
      .map(([at, kind, name]) => ({ path: at, name, kind, soc: 'k3', ...(kind === 'image' ? { size: 2 << 20, modified: '2026-11-20T08:00:00Z' } : {}) }))
    if (url.searchParams.get('board')) for (const entry of entries) if (entry.kind === 'image') (entry as Record<string, unknown>).refused = entry.name.endsWith('zip') ? null : 'boardctrl-k1-deb1 的后端刷不了这种包'
    // A market searched by an index that stopped short says so; the shelf answers whole.
    return reply({ market: 'shelf', text: words, entries, folders: 3, by: 'index', partial: false, readAt: state.now })
  }
  if (path === '/api/markets/shelf/targets') return reply([
    { board: 'boardctrl-k1-deb1', soc: 'k3', mine: true, free: false, why: null },
    { board: 'boardctrl-k1-pico', soc: 'k1', mine: false, free: true, why: null },
    { board: 'boardctrl-k1-cm1', soc: 'k3', mine: false, free: false, why: 'user:bob 在用' },
  ])
  // What a package would write: streamed like the backend fetching it, then its plan.
  if (path === '/api/flash/plan' && method === 'POST') {
    // A package with a NOR flash's layout and a disk's: which one a board gets is the flasher's own choice, so a
    // person picks partitions. `env` sits on both media, and `env`/`fsbl` are the boot chain's own (a plan's
    // `system`), choosable like any other.
    const plan = { package: 'new.zip', partial: true, notes: [],
      media: [
        { id: 'partition_4M.json', label: 'NOR (mtd) · partition_4M.json', size: 4 << 20, kind: 'nor', partitions: [
          { name: 'boot', offset: 0, size: 2 << 20, image: 'boot.img', payload: 1 << 20, selectable: true },
          { name: 'env', offset: 2 << 20, size: 64 << 10, image: 'env.bin', payload: 64 << 10, selectable: true, system: true },
          { name: 'fsbl', offset: (2 << 20) + (64 << 10), size: 512 << 10, image: 'fsbl.bin', payload: 400, selectable: true, system: true },
        ] },
        { id: 'partition_universal.json', label: 'block (gpt) · partition_universal.json', size: 8 << 20, kind: 'emmc', partitions: [
          { name: 'env', offset: 640 << 10, size: 64 << 10, image: 'env.bin', payload: 64 << 10, selectable: true, system: true },
          { name: 'rootfs', offset: 2 << 20, size: null, image: 'rootfs.img', payload: 3 << 20, selectable: true },
        ] },
      ] }
    const text = `event: out\ndata: ${JSON.stringify({ text: 'fetching new.zip 100%' })}\n\nevent: exit\ndata: ${JSON.stringify({ ok: true, plan })}\n\n`
    return new Response(text, { headers: { 'content-type': 'text/event-stream' } })
  }
  if (path === '/api/boot-marks') return reply([
    { id: 'spl', title: 'U-Boot SPL', pattern: 'U-Boot SPL', stage: 1, tone: 'spl' }, { id: 'linux', title: 'Linux', pattern: 'Linux version', stage: 4, tone: 'kernel' },
  ])
  // The log's tail stream: one connection; a test emits `hello`, `lines` and `reset` frames on it as boardd does.
  if (path === '/api/logs/tail') return new Response('', { headers: { 'content-type': 'text/event-stream' } }) as unknown as Response
  if (path === '/api/logs' && url.searchParams.get('download') === '1' && logDownload.answer) return logDownload.answer(url, init)
  if (path === '/api/boots') {
    const since = url.searchParams.get('since') ?? '', until = url.searchParams.get('until') ?? ''
    const boots = [
      { id: 'b-1', board: 'boardctrl-k1-cm1', die: 'die0', name: '2026-11-10_08-00-00-alice-reset-调试', at: '2026-11-10 08:00:00', line: 100, position: 'd:100', marks: [{ line: 100, id: 'spl', text: 'U-Boot SPL 2022.10' }, { line: 140, id: 'linux', text: 'Linux version 6.6.36' }], lock: { holder: 'user:alice', purpose: '调试' }, cause: { kind: 'reset', title: '复位', detail: null, by: 'user:alice', at: '2026-11-10T07:59:59.000Z' } },
      { id: 'b-2', board: 'boardctrl-k1-cm1', die: 'die0', name: '2026-11-10_09-00-00-unknown-manual', at: '2026-11-10 09:00:00', line: 2000, position: 'd:2000', marks: [{ line: 2000, id: 'linux', text: 'Linux version 6.6.36' }], lock: null, cause: null },
      { id: 'b-3', board: 'boardctrl-k1-cm1', die: 'die0', name: '2026-11-09_22-00-00-bob-sdk-k1x-load-刷内核', at: '2026-11-09 22:00:00', line: 4000, position: 'd:4000', marks: [{ line: 4000, id: 'spl', text: 'U-Boot SPL 2022.10' }, { line: 4050, id: 'linux', text: 'Linux version 6.6.36' }], lock: { holder: 'user:bob', purpose: '刷内核' }, cause: { kind: 'boot', title: '内存启动', detail: 'k1x load', by: 'user:bob', at: '2026-11-09T21:59:59.000Z' }, extra: { sdk: 'k1x', method: 'load' } },
    ].filter(item => (!since || item.at >= since) && (!until || item.at <= until))
    return reply({ board: url.searchParams.get('board'), die: url.searchParams.get('die') ?? 'die0', boots })
  }
  if (path === '/api/logs') {
    // A log of 5000 lines a second apart, read as boardd reads one: a window around a line, where every match is, or
    // where a time range's lines are.
    const total = 5000
    const stampOf = (n: number) => `2026-11-10 ${String(8 + Math.floor(n / 3600)).padStart(2, '0')}:${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`
    const text = (n: number) => n === 1 ? `[${stampOf(n)}] ERROR: mmc0 timeout` : n === 4200 ? `[${stampOf(n)}] mmc0: retry` : `[${stampOf(n)}] U-Boot SPL line ${n}`
    const at = url.searchParams.get('at'), grep = url.searchParams.get('grep')?.toLowerCase()
    // The lines of the log held back, so a page that lifted its veil on the size alone is caught showing blanks.
    if (at?.startsWith('line:') && logsGate.open) await logsGate.open
    if (url.searchParams.get('meta') === '1') {
      return reply({ lines: [], matched: total, truncated: false, total, base: 0, origin: '2026-11-10:0', positions: [], numbers: [], source: 'backend', stamp: null })
    }
    if (at) {
      // A window around a row: `line:<n>`, `start` or `end`.
      const n = at === 'end' ? total - 1 : at === 'start' ? 0 : Number(at.slice('line:'.length))
      const from = Math.max(0, n - Number(url.searchParams.get('before') ?? 0)), to = Math.min(total, n + Number(url.searchParams.get('after') ?? 0) + 1)
      const numbers = Array.from({ length: to - from }, (_, i) => from + i)
      return reply({ lines: numbers.map(text), numbers, positions: numbers.map(i => `d:${i}`), matched: numbers.length, truncated: false, total, base: 0, origin: '2026-11-10:0', moreBefore: from > 0, moreAfter: to < total, source: 'backend' })
    }
    // Three boots: two stages of the first, the kernel of the second and third.
    if (url.searchParams.get('marks') === '1') {
      const all = [{ line: 100, id: 'spl', text: 'U-Boot SPL 2022.10' }, { line: 140, id: 'linux', text: 'Linux version 6.6.36 (b@h)' }, { line: 2000, id: 'linux', text: 'Linux version 6.6.36 (b@h)' }, { line: 4000, id: 'spl', text: 'U-Boot SPL 2022.10' }, { line: 4050, id: 'linux', text: 'Linux version 6.6.36 (b@h)' }]
      const from = Number(url.searchParams.get('fromLine') ?? 0)
      return reply({ lines: [], matched: 0, truncated: false, total, base: 0, origin: '2026-11-10:0', marks: all.filter(mark => mark.line >= from), marksTruncated: false, source: 'backend' })
    }
    if (url.searchParams.get('hits') === '1') {
      const hits = Array.from({ length: total }, (_, i) => i).filter(i => !grep || text(i).toLowerCase().includes(grep))
      return reply({ lines: [], matched: hits.length, truncated: false, hits, hitsTruncated: false, total, base: 0, origin: '2026-11-10:0', source: 'backend' })
    }
    // Where a time range's lines are: the first one inside it and how many it holds, read no lines.
    if (url.searchParams.get('bounds') === '1') {
      // The mock's log is stamped on its own day (2026-11-10): a quick range anchored on "now" covers it whole, since a
      // page opening on the last day means to see this log; a custom range compares its own date and time.
      const rawSince = url.searchParams.get('since') ?? '', rawUntil = url.searchParams.get('until') ?? ''
      const custom = !!rawUntil && rawSince.slice(0, 10) === '2026-11-10'
      const since = custom ? rawSince : '', until = custom ? rawUntil : ''
      const inside = Array.from({ length: total }, (_, i) => i).filter(i => (!since || stampOf(i) >= since) && (!until || stampOf(i) <= until))
      return reply({ lines: [], matched: inside.length, truncated: false, total: inside.length, ...(inside.length ? { base: inside[0] } : {}), origin: '2026-11-10:0', source: 'backend' })
    }
    // A window around where a time range starts: the lines numbered inside it, as boardd answers for `at=line:<n>`.
    if (url.searchParams.get('line') != null) {
      const n = Number(url.searchParams.get('line')), before = Number(url.searchParams.get('before') ?? 0), after = Number(url.searchParams.get('after') ?? 0)
      const from = Math.max(0, n - before), to = Math.min(total, n + after + 1)
      const numbers = Array.from({ length: to - from }, (_, i) => from + i)
      return reply({ lines: numbers.map(text), numbers, positions: numbers.map(i => `d:${i}`), matched: numbers.length, truncated: false, total, base: 0, origin: '2026-11-10:0', moreBefore: from > 0, moreAfter: to < total, source: 'backend' })
    }
    return reply({ lines: [text(0), text(1)], matched: 2, truncated: false, source: 'backend' })
  }
  // A person saying an agent's ask is done: the state stops carrying it as open (the real module answers the asker).
  if (path === '/api/human/resolve' && method === 'POST') { (state as unknown as { human?: unknown }).human = { open: 0, items: [] }; return reply({ message: `#${(body as { id: number }).id} 做好了` }) }
  // A person confirming what waited on a board: the state stops carrying that attention item.
  if (path === '/api/confirm' && method === 'POST') { state.attention = (state.attention ?? []).filter(item => item.target !== (body as { board: string }).board); return reply({ message: `${(body as { board: string }).board} 继续了` }) }
  // A person acknowledging boardd's database restore: the state stops reporting it.
  if (path === '/api/database/acknowledge' && method === 'POST') { const acknowledged = state.restored ?? null; state.restored = null; return reply({ acknowledged }) }
  // The notification bus: what boardd recorded, and the channels it pushes to. One failure and one aging match, so a
  // page that draws it shows the bus's own alerts beside the page's own notices.
  if (path === '/api/alerts') return reply({
    alerts: [
      { id: 2, at: state.now, topic: 'aging', board: 'boardctrl-k1-musecard', title: 'aging-1：panic', body: 'Kernel panic - not syncing', tags: ['aging-1', 'boardctrl-k1-musecard'], actor: 'console:aging-1', delivered: [{ channel: 'lab', ok: true, detail: 'HTTP 200' }] },
      { id: 1, at: state.now, topic: 'failed', board: 'boardctrl-k1-cm1', title: 'boardctrl-k1-cm1：复位失败', body: 'GPIO 超时', tags: ['boardctrl-k1-cm1'], actor: 'user:dana', delivered: [] },
    ],
    channels: [{ id: 'lab', kind: 'chat', title: '实验室告警群', enabled: true, url: 'https://chat.example.org/hook/…a1b2…', rules: [{ topics: ['failed'], tags: [] }], last: { at: state.now, ok: true, detail: 'HTTP 200' } }],
  })
  // The module markets, and the watchers: the page's tabs read these. The market plugin's own page lists the markets
  // this machine has, and `api/module-markets` is what the page imports a market module's views from (see public-market).
  if (path === '/api/market') return reply({ markets: [], problems: [], selected: [], canReload: true })
  if (path === '/api/module-markets') return reply(marketPagesAnswer)
  if (path === '/api/console-watch') return reply({ watchers: [], problems: [] })
  // Serial line speed: the board's chip keeps its baud; a test can make a switch fail (rollback) or refuse it as unsupported.
  if (path === '/api/serial/config' && method === 'GET') {
    const board = state.boards.find(b => b.name === url.searchParams.get('board'))!
    const die = url.searchParams.get('die') ?? board.chips[0]?.die ?? 'die0'
    const chip = board.chips.find(c => c.die === die) ?? board.chips[0]
    const unsupported = board.name === 'boardctrl-k1-cm1' || board.backend === 'nyaterm'
    return reply({ serial: { board: board.name, die: chip.die, supported: !unsupported, reason: unsupported ? '这个串口不支持切换波特率' : null, baud: chip.baud, presets: [115200, 921600, 1500000, 3000000] } })
  }
  if (path === '/api/serial/config' && method === 'POST') {
    const board = state.boards.find(b => b.name === body.board)!
    const die = body.die ?? board.chips[0]?.die ?? 'die0'
    const chip = board.chips.find(c => c.die === die) ?? board.chips[0]
    const previous = chip.baud
    if (board.name === 'boardctrl-k1-cm1' || board.backend === 'nyaterm') return new Response(JSON.stringify({ error: '这个串口不支持切换波特率', code: 'invalid' }), { status: 400, headers: { 'content-type': 'application/json' } })
    if (serialFail.value) return reply({ serial: { board: board.name, die: chip.die, baud: previous, previous, verified: false, rolledBack: true, message: `切换失败，已回滚到 ${previous}` } })
    // A board held by someone else refuses the switch the way boardd's lock does.
    if (board.lease && board.lease.holder !== state.you) return new Response(JSON.stringify({ error: `请先拿 ${board.name} 的锁`, code: 'locked' }), { status: 423, headers: { 'content-type': 'application/json' } })
    chip.baud = Number(body.baud)
    return reply({ serial: { board: board.name, die: chip.die, baud: chip.baud, previous, verified: true, rolledBack: false, message: `已切换到 ${chip.baud}` } })
  }
  if (path === '/api/lock' && method === 'POST') {
    const board = state.boards.find(b => b.name === body.board)!
    if (board.lease && board.lease.holder !== state.you) return new Response(JSON.stringify({ error: `${board.name} 正被 ${board.lease.holder} 使用`, code: 'locked' }), { status: 423, headers: { 'content-type': 'application/json' } })
    board.lease = { id: 'new', board: board.name, holder: state.you, purpose: body.purpose, startedAt: state.now, status: 'held', endedAt: null, endReason: null }
    return reply({ lease: board.lease, token: 't', gateToken: null, queued: null })
  }
  // Letting go: the lab's lease went back with the lock, and the host's `dut release` ended these sessions with it.
  if (path === '/api/unlock' && method === 'POST') {
    const board = state.boards.find(b => b.name === body.board)!
    board.lease = null
    return reply({ sessions: ['console', 'debug'] })
  }
  // A person steps in on a board for one operation: the lock stays its holder's, and the page is told who is operating.
  if (path === '/api/take-over' && method === 'POST') {
    const board = state.boards.find(b => b.name === body.board)!
    board.stepping = state.you
    return reply({ lease: board.lease, token: 'stepped-in' })
  }
  // The operation the step-in was for ends: the board is its holder's again, as boardd does.
  if (path === '/api/reset' && method === 'POST') {
    const board = state.boards.find(b => b.name === body.board)!
    board.stepping = null
    return reply({ ok: true })
  }
  return reply({ ok: true })
}) as typeof fetch

export class FakeEventSource {
  static readonly CLOSED = 2
  static readonly OPEN = 1
  static readonly instances: FakeEventSource[] = []
  readyState = 1
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  private readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>()
  constructor(readonly url: string) { FakeEventSource.instances.push(this) }
  addEventListener(name: string, listener: (event: MessageEvent) => void) {
    const list = this.listeners.get(name) ?? []
    list.push(listener)
    this.listeners.set(name, list)
  }
  removeEventListener() {}
  close() { this.readyState = 2 }
  /** What boardd answers when it is up; `drop()` is the connection going away (a proxy's 502 while it restarts). */
  opened() { this.onopen?.(new Event('open')) }
  drop() { this.onerror?.(new Event('error')) }
  /** A frame, as a browser delivers it: a named event only to listeners for that name (`message` is such a name),
      and nothing at all to a name nobody listens for. */
  emit(name: string, data: unknown) {
    const event = { data: JSON.stringify(data) } as MessageEvent
    for (const listener of this.listeners.get(name) ?? []) listener(event)
  }
}
globalThis.EventSource = FakeEventSource as unknown as typeof EventSource

window.matchMedia = window.matchMedia ?? ((query: string) => ({
  matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
}) as MediaQueryList)
window.scrollTo = (() => {}) as typeof window.scrollTo
globalThis.ResizeObserver = globalThis.ResizeObserver ?? class { observe() {} unobserve() {} disconnect() {} }
// Switching frontends reloads the page; in tests there is nothing to reload.
Object.defineProperty(window, 'location', { value: { ...window.location, reload: () => {}, href: 'http://localhost/', hash: '' }, writable: true })
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
