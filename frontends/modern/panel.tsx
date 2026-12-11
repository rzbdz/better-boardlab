/**
 * A module's floating panel, opened by a white button with a shadow, for a module that asked for one with
 * `custom('<module>.panel', data, fallback)`. A panel is a surface over the whole page rather than a part of one
 * board's narrow side panel: a debugger, a bench tool, something a person carries around while working. The window can
 * be dragged, resized, folded and closed; its place and size are kept in this browser.
 *
 * It knows no module: what a panel holds is the `fallback` the module gave — the same elements every frontend renders
 * inline — so this file is only the window.
 */
import { Component, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ErrorInfo, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Element } from '../../src/ui/contract.ts'
import { Icon } from './kit.tsx'

interface Place { x: number, y: number, w: number, h: number, open: boolean }
const KEY = (id: string) => `boardlab.panel.${id}`
const MIN = { w: 360, h: 220 }

function load(id: string): Place | null {
  try {
    const raw = localStorage.getItem(KEY(id))
    if (!raw) return null
    const place = JSON.parse(raw) as Partial<Place> | null
    // A place saved by an older page (or a hand-edited one) may miss a number: a window always needs all of them.
    const num = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback
    if (!place || typeof place !== 'object') return null
    return {
      x: num(place.x, Math.max(24, window.innerWidth - 560)), y: num(place.y, 72),
      w: Math.max(MIN.w, num(place.w, 520)), h: Math.max(MIN.h, num(place.h, 460)),
      open: place.open !== false,
    }
  } catch { return null }
}
function save(id: string, place: Place) { try { localStorage.setItem(KEY(id), JSON.stringify(place)) } catch { /* private window */ } }

/**
 * The window over the page: drawn at the page's root, not inside the board's side panel, because it is not part of the
 * board — it is a debugger resource that happens to be attached to this board right now. A panel whose content throws
 * shows the error in the window; it never takes the page down with it.
 */
export function PanelOverlay({ button, open, id, title, body, tools, veil, onClose, wide, bodyClass }: { button: ReactNode, open: boolean, id: string, title: string, body: ReactNode, tools?: ReactNode, veil?: ReactNode, onClose: () => void, wide?: boolean, bodyClass?: string }) {
  return createPortal(
    <PanelBoundary title={title}>
      {button}
      {/* Mounted from the first time it is opened until its view leaves the page: closing it only hides it, so what it
          holds — a shell's connection and screen — is still there when it is opened again, rather than reconnecting and
          redrawing the whole screen. It is drawn on the first open, not before, so a window nobody asked for does not
          start its streams. */}
      <FloatingPanel id={id} title={title} body={body} tools={tools} veil={veil} onClose={onClose} wide={wide} bodyClass={bodyClass} open={open} />
    </PanelBoundary>,
    document.body)
}

export class PanelBoundary extends Component<{ title: string, children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) { return { error } }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error(`面板「${this.props.title}」出错了`, error, info.componentStack) }
  render() {
    if (!this.state.error) return this.props.children
    return <div className="float-panel-error" role="dialog" aria-label={`${this.props.title}（出错）`}>
      <p><b>面板没能画出来</b></p>
      <p className="sub">页面其余部分不受影响。</p>
      <pre>{this.state.error.message}</pre>
    </div>
  }
}

interface Spot { x: number, y: number }
/** A button's box on the page, measured once it is drawn (`w`/`h` fall back to the pill's size before then). */
interface Box { x: number, y: number, w: number, h: number }
const BUTTON_H = 28
const BUTTON_W = 96
/** The gap between buttons laid out in a row: how far the next one starts past the last. */
const STEP = 8
const PAD = 8
/** The margin between the row and the console's own left and bottom edges: the console's padding, so the row reads as
 *  part of it rather than as something dropped on the corner. */
const EDGE = PAD + 4

/**
 * The row's own height: a button at rest with its `EDGE` below it, or — when the console shows its hint line (the "没拿锁
 * 也能输入" pill, `.ro`) — centred on that line. The hint is the console's last row and the row of controls belongs on it:
 * laid along the output's bottom edge instead, the buttons floated a hint-line above the one label a person compares them
 * with. `null`: no console pane on this page, so the window's bottom edge.
 */
function restY(pane: { top: number, bottom: number, hint: { top: number, bottom: number } | null } | null, h: number): number {
  if (!pane) return Math.max(PAD, window.innerHeight - h - EDGE)
  if (pane.hint) return Math.max(pane.top, Math.min(pane.bottom - h, (pane.hint.top + pane.hint.bottom) / 2 - h / 2))
  return Math.max(pane.top, pane.bottom - h - EDGE)
}
/**
 * Where a button is drawn before its first layout (`buttonLayout` runs in a layout effect, before the paint): at the
 * console's bottom-left corner, on the hint line when there is one, the same place the row puts it. A page with no
 * console pane (the overview) uses the window's bottom-left corner.
 */
