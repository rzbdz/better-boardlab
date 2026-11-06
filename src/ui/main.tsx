/** 开发板管理平台: board cards with locks and a FIFO queue, serial console, scan wizard, settings and history. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import type { Action, Board, Chip, LabPorts, LabSettings, Lease, HaSettings, Proposal, Scan, ScanRow, Slot } from '../shared/types.ts'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { api, identity, type PageState } from './api.ts'

type Tab = 'boards' | 'scan' | 'settings' | 'history'
const TABS: Array<[Tab, string]> = [['boards', '板子'], ['scan', '扫描'], ['settings', '设置'], ['history', '历史']]

const pad = (n: number) => String(n).padStart(2, '0')
/** `10/29 09:40:05`, short enough to stay on one line. */
function time(iso: string | null, withDate = true) {
  if (!iso) return '—'
  const d = new Date(iso)
  const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  return withDate ? `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${clock}` : clock
}
/** `/dev/serial/by-path/pci-…-usb-0:6.4.2:1.0-port0` → `USB 6.4.2`. */
function shortLink(link: string) {
  const port = link.match(/-usb-\d+:([\d.]+):/)?.[1]
  return port ? `USB ${port}` : link.split('/').at(-1)!
}
const shortenLinks = (text: string) => text.replace(/\/dev\/serial\/by-path\/\S+/g, link => shortLink(link))
/** `user:troy` → `troy`; other holder kinds keep their prefix so agents stay recognisable. */
const who = (holder: string) => holder.startsWith('user:') ? holder.slice(5) : holder

const ACTIONS: Record<string, string> = {
  lock: '拿锁', unlock: '放锁', queue: '排队', unqueue: '退出排队', steal: '抢锁', reset: '复位', fastboot: '进入 fastboot',
  send: '串口输入', stage: '加载镜像', boot: '内存启动', scan: '开始扫描', 'scan-end': '扫描结束',
  'scan-cancel': '取消扫描', 'proposal-apply': '应用建议', 'proposal-reject': '拒绝建议', 'ha-config': '配置 HA', 'ha-test': '验证 HA',
  'slots-confirm': '确认槽位', 'slots-sync': '同步槽位', 'slot-save': '保存自定义槽位', 'slot-remove': '删除自定义槽位', image: '登记镜像', 'image-remove': '移除镜像', add: '登记板子', remove: '移除板子', edit: '编辑板子',
  'lab-config': '配置实验室', 'lab-test': '验证实验室', 'lab-sync': '实验室板子变动', 'lab-lease': '实验室租约', 'lab-discover': '实验室发现板子', 'lab-bind': '用空闲端口登记', 'lab-ports': '实验室接线变化', confirm: '确认人工操作', 'console-input': '串口交互', flash: '刷机', sdk: 'SDK 操作',
}
const MODE: Record<Board['mode'], string> = { unknown: '状态未知', normal: '已复位', resetting: '复位中', fastboot: 'fastboot 模式' }
const KIND: Record<Proposal['kind'], string> = { 'new-board': '新板', 'replace-board': '换板', 'serial-moved': '串口', 'download-moved': '下载口', 'product-changed': '型号', 'slot-empty': '空槽位' }
const STATUS: Record<Scan['status'], string> = { running: '进行中', done: '完成', failed: '失败', cancelled: '已取消' }
const LEASE: Record<Lease['status'], string> = { held: '使用中', released: '已释放', stolen: '被抢' }

type Run = (label: string, fn: () => Promise<unknown>) => Promise<void>
type Prompt =
  | { kind: 'lock', board: Board }
  | { kind: 'queue', board: Board }
  | { kind: 'steal', board: Board }
  | { kind: 'identity' }
  | { kind: 'sdkboot', board: Board }
  | { kind: 'confirm', title: string, body: string, action: string, danger?: boolean, run: () => Promise<unknown> }

// ---------- small pieces ----------

function Pill({ tone, children }: { tone: 'ok' | 'warn' | 'mine' | 'err', children: ReactNode }) {
  return <span className={`pill pill-${tone}`}><i />{children}</span>
}

