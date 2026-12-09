/**
 * The time each line of a console was read, drawn beside the board's output instead of written into it.
 *
 * A serial stream is a screen, not a line of text: a firmware moves the cursor, erases a display and clears to the end
 * of a row, and expects every byte it wrote to land where it said. A stamp of ours written into that stream shifts every
 * cursor move that follows it (`CSI nC`/`D`/`H` land eleven cells off), and no rule about which lines to stamp makes that
 * safe — the firmware, not the page, decides where its bytes go. So the time is not bytes: the page keeps a marker on
 * each line that ends, and draws the time over the console's left margin, outside the grid the firmware paints — what
 * iTerm2's timestamps and VS Code's editor hints do. The board's bytes reach the screen exactly as they came.
 *
 * One time per line, always. A marker is kept for every line that has a knowable time, whether the times are drawn or
 * not, so turning them back on puts a time beside the lines already on the screen instead of leaving half a console
 * blank, and stamping a row twice (a progress bar redrawing its own row, a reconnect drawing over it) replaces the
 * time rather than piling a second one on top.
 *
 * A line's clock is the time it was read: the page's own clock for the bytes it watched arrive, or — for a line the
 * backend replayed from its log, whose text already begins with the time it was read at (`[2026-12-09 10:00:10] …`) —
 * that same time. The two never disagree, because a replayed line's margin time is read from its own stamp; the inline
 * text is left as it is (hiding it would alter the board's text), and the margin time is drawn beside every line alike.
 *
 * The line still being written — the newest row, often a prompt with no line feed yet — gets a time of its own that
 * ticks each second, so the newest line is never the one without a time. The tick is a decoration like the others, never
 * a byte: when the line ends, its final time takes the ticking one's place.
 *
 * A marker moves with the lines the scrollback drops its oldest, so a time stays on its line however far the console
 * scrolls; the marker and its decoration go with the line when the scrollback trims it. Old lines are let go after
 * `MAX_TIMES` of them, so a console left open for days does not keep one decoration for every line it ever read.
 */
import type { IDecoration, IMarker, Terminal } from '@xterm/xterm'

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
/** The class a time is drawn with: the page's rule gives it the look, `style()` gives it the font and the column. */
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

/** A line's time: where its marker is, the decoration drawn (only while the times are on), and its clock. */
interface Time { marker: IMarker, decoration: IDecoration | null, clock: Clock }
/** A decoration that remembers the clock it draws, so a ticking time can change what a redraw shows. */
type Drawn = IDecoration & { touch: (clock: Clock) => void }
/** The part of xterm's internal decoration service this console has to reach to keep its list true (see `prune`). */
interface Service { decorations: Iterable<IDecoration>, _decorations?: { _array: IDecoration[] } }

