/**
 * The time each line of a console was read, drawn beside the board's output instead of written into it.
 *
 * A serial stream is a screen, not a line of text: a firmware moves the cursor, erases a display and clears to the end
 * of a row, and expects every byte it wrote to land where it said. A stamp of ours written into that stream shifts every
 * cursor move that follows it (`CSI nC`/`D`/`H` land eleven cells off), and no rule about which lines to stamp makes that
 * safe — the firmware, not the page, decides where its bytes go. So the time is not bytes: the page keeps a time for
 * each line that ends, and draws the visible ones in the console's left margin, outside the grid the firmware paints —
 * what iTerm2's timestamps and VS Code's editor hints do. The board's bytes reach the screen exactly as they came.
 *
 * One time per line, always. A time is kept for every line that has a knowable one, whether the times are drawn or not,
 * so turning them back on puts a time beside the lines already on the screen instead of leaving half a console blank,
 * and stamping a row twice (a progress bar redrawing its own row, a reconnect drawing over it) replaces the time rather
 * than piling a second one on top.
 *
 * A line's clock is the time it was read: the page's own clock for the bytes it watched arrive, or — for a line the
 * backend replayed from its log, whose text already begins with the time it was read at (`[2026-12-09 10:00:10] …`) —
 * that same time. The two never disagree, because a replayed line's margin time is read from its own stamp; the inline
 * text is left as it is (hiding it would alter the board's text), and the margin time is drawn beside every line alike.
 *
 * The line still being written — the newest row, often a prompt with no line feed yet — gets a time of its own that
 * ticks each second, so the newest line is never the one without a time. When the line ends, its final time takes the
 * ticking one's place.
 *
 * Drawing is an overlay of the terminal's viewport, not one xterm decoration per line: a console printing a burst of
 * thousands of lines keeps one time per line in a map and paints only the rows on screen, so a line costs a map write
 * (and xterm's own parse) rather than a decoration created, sorted, rendered and walked on every frame. One marker
 * anchors the line numbers to the buffer (scrollback trims move it with its line, erases dispose it), so a time stays
 * on its line however far the console scrolls. Old lines are let go after `MAX_TIMES` of them.
 */
import type { IDisposable, IMarker, Terminal } from '@xterm/xterm'

/** A time of day, `HH:MM:SS`. */
export type Clock = string
const pad = (n: number) => String(n).padStart(2, '0')
/** The clock a backend stamp names: `2026-11-05 14:39:11` and `14:39:11` are both `14:39:11`; nothing else is a clock. */
export function clockOf(stamp: string): Clock | null {
  const match = /(\d\d):(\d\d):(\d\d)/.exec(stamp)
  return match ? `${match[1]}:${match[2]}:${match[3]}` : null
}
/** The clock now, as the page reads a line that arrives without a stamp of the backend's own. */
export function nowClock(): Clock {
  const at = new Date()
  return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
}

/** How many of the most recent lines keep a time: beyond it, scrolling further back shows the output without one. */
const MAX_TIMES = 20_000
/** The class a time is drawn with: the page's rule gives it the look, the cell's styles give it the font and column. */
const CLASS = 'xtime'
/** The size a time is drawn at, relative to the terminal's own text: one smaller step, still a full row. */
const SIZE = 0.82
/** The space between a time and the console's first column, so the two are not read as one word. */
export const GAP = 12
/** The widest a time gets: what it is measured for, and what the console's margin is made of. */
const SAMPLE = '00:00:00'
/** How often the newest line's time moves on, while that line is still being written. */
const TICK_MS = 1000

