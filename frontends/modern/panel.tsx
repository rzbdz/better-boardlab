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
/**
 * Where each panel's button was left when a person dragged it, by panel type. Before this was per type, every panel
 * shared one key, so a second panel overwrote the first's place — and both landed on the console's corner, on top of
 * each other. The old key is read by nobody and cleared on first use.
 */
const PLUG_KEY = (type: string) => `boardlab.panel.plug.${type}`
const LEGACY_PLUG_KEY = 'boardlab.panel.plug'
function recallPlug(type: string): (Spot & { moved: boolean }) | null {
  try { localStorage.removeItem(LEGACY_PLUG_KEY) } catch { /* private window */ }
  try {
    const raw = localStorage.getItem(PLUG_KEY(type))
    if (!raw) return null
    const spot = JSON.parse(raw) as Partial<Spot & { moved: boolean }> | null
    // A place saved by an older page or a hand-edited one: anything but two finite numbers is no place at all.
    if (!spot || typeof spot !== 'object') return null
    if (typeof spot.x !== 'number' || !Number.isFinite(spot.x) || typeof spot.y !== 'number' || !Number.isFinite(spot.y)) return null
    return { x: spot.x, y: spot.y, moved: spot.moved === true }
  } catch { return null }
}
function rememberPlug(type: string, spot: Spot) {
  try { localStorage.setItem(PLUG_KEY(type), JSON.stringify({ ...spot, moved: true })) } catch { /* private window */ }
}

/** A button's box on the page, measured once it is drawn (`w`/`h` fall back to the pill's size before then). */
interface Box { x: number, y: number, w: number, h: number }
const BUTTON_H = 36
const BUTTON_W = 120
/** The gap between buttons laid out in a row: how far the next one starts past the last. */
const STEP = 12
const PAD = 8
/** The console toolbar's own height (`.ctb`): a button without a place is born just under it, never over the console. */
const BAR_H = 42

/**
 * Where an unmoved button is born: just under the console's toolbar at its left (where 串口/日志 end), or just under the
 * window's top when the page has no console. The buttons sit below the bar and grow to the right — a button must never
 * be laid over the console it belongs to, which is what a stack rising from the corner did (it covered the output).
 */
function anchorSpot(): Spot {
  const bar = document.querySelector('.con .ctb')?.getBoundingClientRect()
  if (bar && bar.width > 0) return { x: bar.left + PAD * 2, y: bar.bottom + PAD * 2 }
  return { x: 24, y: BAR_H + PAD * 2 }
}
function boxAt(spot: Spot, w: number, h: number): Box { return { x: spot.x, y: spot.y, w, h } }
// Two pills come no closer than `PAD` in either direction: one that only just misses is still two labels read as one.
function clash(a: Box, b: Box) {
  return a.x < b.x + b.w + PAD && a.x + a.w + PAD > b.x && a.y < b.y + b.h + PAD && a.y + a.h + PAD > b.y
}

/**
 * The page's floating buttons, arranged as one set. Each button registers with its type and whether a person dragged it
 * there; the arrangement places the dragged ones where they were left, then lays the rest out in a row under the
 * console's toolbar, left to right, `STEP` apart, wrapping to a new row only when the window is too narrow to hold them.
 * A row keeps every button clear of the console's output. The order is the types' names — the same on every reload — so
 * a person's page looks the same each time. It is recomputed when a panel comes or goes and when the window resizes,
 * never while someone is dragging.
 */
const buttonLayout = {
  entries: new Map<string, { el: HTMLButtonElement | null, moved: Spot | null }>(),
  places: new Map<string, Spot>(),
  listeners: new Set<() => void>(),
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } },
  snapshot() { return this.places },
  register(type: string, el: HTMLButtonElement | null, moved: Spot | null) {
    this.entries.set(type, { el, moved })
    if (this.entries.size === 1) window.addEventListener('resize', onResize)
    this.relayout()
    return () => {
      this.entries.delete(type)
      if (this.entries.size === 0) window.removeEventListener('resize', onResize)
      this.relayout()
    }
  },
  relayout() {
    const anchor = anchorSpot()
    const next = new Map<string, Spot>()
    const taken: Box[] = []
    const measured = (el: HTMLButtonElement | null) => {
      const rect = el?.getBoundingClientRect()
      return { w: rect && rect.width > 0 ? rect.width : BUTTON_W, h: rect && rect.height > 0 ? rect.height : BUTTON_H }
    }
    // Dragged buttons are placed as they were left, and are obstacles the rest arrange around.
    const types = [...this.entries.keys()].sort()
    for (const type of types) {
      const entry = this.entries.get(type)!
      if (!entry.moved) continue
      const { w, h } = measured(entry.el)
      const spot = {
        x: Math.max(PAD, Math.min(window.innerWidth - w - PAD, entry.moved.x)),
        y: Math.max(PAD, Math.min(window.innerHeight - h - PAD, entry.moved.y)),
      }
      next.set(type, spot)
      taken.push(boxAt(spot, w, h))
    }
    // Every other button goes into the row under the toolbar: left to right, past the last free spot, wrapping to the
    // next row when the window runs out. A wrapped row still sits under the bar, never rising over it.
    let x = anchor.x, y = anchor.y, rowH = BUTTON_H
    for (const type of types) {
      const entry = this.entries.get(type)!
      if (entry.moved) continue
      const { w, h } = measured(entry.el)
      // Wrap when this button would run off the window's right edge (never past the left one).
      if (x > anchor.x && x + w + PAD > window.innerWidth) { x = anchor.x; y += rowH + PAD; rowH = BUTTON_H }
      // Skip a place a dragged button already takes: step right past it rather than lay one on top.
      while (x + w + PAD <= window.innerWidth && taken.some(box => clash(boxAt({ x, y }, w, h), box))) {
        if (x + w + STEP + PAD > window.innerWidth) { x = anchor.x; y += rowH + PAD; rowH = BUTTON_H } else x += STEP
      }
      rowH = Math.max(rowH, h)
      next.set(type, { x, y })
      taken.push(boxAt({ x, y }, w, h))
      x += w + STEP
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
/** Forget every button's arrangement (the page that drew them is gone); a dragged place lives in its own component. */
export function clearButtonPlaces() { buttonLayout.entries.clear(); window.removeEventListener('resize', onResize); buttonLayout.relayout() }

/**
 * A white, shadowed button that opens the panel. It is not a board's — it is a resource over the page — so it can be
 * dragged anywhere, and remembers per panel type where it was left. Until someone moves it, it sits in a row just under
 * the console's toolbar with the page's other panel buttons (`buttonLayout`): two panels opened for the first time no
 * longer land on one another, and neither is laid over the console's output.
 */
export function PanelButton({ type, open, onClick, label, icon }: { type: string, open: boolean, onClick: () => void, label: string, icon: string }) {
  const ref = useRef<HTMLButtonElement | null>(null)
  // The place a person dragged it to, kept per type. Arrangement moves only the buttons without one.
  const [moved, setMoved] = useState<Spot | null>(() => { const spot = recallPlug(type); return spot?.moved ? { x: spot.x, y: spot.y } : null })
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
        const spot = here.current
        rememberPlug(type, spot)
        setMoved(spot); setDragging(null)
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

