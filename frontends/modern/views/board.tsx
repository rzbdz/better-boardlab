/**
 * A board's page: the board and its controls on the left, the console on the right. The handle on the console's edge
 * (or F) gives the console the whole screen; Esc brings the side back. With the lock, R resets, D enters download
 * mode, B boots.
 */
import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { api, type PageState } from '../../../src/ui/api.ts'
import { clearConsole, reconnectConsole, savedConsoleHighlight, savedConsoleTime, searchConsole, SerialConsole, setConsoleHighlight, setConsoleTime, STATUS_TEXT, type ConsoleStatus } from '../../../src/ui/console.tsx'
import { consoleStatusText } from '../../../src/ui/console-session.ts'
import { actionTitle, lastRun, PURPOSES } from '../../../src/ui/format.ts'
import { prefs } from '../../../src/ui/notify.ts'
import type { Board, BoardChannels, BoardDetail, BuildMethod, SerialConfigResult, SerialConfigState } from 'boardlab-core/shared/types.ts'
import { canRediscover, useBoardActions, withSingleLock } from '../actions.tsx'
import { FlashDialog } from '../flash.tsx'
import { age, ArtIcon, clock, copyText, hhmm, holder, Icon, model, refreshNow, slotOf, Ticking, upper, useUI, where, Who, type Model } from '../kit.tsx'
import { ViewPanel, viewsFor } from '../render.tsx'
import { ModelPicker } from '../../../src/ui/model-picker.tsx'
import { usePicker } from '../../../src/ui/picker.ts'
import { LogPanel, type LogQuery } from './logs.tsx'
import { RunLogDialog, runOf } from '../runlog.tsx'
import { forgetLogCopy, prepareLog } from '../../../src/ui/logcache.ts'

const LAST_BOOT = 'boardlab.modern.lastBoot'
const lastBoot = (board: string): { sdk: string, method: string, title?: string, writes?: boolean } | null => { try { return JSON.parse(localStorage.getItem(LAST_BOOT) ?? '{}')[board] ?? null } catch { return null } }
const saveBoot = (board: string, value: { sdk: string, method: string, title?: string, writes?: boolean }) => { try { localStorage.setItem(LAST_BOOT, JSON.stringify({ ...JSON.parse(localStorage.getItem(LAST_BOOT) ?? '{}'), [board]: value })) } catch {} }

/** The ways a backend starts an SDK, and what a way offers: slow reads of the board's backend that do not change while
 *  the page lives, so one read per board and SDK, shared by the dialog and prefetched as the board's page shows. */
type BootOptions = { breaks: string[], variants: Array<{ id: string, title: string, about?: string | null }> }
const optionsCache = new Map<string, BootOptions>()
const optionsReads = new Map<string, Promise<BootOptions>>()
let optionsBoard = ''
const optionKey = (board: string, sdk: string, method?: string) => `${board}|${sdk}|${method ?? ''}`
const cachedOptions = (board: string, sdk: string, method?: string) => optionsBoard === board ? optionsCache.get(optionKey(board, sdk, method)) ?? null : null
function readOptions(board: string, sdk: string, method?: string): Promise<BootOptions> {
  if (optionsBoard !== board) { optionsBoard = board; optionsCache.clear(); optionsReads.clear() }
  const key = optionKey(board, sdk, method), cached = optionsCache.get(key)
  if (cached) return Promise.resolve(cached)
  const reading = optionsReads.get(key)
  if (reading) return reading
  const read = api.bootOptions(board, sdk, method).then(got => {
    const value = { breaks: got?.breaks ?? [], variants: got?.variants ?? [] }
    if (optionsBoard === board) optionsCache.set(key, value)
    return value
  })
  optionsReads.set(key, read)
  void read.finally(() => { if (optionsReads.get(key) === read) optionsReads.delete(key) }).catch(() => {})
  return read
}
/** The ways an SDK starts, read once per board and SDK (a backend that reports none gets the contract's two). */
const methodsCache = new Map<string, BuildMethod[]>()
const methodsReads = new Map<string, Promise<BuildMethod[]>>()
let methodsBoard = ''
const DEFAULT_WAYS: BuildMethod[] = [{ id: 'load', title: '内存启动', ready: true }, { id: 'download', title: '刷机', ready: true, writes: true }]
function readMethods(board: string, sdk: string): Promise<BuildMethod[]> {
  if (methodsBoard !== board) { methodsBoard = board; methodsCache.clear(); methodsReads.clear() }
  const cached = methodsCache.get(sdk)
  if (cached) return Promise.resolve(cached)
  const reading = methodsReads.get(sdk)
  if (reading) return reading
  const read = api.bootMethods(board, sdk).then(got => {
    const ways = got?.methods?.length ? got.methods : DEFAULT_WAYS
    if (methodsBoard === board) methodsCache.set(sdk, ways)
    return ways
  })
  methodsReads.set(sdk, read)
  void read.finally(() => { if (methodsReads.get(sdk) === read) methodsReads.delete(sdk) }).catch(() => {})
  return read
}