/** Times drawn beside the console's rows. */
export interface Gutter {
  /** Draw a line's time (format `HH:MM:SS`, what `clockOf` and `nowClock` give) beside the row `row` of the current
   *  buffer. Put it on the row the write that ended the line left: called after that write was parsed. A line that
   *  wrapped keeps its time on the first row of the logical line. */
  stamp(clock: Clock, row: number): void
  /**
   * Draw the times of a burst of lines parsed together: every `stamp` in one pass, then one redraw of the viewport.
   * Each item is a line's clock and the row the write that ended it left it on, as `stamp` takes them. Keeping the
   * order, it is what makes a thousand-line burst cost one xterm parse and one overlay frame.
   */
  stampMany(items: ReadonlyArray<{ clock: Clock, row: number }>): void
  /**
   * The unfinished line at the cursor: its time ticks each second until a line end replaces it with a final one. `at`
   * is the row the cursor itself is on, in the buffer's own terms (`baseY + cursorY`, as `stamp` takes its row); null
   * takes the ticking time off (a screen not drawn as lines, a console turned off). Called after every write.
   */
  live(at: number | null): void
  /** How wide a time is in this terminal's own font, in px: what the console keeps clear of its first column. A page
   *  that cannot measure text (a test's jsdom) gets a worst-case estimate instead of nothing. */
  width(): number
  /** Draw the times, or stop. Stopping takes them off the screen; starting again puts them back on every line still
   *  held, so a person who turns them on does not get a console whose top half is blank. */
  setOn(on: boolean): void
  readonly on: boolean
  /** The screen was cleared: forget every line's time (the rows it was drawn on are gone with it). */
  clear(): void
  dispose(): void
}

