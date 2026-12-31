/**
 * The page's building blocks: icons, names, a board's state as the page shows it, and the toasts and layers (dialogs,
 * the drawer) every view uses. Plain React with the page's own CSS (styles.css), no component library.
 */
import { createContext, useContext, useEffect, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Attention, Board, Busy } from 'boardlab-core/shared/types.ts'
import { avatarOf, onAvatars } from './avatars.ts'
import { boardArt } from './art.ts'
import { insecureHelp, show } from '../../src/ui/notify.ts'

// ---------- icons ----------
const P: Record<string, string> = {
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  unlock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/>',
  power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.8 0"/>',
  zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
  term: '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
  rocket: '<path d="M4.5 16.5c-1.5 1.3-2 5-2 5s3.7-.5 5-2c.7-.8.7-2.1-.1-2.9a2.2 2.2 0 0 0-2.9-.1z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.9A12.9 12.9 0 0 1 22 2c0 2.7-.8 7.5-6 11a22.4 22.4 0 0 1-4 2z"/>',
  dl: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
  box: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/>',
  flash: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v4h10V4"/><path d="M12 11v6m-3-3 3 3 3-3"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>', back: '<path d="m15 18-6-6 6-6"/>', chev: '<path d="m9 18 6-6-6-6"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8"/>',
  hand: '<path d="M18 11V6a2 2 0 0 0-4 0v5M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-5.9-2.3l-3.6-3.6a2 2 0 0 1 2.8-2.8L7 15"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  plug: '<path d="M12 22v-5M9 8V2M15 8V2M18 8v5a6 6 0 0 1-12 0V8z"/>', offline: '<path d="M12 22v-4M9 8V2M15 8V2M18 8v3a6 6 0 0 1-1.7 4.2"/><path d="m3 3 18 18"/>', radar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 12 19 5"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  server: '<rect x="2" y="3" width="20" height="8" rx="2"/><rect x="2" y="13" width="20" height="8" rx="2"/><path d="M6 7h.01M6 17h.01"/>',
  expand: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>', shrink: '<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  check: '<path d="M20 6 9 17l-5-5"/>', clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', queue: '<path d="M3 6h18M3 12h12M3 18h7"/>',
  rebuild: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>', eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  warn: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.6-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.6V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.6h.1a1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.6 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.6 1z"/>',
  doc: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  mark: '<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  camera: '<path d="M4 8a2 2 0 0 1 2-2h1.6l1.2-1.8a1 1 0 0 1 .8-.4h4.8a1 1 0 0 1 .8.4L16.4 6H18a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><circle cx="12" cy="12.5" r="3.3"/>', link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
}
export function Icon({ name, className = '' }: { name: string, className?: string }) {
  return <svg className={`i ${className}`} viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={{ __html: P[name] ?? '' }} />
}

// ---------- names ----------
/** Long text cut in the middle, so both ends stay readable. */
export const middle = (text: string, max: number) => text.length <= max ? text : `${text.slice(0, Math.ceil(max / 2) - 1)}…${text.slice(-Math.floor(max / 2))}`
let prefix = ''
/** Boards display in upper case; the prefix every board of one backend shares (`lab-a-…`) is dropped. */
export function setBoards(boards: Board[]) { const ps = new Set(boards.map(b => /^([a-z]+)-/.exec(b.name)?.[1])); prefix = ps.size === 1 && [...ps][0] ? `${[...ps][0]}-` : '' }
export const upper = (name: string) => (prefix && name.startsWith(prefix) ? name.slice(prefix.length) : name).toUpperCase()
/**
 * Agents name themselves `<kind>:<task>` (claude, codex, opencode, dsh, …); people are `user:<name>`. Each agent kind
 * carries its own hue — the tool's own colour where it has one — so a wall of cards is told apart by colour, never by a
 * grey; a person is ink. An unknown kind still gets a hue of its own, derived from its name.
 */
