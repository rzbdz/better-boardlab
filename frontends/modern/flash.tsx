/**
 * Flashing a board, apart from booting it: what to flash (an image of a market, a link, a file from this computer, or an
 * SDK's build), then what
 * the package would write, drawn as maps, with the whole package or chosen partitions and a reset after. The markets,
 * their folders, which images a board takes and the plan all come from boardd; nothing here knows a market's kind, a
 * backend or a format.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../src/ui/api.ts'
import { uploadFile, type Uploaded } from '../../src/ui/upload.ts'
import type { Action, Board, FlashPlan, Market, MarketEntry, MarketSearch } from 'boardlab-core/shared/types.ts'
import { withSingleLock, type FlashPackage } from './actions.tsx'
import { PlanMap, sizeText } from './flashmap.tsx'
import { Icon, slotRefFor, upper, useUI } from './kit.tsx'

type Source = 'market' | 'link' | 'file' | 'sdk'
const LAST = 'boardlab.modern.lastFlash'
interface Last { source: Source, market?: string, path?: string, url?: string, flasher?: string }
const lastFlash = (board: string): Last | null => { try { return JSON.parse(localStorage.getItem(LAST) ?? '{}')[board] ?? null } catch { return null } }
const saveFlash = (board: string, value: Last) => { try { localStorage.setItem(LAST, JSON.stringify({ ...JSON.parse(localStorage.getItem(LAST) ?? '{}'), [board]: value })) } catch {} }

const when = (iso: string | null | undefined) => iso ? iso.slice(0, 16).replace('T', ' ') : ''

/** One flash boardd recorded, as the history picker offers it again: what it was, and where and when it happened. */
export interface FlashRecord {
  id: number
  at: string
  board: string
  ok: boolean
  /** The package, as the flash API takes it, when the record carries one (an older one may not). */
  pkg: FlashPackage | null
  /** The package's link, for the list: one a person can copy or fill the link tab with. */
  url: string | null
  /** Small print beside it: the record kept no link, so only its description says what it was (null otherwise). */
  why: string | null
  /**
   * The flashes of this same package the row stands for, newest first — the row itself is the first of them. The list
   * is for picking a package, so three flashes of one package are one row (`等 3 次`) rather than three alike rows;
   * their own boards and times are in the row's tooltip.
   */
  times: Array<{ board: string, at: string, ok: boolean }>
}

const LINK = /^https?:\/\/\S+$/
/** What makes two flashes the same package: the same link, or the same place in a market. */
const samePackage = (pkg: FlashPackage | null, url: string | null) => pkg?.image ? `image\0${pkg.image.market}\0${pkg.image.path}` : `url\0${pkg?.url ?? url ?? ''}`

/**
 * The newest flashes of a link or a market image that boardd recorded, across boards; `limit` packages in all, this
 * board's first — the package it last flashed on this board leads, then the newest the others used. A file sent to
 * boardd has no link to flash again from another machine and is left out, as is a record from before packages were
 * kept (only its text names a link, marked 无缓存).
 *
 * One package flashed several times is one row: that is what a picker is for. The row keeps the newest flash and how
 * many times it was flashed (`times`), so a person hovering sees the rest.
 */
export function flashRecords(actions: Action[], board: string, limit = 10): FlashRecord[] {
  const records: FlashRecord[] = []
  for (const action of actions) {
    if (action.kind !== 'flash') continue
    const pkg = (action.data?.package ?? null) as FlashPackage | null
    const url = pkg?.url ?? (action.detail ?? '').split('\n')[0]!.match(/https?:\/\/\S+/)?.[0]?.replace(/[，。）)]+$/, '') ?? null
    // A market image has no link of its own but is offered the same way (the plan reads it from its market again).
    if (!pkg?.image && (!url || !LINK.test(url))) continue
    const why = pkg?.url || pkg?.image ? null : '无缓存'
    records.push({ id: action.id, at: action.at, board: action.board ?? '', ok: action.ok, pkg: pkg ?? { url: url! }, url, why, times: [] })
  }
  // Newest first, whatever order the caller's history came in.
  records.sort((a, b) => b.id - a.id)
  const rows = new Map<string, FlashRecord>()
  for (const record of records) {
    const key = samePackage(record.pkg, record.url)
    const row = rows.get(key)
    if (!row) { record.times = [{ board: record.board, at: record.at, ok: record.ok }]; rows.set(key, record); continue }
    row.times.push({ board: record.board, at: record.at, ok: record.ok })
    row.ok ||= record.ok
  }
  // This board first, then by how recent each package's last use is (a new flash of an old package moves it up).
  return [...rows.values()].sort((a, b) => Number(b.board === board) - Number(a.board === board) || b.at.localeCompare(a.at) || b.id - a.id).slice(0, limit)
}