export function BoardPage({ state, name, full, setFull, watched }: { state: PageState, name: string, full: boolean, setFull: (full: boolean) => void, watched: string[] }) {
  const board = state.boards.find(b => b.name === name)
  const [tab, setTab] = useState<'tty' | 'log'>('tty')
  // A search the console handed to the log: the log opens on it.
  const [logQuery, setLogQuery] = useState<LogQuery | null>(null)
  const [status, setStatus] = useState<ConsoleStatus>('connecting')
  const [reason, setReason] = useState<string | null>(null)
  const [die, setDie] = useState<string | undefined>()
  // Whether each new line is drawn with the time it was read: a reader's choice, kept for this browser, off unless asked
  // for. Off is the board's own output, which is what a firmware's own screen (EDK2's shell, a boot menu) needs.
  const [clockOn, setClockOn] = useState(savedConsoleTime)
  // Whether each line's result words (error, warning, [  OK  ]) are coloured: the log page's tones on the console,
  // kept for this browser. On unless turned off.
  const [markOn, setMarkOn] = useState(savedConsoleHighlight)
  const ui = useUI()
  // The board's page opening reads the last day of its log into the browser (`logcache.ts`): the 日志 tab and a jump to
  // a boot then come from that copy instead of reading page after page, and the copy is let go when the page shows
  // another board (a later visit reads it again, which is how a log that changed meanwhile is read).
  const dieName = board?.chips.filter(c => c.online || board.lab).map(c => c.die).find(c => c === die) ?? board?.chips.filter(c => c.online || board.lab).map(c => c.die)[0]
  const boardName = board?.name
  useEffect(() => {
    if (!boardName) return
    // The session's cache outlives the page: coming back to the board (or switching tabs) draws from it at once.
    void prepareLog(boardName, dieName)
  }, [boardName, dieName])
  if (!board) return <div className="page"><section className="hero"><h1>没有这块板子</h1><p>可能被移除了。<a href="#/">回到板子</a></p></section></div>
  const m = model(board, state.you)
  const dies = board.chips.filter(c => c.online || board.lab).map(c => c.die), chosen = die && dies.includes(die) ? die : dies[0]
  const lab = board.lab ? state.labs.find(item => item.id === board.lab!.id) : null
  const serialDialog = (dieName?: string) => ui.layer(close => <SerialConfigDialog board={board} die={dieName} close={close} />)
  return (
    <div className={`detail${full ? ' full' : ''}`}>
      <aside className="side">{full ? <Rail board={board} m={m} /> : <Side key={board.name} state={state} board={board} m={m} watched={watched} openLogs={() => setTab('log')} />}</aside>
      <section className="con">
        {lab?.discovery?.running && <div className="flag run con-flag"><span className="spin" /><div><b>实验室正在发现板子</b><span>{lab.discovery.line}</span></div>
          <button className="pill sm" onClick={() => void api.cancelDiscovery(lab.id).then(out => ui.toast('取消发现', out.message), error => ui.fail('取消发现失败', error))}>取消发现</button></div>}
        <button className="handle" onClick={() => setFull(!full)} title={full ? '还原（F）' : '串口占满全屏（F）'} aria-label={full ? '还原' : '串口占满'}><Icon name={full ? 'chev' : 'back'} /></button>
        <div className="ctb">
          <button className={`tab${tab === 'tty' ? ' on' : ''}`} onClick={() => setTab('tty')}>串口</button>
          <button className={`tab${tab === 'log' ? ' on' : ''}`} onClick={() => setTab('log')}>日志</button>
          {full && <span className="cname">{upper(board.name)}</span>}
          <span className="gap" />
          <span className="st"><span className={`dot ${m.flags.gone || m.flags.offline || status === 'stopped' ? 'bad' : status === 'live' ? 'live' : status === 'retry' || status === 'closed' ? 'warn' : ''}`} />{m.flags.gone ? '串口离线' : m.flags.dropped && status !== 'live' ? `掉线 · ${consoleStatusText(status, reason, STATUS_TEXT)}` : consoleStatusText(status, reason, STATUS_TEXT)}</span>
          {tab === 'tty' && <button className="ib" title="在串口里搜索（Ctrl+F）" aria-label="搜索" onClick={() => searchConsole(board.name, chosen)}><Icon name="search" /></button>}
          {tab === 'tty' && <button className={`ib${clockOn ? ' on' : ''}`} aria-pressed={clockOn} title={clockOn ? '每行旁边是读到它的时间（画在边上，不改进板子发来的数据）' : '关掉了时间；打开会在每行旁边显示读到它的时间'} aria-label="时间戳" onClick={() => { const next = !clockOn; setClockOn(next); setConsoleTime(board.name, chosen, next) }}><Icon name="clock" /></button>}
          {tab === 'tty' && <button className={`ib${markOn ? ' on' : ''}`} aria-pressed={markOn} title={markOn ? '关键字高亮：error 标红、warning 标黄、OK / done 标绿（只画颜色，不改进板子发来的数据）' : '关掉了关键字高亮；打开会把 error、warning、OK 等结果词标色'} aria-label="关键字高亮" onClick={() => { const next = !markOn; setMarkOn(next); setConsoleHighlight(board.name, chosen, next) }}><Icon name="mark" /></button>}
          {tab === 'tty' && <button className="ib" title="清屏（保留连接）" aria-label="清屏" onClick={() => clearConsole(board.name, chosen)}>清屏</button>}
          {tab === 'tty' && status !== 'live' && <button className="ib" title="现在重连串口" aria-label="重连" onClick={() => reconnectConsole(board.name, chosen)}>重连</button>}
          {tab === 'tty' && <button className="ib" title="串口配置（波特率）" aria-label="串口配置" onClick={() => serialDialog(chosen)}><Icon name="gear" /></button>}
          {dies.length > 1 && <span className="seg2">{dies.map(d => <button key={d} className={d === chosen ? 'on' : ''} onClick={() => setDie(d)}>{d}</button>)}</span>}
          <button className="ib" title={full ? '还原' : '占满'} aria-label={full ? '还原' : '占满'} onClick={() => setFull(!full)}><Icon name={full ? 'shrink' : 'expand'} /></button>
        </div>
        {tab === 'log' ? <LogPanel board={board.name} die={chosen} query={logQuery} />
          : dies.length || board.lab ? <SerialConsole key={`${board.name}:${chosen ?? ''}`} board={board.name} die={chosen} onStatus={(next, why) => { setStatus(next); setReason(why) }} className="terminal" jumpClassName="jump" searchClassName="tsearch" bootsClassName="tboots"
              onSearchHistory={(grep, regex) => { setLogQuery({ grep, regex }); setTab('log') }} />
          : <div className="term-empty">这块板子没有在线的串口</div>}
        {/* The lock's own line, whatever tab is showing and whoever holds the lock: the page's floating buttons are laid
            along it (panel.tsx), so it must not come and go with the lock or the tab. An empty slot has no console to
            speak of, and no one to type on. */}
        {m.lock !== 'empty' && (dies.length || board.lab) && <ConsoleHint board={board} m={m} />}
      </section>
    </div>
  )
}

/**
 * Whether this console is yours: the lock's holder, someone else's, or nobody's — one line, always on the pane's bottom.
 * It changes its words when the lock changes hands and never leaves the page, so the row of floating buttons anchored on
 * it (panel.tsx) stays where it is, and a person reading a console always knows whose lock their keystrokes mix into.
 */
function ConsoleHint({ board, m }: { board: Board, m: Model }) {
  const act = useBoardActions(board)
  const text = m.mine ? `你拿着锁（${m.purpose ?? '没写目的'}）`
    : m.holder ? `${holder(m.holder).name} 拿着锁，你的输入会和他们的混在一起`
    : '没拿锁也能输入；长时间用请拿锁'
  return <div className="ro">
    {/* The words are the live region; the button is not (a control inside a live region is read out on every press). */}
    <span role="status" aria-live="polite"><Icon name={m.mine ? 'lock' : 'eye'} />{text}</span>
    {m.mine && <button className="pill sm" disabled={!!act.busy} onClick={act.unlock}><Icon name="unlock" />释放锁</button>}
  </div>
}