function anchorSpot(): Spot {
  const box = paneBox()
  return { x: (box ? box.left : 0) + EDGE, y: restY(box, BUTTON_H) }
}
function boxAt(spot: Spot, w: number, h: number): Box { return { x: spot.x, y: spot.y, w, h } }
// Two pills come no closer than `PAD` in either direction: one that only just misses is still two labels read as one.
function clash(a: Box, b: Box) {
  return a.x < b.x + b.w + PAD && a.x + a.w + PAD > b.x && a.y < b.y + b.h + PAD && a.y + a.h + PAD > b.y
}

/**
 * The box the buttons are laid out in: the console pane (`.con`), with the hint line inside it when the console shows one
 * — the row sits on that line, bottom-left. Measuring the serial output instead put the row one hint above the label a
 * person saw at the pane's bottom. `null`: no pane on this page.
 */
function paneBox(): { left: number, top: number, bottom: number, hint: { top: number, bottom: number } | null } | null {
  const con = document.querySelector('.con')
  const box = con?.getBoundingClientRect()
  if (!box || box.width <= 0 || box.height <= 0) return null
  const hintBox = con!.querySelector('.ro')?.getBoundingClientRect()
  return { left: box.left, top: box.top, bottom: box.bottom, hint: hintBox && hintBox.width > 0 && hintBox.height > 0 ? { top: hintBox.top, bottom: hintBox.bottom } : null }
}
/**
 * The page's floating buttons, arranged as one set along the console pane's bottom edge. Each button registers with its
 * type and whether a person dragged it in this visit; the arrangement places the dragged ones where they were left, then
 * lays the rest out in a row at the pane's bottom-left, left to right, `STEP` apart, wrapping to a row above only when
 * the window is too narrow to hold them. The order is the types' names — the same on every reload.
 *
 * The row is computed from the pane's box as it is now, every time: nothing of it is remembered, so a reload starts from
 * the corner, and a pane that moved or resized since the last layout (the console's full view, the side panel opening, a
 * window resize) can never leave the row where the old pane put it. When the window is too short to stack rows above the
 * bottom, the row starts from the pane's top and grows down, so no button is off the screen.
 */
