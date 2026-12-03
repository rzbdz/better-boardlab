/**
 * TroyMitchellDefault: the original boardlab page, by Troy Mitchell. Board cards with locks and a queue, the online
 * console, scanning, settings and history, with the modules' views (src/ui/contract.ts) drawn in its style. One of this
 * distribution's frontends: boardd serves the one each browser picked, and the settings page switches them.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { api, identity, isCancelled, type PageState } from '../../src/ui/api.ts'
import { oneLine, restoreWarning } from '../../src/ui/notify.ts'
import { openAsks, resolveAsk, type Ask } from '../../src/ui/asks.ts'
import { forgetBoard, lastBoard, visitBoard } from '../../src/ui/nav.ts'
import { CORE_EVENTS, events } from '../../src/ui/events.ts'
import type { ModuleUi } from '../../src/ui/contract.ts'
import type { BuildMethod } from 'boardlab-core/shared/types.ts'
import { marketUis } from '../../src/ui/market-ui.ts'
import { registerModuleUis, ViewPanel, viewsFor } from './render.tsx'
import { Dialog, TABS, Tabs, who, type Prompt, type Run, type Tab } from './kit.tsx'
import { alertPerson, AttentionPanel } from './views/attention.tsx'
import { ApiTab } from './views/api.tsx'
import { BoardsTab } from './views/boards.tsx'
import { Console } from './views/console.tsx'
import { HistoryTab } from './views/history.tsx'
import { RelayDialog } from './views/relay.tsx'
import { canScan, ScanTab } from './views/scan.tsx'
import { SettingsTab } from './views/settings.tsx'

/** The board this browser last had open: what the 板子 tab returns to from another tab (src/ui/nav.ts). */
const NAV_KEY = 'boardlab.troy.board'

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

/**
 * What an operation run from the page tells the person: its own message (or `label`) when it worked, boardd's reason as
 * an error when it failed, and boardd's words, not as an error, when it was cancelled (neither done nor failed).
 */
export async function outcome(label: string, fn: () => Promise<unknown>): Promise<{ text: string, error: boolean }> {
  try { const out = await fn(); return { text: typeof out === 'string' && out ? out : label, error: false } }
  catch (error) { return { text: (error as Error).message, error: !isCancelled(error) } }
}

/** One-click purposes for taking or queueing for a lock. */
const PURPOSES = ['临时调试', 'boardlab 调试', '临时开发任务']