function Rail({ board, m }: { board: Board, m: Model }) {
  const act = useBoardActions(board)
  const locked = m.lock !== 'free' && m.lock !== 'mine' && !m.forced
  const off = locked || m.flags.gone || !!act.busy
  return <>
    <a className="pill icon" href="#/" title="回到板子" aria-label="回到板子"><Icon name="back" /></a>
    <span className={`dot ${m.tone}`} title={m.word} />
    <span className="rail-name">{upper(board.name)}</span>
    <button className="pill icon" title="复位（R）" aria-label="复位" disabled={off} onClick={act.reset}><Icon name="power" /></button>
    <button className="pill icon" title="下载模式（D）" aria-label="下载模式" disabled={off} onClick={act.download}><Icon name="zap" /></button>
  </>
}

/**
 * The board's name, which is also the way to another board: it looks like a field on hover (always on a touch screen),
 * and opens the boards to switch to, each with where it is and its state. The page keeps its tab across the switch.
 */
function BoardSwitch({ state, board }: { state: PageState, board: Board }) {
  // Yours first, then by host and slot, as on the boards page; an empty slot only when it is the one shown.
  const boards = state.boards.filter(b => !b.lab?.empty || b.name === board.name)
    .map(b => ({ b, m: model(b, state.you) }))
    .sort((x, y) => Number(y.m.mine) - Number(x.m.mine) || (x.b.slotRef ?? x.b.name).localeCompare(y.b.slotRef ?? y.b.name, 'en', { numeric: true }))
  const p = usePicker({
    items: boards, key: x => x.b.name, current: board.name,
    text: x => [x.b.name, upper(x.b.name), where(x.b), x.b.product, x.b.notes, x.m.word].join(' '),
    onPick: x => { location.hash = `#/board/${encodeURIComponent(x.b.name)}` },
  })
  return (
    <div className={`bswitch${p.open ? ' open' : ''}`} {...p.rootProps}>
      {/* The heading holds the button, not the other way round: a button's content is not read as a heading. */}
      <h1 className="bname">
        <span className="bswitch-t" {...p.triggerProps} title={`${upper(board.name)} · 换一块板子`} aria-label={`${upper(board.name)}，换一块板子`}>
          <ArtIcon board={board} className="bart big" />{upper(board.name)}<Icon name="chev" />
        </span>
      </h1>
      {p.open && <div className="pop">
        {p.filtering && <label className="find"><Icon name="search" /><input {...p.inputProps} placeholder="找板子" aria-label="找板子" /></label>}
        <ul {...p.listProps} aria-label="换一块板子">
          {p.shown.map((x, i) => (
            <li key={x.b.name} {...p.optionProps(x, i)}>
              <span className={`dot ${x.m.tone}`} />
              <span className="bs-name"><ArtIcon board={x.b} />{upper(x.b.name)}</span>
              {/* The lock state stays; the note is added beside it, in its own case, and a Latin one is not shouted. */}
              <span className="bs-sub" title={x.b.notes ?? undefined}>{where(x.b)} · {x.m.word}{x.b.notes ? <span className="bs-note"> · {x.b.notes}</span> : null}</span>
              {x.b.name === board.name && <Icon name="check" />}
            </li>
          ))}
          {!p.shown.length && <li className="bs-none">没有匹配的板子</li>}
        </ul>
      </div>}
    </div>
  )
}

