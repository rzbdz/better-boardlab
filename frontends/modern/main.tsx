/**
 * The page shell. The top bar, a pinned banner for every board waiting for a person, and the pages (boards,
 * a board, discover, history, settings) by the address's hash. boardd's events keep the state current; changes worth
 * telling go to the operating system when allowed, else to the page's toasts and the bell's list.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { api, onFetched, serves, type PageState } from '../../src/ui/api.ts'
import type { Attention } from 'boardlab-core/shared/types.ts'
import { CORE_EVENTS, events } from '../../src/ui/events.ts'
import type { ModuleUi } from '../../src/ui/contract.ts'
import { changes, dismiss, oneLine, onPrefs, prefs, restoreWarning, show, type Note, type Topic } from '../../src/ui/notify.ts'
import { alerts as readAlerts, BUS_PAGE, isTopic, type Alert } from '../../src/ui/alerts.ts'
import { ASK_PAGE, openAsks, resolveAsk } from '../../src/ui/asks.ts'
import { forgetBoard, lastBoard, visitBoard } from '../../src/ui/nav.ts'
import { setActionState, useBoardActions } from './actions.tsx'
import { Celebration } from './celebrate.tsx'
import { isUpdate, rememberRelease, seenRelease } from '../../src/ui/updates.ts'
import { hhmm, holder, Icon, model, refreshNow, setAttention, setBoards, setRefresher, setSettler, settleAsk, UIProvider, upper, useAvatar, useUI, where } from './kit.tsx'
import { marketUis } from '../../src/ui/market-ui.ts'
import { applyConsoleSurface } from '../../src/ui/console-themes.ts'
import { FloatingViews, PanelLayer, registerModuleUis, useModuleUis, ViewPage, viewsFor } from './render.tsx'
import { BoardPage } from './views/board.tsx'
import { HomePage } from './views/home.tsx'
import { canDiscover, DiscoverPage, HistoryPage, NotifyPrefs, SettingsPage, type Theme } from './views/pages.tsx'
import { ApiPage } from './views/api.tsx'
import { startLook } from './look.ts'
import { ImagesPage } from './views/images.tsx'

const THEME_KEY = 'boardlab.modern.theme'
/** The newest bus alert this browser has opened the bell on: a count, not the alerts themselves, so it stays small. */
const BUS_SEEN = 'boardlab.modern.bus-seen'
/** Bus alerts this browser has marked read one by one (an ask it answered), beside the newest one it opened the bell on. */
const BUS_READ = 'boardlab.modern.bus-read'
/** The board this browser last had open: what the 板子 tab returns to (src/ui/nav.ts). */
const NAV_KEY = 'boardlab.modern.board'
// The console's surface (what is seen behind a terminal) is the chosen scheme's own colour from the first paint.
applyConsoleSurface()

startLook()

// The console draws no background of its own on this page: its box (theme.css) is the scheme's colour, thinned so the
// wallpaper is felt around it, and xterm paints text and selection over that. Set before any console exists — xterm takes
// `allowTransparency` only at creation (console-themes.ts).
document.documentElement.dataset.consoleTransparent = 'true'

