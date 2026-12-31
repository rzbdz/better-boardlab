/** Home: a one-line summary, filters, and the boards as cards, by host (with every slot), or as a dense list. */
import { useState } from 'react'
import { api, type PageState } from '../../../src/ui/api.ts'
import type { View } from '../../../src/ui/contract.ts'
import { prefs } from '../../../src/ui/notify.ts'
import type { Board } from 'boardlab-core/shared/types.ts'
import { age, ArtIcon, CardArt, clock, holder, Icon, model, slotOf, Ticking, upper, useUI, Who, type Model } from '../kit.tsx'
import { canRediscover, useBoardActions } from '../actions.tsx'
import { viewsFor } from '../render.tsx'

/**
 * The settings steps a first-time person is walked through: every settings view that names its place, in that order.
 * `done` is the view's own answer and nothing else: a module that never says so is not done (its badge may be `warn` for
 * something set up but needing attention, or `ok` for something half done), and the contract forbids a frontend to
 * guess it from tone. Exported so the rule is tested on its own.
 */
export function settingSteps(views: View[], boards: boolean) {
  const settings: Array<{ id: string, title: string, about: string, href: string, done: boolean, optional?: boolean }> =
    views.filter(view => view.order !== undefined).sort((a, b) => a.order! - b.order!).map(view => ({
      id: view.id, title: view.title ?? view.id, about: view.summary ?? '', href: `#/settings/${view.id}`,
      done: view.done === true,
    }))
  return [
    ...settings,
    { id: 'discover', title: '发现板子', about: '在每台主机上按复位线、看串口，认出接着的板子；扫不到的在这里手工登记。', href: '#/discover', done: boards },
  ]
}

/**
 * A boardlab with no boards yet: what to set up, in order, each step a link to its place in settings, ticked off as
 * boardd's state shows it done. Only the steps whose modules are installed show.
 */
export function FirstSteps({ state }: { state: PageState }) {
  const views = new Map(viewsFor(state, 'settings').map(view => [view.id, view]))
  const boards = state.boards.some(b => !b.lab?.empty)
  // The settings steps are the module views a setup needs, in the order those views put themselves in: this page
  // learns no module's id or words. Whether a step is done is the view's own `done` — a badge can be warn for
  // something set up but needing attention, and only the module that reports it knows the difference.
  const steps = settingSteps([...views.values()], boards)
  const next = steps.find(step => !step.done && !step.optional)
  return (
    <section className="panel first-steps"><h2><Icon name="rocket" />开始</h2><p className="lead">还没有板子。按顺序设置好，之后都在这里用。</p>
      <ol className="steps">{steps.map((step, i) => (
        <li key={step.id} className={step.done ? 'done' : step === next ? 'next' : ''}>
          <span className="n">{step.done ? <Icon name="check" /> : i + 1}</span>
          <div><b>{step.title}{step.optional && <span className="sub">（可选）</span>}</b><span className="sub">{step.about}</span></div>
          <a className={`pill sm${step === next ? ' dark' : ''}`} href={step.href}>{step.done ? '看看' : '去设置'}</a>
        </li>
      ))}</ol>
    </section>
  )
}

type Filter = 'all' | 'free' | 'mine' | 'need'
type Layout = 'cards' | 'hosts' | 'list'
const LAYOUT_KEY = 'boardlab.modern.layout'