function Side({ state, board, m, watched, openLogs }: { state: PageState, board: Board, m: Model, watched: string[], openLogs: () => void }) {
  const act = useBoardActions(board)
  const ui = useUI()
  const [detail, setDetail] = useState<BoardDetail | null>(null)
  const [menu, setMenu] = useState(false)
  useEffect(() => { void api.board(board.name).then(setDetail).catch(() => {}) }, [board.name, board.lease?.id, board.mode, board.lab?.progress])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, .xterm, [role=dialog]') || e.metaKey || e.ctrlKey || e.altKey || act.busy) return
      const k = e.key.toLowerCase()
      const canAct = m.lock === 'free' || m.own
      if (canAct && !m.flags.gone && k === 'r') act.reset()
      else if (canAct && !m.flags.gone && k === 'd') act.download()
      else if (canAct && !m.flags.gone && k === 'b') bootDialog()
      else if (canAct && !m.flags.gone && k === 'w' && canFlash) flashDialog()
      else if (k === 'l' && m.lock === 'free') act.lock()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  useEffect(() => { if (!menu) return; const off = () => setMenu(false); window.addEventListener('click', off); return () => window.removeEventListener('click', off) }, [menu])
  const watchedOn = watched.includes(board.name), last = lastBoot(board.name)
  // The dialog opens on this SDK, so read how it starts and what that way offers now: by the time a person opens it,
  // it is there.
  const sdks = board.lab?.sdks ?? []
  const bootSdk = last && sdks.includes(last.sdk) ? last.sdk : sdks[0] ?? ''
  useEffect(() => { if (bootSdk) void readMethods(board.name, bootSdk).then(list => readOptions(board.name, bootSdk, list.find(item => item.id === last?.method)?.id ?? list[0]?.id)).catch(() => {}) }, [board.name, bootSdk])
  const bootDialog = () => ui.layer(close => <BootDialog board={board} close={close} onStart={(sdk, method, brk, variant, way) => { saveBoot(board.name, { sdk, method, ...(way?.title ? { title: way.title } : {}), ...(way ? { writes: !!way.writes } : {}) }); void act.boot(sdk, method, brk, variant) }} />)
  // Flashing is its own action: an image of a market, a link, or an SDK's build, with what it would write shown first.
  const canFlash = !!board.lab?.canFlashPackage || sdks.length > 0
  const flashDialog = () => ui.layer(close => <FlashDialog board={board} boards={state.boards} close={close} onPackage={pkg => void act.flashPackage(pkg)}
    onSdk={async sdk => {
      // The way that writes the board is the backend's to name; a backend that names none has `download`.
      const ways = await readMethods(board.name, sdk)
      const method = ways.find(item => item.writes)?.id ?? 'download'
      saveBoot(board.name, { sdk, method })
      void act.boot(sdk, method)
    }} />, 'wide')
  const renameDialog = () => ui.layer(close => <RenameDialog board={board} close={close} />)
  const noteDialog = () => ui.layer(close => <NoteDialog board={board} close={close} />)
  const relay = () => ui.layer(close => <RelayDialog board={board} close={close} />, 'wide')
  const extra = viewsFor(state, 'board', { board: board.name })
  const lab = state.labs.find(l => l.id === board.lab?.id)
  // A busy board, or one someone else holds, cannot be renamed: say why on the disabled item.
  const canRename = (m.lock === 'free' || m.mine) && !m.flags.busy && !m.forced
  const renameWhy = canRename ? undefined
    : m.flags.busy ? `${board.name} 正在${m.flags.busy.label.replace(/中$/, '')}，等它完成`
    : m.holder ? `${holder(m.holder).name} 拿着锁，名字要由 TA 改；或者等它空闲`
    : '实验室主机上有人在直接操作，不能改名，等它空闲'

  const tiles: Array<[string, string, string, string, () => void, boolean]> = [
    ['reset', 'power', '复位', 'R', act.reset, true], ['download', 'zap', '下载模式', 'D', act.download, true], ['boot', 'rocket', '启动', 'B', bootDialog, true],
    ...(canFlash ? [['flash', 'flash', '刷机', 'W', flashDialog, true] as [string, string, string, string, () => void, boolean]] : []),
    ...(lab?.canRelay ? [['relay', 'plug', '继电器', '', relay, true] as [string, string, string, string, () => void, boolean]] : []),
    ['logs', 'dl', '日志', '', openLogs, false],
  ]
  const sub: Record<string, string> = { reset: '约 3 秒', download: '停在 boot ROM 等文件', boot: last?.title ? `上次：${last.sdk} · ${last.title}` : last ? `上次：${last.sdk}` : '从内存启动，或把产物写进存储', flash: board.lab?.canFlashPackage ? '镜像市场、链接或 SDK' : '用 SDK 的产物', relay: '电源、复位、BOOT 键', logs: '搜索、下载、wget' }

  return <>
    <div className="side-top"><a className="back" href="#/"><Icon name="back" />板子</a>
      <div className="menu" onClick={e => e.stopPropagation()}>
        <button className="pill sm icon" aria-label="更多" onClick={() => setMenu(!menu)}><Icon name="more" /></button>
        {menu && <div className="pop" onClick={() => setMenu(false)}>
          {board.lab?.canRefresh && <button disabled={!(m.own || m.lock === 'free')} title={m.own || m.lock === 'free' ? undefined : '锁在别人手里'} onClick={act.refresh}><Icon name="rebuild" />重新读取型号</button>}
          <button onClick={noteDialog}><Icon name="doc" />{board.notes ? '改备注…' : '加备注…'}</button>
          <button disabled={!canRename} title={renameWhy} onClick={renameDialog}><Icon name="doc" />给板子改名…</button>
          <button onClick={() => prefs.watch(board.name, !watchedOn)}><Icon name="bell" />{watchedOn ? '不再关注' : '空闲时通知我'}</button>
          <button onClick={() => void copyText(ui, `boardlab lock ${board.name} && boardlab console ${board.name}`, '复制了命令')}><Icon name="copy" />复制 boardlab 命令</button>
          {board.lease && !m.mine && <button className="danger" onClick={act.steal}><Icon name="warn" />抢锁…</button>}
          {lab?.canRemove && <><hr /><button className="danger" disabled={!!board.lease} title={board.lease ? '有人拿着锁时不能移除' : undefined} onClick={act.remove}><Icon name="x" />移除这块板子</button></>}
        </div>}
      </div>
    </div>
    <BoardSwitch state={state} board={board} />
    <div className="bwhere">{where(board)}{board.product ? ` · ${board.product}` : ''}</div>
    <NoteLine board={board} onEdit={noteDialog} />
    <Flags board={board} m={m} act={act} />
    <LockBox state={state} board={board} m={m} act={act} />
    {m.lock !== 'empty' && <>
      <div className="controls">{tiles.map(([key, icon, label, kbd, go, needsLock]) => {
        // A boot and a flash are separate runs on the board: the run's own kind says which tile started it, and both
        // wait for it. A boot the lab reports with no run here (started on the host) counts as a boot too.
        const starts = key === 'boot' || key === 'flash'
        const running = act.busy === 'boot' || act.busy === 'flash' ? act.busy : !act.busy && m.own && !!m.flags.booting ? 'boot' : null
        const locked = needsLock && !m.own && m.lock !== 'free', spinning = starts ? running === key : act.busy === key
        const off = locked || (needsLock && m.flags.gone) || (needsLock && !!act.busy && !(starts && running) && act.busy !== key) || (starts && (!!m.flags.booting || running !== null))
        return (
          <button key={key} className={`ctl${spinning ? ' busy' : ''}`} disabled={off || spinning} onClick={go}>
            <span className="ctl-ico"><Icon name={icon} />{spinning ? <i className="corner"><span className="spin" /></i> : locked ? <i className="corner"><Icon name="lock" /></i> : null}</span>
            <span className="ctl-txt"><span className="ctl-lbl"><b>{label}</b>{kbd && (m.own || m.lock === 'free') && <kbd>{kbd}</kbd>}</span><span>{spinning ? '进行中…' : locked ? '锁在别人手里' : sub[key]}</span></span>
          </button>
        )
      })}</div>
      {(m.own || m.lock === 'free') && last && !last.writes && sdks.includes(last.sdk) && !m.flags.booting && <button className="pill wide retry-boot" disabled={!!act.busy} onClick={() => void act.boot(last.sdk, last.method)}><Icon name="rebuild" />再来一次：{last.sdk}{last.title ? ` · ${last.title}` : ''}</button>}
    </>}
    {extra.map(view => <ViewPanel key={view.id} view={view} />)}
    <div className="sect">这块板子</div><Facts board={board} />
    <div className="sect">最近</div>
    {!detail?.actions.length ? <div className="sub small">还没有记录。</div> : <div>{detail.actions.slice(0, 6).map(a => (
      <div key={a.id} className="act"><time>{hhmm(a.at)}</time><div><Who id={a.actor} you={state.you} max={18} tag={false} /> <span>{actionTitle(a)}{a.detail ? ` · ${a.detail}` : ''}</span>{!a.ok && <> <span className="tag bad">失败</span></>}{runOf(a) && <button className="pill sm detail-btn" onClick={() => ui.layer(close => <RunLogDialog action={a} close={close} />, 'wide')}>详情</button>}{a.message && <div className="m" title={a.message}>{a.message}</div>}</div></div>
    ))}<a className="more" href={`#/history?board=${encodeURIComponent(board.name)}`}>全部历史<Icon name="chev" /></a></div>}
  </>
}