export function createGutter(term: Terminal, options: { className?: string } = {}): Gutter {
  const drawn: Time[] = []
  /** The ticking time of the unfinished line, when there is one. */
  let ticking: Time | null = null
  /** Where the unfinished line is (the cursor's line), kept so turning the times on can put its ticking time back. */
  let liveRow: number | null = null
  let ticker: ReturnType<typeof setInterval> | undefined
  let on = true
  // The decoration goes first: disposing a marker disposes its decoration through the service, and one still listed when
  // its marker's line is gone is drawn at row -1 (above the screen) until the list catches up.
  const forget = (item: Time) => {
    if (item.decoration) item.decoration.dispose()
    if (!item.marker.isDisposed) item.marker.dispose()
  }
  const style = (element: HTMLElement, clock: Clock) => {
    // The renderer owns the row (`top`) and the cell size; the column is ours: the time hangs to the left of the grid,
    // right-aligned against it, so it reads as a margin and never covers the board's own first cell.
    element.textContent = clock
    element.classList.add(options.className ?? CLASS)
    // Taken out of the row's flow here, not only in the page's stylesheet: xterm's renderer sets the row's height, and a
    // time left in the flow would push the row it is on (the misalignment this console showed). xterm's own stylesheet
    // does the same for every decoration; a page that styles its own decoration look still gets this one right.
    element.style.position = 'absolute'
    // The font is set here, not inherited: the margin the console keeps clear is measured in the terminal's own font,
    // so the time must be drawn in that same font and size, or the measurement and the glyphs disagree.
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
  // What a time is drawn in: the terminal's own family at one size step down. A resize or another scheme that changes
  // the font is picked up on the next measure (the font string changes).
  let measured: { font: string, width: number } | null = null
  const fontOf = (): { family: string, size: number } => {
    const options = (term as unknown as { options?: { fontSize?: number, fontFamily?: string } }).options
    return { family: options?.fontFamily ?? 'monospace', size: Math.round((options?.fontSize ?? 13) * SIZE * 10) / 10 }
  }
  const width = (): number => {
    try {
      const font = fontOf()
      const spec = `${font.size}px ${font.family}`
      if (measured?.font === spec) return measured.width
      // Measured through the terminal's own window: boardd serves one page per document, but a test (jsdom) and the
      // page agree on this only if the canvas comes from the document the terminal is in.
      const doc = (term as unknown as { element?: { ownerDocument?: Document } }).element?.ownerDocument ?? document
      const canvas = doc.createElement('canvas').getContext('2d')
      if (canvas) {
        canvas.font = spec
        // A pixel of slack, and one more: the page's own rule adds `letter-spacing: .02em`, and a column a hair too
        // narrow clips the leading digit.
        measured = { font: spec, width: Math.ceil(canvas.measureText(SAMPLE).width) + 2 }
      } else {
        // No canvas to measure with (jsdom): a worst-case cell count, so a console opened in a test still reserves a
        // column rather than none. Real browsers always have one.
        measured = { font: spec, width: Math.ceil(font.size * 5) }
      }
      return measured.width
    } catch { return 0 }
  }
  /** Draw a line's time with the clock the line has now (a ticking time changes as the seconds pass). */
  const draw = (marker: IMarker, clock: Clock): IDecoration => {
    let shown = clock
    const decoration = term.registerDecoration({ marker, anchor: 'left', x: 0, width: 1, height: 1, layer: 'top' })
    if (!decoration) throw new Error('no decoration')
    decoration.onRender(element => style(element, shown))
    return Object.assign(decoration, { touch: (next: Clock) => { shown = next } })
  }
  /** Draw a kept line's time, if the times are on and the line is still in the buffer. */
  const place = (item: Time) => {
    if (!on || item.decoration || item.marker.isDisposed || item.marker.line < 0) return
    try {
      const decoration = draw(item.marker, item.clock)
      item.decoration = decoration
      decoration.onDispose(() => { item.decoration = null })
    } catch { item.decoration = null }
  }
  const unplace = (item: Time) => {
    if (item.decoration && item.decoration.isDisposed === false) item.decoration.dispose()
    item.decoration = null
  }
  /** Track what is drawn; when the service disposes a decoration (its marker's row was erased), it leaves the list. */
  const keep = (item: Time) => {
    drawn.push(item)
    if (drawn.length > MAX_TIMES) forget(drawn.shift()!)
  }
  /** The first row of the logical line whose last row is `row`: a long line wrapped over several rows keeps its time on
   *  the row it began on, not on the row the scrollback happened to end it on. */
  const firstRow = (row: number): number => {
    const buffer = term.buffer.active
    let at = Math.max(0, row)
    // A wrapped row is marked as continuing the one before it; walk up while the row itself continues a line.
    while (at > 0 && buffer.getLine(at)?.isWrapped) at--
    return at
  }
  /** Where the unfinished line begins: the cursor's row may be a wrapped continuation of the line being written. */
  const liveFirstRow = (row: number): number => firstRow(row)
  const stopTicker = () => { if (ticker !== undefined) { clearInterval(ticker); ticker = undefined } }
  const startTicker = () => {
    if (ticker !== undefined || typeof setInterval !== 'function') return
    ticker = setInterval(() => {
      const item = ticking
      if (!on || !item || item.marker.isDisposed || item.marker.line < 0) return
      item.clock = nowClock()
      const decoration = item.decoration as Drawn | null
      decoration?.touch?.(item.clock)
      const element = decoration?.element
      if (element) element.textContent = item.clock
    }, TICK_MS)
  }
  /** Put the ticking time on the unfinished line, creating it when the line moved. */
  const showLive = () => {
    if (!on || liveRow === null) { hideLive(); return }
    const at = liveFirstRow(liveRow)
    if (ticking && !ticking.marker.isDisposed && ticking.marker.line === at) {
      ticking.clock = nowClock()
      const decoration = ticking.decoration as Drawn | null
      decoration?.touch?.(ticking.clock)
      const element = decoration?.element
      if (element) element.textContent = ticking.clock
      return
    }
    hideLive()
    const offset = at - (term.buffer.active.baseY + term.buffer.active.cursorY)
    const marker = term.registerMarker(offset)
    if (!marker) return
    const item: Time = { marker, decoration: null, clock: nowClock() }
    try {
      item.decoration = draw(marker, item.clock)
    } catch { if (!marker.isDisposed) marker.dispose(); return }
    // The ticking time is not in `drawn`: it is replaced by a line's own time when the line ends, and never backfilled.
    ticking = item
    startTicker()
  }
  const hideLive = () => {
    if (ticking) { if (ticking.decoration?.isDisposed === false) ticking.decoration.dispose(); if (!ticking.marker.isDisposed) ticking.marker.dispose() }
    ticking = null
    stopTicker()
  }
  // What is drawn is kept true. A marker goes when its line does: the scrollback trimmed it, or the screen it was on was
  // cleared (a boot menu repaints the display in place, and xterm takes the markers with the rows). Its time goes with
  // it — a line the screen erased no longer holds the time it was read at, and nothing is left for the renderer to draw
  // above the first row. The decoration is disposed here, first, so the service drops it before its marker is gone.
  const prune = () => {
    // A snapshot: disposing one item's decoration or marker can dispose another's through the service (a row's erase
    // takes every marker on it at once), and mutating the list under that pass would skip the ones after it.
    for (const item of [...drawn]) {
      if (!item.marker.isDisposed && item.marker.line >= 0) continue
      const at = drawn.indexOf(item)
      if (at >= 0) drawn.splice(at, 1)
      if (item.decoration && item.decoration.isDisposed === false) item.decoration.dispose()
      item.decoration = null
      if (!item.marker.isDisposed) item.marker.dispose()
    }
    while (drawn.length > MAX_TIMES) forget(drawn.shift()!)
    // A ticking time whose line was trimmed or erased has nothing left to tick beside.
    if (ticking && (ticking.marker.isDisposed || ticking.marker.line < 0)) { hideLive(); liveRow = null }    // xterm can leave a decoration listed after its marker was disposed (`SortedList.delete` cannot find it once the
    // marker's line is `-1`), and the renderer would draw it above the first row. Nothing this console let go of may
    // stay there: any listed decoration whose marker is gone and that is not drawn here is taken out of the list.
    const service = (term as unknown as { _core?: { _decorationService?: Service } })._core?._decorationService
    if (!service) return
    const mine = new Set<IDecoration>()
    for (const item of drawn) if (item.decoration) mine.add(item.decoration)
    if (ticking?.decoration) mine.add(ticking.decoration)
    const list = service._decorations?._array
    const lingering = [...service.decorations].filter(decoration => !mine.has(decoration) && decoration.marker.isDisposed)
    for (const decoration of lingering) {
      decoration.dispose()
      const at = list?.indexOf(decoration) ?? -1
      if (list && at >= 0) list.splice(at, 1)
    }
  }
  // A terminal that cannot hold markers (an older xterm, or a fake in a test) draws no times; a line end is not worth
  // breaking a console over.
  const canMark = typeof term.registerMarker === 'function' && typeof term.registerDecoration === 'function'
  const offParsed = term.onWriteParsed(prune)
  return {
    get on() { return on },
    width,
    setOn(next: boolean) {
      if (on === next) return
      on = next
      // Off takes what is drawn off the screen but keeps every line's marker and clock: on again puts them all back.
      if (!next) {
        for (const item of drawn) unplace(item)
        hideLive()
        return
      }
      for (const item of drawn) place(item)
      showLive()
    },
    stamp(clock: Clock, row: number) {
      if (!canMark) return
      // A redraw of the same row (`\r`, a progress bar) is the same line read again: its time is replaced, not added.
      // Settling on the row a time is already on, before the wrapped-line walk, is what makes that true: after a CR the
      // cursor has not moved, so the walk below would climb to an earlier line and leave the redrawn row untimed.
      const existing = drawn.find(item => !item.marker.isDisposed && item.marker.line === row)
        ?? drawn.find(item => !item.marker.isDisposed && item.marker.line === firstRow(row))
      if (existing) {
        existing.clock = clock
        const element = existing.decoration?.element
        if (element) element.textContent = clock
        // A ticking time on this row has been replaced by the line's own.
        if (ticking && !ticking.marker.isDisposed && ticking.marker.line === existing.marker.line) hideLive()
        return
      }
      // A long line wraps: its time goes on the row it began on, where a reader looks for it, not on the row the
      // scrollback happened to end it on.
      const at = firstRow(row)
      if (ticking && !ticking.marker.isDisposed && ticking.marker.line === at) hideLive()
      const offset = at - (term.buffer.active.baseY + term.buffer.active.cursorY)
      const marker = term.registerMarker(offset)
      if (!marker) return
      const item: Time = { marker, decoration: null, clock }
      place(item)
      keep(item)
    },
    live(at: number | null) {
      liveRow = at
      if (!canMark) return
      if (!on) { hideLive(); return }
      showLive()
    },
    clear() {
      for (const item of drawn.splice(0)) forget(item)
      hideLive()
      liveRow = null
    },
    dispose() {
      offParsed?.dispose?.()
      for (const item of drawn.splice(0)) forget(item)
      hideLive()
      liveRow = null
    },
  }
}