export function HomePage({ state, watched, open }: { state: PageState, watched: string[], open: (board: string) => void }) {
  const [filter, setFilter] = useState<Filter>('all')
  const [layout, setLayoutState] = useState<Layout>(() => { try { return (localStorage.getItem(LAYOUT_KEY) as Layout) || 'cards' } catch { return 'cards' } })
  const setLayout = (next: Layout) => { setLayoutState(next); try { localStorage.setItem(LAYOUT_KEY, next) } catch {} }
  const [query, setQuery] = useState('')
  const you = state.you
  const ms = new Map(state.boards.map(b => [b.name, model(b, you)]))
  const m = (b: Board) => ms.get(b.name)!
  // A free board is one a person can actually use now: a lost console or a lab that does not answer is not 空闲.
  const free = (x: Model) => x.lock === 'free' && !x.flags.gone && !x.flags.attn && !x.flags.offline && !x.flags.stale
  const FILTERS: Record<Filter, [string, (x: Model, b: Board) => boolean]> = {
    // Empty slots show under 全部 (to discover a board into) but are not counted as boards.
    all: ['全部', () => true],
    free: ['空闲', free],
    mine: ['我的', (x, b) => x.mine || b.waiters.some(w => w.holder === you) || watched.includes(b.name)],
    need: ['需要处理', x => !!x.flags.attn || x.flags.gone || x.flags.offline || !!x.flags.stale],
  }
  const q = query.trim().toLowerCase()
  const match = (b: Board) => !q || [b.name, upper(b.name), b.product, b.notes, b.slotRef, b.lease?.holder, b.lease?.purpose].join(' ').toLowerCase().includes(q)
  // Stable order: yours first, then by host and slot, so a card never jumps when its state changes.
  const order = (list: Board[]) => [...list].sort((a, b) => Number(m(b).mine) - Number(m(a).mine) || (a.slotRef ?? a.name).localeCompare(b.slotRef ?? b.name, 'en', { numeric: true }))
  const shown = order(state.boards.filter(b => (layout === 'hosts' || FILTERS[filter][1](m(b), b)) && match(b)))
  const real = state.boards.filter(b => !b.lab?.empty).map(m)
  const n = (f: (x: Model) => boolean) => real.filter(f).length

  return (
    <div className="page">
      <section className="hero"><h1>板子</h1>
        <p>{real.length} 块，<b>{n(free)} 块空闲</b>{n(x => x.mine) ? `，你在用 ${n(x => x.mine)} 块` : ''}
          {n(x => !!x.flags.attn) ? <>，<b className="warn-t">{n(x => !!x.flags.attn)} 块等人操作</b></> : null}{n(x => x.flags.dropped) ? <>，<b className="bad-t">{n(x => x.flags.dropped)} 块掉线</b></> : null}{n(x => x.flags.gone) ? `，${n(x => x.flags.gone)} 块串口离线` : ''}</p></section>
      {!real.length && <FirstSteps state={state} />}
      <div className="bar">
        {layout !== 'hosts' && <div className="seg">{(Object.keys(FILTERS) as Filter[]).map(k => <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{FILTERS[k][0]}<em>{state.boards.filter(b => m(b).lock !== 'empty' && FILTERS[k][1](m(b), b)).length}</em></button>)}</div>}
        <div className="seg" aria-label="排列">{([['cards', 'grid', '卡片'], ['hosts', 'server', '按主机'], ['list', 'queue', '列表']] as const).map(([k, ic, l]) => <button key={k} className={layout === k ? 'on' : ''} onClick={() => setLayout(k)}><Icon name={ic} />{l}</button>)}</div>
        <label className="find"><Icon name="search" /><input id="board-search" value={query} onChange={e => setQuery(e.target.value)} placeholder="板子、主机、持有人、目的"
          onKeyDown={e => { if (e.key === 'Enter' && shown.length === 1) open(shown[0]!.name) }} /><kbd>/</kbd></label>
      </div>
      {!shown.length ? <div className="empty-state"><Icon name="search" /><p>没有符合的板子</p><button className="pill sm" onClick={() => { setFilter('all'); setQuery('') }}>看全部</button></div>
        : layout === 'hosts' ? <Lanes state={state} boards={shown} m={m} watched={watched} open={open} />
        : layout === 'list' ? <div className="list">{shown.map(b => <Row key={b.name} board={b} m={m(b)} you={you} watched={watched} open={open} />)}</div>
        : <div className="wall">{shown.map(b => <Card key={b.name} board={b} m={m(b)} you={you} watched={watched} open={open} />)}</div>}
    </div>
  )
}