export interface TreeProps {
  market: string
  /** Only this SoC's entries (and those filed under none); null for all. */
  soc: string | null
  picked: string | null
  onPick: (entry: MarketEntry) => void
  filter: string
  /** The board the images are for: boardd says which of them it cannot take. */
  board?: string | null
  /** Bumped to read every open folder again (the market's minute cache skipped). */
  refresh?: number
}

/**
 * A market's tree. Typing in its search reads the whole market in boardd and shows only what leads to an image whose
 * name has the words — the folders between, expanded all the way, so every match is in view at once. Without words
 * it is browsed a folder at a time, read when opened, newest first.
 */
export function MarketTree(props: TreeProps) {
  const words = props.filter.trim()
  if (!words) return <div className='mk-tree'><Folder {...props} path='' depth={0} /></div>
  return <SearchMatches {...props} words={words} />
}

/** How long typing pauses before the market is searched: a word typed on does not start a search of its own. */
const SEARCH_AFTER_MS = 350

/**
 * The market searched: one read of the whole tree, kept while the same words are typed on (a new one when they change).
 * Typing pauses before a search starts, and one still running is stopped: the market is asked for the words on screen.
 */
function SearchMatches({ market, soc, picked, onPick, board = null, refresh = 0, words }: TreeProps & { words: string }) {
  const [found, setFound] = useState<MarketSearch | null>(null)
  const [error, setError] = useState<string | null>(null)
  // The refresh this search was asked to read past: only the search right after a 刷新 skips the market's minute, not
  // every word typed after it.
  const read = useRef(refresh)
  useEffect(() => {
    let live = true
    const stop = new AbortController()
    const fresh = refresh !== read.current
    read.current = refresh
    setError(null); setFound(null)
    const start = window.setTimeout(() => {
      void api.marketSearch(market, words, { soc, board, refresh: fresh, signal: stop.signal }).then(got => { if (live) setFound(got) },
        e => { if (live && !stop.signal.aborted) { setFound(null); setError((e as Error).message) } })
    }, SEARCH_AFTER_MS)
    return () => { live = false; window.clearTimeout(start); stop.abort() }
  }, [market, soc, board, words, refresh])
  if (error) return <div className='mk-tree'><div className='mk-row mk-err'><Icon name='warn' />找不了：{error}</div></div>
  const depthOf = (path: string) => path.split('/').length - 1
  const folders = new Set((found?.entries ?? []).filter(entry => entry.kind === 'folder').map(entry => entry.path))
  return (
    <div className='mk-tree mk-found'>
      {!found ? <div className='mk-row sub'><span className='spin' />在整个市场里找「{words}」…</div>
        : <>
          <div className='mk-row sub mk-count'>{found.entries.some(entry => entry.kind === 'image')
            ? `找到 ${found.entries.filter(entry => entry.kind === 'image').length} 个镜像，整棵树展开`
            : `没有名字里有「${words}」的镜像`}{found.partial ? ' · 没找完整个市场（市场太大、太慢，或有目录读不了），可能有遗漏' : ''}</div>
          {found.entries.map(entry => {
            const why = entry.refused ?? null
            return entry.kind === 'folder'
              ? <div key={entry.path} className='mk-row mk-folder open' style={{ paddingLeft: 10 + depthOf(entry.path) * 16 }} title={entry.path}>
                <Icon name='chev' /><span className='mk-name'>{entry.name}</span>{entry.note && <span className='mk-note'>{entry.note}</span>}{entry.soc && <span className='tag'>{upper(entry.soc)}</span>}
              </div>
              : <button type='button' key={entry.path} className={`mk-row mk-image${picked === entry.path ? ' on' : ''}`} style={{ paddingLeft: 26 + Math.max(0, depthOf(entry.path) - (folders.has(entry.path.slice(0, entry.path.lastIndexOf('/'))) ? 0 : 1)) * 16 }} disabled={!!why}
                title={why ?? entry.path} onClick={() => onPick(entry)}>
                <Icon name='doc' /><span className='mk-name'>{entry.name}</span>{entry.note && <span className='mk-note'>{entry.note}</span>}
                <span className='mk-meta'>{[sizeText(entry.size ?? null) === '—' ? '' : sizeText(entry.size ?? null), when(entry.modified)].filter(Boolean).join(' · ')}</span>
                {picked === entry.path && <Icon name='check' />}
              </button>
          })}
        </>}
    </div>
  )
}