/** A running boot or flash's 详情: the run's complete log, live while it goes. */
function RunDetailButton({ board, run }: { board: Board, run: string }) {
  const ui = useUI()
  return <button className="pill sm" onClick={() => ui.layer(close => <RunLogDialog run={run} board={board.name} close={close} />, 'wide')}><Icon name="doc" />详情</button>
}

/**
 * Whatever boardd is doing to the board can be stopped when it says so (`busy.cancellable`), by the lock's holder or
 * a person stepping in on it for this operation (forced takeover), or by anyone while nobody holds the board (a lab's
 * search, a load whose lock was given back).
 */
export const canStop = (board: Board, m: Model) => !!m.flags.busy?.cancellable && (m.own || !board.lease)

function Flags({ board, m, act }: { board: Board, m: Model, act: ReturnType<typeof useBoardActions> }) {
  const ended = lastRun(board)
  return <>
    {ended && <div className={`flag ${ended.tone === 'bad' ? 'bad' : 'attn'} last-run`}><Icon name="warn" /><div><b>{ended.title}</b><span>{ended.text}</span></div></div>}
    {m.flags.attn && <div className="flag attn"><Icon name="hand" /><div><b>等人操作 · {where(board)}</b><span>{m.flags.attn}</span></div>{m.canConfirm && <button className="pill sm dark" disabled={act.has('confirm')} onClick={act.confirm}>{act.has('confirm') ? <span className="spin" /> : <Icon name="check" />}我操作好了</button>}</div>}
    {m.flags.gone && <div className="flag bad"><Icon name="warn" /><div><b>串口离线</b><span>{slotOf(board).host} 上找不到这块板子的串口。最近重新布线过的话，重新发现这台主机（在用的板子不受影响）。</span></div><button className="pill sm" onClick={canRediscover(board) ? act.rediscover : act.rebuild}><Icon name="rebuild" />{canRediscover(board) ? '重新发现' : '重建'}</button></div>}
    {m.flags.progress && <div className="flag run"><span className="spin" /><div><b>{m.flags.progress}</b>{m.flags.pct != null && <div className="bar2"><i style={{ width: `${m.flags.pct}%` }} /></div>}</div>
      {m.flags.busy?.id && (m.flags.busy.kind === 'boot' || m.flags.busy.kind === 'flash') && <RunDetailButton board={board} run={m.flags.busy.id} />}
      {canStop(board, m) && <button className="pill sm" disabled={act.has('cancel')} onClick={act.cancel}>{act.has('cancel') ? <span className="spin" /> : <Icon name="x" />}取消</button>}</div>}
    {m.flags.offline && <div className={`flag${m.flags.dropped ? ' bad' : ''}`}><Icon name={m.flags.dropped ? 'offline' : 'plug'} /><div><b>{m.flags.dropped ? '串口掉线' : '串口不在线'}</b><span>{m.flags.dropped ? `已经掉线 ${age(m.flags.offlineSince)}了。` : ''}板子可能没上电，或者串口线松了。{m.flags.dropped ? '不再自动重连；确认后点上面的「重连」。' : ''}</span></div></div>}
    {m.flags.error && <div className="flag bad"><Icon name="warn" /><div><b>锁和实验室对不上</b><span>{m.flags.error}</span></div></div>}
    {m.flags.lapsedAt && <div className="flag attn"><Icon name="warn" /><div><b>实验室的租约中途过期过</b><span>{new Date(m.flags.lapsedAt).toLocaleString()} 前后，boardd 不在这段时间里实验室的租约到期了，板子又被重新租下来。锁还是你的，但中途可能有别人直接用过这块板：之前跑出来的结果先别当真；放锁以后这条就不再提示。</span></div></div>}
    {m.flags.stale && <div className="flag attn"><Icon name="warn" /><div><b>实验室现在问不到</b><span>{m.flags.stale.message ?? '实验室没有回答最近一次列表'}{m.flags.stale.since ? `（上次读到它是 ${new Date(m.flags.stale.since).toLocaleString()}）` : ''}。串口在线、板子在不在这些是它上次说的，不是现在；启动、刷机这类操作要等它回答得上才会真的动板子。</span></div></div>}
  </>
}