const buttonLayout = {
  entries: new Map<string, { el: HTMLButtonElement | null, moved: Spot | null }>(),
  places: new Map<string, Spot>(),
  listeners: new Set<() => void>(),
  observer: null as ResizeObserver | null,
  mutations: null as MutationObserver | null,
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } },
  snapshot() { return this.places },
  register(type: string, el: HTMLButtonElement | null, moved: Spot | null) {
    this.entries.set(type, { el, moved })
    if (this.entries.size === 1) this.watch(true)
    this.relayout()
    return () => {
      this.entries.delete(type)
      if (this.entries.size === 0) this.watch(false)
      this.relayout()
    }
  },
  /** Watch the window and the console pane while buttons are on the page (`on`) or stop. */
  watch(on: boolean) {
    if (on) window.addEventListener('resize', onResize)
    else window.removeEventListener('resize', onResize)
    this.observer?.disconnect(); this.observer = null
    this.mutations?.disconnect(); this.mutations = null
    if (on) {
      const con = document.querySelector('.con')
      if (con && typeof ResizeObserver !== 'undefined') {
        // The row follows the pane changing size without the window doing so (the console's full view).
        this.observer = new ResizeObserver(onResize); this.observer.observe(con)
      }
      // The hint line (`.ro`) is the row the buttons sit on. It stays mounted on a board with a console, but it mounts
      // and leaves with the board's tab and its console, and the pane's box does not change with either: the row must
      // not be left where the line used to be.
      if (con && typeof MutationObserver !== 'undefined') {
        // The pane's own children — the console's tabs, the hint mounting or leaving — and the hint's words inside it: the
        // hint stays mounted now, but its text changes with the lock and its box with it, and the row is anchored on it.
        // The hint's subtree is small; the terminal's rows are not in it, so a board printing lines never moves these
        // buttons.
        this.mutations = new MutationObserver(onResize)
        this.mutations.observe(con, { childList: true })
        const hint = con.querySelector('.ro')
        if (hint) this.mutations.observe(hint, { childList: true, subtree: true, characterData: true })
      }
    }
  },
  relayout() {
    const pane = paneBox()
    const win = { w: document.documentElement.clientWidth || window.innerWidth, h: window.innerHeight }
    const next = new Map<string, Spot>()
    const taken: Box[] = []
    const measured = (el: HTMLButtonElement | null) => {
      const rect = el?.getBoundingClientRect()
      return { w: rect && rect.width > 0 ? rect.width : BUTTON_W, h: rect && rect.height > 0 ? rect.height : BUTTON_H }
    }
    const types = [...this.entries.keys()].sort()
    // Dragged buttons are placed as they were left, and are obstacles the rest arrange around.
    for (const type of types) {
      const entry = this.entries.get(type)!
      if (!entry.moved) continue
      const { w, h } = measured(entry.el)
      const spot = {
        x: Math.max(PAD, Math.min(win.w - w - PAD, entry.moved.x)),
        y: Math.max(PAD, Math.min(win.h - h - PAD, entry.moved.y)),
      }
      next.set(type, spot)
      taken.push(boxAt(spot, w, h))
    }
    const free = types.filter(type => !this.entries.get(type)!.moved)
    if (free.length) {
      const left = pane ? pane.left : 0
      const top = pane ? Math.max(PAD, pane.top) : PAD
      const x0 = left + EDGE
      let x = x0, y = restY(pane, BUTTON_H), rowH = BUTTON_H
      // No room for a row above the bottom: the rows start at the pane's top and grow down from there.
      const down = y < top
      if (down) y = top
      for (const type of free) {
        const { w, h } = measured(this.entries.get(type)!.el)
        // Wrap when this button would run off the window's right edge (never past the left one).
        if (x > x0 && x + w + PAD > win.w) { x = x0; y += down ? rowH + PAD : -(rowH + PAD); rowH = BUTTON_H }
        // Skip a place a dragged button already takes: step right past it rather than lay one on top.
        while (x + w + PAD <= win.w && taken.some(box => clash(boxAt({ x, y }, w, h), box))) {
          if (x + w + STEP + PAD > win.w) { x = x0; y += down ? rowH + PAD : -(rowH + PAD); rowH = BUTTON_H } else x += STEP
        }
        rowH = Math.max(rowH, h)
        const spot = { x, y: Math.max(top, Math.min(win.h - h - PAD, y)) }
        next.set(type, spot)
        taken.push(boxAt(spot, w, h))
        x += w + STEP
      }
    }
    // The snapshot is replaced only when it really changed: `useSyncExternalStore` compares it by identity, and a new
    // map on every resize tick would redraw every window frame for nothing.
    let changed = next.size !== this.places.size
    if (!changed) for (const [type, spot] of next) {
      const was = this.places.get(type)
      if (!was || was.x !== spot.x || was.y !== spot.y) { changed = true; break }
    }
    if (!changed) return
    this.places = next
    for (const listener of this.listeners) listener()
  },
}
const onResize = () => buttonLayout.relayout()
/** Forget every button's arrangement (the page that drew them is gone). */
export function clearButtonPlaces() {
  buttonLayout.entries.clear()
  window.removeEventListener('resize', onResize)
  buttonLayout.observer?.disconnect(); buttonLayout.observer = null
  buttonLayout.mutations?.disconnect(); buttonLayout.mutations = null
  buttonLayout.relayout()
}

/**
 * A white, shadowed button that opens the panel. It is not a board's — it is a resource over the page — so it can be
 * dragged anywhere for the length of the visit, and every load puts it back in the row along the console's bottom edge
 * (`buttonLayout`): a remembered place went stale against a resized window, leaving the row misaligned.
 */