/** One folder of a market, read when opened; its folders open in place. */
function Folder({ market, soc, path, depth, picked, onPick, filter, board = null, refresh = 0 }: TreeProps & { path: string, depth: number }) {
  const [entries, setEntries] = useState<MarketEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<Set<string>>(new Set())
  // A folder is read past the market's minute once per 刷新, not on every read after one.
  const read = useRef(refresh)
  useEffect(() => {
    let live = true
    const fresh = refresh !== read.current
    read.current = refresh
    setEntries(null); setError(null)
    void api.marketFolder(market, path, { soc, refresh: fresh, board }).then(got => { if (live) setEntries(got.entries) }, e => { if (live) setError((e as Error).message) })
    return () => { live = false }
  }, [market, path, soc, refresh, board])
  if (error) return <div className='mk-row mk-err' style={{ paddingLeft: 10 + depth * 16 }}><Icon name='warn' />{error}</div>
  if (!entries) return <div className='mk-row sub' style={{ paddingLeft: 10 + depth * 16 }}><span className='spin' />读取中…</div>
  if (!entries.length) return <div className='mk-row sub' style={{ paddingLeft: 10 + depth * 16 }}>（空）</div>
  return <>{entries.map(entry => {
    if (entry.kind === 'folder') {
      const on = open.has(entry.path)
      return <div key={entry.path}>
        <button type='button' className={`mk-row mk-folder${on ? ' open' : ''}`} style={{ paddingLeft: 10 + depth * 16 }} aria-expanded={on}
          onClick={() => setOpen(now => { const next = new Set(now); if (on) next.delete(entry.path); else next.add(entry.path); return next })}>
          <Icon name='chev' /><span className='mk-name'>{entry.name}</span>{entry.note && <span className='mk-note'>{entry.note}</span>}{entry.soc && <span className='tag'>{upper(entry.soc)}</span>}
        </button>
        {on && <Folder market={market} soc={soc} path={entry.path} depth={depth + 1} picked={picked} onPick={onPick} filter={filter} board={board} refresh={refresh} />}
      </div>
    }
    const why = entry.refused ?? null
    return <button type='button' key={entry.path} className={`mk-row mk-image${picked === entry.path ? ' on' : ''}`} style={{ paddingLeft: 26 + depth * 16 }} disabled={!!why}
      title={why ?? entry.path} onClick={() => onPick(entry)}>
      <Icon name='doc' /><span className='mk-name'>{entry.name}</span>
      <span className='mk-meta'>{[sizeText(entry.size ?? null) === '—' ? '' : sizeText(entry.size ?? null), when(entry.modified)].filter(Boolean).join(' · ')}</span>
      {picked === entry.path && <Icon name='check' />}
    </button>
  })}</>
}