const route = () => { const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?'); const [page = 'boards', arg = ''] = path!.split('/'); return { page: page || 'boards', arg: decodeURIComponent(arg), query: new URLSearchParams(query) } }
const go = (hash: string) => { location.hash = hash }

function useTheme(): [Theme, (t: Theme) => void] {
  const query = window.matchMedia('(prefers-color-scheme: dark)')
  const [theme, setTheme] = useState<Theme>(() => { try { return (localStorage.getItem(THEME_KEY) as Theme) || 'system' } catch { return 'system' } })
  const [systemDark, setSystemDark] = useState(query.matches)
  useEffect(() => { const on = (e: MediaQueryListEvent) => setSystemDark(e.matches); query.addEventListener?.('change', on); return () => query.removeEventListener?.('change', on) }, [])
  const dark = theme === 'dark' || (theme === 'system' && systemDark)
  useEffect(() => { document.documentElement.classList.toggle('dark', dark) }, [dark])
  return [theme, t => { try { localStorage.setItem(THEME_KEY, t) } catch {} setTheme(t) }]
}

interface Logged extends Note { at: string, read: boolean, /** Shown with confetti, and opening it brings the update card again. */ celebrate?: { version: string, revision: string, notes: string | null } }

/** The icon beside a note in the bell's list, by what it is about. */
const NOTE_ICON: Record<Topic, 'lock' | 'hand' | 'warn' | 'bell'> = { granted: 'lock', attention: 'hand', stolen: 'warn', free: 'bell', failed: 'warn', aging: 'warn' }

/**
 * What waits for a person, as boardd reports it (a board's panel button, a lab's search): the page says what the
 * backend asked, where it is, and answers it. It reads no backend's words for any of it.
 */
function Banner({ item, state, fresh }: { item: Attention, state: PageState, fresh: boolean }) {
  const ui = useUI()
  const [busy, setBusy] = useState(false)
  const lab = item.target.startsWith('lab:')
  const board = lab ? null : item.target
  // Where a board sits, when boardd lists it (a lab's `<lab>/<host>/<slot>`): the banner says where to go.
  const at = useMemo(() => {
    const found = state.boards.find(candidate => candidate.name === item.target)
    return found ? where(found) : null
  }, [state, item.target])
  const confirm = async () => {
    setBusy(true)
    try { ui.toast((await api.confirm(item.target, item.request)).message); settleAsk(item.target) }
    catch (error) { ui.fail('没能确认', error) }
    finally { setBusy(false); void refreshNow().catch(() => {}) }
  }
  return (
    <div className={`b${fresh ? ' enter' : ''}`}><Icon name="hand" /><span className="t">{at ?? (lab ? item.target.slice(4) : upper(item.target))}</span>
      <span className="msg ell"><b>{lab ? '需要你操作' : upper(item.target)}</b> {item.message}</span>
      <span className="acts">{board && <button className="pill sm" onClick={() => go(`#/board/${encodeURIComponent(board)}`)}>去看看</button>}
        {lab && <button className="pill sm" onClick={() => go('#/discover')}>去发现</button>}
        <button className="pill sm dark" disabled={busy} onClick={() => void confirm()}>{busy && <span className="spin" />}我操作好了</button></span>
    </div>
  )
}

/**
 * The header's name button: this person's own picture where they picked one (the same source as the Who components,
 * kept in this browser), else the first letter on its circle as before. A picture reaches the page from the settings
 * page, so this follows `onAvatars` and gets it as soon as it is picked, without waiting for a state read.
 */
function HeaderMe({ name, you, onOpen }: { name: string, you: string, onOpen: () => void }) {
  const picture = useAvatar(holder(you).name)
  return <button className="me" title={you} onClick={onOpen}>
    {picture ? <img src={picture} alt="" /> : <i>{name[0]?.toUpperCase()}</i>}<span className="nmx">{name}</span>
  </button>
}

function Shell() {
  const ui = useUI()
  // The page parts in play, subscribed: a market's part imported after the page is drawn re-renders the shell, so its
  // tab appears now rather than at the next state read.
  useModuleUis()
  const [state, setState] = useState<PageState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [connected, setConnected] = useState(true)
  const [where_, setWhere] = useState(route())
  const [full, setFull] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [notes, setNotes] = useState<Logged[]>([])
  const notesRef = useRef<Logged[]>(notes)
  notesRef.current = notes
  // What boardd's notification bus holds: everything anyone should know, whether this page was open or not. It is read
  // with the state and kept current by the bus's own `alert` event; the bell shows it beside the page's own notices.
  const [bus, setBus] = useState<Alert[]>([])
  // Which boards wait for a person right now, for the bus's alert list: an attention alert whose board no longer waits
  // was answered, so it reads as read (a new alert is raised if the board asks again).
  const [waiting, setWaiting] = useState<Set<string> | null>(null)
  // The newest alert this page knows of (so one `alert` event is read once), and the newest this person has looked at.
  const busAt = useRef(0)
  const [busSeen, setBusSeen] = useState(() => { try { return Number(localStorage.getItem(BUS_SEEN)) || 0 } catch { return 0 } })
  const [busRead, setBusRead] = useState<Set<number>>(() => { try { const saved = JSON.parse(localStorage.getItem(BUS_READ) ?? '[]'); return new Set(Array.isArray(saved) ? saved.filter((id): id is number => typeof id === 'number') : []) } catch { return new Set() } })
  // An attention alert for a board that is not waiting any more was answered (or the board moved on): read, like a
  // local ask that `settle` marked. Once the board waits again a fresh alert is raised and counts anew.
  const seenAlert = (alert: Alert) => !(waiting && alert.topic === 'attention' && alert.board && !waiting.has(alert.board)) && alert.id > busSeen && !busRead.has(alert.id)
  const newAlerts = bus.filter(seenAlert).length
  // Read by `settle` without making its callback change on every alert read (which would restart the event stream).
  const busRef = useRef(bus); busRef.current = bus
  const busSeenRef = useRef(busSeen); busSeenRef.current = busSeen
  const busReadRef = useRef(busRead); busReadRef.current = busRead
  const [watched, setWatched] = useState(prefs.get().watched)
  const [theme, setTheme] = useTheme()
  const last = useRef<PageState | null>(null)
  const seen = useRef(new Set<string>())
  useEffect(() => onPrefs(p => setWatched(p.watched)), [])
  const readBus = useCallback(async () => {
    // A boardd without the notification bus says 404: the bell then shows this page's own notices alone.
    if (!await serves('GET', '/api/alerts')) { setBus([]); return }
    try {
      const answer = await readAlerts(50)
      setBus(answer.alerts)
      busAt.current = answer.alerts[0]?.id ?? 0
    } catch { /* the page says it cannot reach boardd elsewhere */ }
  }, [])
  useEffect(() => { void readBus() }, [readBus])
  // A person answered what waited for them (confirmed a board's ask, or marked an ask done): its notification is read,
  // its system notification is taken back, and a bus alert raised for the same board stops counting as new.
  const settle = useCallback((key: string) => {
    const notes = notesRef.current.filter(note => note.topic === 'attention' && note.board === key)
    for (const note of notes) dismiss(note)
    if (notes.some(note => !note.read)) setNotes(list => list.map(note => note.topic === 'attention' && note.board === key && !note.read ? { ...note, read: true } : note))
    const alerts = busRef.current.filter(alert => alert.topic === 'attention' && alert.board === key && alert.id > busSeenRef.current && !busReadRef.current.has(alert.id))
    if (!alerts.length) return
    for (const alert of alerts) dismiss({ topic: 'attention', board: alert.board ?? key, title: alert.title, body: alert.body })
    setBusRead(was => {
      const next = new Set([...was, ...alerts.map(alert => alert.id)])
      const kept = [...next].slice(-500)
      try { localStorage.setItem(BUS_READ, JSON.stringify(kept)) } catch {}
      return new Set(kept)
    })
  }, [])
  useEffect(() => { setSettler(settle) }, [settle])

  // The release this page is served, as `api/system/version` last said: the brand's title reads it. In state as well as a
  // ref, because the title is rendered — a person hovering the mark should not be told there is no version on a page that
  // has one, which a ref alone would leave it saying until the next unrelated render.
  const version = useRef<{ version: string, revision: string } | null>(null)
  const [served, setServed] = useState<{ version: string, revision: string } | null>(null)
  // The first look at a release this browser has not served yet: boardlab was updated, and this page is its page. It
  // says so with a celebration; a reload later (a boardd restart on the same release) says nothing.
  const greeted = useRef(false)
  const greet = useCallback((v: { version?: string, revision?: string, notes?: string | null } | null) => {
    if (!v?.revision || !v.version || greeted.current) return
    greeted.current = true
    // A browser's first release is not an update, and the same revision seen again (a restart) is not one either.
    const update = isUpdate(seenRelease(), { version: v.version, revision: v.revision })
    rememberRelease({ version: v.version, revision: v.revision })
    if (!update) return
    // The card, and a note in the bell that keeps it: an update is news whether or not the card was seen at the time.
    const show = () => ui.celebrate(<Celebration version={v.version!} revision={v.revision!} notes={v.notes} close={() => ui.stopCelebrating()} />)
    show()
    setNotes(list => [{ topic: 'free' as const, board: 'page', title: `boardlab 已更新到 ${v.version}`, body: `${v.revision!.slice(0, 7)} · 点开看这次的更新`, at: new Date().toISOString(), read: false, celebrate: { version: v.version!, revision: v.revision!, notes: v.notes ?? null } }, ...list].slice(0, 100))
  }, [ui])
  // The modules this page was served with: a different set (a module installed or taken out, then the worker reloaded)
  // is a different page — the module's own views and commands, and its parts of the state, come and go with it.
  const moduleSet = useRef<string | null>(null)
  const moduleKey = (next: { modules: Array<{ id: string }> }) => next.modules.map(module => module.id).sort().join(',')
  const refresh = useCallback(async () => {
    try {
      const next = await api.state()
      // boardd came back on another release (an update): load the page that goes with it. Both the version and the
      // revision decide: an RC cut from the commit this page already serves is another page, not only another commit.
      void fetch('api/system/version').then(r => r.ok ? r.json() : null).then((v: { version?: string, revision?: string, notes?: string | null } | null) => {
        if (!v?.revision || !v.version) return
        const served = { version: v.version, revision: v.revision }
        if (version.current && (version.current.version !== served.version || version.current.revision !== served.revision)) location.reload()
        version.current = served
        setServed(was => was && was.version === served.version && was.revision === served.revision ? was : served)
        greet(v)
      }).catch(() => {})
      // A module installed or taken out and the worker reloaded: the same release, a different set of modules. The page
      // a person is looking at was built for the old set, so it loads the one that goes with the new — after the first
      // read, never on the first, so an ordinary visit is not a reload.
      const key = moduleKey(next)
      if (moduleSet.current !== null && moduleSet.current !== key) location.reload()
      moduleSet.current = key
      setBoards(next.boards); setAttention(next.attention ?? []); setWaiting(new Set((next.attention ?? []).map(item => item.target))); setActionState(next.boards, next.you, next.labs.filter(l => l.canRediscover).map(l => l.id), next.labs, next.attention ?? [])
      if (last.current) {
        // A board no longer waiting for a person (confirmed here, from another browser, or by the board's own
        // progress) and an ask no longer open are answered: their notifications are read, without opening the bell.
        const stillWaiting = new Set((next.attention ?? []).map(item => item.target))
        for (const item of last.current.attention ?? []) if (!stillWaiting.has(item.target)) settle(item.target)
        const openNow = new Set((openAsks(next)?.items ?? []).map(item => item.id))
        for (const item of openAsks(last.current)?.items ?? []) if (!openNow.has(item.id)) settle(`human-${item.id}`)
        const told = changes(last.current.boards, next.boards, next.you, prefs.get().watched, { before: last.current.attention, after: next.attention })
        if (told.length) setNotes(list => [...told.map(n => ({ ...n, at: new Date().toISOString(), read: false })), ...list].slice(0, 100))
        for (const note of told) {
          const open = () => go(`#/board/${encodeURIComponent(note.board)}`)
          if (!show(note, open) && prefs.get().enabled[note.topic]) ui.toast(note.title, note.body, { label: '查看', run: open })
        }
        // An agent asks a person to plug, connect or press something: new asks reach them wherever they are. Read through
        // the module's own adapter (`asks.ts`), never by naming its state field here.
        const asks = openAsks(next)
        const asked = new Set((openAsks(last.current)?.items ?? []).map(item => item.id))
        for (const item of asks?.items ?? []) {
          if (asked.has(item.id)) continue
          const note = { topic: 'attention' as const, board: `human-${item.id}`, title: `人工请求：${item.title}`, body: item.body || '做完后在「人工请求」页点「我做好了」' }
          setNotes(list => [{ ...note, at: new Date().toISOString(), read: false }, ...list].slice(0, 100))
          const open = () => go(`#/p/${ASK_PAGE}`)
          if (!show(note, open) && prefs.get().enabled[note.topic]) ui.toast(note.title, note.body, { label: '去看', run: open })
        }
      }
      last.current = next
      setState(next); setConnected(true); setError(null)
    } catch (e) { setConnected(false); setError((e as Error).message) }
    setRefreshKey(k => k + 1)
  }, [greet, settle])

  // A module's view that fetched its own data (the site, the certificate) draws it as soon as it arrives.
  useEffect(() => onFetched(() => setRefreshKey(k => k + 1)), [])
  useEffect(() => setRefresher(refresh), [refresh])
  useEffect(() => {
    void refresh()
    // The stream keeps itself open (a proxy dropping it, boardd restarting): this page hears each event, and re-reads
    // the state as soon as it is back, so nothing has to be reloaded by hand. Events come in bursts (a flash's progress
    // reports each line, a scan its slots): the first one reads at once, and what arrives while that read is in flight
    // is read once more when it returns, so a burst costs a read or two rather than two per line.
    let running = false, again = false
    const soon = async () => {
      if (running) { again = true; return }
      running = true
      try { do { again = false; await refresh() } while (again) } finally { running = false }
    }
    const stop = events().listen({
      names: [...CORE_EVENTS, 'alert'],
      event: (name, data) => {
        if (name === 'alert') {
          // The bus raised something (a failed run, an aging match, a person's request): the bell's list grows now, and
          // a fresh alert is said the same way a change is — the system's notification when allowed, else the page's.
          const alert = data as { id?: number, topic?: string, title?: string, board?: string | null }
          if (typeof alert.id === 'number' && alert.id > busAt.current) {
            busAt.current = alert.id
            void readBus()
            const topic = alert.topic ?? 'attention'
            if (isTopic(topic)) {
              const note: Note = { topic, board: alert.board ?? `alert-${alert.id}`, title: alert.title ?? '通知', body: '' }
              const open = () => go(`#/p/${BUS_PAGE}`)
              if (!show(note, open) && prefs.get().enabled[topic]) ui.toast(note.title, '', { label: '去看', run: open })
            }
          }
          return
        }
        if (name === 'sessions-stopped') {
          // A backend's lease went back with the lock and ended these sessions with it (a console, a debug server):
          // the person who let go hears what it stopped, instead of finding a dead screen later.
          const gone = data as { board?: string, sessions?: string[] }
          if (gone.board && gone.sessions?.length) ui.toast(`释放了 ${gone.board}`, `实验室的租约还回去时结束了：${gone.sessions.join('、')}`)
          void soon()
          return
        }
        if (name === 'lab-ports') {
          // A cable plugged or unplugged is not something to interrupt a person with: the lab's boards and free ports
          // are read again on the changes that follow, and the page shows them where they belong.
          return
        }
        if (name === 'hello') return
        void soon()
      },
      // The stream is gone (this page cannot tell why, and boardd may be answering): read the state, and only a read
      // that fails marks the page disconnected.
      lost: soon,
      // boardd answers again: the page is connected, and what changed while the stream was out is read now.
      back: () => { setConnected(true); void soon() },
    })
    const tick = window.setInterval(refresh, 30_000)
    return () => { stop(); window.clearInterval(tick) }
  }, [refresh, readBus])
  useEffect(() => { const on = () => { setWhere(route()); setFull(false); window.scrollTo(0, 0) }; window.addEventListener('hashchange', on); return () => window.removeEventListener('hashchange', on) }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, .xterm, [role=dialog]') || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === '/' && where_.page === 'boards') { e.preventDefault(); document.getElementById('board-search')?.focus() }
      else if (where_.page === 'board' && (e.key === 'f' || e.key === 'F')) setFull(f => !f)
      // Escape never leaves the console: it is vim's key (F and the handle button do the same, and keep working).
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [where_.page, full])
  // What the stylesheet cannot know from the DOM: the page shown is a board's with a console on it (the console's own
  // colours, for what floats over it), and the console fills the window. A board with no serial ports draws no console,
  // so it is asked exactly as the board's page asks it before it draws one.
  const hasConsole = where_.page === 'board' && !!state?.boards.some(board => board.name === where_.arg && (board.chips.some(chip => chip.online || board.lab) || board.lab))
  useEffect(() => {
    document.body.classList.toggle('console-page', hasConsole)
    document.body.classList.toggle('console-full', where_.page === 'board' && full)
  }, [hasConsole, where_.page, full])

  // A failure the page reports is kept in the bell's list too, so it can be read again after the toast is gone.
  useEffect(() => ui.onNote(note => setNotes(list => [{ ...note, read: false }, ...list].slice(0, 100))), [ui])

  const openNotes = () => {
    setNotes(list => list.map(n => ({ ...n, read: true })))
    void readBus()
    // Opened is looked at: the bell goes quiet until something new is raised.
    const newest = bus[0]?.id ?? busSeen
    setBusSeen(newest)
    try { localStorage.setItem(BUS_SEEN, String(newest)) } catch {}
    ui.layer(close => <>
      <header><h2>通知</h2><span className="acts"><button className="pill sm icon" aria-label="关闭" onClick={close}><Icon name="x" /></button></span></header>
      <div className="list">{[...notes].reverse().map((n, i) => (
        <button key={`note-${i}`} className={`note${n.read ? '' : ' unread'}${n.celebrate ? ' party-note' : ''}`} onClick={() => { close(); if (n.celebrate) { ui.celebrate(<Celebration version={n.celebrate.version} revision={n.celebrate.revision} notes={n.celebrate.notes} close={() => ui.stopCelebrating()} />); return } if (!n.board.startsWith('page') && !n.board.startsWith('human-')) go(`#/board/${encodeURIComponent(n.board)}`) }}>
          <span className={`ic ${n.topic}`}>{n.celebrate ? <span aria-hidden='true'>🎉</span> : <Icon name={NOTE_ICON[n.topic] ?? 'bell'} />}</span><div><b>{n.title}</b><p>{n.body}</p><time>{hhmm(n.at)}</time></div>
        </button>
      ))}{bus.map(alert => (
        <button key={`bus-${alert.id}`} className={`note${seenAlert(alert) ? ' unread' : ''}`} onClick={() => { close(); go(`#/p/${BUS_PAGE}`) }}>
          <span className={`ic ${alert.topic}`}><Icon name={NOTE_ICON[alert.topic as Note['topic']] ?? 'bell'} /></span>
          <div><b>{alert.title}</b><p>{[alert.body, alert.board].filter(Boolean).join(' · ')}</p><time>{hhmm(alert.at)}{alert.delivered.length ? ` · ${alert.delivered.map(item => item.channel).join('、')}` : ''}</time></div>
        </button>
      ))}
      {!bus.length && !notes.length && <p className="sub empty-note">没有通知。</p>}</div>
      <div className="prefs"><NotifyPrefs /></div>
    </>, 'drawer')
  }

  const page = where_.page
  // A board's page is what the next press of the 板子 tab returns to: recorded as it opens, whichever way it was reached.
  useEffect(() => { if (page === 'board' && where_.arg) visitBoard(NAV_KEY, where_.arg) }, [page, where_.arg])
  // Which board's page the person is on, for a module whose floating view attaches to "this board" (a debugger).
  const boardInView = page === 'board' && where_.arg ? state?.boards.find(board => board.name === where_.arg) : undefined
  // Pressing 板子 leaves the address alone when it would not change (a hash set to itself fires nothing), so the
  // decision is made here: from a board, the overview; anywhere else, the board last looked at, when it still exists.
  // The brand is the page's mark, not a way through the lab: it does what the 板子 tab does, and its title says which
  // release this page is (the version a person is looking at, asked where they are, not in a settings page).
  const onBoards = (event: ReactMouseEvent) => {
    if (page === 'board') { event.preventDefault(); go('#/'); return }
    const name = lastBoard(NAV_KEY)
    if (!name) return
    event.preventDefault()
    if (!state?.boards.some(b => b.name === name)) { forgetBoard(NAV_KEY, name); go('#/'); return }
    go(`#/board/${encodeURIComponent(name)}`)
  }
  // The bell counts what was raised since this person last looked, page notices included.
  const unread = newAlerts + notes.filter(n => !n.read).length
  const attn = state?.attention ?? []
  const asks = openAsks(state)
  const [asking, setAsking] = useState<Set<number>>(() => new Set())
  const answerAsk = async (id: number, status: 'done' | 'canceled') => {
    setAsking(was => new Set([...was, id]))
    try { ui.toast((await resolveAsk(id, status)).message); settleAsk(`human-${id}`) }
    catch (error) { ui.fail('没能告诉对方', error) }
    finally { setAsking(was => { const next = new Set(was); next.delete(id); return next }); void refresh() }
  }
  for (const item of attn) if (!seen.current.has(item.target)) setTimeout(() => seen.current.add(item.target), 400)
  // Modules' own pages (the terminal, say) get a tab each, before settings.
  // A view that asks to float is a resource over every page, not a tab.
  const pages = state ? viewsFor(state, 'page').filter(view => !view.floating) : []
  const nav: Array<[string, string, number?]> = [['boards', '板子'], ...(state && !canDiscover(state) ? [] : [['discover', '发现', state?.proposals.filter(p => p.status === 'pending').length] as [string, string, number]]), ['history', '历史'],
    // The image markets get a tab once boardd has one set up.
    ...((state?.markets ?? []).length ? [['images', '镜像'] as [string, string]] : []),
    ...pages.map(view => [`p/${view.id}`, view.title ?? view.id] as [string, string]), ['api', 'API'], ['settings', '设置']]
  const me = state ? holder(state.you) : null
  // A board page fills the window and scrolls only inside itself (its console, its controls); any other page scrolls
  // in the document as before. The shell is a column either way, so a banner above the board takes its own height
  // instead of pushing the page past the window.
  return <div className={`shell${page === 'board' ? ' board' : ''}`}>
    <header className={`top${page === 'board' || page === 'p' ? ' wide' : ''}`}><div className="in">
      <a className="brand" href="#/" onClick={onBoards} title={served ? `boardlab ${served.version}（${served.revision.slice(0, 7)}）` : 'boardlab'}>Boardlab</a>
      <nav className="nav">{nav.map(([k, l, c]) => <a key={k} href={`#/${k}`} onClick={k === 'boards' ? onBoards : undefined} className={page === k || `${page}/${where_.arg}` === k || (k === 'boards' && page === 'board') ? 'on' : ''}>{l}{c ? <span className="cnt">{c}</span> : null}</a>)}</nav>
      <div className="right">
        {!connected && <span className="conn"><Icon name="warn" />与 boardd 断开，重试中…</span>}
        <button className="bell" aria-label="通知" onClick={openNotes}><Icon name="bell" />{unread ? <b>{unread}</b> : null}</button>
        {me && <HeaderMe name={me.name} you={state!.you} onOpen={() => go('#/settings')} />}
      </div>
    </div></header>
    {state && restoreWarning(state.restored) && <div className="banner"><div className="b restored"><Icon name="warn" /><div className="msg"><b>{restoreWarning(state.restored)!.title}</b> <span className="sub">{restoreWarning(state.restored)!.body}</span></div>
      <span className="acts"><button className="pill sm dark" onClick={() => void api.acknowledgeRestore().then(() => refresh()).catch(e => ui.fail('确认失败', e))}>知道了</button></span></div></div>}
    {state && attn.length > 0 && page !== 'board' && <div className="banner">{attn.map(item => <Banner key={item.target} item={item} state={state} fresh={!seen.current.has(item.target)} />)}</div>}
    {asks && asks.open > 0 && !(page === 'p' && where_.arg === ASK_PAGE) && <div className="banner">{asks.items.slice(0, 2).map(ask => (
      <div key={ask.id} className="b">
        <Icon name="hand" /><div className="msg"><b>{ask.title}</b>{ask.body ? ` ${oneLine(ask.body)}` : ''}{asks.open > 2 && ask === asks.items[0] ? <span className="sub"> · 共 {asks.open} 件待处理</span> : null}</div>
        <span className="acts"><button className="pill sm" onClick={() => go(`#/p/${ASK_PAGE}`)}>详情</button>
          <button className="pill sm dark" disabled={asking.has(ask.id)} onClick={() => void answerAsk(ask.id, 'done')}>{asking.has(ask.id) ? <span className="spin" /> : null}我做好了</button></span>
      </div>))}</div>}
    {state && (state.yields ?? []).length > 0 && <div className="banner">{state.yields.map(y => (
      <div key={y.id} className="b"><Icon name="hand" /><div className="msg"><b>{holder(y.holder).name}</b> 想用 <b>{upper(y.board)}</b>（{y.purpose}）· 拿锁的是你</div>
        <span className="acts"><button className="pill sm" onClick={() => void api.answerYield(y.board, 'deny').then(() => refresh()).catch(e => ui.fail('回答失败', e))}>继续用</button>
          <button className="pill sm dark" onClick={() => void api.answerYield(y.board, 'yield').then(() => refresh()).catch(e => ui.fail('回答失败', e))}>让出</button></span></div>))}</div>}
    {state && <FloatingViews state={state} board={boardInView?.name} />}
    <PanelLayer />
    <main className={connected ? '' : 'stale'}>
      {!state ? <div className="empty-state first-screen">{error ? <><p>连不上 boardd：{error}</p><button className="pill sm dark" onClick={() => void refresh()}>重试</button></> : <span className="spin" />}</div>
        : page === 'board' ? <BoardPage state={state} name={where_.arg} full={full} setFull={setFull} watched={watched} />
        : page === 'discover' ? <DiscoverPage state={state} open={name => go(`#/board/${encodeURIComponent(name)}`)} />
        : page === 'history' ? <HistoryPage state={state} refreshKey={refreshKey} initialBoard={where_.query.get('board') ?? ''} />
        : page === 'p' && pages.some(view => view.id === where_.arg) ? <ViewPage view={pages.find(view => view.id === where_.arg)!} />
        : page === 'images' ? <ImagesPage state={state} initial={{ market: where_.query.get('market') ?? '', soc: where_.query.get('soc') ?? '' }} />
        : page === 'api' ? <ApiPage />
        : page === 'settings' ? <SettingsPage state={state} theme={theme} onTheme={setTheme} onIdentity={() => void refresh()} focus={where_.arg} />
        : <HomePage state={state} watched={watched} open={name => go(`#/board/${encodeURIComponent(name)}`)} />}
    </main>
  </div>
}

/**
 * The page's last line of defence: a module's page part is loaded code the frontend does not own, so an error anywhere
 * below shows what happened, with a way back to the boards, instead of a blank page.
 */
class RootBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) { return { error } }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error('页面出错了', error, info.componentStack) }
  render() {
    if (!this.state.error) return this.props.children
    return <div className="empty-state first-screen">
      <p>页面出错了：{this.state.error.message}</p>
      <button className="pill sm dark" onClick={() => { location.hash = '#/'; this.setState({ error: null }) }}>回到板子</button>
    </div>
  }
}