function App() {
  const [state, setState] = useState<PageState | null>(null)
  const [tab, setTab] = useState<Tab>(() => {
    const hash = location.hash.replace(/^#/, '')
    return TABS.some(([key]) => key === hash) || hash.startsWith('p/') ? hash : 'boards'
  })
  const [prompt, setPrompt] = useState<Prompt | null>(null)
  const [busy, setBusy] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [connected, setConnected] = useState(true)
  const { toasts, show } = useToasts()
  const you = useRef('')
  const [consoleBoard, setConsoleBoard] = useState<string | null>(null)

  const last = useRef<PageState | null>(null)
  const refresh = useCallback(async () => {
    try {
      const next = await api.state(); you.current = next.you
      // An agent asks a person to plug, connect or press something: say it as it arrives.
      const asks = (next as unknown as { human?: { items: Array<{ id: number, title: string }> } }).human
      const asked = new Set(((last.current as unknown as { human?: { items: Array<{ id: number }> } } | null)?.human?.items ?? []).map(item => item.id))
      for (const item of asks?.items ?? []) if (!asked.has(item.id)) show(`人工请求：${item.title}（在「人工请求」页处理）`)
      last.current = next
      setState(next); setConnected(true)
    } catch { setConnected(false) }
    setRefreshKey(key => key + 1)
  }, [show])

  useEffect(() => {
    void refresh()
    // The stream keeps itself open (a proxy dropping it, boardd restarting): every event is heard here, and the state is
    // read again as soon as the stream is back, so a page left open comes back without being reloaded.
    let timer: number | undefined
    const soon = () => { window.clearTimeout(timer); timer = window.setTimeout(refresh, 150) }
    const parse = (data: unknown) => data as Record<string, string | undefined>
    const stop = events().listen({
      names: CORE_EVENTS,
      event: (name, data) => {
        if (name === 'changed' || name === 'scan') return soon()
        if (name === 'lab-ports') {
          const news = parse(data) as { lab?: string, host?: string, added?: string[], removed?: string[] }
          window.dispatchEvent(new CustomEvent('boardlab:lab-ports', { detail: news }))
          // A cable plugged into a lab host is news for whoever is setting up a board.
          if (news.host && news.added?.length) show(`${news.host} 新接上 ${news.added.join('、')}（实验室 ${news.lab} 空闲端口）`)
          else if (news.host && news.removed?.length) show(`${news.host} 拔掉了 ${news.removed.join('、')}`)
          return
        }
        if (name === 'lease-stolen') {
          const news = parse(data) as { board: string, from?: string, by: string, reason: string }
          if (news.from === you.current) show(`${news.board} 的锁被 ${who(news.by)} 抢走：${news.reason}`, true)
          return soon()
        }
        if (name === 'lease-granted') {
          const news = parse(data) as { board: string, holder?: string }
          if (news.holder === you.current) show(`轮到你了：已拿到 ${news.board} 的锁`)
          return soon()
        }
        if (name === 'sessions-stopped') {
          const gone = parse(data) as { board?: string, sessions?: string[] }
          if (gone.board && gone.sessions?.length) show(`释放了 ${gone.board}：实验室的租约还回去时结束了 ${gone.sessions.join('、')}`)
          return soon()
        }
        if (name === 'attention') {
          const news = parse(data) as { board: string, message?: string | null }
          if (news.message) alertPerson(news.board, news.message)
          return soon()
        }
        soon()
      },
      // A lost stream is not a lost boardd: read the state, and only a failed read shows the page as disconnected.
      lost: soon,
      // boardd answers again: the page is connected, and whatever changed while the stream was out is read now.
      back: () => { setConnected(true); soon() },
    })
    const tick = window.setInterval(refresh, 30_000)
    return () => { stop(); window.clearInterval(tick) }
  }, [refresh, show])

  useEffect(() => { history.replaceState(null, '', `#${tab}`) }, [tab])

  const run = useCallback<Run>(async (label, fn) => {
    setBusy(true)
    // A module's operation may say what it did; that message wins over the label.
    try { const told = await outcome(label, fn); show(told.text, told.error) }
    finally { setBusy(false); void refresh() }
  }, [refresh, show])

  const showError = useCallback((text: string) => show(text, true), [show])
  const closeConsole = useCallback(() => setConsoleBoard(null), [])
  // This frontend's board detail is its console: what the 板子 tab returns to from another tab (src/ui/nav.ts).
  useEffect(() => { if (consoleBoard) visitBoard(NAV_KEY, consoleBoard) }, [consoleBoard])
  // 板子 from another tab goes back to the board last looked at; on the boards tab (or its console) it goes to the overview.
  const onBoardsTab = () => {
    // A board's page here is the boards tab with its console open: the tab trades the overview and that board.
    if (tab !== 'boards') { setTab('boards'); openLastBoard(); return }
    if (consoleBoard) { setConsoleBoard(null); return }
    openLastBoard()
  }
  const openLastBoard = () => {
    const name = lastBoard(NAV_KEY)
    if (!name || !state?.boards.some(board => board.name === name)) { if (name) forgetBoard(NAV_KEY, name); return }
    setConsoleBoard(name)
  }
  const [answering, setAnswering] = useState<Set<number>>(() => new Set())
  const answerAsk = async (ask: Ask) => {
    setAnswering(was => new Set([...was, ask.id]))
    try { show((await resolveAsk(ask.id, 'done')).message) } catch (error) { show((error as Error).message, true) }
    finally { setAnswering(was => { const next = new Set(was); next.delete(ask.id); return next }); void refresh() }
  }
  const asks = openAsks(state)
  const current = state?.boards.find(board => board.name === consoleBoard)
  const consoleOpen = !!current
  return (
    <div className="app">
      <header className="top">
        <div className="brand"><span className="logo" aria-hidden="true" /><h1>开发板管理平台</h1></div>
        <Tabs label="页面" className="nav" value={tab} onChange={key => key === 'boards' ? onBoardsTab() : setTab(key)} items={[...TABS, ...(state ? viewsFor(state, 'page').map(view => [`p/${view.id}`, view.title ?? view.id] as [Tab, string]) : [])]
          .filter(([key]) => key !== 'scan' || !state || canScan({ state })).map(([key, label]) => ({
          key, label: <>{label}{key === 'scan' && state?.proposals.length ? <span className="count">{state.proposals.length}</span> : null}</>,
        }))} />
        <button className="me" onClick={() => setPrompt({ kind: 'identity' })} title="修改我的名字" data-testid="identity">
          <span className="avatar">{(state ? who(state.you) : '?').slice(0, 1).toUpperCase()}</span><span>{state ? who(state.you) : ''}</span>
        </button>
      </header>
      {!connected && <p className="banner">与 boardd 的连接中断，正在重试…</p>}
      {state && restoreWarning(state.restored) && <p className="banner" role="alert" data-testid="db-restored"><b>{restoreWarning(state.restored)!.title}</b>：{restoreWarning(state.restored)!.body}
        {' '}<button onClick={() => void api.acknowledgeRestore().then(() => refresh()).catch(() => {})}>知道了</button></p>}
      <main className={consoleOpen ? 'with-console' : ''}>
        <div className="view" key={tab}>
          {!state ? <p className="muted">加载中…</p>
            : tab === 'boards' ? <BoardsTab state={state} busy={busy} onPrompt={setPrompt} onRun={run} onConsole={setConsoleBoard} onTab={setTab} />
            : tab === 'scan' ? <ScanTab state={state} onPrompt={setPrompt} onRun={run} />
            : tab === 'settings' ? <SettingsTab state={state} onPrompt={setPrompt} onRun={run} />
            : tab === 'api' ? <ApiTab />
            : tab.startsWith('p/') ? (() => {
                const view = state ? viewsFor(state, 'page').find(item => `p/${item.id}` === tab) : undefined
                return view ? <ViewPanel view={view} onRun={run} onPrompt={setPrompt} /> : <HistoryTab refreshKey={refreshKey} state={state} />
              })()
            : <HistoryTab refreshKey={refreshKey} state={state} />}
        </div>
      </main>
      {state && current && <Console key={current.name} board={current} state={state} onClose={closeConsole} onError={showError} onSwitch={setConsoleBoard} />}
      {state && asks && asks.open > 0 && tab !== 'p/human' && <div className="attention-panel" role="alertdialog" aria-label="人工请求">
        {asks.items.slice(0, 2).map(ask => <div key={ask.id} className="attention-item">
          <div className="grow"><b>#{ask.id} {ask.title}</b>{ask.body && <p>{oneLine(ask.body)}</p>}</div>
          <div className="actions">
            <button className="primary" disabled={answering.has(ask.id)} onClick={() => void answerAsk(ask)}>我做好了</button>
            <button onClick={() => setTab('p/human')}>详情</button>
          </div>
        </div>)}
        {asks.open > 2 && <p className="muted">共 {asks.open} 件待处理，其余的到「人工请求」里看。</p>}
      </div>}
      {state && <AttentionPanel state={state} onRun={run} />}
      {prompt?.kind === 'relay' && <RelayDialog board={prompt.board} onClose={() => setPrompt(null)} onRun={run} />}
      {prompt && prompt.kind !== 'relay' && <PromptDialog prompt={prompt} onClose={() => setPrompt(null)} onRun={run} onIdentity={() => void refresh()} />}
      <div className="toasts" role="status">{toasts.map(toast => <div key={toast.id} className={`toast ${toast.error ? 'error' : ''}`}>{toast.text}</div>)}</div>
    </div>
  )
}

function PromptDialog({ prompt, onClose, onRun, onIdentity }: { prompt: Exclude<Prompt, { kind: 'relay' }>, onClose: () => void, onRun: Run, onIdentity: () => void }) {
  const [text, setText] = useState(prompt.kind === 'identity' ? identity.get() : '')
  const [sdk, setSdk] = useState(prompt.kind === 'sdkboot' ? prompt.board.lab?.sdks[0] ?? '' : '')
  // The ways the board's backend starts this SDK, as it reports them; a backend that reports none keeps the two.
  const [ways, setWays] = useState<BuildMethod[] | null>(null)
  const [method, setMethod] = useState('')
  useEffect(() => {
    if (prompt.kind !== 'sdkboot' || !sdk) return
    let live = true
    void api.bootMethods(prompt.board.name, sdk).then(got => {
      if (!live) return
      const list = got?.methods?.length ? got.methods : [{ id: 'load', title: '内存启动', ready: true }, { id: 'download', title: '刷机', ready: true }]
      setWays(list)
      if (!list.some(item => item.id === method && item.ready)) setMethod(list.find(item => item.ready)?.id ?? list[0]?.id ?? '')
    }).catch(() => { if (live) setWays([{ id: 'load', title: '内存启动', ready: true }, { id: 'download', title: '刷机', ready: true }]) })
    return () => { live = false }
  }, [prompt.kind === 'sdkboot' ? prompt.board.name : '', sdk])
  const [rename, setRename] = useState(false)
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
      // Reading the board takes a reset and a minute or two; the card shows when a person is needed.
      case 'refresh': return onRun(`${prompt.board.name}：已重新读取`, async () => { const result = await api.refresh(prompt.board.name, value ? { name: value } : { rename }); return result })
      case 'sdkboot': return onRun(`${prompt.board.name}：${ways?.find(item => item.id === method)?.title ?? '启动'} ${sdk} 完成`, () => api.bootSdk(prompt.board.name, sdk, method))
    }
  }
  const valid = prompt.kind === 'confirm' || (prompt.kind === 'sdkboot' ? !!sdk : false) || (prompt.kind === 'refresh' ? value === '' || /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(value) : false) || (prompt.kind === 'identity' ? value === '' || /^[A-Za-z0-9_.@-]{1,40}$/.test(value) : !!value)
  const board = 'board' in prompt ? prompt.board : null
  const title = { lock: `拿 ${board?.name} 的锁`, queue: `排队 ${board?.name}`, steal: `抢 ${board?.name} 的锁`, identity: '我是谁', sdkboot: `用 SDK 启动 ${board?.name}`, refresh: `重新读取 ${board?.name}`, confirm: prompt.kind === 'confirm' ? prompt.title : '' }[prompt.kind]
  const action = prompt.kind === 'confirm' ? prompt.action : { lock: '拿锁', queue: '排队', steal: '抢锁', identity: '保存', refresh: '重新读取', sdkboot: '开始' }[prompt.kind]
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
          <div className="quick">{PURPOSES.map(purpose => <button key={purpose} type="button" className={`chip ${text === purpose ? 'chip-on' : ''}`} onClick={() => setText(purpose)}>{purpose}</button>)}</div>
        </>}
        {prompt.kind === 'queue' && <>
          <p>现在由 <b>{who(prompt.board.lease?.holder ?? '')}</b> 使用（{prompt.board.lease?.purpose}）{prompt.board.waiters.length ? `，前面还有 ${prompt.board.waiters.length} 人` : ''}。轮到你时会自动把锁交给你。</p>
          <label>用途<input autoFocus value={text} onChange={event => setText(event.target.value)} placeholder="例如：跑一遍启动回归" /></label>
          <div className="quick">{PURPOSES.map(purpose => <button key={purpose} type="button" className={`chip ${text === purpose ? 'chip-on' : ''}`} onClick={() => setText(purpose)}>{purpose}</button>)}</div>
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
        {prompt.kind === 'refresh' && <>
          <p className="muted">槽位里换了块板子时用：板子复位进下载模式，重新读它的型号、SoC，下载线换了口也会跟上；锁、槽位和历史都留着，不用删了重加。</p>
          <label>新名字<input autoFocus value={text} onChange={event => setText(event.target.value)} placeholder="留空保持现在的名字" /></label>
          <label className="switch"><input type="checkbox" checked={rename} disabled={!!value} onChange={event => setRename(event.target.checked)} />按读到的型号改名</label>
        </>}
        {prompt.kind === 'sdkboot' && <>
          <p className="muted">板子所在的主机自己去构建服务器取这个 SDK 编好的产物，按 SDK 的启动流程进下载模式、加载或烧录；进度显示在卡片上。由人复位的板子会在卡片上提示你按 RESET。</p>
          <label>SDK<select value={sdk} onChange={event => setSdk(event.target.value)}>{prompt.board.lab?.sdks.map(item => <option key={item} value={item}>{item}</option>)}</select></label>
          <label>方式<select value={method} onChange={event => setMethod(event.target.value)}>
            {(ways ?? []).map(item => <option key={item.id} value={item.id} disabled={item.ready === false}>{item.title}{item.writes ? '（写存储）' : ''}{item.ready === false ? ` · ${item.why ?? '现在不能用'}` : ''}</option>)}
          </select></label>
        </>}
      </form>
    </Dialog>
  )
}

/** Start the page with the distribution's module UIs. */
export function mountPage(uis: ModuleUi[]) {
  registerModuleUis(uis)
  // Modules from a market bring their page parts at load; the page draws them with these once they are in.
  void marketUis().then(parts => { if (parts.length) registerModuleUis([...uis, ...parts.map(part => part.ui)]) })
  createRoot(document.getElementById('root')!).render(<App />)
}
