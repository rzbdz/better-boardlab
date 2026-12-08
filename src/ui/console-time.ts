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

/** Times drawn beside the console's rows. */
export interface Gutter {
  /** Draw a line's time (format `HH:MM:SS`, what `clockOf` and `nowClock` give) beside the row `row` of the current
   *  buffer. Put it on the row the write that ended the line left: called after that write was parsed. */
  stamp(clock: Clock, row: number): void
  /** How wide a time is in this terminal's own font, in px: what the console keeps clear of its first column. A page
   *  that cannot measure text (a test's jsdom) gets a worst-case estimate instead of nothing. */
  width(): number
  /** Draw the times, or stop (what is drawn stays until its row scrolls away). */
  setOn(on: boolean): void
  readonly on: boolean
  dispose(): void
}

/** A time drawn: where its marker is, what that marker draws, and its clock. */
interface Time { marker: IMarker, decoration: IDecoration, clock: Clock }
/** The part of xterm's internal decoration service this console has to reach to keep its list true (see `prune`). */
interface Service { decorations: Iterable<IDecoration>, _decorations?: { _array: IDecoration[] } }

export function createGutter(term: Terminal, options: { className?: string } = {}): Gutter {
  const drawn: Time[] = []
  let on = true
  // The decoration goes first: disposing a marker disposes its decoration through the service, and one still listed when
  // its marker's line is gone is drawn at row -1 (above the screen) until the list catches up.
  const forget = (item: Time) => {
    item.decoration.dispose()
    if (!item.marker.isDisposed) item.marker.dispose()
  }
  const style = (element: HTMLElement, clock: Clock) => {
    // The renderer owns the row (`top`) and the cell size; the column is ours: the time hangs to the left of the grid,
    // right-aligned against it, so it reads as a margin and never covers the board's own first cell.
    element.textContent = clock
    element.classList.add(options.className ?? CLASS)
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
  const decorate = (marker: IMarker, clock: Clock): IDecoration => {
    const decoration = term.registerDecoration({ marker, anchor: 'left', x: 0, width: 1, height: 1, layer: 'top' })
    if (!decoration) { marker.dispose(); throw new Error('no decoration') }
    decoration.onRender(element => style(element, clock))
    return decoration
  }
  /** Track what is drawn; when the service disposes a decoration (its marker's row was erased), it leaves the list. */
  const keep = (item: Time) => {
    drawn.push(item)
    item.decoration.onDispose(() => { const at = drawn.indexOf(item); if (at >= 0) drawn.splice(at, 1) })
    if (drawn.length > MAX_TIMES) forget(drawn[0]!)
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
      if (!item.decoration.isDisposed) item.decoration.dispose()
      if (!item.marker.isDisposed) item.marker.dispose()
    }
    while (drawn.length > MAX_TIMES) forget(drawn.shift()!)
    // xterm can leave a decoration listed after its marker was disposed (`SortedList.delete` cannot find it once the
    // marker's line is `-1`), and the renderer would draw it above the first row. Nothing this console let go of may
    // stay there: any listed decoration whose marker is gone and that is not drawn here is taken out of the list.
    const service = (term as unknown as { _core?: { _decorationService?: Service } })._core?._decorationService
    if (!service) return
    const mine = new Set(drawn.map(item => item.decoration))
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
      // Turning it off takes off what is drawn; turning it on again starts with the lines after, never with old ones.
      if (!next) { for (const item of drawn.splice(0)) forget(item) }
    },
    stamp(clock: Clock, row: number) {
      if (!on || !canMark) return
      // The row the line ended on is given by the console (it read the buffer after the write), so the marker is put
      // there: it moves with that line as the console scrolls.
      const buffer = term.buffer.active
      const marker = term.registerMarker(row - (buffer.baseY + buffer.cursorY))
      if (!marker) return
      let decoration: IDecoration
      try { decoration = decorate(marker, clock) } catch { return }
      keep({ marker, decoration, clock })
    },
    dispose() {
      offParsed?.dispose?.()
      for (const item of drawn.splice(0)) forget(item)
    },
  }
}