function Dialog(props: { title: string, children: ReactNode, onClose: () => void, actions: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') props.onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [props.onClose])
  return (
    <div className="overlay" onMouseDown={event => { if (event.target === event.currentTarget) props.onClose() }}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={props.title}>
        <h2>{props.title}</h2>
        <div className="dialog-body">{props.children}</div>
        <div className="dialog-actions">{props.actions}</div>
      </div>
    </div>
  )
}

function Section(props: { title: string, extra?: ReactNode, children: ReactNode }) {
  return (
    <section className="panel">
      <header className="panel-head"><h3>{props.title}</h3>{props.extra}</header>
      {props.children}
    </section>
  )
}

/** Segmented tabs whose dark selection slides to the chosen item. */
function Tabs<T extends string>(props: { items: Array<{ key: T, label: ReactNode }>, value: T, onChange: (key: T) => void, label: string, className?: string }) {
  const root = useRef<HTMLDivElement>(null)
  const [mark, setMark] = useState<{ left: number, width: number } | null>(null)
  useLayoutEffect(() => {
    const measure = () => {
      const active = root.current?.querySelector<HTMLElement>('[aria-selected="true"]')
      if (active) setMark({ left: active.offsetLeft, width: active.offsetWidth })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root.current!)
    return () => observer.disconnect()
  }, [props.value, props.items.length])
  return (
    <div ref={root} className={`tabs ${props.className ?? ''}`} role="tablist" aria-label={props.label}>
      {mark && <span className="tabs-mark" style={{ transform: `translateX(${mark.left}px)`, width: mark.width }} aria-hidden="true" />}
      {props.items.map(item => (
        <button key={item.key} role="tab" aria-selected={props.value === item.key} className={props.value === item.key ? 'active' : ''} onClick={() => props.onChange(item.key)}>{item.label}</button>
      ))}
    </div>
  )
}

// ---------- boards ----------

function ChipRow({ chip, many, lab }: { chip: Chip, many: boolean, lab: boolean }) {
  // A lab board's ports are on the lab's side: the serial port its BMC reads, the download port on its jump host.
  const offline = lab ? '实验室那边的串口没有连上' : chip.alias ? '未绑定设备' : '没有登记串口'
  return (
    <li>
      {many && <b className="die">{chip.die}</b>}
      <span className="port">
        <span className={`dot ${chip.online ? 'dot-ok' : 'dot-off'}`} title={chip.online ? '串口在线' : offline} />
        <span className="label">串口</span>
        <code>{chip.serialPath ? (lab ? `BMC ${chip.serialPath}` : shortLink(chip.serialPath)) : '—'}</code>
        {chip.alias && !chip.online && <em className="warn">未绑定设备</em>}
        {chip.online && chip.gateError && <em className="warn" title={chip.gateError}>闸门未生效</em>}
      </span>
      <span className="port">
        <span className="label">下载口</span>
        <code>{chip.downloadUsbPath ? `${lab ? '跳板机 ' : ''}${chip.downloadUsbPath}` : '—'}</code>
        {chip.usbId && <small>{chip.usbId}</small>}
      </span>
    </li>
  )
}

function BoardCard(props: { board: Board, state: PageState, busy: boolean, onPrompt: (prompt: Prompt) => void, onRun: Run, onConsole: (board: Board) => void }) {
  const { board, state } = props
  const mine = board.lease?.holder === state.you
  const place = board.waiters.findIndex(waiter => waiter.holder === state.you)
  const slot = state.slots.find(item => item.slot === board.slot)
  // A lab's listing can be a minute old, so its boards' consoles are offered and the lab is asked on opening.
  const online = board.chips.some(chip => chip.online) || (!!board.lab && board.chips.length > 0)
  const next = board.waiters[0]
  const canReset = board.lab ? true : !!slot?.canReset
  const canFastboot = board.lab ? true : !!slot?.canFastboot
  return (
    <article className={`card ${mine ? 'card-mine' : ''} ${online ? 'card-console' : ''}`} data-board={board.name}
      title={online ? '点卡片打开串口' : undefined}
      onClick={event => { if (online && !(event.target as HTMLElement).closest('button, a, input, select, textarea, label')) props.onConsole(board) }}>
      <header className="card-head">
        <div className="title">
          <span className="slot-tag">{board.lab ? `实验室 ${board.lab.id} · ${board.lab.device}` : <>槽位 {board.slot ?? '—'}{slot?.label ? ` · ${slot.label}` : ''}</>}</span>
          <h3>{board.name}</h3>
          <p className="sub">{board.product ?? '型号未知'}{board.soc ? ` · ${board.soc.toUpperCase()}` : ''} · {MODE[board.mode]}{board.lab?.online ? ` · 系统在线${board.lab.ip ? ` ${board.lab.ip}` : ''}` : ''}</p>
        </div>
        {!board.lease && board.lab?.heldBy ? <Pill tone="warn">实验室占用</Pill> : !board.lease ? <Pill tone="ok">空闲</Pill> : mine ? <Pill tone="mine">你在使用</Pill> : <Pill tone="warn">使用中</Pill>}
      </header>

      <ul className="chips">
        {board.chips.map(chip => <ChipRow key={chip.die} chip={chip} many={board.chips.length > 1} lab={!!board.lab} />)}
        {!board.chips.length && <li className="muted">没有登记串口</li>}
      </ul>

      {board.lab?.heldBy && !board.lease && <p className="warn">实验室里正被 {board.lab.heldBy} 直接使用，拿锁要排队</p>}
      {board.lab?.attention && <div className="attention" role="alert">
        <b>需要人操作：</b>{board.lab.attention}
        {board.lab.canConfirm && <button className="primary" onClick={() => props.onRun('已告诉实验室', () => api.confirm(board.name))}>我已完成</button>}
      </div>}
      {board.lab?.progress && <p className="progress-line" aria-live="polite">启动中：{board.lab.progress}</p>}
      {board.lab?.leaseError && <p className="warn">实验室租约没有跟上锁：{board.lab.leaseError}</p>}
      {board.lease && (
        <div className="holder">
          <div className="line"><span className="label">使用者</span><b>{who(board.lease.holder)}</b><span className="muted">自 {time(board.lease.startedAt)}</span></div>
          <div className="purpose">{board.lease.purpose}</div>
        </div>
      )}
      {board.waiters.length > 0 && (
        <ol className="queue" aria-label="排队">
          {board.waiters.map((waiter, index) => (
            <li key={waiter.id} className={waiter.holder === state.you ? 'yours' : ''}>
              <span className="pos">{index + 1}</span><b>{who(waiter.holder)}</b><span className="muted">{waiter.purpose}</span>
            </li>
          ))}
        </ol>
      )}

      <footer className="actions">
        {!board.lease && !board.lab?.heldBy && <button className="primary" disabled={props.busy} onClick={() => props.onPrompt({ kind: 'lock', board })}>拿锁</button>}
        {!board.lease && board.lab?.heldBy && place < 0 && <button className="primary" disabled={props.busy} onClick={() => props.onPrompt({ kind: 'queue', board })}>排队</button>}
        {mine && <>
          <button disabled={props.busy || !canReset} onClick={() => props.onPrompt({ kind: 'confirm', title: `复位 ${board.name}`, body: '板子会立即重启。', action: '复位', run: () => api.reset(board.name) })}>复位</button>
          <button disabled={props.busy || !canFastboot} title={slot && !canFastboot ? '这个槽位只能复位' : undefined} onClick={() => props.onPrompt({ kind: 'confirm', title: `${board.name} 进入 fastboot`, body: '板子会重启进入 boot ROM 下载模式。', action: '进入 fastboot', run: () => api.fastboot(board.name) })}>fastboot</button>
          {!!board.lab?.sdks.length && <button disabled={props.busy || !!board.lab.progress} onClick={() => props.onPrompt({ kind: 'sdkboot', board })}>用 SDK 启动</button>}
          <button disabled={props.busy} onClick={() => props.onRun(next ? `已放锁，交给 ${who(next.holder)}` : '已放锁', () => api.unlock(board.name))}>{next ? `放锁并交给 ${who(next.holder)}` : '放锁'}</button>
        </>}
        {board.lease && !mine && (place >= 0
          ? <button disabled={props.busy} onClick={() => props.onRun('已退出排队', () => api.unqueue(board.name))}>退出排队 · 第 {place + 1} 位</button>
          : <button className="primary" disabled={props.busy} onClick={() => props.onPrompt({ kind: 'queue', board })}>排队</button>)}
        <button disabled={!online} title={online ? undefined : '没有在线的串口'} onClick={() => props.onConsole(board)}>控制台</button>
        {board.lease && !mine && <button className="link danger push" disabled={props.busy} onClick={() => props.onPrompt({ kind: 'steal', board })}>抢锁</button>}
        {!board.lease && board.lab && state.labs.find(lab => lab.id === board.lab!.id)?.canRemove && <button className="link danger push" disabled={props.busy} onClick={() => props.onPrompt({ kind: 'confirm', title: `从实验室移除 ${board.name}`, body: `实验室 ${board.lab!.id} 会忘掉 ${board.lab!.device}，要再用得重新发现或登记。`, action: '移除', danger: true, run: () => api.removeBoard(board.name) })}>移除</button>}
      </footer>
    </article>
  )
}

// eslint-disable-next-line no-control-regex
const ANSI_CODES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g
/** serial-mux's log prefixes each backlog line with the time it was read: `[2026-11-05 14:39:12] `. */
const LOG_STAMP = /^\[\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\] ?/

/**
 * Open terminals, kept across board and page switches so coming back to a console shows it as it was, live, without
 * reconnecting. Each has one stream from boardd. The × closes one; beyond a few, or after a while out of sight, the
 * least recently shown is closed; all close when the page goes away.
 */
interface LiveConsole {
  key: string
  status: ConsoleStatus
  mine: boolean
  lastShown: number
  attached: boolean
  attach(host: HTMLElement, onStatus: (status: ConsoleStatus) => void, onError: (text: string) => void): void
  detach(): void
  dispose(): void
}
type ConsoleStatus = 'connecting' | 'live' | 'closed' | 'retry'
const consoles = new Map<string, LiveConsole>()
const MAX_CONSOLES = 3
const HIDDEN_CONSOLE_MS = 10 * 60_000

function liveConsole(board: string, die: string | undefined): LiveConsole {
  const key = `${board}\0${die ?? ''}`
  const known = consoles.get(key)
  if (known) return known
  const el = document.createElement('div')
  el.className = 'xterm-box'
  const term = new Terminal({ convertEol: false, cursorBlink: true, fontSize: 13, scrollback: 20_000, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', theme: { background: '#11151c' } })
  const fit = new FitAddon()
  term.loadAddon(fit)
  let opened = false, onStatus: (status: ConsoleStatus) => void = () => {}, onError: (text: string) => void = () => {}
  const observer = new ResizeObserver(() => { try { fit.fit() } catch {} })
  const setStatus = (status: ConsoleStatus) => { live.status = status; onStatus(status) }
  const source = new EventSource(`api/console?raw=1&board=${encodeURIComponent(board)}${die ? `&die=${encodeURIComponent(die)}` : ''}`)
  // The stream reconnects on its own when the port drops (a reset can do that). The backlog it sends again is mostly
  // on screen already: only the lines after the last one shown are written, so the terminal never starts over.
  let shown = false, tail = ''
  const lastLine = () => tail.replace(ANSI_CODES, '').split(/\r?\n/).map(line => line.trim()).filter(Boolean).at(-1) ?? null
  source.addEventListener('history', event => {
    const lines = JSON.parse((event as MessageEvent).data) as string[]
    if (!shown) {
      term.write(lines.join('\r\n') + '\r\n')
      shown = true
    } else {
      const last = lastLine()
      const at = last === null ? -1 : lines.findLastIndex(line => line.replace(ANSI_CODES, '').replace(LOG_STAMP, '').trim() === last)
      const missed = at >= 0 ? lines.slice(at + 1) : []
      term.write(`\r\n\x1b[2m[串口重新连接${missed.length ? `，补上断开期间的 ${missed.length} 行` : ''}]\x1b[0m\r\n` + (missed.length ? missed.join('\r\n') + '\r\n' : ''))
    }
    tail = lines.slice(-5).map(line => line.replace(LOG_STAMP, '')).join('\n')
    setStatus('live')
  })
  source.addEventListener('output', event => {
    const text = JSON.parse((event as MessageEvent).data) as string
    term.write(text)
    tail = (tail + text).slice(-4096)
  })
  source.addEventListener('closed', () => setStatus('closed'))
  source.onerror = () => setStatus(source.readyState === EventSource.CLOSED ? 'closed' : 'retry')
  // Keystrokes go out in order, a few milliseconds' worth at a time, while you hold the lock.
  let pending = '', timer: number | undefined, chain = Promise.resolve()
  const flush = () => {
    const data = pending
    pending = ''
    if (data) chain = chain.then(() => api.input(board, die, data)).then(() => {}, error => onError((error as Error).message))
  }
  term.onData(data => {
    pending += data
    window.clearTimeout(timer)
    timer = window.setTimeout(flush, 8)
  })
  const live: LiveConsole = {
    key, status: 'connecting', mine: false, lastShown: Date.now(), attached: false,
    attach(host, status, error) {
      onStatus = status
      onError = error
      host.appendChild(el)
      if (!opened) { term.open(el); opened = true }
      observer.observe(el)
      live.attached = true
      live.lastShown = Date.now()
      requestAnimationFrame(() => { try { fit.fit() } catch {} ; term.focus() })
      status(live.status)
    },
    detach() {
      observer.disconnect()
      el.remove()
      live.attached = false
      live.lastShown = Date.now()
      onStatus = () => {}
    },
    dispose() {
      flush()
      window.clearTimeout(timer)
      source.close()
      observer.disconnect()
      el.remove()
      term.dispose()
      consoles.delete(key)
    },
  }
  consoles.set(key, live)
  // Keep only a few streams open: browsers allow few connections to one site, and the page needs some for itself.
  const hidden = [...consoles.values()].filter(item => item !== live && !item.attached).sort((a, b) => a.lastShown - b.lastShown)
  while (consoles.size > MAX_CONSOLES && hidden.length) hidden.shift()!.dispose()
  return live
}

const closeConsoles = (match: (live: LiveConsole) => boolean) => { for (const live of [...consoles.values()]) if (match(live)) live.dispose() }
window.addEventListener('pagehide', () => closeConsoles(() => true))
window.setInterval(() => closeConsoles(live => !live.attached && Date.now() - live.lastShown > HIDDEN_CONSOLE_MS), 60_000)

/**
 * The online console: a terminal on the chip's serial port. Output streams from boardd; while you hold the lock, what you
 * type goes to the board as you type it, through boardd, the same way for boards here and in labs.
 */
function Console({ board, state, onClose, onError }: { board: Board, state: PageState, onClose: () => void, onError: (text: string) => void }) {
  const dies = board.chips.filter(chip => chip.online || board.lab)
  const [die, setDie] = useState(dies[0]?.die)
  const [status, setStatus] = useState<ConsoleStatus>('connecting')
  const host = useRef<HTMLDivElement>(null)
  const mine = board.lease?.holder === state.you
  const current = useRef<LiveConsole | null>(null)
  // The page re-renders on every board change; only the board and chip pick the terminal, never a new callback.
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError
  useEffect(() => {
    const live = liveConsole(board.name, die)
    current.current = live
    live.mine = mine
    live.attach(host.current!, setStatus, text => onErrorRef.current(text))
    return () => live.detach()
  }, [board.name, die])
  useEffect(() => { if (current.current) current.current.mine = mine }, [mine])
  const label = { connecting: '连接中…', live: '实时', closed: '串口已关闭', retry: '连接中断，重试中…' }[status]
  const close = () => { current.current?.dispose(); onClose() }
  return (
    <aside className="console" aria-label="串口控制台">
      <header>
        <div className="title">
          <h3>{board.name}</h3>
          <span className="muted" data-testid="console-status"><span className={`dot ${status === 'live' ? 'dot-ok' : 'dot-off'}`} />{label} · 直接输入{board.lease && !mine ? `（锁在 ${who(board.lease.holder)} 手里，你的输入会和它的混在一起）` : ''}</span>
        </div>
        {dies.length > 1 && (
          <select value={die} onChange={event => setDie(event.target.value)} aria-label="芯片">
            {dies.map(chip => <option key={chip.die} value={chip.die}>{chip.die}</option>)}
          </select>
        )}
        <button className="icon" onClick={() => onClose()} title="收起（串口保持连接，回来时原样显示）" aria-label="收起控制台">–</button>
        <button className="icon" onClick={close} title="关闭这个串口" aria-label="关闭控制台">×</button>
      </header>
      <div ref={host} className="terminal xterm-host" data-testid="console-output" />
    </aside>
  )
}

function BoardsTab(props: { state: PageState, busy: boolean, onPrompt: (prompt: Prompt) => void, onRun: Run, onConsole: (board: string) => void, onTab: (tab: Tab) => void }) {
  const { state } = props
  const boards = state.boards.filter(board => !board.lab).sort((a, b) => (a.slot ?? Infinity) - (b.slot ?? Infinity))
  const labs = state.labs.filter(lab => lab.enabled || state.boards.some(board => board.lab?.id === lab.id))
  // A boardd that drives no hardware of its own (only labs, as on a server next to bsp hosts) shows only its labs.
  const local = state.slots.length > 0 || boards.length > 0
  const [picked, setView] = useState<string | null>(null)
  const view = picked ?? (local || !labs.length ? 'boards' : `lab:${labs[0]!.id}`)
  const shown = view.startsWith('lab:') ? state.boards.filter(board => board.lab?.id === view.slice(4)) : boards
  const empty = state.slots.filter(slot => !state.boards.some(board => board.slot === slot.slot))
  const using = state.boards.filter(board => board.lease?.holder === state.you).length
  const queued = state.boards.filter(board => board.waiters.some(waiter => waiter.holder === state.you)).length
  if (!state.slots.length && !state.boards.length) {
    return (
      <div className="blank">
        <p>还没有槽位和板子。</p>
        <p className="muted">先到「设置」填写 Home Assistant（槽位会自动读出），或者添加用脚本控制的自定义槽位，再到「扫描」发现板子。</p>
        <button className="primary" onClick={() => props.onTab('settings')}>去设置</button>
      </div>
    )
  }
  return (
    <>
      <div className="toolbar">
        <Tabs label="槽位" value={view} onChange={setView} items={[
          ...(local ? [{ key: 'boards', label: <>本机槽位<span className="num">{boards.length}</span></> }] : []),
          ...labs.flatMap(lab => [
            { key: `lab:${lab.id}`, label: <>实验室 {lab.id}<span className="num">{state.boards.filter(board => board.lab?.id === lab.id).length}</span></> },
            ...(lab.canBind && lab.enabled ? [{ key: `ports:${lab.id}`, label: <>{lab.id} 空闲端口</> }] : []),
          ]),
          ...(local ? [{ key: 'empty', label: <>空槽位<span className="num">{empty.length}</span></> }] : []),
        ]} />
        <div className="summary">
          <span><b>{using}</b> 块你在使用</span>
          <span><b>{queued}</b> 块你在排队</span>
          {state.proposals.length > 0 && <button className="link" onClick={() => props.onTab('scan')}>{state.proposals.length} 条扫描建议待确认</button>}
        </div>
      </div>
      <div className="view" key={view}>
        {view.startsWith('ports:') && <LabPorts lab={view.slice(6)} onRun={props.onRun} />}
        {view !== 'empty' && !view.startsWith('ports:') && (shown.length
          ? <div className="grid">{shown.map(board => <BoardCard key={board.name} board={board} state={state} busy={props.busy} onPrompt={props.onPrompt} onRun={props.onRun} onConsole={board => props.onConsole(board.name)} />)}</div>
          : view === 'boards'
            ? <div className="blank"><p>还没有发现板子。</p><button className="primary" onClick={() => props.onTab('scan')}>去扫描</button></div>
            : <div className="blank"><p>这个实验室还没有列出板子。</p><button className="primary" onClick={() => props.onTab('settings')}>去设置</button></div>)}
        {view === 'empty' && (empty.length
          ? (
            <ul className="empty-list">
              {empty.map(slot => (
                <li key={slot.slot}>
                  <span className="slot-tag">槽位 {slot.slot}</span>
                  {slot.kind === 'script' && <span className="tag">{slot.label ?? '自定义'}{slot.canFastboot ? '' : ' · 只能复位'}</span>}
                  <span className="grow muted">扫描没有在这个槽位发现板子</span>
                </li>
              ))}
              <li className="empty-foot"><span className="muted grow">接上板子后重新扫描即可登记。</span><button onClick={() => props.onTab('scan')}>去扫描</button></li>
            </ul>
          )
          : <div className="blank"><p>所有槽位都有板子。</p></div>)}
      </div>
    </>
  )
}

// ---------- scan ----------

function ScanResult({ rows }: { rows: ScanRow[] }) {
  if (!rows.length) return null
  return (
    <ul className="result">
      {rows.map(row => (
        <li key={row.slot}>
          <div className="result-head">
            <span className="slot-tag">槽位 {row.slot}</span>
            <b>{row.chips.find(chip => chip.product)?.product ?? (row.chips.length ? '型号未知' : '没有发现板子')}</b>
            {row.board && <span className="muted">已登记为 {row.board}</span>}
          </div>
          {row.chips.map(chip => (
            <div key={chip.die} className="result-chip">
              <span className="die">{chip.die}{chip.pending ? '（待确认）' : ''}</span>
              <span><span className="label">串口</span><code>{chip.serialPath ? shortLink(chip.serialPath) : '—'}</code></span>
              <span><span className="label">下载口</span><code>{chip.downloadUsbPath ?? '—'}</code>{chip.usbId && <small>{chip.usbId}</small>}</span>
            </div>
          ))}
          {row.flags.map((flag, index) => <p key={index} className="flag">{flag}</p>)}
        </li>
      ))}
    </ul>
  )
}

function ScanTab(props: { state: PageState, onPrompt: (prompt: Prompt) => void, onRun: Run }) {
  const { state } = props
  const [selected, setSelected] = useState<number[]>(() => state.slots.map(slot => slot.slot))
  const [evidence, setEvidence] = useState<Array<{ slot: number | null, label: string, body: string }> | null>(null)
  const scan = state.scan
  const running = scan?.status === 'running'
  const boardIn = (slot: number) => state.boards.find(board => board.slot === slot)
  // boardd refuses a scan while any board is held, whoever holds it and whichever slot it is in.
  const blocked = state.boards.filter(board => !!board.lease)
  const toggle = (slot: number) => setSelected(selected.includes(slot) ? selected.filter(item => item !== slot) : [...selected, slot].sort())
  const minor = state.firmware.find(item => item.soc === 'k3' && item.purpose === 'minor-board-info')
  useEffect(() => setEvidence(null), [scan?.id])
  return (
    <div className="columns">
      <div className="stack">
        {state.slots.length > 0 && <Section title="一键扫描">
          <p className="muted">逐个槽位按 fastboot，记录响应的串口和新出现的下载口；K3 板子往内存加载 minor-board-info 读型号，最后复位恢复正常启动。只能复位的槽位改按复位，靠启动输出认串口，读不到型号，应用建议时要填板名。扫描前会停掉所有 serial-mux 守护进程重新监听。不烧录、不擦除、不改板上配置。</p>
          <fieldset className="toggles" disabled={running} aria-label="扫描范围">
            {state.slots.map(slot => (
              <label key={slot.slot} className={selected.includes(slot.slot) ? 'on' : ''}>
                <input type="checkbox" checked={selected.includes(slot.slot)} onChange={() => toggle(slot.slot)} />
                <span>槽位 {slot.slot}</span>
                <small>{boardIn(slot.slot)?.name ?? '空'}{slot.canFastboot ? '' : ' · 只能复位'}</small>
              </label>
            ))}
          </fieldset>
          {!state.slots.length && <p className="warn">还没有槽位：请先在「设置」里填写 Home Assistant（槽位会自动读出），或添加自定义槽位。</p>}
          {!minor && <p className="warn">boardd 没有自带 K3 的 minor-board-info 固件，只能对应串口和下载口，读不到型号。</p>}
          {blocked.length > 0 && <p className="warn">{blocked.map(board => board.lease!.holder === state.you ? `${board.name} 被你拿着锁` : `${board.name} 正被 ${who(board.lease!.holder)} 使用`).join('；')}。有板子被拿着锁时不能扫描，先放锁或等别人用完。</p>}
          <div className="actions">
            {running
              ? <button className="danger" onClick={() => props.onRun('已请求取消', () => api.cancelScan(scan!.id))}>取消扫描</button>
              : <button className="primary" disabled={!selected.length || blocked.length > 0} onClick={() => props.onPrompt({
                  kind: 'confirm', title: '开始扫描', action: '开始扫描',
                  body: `将锁住槽位 ${selected.join('、')}，停掉所有 serial-mux 守护进程，逐个切换到 fastboot、加载诊断镜像，结束后复位；只能复位的槽位会被复位两次。扫描期间别人不能使用这些板子。`,
                  run: () => api.scan(selected),
                })}>开始扫描</button>}
          </div>
        </Section>}
        {state.labs.filter(lab => lab.enabled && lab.canDiscover).map(lab => <LabScan key={lab.id} lab={lab} state={state} onPrompt={props.onPrompt} />)}
        <ProposalList proposals={state.proposals} onRun={props.onRun} />
      </div>
      <div className="stack">
        {scan ? (
          <Section title={`扫描 · ${time(scan.startedAt)}`} extra={<Pill tone={scan.status === 'done' ? 'ok' : scan.status === 'running' ? 'mine' : 'err'}>{STATUS[scan.status]}</Pill>}>
            {scan.message && <p className="warn">{scan.message}</p>}
            <ol className="steps" aria-live="polite">
              {scan.steps.map(step => (
                <li key={step.seq}>
                  <time>{time(step.at, false)}</time>
                  <span className={`slot-tag ${step.slot === null ? 'ghost' : ''}`}>{step.slot ?? '·'}</span>
                  <span>{shortenLinks(step.summary)}</span>
                </li>
              ))}
            </ol>
            <ScanResult rows={scan.result} />
            {!running && !evidence && <button className="link" onClick={async () => setEvidence(await api.evidence(scan.id))}>查看原始证据</button>}
            {evidence && (
              <div className="evidence">
                {evidence.map((item, index) => <details key={index}><summary>{item.slot !== null ? `槽位 ${item.slot} · ` : ''}{shortenLinks(item.label)}</summary><pre>{item.body || '（空）'}</pre></details>)}
              </div>
            )}
          </Section>
        ) : <Section title="扫描结果"><p className="muted">还没有扫描过。</p></Section>}
      </div>
    </div>
  )
}

/**
 * A lab's free ports: serial consoles and download ports no board uses yet, as a new cable shows up. Binding a console
 * and a download port makes a board reset by a person, for temporary debugging without naming anything first.
 */
function LabPorts({ lab, onRun }: { lab: string, onRun: Run }) {
  const [ports, setPorts] = useState<LabPorts | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pick, setPick] = useState<Record<string, { console: string, usb: string, name: string }>>({})
  // What boardd heard last shows at once; it asks the lab again in the background and says so when the answer is in.
  const load = useCallback((fresh = false) => api.labPorts(lab, fresh).then(next => { setPorts(next); setError(null) }, failure => setError((failure as Error).message)), [lab])
  useEffect(() => {
    void load()
    const changed = (event: Event) => { if ((event as CustomEvent).detail?.lab === lab) void load() }
    window.addEventListener('boardlab:lab-ports', changed)
    return () => window.removeEventListener('boardlab:lab-ports', changed)
  }, [load, lab])
  if (!ports) return error ? <div className="blank"><p className="warn">{error}</p><button onClick={() => void load()}>重试</button></div> : <p className="muted">正在读取空闲端口…</p>
  const hosts = ports.hosts
  return (
    <div className="stack">
      <p className="muted">还没有板子用的串口和下载口（新接上的线会出现在这里）。选一个串口和一个下载口登记成由人复位的板子，就能拿锁、看串口、内存启动；复位时按提示操作再点「我已完成」。要让实验室自己认出接线，用「扫描」。</p>
      <div className="actions">
        <span className="muted">{ports.at ? `更新于 ${time(ports.at)}` : '还没有问过实验室'}{ports.refreshing ? ' · 正在刷新…' : ''}</span>
        {ports.error && <span className="warn">上次没问到：{ports.error}</span>}
        <button className="push" disabled={ports.refreshing} onClick={() => void load(true)}>刷新</button>
      </div>
      {!hosts.length && !ports.refreshing && <p className="muted">实验室没有报告主机。</p>}
      {hosts.map(host => {
        const choice = pick[host.host] ?? { console: host.consoles[0]?.id ?? '', usb: host.usb[0]?.id ?? '', name: '' }
        const set = (change: Partial<typeof choice>) => setPick({ ...pick, [host.host]: { ...choice, ...change } })
        return (
          <Section key={host.host} title={host.host} extra={<span className="muted">{host.consoles.length} 个串口 · {host.usb.length} 个下载口</span>}>
            {!host.consoles.length && !host.usb.length ? <p className="muted">没有空闲端口。</p> : (
              <form className="form-grid" onSubmit={event => { event.preventDefault(); void onRun('已登记', () => api.bindLab(lab, { host: host.host, console: choice.console, usb: choice.usb, name: choice.name.trim() || undefined }).then(() => load())) }}>
                <label>串口<select value={choice.console} onChange={event => set({ console: event.target.value })}>{host.consoles.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
                <label>下载口<select value={choice.usb} onChange={event => set({ usb: event.target.value })}>{host.usb.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
                <label className="span">板名<input value={choice.name} onChange={event => set({ name: event.target.value })} placeholder="留空用 tmp-<主机>-<串口>" /></label>
                <div className="actions span"><button className="primary" disabled={!choice.console || !choice.usb}>登记为由人复位的板子</button></div>
              </form>
            )}
          </Section>
        )
      })}
    </div>
  )
}

/**
 * A lab that finds boards itself (bsp: `bsp probe`). What it finds joins the proposals below; nothing is registered
 * until a person applies it.
 */
function LabScan({ lab, state, onPrompt }: { lab: LabSettings, state: PageState, onPrompt: (prompt: Prompt) => void }) {
  const [picked, setHost] = useState<string | null>(null)
  // The lab's hosts can arrive after the page first draws; until one is picked, the first is the choice.
  const host = picked ?? lab.hosts[0] ?? ''
  const held = state.boards.filter(board => board.lab?.id === lab.id && (board.lease || board.lab.heldBy))
  // Finding boards can take many minutes; it runs on in boardd and reports its progress here.
  const discover = (options: { human?: boolean, host?: string }) => { void api.discoverLab(lab.id, options).catch(() => {}); return Promise.resolve() }
  const running = !!lab.discovery?.running
  return (
    <Section title={`实验室 ${lab.id} · 发现板子`} extra={running ? <Pill tone="mine">进行中</Pill> : null}>
      <p className="muted">{lab.kind}。找到的板子先列成下面的改动建议，确认（可以改名）后才登记到实验室里。</p>
      {held.length > 0 && <p className="warn">{held.map(board => `${board.name} 正被 ${who(board.lease?.holder ?? board.lab!.heldBy!)} 使用`).join('；')}。发现板子会复位板子，有板子被用着时不会开始。</p>}
      <div className="scan-modes">
        <div className="scan-mode">
          <b>接了复位线的板子</b>
          <p className="muted">逐个拉还没用过的复位线，看哪个串口有反应、哪个下载口出现（bsp probe），会复位接在这些线上的板子。</p>
          <div className="actions">
            <button className="primary" disabled={running || held.length > 0} onClick={() => onPrompt({ kind: 'confirm', title: `在实验室 ${lab.id} 发现板子`, body: '逐个拉还没用过的复位线、看串口和 USB（bsp probe），会复位接在这些线上的板子。', action: '开始发现', danger: true, run: () => discover({}) })}>开始发现</button>
          </div>
        </div>
        <div className="scan-mode">
          <b>没接复位线的板子（人工复位）</b>
          <p className="muted">选板子所在的主机，开始后按提示一次让一块还没登记的板子进下载模式，实验室把串口和下载口配成一对。</p>
          <div className="actions">
            {/* A list input filters its suggestions by what is typed, so a filled-in host hid every other one. */}
            {lab.hosts.length
              ? <select value={host} onChange={event => setHost(event.target.value)} aria-label="人工发现的主机">{lab.hosts.map(item => <option key={item} value={item}>{item}</option>)}</select>
              : <input className="host-input" value={host} onChange={event => setHost(event.target.value)} placeholder="主机名" aria-label="人工发现的主机" />}
            <button disabled={running || held.length > 0 || !host.trim()} onClick={() => onPrompt({ kind: 'confirm', title: `在 ${host.trim()} 上人工发现板子`, body: '给没接复位线的板子用：开始后按这里显示的提示，一次只让一块还没登记的板子进下载模式（按 RESET，下载模式不是默认的板子同时按住 BOOT），实验室把有反应的串口和新出现的下载口配成一对。一轮里什么都没发生就结束。', action: '开始', run: () => discover({ human: true, host: host.trim() }) })}>开始人工发现</button>
          </div>
        </div>
      </div>
      {lab.discovery && <p className={lab.discovery.running ? 'warn' : 'muted'} data-testid={`lab-${lab.id}-discovery`}>{lab.discovery.running ? '进行中：' : '上次：'}{lab.discovery.line} · {time(lab.discovery.at)}</p>}
    </Section>
  )
}

/** A new board on a slot that can only reset has no product to be named after, so the person names it. */
const needsName = (item: Proposal) => item.kind === 'new-board' && !item.change.name

function ProposalList({ proposals, onRun }: { proposals: Proposal[], onRun: Run }) {
  const [names, setNames] = useState<Record<string, string>>({})
  if (!proposals.length) return null
  const unnamed = proposals.filter(item => needsName(item) && !names[item.id]?.trim())
  return (
    <Section title={`清单改动建议 · ${proposals.length}`} extra={
      <div className="actions">
        <button onClick={() => onRun('已全部拒绝', () => api.proposals(proposals.map(item => item.id), 'reject'))}>全部拒绝</button>
        <button className="primary" disabled={unnamed.length > 0} title={unnamed.length ? '先给新板子填板名' : undefined}
          onClick={() => onRun('已全部应用', () => api.proposals(proposals.map(item => item.id), 'apply', names))}>全部应用</button>
      </div>
    }>
      <ul className="proposals">
        {proposals.map(item => (
          <li key={item.id}>
            <span className="kind">{KIND[item.kind]}</span>
            <span className="grow">{shortenLinks(item.summary)}</span>
            {(needsName(item) || !!item.change.lab) && (
              <input className="board-name" value={names[item.id] ?? ''} onChange={event => setNames({ ...names, [item.id]: event.target.value })}
                placeholder={item.change.lab ? String(item.change.name) : '板名，例如 mijia-dev'} aria-label={item.change.lab ? '实验室里的板名' : `槽位 ${item.slot} 的板名`} />
            )}
            <span className="actions">
              <button onClick={() => onRun('已拒绝', () => api.proposals([item.id], 'reject'))}>拒绝</button>
              <button className="primary" disabled={needsName(item) && !names[item.id]?.trim()}
                onClick={() => onRun('已应用', () => api.proposals([item.id], 'apply', names[item.id]?.trim() ? { [item.id]: names[item.id]!.trim() } : undefined))}>应用</button>
            </span>
          </li>
        ))}
      </ul>
    </Section>
  )
}

// ---------- settings ----------

function HaSection(props: { ha: HaSettings, slots: Slot[], onRun: Run }) {
  const { ha } = props
  const [url, setUrl] = useState(ha.url ?? '')
  const [token, setToken] = useState('')
  return (
      <Section title="Home Assistant" extra={!ha.enabled ? <Pill tone="warn">未开启</Pill> : ha.verifiedAt && <Pill tone={ha.verifyOk ? 'ok' : 'err'}>{ha.verifyOk ? '连接正常' : '连接失败'}</Pill>}>
        <div className="form-grid">
          <label className="switch span"><input type="checkbox" checked={ha.enabled} onChange={event => { const on = event.target.checked; void props.onRun(on ? '已开启 Home Assistant' : '已关闭 Home Assistant', () => api.setHaEnabled(on)) }} />开启本机的 Home Assistant 控制器（复位开关和 fastboot 按钮）</label>
          {!ha.enabled && <p className="muted span">关闭时 boardd 不读也不按 HA 控制器，它的槽位不显示；登记在这些槽位上的板子还在，但不能复位。只用实验室（例如 bsp）时关掉。</p>}
        </div>
        {ha.enabled && <form className="form-grid" onSubmit={event => { event.preventDefault(); void props.onRun('已保存', async () => { await api.configureHa(url, token); setToken('') }) }}>
          <label>地址<input value={url} onChange={event => setUrl(event.target.value)} placeholder="http://homeassistant.local:8123" required /></label>
          <label>长期访问令牌
            <input type="password" value={token} onChange={event => setToken(event.target.value)} autoComplete="off"
              placeholder={ha.hasToken ? '已保存（不显示，留空则不修改）' : '粘贴令牌'} />
          </label>
          <div className="actions span">
            <button className="primary">保存并验证</button>
            <button type="button" disabled={!ha.hasToken} onClick={() => props.onRun('验证完成', () => api.testHa())}>重新验证</button>
            {ha.verifiedAt && <span className={ha.verifyOk ? 'muted' : 'warn'} data-testid="ha-status">{ha.verifyOk ? '连接正常' : '连接失败'}：{ha.verifyMessage} · {time(ha.verifiedAt)}{ha.verifyOk ? ` · 控制器 ${props.slots.filter(slot => slot.kind === 'ha').length} 个槽位` : ''}</span>}
          </div>
        </form>}
      </Section>
  )
}

function SettingsTab(props: { state: PageState, onPrompt: (prompt: Prompt) => void, onRun: Run, onError: (text: string) => void }) {
  const { state } = props
  return (
    <div className="stack narrow">
      {state.ha && <HaSection ha={state.ha} slots={state.slots} onRun={props.onRun} />}

      {state.labs.map(lab => <LabSection key={lab.id} lab={lab} onRun={props.onRun} onPrompt={props.onPrompt} />)}

      <ScriptSlots state={state} onPrompt={props.onPrompt} onRun={props.onRun} />

      <Section title="自带固件">
        <p className="muted">boardd 只加载仓库 <code>firmware/</code> 里 <code>firmware.json</code> 列出、且 sha256 仍然一致的固件；要换就改那里再提交。扫描固定用 minor-board-info，只改内核时 <code>boardlab boot</code> 用 fsbl 和 u-boot-opensbi。</p>
        <ul className="images">
          {state.firmware.map(item => (
            <li key={`${item.soc}/${item.purpose}`}>
              <span className="kind">{item.soc.toUpperCase()}</span>
              <div className="grow"><b>{item.purpose}</b><code className="path">{item.path}</code><small>sha256 {item.sha256.slice(0, 16)}…{item.note ? ` · ${item.note}` : ''}</small></div>
            </li>
          ))}
        </ul>
        {!state.firmware.length && <p className="warn">没有找到 firmware.json。</p>}
      </Section>
    </div>
  )
}

/** A remote lab: whether boardd uses it, and the access its boards are reached with. */
function LabSection({ lab, onRun, onPrompt }: { lab: LabSettings, onRun: Run, onPrompt: (prompt: Prompt) => void }) {
  const fields = lab.fields
  const [enabled, setEnabled] = useState(lab.enabled)
  const [url, setUrl] = useState(lab.url ?? '')
  const [username, setUsername] = useState(lab.username ?? '')
  const [password, setPassword] = useState('')
  const [jump, setJump] = useState(lab.jump ?? '')
  const [devices, setDevices] = useState(lab.devices ?? '')
  const save = () => onRun(enabled ? '已保存，实验室的板子已列出' : lab.enabled ? '已关闭实验室' : '已保存', async () => {
    await api.configureLab({ id: lab.id, enabled, url, username, password, jump, devices })
    setPassword('')
  })
  const status = !lab.enabled ? <Pill tone="warn">未开启</Pill> : lab.verifiedAt ? <Pill tone={lab.verifyOk ? 'ok' : 'err'}>{lab.verifyOk ? '连接正常' : '连接失败'}</Pill> : null
  return (
    <Section title={`实验室 ${lab.id}`} extra={status}>
      <p className="muted">{lab.kind}。{lab.about}</p>
      <form className="form-grid" onSubmit={event => { event.preventDefault(); void save() }}>
        <label className="switch span"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} />开启 {lab.id} 实验室</label>
        {fields.url && <label>{fields.url.label}<input value={url} onChange={event => setUrl(event.target.value)} placeholder={fields.url.placeholder ?? undefined} required={enabled && fields.url.required} /></label>}
        {fields.username && <label>{fields.username.label}<input value={username} onChange={event => setUsername(event.target.value)} placeholder={fields.username.placeholder ?? undefined} autoComplete="off" required={enabled && fields.username.required} /></label>}
        {fields.password && <label>{fields.password.label}
          <input type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="new-password"
            placeholder={lab.hasPassword ? '已保存（不显示，留空则不修改）' : fields.password.placeholder ?? undefined} required={enabled && fields.password.required && !lab.hasPassword} />
        </label>}
        {fields.jump && <label>{fields.jump.label}<input value={jump} onChange={event => setJump(event.target.value)} placeholder={lab.defaultJump ? `留空用 ${lab.defaultJump}` : fields.jump.placeholder ?? undefined} /></label>}
        <label className="span">只用这些板子<input value={devices} onChange={event => setDevices(event.target.value)} placeholder="留空列出全部；例如 sub0-* sub1-*" /></label>
        <div className="actions span">
          <button className="primary">{enabled ? '保存并列出板子' : '保存'}</button>
          <button type="button" disabled={!lab.enabled} onClick={() => onRun('已重新验证', () => api.testLab(lab.id))}>重新验证并刷新</button>

        </div>
        {lab.enabled && lab.verifiedAt && <p className={`span ${lab.verifyOk ? 'muted' : 'warn'}`} data-testid={`lab-${lab.id}-verify`}>{lab.verifyMessage} · {time(lab.verifiedAt)}</p>}
        {lab.enabled && lab.syncedAt && <p className={`span ${lab.syncOk ? 'muted' : 'warn'}`} data-testid={`lab-${lab.id}-sync`}>{lab.syncMessage} · {time(lab.syncedAt)}</p>}
      </form>
    </Section>
  )
}

const BLANK_SLOT = { slot: '', label: '', resetScript: '', fastbootScript: '' }

/** Slots outside the Home Assistant controller, driven by scripts people paste here. */
function ScriptSlots(props: { state: PageState, onPrompt: (prompt: Prompt) => void, onRun: Run }) {
  const { state } = props
  const [form, setForm] = useState(BLANK_SLOT)
  const [editing, setEditing] = useState<number | null>(null)
  const scripted = state.slots.filter(slot => slot.kind === 'script')
  const boardIn = (slot: number) => state.boards.find(board => board.slot === slot)
  const number = Number(form.slot)
  const clash = editing === null && form.slot !== '' && state.slots.find(slot => slot.slot === number)
  const edit = (slot: Slot) => {
    setEditing(slot.slot)
    setForm({ slot: String(slot.slot), label: slot.label ?? '', resetScript: slot.resetScript ?? '', fastbootScript: slot.fastbootScript ?? '' })
  }
  const reset = () => { setEditing(null); setForm(BLANK_SLOT) }
  return (
    <Section title="自定义槽位">
      <p className="muted">
        控制器以外的板子，用脚本复位，例如让米家插座断电再上电。脚本在 boardd 所在的机器上以它的用户身份运行：首行有 <code>#!</code> 就用指定的解释器，否则用 bash；
        超过 2 分钟会被终止，退出码不是 0 算失败。脚本能读到 <code>BOARDS_SLOT</code>、<code>BOARDS_ACTION</code>（reset 或 fastboot）和 <code>BOARDS_BOARD</code>。fastboot 脚本留空，这个槽位就只能复位。
      </p>
      {scripted.length > 0 && (
        <ul className="images script-slots">
          {scripted.map(slot => (
            <li key={slot.slot}>
              <span className="slot-tag">槽位 {slot.slot}</span>
              <div className="grow"><b>{slot.label ?? '自定义槽位'}</b><small>{slot.canFastboot ? '复位 · fastboot' : '只能复位'}{boardIn(slot.slot) ? ` · ${boardIn(slot.slot)!.name}` : ''}</small></div>
              <button onClick={() => edit(slot)}>编辑</button>
              <button disabled={!!boardIn(slot.slot)} title={boardIn(slot.slot) ? '槽位上还有板子' : undefined}
                onClick={() => props.onPrompt({ kind: 'confirm', title: `删除槽位 ${slot.slot}`, body: '脚本会一起删除。', action: '删除', danger: true, run: async () => { await api.removeScriptSlot(slot.slot); if (editing === slot.slot) reset() } })}>删除</button>
            </li>
          ))}
        </ul>
      )}
      <form className="form-grid image-form" onSubmit={event => {
        event.preventDefault()
        void props.onRun(editing === null ? '已添加槽位' : '已保存', async () => { await api.saveScriptSlot({ slot: number, label: form.label, resetScript: form.resetScript, fastbootScript: form.fastbootScript }); reset() })
      }}>
        <label>槽位号<input type="number" min={0} max={9999} step={1} required value={form.slot} disabled={editing !== null} onChange={event => setForm({ ...form, slot: event.target.value })} /></label>
        <label>名称<input value={form.label} maxLength={60} placeholder="米家插座 · 工位 3" onChange={event => setForm({ ...form, label: event.target.value })} /></label>
        <label className="span">复位脚本
          <textarea required rows={6} spellCheck={false} value={form.resetScript} onChange={event => setForm({ ...form, resetScript: event.target.value })}
            placeholder={'#!/bin/bash\n# 断电 3 秒再上电\nmiiocli plug --ip 192.168.1.50 --token "$TOKEN" off\nsleep 3\nmiiocli plug --ip 192.168.1.50 --token "$TOKEN" on'} />
        </label>
        <label className="span">fastboot 脚本
          <textarea rows={3} spellCheck={false} value={form.fastbootScript} onChange={event => setForm({ ...form, fastbootScript: event.target.value })} placeholder="留空表示这个槽位只能复位" />
        </label>
        <div className="actions span">
          <button className="primary" disabled={!!clash}>{editing === null ? '添加槽位' : `保存槽位 ${editing}`}</button>
          {editing !== null && <button type="button" onClick={reset}>取消</button>}
          {clash && <span className="warn">槽位 {number} 已存在{clash.kind === 'ha' ? '（属于 Home Assistant 控制器）' : '，点它的「编辑」修改'}</span>}
        </div>
      </form>
    </Section>
  )
}

// ---------- history ----------

function HistoryTab({ refreshKey }: { refreshKey: number }) {
  const [history, setHistory] = useState<{ actions: Action[], leases: Lease[], scans: Scan[] } | null>(null)
  const [board, setBoard] = useState('')
  const [limit, setLimit] = useState(40)
  useEffect(() => { void api.history().then(setHistory) }, [refreshKey])
  if (!history) return <p className="muted">加载中…</p>
  const boards = [...new Set(history.actions.map(action => action.board).filter((name): name is string => !!name))].sort()
  const actions = history.actions.filter(action => !board || action.board === board)
  return (
    <div className="stack narrow">
      <Section title="操作记录" extra={
        <select value={board} onChange={event => { setBoard(event.target.value); setLimit(40) }} aria-label="按板子筛选">
          <option value="">全部板子</option>
          {boards.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
      }>
        <ul className="log">
          {actions.slice(0, limit).map(action => (
            <li key={action.id} className={action.ok ? '' : 'failed'}>
              <time>{time(action.at)}</time>
              <span className="actor">{who(action.actor)}</span>
              <span className="what">
                <b>{ACTIONS[action.kind] ?? action.kind}</b>
                {action.board && <span className="tag">{action.board}</span>}
                {action.detail && <span className="muted detail">{shortenLinks(action.detail)}</span>}
                {!action.ok && <span className="warn detail">失败：{action.message}</span>}
              </span>
            </li>
          ))}
        </ul>
        {actions.length > limit && <button className="link" onClick={() => setLimit(limit + 80)}>显示更多（还有 {actions.length - limit} 条）</button>}
      </Section>
      <Section title="锁记录">
        <ul className="log">
          {history.leases.slice(0, 40).map(lease => (
            <li key={lease.id}>
              <time>{time(lease.startedAt)}</time>
              <span className="actor">{who(lease.holder)}</span>
              <span className="what">
                <span className="tag">{lease.board}</span>
                <span className="muted detail">{lease.purpose}</span>
                <span className={lease.status === 'stolen' ? 'warn detail' : 'detail'}>{LEASE[lease.status]}{lease.status !== 'held' ? ` · ${time(lease.endedAt)}` : ''}{lease.status === 'stolen' && lease.endReason ? ` · ${lease.endReason}` : ''}</span>
              </span>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="扫描记录">
        {history.scans.map(scan => (
          <details key={scan.id} className="scan-record">
            <summary><time>{time(scan.startedAt)}</time><span>{who(scan.holder)}</span><span className="muted">槽位 {scan.scope.join('、')}</span><Pill tone={scan.status === 'done' ? 'ok' : 'err'}>{STATUS[scan.status]}</Pill></summary>
            <ScanResult rows={scan.result} />
          </details>
        ))}
        {!history.scans.length && <p className="muted">还没有扫描过。</p>}
      </Section>
    </div>
  )
}

// ---------- a person is needed at a board ----------

/** Get the person's attention: a short tone, a flashing tab title, and a system notification where allowed. */
function alertPerson(board: string, message: string) {
  try {
    const audio = new AudioContext()
    const tone = audio.createOscillator(), gain = audio.createGain()
    tone.frequency.value = 880
    gain.gain.setValueAtTime(0.15, audio.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.6)
    tone.connect(gain).connect(audio.destination)
    tone.start()
    tone.stop(audio.currentTime + 0.6)
  } catch {}
  flashTitle(`【需要操作】${board}`)
  if ('Notification' in window && Notification.permission === 'granted') {
    const note = new Notification(`${board}：需要你操作`, { body: `${message}\n做完后点这里确认`, tag: `attention-${board}`, requireInteraction: true })
    note.onclick = () => { window.focus(); document.getElementById('attention')?.scrollIntoView({ behavior: 'smooth' }); note.close() }
  }
}

let titleTimer: number | undefined
function flashTitle(text: string) {
  const original = document.title.replace(/^【需要操作】.*? · /, '')
  window.clearInterval(titleTimer)
  let on = false, count = 0
  titleTimer = window.setInterval(() => {
    on = !on
    document.title = on ? `${text} · ${original}` : original
    if (++count > 40 || (document.hasFocus() && count > 6)) { window.clearInterval(titleTimer); document.title = original }
  }, 800)
}

/**
 * Boards waiting for a person (press RESET, hold BOOT, …), wherever the reset or boot was started: a panel that stays
 * until the board is done waiting, with the button that tells the lab the person did it.
 */
function AttentionPanel({ state, onRun }: { state: PageState, onRun: Run }) {
  const [later, setLater] = useState<Record<string, string>>({})
  const waiting = state.boards.filter(board => board.lab?.attention && later[board.name] !== board.lab.attention)
  const canNotify = 'Notification' in window && window.isSecureContext && Notification.permission === 'default'
  if (!waiting.length) return null
  return (
    <div className="attention-panel" id="attention" role="alertdialog" aria-label="需要人操作">
      {waiting.map(board => (
        <div key={board.name} className="attention-item">
          <div className="grow">
            <b>{board.name}</b>{board.lease && <span className="muted"> · {who(board.lease.holder)} 在用</span>}
            <p>{board.lab!.attention}</p>
          </div>
          <div className="actions">
            {board.lab!.canConfirm && <button className="primary" onClick={() => onRun(`已告诉实验室：${board.name} 做完了`, () => api.confirm(board.name))}>我已完成</button>}
            <button onClick={() => setLater({ ...later, [board.name]: board.lab!.attention! })}>稍后</button>
          </div>
        </div>
      ))}
      {canNotify && <button className="link" onClick={() => void Notification.requestPermission()}>开启系统通知（不在这个页面时也能看到）</button>}
    </div>
  )
}

// ---------- shell ----------

function useToasts() {
  const [toasts, setToasts] = useState<Array<{ id: number, text: string, error: boolean }>>([])
  const show = useCallback((text: string, error = false) => {
    const id = Date.now() + Math.random()
    setToasts(list => [...list.slice(-2), { id, text, error }])
    window.setTimeout(() => setToasts(list => list.filter(item => item.id !== id)), error ? 6000 : 3000)
  }, [])
  return { toasts, show }
}

function App() {
  const [state, setState] = useState<PageState | null>(null)
  const [tab, setTab] = useState<Tab>(() => (TABS.find(([key]) => `#${key}` === location.hash)?.[0]) ?? 'boards')
  const [prompt, setPrompt] = useState<Prompt | null>(null)
  const [busy, setBusy] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [connected, setConnected] = useState(true)
  const { toasts, show } = useToasts()
  const you = useRef('')
  const [consoleBoard, setConsoleBoard] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try { const next = await api.state(); you.current = next.you; setState(next); setConnected(true) } catch { setConnected(false) }
    setRefreshKey(key => key + 1)
  }, [])

  useEffect(() => {
    void refresh()
    const source = new EventSource('api/events')
    let timer: number | undefined
    const soon = () => { window.clearTimeout(timer); timer = window.setTimeout(refresh, 150) }
    source.addEventListener('changed', soon)
    // Views that show a lab's free ports listen for news of them.
    source.addEventListener('lab-ports', event => {
      const data = JSON.parse((event as MessageEvent).data) as { lab: string, host?: string, added?: string[], removed?: string[] }
      window.dispatchEvent(new CustomEvent('boardlab:lab-ports', { detail: data }))
      // A cable plugged into a lab host is news for whoever is setting up a board.
      if (data.host && data.added?.length) show(`${data.host} 新接上 ${data.added.join('、')}（实验室 ${data.lab} 空闲端口）`)
      else if (data.host && data.removed?.length) show(`${data.host} 拔掉了 ${data.removed.join('、')}`)
    })
    source.addEventListener('scan', soon)
    source.addEventListener('lease-stolen', event => {
      const data = JSON.parse((event as MessageEvent).data)
      if (data.from === you.current) show(`${data.board} 的锁被 ${who(data.by)} 抢走：${data.reason}`, true)
      soon()
    })
    source.addEventListener('attention', event => {
      const data = JSON.parse((event as MessageEvent).data) as { board: string, message: string | null }
      if (data.message) alertPerson(data.board, data.message)
      soon()
    })
    source.addEventListener('lease-granted', event => {
      const data = JSON.parse((event as MessageEvent).data)
      if (data.holder === you.current) show(`轮到你了：已拿到 ${data.board} 的锁`)
      soon()
    })
    source.onopen = () => setConnected(true)
    source.onerror = () => setConnected(false)
    const tick = window.setInterval(refresh, 30_000)
    return () => { source.close(); window.clearInterval(tick) }
  }, [refresh, show])

  useEffect(() => { history.replaceState(null, '', `#${tab}`) }, [tab])

  const run = useCallback<Run>(async (label, fn) => {
    setBusy(true)
    try { await fn(); show(label) } catch (error) { show((error as Error).message, true) }
    finally { setBusy(false); void refresh() }
  }, [refresh, show])

  const showError = useCallback((text: string) => show(text, true), [show])
  const closeConsole = useCallback(() => setConsoleBoard(null), [])
  const current = state?.boards.find(board => board.name === consoleBoard)
  const consoleOpen = !!current
  return (
    <div className="app">
      <header className="top">
        <div className="brand"><span className="logo" aria-hidden="true" /><h1>开发板管理平台</h1></div>
        <Tabs label="页面" className="nav" value={tab} onChange={setTab} items={TABS.filter(([key]) => key !== 'scan' || !state || state.slots.length > 0 || state.boards.some(board => !board.lab) || state.labs.some(lab => lab.enabled && lab.canDiscover)).map(([key, label]) => ({
          key, label: <>{label}{key === 'scan' && state?.proposals.length ? <span className="count">{state.proposals.length}</span> : null}</>,
        }))} />
        <button className="me" onClick={() => setPrompt({ kind: 'identity' })} title="修改我的名字" data-testid="identity">
          <span className="avatar">{(state ? who(state.you) : '?').slice(0, 1).toUpperCase()}</span><span>{state ? who(state.you) : ''}</span>
        </button>
      </header>
      {!connected && <p className="banner">与 boardd 的连接中断，正在重试…</p>}
      <main className={consoleOpen ? 'with-console' : ''}>
        <div className="view" key={tab}>
          {!state ? <p className="muted">加载中…</p>
            : tab === 'boards' ? <BoardsTab state={state} busy={busy} onPrompt={setPrompt} onRun={run} onConsole={setConsoleBoard} onTab={setTab} />
            : tab === 'scan' ? <ScanTab state={state} onPrompt={setPrompt} onRun={run} />
            : tab === 'settings' ? <SettingsTab state={state} onPrompt={setPrompt} onRun={run} onError={showError} />
            : <HistoryTab refreshKey={refreshKey} />}
        </div>
      </main>
      {state && current && <Console key={current.name} board={current} state={state} onClose={closeConsole} onError={showError} />}
      {state && <AttentionPanel state={state} onRun={run} />}
      {prompt && <PromptDialog prompt={prompt} onClose={() => setPrompt(null)} onRun={run} onIdentity={() => void refresh()} />}
      <div className="toasts" role="status">{toasts.map(toast => <div key={toast.id} className={`toast ${toast.error ? 'error' : ''}`}>{toast.text}</div>)}</div>
    </div>
  )
}

function PromptDialog({ prompt, onClose, onRun, onIdentity }: { prompt: Prompt, onClose: () => void, onRun: Run, onIdentity: () => void }) {
  const [text, setText] = useState(prompt.kind === 'identity' ? identity.get() : '')
  const [sdk, setSdk] = useState(prompt.kind === 'sdkboot' ? prompt.board.lab?.sdks[0] ?? '' : '')
  const [method, setMethod] = useState<'load' | 'download'>('load')
  const value = text.trim()
  const submit = async () => {
    onClose()
    switch (prompt.kind) {
      case 'lock': return onRun(`已拿到 ${prompt.board.name} 的锁`, () => api.lock(prompt.board.name, value))
      case 'queue': return onRun(`已排队 ${prompt.board.name}`, () => api.queue(prompt.board.name, value))
      case 'steal': return onRun(`已抢到 ${prompt.board.name} 的锁`, () => api.steal(prompt.board.name, value))
      case 'identity': identity.set(value); return onIdentity()
      case 'confirm': return onRun(`${prompt.title}：完成`, prompt.run)
      // The boot runs for minutes; the card shows its progress, and the result comes as a notice.
      case 'sdkboot': return onRun(`${prompt.board.name}：${method === 'download' ? '刷机' : '内存启动'} ${sdk} 完成`, () => api.bootSdk(prompt.board.name, sdk, method))
    }
  }
  const valid = prompt.kind === 'confirm' || (prompt.kind === 'sdkboot' ? !!sdk : false) || (prompt.kind === 'identity' ? value === '' || /^[A-Za-z0-9_.@-]{1,40}$/.test(value) : !!value)
  const board = 'board' in prompt ? prompt.board : null
  const title = { lock: `拿 ${board?.name} 的锁`, queue: `排队 ${board?.name}`, steal: `抢 ${board?.name} 的锁`, identity: '我是谁', sdkboot: `用 SDK 启动 ${board?.name}`, confirm: prompt.kind === 'confirm' ? prompt.title : '' }[prompt.kind]
  const action = prompt.kind === 'confirm' ? prompt.action : { lock: '拿锁', queue: '排队', steal: '抢锁', identity: '保存', sdkboot: method === 'download' ? '刷机' : '内存启动' }[prompt.kind]
  const danger = prompt.kind === 'steal' || (prompt.kind === 'confirm' && prompt.danger)
  return (
    <Dialog title={title} onClose={onClose} actions={<>
      <button onClick={onClose}>取消</button>
      <button className={danger ? 'danger solid' : 'primary'} disabled={!valid} onClick={() => void submit()}>{action}</button>
    </>}>
      <form onSubmit={event => { event.preventDefault(); if (valid) void submit() }} className="form">
        {prompt.kind === 'lock' && <>
          <p className="muted">锁没有时间限制，用完请放锁；有人排队时会自动交给排在第一位的人。</p>
          <label>用途<input autoFocus value={text} onChange={event => setText(event.target.value)} placeholder="例如：调试 U-Boot 网络" /></label>
        </>}
        {prompt.kind === 'queue' && <>
          <p>现在由 <b>{who(prompt.board.lease?.holder ?? '')}</b> 使用（{prompt.board.lease?.purpose}）{prompt.board.waiters.length ? `，前面还有 ${prompt.board.waiters.length} 人` : ''}。轮到你时会自动把锁交给你。</p>
          <label>用途<input autoFocus value={text} onChange={event => setText(event.target.value)} placeholder="例如：跑一遍启动回归" /></label>
        </>}
        {prompt.kind === 'steal' && <>
          <p>当前由 <b>{who(prompt.board.lease?.holder ?? '')}</b> 使用（{prompt.board.lease?.purpose}）。抢锁会记录下来，原使用者会收到通知；排队顺序不变。</p>
          <label>原因<input autoFocus value={text} onChange={event => setText(event.target.value)} placeholder="写明为什么要抢" /></label>
        </>}
        {prompt.kind === 'identity' && <>
          <p className="muted">几个人用同一个页面时，各自填自己的名字，排队和锁才分得清。留空则使用 boardd 所在机器的用户。</p>
          <label>名字<input autoFocus value={text} onChange={event => setText(event.target.value)} placeholder="字母、数字、. _ - @" /></label>
        </>}
        {prompt.kind === 'confirm' && <p>{prompt.body}</p>}
        {prompt.kind === 'sdkboot' && <>
          <p className="muted">板子所在的主机自己去构建服务器取这个 SDK 编好的产物，按 SDK 的启动流程进下载模式、加载或烧录；进度显示在卡片上。由人复位的板子会在卡片上提示你按 RESET。</p>
          <label>SDK<select value={sdk} onChange={event => setSdk(event.target.value)}>{prompt.board.lab?.sdks.map(item => <option key={item} value={item}>{item}</option>)}</select></label>
          <label>方式<select value={method} onChange={event => setMethod(event.target.value as 'load' | 'download')}>
            <option value="load">内存启动（fastboot 加载，不写板子）</option>
            <option value="download">刷机（烧录到板上存储）</option>
          </select></label>
        </>}
      </form>
    </Dialog>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