function LockBox({ state, board, m, act }: { state: PageState, board: Board, m: Model, act: ReturnType<typeof useBoardActions> }) {
  const [purpose, setPurpose] = useState('')
  const waiters = board.waiters.length ? <div className="waiters"><div className="sub">{board.waiters.length} 人在排队</div>{board.waiters.map((w, i) => <div key={w.holder}><span className="n">{i + 1}</span><Who id={w.holder} you={state.you} max={20} /><span className="sub ell">{w.purpose}</span></div>)}</div> : null
  if (m.forced) return (
    <div className="tilebox dark"><div className="lbl"><span className="dot yours" />强制接管中</div>
      <div className="sub">你现在操作 {holder(m.holder ?? '').name} 用的这块板子，<b>只限一个动作</b>；做完自动交回，它的锁一直是它的。</div>
      <div className="acts"><button className="pill dark" disabled={!!act.busy} onClick={act.unlockNow}>{act.busy === 'unlock' ? <span className="spin" /> : <Icon name="unlock" />}现在交回（不必等动作做完）</button></div></div>
  )
  if (m.lock === 'mine') return (
    <div className="tilebox dark"><div className="lbl"><span className="dot yours" />你持有锁</div><div className="big"><Ticking fn={() => clock(m.since!)} /></div>
      <div className="sub">{m.purpose || '没写目的'} · {hhmm(m.since!)} 拿的</div>{waiters}
      <div className="acts"><button className="pill dark" disabled={!!act.busy} onClick={act.unlock}>{act.busy === 'unlock' ? <span className="spin" /> : <Icon name="unlock" />}{board.waiters[0] ? `释放，交给 ${holder(board.waiters[0].holder).name}` : '释放锁'}</button></div></div>
  )
  if (m.lock === 'busy' || m.lock === 'lab') return (
    <div className="tilebox"><div className="lbl"><span className="dot" />{m.lock === 'lab' ? '实验室主机上占着' : '使用中'}</div>
      {m.holder && <div className="holder"><Who id={m.holder} you={state.you} full /></div>}{m.purpose && <div className="purpose">{m.purpose}</div>}
      {m.lock === 'lab' && <div className="sub small">这个人在实验室主机上直接占着这块板子，占用的记录不在 boardd 里，也不经过 registry；boardd 只能读到一个名字。要他放手，或者在这里排队，等他放开后自动拿锁。</div>}
      {m.since && <div className="sub small">已用 <Ticking fn={() => age(m.since)} /> · {hhmm(m.since)} 起</div>}{waiters}
      <div className="acts">{m.lock === 'lab'
        ? (m.queued ? <button className="pill" onClick={act.unqueue}><Icon name="x" />不排了（第 {m.queued} 位）</button> : <button className="pill dark" onClick={act.queue}><Icon name="queue" />排队，等实验室放开</button>)
        : <>{m.queued ? <button className="pill" onClick={act.unqueue}><Icon name="x" />不排了（第 {m.queued} 位）</button> : <button className="pill dark" onClick={act.queue}><Icon name="queue" />排队</button>}
          <button className="pill ghost" onClick={act.steal}>抢锁…</button>
          <button className="pill danger" disabled={!!act.busy} title="临时人工操作一次：打断它正在做的动作，锁仍是它的" onClick={act.forceTake}><Icon name="warn" />强制解锁</button></>}</div></div>
  )
  if (m.lock === 'empty') return <div className="tilebox"><div className="lbl">{m.flags.busy ? <><span className="spin" />{m.flags.busy.label}</> : '空槽位'}</div>
    <p>{m.flags.busy ? <>{holder(m.flags.busy.by).name} {hhmm(m.flags.busy.since)} 开始{m.flags.busy.line ? <>：<span className="mono">{m.flags.busy.line}</span></> : '，等第一条进展'}</> : '这个槽位现在没有板子。插上板子后，让 boardd 在这个槽位上找一下。'}</p>
    <div className="acts"><button className="pill dark" disabled={!!act.busy} onClick={act.discoverSlot}>{act.busy === 'discover' ? <span className="spin" /> : <Icon name="radar" />}{act.busy === 'discover' ? '发现中…' : '发现这块板'}</button></div></div>
  return (
    <div className="tilebox"><div className="lbl"><span className="dot ok" />空闲</div><p>单步动作会自动拿锁，长期操作建议点击拿锁</p>
      <div className="chips">{PURPOSES.map(p => <button key={p} className={`chip${purpose === p ? ' on' : ''}`} onClick={() => setPurpose(p)}>{p}</button>)}</div>
      <input className="input" value={purpose} onChange={e => setPurpose(e.target.value)} placeholder="或者自己写一句" onKeyDown={e => { if (e.key === 'Enter' && purpose.trim()) void act.lockWith(purpose.trim()) }} />
      <div className="acts"><button className="pill dark" disabled={!purpose.trim() || !!act.busy} onClick={() => void act.lockWith(purpose.trim())}>{act.busy === 'lock' ? <span className="spin" /> : <Icon name="lock" />}拿锁</button></div></div>
  )
}

function Facts({ board }: { board: Board }) {
  const { host, slot } = slotOf(board), mb = board.lab?.mediaBoot
  // What a reset guarantees, not the lab's own way of getting there: the method is the backend's mechanism (it is in
  // the API state), while a reset only tries to boot the board's own system. Downloading leaves it in download mode.
  const after = !mb ? null : mb.method === 'reset' ? '从介质启动' : mb.available ? '尽力从板载介质启动（不保证进系统）' : `停在下载模式（${mb.why}）`
  const rows: Array<[string, ReactNode]> = [
    ['主机', host], ['槽位', slot.toUpperCase()], ['SoC', board.soc?.toUpperCase()], ['型号', <ModelPicker key={board.name} name={board.name} product={board.product} saved={() => void refreshNow().catch(() => {})} />],
    ['串口', board.chips.map(c => `${c.die}${c.serialPath ? ` ${c.serialPath}` : ''} · ${c.baud}${c.online ? '' : '（不在线）'}`).join('\n') || null],
    ['下载口', board.chips.map(c => c.downloadUsbPath).filter(Boolean).map(p => `usb:${p}`).join('、') || null],
    ['SDK', board.lab?.sdks?.join('、')], ['复位后', after], ['登记名', board.name],
  ]
  return <dl className="facts">{rows.filter(([, v]) => v).map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}</dl>
}

/**
 * What this board is being used for right now, written on the board itself: several slots often carry the same kind of
 * board, and a line here tells them apart without changing a name that everything else knows.
 */
function NoteLine({ board, onEdit }: { board: Board, onEdit: () => void }) {
  if (!board.notes) return <button className="noteline add" onClick={onEdit}><Icon name="doc" />加备注：这块板子在做什么</button>
  return <button className="noteline" onClick={onEdit} title="改备注">
    <Icon name="doc" /><span>{board.notes}</span>
  </button>
}

/**
 * A chip's serial configuration: the speed its backend reports, quick presets, and a custom speed. Applying takes the
 * board's lock for one operation; the backend verifies the new speed and rolls back on failure. The dialog stays open
 * so the result (switched, or failed and rolled back) is shown where the person is; the console stays mounted.
 */