export function FlashDialog({ board, boards = [], close, onPackage, onSdk, initial }: { board: Board, /** The page's boards, so a history row names each by its slot. */ boards?: readonly Board[], close: () => void, onPackage: (pkg: FlashPackage) => void, onSdk: (sdk: string) => void, initial?: { market: string, path: string } }) {
  const ui = useUI()
  const sdks = board.lab?.sdks ?? [], canPackage = !!board.lab?.canFlashPackage, last = lastFlash(board.name)
  const [markets, setMarkets] = useState<Array<Market & { error: string | null }> | null>(null)
  const [source, setSource] = useState<Source>(initial ? 'market' : last?.source ?? (canPackage ? 'market' : 'sdk'))
  const [market, setMarket] = useState(initial?.market ?? last?.market ?? '')
  const [image, setImage] = useState<string | null>(initial?.path ?? null)
  const [url, setUrl] = useState(last?.url ?? '')
  const [flasher, setFlasher] = useState(last?.flasher ?? '')
  // The tools the board's backend can write with, read once: a person picks one of them, or lets the backend choose.
  const [tools, setTools] = useState<Array<{ id: string, title: string, ready?: boolean, why?: string | null }> | null>(null)
  useEffect(() => { let live = true; void api.flashTools(board.name).then(got => { if (live) setTools(got.tools) }).catch(() => { if (live) setTools([]) }); return () => { live = false } }, [board.name])
  const [sdk, setSdk] = useState(sdks[0] ?? '')
  const [filter, setFilter] = useState('')
  // The newest flashes boardd recorded, read when the history button is opened (null = not read yet).
  const [history, setHistory] = useState<FlashRecord[] | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [copied, setCopied] = useState<number | null>(null)
  // A file from this computer: sent to boardd in pieces before anything else, then flashed by its sha256.
  const [file, setFile] = useState<File | null>(null)
  const [sent, setSent] = useState<Uploaded | null>(null)
  const [sending, setSending] = useState<{ sent: number, size: number } | null>(null)
  const [sendError, setSendError] = useState<string | null>(null)
  // The upload now being sent, and the plan now being read: stopped when replaced or when the dialog closes.
  const sendStop = useRef<AbortController | null>(null)
  const planStop = useRef<AbortController | null>(null)
  const [plan, setPlan] = useState<FlashPlan | null>(null)
  const [planLine, setPlanLine] = useState<string | null>(null)
  const [planError, setPlanError] = useState<string | null>(null)
  const [whole, setWhole] = useState(true)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [reset, setReset] = useState(true)
  // 高级配置, the plan and the choice: closed until asked for, so a plain flash stays two clicks. Opening it reads the
  // plan if it is not read yet.
  const [advanced, setAdvanced] = useState(false)
  useEffect(() => {
    if (!canPackage) { setMarkets([]); return }
    let live = true
    void api.markets().then(list => {
      if (!live) return
      setMarkets(list)
      setMarket(now => list.some(item => item.id === now && !item.error) ? now : list.find(item => !item.error)?.id ?? '')
    }, () => { if (live) setMarkets([]) })
    return () => { live = false }
  }, [canPackage])

  const endRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    const node = endRef.current
    if (node) node.scrollLeft = node.scrollWidth
  }, [source, url])

  const openHistory = () => {
    if (historyOpen) { setHistoryOpen(false); return }
    setHistoryOpen(true); setHistoryError(null)
    if (history) return            // read once per dialog: a flash made from here closes the dialog anyway
    void api.history({ kind: 'flash', limit: 100 }).then(got => setHistory(flashRecords(got.actions, board.name)),
      e => setHistoryError((e as Error).message))
  }
  // Picking a record fills the form with what that flash was; a link is one the backend downloads itself, and an
  // image is a place in a market, chosen where the plan is read (its market is selected with it).
  // A record goes to the link tab, the board's host downloading that link again; a market image goes back to its
  // place in the market, so the plan reads the same image the same way.
  const pickHistory = (record: FlashRecord) => {
    if (record.pkg?.image) {
      setSource('market'); setMarket(record.pkg.image.market); setImage(record.pkg.image.path)
    } else if (record.url) {
      setSource('link'); setUrl(record.url)
    }
    if (record.pkg?.flasher) setFlasher(record.pkg.flasher)
    setHistoryOpen(false)
  }
  const copyLink = (record: FlashRecord) => {
    if (!record.url) return
    void navigator.clipboard?.writeText(record.url).then(() => { setCopied(record.id); setTimeout(() => setCopied(now => now === record.id ? null : now), 1200) }, () => {})
  }

  const link = url.trim()
  const pkg = useMemo<FlashPackage | null>(() => source === 'market' && market && image ? { image: { market, path: image } }
    : source === 'link' && /^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(link) ? { url: link }
    : source === 'file' && sent ? { sha256: sent.sha256 } : null, [source, market, image, link, sent])
  const send = async (picked: File) => {
    sendStop.current?.abort()
    const stop = new AbortController()
    sendStop.current = stop
    setFile(picked); setSent(null); setSendError(null); setSending({ sent: 0, size: picked.size })
    // An upload a newer one replaced says nothing more: only the newest one's progress and result are shown.
    const current = () => sendStop.current === stop
    try { const got = await uploadFile(picked, progress => { if (current()) setSending(progress) }, stop.signal); if (current()) setSent(got) }
    catch (error) { if (current() && !stop.signal.aborted) setSendError((error as Error).message) }
    finally { if (current()) { setSending(null); sendStop.current = null } }
  }
  // Closing the dialog stops a file still being sent, and a plan still being read on the board host.
  useEffect(() => () => { sendStop.current?.abort(); planStop.current?.abort() }, [])
  // The package the plan shown belongs to, and the partitions chosen from it.
  const plannedKey = useRef('')
  const tool = flasher.trim()
  // What the plan shown is of: the package, and the tool it would be written with (another tool writes other media). A
  // link is not read until asked for, so it keys nothing.
  const planOf = pkg?.image ? `image:${pkg.image.market}\0${pkg.image.path}` : pkg?.sha256 ? `file:${pkg.sha256}` : ''
  const pkgKey = planOf ? `${planOf}\0${tool}` : ''
  // A package changes: forget its plan and the partitions chosen from it, and read the new one at once, so what it
  // would write (its partitions, its map) is there before anything is chosen.
  useEffect(() => {
    // No package to plan (another tab, a link still being typed): what was read stays, and comes back with its package.
    if (!pkgKey) return
    // The same package again, with its plan read already: nothing to ask the board host for a second time.
    if (pkgKey === plannedKey.current && plan) return
    planStop.current?.abort(); planStop.current = null; plannedKey.current = pkgKey
    setPlan(null); setPlanError(null); setPlanLine(null); setWhole(true); setChosen(new Set())
    // A picked package is read at once; a link is read when asked (the host downloads it, and a link being typed is
    // not one yet). The tool goes with the read: typing it re-plans the package, not only the next one.
    if (board.lab?.canPlan) void readPlan()
  }, [pkgKey])

  const readPlan = async () => {
    if (!pkg) return
    planStop.current?.abort()
    const stop = new AbortController()
    planStop.current = stop
    setPlan(null); setPlanError(null); setPlanLine('读取刷机包…')
    const result = await withSingleLock(board, () => api.flashPlan(board.name, { ...pkg, ...(flasher.trim() ? { flasher: flasher.trim() } : {}) }, text => { if (!stop.signal.aborted) setPlanLine(text.trim() || null) }, stop.signal))
    if (!stop.signal.aborted) {
      if (result.ok) { setPlan(result.value as FlashPlan); setPlanLine(null) }
      else { setPlanError(result.refused ? '拿锁失败，请排队或等待' : (result.error as Error).message); setPlanLine(null) }
    }
    if (planStop.current === stop) planStop.current = null
  }
  // The partitions a person may pick, one entry per name: a package that places a partition on two media (a flash
  // and a disk) writes it on both when it is chosen — the backend's own unit of a choice — so it is one tile with
  // both media said, not two tiles a person could pick apart into a flash the package never intends.
  const pickable = useMemo(() => {
    const byName = new Map<string, { name: string, system: boolean, media: string[], image: string | null }>()
    for (const medium of plan?.media ?? []) for (const part of medium.partitions) {
      if (!part.selectable || !part.image) continue
      const seen = byName.get(part.name) ?? { name: part.name, system: !!part.system, media: [], image: part.image }
      seen.system ||= !!part.system
      seen.media.push(medium.id)
      byName.set(part.name, seen)
    }
    return [...byName.values()]
  }, [plan])
  const partial = !!plan?.partial && pickable.length > 0
  const ready = source === 'sdk' ? !!sdk : !!pkg && (whole || chosen.size > 0)
  const start = () => {
    if (source === 'sdk') { close(); return onSdk(sdk) }
    if (!pkg) return
    saveFlash(board.name, { source: source === 'file' ? 'market' : source, market, path: image ?? undefined, url: link || undefined, flasher: flasher.trim() || undefined })
    close()
    onPackage({ ...pkg, flasher: flasher.trim() || undefined,
      ...(!whole && chosen.size ? { partitions: [...chosen] } : {}), ...(reset ? { reset: true } : {}) })
  }
  const usable = (markets ?? []).filter(item => !item.error)
  const tabs: Array<[Source, string, string]> = [
    ...(canPackage ? [['market', 'box', '镜像市场'] as [Source, string, string], ['link', 'link', '链接'] as [Source, string, string], ['file', 'dl', '上传文件'] as [Source, string, string]] : []),
    ...(sdks.length ? [['sdk', 'dl', '用 SDK 刷机'] as [Source, string, string]] : []),
  ]

  return <>
    <h2>刷机</h2>
    <p className='lead'><b>{upper(board.name)}</b>{board.soc ? ` · ${upper(board.soc)}` : ''} · 写进板子的存储，要几分钟。开始后可以关掉这个窗口，进度在板子上显示。</p>
    {!tabs.length ? <div className='mv-note warn'>这块板子的后端不能刷机：没有可用的 SDK，也不收刷机包。</div> : <>
      <div className='fl-head'>
        <div className='seg2 fl-src' role='tablist'>{tabs.map(([key, icon, label]) => (
          <button key={key} type='button' role='tab' aria-selected={source === key} className={source === key ? 'on' : ''} onClick={() => setSource(key)}><Icon name={icon} />{label}</button>
        ))}</div>
        <button type='button' className={`pill sm fl-hist${historyOpen ? ' on' : ''}`} aria-label='最近刷过的' aria-expanded={historyOpen} title='最近刷过的链接（所有板子，10 条）' onClick={openHistory}>
          <Icon name='clock' />最近
        </button>
      </div>
      {historyOpen && <div className='fl-hist-list'>
        {historyError ? <p className='sub'><Icon name='warn' />读不了：{historyError}</p>
          : !history ? <p className='sub'><span className='spin' />读取…</p>
          : !history.length ? <p className='sub'>还没有刷过链接或镜像</p>
          : history.map(record => <div key={record.id} className={`fl-hist-row${record.why ? ' cold' : ''}`}>
            <button type='button' className='grow' title={`${record.url ?? ''}${record.times.length > 1 ? '\n' + record.times.map(t => `${when(t.at)}${t.ok ? '' : ' 失败'} · ${slotRefFor(t.board, boards)}`).join('\n') : ''}`} onClick={() => pickHistory(record)}>
              <Icon name={record.ok ? 'clock' : 'warn'} />
              {/* The slot finds the board at the bench; the name it had then is the tooltip. */}
              <span className='fl-hist-board' title={record.board ? upper(record.board) : ''}>{slotRefFor(record.board, boards)}{record.board === board.name ? ' · 这块' : ''}</span>
              <span className='fl-hist-url'><bdi>{record.url}</bdi></span>
              {record.why && <span className='sub small'>{record.why}</span>}
              {/* One package flashed several times is one row: the newest time, and how many times, the rest on hover. */}
              <span className='sub small' title={record.times.map(t => when(t.at)).join('\n')}>{when(record.at)}{record.times.length > 1 ? ` 等 ${record.times.length} 次` : ''}</span>
            </button>
            <button type='button' className='pill sm' aria-label='复制链接' title={record.url ?? ''} onClick={() => copyLink(record)}>{copied === record.id ? '已复制' : '复制'}</button>
          </div>)}
      </div>}

      {source === 'market' && (markets === null ? <p className='sub'><span className='spin' /> 读取镜像市场…</p>
        : !markets.length ? <div className='mv-note'>还没有设好的镜像市场，用链接或上传文件。</div>
        : <>
          <div className='fl-row'>
            {usable.length > 1 && <select className='select' value={market} onChange={e => { setMarket(e.target.value); setImage(null) }} aria-label='镜像市场'>{usable.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select>}
            {usable.length === 1 && <span className='tag'>{usable[0]!.title}</span>}
            <label className='find grow'><Icon name='search' /><input value={filter} onChange={e => setFilter(e.target.value)} placeholder='找镜像（整个市场）' aria-label='找镜像' /></label>
            {board.soc && <span className='sub small'>只看 {upper(board.soc)} 的</span>}
          </div>
          {markets.filter(item => item.error).map(item => <div key={item.id} className='mv-note warn'>{item.title} 用不了：{item.error}</div>)}
          {image && <div className='fl-picked'><Icon name='doc' /><span className='mono ell' title={image}>{image}</span>
            <button type='button' className='pill sm' onClick={() => setImage(null)}>换一个</button></div>}
          {market && <MarketTree market={market} soc={board.soc} picked={image} onPick={entry => setImage(entry.path)} filter={filter}
            board={board.name} />}
        </>)}

      {/* What a person reads at rest is the end of the link, the package's name: the box is scrolled there, and the
          link coming from history or the last time lands with its caret at the end too. */}
      {source === 'link' && <label className='field'>链接<input className='input' type='url' value={url} onChange={e => setUrl(e.target.value)} placeholder='https://…/package.zip'
        ref={endRef} onFocus={e => { const end = e.currentTarget.value.length; e.currentTarget.setSelectionRange(end, end) }} />
        <span className='sub small'>板子所在的主机自己下载{board.lab?.packages?.schemes.length ? `（${board.lab.packages.schemes.join('、')}）` : ''}。</span></label>}

      {source === 'file' && <div className='field'>文件
        <label className={`fl-drop${file ? ' has' : ''}`} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); const dropped = e.dataTransfer.files[0]; if (dropped) void send(dropped) }}>
          <input type='file' onChange={e => { const picked = e.target.files?.[0]; if (picked) void send(picked) }} />
          <Icon name='dl' /><span>{file ? <><b className='mono'>{file.name}</b> · {sizeText(file.size)}</> : '选一个刷机包，或拖到这里'}</span>
        </label>
        {sending && <div className='fl-send'><div className='bar2'><i style={{ width: `${sending.size ? Math.floor(100 * sending.sent / sending.size) : 0}%` }} /></div>
          <span className='sub small'>传给 boardd：{sizeText(sending.sent)} / {sizeText(sending.size)}</span>
          <button type='button' className='pill sm' onClick={() => { sendStop.current?.abort(); sendStop.current = null; setSending(null); setFile(null) }}>停止</button></div>}
        {sent && <span className='sub small'><Icon name='check' /> 传好了 · sha256 <span className='mono'>{sent.sha256.slice(0, 12)}…</span>（boardd 留三天；同一个文件不会传第二次）</span>}
        {sendError && <div className='mv-note warn'>没传上去：{sendError}{file && <button type='button' className='pill sm inline-act' onClick={() => void send(file)}>再传</button>}</div>}
      </div>}

      {source === 'sdk' && <label className='field'>SDK<select className='select' value={sdk} onChange={e => setSdk(e.target.value)}>{sdks.map(s => <option key={s}>{s}</option>)}</select>
        <span className='sub small'>用这个 SDK 编好的产物整包写进 eMMC / SD；之后复位从存储启动。</span></label>}

      {source !== 'sdk' && <>
        <label className='field'>刷机工具（可选）
          {tools && tools.length
            ? <select className='select' value={flasher} onChange={e => setFlasher(e.target.value)} aria-label='刷机工具'>
                <option value=''>由后端按刷机包选</option>
                {tools.map(item => <option key={item.id} value={item.id} disabled={item.ready === false}>{item.title}{item.ready === false ? ` · ${item.why ?? '现在不能用'}` : ''}</option>)}
              </select>
            : <input className='input' value={flasher} onChange={e => setFlasher(e.target.value)} placeholder='留空由后端按刷机包选' />}
        </label>
        {pkg && board.lab?.canPlan && <section className='fl-plan fl-advanced' data-plan aria-expanded={advanced}>
          <button type='button' className='fl-advanced-head' aria-expanded={advanced} onClick={() => setAdvanced(open => { const next = !open; if (next && !plan && !planLine && !planError) void readPlan(); return next })} aria-controls='fl-advanced-body'>
            <Icon name='expand' /><b>高级配置</b><span className='sub small'>看这个包会写哪些分区，只写其中几个，复位后从哪块启动</span>{plan && <span className='fl-advanced-state'>{whole ? '整包' : `已选 ${chosen.size} 个分区`}</span>}
          </button>
          {advanced && <div className='fl-advanced-body' id='fl-advanced-body'>
            {!plan && !planLine && !planError && <button type='button' className='pill sm' onClick={() => void readPlan()}><Icon name='eye' />读取会写哪些分区</button>}
            {planLine && <div className='sub small'><span className='spin' /> {planLine}</div>}
            {plan && <div className='sub small fl-plan-head'>这个包会写这些分区。要写哪几个介质由刷机工具照板子自己决定，人这里挑的是分区。</div>}
            {planError && <div className='mv-note warn'>读不了这个包会写什么：{planError}<button type='button' className='pill sm inline-act' onClick={() => void readPlan()}>再试</button></div>}
            {plan && <>
              <PlanMap plan={plan} chosen={whole ? null : chosen} />
              {plan.notes.map(note => <div key={note} className='mv-note'>{note}</div>)}
              {partial ? <div className='field'>写哪些
                <div className='chips' data-choices>
                  <button type='button' className={`chip${whole ? ' on' : ''}`} onClick={() => { setWhole(true); setChosen(new Set()) }}>整包</button>
                  <button type='button' className={`chip${!whole ? ' on' : ''}`} data-choice='some' onClick={() => setWhole(false)}>指定分区</button>
                </div>
                {/* One tile per name: a partition the package places on two media is one choice, written on both;
                    the boot chain's own says 系统 and is choosable like any other. */}
                <div className='chips fl-parts' hidden={whole} data-parts>
                  {pickable.map(item => (
                    <button type='button' key={item.name} className={`chip${chosen.has(item.name) ? ' on' : ''}`} aria-pressed={chosen.has(item.name)}
                      title={item.system ? '启动链自己的分区（系统），和别的分区一样可以单独写' : undefined}
                      onClick={() => setChosen(now => { const next = new Set(now); if (next.has(item.name)) next.delete(item.name); else next.add(item.name); return next })}>
                      {item.name}{item.system && <em className='fl-sys'>系统</em>}{item.media.length > 1 && <span className='fl-tile-media'>{item.media.length} 个介质</span>}
                    </button>
                  ))}
                </div>
                {!whole && !chosen.size && <span className='sub small'>选一个或几个分区，或者回到「整包」。</span>}
              </div> : <div className='sub small'>这个包只能整包写：它没有能单独挑的分区。</div>}
            </>}
          </div>}
        </section>}
        <label className='check'><input type='checkbox' checked={reset} onChange={e => setReset(e.target.checked)} />刷完复位，从刚写的系统启动</label>
      </>}
    </>}
    <div className='foot'><button type='button' className='pill' onClick={close}>取消</button>
      <button type='button' className='pill dark' disabled={!ready} onClick={() => { try { start() } catch (error) { ui.fail('开始不了', error) } }}><Icon name='flash' />开始刷机</button></div>
  </>
}