function Actions({ board, m, watched, open }: { board: Board, m: Model, watched: string[], open: (board: string) => void }) {
  const act = useBoardActions(board)
  const ui = useUI()
  const on = watched.includes(board.name)
  const look = (icon = 'eye', title = '看串口') => <button className="pill icon" title={title} aria-label={title} onClick={() => open(board.name)}><Icon name={icon} /></button>
  const watch = <button className={`pill icon${on ? ' on' : ''}`} title={on ? '不再关注' : '空闲时通知我'} aria-label={on ? '不再关注' : '关注'} onClick={() => { prefs.watch(board.name, !on); ui.toast(on ? `不再关注 ${upper(board.name)}` : `关注了 ${upper(board.name)}`, on ? '' : '它空出来时通知你') }}><Icon name="bell" /></button>
  const confirm = m.flags.attn && m.canConfirm ? <button className="pill dark" disabled={act.has('confirm')} onClick={act.confirm}><Icon name="check" />我操作好了</button> : null
  // A slot with nothing in it is the discover page's business: home only points there (a scan changes the inventory,
  // and this page does not).
  if (m.lock === 'empty') return <a className="pill" href="#/discover"><Icon name="radar" />去发现</a>
  // A console that is gone > 5 min is 掉线: the page no longer retries it by itself, so the card offers 重连 by hand.
  if (m.flags.dropped) return <><button className="pill dark" title="打开串口并重连" onClick={() => open(board.name)}><Icon name="offline" />重连</button><span className="sp" />{look()}</>
  if (m.lock === 'mine') return <>{confirm ?? <button className="pill dark" disabled={!!act.busy} onClick={act.unlock}>{act.busy === 'unlock' && <span className="spin" />}释放</button>}<span className="sp" />
    {!m.flags.gone && <button className="pill icon" title="复位" aria-label="复位" disabled={!!act.busy} onClick={act.reset}>{act.busy === 'reset' ? <span className="spin" /> : <Icon name="power" />}</button>}{look('term', '串口')}</>
  if (m.flags.gone) return <><a className="pill" href="#/discover" title={`${slotOf(board).host} 需要重新发现或重建`}><Icon name="rebuild" />去发现修复 {slotOf(board).host}</a><span className="sp" />{look()}</>
  if (m.lock === 'free') return <>{confirm ?? <button className="pill dark" onClick={act.lock}><Icon name="lock" />拿锁</button>}<span className="sp" />{watch}{look()}</>
  const queue = m.queued
    ? <span className="queued">排队第 {m.queued} 位<button title="不排了" aria-label="不排了" onClick={act.unqueue}><Icon name="x" /></button></span>
    : m.lock === 'busy' ? <button className="pill" onClick={act.queue}><Icon name="queue" />排队</button> : null
  return <>{confirm ?? queue}<span className="sp" />{watch}{look()}</>
}