function SerialConfigDialog({ board, die, close }: { board: Board, die?: string, close: () => void }) {
  const ui = useUI()
  const [config, setConfig] = useState<SerialConfigState | null>(null)
  const [chosen, setChosen] = useState<number | null>(null)
  const [custom, setCustom] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<SerialConfigResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void api.serialConfig(board.name, die).then(({ serial }) => {
      if (!live) return
      setConfig(serial); setChosen(serial.baud); setCustom(String(serial.baud))
    }).catch(err => { if (live) setError(err instanceof Error ? err.message : String(err)) })
    return () => { live = false }
  }, [board.name, die])
  const customNumber = Number(custom)
  const customValid = /^\d+$/.test(custom.trim()) && Number.isInteger(customNumber) && customNumber >= 50 && customNumber <= 10_000_000
  const wanted = custom.trim() !== '' && Number(custom) !== chosen ? (customValid ? customNumber : null) : chosen
  const apply = async () => {
    if (busy || wanted == null || !config?.supported || wanted === config.baud) return
    setBusy(true); setError(null); setResult(null)
    const locked = await withSingleLock(board, () => api.setSerialBaud(board.name, wanted, die))
    if (!locked.ok) {
      setBusy(false)
      setError(locked.refused ? '拿锁失败，请排队或等待' : (locked.error instanceof Error ? locked.error.message : String(locked.error)))
      return
    }
    const out = locked.value?.serial
    setBusy(false)
    setResult(out)
    if (out?.verified) {
      setConfig(prev => prev ? { ...prev, baud: out.baud } : prev)
      setChosen(out.baud); setCustom(String(out.baud))
      ui.toast('串口波特率已切换', out.message)
      await refreshNow().catch(() => {})
    } else {
      setConfig(prev => prev ? { ...prev, baud: out?.baud ?? prev.baud } : prev)
      ui.fail('串口波特率没有切换', out?.message ?? '切换失败')
      await refreshNow().catch(() => {})
    }
  }
  const presets = config?.presets ?? []
  return <form onSubmit={event => { event.preventDefault(); void apply() }}>
    <h2>串口配置</h2>
    <p className="lead"><b>{upper(board.name)}</b>{die ? ` · ${die}` : ''} · 修改这个串口的波特率；切换时会短暂停一下，串口日志和连接都保留。</p>
    {!config && !error ? <p className="sub">读取中…</p> : null}
    {error && <div className="mv-note warn">{error}</div>}
    {config && <>
      <label className="field">当前波特率<input className="input" readOnly value={config.baud} /></label>
      {!config.supported && <div className="mv-note warn">{config.reason ?? '这个串口不支持切换波特率'}</div>}
      {config.supported && <>
        <div className="field">常用波特率
          <div className="chips">
            {presets.map(value => <button type="button" key={value} className={`chip${(wanted === value) ? ' on' : ''}`} onClick={() => { setChosen(value); setCustom(String(value)) }}>{value}</button>)}
          </div>
        </div>
        <label className="field">自定义波特率
          <input className="input" inputMode="numeric" placeholder={`${config.min ?? 50} – ${config.max ?? 10_000_000}`} value={custom}
            onChange={event => { setCustom(event.target.value); setChosen(null) }} />
        </label>
        {!customValid && custom.trim() !== '' && <span className="sub small">请输入 50 到 10000000 之间的整数。</span>}
      </>}
      {result && <div className={`mv-note${result.verified ? '' : ' warn'}`}>{result.message}</div>}
      {result && !result.verified && result.rolledBack && <div className="sub small">已回滚到 {result.previous} baud，可以重试或检查后重新选择。</div>}
    </>}
    <div className="foot">
      <button type="button" className="pill" onClick={close}>取消</button>
      <button type="submit" className="pill dark" disabled={busy || !config?.supported || wanted == null || wanted === config.baud}>{busy ? <span className="spin" /> : <Icon name="check" />}{busy ? '切换中…' : '应用'}</button>
    </div>
  </form>
}

function NoteDialog({ board, close }: { board: Board, close: () => void }) {
  const ui = useUI()
  const [notes, setNotes] = useState(board.notes ?? '')
  const [busy, setBusy] = useState(false)
  const saved = (board.notes ?? '').trim(), wanted = notes.trim()
  const save = async (value: string | null) => {
    if (busy) return
    setBusy(true)
    try {
      await api.setNotes(board.name, value)
      close()
      ui.toast(value ? '备注记下了' : '备注清掉了', upper(board.name))
      await refreshNow().catch(() => {})
    } catch (error) { ui.fail('备注没存上', error); setBusy(false) }
  }
  return <form onSubmit={event => { event.preventDefault(); if (wanted !== saved) void save(wanted || null); else close() }}>
    <h2>备注</h2>
    <p className="lead"><b>{upper(board.name)}</b> · 写这块板子现在在做什么，比如「对照用的板子」「出问题的板子」。只给人看，不改名字。</p>
    <label className="field">这块板子<textarea className="textarea" rows={3} autoFocus placeholder="比如：对照用的板子" value={notes}
      onChange={event => setNotes(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) event.currentTarget.form?.requestSubmit() }} /></label>
    <div className="foot">
      {saved && <button type="button" className="pill danger-o" disabled={busy} onClick={() => void save(null)}>清除备注</button>}
      <span className="grow" />
      <button type="button" className="pill" onClick={close}>取消</button>
      <button className="pill dark" disabled={busy || wanted === saved}>{busy ? <span className="spin" /> : <Icon name="check" />}保存</button>
    </div>
  </form>
}

function RenameDialog({ board, close }: { board: Board, close: () => void }) {
  const ui = useUI()
  const [to, setTo] = useState(board.name)
  const [busy, setBusy] = useState(false)
  // The brief hint under the field: a lab board keeps its device name at the lab, and the name here is what a person sees.
  const prefix = board.lab ? `${board.lab.id}-` : ''
  const wanted = to.trim()
  const submit = async () => {
    if (!wanted || busy) return
    setBusy(true)
    // The lab renames its own device and console first; that can take a while (it is not a frozen page).
    const result = await withSingleLock(board, () => api.renameBoard(board.name, wanted), out => out?.board || wanted)
    if (!result.ok) { ui.fail(result.refused ? '拿锁失败，请排队或等待' : '改名失败', result.error); setBusy(false); return }
    const out = result.value
    close()
    ui.toast('改名好了', out?.message)
    const after = out?.board || wanted
    if (after !== board.name) location.hash = `#/board/${encodeURIComponent(after)}`
    await refreshNow().catch(() => {})
  }
  return <form onSubmit={event => { event.preventDefault(); void submit() }}>
    <h2>给板子改名</h2>
    <p className="lead"><b>{upper(board.name)}</b> · 板子的名字、串口名、锁、队列和历史会一起改，别人的页面也会跟着变。</p>
    <label className="field">新名字<input className="input" autoFocus value={to} onChange={event => setTo(event.target.value)} /></label>
    {prefix && <span className="sub small hint-line">改成什么就叫什么，不会自动加 {prefix} 前缀；实验室那边仍记它自己的名字。</span>}
    {busy && <span className="sub small hint-line">正在改名：实验室那边改好设备名和串口后，这里才跟着改，可能要等一会儿…</span>}
    <div className="foot"><button type="button" className="pill" disabled={busy} onClick={close}>取消</button>
      <button className="pill dark" disabled={busy || !wanted || wanted === board.name}>{busy ? <span className="spin" /> : <Icon name="check" />}{busy ? '改名中…' : '改名'}</button></div>
  </form>
}