const AGENTS: Record<string, { label: string, hue: string }> = {
  claude: { label: 'Claude', hue: '#d97757' }, codex: { label: 'Codex', hue: '#10a37f' },
  copilot: { label: 'Copilot', hue: '#38bdf8' }, opencode: { label: 'OpenCode', hue: '#14b8a6' },
  dsh: { label: 'dsh', hue: '#8b5cf6' }, gemini: { label: 'Gemini', hue: '#4285f4' },
  cursor: { label: 'Cursor', hue: '#f59e0b' }, boardlab: { label: 'boardlab', hue: '#3e6ae1' },
}
export function holder(id: string) {
  const at = id.indexOf(':'); const kind = at >= 0 ? id.slice(0, at) : 'user', name = at >= 0 ? id.slice(at + 1) : id
  const known = AGENTS[kind]
  return { kind, name, agent: kind !== 'user', label: known?.label ?? kind, hue: known?.hue ?? agentHue(kind) }
}
/** A hue for an agent kind the map does not know, so it still stands apart from the greys. */
function agentHue(s: string) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return `hsl(${h} 52% 46%)` }
/**
 * The picture kept for a person in this browser, redrawn whenever one is added or removed (`onAvatars`). The caller
 * decides whose picture it may show: `Who` keeps it to the name this browser acts under, and the header shows this
 * person's own.
 */
export function useAvatar(name: string): string | null {
  const [, redraw] = useReducer(n => n + 1, 0)
  useEffect(() => onAvatars(redraw), [])
  return avatarOf(name)
}
export function Who({ id, you, full = false, max = 18, tag = true }: { id: string, you: string, full?: boolean, max?: number, tag?: boolean }) {
  const h = holder(id)
  // A person's own picture is kept for the name this browser acts under; anyone else's initials stand in.
  const avatar = useAvatar(h.name)
  const picture = !h.agent && h.name === holder(you).name ? avatar : null
  return (
    <span className="who" title={id} style={h.agent ? { ['--ag' as string]: h.hue } : undefined}>
      {/* A person is the page's ink — colour is the agents' own, so a card's hue says who is a person and who is a tool. */}
      {h.agent ? <span className={`av agent k-${h.kind}`}><Icon name="spark" /></span>
        : picture ? <img className="av pic" src={picture} alt="" /> : <span className="av">{h.name[0]}</span>}
      <span className="nm2">{id === you ? '你' : full ? h.name : middle(h.name, max)}</span>
      {h.agent && tag && <span className={`kind k-${h.kind}`}>{h.label}</span>}
    </span>
  )
}

/** Where a board sits: a lab board's `<lab>/<host>/<slot>`, or a local slot. A lab board is never "本机", even when its
 *  slot ref is malformed (a lab that failed to load leaves a board whose slot ref no longer has three parts). */
export function slotOf(b: Board) {
  const p = (b.slotRef ?? '').split('/')
  if (p.length === 3) return { lab: p[0]!, host: p[1]!, slot: p[2]! }
  // A board a lab listed (its backend is a lab) belongs to that lab; put it under the lab's name with an empty host
  // rather than showing it as this machine's own.
  if (b.source === 'lab' && b.backend) return { lab: b.backend, host: b.backend, slot: b.slotLabel ?? '—' }
  return { lab: 'local', host: '本机', slot: b.slot != null ? `槽位 ${b.slot}` : '—' }
}
export const where = (b: Board) => { const { host, slot } = slotOf(b); return `${host} · ${slot}` }

/**
 * A board's slot as a person names it to find the board (`CoM260-GPIO/s1`, the lab's own reference): a page that lists
 * what happened to many boards leads with this, because a slot is where a person walks to and a name may have changed.
 * A board in no lab and no slot number has nothing to give but its name.
 */
export const slotRefOf = (b: Board) => b.slotRef ?? (b.slot != null ? `slot:${b.slot}` : b.name)

/**
 * The reference to a board by its slot, for what is not on the page any more (a history row). `boards` is the page's
 * own list: a board still there is named by its real slot; one gone since keeps the slot it was last registered in; a
 * board of no lab and no slot is still its name.
 */
export function slotRefFor(name: string, boards: readonly Board[]): string {
  const board = boards.find(item => item.name === name)
  return board ? slotRefOf(board) : name
}

/** A board's drawing for a card's background, when this frontend has one (see art.ts); the card fades it into its tile. */
export function CardArt({ board }: { board: Board }) {
  const art = boardArt(board.product, board.soc)
  return art ? <div className="art" style={{ backgroundImage: `url(${art.large})` }} aria-hidden="true" /> : null
}
/**
 * The small drawing beside a name that has no card of its own (a list row, a page title, the switcher). A board whose
 * model this frontend has no drawing for gets a generic board glyph, so every name keeps the same leading mark.
 */