function lines(board: Board, m: Model, you: string): [JSX.Element | null, JSX.Element | null] {
  const holderLine = m.holder ? <><Who id={m.holder} you={you} max={16} tag={!m.mine} />{m.since ? <><span>·</span><span className={m.mine ? 'mono' : ''}><Ticking fn={() => m.mine ? clock(m.since!) : age(m.since)} /></span></> : <span>· 实验室自己在用</span>}</> : null
  if (m.lock === 'empty') return [<span>没有板子</span>, <span>插上板子后发现一下</span>]
  // What the board is for right now (`boardlab note`), when nothing more urgent is on it: it is how two slots with the
  // same kind of board tell each other apart.
  const note = board.notes ? <span className="ln-note" title={board.notes}><Icon name="doc" />{board.notes}</span> : null
  const first = m.flags.attn ? <span className="ell" title={m.flags.attn}>{m.flags.attn}</span>
    : m.flags.gone ? <span>串口不见了，可能重新布线了</span>
    : m.flags.dropped ? <span>掉线 {age(m.flags.offlineSince)}了，点「重连」再试</span>
    : m.flags.offline ? <span>串口不在线，板子可能没上电或串口线松了</span>
    : m.flags.stale ? <span>实验室现在问不到，最后读到是 {age(board.lastSeenAt)}前</span>
    : holderLine ?? <span className="ell">{board.lab?.sdks?.slice(0, 3).join(' · ') || board.product || '—'}</span>
  const lost = m.flags.dropped ? <span>板子可能没上电或串口线松了；点「重连」再试</span>
    : m.flags.offline ? <span>板子可能没上电或串口线松了</span>
    : m.flags.stale ? <span>实验室现在问不到，等主机回答</span> : null
  const second = m.flags.attn || m.flags.gone ? (holderLine ?? <span>点击动作会自动取放锁</span>)
    : lost ?? (m.flags.progress ? <span className="ell">{m.flags.progress}</span>
    // A board in use shows what it is being used for and, after it, what it is: the note is how same-model slots
    // tell apart, so it is not dropped just because someone has the lock.
    : m.purpose ? <><span className="ell" title={m.purpose}>{m.purpose}</span>{board.waiters.length ? <><span>·</span><span className="no-shrink">{board.waiters.length} 人排队</span></> : null}{note && <>{' '}{note}</>}</>
    : note ?? (m.lock === 'free' ? <span>点击动作会自动取放锁</span> : null))
  return [first, second]
}

/** The holder of a card as a strong line: a 20px avatar, the name at 13px and the kind as a chip — legible at a glance. */
function holderLine(m: Model, you: string) {
  return m.holder ? <><Who id={m.holder} you={you} max={14} tag /><span className="ln-dot">·</span><span className="mono">{m.since ? age(m.since) : ''}</span></> : null
}

function Card({ board, m, you, watched, open }: { board: Board, m: Model, you: string, watched: string[], open: (board: string) => void }) {
  const { lab, host, slot } = slotOf(board), [l1, l2] = lines(board, m, you)
  const name = m.lock === 'empty' ? `${host} / ${slot}`.toUpperCase() : upper(board.name)
  const product = board.product && !name.includes(board.product.toUpperCase().replace(/_/g, '-')) ? ` · ${board.product}` : ''
  // Two labs may each have a host called the same (`nyaterm`): the lab is named too when it is not already the host.
  const place = lab !== 'local' && lab !== host ? `${lab} · ${host} · ${slot}` : `${host} · ${slot}`
  // A board an agent holds wears that agent's colour, so who is on it reads at a glance.
  const by = m.holder && m.key === 'busy' ? holder(m.holder) : null
  return (
    <article className={`card ${m.key}${m.mine ? ' is-mine' : ''}${by?.agent ? ' by-agent' : ''}${m.flags.dropped ? ' dropped' : ''}`} style={by?.agent ? { ['--ag' as string]: by.hue } : undefined} tabIndex={0} data-board={board.name} role="button" aria-label={`${name}，${m.word}`}
      onClick={e => { if (!(e.target as HTMLElement).closest('button')) open(board.name) }} onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); open(board.name) } }}>
      <CardArt board={board} />
      {/* Where the board is, above the name: the small, quiet line reads first, and the name below it gets two lines
          to say a long one whole instead of cutting it. */}
      <div className="hd"><div><div className="wh">{place}{product}</div>
        <div className={`nm${name.length > 18 ? ' long' : ''}`} title={name}>{name}</div></div>
        {board.soc && <span className="soc">{board.soc.toUpperCase()}</span>}</div>
      <div className="mid"><div className="st">{m.flags.busy && !m.flags.dropped && <span className="spin" />}{m.flags.dropped && <Icon name="offline" className="off" />}{m.word}{m.flags.pct != null && <span className="pct">{m.flags.pct}%</span>}</div>
        {/* Who has it reads as a real line, not a footnote: on an agent-held card that is the whole point of the card. */}
        {by ? <div className="ln who-line">{holderLine(m, you)}</div> : <div className="ln">{l1}</div>}
        <div className="ln">{by ? (m.purpose ?? l2) : l2}</div></div>
      <div className="ft"><Actions board={board} m={m} watched={watched} open={open} /></div>
      {m.flags.pct != null && <div className="meter"><i style={{ width: `${m.flags.pct}%` }} /></div>}
    </article>
  )
}