/** Start the page with the distribution's module UIs. `loadMarket: false` for a test that passes the market's own. */
export function mountPage(uis: ModuleUi[], options: { loadMarket?: boolean } = {}) {
  registerModuleUis(uis)
  // Modules from a market bring their page parts at load; the page draws them with these once they are in. The shell
  // subscribes to the parts (`useModuleUis`), so one that arrives after the first draw redraws it: its tab appears, and
  // a page opened straight at `#/p/<module>` is drawn once its part is there. Nothing waits for the next state read.
  if (options.loadMarket !== false) void marketUis().then(parts => { if (parts.length) registerModuleUis([...uis, ...parts.map(part => part.ui)]) })
  createRoot(document.getElementById('root')!).render(<RootBoundary><UIProvider><Shell /></UIProvider></RootBoundary>)
}

/**
 * A theme's own look, by the page part that renders it (`<theme>.surface`): a whole look a person chooses in 设置 → 外观.
 * A theme registers itself from the page it was bundled into, and the shell calls `apply(on)` on the chosen one's
 * extras — the theme sets its own background, wallpaper and glass, and the page only draws the switch. A theme that is
 * not chosen is applied with `false`, which takes its look off the page. A frontend with no themed part has none, so
 * nothing but the standard look is ever applied.
 */
export interface ThemeExtras { apply(on: boolean): void }
const themes = new Map<string, ThemeExtras>()
export function registerTheme(id: string, extras: ThemeExtras) { themes.set(id, extras) }
/** The look a page part (`<theme>.surface`) asks the page to apply, or null for a part that is not a theme. */
export const themeExtras = (part: string) => themes.get(part) ?? null