export function ArtIcon({ board, className = 'bart' }: { board: Board, className?: string }) {
  const art = boardArt(board.product, board.soc)
  return art
    ? <span className={className} style={{ backgroundImage: `url(${art.icon})` }} aria-hidden="true" />
    : <svg className={`i ${className === 'bart' ? 'bart bart-generic' : className}`} viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" /><path d="M9 7h6M9 10.5h6" /><circle cx="12" cy="16" r="1.6" /></svg>
}

// ---------- time ----------
export function age(iso: string | null | undefined) {
  if (!iso) return '—'
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000))
  if (s < 60) return `${s} 秒`; if (s < 3600) return `${Math.floor(s / 60)} 分钟`
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h < 24 ? `${h} 小时${m ? ` ${m} 分` : ''}` : `${Math.floor(h / 24)} 天`
}
export function clock(iso: string) { const s = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000)); const p = (n: number) => String(n).padStart(2, '0'); return `${Math.floor(s / 3600)}:${p(Math.floor(s % 3600 / 60))}:${p(s % 60)}` }
export const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
export const fmtAt = (iso: string) => new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
/** Re-render every second, for clocks and ages. */
export function useTick(ms = 1000) { const [, set] = useState(0); useEffect(() => { const t = window.setInterval(() => set(n => n + 1), ms); return () => window.clearInterval(t) }, [ms]) }
export function Ticking({ fn }: { fn: () => string }) { useTick(); return <>{fn()}</> }

// ---------- a board's state ----------
/** A console that has been offline this long is 掉线: no longer retried on its own, the page offers 重连 instead. */
export const OFFLINE_MS = 5 * 60_000
export type Lock = 'free' | 'mine' | 'busy' | 'lab' | 'empty'
export interface Model {
  lock: Lock, key: Lock | 'attn' | 'gone' | 'offline', word: string, tone: '' | 'ok' | 'warn' | 'bad' | 'yours', mine: boolean
  /** The panel is this person's to operate: they hold the lock, or they are stepping in on it for one action. */
  own: boolean
  /** A person stepped in on this board for one action: the panel is theirs until that action ends (its lock is not). */
  forced: boolean
  holder: string | null, since: string | null, purpose: string | null, queued: number, canConfirm: boolean
  flags: { attn: string | null, gone: boolean, busy: Busy | null, progress: string | null, booting: string | null, pct: number | null, offline: boolean, dropped: boolean, offlineSince: string | null, error: string | null, lapsedAt: string | null, stale: NonNullable<Board['lab']>['stale'] }
}
/**
 * The lock is the main state (free / yours / someone else's / the lab's / an empty slot). Waiting for a person, a lost
 * console and a running job are flags on top of it, so whoever holds the board keeps their lock actions.
 */
/** What boardd says waits on a board now (`state.attention`), or null. */
const waiting = (target: string) => (currentAttention ?? []).find(item => item.target === target)?.message ?? null
let currentAttention: Attention[] | null = null
/** The page tells the model each state read: what waits for a person, as boardd reports it. */
export function setAttention(items: Attention[]) { currentAttention = items }

