/** Discover, history and settings. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, frontends, identity, type FilesUsage, type FrontendList, type History, type PageState } from '../../../src/ui/api.ts'
import { avatarFromFile, avatarOf, onAvatars, setAvatar } from '../avatars.ts'
import { actionTitle } from '../../../src/ui/format.ts'
import { ask, insecureHelp, onPrefs, permission, prefs, support, NOTE_TOPICS, type Topic } from '../../../src/ui/notify.ts'
import type { Board, LabSettings, Proposal } from 'boardlab-core/shared/types.ts'
import { age, Confirm, copyText, fmtAt, holder, Icon, model, slotOf, slotRefFor, upper, useUI, Who } from '../kit.tsx'
import { AddDevicePanel, DiscoverBoardDialog, DiscoverLabDialog } from '../discover.tsx'
import { sizeText } from '../flashmap.tsx'
import { ViewPanel, viewsFor } from '../render.tsx'
import { CONSOLE_THEMES, consoleTheme, rememberConsoleTheme } from '../../../src/ui/console-themes.ts'
import type { View } from '../../../src/ui/contract.ts'

export type Theme = 'system' | 'light' | 'dark'
const KIND: Record<Proposal['kind'], string> = { 'new-board': '新板子', 'replace-board': '换了板子', 'serial-moved': '串口换了', 'download-moved': '下载口换了', 'product-changed': '型号变了', 'slot-empty': '槽位空了' }
const held = (b: Board) => !!b.lease || !!b.lab?.heldBy

// ---------- discover ----------

function Proposals({ proposals }: { proposals: Proposal[] }) {
  const ui = useUI()
  const [names, setNames] = useState<Record<string, string>>({})
  const pending = proposals.filter(p => p.status === 'pending')
  if (!pending.length) return null
  const decide = (ids: string[], decision: 'apply' | 'reject') => void api.proposals(ids, decision, decision === 'apply' ? names : undefined).then(() => ui.toast(decision === 'apply' ? '登记了' : '忽略了'), e => ui.fail(decision === 'apply' ? '登记失败' : '忽略失败', e))
  return (
    <section className="panel">
      <h2>待确认<span className="sub small">{pending.length}</span><span className="acts"><button className="pill sm" onClick={() => decide(pending.map(p => p.id), 'reject')}>全部忽略</button><button className="pill sm dark" onClick={() => decide(pending.map(p => p.id), 'apply')}>全部登记</button></span></h2>
      <p className="lead">boardd 发现了这些变化，确认后才改登记。</p>
      {pending.map(p => (
        <div key={p.id} className="prow"><span className="tag info">{KIND[p.kind]}</span><span className="grow">{p.summary}</span>
          {(p.kind === 'new-board' || !!p.change.lab) && <input className="input" placeholder={p.change.name ? String(p.change.name) : '起个名字（可选）'} value={names[p.id] ?? ''} onChange={e => setNames({ ...names, [p.id]: e.target.value })} />}
          <button className="pill sm" onClick={() => decide([p.id], 'reject')}>忽略</button><button className="pill sm dark" onClick={() => decide([p.id], 'apply')}>登记</button></div>
      ))}
    </section>
  )
}

function LabPanel({ lab, state, open }: { lab: LabSettings, state: PageState, open: (board: string) => void }) {
  const ui = useUI()
  const boards = state.boards.filter(b => b.lab?.id === lab.id), running = !!lab.discovery?.running
  const fire = (label: string, promise: Promise<{ message?: string }>) => void promise.then(out => ui.toast(`${label}：开始了`, out?.message), e => ui.fail(`${label}失败`, e))
  const discoverAll = () => ui.layer(close => <DiscoverLabDialog lab={lab} close={close} />)
  const cancel = () => void api.cancelDiscovery(lab.id).then(out => ui.toast('取消发现', out.message), e => ui.fail('取消发现失败', e))
  return <>
    <section className="panel">
      <header className="lab-head">
        <div className="title"><Icon name="radar" /><h2>实验室 {lab.id}</h2><span className="sub small">{lab.kind}{lab.syncedAt ? ` · ${age(lab.syncedAt)}前同步` : ''}</span></div>
        <div className="acts">{lab.canDiscover && <button className="pill sm danger-o" disabled={running} onClick={discoverAll}><Icon name="search" />发现板子</button>}</div>
      </header>
      <p className="lead">找到的板子马上登记；没能自动登记的列在「待确认」。正在使用的板子不受影响。</p>
      {lab.discovery && <div className={`flag${running ? ' run' : ''}`}>{running ? <span className="spin" /> : <Icon name="clock" />}<div><b>{running ? '正在发现' : '上次发现'}</b><span>{lab.discovery.line} · {age(lab.discovery.at)}前</span></div>
        {running && <button className="pill sm" onClick={cancel}><Icon name="x" />取消发现</button>}</div>}
    </section>
    <div className="panels">{lab.hosts.map(host => <HostPanel key={host} lab={lab} host={host} state={state} boards={boards.filter(b => slotOf(b).host === host)} running={running} open={open} />)}</div>
  </>
}

function HostPanel({ lab, host, state, boards, running, open }: { lab: LabSettings, host: string, state: PageState, boards: Board[], running: boolean, open: (board: string) => void }) {
  const ui = useUI()
  const lockedHere = boards.filter(held)
  const fire = (label: string, promise: Promise<{ message?: string }>) => void promise.then(out => ui.toast(`${label}：开始了`, out?.message), e => ui.fail(`${label}失败`, e))
  const props = state.proposals.filter(p => p.status === 'pending' && String(p.change.host ?? '') === host)
  const slots = [...boards.map(b => ({ slot: slotOf(b).slot, b, p: null as Proposal | null })), ...props.map(p => ({ slot: String(p.change.slot ?? p.slot ?? '?'), b: null as Board | null, p }))]
    .sort((a, b) => a.slot.localeCompare(b.slot, 'en', { numeric: true }))
  const rebuild = () => ui.layer(close => <RebuildDialog host={host} boards={boards} close={close} onGo={() => fire(`重建 ${host}`, api.rebuildLab(lab.id, host))} />)
  const rediscover = () => ui.layer(close => <RediscoverDialog host={host} boards={boards} close={close} onGo={() => fire(`重新发现 ${host}`, api.rebuildLab(lab.id, host, true))} />)
  return (
    <section className="panel">
      <header className="lab-head">
        <div className="title"><Icon name="server" /><h2>{host}</h2><span className="sub small">{boards.filter(b => !b.lab?.empty).length} 块板子{lockedHere.length ? ` · ${lockedHere.length} 块有锁` : ''}</span></div>
        <div className="acts">
          {running && <button className="pill sm danger-o" onClick={() => void api.cancelDiscovery(lab.id).then(out => ui.toast('取消发现', out.message), error => ui.fail('取消发现失败', error))}><Icon name="x" />取消发现</button>}
          {lab.canRediscover && <button className="pill sm" disabled={running} title="保留在用的板子，只重做变动的" onClick={rediscover}><Icon name="radar" />重新发现</button>}
          {lab.canRebuild && <button className="pill sm danger-o" disabled={running || lockedHere.length > 0} title={lockedHere.length ? `${lockedHere.map(b => upper(b.name)).join('、')} 有锁` : '整台主机从头来过'} onClick={rebuild}><Icon name="rebuild" />重建</button>}
        </div>
      </header>
      <p className="lead">{lab.canRediscover ? '重新布线后：「重新发现」保留在用的板子，只重做变动的；「重建」整台主机从头来过。' : '重新布线后重建，按现在的接线重新发现这台主机上的板子。'}{lockedHere.length ? <> <Icon name="lock" /> {lockedHere.map(b => upper(b.name)).join('、')} 有锁{lab.canRebuild ? '，重建要等它们释放' : ''}。</> : null}</p>
      <div className="slot-list">{slots.map(({ slot, b, p }) => {
        if (p) return <div key={p.id} className="slot-row prop"><span className="sid">{slot}</span><span className="sname">新板子 · 待确认</span><span className="sstatus">{String(p.change.product ?? '')}</span><span className="sact" /></div>
        const m = model(b!, state.you)
        if (m.lock === 'empty') return <div key={b!.name} className="slot-row empty"><span className="sid">{slot}</span><span className="sname">空槽位</span><span className="sstatus">还没有登记板子</span><span className="sact">{lab.canDiscover && <button className="pill sm" onClick={() => ui.layer(close => <DiscoverBoardDialog lab={lab} host={host} slot={`${host}/${slot}`} close={close} />)}><Icon name="search" />发现这块板</button>}</span></div>
        return <button key={b!.name} className={`slot-row ${m.key}`} onClick={() => open(b!.name)}><span className="sid">{slot}</span><span className="sname" title={upper(b!.name)}>{upper(b!.name)}</span><span className="sstatus"><span className={`dot ${m.tone}`} /> {m.word}</span><span className="sact"><Icon name="chev" /></span></button>
      })}{!slots.length && <span className="sub small">这台主机上还没有槽位。</span>}</div>
    </section>
  )
}

function RediscoverDialog({ host, boards, close, onGo }: { host: string, boards: Board[], close: () => void, onGo: () => void }) {
  const inUse = boards.filter(held), gone = boards.filter(b => b.lab?.slotGone && !held(b))
  return <>
    <h2>重新发现 {host}</h2>
    <div className="lead">只重做变动的，别人在用的板子不受影响：
      <ul className="blist">
        <li>保留在用的板子：{inUse.length ? inUse.map(b => upper(b.name)).join('、') : '（没有）'}</li>
        <li>忘掉串口不见的板子：{gone.length ? gone.map(b => upper(b.name)).join('、') : '（没有）'}</li>
        <li>给新接上的串口建槽位，在空闲串口上找板子（可能复位没人用的板子）</li>
      </ul></div>
    <div className="foot"><button className="pill" onClick={close}>取消</button><button className="pill dark" onClick={() => { close(); onGo() }}>重新发现</button></div>
  </>
}

function RebuildDialog({ host, boards, close, onGo }: { host: string, boards: Board[], close: () => void, onGo: () => void }) {
  return <>
    <h2>重建 {host}</h2>
    <div className="lead">boardd 会<b>忘掉</b>这台主机上的板子和槽位，按现在的接线重新发现，可能复位没人用的板子：
      <ul className="blist">{boards.map(b => <li key={b.name}>{b.lab?.empty ? `空槽位 ${slotOf(b).slot}` : `${upper(b.name)} · ${slotOf(b).slot}`}</li>)}</ul>认出来的板子沿用原名。</div>
    <div className="foot"><button className="pill" onClick={close}>取消</button><button className="pill danger" onClick={() => { close(); onGo() }}>重建</button></div>
  </>
}

export function DiscoverPage({ state, open }: { state: PageState, open: (board: string) => void }) {
  const labs = state.labs.filter(l => l.enabled && l.canDiscover)
  // Every enabled lab is asked whether it can describe a board by hand; the panel shows nothing when none can.
  const canCompose = state.labs.filter(l => l.enabled)
  const scans = viewsFor(state, 'scan'), results = viewsFor(state, 'scan-result')
  return (
    <div className="page">
      <section className="hero"><h1>发现</h1><p>新接的板子、重新布线，以及扫不到的板子怎么登记。</p></section>
      <AddDevicePanel labs={canCompose} />
      <Proposals proposals={state.proposals} />
      {labs.map(lab => <LabPanel key={lab.id} lab={lab} state={state} open={open} />)}
      {(scans.length > 0 || results.length > 0) && <div className="panels">{[...scans, ...results].map(view => <ViewPanel key={view.id} view={view} />)}</div>}
      {!labs.length && !scans.length && !state.proposals.length && <div className="empty-state"><p>没有能发现板子的实验室或模块</p></div>}
    </div>
  )
}
export const canDiscover = (state: PageState) => state.labs.some(l => l.enabled && l.canDiscover) || viewsFor(state, 'scan').length > 0 || state.proposals.some(p => p.status === 'pending')

// ---------- history ----------

export function HistoryPage({ state, refreshKey, initialBoard }: { state: PageState, refreshKey: number, initialBoard: string }) {
  const [history, setHistory] = useState<History | null>(null)
  const [tab, setTab] = useState('actions')
  const [kind, setKind] = useState<'all' | 'mine' | 'fail'>('all')
  const [board, setBoard] = useState(initialBoard)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(120)
  const [open, setOpen] = useState<number | null>(null)
  useEffect(() => { void api.history().then(setHistory).catch(() => {}) }, [refreshKey])
  const boards = useMemo(() => [...new Set((history?.actions ?? []).map(a => a.board).filter((n): n is string => !!n))].sort(), [history])
  const q = query.trim().toLowerCase()
  const moduleViews = history ? viewsFor({ ...state, history }, 'history') : []
  // Repeats of the same failure by the same actor on the same board collapse into one row (×N).
  const rows = useMemo(() => {
    const list = (history?.actions ?? []).filter(a => a.kind !== 'lab-ports' && a.kind !== 'lab-sync')
      .filter(a => kind === 'mine' ? a.actor === state.you : kind === 'fail' ? !a.ok : true).filter(a => !board || a.board === board)
      .filter(a => !q || [a.actor, a.board, a.board && upper(a.board), a.board && slotRefFor(a.board, state.boards), a.kind, actionTitle(a), a.detail, a.message].join(' ').toLowerCase().includes(q))
    const out: Array<{ a: typeof list[number], n: number }> = []
    for (const a of list) { const last = out.at(-1); if (last && last.a.kind === a.kind && last.a.board === a.board && last.a.actor === a.actor && last.a.ok === a.ok && (last.a.message ?? '').slice(0, 60) === (a.message ?? '').slice(0, 60)) last.n++; else out.push({ a, n: 1 }) }
    return out
  }, [history, kind, board, q, state.you, state.boards])
  return (
    <div className="page">
      <section className="hero"><h1>历史</h1><p>谁、什么时候、对哪块板子做了什么。</p></section>
      <div className="bar">
        <div className="seg">{[['actions', '操作'], ['leases', '锁'], ...moduleViews.map(v => [v.id, v.title ?? v.id])].map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k!)}>{l}</button>)}</div>
        {tab === 'actions' && <><div className="seg">{([['all', '全部'], ['mine', '我的'], ['fail', '失败']] as const).map(([k, l]) => <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{l}</button>)}</div>
          <select className="select" style={{ width: 'auto', height: 34 }} value={board} onChange={e => setBoard(e.target.value)} aria-label="板子"><option value="">全部板子</option>{boards.map(n => <option key={n} value={n}>{slotRefFor(n, state.boards)}</option>)}</select></>}
        <label className="find"><Icon name="search" /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="人、板子、操作、消息" /></label>
      </div>
      {!history ? <div className="hist skeleton" aria-busy="true" aria-label="正在读历史">{[0, 1, 2, 3, 4].map(i => <div key={i} className="hrow sk"><span className="sk-1" /><span className="sk-2" /><span className="sk-3" /></div>)}</div>
        : tab === 'actions' ? <>
          <div className="hist">{rows.slice(0, limit).map(({ a, n }) => (
            <div key={a.id} className="hrow"><time>{fmtAt(a.at)}</time><div><Who id={a.actor} you={state.you} max={22} /></div>
              <div className="what">{!a.ok && <><span className="tag bad">失败</span> </>}<b>{actionTitle(a)}</b>{/* A history row leads with the slot, the way a person finds a board at the bench; the name it had is the tooltip. */}{a.board && <> <span className="bd" title={upper(a.board)}>{slotRefFor(a.board, state.boards)}</span></>}{a.detail ? ` · ${a.detail}` : ''}{n > 1 && <> <span className="tag">×{n}</span></>}
                {a.message && <div className={`m${open === a.id ? ' open' : ''}`} title="点开看全文" onClick={() => setOpen(open === a.id ? null : a.id)}>{a.message}</div>}</div></div>
          ))}{!rows.length && (history.actions.length ? <div className="empty-state"><p>没有符合这个筛选的记录</p><button className="pill sm" onClick={() => { setKind('all'); setBoard(''); setQuery('') }}>清掉筛选</button></div>
            : <div className="empty-state"><Icon name="doc" /><p>还没有操作。先拿一块空闲的板子试试。</p><button className="pill sm dark" onClick={() => { location.hash = '#/' }}>去看板子</button></div>)}</div>
          {rows.length > limit && <div className="more-row"><button className="pill sm" onClick={() => setLimit(limit + 200)}>显示更多（还有 {rows.length - limit} 条）</button></div>}
        </>
        : tab === 'leases' ? <div className="hist">{history.leases.filter(l => !q || [l.board, l.holder, l.purpose].join(' ').toLowerCase().includes(q)).slice(0, 200).map(l => (
          <div key={l.id} className="hrow"><time>{fmtAt(l.startedAt)}</time><div><Who id={l.holder} you={state.you} max={22} /></div>
            <div className="what"><span className={`tag ${l.status === 'held' ? 'info' : l.status === 'stolen' ? 'warn' : ''}`}>{{ held: '拿着', released: '已释放', stolen: '被抢' }[l.status]}</span> <span className="bd" title={upper(l.board)}>{slotRefFor(l.board, state.boards)}</span> · {l.purpose}
              <div className="m">{l.endedAt ? `${fmtAt(l.endedAt)} 结束${l.endReason ? ` · ${l.endReason}` : ''}` : `已用 ${age(l.startedAt)}`}</div></div></div>
        ))}</div>
        : <div className="panels">{moduleViews.filter(v => v.id === tab).map(v => <ViewPanel key={v.id} view={v} />)}</div>}
    </div>
  )
}