export function PanelButton({ type, open, onClick, label, icon }: { type: string, open: boolean, onClick: () => void, label: string, icon: string }) {
  const ref = useRef<HTMLButtonElement | null>(null)
  // Where a person dragged it in this visit. Not kept anywhere: a reload starts from the row.
  const [moved, setMoved] = useState<Spot | null>(null)
  const [dragging, setDragging] = useState<Spot | null>(null)
  const drag = useRef<{ dx: number, dy: number } | null>(null)
  // `dragged` outlives the mouseup that clears `drag`: the click that follows the release must not also open the panel.
  const dragged = useRef(false)
  const here = useRef<Spot | null>(null)
  const places = useSyncExternalStore(buttonLayout.subscribe.bind(buttonLayout), buttonLayout.snapshot.bind(buttonLayout))
  // Registered after it is on the page with its real size (a layout effect, before the first paint), and again when the
  // person's own place changes; unregistered when its panel leaves, so the rest close the gap at once.
  useLayoutEffect(() => {
    here.current = null
    return buttonLayout.register(type, ref.current, moved)
  }, [type, moved])
  useEffect(() => {
    const move = (event: MouseEvent) => {
      const dragNow = drag.current
      if (!dragNow) return
      if (Math.abs(event.clientX - (here.current?.x ?? 0)) > 2 || Math.abs(event.clientY - (here.current?.y ?? 0)) > 2) dragged.current = true
      const x = Math.max(PAD, Math.min(window.innerWidth - 60, event.clientX - dragNow.dx))
      const y = Math.max(PAD, Math.min(window.innerHeight - 40, event.clientY - dragNow.dy))
      here.current = { x, y }
      setDragging({ x, y })
    }
    const up = () => {
      if (drag.current && dragged.current && here.current) {
        setMoved(here.current); setDragging(null)
      }
      drag.current = null
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
  }, [type])
  const at = dragging ?? places.get(type) ?? moved ?? anchorSpot()
  return (
    <button
      ref={ref}
      className={`float-btn${open ? ' open' : ''}`}
      style={{ left: at.x, top: at.y }}
      aria-label={open ? `收起${label}` : `打开${label}`}
      aria-pressed={open}
      title={`${label}（拖动可移动）`}
      onMouseDown={event => { drag.current = { dx: event.clientX - at.x, dy: event.clientY - at.y }; dragged.current = false; here.current = { x: at.x, y: at.y } }}
      onClick={event => { if (dragged.current) { event.preventDefault(); dragged.current = false; return } onClick() }}
    >
      <Icon name={icon} />
      <span>{label}</span>
    </button>
  )
}

/**
 * The window itself: a card with a title bar (drag), a body, and a footer (resize handle). Position is kept per
 * `id`, so two panels (two boards, two hosts) open in different places and stay there on reload.
 */
export function FloatingPanel({ id, title, body, tools, veil, onClose, wide, bodyClass, open = true }: { id: string, title: string, body: ReactNode, tools?: ReactNode, veil?: ReactNode, onClose: () => void, wide?: boolean, bodyClass?: string, open?: boolean }) {
  const [place, setPlace] = useState<Place>(() => load(id) ?? { x: Math.max(24, window.innerWidth - (wide ? 900 : 560)), y: 72, w: wide ? 860 : 520, h: wide ? 560 : 460, open: true })
  // Opened once: from then on it is always drawn and only shown or hidden, so closing it costs its shell nothing.
  // Before the paint, not after: a window that opened for the first time must not flash its shadow without content.
  const [opened, setOpened] = useState(open)
  useLayoutEffect(() => { if (open) setOpened(true) }, [open])
  const drag = useRef<{ dx: number, dy: number } | null>(null)
  const grip = useRef<{ x: number, y: number, w: number, h: number } | null>(null)
  useEffect(() => { save(id, place) }, [id, place])
  useEffect(() => {
    const move = (event: MouseEvent) => {
      // The numbers are taken now, not inside the updater: a mouseup can clear the ref before React runs the updater,
      // and reading `grip.current.w` then was the null that took the panel down.
      const dragNow = drag.current
      const gripNow = grip.current
      if (dragNow) {
        const x = Math.max(0, Math.min(window.innerWidth - MIN.w, event.clientX - dragNow.dx))
        const y = Math.max(0, Math.min(window.innerHeight - 40, event.clientY - dragNow.dy))
        setPlace(prev => ({ ...prev, x, y }))
      } else if (gripNow) {
        const w = Math.max(MIN.w, gripNow.w + event.clientX - gripNow.x)
        const h = Math.max(MIN.h, gripNow.h + event.clientY - gripNow.y)
        setPlace(prev => ({ ...prev, w, h }))
      }
    }
    const up = () => { drag.current = null; grip.current = null }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
  }, [])
  if (!opened) return null
  return (
    // `hidden` while closed: a hidden dialog is out of the accessibility tree and unfocusable, and its content stays
    // mounted, so the terminal it holds keeps its stream.
    <div className="float-panel" style={{ left: place.x, top: place.y, width: place.w, height: place.h }} role="dialog" aria-label={title} hidden={!open}>
      <div
        className="float-panel-head"
        onMouseDown={event => { drag.current = { dx: event.clientX - place.x, dy: event.clientY - place.y } }}
      >
        <span className="float-panel-title"><Icon name="term" />{title}</span>
        <span className="float-panel-acts">
          {tools && <span className="float-panel-tools">{tools}</span>}
          <button className="float-panel-x" aria-label="关闭" onClick={onClose}>×</button>
        </span>
      </div>
      <div className={`float-panel-body${bodyClass ? ` ${bodyClass}` : ''}`}>{body}</div>
      {/* A veil covers the window while the module rebuilds what is inside it (a debugger's reset): no typing reaches
          a session that is going away. It is above the body and below the title bar. */}
      {veil}
      <div
        className="float-panel-grip"
        onMouseDown={event => { grip.current = { x: event.clientX, y: event.clientY, w: place.w, h: place.h } }}
      />
    </div>
  )
}

/** Whether a `custom` element is a panel this frontend draws as a window (`<module>.panel`, with a fallback). */
export function isPanel(element: Element): boolean {
  return element.kind === 'custom' && element.type.endsWith('.panel') && Array.isArray(element.fallback)
}