export function model(b: Board, you: string): Model {
  const lab = b.lab, l = b.lease, mine = !!l && l.holder === you, q = b.waiters.findIndex(w => w.holder === you)
  // A person stepping in reads as theirs to operate for one action (the lock stays the holder's), says so, and ends by
  // itself. Its operations are let through below like a holder's.
  const stepIn = !!b.stepping && b.stepping === you
  const forced = stepIn
  const own = mine || stepIn
  // A person stepping in is not the lock's holder, so the lock reads as someone else's while the panel is theirs (`own`).
  const lock: Lock = lab?.empty ? 'empty' : mine ? 'mine' : l ? 'busy' : lab?.heldBy ? 'lab' : 'free'
  // What boardd is doing to the board (its own operation, or a lab's job) is one in-between state with its latest line.
  const busy = b.busy ?? null
  const progress = lab?.progress ?? (busy ? `${busy.label}${busy.line ? `：${busy.line}` : '…'}` : null)
  // Of those, a boot running (boardd's, or one the lab reports when boardd has no run of its own): what the boot
  // control spins for. A flash is its own run kind, so it never spins the boot control.
  const booting = busy ? busy.kind === 'boot' || busy.kind === 'stage' ? progress : null : lab?.progress ?? null
  const pct = /(\d+)%/.exec(progress ?? '')?.[1]
  const stale = lab?.stale ?? null
  // A board whose lab is unreachable is not known to be usable now: its last listing was some time ago, not now.
  const live = !lab?.empty && !lab?.slotGone
  const offline = live && b.chips.length > 0 && !b.chips.some(c => c.online)
  const lost = offline || (live && !!stale)
  // Since when the board's console has been gone, as far as boardd can tell: when it was first listed offline (lab
  // reachable), or since the last listing that came through (lab unreachable).
  const offlineSince = !lost ? null : offline ? (b.serialOfflineSince ?? (stale ? b.lastSeenAt : null)) : (b.lastSeenAt ?? b.serialOfflineSince ?? null)
  const dropped = lost && !!offlineSince && Date.now() - Date.parse(offlineSince) >= OFFLINE_MS
  const flags = {
    attn: waiting(b.name) ?? lab?.attention ?? null, gone: !!lab?.slotGone, busy, progress, booting, pct: pct != null ? Number(pct) : null,
    offline, dropped, offlineSince, error: lab?.leaseError ?? null,
    lapsedAt: lab?.leaseLapsedAt ?? null,
    stale,
  }
  // Offline or unreachable never reads as 空闲: a free card wears the offline state (掉线 once gone > 5 min), and a held
  // one keeps its holder's state until it is 掉线.
  const key = lock === 'empty' ? 'empty' : flags.attn ? 'attn' : flags.gone ? 'gone' : dropped ? 'offline' : lock === 'free' && lost ? 'offline' : lock
  const word = flags.attn ? '等人操作' : flags.gone ? '串口离线' : dropped ? '掉线' : forced ? '强制接管中' : busy ? busy.label : lock === 'empty' ? '空槽位' : flags.progress ? (mine ? '运行中' : '忙碌中')
    : b.mode === 'resetting' ? '复位中' : lost ? (offline ? '串口不在线' : '实验室连不上') : { mine: '你在用', busy: '使用中', lab: '实验室主机占用', free: '空闲' }[lock]
  const tone = flags.attn ? 'warn' : flags.gone || lost ? 'bad' : ({ free: 'ok', mine: 'yours', busy: '', lab: '', empty: '' } as const)[lock]
  return { lock, key, word, tone, mine, own, forced, holder: l?.holder ?? lab?.heldBy ?? null, since: l?.startedAt ?? null, purpose: l?.purpose ?? null, queued: q >= 0 ? q + 1 : 0, canConfirm: !!lab?.canConfirm, flags }
}

// ---------- toasts and layers ----------
interface Toast { id: number, title: string, body?: string, error?: boolean, action?: { label: string, run: () => void } }
interface UI {
  toast(title: string, body?: string, action?: Toast['action']): void
  /** An action that failed: a toast, and (unless `quiet`) the operating system's notification centre. */
  fail(title: string, error: unknown, quiet?: boolean): void
  /** Called with every note kept for the drawer (a failure the page reported), so the shell can log it too. */
  onNote(listener: ((note: { topic: 'failed', board: string, title: string, body: string, at: string }) => void) | null): void
  /** A dialog (or the drawer); `render` gets a close function. */
  layer(render: (close: () => void) => ReactNode, kind?: 'dialog' | 'wide' | 'drawer'): void
  close(): void
  /** Full-screen layers over everything (a celebration); the page is not covered by the dialog's scrim. */
  celebrate(node: ReactNode): void
  stopCelebrating(): void
}
/** Whether this key has not been told in the last minute: the same failure stays one notification. */
const told = new Map<string, number>()
function due(key: string): boolean {
  const now = Date.now(), last = told.get(key)
  if (last !== undefined && now - last < 60_000) return false
  told.set(key, now)
  // The map only holds what failed lately; drop the old keys as it grows.
  if (told.size > 200) for (const [k, at] of told) if (now - at >= 60_000) told.delete(k)
  return true
}

const Ctx = createContext<UI>(null!)
export const useUI = () => useContext(Ctx)
/** The purpose boardd gives the lock a person forces a board into their hands with (`locks.ts`'s TAKEOVER). */
export const FORCE_TAKEN = '强制接管'
let seq = 0
let noteListener: ((note: { topic: 'failed', board: string, title: string, body: string, at: string }) => void) | null = null
/** What Tab may move through inside a layer: its links, buttons, inputs and anything else focusable, in document order. */
function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')]
    .filter(el => el.offsetParent !== null || el === document.activeElement)
}