// ---------- settings ----------

function Seg<T extends string>({ value, options, onChange }: { value: T, options: Array<[T, string]>, onChange: (v: T) => void }) {
  return <div className="seg">{options.map(([v, l]) => <button key={v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>)}</div>
}

function Identity({ you, onSaved }: { you: string, onSaved: () => void }) {
  const ui = useUI()
  const [name, setName] = useState(identity.get())
  const mine = holder(you).name
  const [picture, setPicture] = useState(() => avatarOf(mine))
  useEffect(() => onAvatars(() => setPicture(avatarOf(holder(you).name))), [you])
  const pick = useRef<HTMLInputElement>(null)
  const choose = async (file: File | undefined) => {
    if (!file) return
    const made = await avatarFromFile(file)
    if (!made) return ui.fail('这张图读不了', '选一张图片（png、jpg、webp 都行）', true)
    setAvatar(holder(you).name, made); setPicture(made); ui.toast('换好了头像', '只存在这个浏览器里，不会上传')
  }
  const save = () => { if (name && !/^[A-Za-z0-9_.@-]{1,40}$/.test(name)) return ui.fail('名字不对', '只能用字母、数字和 . _ - @', true); identity.set(name.trim()); ui.toast(name.trim() ? `现在是 ${name.trim()}` : '用回 boardd 本机的用户'); onSaved() }
  return (
    <section className="panel"><h2><Icon name="user" />我是谁</h2>
      <div className="me-row">
        <button type="button" className="me-av" title="换头像" aria-label="换头像" onClick={() => pick.current?.click()}>
          {picture ? <img src={picture} alt="" /> : <span>{mine[0] ?? '?'}</span>}
          <i><Icon name="camera" /></i>
        </button>
        <input ref={pick} type="file" accept="image/*" hidden onChange={e => { void choose(e.target.files?.[0]); e.target.value = '' }} />
        <div className="me-txt">
          <p className="lead">锁和排队按名字区分。现在是 <Who id={you} you="" full />。</p>
          <p className="lead small">头像是你自己的一个记号，只留在这个浏览器里；不设就用名字的第一个字。几个人用同一个页面时，各自填自己的名字；留空用 boardd 所在机器的用户。</p>
        </div>
      </div>
      <div className="row-acts"><input className="input" style={{ maxWidth: 260 }} value={name} onChange={e => setName(e.target.value)} placeholder="字母、数字、. _ - @" onKeyDown={e => { if (e.key === 'Enter') save() }} /><button className="pill sm dark" onClick={save}>保存</button>
        {picture && <button className="pill sm" onClick={() => { setAvatar(holder(you).name, null); setPicture(null) }}>去掉头像</button>}</div>
    </section>
  )
}

function Appearance({ theme, onTheme }: { theme: Theme, onTheme: (t: Theme) => void }) {
  const [list, setList] = useState<FrontendList | null>(null)
  const [consoleColor, setConsoleColor] = useState(() => consoleTheme())
  useEffect(() => { void frontends.list().then(setList).catch(() => {}) }, [])
  return (
    <section className="panel"><h2>外观</h2>
      <p className="lead">主题跟随系统，或者固定一种。</p>
      <Seg value={theme} options={[['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']]} onChange={onTheme} />
      <p className="lead">串口配色：每套都有深色和浅色两版；串口、终端和日志会立刻换成你选的那套，连同它们周围的工具栏。</p>
      <div className="seg">{Object.entries(CONSOLE_THEMES).map(([name, scheme]) => <button key={name} className={consoleColor === name ? 'on' : ''} onClick={() => { setConsoleColor(name); rememberConsoleTheme(name) }}>{scheme.title}</button>)}</div>
      {list && list.frontends.length > 1 && <>
        <p className="lead">界面：boardd 给所有人提供的界面，换一个会刷新页面。</p>
        <div className="seg">{list.frontends.map(f => <button key={f.name} className={f.name === list.current ? 'on' : ''} onClick={() => f.name !== list.current && void frontends.choose(f.name)}>{f.title}{f.name === list.default ? <em>默认</em> : null}</button>)}</div>
      </>}
    </section>
  )
}

export function NotifyPrefs() {
  const ui = useUI()
  const [p, setP] = useState(prefs.get())
  const [granted, setGranted] = useState(permission())
  useEffect(() => onPrefs(setP), [])
  const can = support()
  const insecure = insecureHelp()
  return (
    <div className="prefs-grid">
      <div className="toggle"><span><b>系统通知</b><br /><span className="sub small">{!can.ok ? can.why : granted === 'granted' ? '已允许：页面在后台也会提醒' : '还没允许；没允许时只在页面里提醒'}</span></span>
        {can.ok && granted !== 'granted' && <button className="pill sm dark" onClick={async () => setGranted(await ask())}>允许</button>}</div>
      {insecure && <div className="hint-box"><b><Icon name="warn" />这个页面是 http，浏览器不给通知和剪贴板</b>
        <p>浏览器只在 https 或 localhost 的页面上放开系统通知和写剪贴板。这台 boardd 用的是 http，要把<b>这个地址</b>告诉浏览器，让它当成安全页面：</p>
        {insecure.firefox
          ? <ol>
            <li>地址栏打开 <code>about:config</code>，接受风险提示</li>
            <li>把 <code>security.insecure_origin_as_secure.allowlist</code> 设成 <code>{insecure.origin}</code></li>
            <li>重启浏览器，回到这个页面再点「允许」</li>
          </ol>
          : <ol>
            <li>地址栏打开 <code>{insecure.page}</code></li>
            <li>在 <code>Insecure origins treated as secure</code> 里填 <code>{insecure.origin}</code>，选 Enabled</li>
            <li>点右下角 <b>Relaunch</b> 重启浏览器，回到这个页面再点「允许」</li>
          </ol>}
        <button className="pill sm" onClick={() => void copyText(ui, insecure.origin, '复制了地址')}><Icon name="copy" />复制地址</button>
        <span className="sub small hint-line">{insecure.firefox
          ? '注：Firefox 用 about:config 里的这个设置；Chrome 和 Edge 用 chrome://flags（两个地址是同一套开关）。改了之后要重启浏览器。'
          : '注：Chrome 和 Edge 用同一个开关（chrome://flags 和 edge://flags 是同一套）；Firefox 在 about:config 里把 security.insecure_origin_as_secure.allowlist 设成这个地址。改了之后要重启浏览器。'}</span>
      </div>}
      {(Object.keys(NOTE_TOPICS) as Topic[]).map(t => <div key={t} className="toggle"><span>{NOTE_TOPICS[t]}</span><button className={`sw${p.enabled[t] ? ' on' : ''}`} aria-label={NOTE_TOPICS[t]} onClick={() => prefs.topic(t, !p.enabled[t])} /></div>)}
      <div className="sub small watched">关注的板子：{p.watched.length ? <span className="chips inline">{p.watched.map(n => <span key={n} className="chip">{upper(n)}<button aria-label="不再关注" onClick={() => prefs.watch(n, false)}><Icon name="x" /></button></span>)}</span> : '还没有。在板子卡片上点铃铛。'}</div>
    </div>
  )
}

function LabSettingsPanel({ lab }: { lab: LabSettings }) {
  const ui = useUI()
  const [form, setForm] = useState({ enabled: lab.enabled, url: lab.url ?? '', username: lab.username ?? '', password: '', jump: lab.jump ?? '', devices: lab.devices ?? '' })
  // The lab's own settings (its driver declares them): shown like the rest, saved by key.
  const own = Object.entries(lab.fields).filter(([, field]) => field?.custom).map(([key, field]) => [key, field!] as const)
  const [extra, setExtra] = useState<Record<string, string>>(() => ({ ...(lab.values ?? {}) }))
  const [saving, setSaving] = useState(false)
  const save = async () => {
    setSaving(true)
    try { const next = await api.configureLab({ id: lab.id, ...form, password: form.password || undefined, fields: own.length ? extra : undefined }); setForm({ ...form, password: '' }); next.verifyOk === false ? ui.fail('保存了，但连不上', next.verifyMessage ?? '') : ui.toast('保存了', next.verifyMessage ?? undefined) }
    catch (e) { ui.fail('保存失败', e) } finally { setSaving(false) }
  }
  const field = (key: 'url' | 'username' | 'password' | 'jump', type = 'text') => lab.fields[key] && (
    <label className="field" key={key}>{lab.fields[key]!.label}<input className="input" type={type} value={form[key]} onChange={e => setForm({ ...form, [key]: e.target.value })}
      placeholder={key === 'password' && lab.hasPassword ? '已保存，留空不改' : key === 'jump' ? lab.defaultJump ?? lab.fields.jump?.placeholder ?? undefined : lab.fields[key]!.placeholder ?? undefined} /></label>
  )
  return (
    <section className="panel">
      <h2><Icon name="server" />{lab.kind}<span className="sub small">{lab.verifiedAt && <><span className={`dot ${lab.verifyOk ? 'ok' : 'bad'}`} /> {lab.verifyMessage} · {age(lab.verifiedAt)}前</>}</span>
        <span className="acts">{lab.addedAs && <button className="pill sm danger-o" title="删掉这个实验室和它的板子；有人拿着锁时要先放锁" onClick={() => void api.removeLab(lab.id).then(() => ui.toast('删掉了', `实验室 ${lab.id}`), e => ui.fail('删不掉', e))}>删除</button>}
          <button className={`sw${form.enabled ? ' on' : ''}`} aria-label="使用这个实验室" onClick={() => setForm({ ...form, enabled: !form.enabled })} /></span></h2>
      <p className="lead">{lab.about}</p>
      <div className="form">{field('url')}{field('username')}{field('password', 'password')}{field('jump')}
        {own.map(([key, field]) => <label className="field" key={key}>{field.label}<input className="input" value={extra[key] ?? ''}
          onChange={e => setExtra({ ...extra, [key]: e.target.value })} placeholder={field.placeholder ?? undefined} /></label>)}
        <label className="field wide">只列这些板子<input className="input" value={form.devices} onChange={e => setForm({ ...form, devices: e.target.value })} placeholder="设备名或带 * 的模式，空格分开；留空列出全部" /></label>
        <div className="row-acts"><button className="pill sm dark" disabled={saving} onClick={() => void save()}>{saving && <span className="spin" />}保存并验证</button>
          <button className="pill sm" onClick={() => void api.testLab(lab.id).then(n => n.verifyOk ? ui.toast('连上了', n.verifyMessage ?? undefined) : ui.fail('连不上', n.verifyMessage ?? ''), e => ui.fail('验证失败', e))}>重新验证</button></div>
      </div>
    </section>
  )
}

/** Add another lab of a kind a module offers (a second nyaterm desktop, another boardctrl host): pick a kind, name it, off it goes. Its module sets it up in the same page as its own settings. */
function AddLabPanel({ labs }: { labs: LabSettings[] }) {
  const ui = useUI()
  const [kinds, setKinds] = useState<Array<{ kind: string, title: string, about: string }> | null>(null)
  const [kind, setKind] = useState('')
  const [id, setId] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { void api.labKinds().then(list => { setKinds(list); setKind(list[0]?.kind ?? '') }, e => ui.fail('读不到可添加的实验室种类', e)) }, [])
  const add = async () => {
    const name = id.trim()
    if (!name) return ui.fail('实验室要有名字', '用字母、数字、横线和下划线，比如 desk2')
    setBusy(true)
    try { await api.addLab(name, kind); setId(''); ui.toast('加上了', `实验室 ${name}：在上面填好它的设置再打开`) }
    catch (e) { ui.fail('加不上', e) } finally { setBusy(false) }
  }
  const chosen = kinds?.find(item => item.kind === kind)
  return (
    <section className="panel">
      <h2><Icon name="plus" />添加实验室</h2>
      <p className="lead">一台机器可以接多个实验室：再开一个 nyaterm 桌面、再接一台板卡主机，都从这里加。加好以后在上面那个实验室的设置里填地址并打开。</p>
      {!kinds ? <span className="spin" /> : !kinds.length ? <p className="sub small">没有哪个模块提供可以添加的实验室。</p> : (
        <div className="form">
          <label className="field"><span>种类</span>
            <select className="select" value={kind} onChange={e => setKind(e.target.value)}>
              {kinds.map(item => <option key={item.kind} value={item.kind}>{item.title || item.kind}</option>)}
            </select>
          </label>
          <label className="field"><span>名字</span>
            <input className="input" value={id} onChange={e => setId(e.target.value)} placeholder="例：desk2、lab-b" />
          </label>
          {chosen?.about && <p className="sub small">{chosen.about}</p>}
          {labs.length > 0 && <p className="sub small">现在有：{labs.map(lab => lab.id).join('、')}。</p>}
          <div className="row-acts"><button className="pill sm dark" disabled={busy || !kind} onClick={() => void add()}>{busy && <span className="spin" />}添加</button></div>
        </div>
      )}
    </section>
  )
}