export function createGutter(term: Terminal, options: { className?: string } = {}): Gutter {
  /** Line id → clock. An id is `anchor.id + (row - anchor.marker.line)`: stable however far the buffer scrolls. */
  const entries = new Map<number, Clock>()
  /** The one marker the line ids hang on: where its line is now. When its line is trimmed or erased, the times go. */
  let anchor: { marker: IMarker, id: number } | null = null
  let anchorOff: IDisposable | undefined
  /** The ticking time of the unfinished line, when there is one, and the logical row it is drawn on. */
  let ticking: Clock | null = null
  let liveLine: number | null = null
  /** Where the unfinished line is (the cursor's line), kept so turning the times on can put its ticking time back. */
  let liveRow: number | null = null
  let ticker: ReturnType<typeof setInterval> | undefined
  let on = true
  const className = options.className ?? CLASS

  // What a time is drawn in: the terminal's own family at one size step down. A resize or another scheme that changes
  // the font is picked up on the next measure (the font string changes).
  let measured: { font: string, width: number } | null = null
  const fontOf = (): { family: string, size: number } => {
    const opts = (term as unknown as { options?: { fontSize?: number, fontFamily?: string } }).options
    return { family: opts?.fontFamily ?? 'monospace', size: Math.round((opts?.fontSize ?? 13) * SIZE * 10) / 10 }
  }
  const width = (): number => {
    try {
      const font = fontOf()
      const spec = `${font.size}px ${font.family}`
      if (measured?.font === spec) return measured.width
      const doc = (term as unknown as { element?: { ownerDocument?: Document } }).element?.ownerDocument ?? document
      const canvas = doc.createElement('canvas').getContext('2d')
      if (canvas) {
        canvas.font = spec
        measured = { font: spec, width: Math.ceil(canvas.measureText(SAMPLE).width) + 2 }
      } else {
        measured = { font: spec, width: Math.ceil(font.size * 5) }
      }
      return measured.width
    } catch { return 0 }
  }
  /** The height of one terminal row in px, from xterm's renderer when it has one. */
  const cellHeight = (): number => {
    const height = (term as unknown as { _core?: { _renderService?: { dimensions?: { css?: { cell?: { height?: number } } } } } })
      ._core?._renderService?.dimensions?.css?.cell?.height
    if (typeof height === 'number' && height > 0) return height
    const opts = (term as unknown as { options?: { fontSize?: number, lineHeight?: number } }).options
    return Math.max(8, (opts?.fontSize ?? 13) * (opts?.lineHeight ?? 1.2))
  }
  const view = () => {
    const buffer = term.buffer.active as unknown as { viewportY?: number, baseY?: number, type?: string }
    const rows = Math.max(1, term.rows || 24)
    const ydisp = typeof buffer.viewportY === 'number' ? buffer.viewportY : (buffer.baseY ?? 0)
    return { ydisp, rows, alt: buffer.type !== undefined && buffer.type !== 'normal' }
  }

  // The overlay: one container inside the terminal's screen, one child per visible row (created once and reused).
  let container: HTMLElement | null = null
  let host: HTMLElement | null = null
  let cells: HTMLElement[] = []
  const styleCell = (element: HTMLElement) => {
    element.classList.add(className)
    element.style.position = 'absolute'
    const font = fontOf()
    element.style.fontFamily = font.family
    element.style.fontSize = `${font.size}px`
    element.style.left = 'auto'
    element.style.right = '100%'
    element.style.width = 'auto'
    element.style.whiteSpace = 'nowrap'
    element.style.textAlign = 'right'
    element.style.paddingRight = `${GAP}px`
    element.style.pointerEvents = 'none'
  }
  const ensure = (): HTMLElement[] | null => {
    if (typeof document === 'undefined') return null
    const el = (term as unknown as { element?: HTMLElement | null }).element
    if (!el) return null
    if (!container || host !== el || !container.parentElement) {
      host = el
      const screen = el.querySelector<HTMLElement>('.xterm-screen') ?? el
      container?.remove()
      container = document.createElement('div')
      container.className = 'xtime-layer'
      container.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;overflow:visible;z-index:5'
      screen.appendChild(container)
      cells = []
    }
    const rows = Math.max(1, term.rows || 24)
    while (cells.length < rows) {
      const element = document.createElement('div')
      styleCell(element)
      element.style.display = 'none'
      container.appendChild(element)
      cells.push(element)
    }
    while (cells.length > rows) cells.pop()!.remove()
    return cells
  }
  /** The clock shown on buffer row `row` now: the ticking one on the unfinished line, else the line's own. */
  const clockAt = (row: number): Clock | null => {
    if (!on) return null
    if (liveLine === row && ticking !== null) return ticking
    if (anchor) return entries.get(anchor.id + (row - anchor.marker.line)) ?? null
    return entries.get(row) ?? null
  }
  /** Paint one visible row of the overlay. */
  const paint = (index: number, row: number, alt: boolean, height: number) => {
    const cell = cells[index]
    if (!cell) return
    const clock = alt ? null : clockAt(row)
    if (clock === null) {
      if (cell.style.display !== 'none') cell.style.display = 'none'
      if (cell.textContent) cell.textContent = ''
      return
    }
    if (cell.textContent !== clock) cell.textContent = clock
    cell.dataset.line = String(row)
    if (cell.style.display === 'none') cell.style.display = 'block'
    const top = `${Math.round(index * height)}px`
    if (cell.style.top !== top) cell.style.top = top
  }
  /** Redraw every row of the viewport (a scroll, a resize, a burst parsed, the times toggled). */
  const refreshAll = () => {
    if (!on) {
      for (const cell of cells) {
        if (cell.style.display !== 'none') cell.style.display = 'none'
        if (cell.textContent) cell.textContent = ''
      }
      return
    }
    const all = ensure()
    if (!all) return
    const { ydisp, rows, alt } = view()
    const height = cellHeight()
    for (let index = 0; index < rows; index++) paint(index, ydisp + index, alt, height)
  }
  /** Redraw one buffer row if it is on screen (a line stamped, the ticking line moving). */
  const refreshRow = (row: number) => {
    if (!on) return
    const all = ensure()
    if (!all) return
    const { ydisp, rows, alt } = view()
    const index = row - ydisp
    if (index < 0 || index >= rows) return
    paint(index, row, alt, cellHeight())
  }
  /** Track what is drawn: the anchor is gone (its line trimmed or erased), so are the times it numbered. */
  const dropAnchor = () => {
    anchorOff?.dispose?.()
    anchorOff = undefined
    if (anchor && !anchor.marker.isDisposed) anchor.marker.dispose()
    anchor = null
    entries.clear()
  }
  /** The first row of the logical line whose last row is `row`: a long line wrapped over several rows keeps its time on
   *  the row it began on, not on the row the scrollback happened to end it on. */
  const firstRow = (row: number): number => {
    const buffer = term.buffer.active
    let at = Math.max(0, row)
    while (at > 0 && buffer.getLine(at)?.isWrapped) at--
    return at
  }
  const stopTicker = () => { if (ticker !== undefined) { clearInterval(ticker); ticker = undefined } }
  const startTicker = () => {
    if (ticker !== undefined || typeof setInterval !== 'function') return
    ticker = setInterval(() => {
      if (!on || ticking === null || liveLine === null) return
      ticking = nowClock()
      refreshRow(liveLine)
    }, TICK_MS)
  }
  /** Put the ticking time on the unfinished line. */
  const showLive = () => {
    if (!on || liveRow === null) { hideLive(); return }
    const at = firstRow(liveRow)
    const old = liveLine
    liveLine = at
    ticking = nowClock()
    startTicker()
    if (old !== null && old !== at) refreshRow(old)
    refreshRow(at)
  }
  const hideLive = () => {
    const old = liveLine
    ticking = null
    liveLine = null
    stopTicker()
    if (old !== null) refreshRow(old)
  }
  // The overlay follows the terminal: a parsed write, a scroll, a renderer frame, a resize.
  const offs: Array<{ dispose?: () => void } | undefined> = []
  const listen = (name: string, listener: () => void) => {
    const register = (term as unknown as Record<string, unknown>)[name]
    if (typeof register !== 'function') return
    try { const off = (register as (fn: () => void) => { dispose?: () => void } | undefined).call(term, listener); if (off) offs.push(off) } catch {}
  }
  listen('onWriteParsed', refreshAll)
  listen('onScroll', refreshAll)
  listen('onRender', refreshAll)
  listen('onResize', refreshAll)

  /** Keep one line's time (replacing a redraw of the same line's), returning the row it landed on. */
  const put = (clock: Clock, row: number): number => {
    const keyOf = (at: number) => anchor ? anchor.id + (at - anchor.marker.line) : at
    // A redraw of the same row (`\r`, a progress bar) is the same line read again: its time is replaced, not added.
    // Settling on the row a time is already on, before the wrapped-line walk, is what makes that true: after a CR the
    // cursor has not moved, so the walk below would climb to an earlier line and leave the redrawn row untimed.
    const at = entries.has(keyOf(row)) ? row : firstRow(row)
    if (anchor === null && typeof term.registerMarker === 'function') {
      const buffer = term.buffer.active
      const marker = term.registerMarker(at - (buffer.baseY + buffer.cursorY))
      if (marker) {
        anchor = { marker, id: 0 }
        if (typeof marker.onDispose === 'function') {
          anchorOff = marker.onDispose(() => {
            if (anchor?.marker !== marker) return
            anchorOff = undefined
            anchor = null
            entries.clear()
            ticking = null; liveLine = null; stopTicker()
            refreshAll()
          })
        }
      }
    }
    if (ticking !== null && liveLine === at) hideLive()
    entries.set(keyOf(at), clock)
    // The oldest lines are let go: a console left open does not keep a time for every line it ever read.
    if (entries.size > MAX_TIMES) {
      const first = entries.keys().next()
      if (!first.done) entries.delete(first.value)
    }
    return at
  }
  return {
    get on() { return on },
    width,
    setOn(next: boolean) {
      if (on === next) return
      on = next
      if (!next) {
        ticking = null; liveLine = null; stopTicker()
        refreshAll()
        return
      }
      refreshAll()
      if (liveRow !== null) showLive()
    },
    stamp(clock: Clock, row: number) {
      const at = put(clock, row)
      refreshRow(at)
    },
    stampMany(items: ReadonlyArray<{ clock: Clock, row: number }>) {
      if (!items.length) return
      for (const item of items) put(item.clock, item.row)
      refreshAll()
    },
    live(at: number | null) {
      liveRow = at
      if (at === null) { hideLive(); return }
      if (!on) { ticking = null; liveLine = null; stopTicker(); return }
      showLive()
    },
    clear() {
      dropAnchor()
      entries.clear()
      ticking = null; liveLine = null; liveRow = null
      stopTicker()
      refreshAll()
    },
    dispose() {
      for (const off of offs.splice(0)) off?.dispose?.()
      stopTicker()
      ticking = null; liveLine = null; liveRow = null
      dropAnchor()
      entries.clear()
      container?.remove()
      container = null
      cells = []
    },
  }
}