export function UIProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const [layer, setLayer] = useState<{ render: (close: () => void) => ReactNode, kind: string } | null>(null)
  const [party, setParty] = useState<ReactNode>(null)
  const drop = (id: number) => setToasts(list => list.filter(t => t.id !== id))
  // A toast's own timer: cleared when the page goes away (or a test's window does), so a timer never fires into a
  // component that is no longer mounted.
  const timers = useRef(new Set<number>())
  useEffect(() => () => { for (const id of timers.current) window.clearTimeout(id); timers.current.clear() }, [])
  const ui: UI = {
    toast(title, body, action) {
      const id = ++seq
      setToasts(list => [...list.slice(-3), { id, title, body, action }])
      const timer = window.setTimeout(() => { timers.current.delete(timer); drop(id) }, action ? 8000 : 4000)
      timers.current.add(timer)
    },
    fail(title, error, quiet = false) {
      const body = error instanceof Error ? error.message : String(error)
      // A failure also reaches the operating system, so a person who is not looking at the page still sees it (`quiet`
      // is for what went nowhere but is not a failure: a name that is not allowed, a lock someone else just took). The
      // same failure within a minute is one notification (a poll that keeps failing is not a stream of them); the
      // page's toast still shows every one. The topic has its own switch in the notification settings.
      const one = !quiet && due(`fail|${title}|${body}`)
      if (one) show({ topic: 'failed', board: 'page', title, body })
      // The drawer keeps a failure too, at most one a minute per failure, so it can be read again.
      if (one) noteListener?.({ topic: 'failed', board: 'page', title, body, at: new Date().toISOString() })
      const id = ++seq; setToasts(list => [...list.slice(-3), { id, title, body, error: true }])
    },
    onNote(listener) { noteListener = listener },
    layer(render, kind = 'dialog') { setLayer({ render, kind }) },
    close() { setLayer(null) },
    celebrate(node) { setParty(node) },
    stopCelebrating() { setParty(null) },
  }
  const layerEl = useRef<HTMLDivElement | null>(null)
  // What had focus before a layer opened, so closing it puts focus back where a person left it.
  const restore = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && layer) { e.stopPropagation(); setLayer(null) } }
    window.addEventListener('keydown', onKey, true)
    // A dialog is modal: Tab keeps moving inside it, never out to the page behind (accessibility: focus never leaves a
    // modal). The search for the first control is a moment after mount, because the dialog's body renders with it.
    const trap = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !layer || !layerEl.current) return
      const focusable = focusables(layerEl.current)
      if (!focusable.length) return
      const first = focusable[0]!, last = focusable[focusable.length - 1]!
      const active = document.activeElement as HTMLElement | null
      const inside = !!active && layerEl.current.contains(active)
      if (e.shiftKey && (!inside || active === first)) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && (!inside || active === last)) { e.preventDefault(); first.focus() }
    }
    window.addEventListener('keydown', trap, true)
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('keydown', trap, true) }
  }, [layer])
  // Focus goes into the layer when it opens and back to what had it when it closes.
  useEffect(() => {
    if (!layer) return
    restore.current = document.activeElement as HTMLElement | null
    const id = window.setTimeout(() => {
      const el = layerEl.current
      if (!el) return
      // The dialog's own title names it for a screen reader: its first h2 becomes the layer's accessible name.
      const title = el.querySelector('h2')
      if (title) { if (!title.id) title.id = `layer-title-${(seq = seq + 1)}`; el.setAttribute('aria-labelledby', title.id) }
      if (!el.contains(document.activeElement)) focusables(el)[0]?.focus()
    }, 0)
    return () => { window.clearTimeout(id); if (restore.current && restore.current.isConnected) restore.current.focus() }
  }, [layer])
  return (
    <Ctx.Provider value={ui}>
      {children}
      {layer && <><div className="scrim" onClick={() => setLayer(null)} /><div ref={layerEl} className={layer.kind === 'drawer' ? 'drawer' : `dialog${layer.kind === 'wide' ? ' wide' : ''}`} role="dialog" aria-modal="true">{layer.render(() => setLayer(null))}</div></>}
      {party}
      <div className="toasts" aria-live="polite">{toasts.map(t => (
        <div key={t.id} className={`toast${t.error ? ' error' : ''}`}>
          {t.error && <Icon name="warn" />}
          <div className="tx"><b>{t.title}</b>{t.body && <span>{t.body}</span>}</div>
          {t.action && <button className="pill" onClick={() => { t.action!.run(); drop(t.id) }}>{t.action.label}</button>}
          {t.error && <button className="pill icon" aria-label="关闭" onClick={() => drop(t.id)}><Icon name="x" /></button>}
        </div>
      ))}</div>
    </Ctx.Provider>
  )
}