/**
 * A board in the list: one line when the window is wide, two when it is not. The state and the holder are what a person
 * scans for, so they stay at every width; where the board sits and how long it has been held fold under the name, and
 * the purpose (or what waits on a person) folds under the state — nothing is dropped, it moves (feedback #85).
 */
function Row({ board, m, you, watched, open }: { board: Board, m: Model, you: string, watched: string[], open: (board: string) => void }) {
  const { lab, host, slot } = slotOf(board)
  const place = lab !== 'local' && lab !== host ? `${lab} · ${host} · ${slot}` : `${host} · ${slot}`
  const sub = m.flags.attn ?? m.purpose ?? board.notes ?? ''
  return (
    <div className={`lrow ${m.key}${m.flags.dropped ? ' dropped' : ''}`} tabIndex={0} role="button" data-board={board.name} onClick={e => { if (!(e.target as HTMLElement).closest('button')) open(board.name) }} onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); open(board.name) } }}>
      <span className={`dot ${m.tone}`} />
      <span className="lwho"><span className="nm" title={upper(board.name)}><ArtIcon board={board} />{m.lock === 'empty' ? `${host} / ${slot}`.toUpperCase() : upper(board.name)}</span>
        <span className="lsub mono sub">{place}</span></span>
      <span className="lstate">{m.flags.busy && <span className="spin" />}{m.word}{m.flags.pct != null ? ` ${m.flags.pct}%` : ''}
        {sub && <span className="lsub sub ell" title={sub}>{sub}</span>}</span>
      <span className="lhold">{m.holder ? <><Who id={m.holder} you={you} max={16} />{m.since && <span className="lsub sub"><Ticking fn={() => age(m.since)} /></span>}</> : <span className="faint">—</span>}</span>
      <span className="lmore sub">{sub}</span>
      <span className="ft"><Actions board={board} m={m} watched={watched} open={open} /></span>
    </div>
  )
}

/** Hosts with their slots: every board's slot, plus slots a pending proposal points at. */
function Lanes({ state, boards, m, watched, open }: { state: PageState, boards: Board[], m: (b: Board) => Model, watched: string[], open: (board: string) => void }) {
  const ui = useUI()
  // A host name is only unique within its lab: two labs can both call a host `nyaterm`, and their boards must not merge.
  const lanes = new Map<string, { lab: string, host: string, list: Board[] }>()
  for (const b of boards) {
    const { lab, host } = slotOf(b), key = `${lab}\u0000${host}`
    const lane = lanes.get(key) ?? { lab, host, list: [] }
    lane.list = [...lane.list, b]; lanes.set(key, lane)
  }
  return (
    <div className="lanes">{[...lanes.values()].map(({ lab, host, list }) => {
      const held = list.filter(b => b.lease).length
      const props = state.proposals.filter(p => p.status === 'pending' && String(p.change.host ?? '') === host && (p.change.lab === undefined || String(p.change.lab) === lab))
      const title = lab !== 'local' && lab !== host ? `${lab} · ${host}` : host
      return (
        <section className="lane" key={`${lab}\u0000${host}`}>
          <h3><Icon name="server" />{title}<span className="sub">{list.length + props.length} 个槽位 · {list.filter(b => !b.lab?.empty).length} 块板子{held ? ` · ${held} 块有锁` : ''}</span></h3>
          {/* Undecided changes are confirmed on the discover page, the one place an inventory change is made. */}
          {props.length > 0 && <p className="sub small"><Icon name="radar" /> 这块主机有 {props.length} 个变化等待确认：<a href="#/discover">去发现</a></p>}
          <div className="wall">
            {list.map(b => <Card key={b.name} board={b} m={m(b)} you={state.you} watched={watched} open={open} />)}
          </div>
        </section>
      )
    })}</div>
  )
}