function BootDialog({ board, close, onStart }: { board: Board, close: () => void, onStart: (sdk: string, method: string, brk?: string, variant?: string, way?: BuildMethod | null) => void }) {
  const sdks = board.lab?.sdks ?? [], last = lastBoot(board.name)
  const [sdk, setSdk] = useState(last?.sdk && sdks.includes(last.sdk) ? last.sdk : sdks[0] ?? '')
  // The ways this SDK starts, and what the chosen one offers; the page draws the backend's own ids and titles.
  const [methods, setMethods] = useState<BuildMethod[] | null>(() => sdk ? methodsCache.get(sdk) ?? null : null)
  const [method, setMethod] = useState(last?.method ?? '')
  const [options, setOptions] = useState<BootOptions | null>(() => sdk ? cachedOptions(board.name, sdk, methodsCache.get(sdk)?.find(item => item.id === last?.method)?.id) : null)
  const [brk, setBrk] = useState('')
  const [variant, setVariant] = useState('')
  useEffect(() => {
    setBrk(''); setVariant('')
    if (!sdk) { setMethods([]); return }
    let live = true
    setMethods(methodsCache.get(sdk) ?? null)
    void readMethods(board.name, sdk).then(list => {
      if (!live) return
      setMethods(list)
      // The way to start with: the last one used when this SDK has it and it is ready, else the first ready one.
      // Only loading ways: the one to start with is the last used when it is one of them, else the first ready.
      const loading = list.some(item => !item.writes) ? list.filter(item => !item.writes) : list
      if (!loading.some(item => item.id === method && item.ready)) setMethod(loading.find(item => item.ready)?.id ?? loading[0]?.id ?? '')
    }).catch(() => { if (live) setMethods(DEFAULT_WAYS) })
    return () => { live = false }
  }, [board.name, sdk])
  // Only ways that load into memory: writing the board is 刷机's own dialog. A backend whose every way writes shows them.
  const shown = methods && methods.some(item => !item.writes) ? methods.filter(item => !item.writes) : methods
  const way = shown?.find(item => item.id === method) ?? null
  useEffect(() => {
    if (!sdk || !method) { setOptions(null); return }
    let live = true
    setOptions(cachedOptions(board.name, sdk, method))
    void readOptions(board.name, sdk, method).then(got => { if (live) setOptions(got) }).catch(() => { if (live) setOptions({ breaks: [], variants: [] }) })
    return () => { live = false }
  }, [board.name, sdk, method])
  // The way's own title goes with the choice, so the board's page can say which way it last took without knowing it.
  const start = () => { close(); onStart(sdk, method, brk || undefined, variant || undefined, way) }
  const breaks = options?.breaks ?? null, variants = options?.variants ?? []
  return <>
    <h2>启动</h2><p className="lead"><b>{upper(board.name)}</b> · 用一个 SDK 编好的产物启动板子；用什么方式、能不能用、写不写存储，都由板子所在的实验室报告。</p>
    {sdks.length ? <label className="field">SDK<select className="select" value={sdk} onChange={e => setSdk(e.target.value)}>{sdks.map(s => <option key={s}>{s}</option>)}</select></label>
      : <div className="mv-note warn">这块板子没有登记可用的 SDK：先在它的登记里选好 SoC 或 SDK。</div>}
    {sdks.length > 0 && <label className="field">方式
      {shown === null ? <span className="sub small">读取中…</span> : <div className="chips" data-methods>
        {shown.map(item => <button key={item.id} className={`chip${method === item.id ? ' on' : ''}`} disabled={!item.ready}
          title={item.about ?? (item.ready ? item.title : item.why ?? undefined)}
          onClick={() => setMethod(item.id)}>{item.title}{item.writes ? '（写存储）' : ''}{item.ready ? '' : ' · 不可用'}</button>)}
      </div>}
      {way && !way.ready && way.why && <span className="sub small">{way.why}</span>}
    </label>}
    {variants.length > 0 && <label className="field">variant
      <div className="chips">
        <button className={`chip${variant === '' ? ' on' : ''}`} onClick={() => setVariant('')}>默认</button>
        {variants.map(item => <button key={item.id} className={`chip${variant === item.id ? ' on' : ''}`} title={item.about ?? undefined} onClick={() => setVariant(item.id)}>{item.title}</button>)}
      </div>
    </label>}
    {(breaks === null || breaks.length > 0) && <label className="field">停在哪
      {breaks === null ? <span className="sub small">读取中…</span> : <>
        <div className="chips">
          <button className={`chip${brk === '' ? ' on' : ''}`} onClick={() => setBrk('')}>完整启动</button>
          {breaks.map(name => <button key={name} className={`chip${brk === name ? ' on' : ''}`} onClick={() => setBrk(name)}>停在 {name}</button>)}
        </div>
        <span className="sub small">只启动到这一步，之后自己在串口里操作（调 U-Boot 或内核时用）。</span>
      </>}
    </label>}
    <div className="foot"><button className="pill" onClick={close}>取消</button><button className="pill dark" disabled={!sdk || !method || !!way && !way.ready} onClick={start}><Icon name="rocket" />开始</button></div>
  </>
}

const RELAY: Record<string, string> = { on: '通', off: '断', toggle: '切换', pulse: '断一下', press: '按住', release: '松开', click: '按一下' }
function RelayDialog({ board, close }: { board: Board, close: () => void }) {
  const ui = useUI()
  const [channels, setChannels] = useState<BoardChannels | null>(null)
  const [ms, setMs] = useState('300')
  const load = () => void api.channels(board.name).then(setChannels).catch(e => ui.fail('读不到继电器', e))
  useEffect(load, [board.name])
  const fire = (channel: string, action: string) => {
    const label = `${channel}：${RELAY[action] ?? action}`
    void withSingleLock(board, () => api.setChannel(board.name, channel, action, action === 'pulse' || action === 'click' ? Number(ms) || null : null))
      .then(result => {
        if (!result.ok) { ui.fail(result.refused ? '拿锁失败，请排队或等待' : `${label}失败`, result.error); return }
        ui.toast(label, (result.value as { message?: string } | undefined)?.message); load()
      })
  }
  return <>
    <h2>继电器</h2><p className="lead"><b>{upper(board.name)}</b> · 直接拨这块板子的电源和按键。</p>
    {!channels ? <p className="sub">读取中…</p> : !channels.supported || !channels.channels.length ? <div className="mv-note">这块板子没有可以拨的通道。</div>
      : <div className="mv-list">{channels.channels.map(c => (
        <div key={c.id}><div className="grow"><b style={{ textTransform: 'uppercase', letterSpacing: '.05em' }}>{c.label}</b> <span className="sub small">{c.kind}{c.state ? ` · ${c.state}` : ''}</span></div>
          <div className="chips">{c.actions.map(a => <button key={a} className="chip" onClick={() => fire(c.id, a)}>{RELAY[a] ?? a}</button>)}</div></div>
      ))}</div>}
    <label className="field">「断一下」「按一下」的时长（毫秒）<input className="input" inputMode="numeric" value={ms} onChange={e => setMs(e.target.value)} /></label>
    <div className="foot"><button className="pill" onClick={close}>关闭</button></div>
  </>
}
