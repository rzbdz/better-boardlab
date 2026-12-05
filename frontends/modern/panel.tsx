/**
 * A module's floating panel, opened by a white button with a shadow, for a module that asked for one with
 * `custom('<module>.panel', data, fallback)`. A panel is a surface over the whole page rather than a part of one
 * board's narrow side panel: a debugger, a bench tool, something a person carries around while working. The window can
 * be dragged, resized, folded and closed; its place and size are kept in this browser.
 *
 * It knows no module: what a panel holds is the `fallback` the module gave — the same elements every frontend renders
 * inline — so this file is only the window.
 */
import { Component, useEffect, useLayoutEffect, useRef, useState, type ErrorInfo, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Element } from '../../src/ui/contract.ts'
import { Icon } from './kit.tsx'

interface Place { x: number, y: number, w: number, h: number, min: boolean }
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
      min: place.min === true,
    }
  } catch { return null }
}
function save(id: string, place: Place) { try { localStorage.setItem(KEY(id), JSON.stringify(place)) } catch { /* private window */ } }

/**
 * The window over the page: drawn at the page's root, not inside the board's side panel, because it is not part of the
 * board — it is a debugger resource that happens to be attached to this board right now. A panel whose content throws
 * shows the error in the window; it never takes the page down with it.
 */
export function PanelOverlay({ id, title, body, tools, veil, wide, bodyClass }: { id: string, title: string, body: ReactNode, tools?: ReactNode, veil?: ReactNode, wide?: boolean, bodyClass?: string }) {
  return createPortal(
    <PanelBoundary title={title}>
      {/* Mounted from the page's first draw, so a shell it holds starts with the page rather than with a click. The
          window opens and folds in place (`min`): neither costs what it holds anything, because folding only hides the
          body. */}
      <FloatingPanel id={id} title={title} body={body} tools={tools} veil={veil} wide={wide} bodyClass={bodyClass} />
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

/**
 * The window's toggle, in its title bar: what a tool is, and whether it is folded. A panel the module wants open gets
 * one from the frontend (`toolbar`), so folding and unfolding is one click wherever the person already is.
 */
export function PanelButton({ open, onClick, label, icon }: { open: boolean, onClick: () => void, label: string, icon: string }) {
  // It is in the window's title bar now, so it carries nothing but its name and state.
  return (
    <button
      className={`float-btn${open ? ' open' : ''}`}
      aria-label={open ? `收起${label}` : `打开${label}`}
      aria-pressed={open}
      title={open ? `收起${label}` : `打开${label}`}
      onClick={onClick}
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
export function FloatingPanel({ id, title, body, tools, veil, wide, bodyClass }: { id: string, title: string, body: ReactNode, tools?: ReactNode, veil?: ReactNode, wide?: boolean, bodyClass?: string }) {
  // A window nobody has placed yet is folded to its title bar: a tool's window must not open over the page because a
  // page happens to carry it. Where a person left it (open or folded) is where it comes back.
  const [place, setPlace] = useState<Place>(() => load(id) ?? { x: Math.max(24, window.innerWidth - (wide ? 900 : 560)), y: 72, w: wide ? 860 : 520, h: wide ? 560 : 460, min: true })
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
  // Folded: the window is its title bar, in place. Nothing is unmounted, so a shell inside keeps its connection.
  const folded = place.min
  // One button, because they are one thing: — minimizes, × closes, and a folded window opens its title bar again.
  const toggle = () => setPlace(prev => ({ ...prev, min: !prev.min }))
  return (
    <div className={`float-panel${folded ? ' folded' : ''}`} style={{ left: place.x, top: place.y, width: place.w, height: folded ? 52 : place.h }} role="dialog" aria-label={title}>
      <div
        className="float-panel-head"
        onMouseDown={event => { if (!folded) drag.current = { dx: event.clientX - place.x, dy: event.clientY - place.y } }}
        onDoubleClick={toggle}
      >
        <span className="float-panel-title"><Icon name="term" />{title}</span>
        <span className="float-panel-acts">
          {tools && !folded && <span className="float-panel-tools">{tools}</span>}
          <button className="float-panel-x" aria-label={folded ? '展开' : '关闭'} title={folded ? '展开' : '关闭（再点一次标题栏展开）'} onClick={toggle}>{folded ? '▢' : '×'}</button>
        </span>
      </div>
      {/* Folded hides the body (`hidden`), never unmounts it: a shell in the window keeps its connection and output. */}
      <div className={`float-panel-body${bodyClass ? ` ${bodyClass}` : ''}`} hidden={folded}>{body}</div>
      {/* A veil covers the window while the module rebuilds what is inside it (a debugger's reset): no typing reaches
          a session that is going away. It is above the body and below the title bar. */}
      {veil && !folded && veil}
      {!folded && (
        <>
          <div
            className="float-panel-grip"
            onMouseDown={event => { grip.current = { x: event.clientX, y: event.clientY, w: place.w, h: place.h } }}
          />
        </>
      )}
    </div>
  )
}

/** Whether a `custom` element is a panel this frontend draws as a window (`<module>.panel`, with a fallback). */
export function isPanel(element: Element): boolean {
  return element.kind === 'custom' && element.type.endsWith('.panel') && Array.isArray(element.fallback)
}