/** A confirmation: title, what will happen, the button; `reason` asks for a line the other side will see. */
export function Confirm({ title, children, ok, danger, reason, onOk, close }: { title: string, children: ReactNode, ok: string, danger?: boolean, reason?: string, onOk: (reason: string) => void, close: () => void }) {
  const [text, setText] = useState('')
  return (
    <>
      <h2>{title}</h2><div className="lead">{children}</div>
      {reason && <label className="field">{reason}<input className="input" autoFocus value={text} onChange={e => setText(e.target.value)} /></label>}
      <div className="foot"><button className="pill" onClick={close}>取消</button>
        <button className={`pill ${danger ? 'danger' : 'dark'}`} disabled={!!reason && !text.trim()} onClick={() => { close(); onOk(text.trim()) }}>{ok}</button></div>
    </>
  )
}

// ---------- one state for the page ----------
// boardd's state is the model: every view derives from the latest copy. An action re-reads it as soon as it ends
// (not only when boardd's events arrive), and what this page has asked for and not yet heard back is shared by every
// view of the board, so a card, its row and the board page agree.
let refresher: () => Promise<void> = async () => {}
export const setRefresher = (fn: () => Promise<void>) => { refresher = fn }
export const refreshNow = () => refresher()
// A person answered what waited for them (a board's 我操作好了, an ask's 我做好了): the shell marks the matching bell
// note read and takes its system notification back, whichever view made the answer.
let settle: (key: string) => void = () => {}
export const setSettler = (fn: (key: string) => void) => { settle = fn }
export const settleAsk = (key: string) => settle(key)
const NONE: readonly string[] = []
const asked = new Map<string, readonly string[]>(), watchers = new Set<() => void>()
/** This page asked boardd for `key` on `board` (`on`), or heard back from it; several can be waited on at once. */
export function setAsked(board: string, key: string, on: boolean) {
  const now = asked.get(board) ?? NONE, at = now.indexOf(key)
  const next = on ? [...now, key] : at < 0 ? now : [...now.slice(0, at), ...now.slice(at + 1)]
  if (next.length) asked.set(board, next); else asked.delete(board)
  watchers.forEach(watch => watch())
}
const watchAsked = (watch: () => void) => { watchers.add(watch); return () => { watchers.delete(watch) } }
/** What this page asked boardd to do to `board` and is still waiting on, oldest first. */
export const useAsked = (board: string) => useSyncExternalStore(watchAsked, () => asked.get(board) ?? NONE)

/** Run a boardd call with the button spinning; failures show boardd's message. */
export function useRun() {
  const ui = useUI()
  const [busy, setBusy] = useState<string | null>(null)
  const run = async (key: string, label: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(key)
    try { await fn(); ui.toast(done ?? `${label}：好了`) } catch (error) { ui.fail(`${label}失败`, error) } finally { await refreshNow().catch(() => {}); setBusy(null) }
  }
  return { busy, run }
}

export const copyText = async (ui: UI, text: string, ok: string) => {
  try { await navigator.clipboard.writeText(text); ui.toast(ok, text) } catch {
    // An insecure page, or a browser that wants a click of its own: offer the same text through the old way, then
    // say how to make copy work without asking.
    const area = document.createElement('textarea')
    area.value = text; area.setAttribute('readonly', ''); area.style.cssText = 'position:fixed;top:-1000px;opacity:0'
    document.body.appendChild(area); area.select()
    let copied = false
    try { copied = document.execCommand('copy') } catch {}
    area.remove()
    if (copied) { ui.toast(ok, text); return }
    const help = insecureHelp()
    ui.fail('复制不了', help
      ? (help.firefox
        ? `浏览器不给 http 页面写剪贴板。让浏览器把这个地址当成安全页面后就能复制：about:config 里把 security.insecure_origin_as_secure.allowlist 设成 ${help.origin}，重启浏览器。现在是：${text}`
        : `浏览器不给 http 页面写剪贴板。让浏览器把这个地址当成安全页面后就能复制：地址栏打开 ${help.page}，在 Insecure origins treated as secure 里填 ${help.origin}，重启浏览器。现在是：${text}`)
      : `浏览器不让写剪贴板，手动复制：${text}`)
  }
}