/** boardd's file store: what it holds against its bound, and the disk under it. */
function FileStore() {
  const [usage, setUsage] = useState<FilesUsage | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { void api.filesUsage().then(setUsage, e => setError((e as Error).message)) }, [])
  return <section className="panel"><h2><Icon name="server" />文件仓库</h2>
    <p className="lead">网页和命令行传给 boardd 的文件（刷机包、启动镜像）。不用的留几天，总量超过上限时最久没用的先删。</p>
    {error ? <div className="mv-note warn">读不到：{error}</div> : !usage ? <span className="spin" /> : <UsageBar used={usage.used} max={usage.max} free={usage.free}
      parts={[`${usage.files} 个文件`, ...(usage.pending ? [`${sizeText(usage.pending)} 还在传`] : []), `不用的留 ${usage.keepDays} 天`]} />}
  </section>
}

/** How full a store is: what it holds against its bound, and what its disk has left. */
export function UsageBar({ used, max, free, parts = [] }: { used: number, max: number | null, free: number | null, parts?: string[] }) {
  const pct = max ? Math.min(100, Math.round(100 * used / max)) : null
  return <div className="usage">
    <div className="usage-top"><b>{sizeText(used)}</b>{max ? <span className="sub"> / 上限 {sizeText(max)}</span> : null}{free !== null && <span className="sub usage-free">磁盘还剩 {sizeText(free)}</span>}</div>
    {pct !== null && <div className={`usage-bar${pct >= 90 ? ' hot' : ''}`}><i style={{ width: `${pct}%` }} /></div>}
    {parts.length > 0 && <div className="sub small">{parts.join(' · ')}</div>}
  </div>
}

export function SettingsPage({ state, theme, onTheme, onIdentity, focus = '' }: { state: PageState, theme: Theme, onTheme: (t: Theme) => void, onIdentity: () => void, focus?: string }) {
  // One column of sections, and a list of them on the left that follows the scroll. Each module says where its
  // sections belong (a setup starts with its hosts, say), so this page names no module and no module's parts.
  //
  // What is here is what a *person's* settings are — who they are, how the page looks, how they are told, how this
  // boardlab is set up. A module with more than a setting to offer gives itself a page of its own instead (the market,
  // the notification bus, the console watchers): a shop and a log are not settings, and putting them here would make
  // this page the place everything accumulates in.
  const views = viewsFor(state, 'settings').map((view, index) => ({ view, index }))
    .sort((a, b) => (a.view.order ?? 100) - (b.view.order ?? 100) || a.index - b.index).map(item => item.view)
  const sections: Array<{ id: string, title: string, group: string, body: JSX.Element }> = [
    { id: 'me', title: '我是谁', group: '你', body: <Identity you={state.you} onSaved={onIdentity} /> },
    { id: 'look', title: '外观', group: '你', body: <Appearance theme={theme} onTheme={onTheme} /> },
    { id: 'notify', title: '浏览器通知', group: '你', body: <section className="panel"><h2><Icon name="bell" />浏览器通知</h2>
      <p className="lead">这个页面在系统里弹哪些提醒，以及关注哪些板子。收哪些事的推送、推到哪个渠道，在「通知」页里设（装了那个模块才有）：那是 boardd 的事，关掉页面也照推。</p>
      <NotifyPrefs /></section> },
    ...views.map(view => ({ id: `m-${view.id}`, title: view.title ?? view.id, group: view.id === 'version' ? '系统' : '实验室和模块', body: <ViewPanel view={view} /> })),
    ...state.labs.map(lab => ({ id: `lab-${lab.id}`, title: `实验室 ${lab.id}`, group: '实验室和模块', body: <LabSettingsPanel lab={lab} /> })),
    { id: 'add-lab', title: '添加实验室', group: '实验室和模块', body: <AddLabPanel labs={state.labs} /> },
    { id: 'files', title: '文件仓库', group: '系统', body: <FileStore /> },
    { id: 'firmware', title: '自带固件', group: '系统', body: <section className="panel"><h2><Icon name="dl" />固件</h2><p className="lead">boardd 能加载的固件（发行版自带的，或模块带来的），用的时候核对 sha256。</p>
      {state.firmware.length ? state.firmware.map(f => <div key={`${f.soc}/${f.purpose}`} className="fw"><b>{f.soc.toUpperCase()} · {f.purpose}</b><span className="sub">{f.note ?? '—'}</span><code title={f.sha256}>{f.sha256.slice(0, 12)}…</code></div>) : <p className="sub small">这个 boardlab 没有自带固件。</p>}</section> },
  ]
  const order = ['实验室和模块', '你', '系统']
  const groups = order.map(group => ({ group, items: sections.filter(item => item.group === group) })).filter(item => item.items.length)
  const [current, setCurrent] = useState(groups[0]?.items[0]?.id ?? 'me')
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return
    const seen = new IntersectionObserver(entries => {
      const top = entries.filter(entry => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0]
      if (top) setCurrent(top.target.id.replace(/^s-/, ''))
    }, { rootMargin: '-60px 0px -60% 0px' })
    for (const item of sections) { const el = document.getElementById(`s-${item.id}`); if (el) seen.observe(el) }
    return () => seen.disconnect()
  }, [sections.map(item => item.id).join()])
  // A jump is instant, not an animated scroll: the sections are a settings list, not a showcase, and a smooth scroll
  // across a long page takes a visible second or more before the person can read. The browser's own jump still respects
  // `scroll-margin-top` (the sticky bar), so no offset is computed here.
  const go = (id: string) => { document.getElementById(`s-${id}`)?.scrollIntoView?.({ behavior: 'instant' as ScrollBehavior, block: 'start' }); setCurrent(id) }
  // `#/settings/<section>`: a module view by its id (`<module>-<part>`) or a section's own id (notify).
  useEffect(() => {
    if (!focus) return
    const id = sections.some(item => item.id === `m-${focus}`) ? `m-${focus}` : focus
    const timer = window.setTimeout(() => go(id), 60)
    return () => window.clearTimeout(timer)
  }, [focus])
  return (
    <div className="page settings">
      <section className="hero"><h1>设置</h1><p>实验室和模块、你自己、这台 boardlab。</p></section>
      <div className="settings-grid">
        <nav className="settings-nav">{groups.map(({ group, items }) => (
          <div key={group}><div className="settings-group">{group}</div>
            {items.map(item => <button key={item.id} className={current === item.id ? 'on' : ''} onClick={() => go(item.id)}>{item.title}</button>)}</div>
        ))}</nav>
        <div className="settings-flow">{groups.map(({ group, items }) => (
          <div key={group} className="settings-section"><h3 className="settings-heading">{group}</h3>
            {items.map(item => <div key={item.id} id={`s-${item.id}`} className="settings-anchor">{item.body}</div>)}</div>
        ))}</div>
      </div>
    </div>
  )
}
