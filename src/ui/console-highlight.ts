/**
 * Result words in the live serial console — `error`, `failed`, `[  OK  ]`, `warning` — coloured the way the 日志 page
 * colours them (`highlight.ts`), without writing a byte into the board's stream.
 *
 * The console coloured these words once, up to 1.0.0: `highlight()` wrapped them in SGR as the line was written. That
 * colouring was written into the stream, so it went when the time stamp stopped being written into the line (1.0.0rc16,
 * "a line's time is drawn beside it, not written into the stream") and the stream began to reach the terminal byte for
 * byte. The words' table stayed for the log page; the console has shown them plain since.
 *
 * Here the same words are coloured on the terminal without touching the bytes: each run of cells a result word covers
 * gets one xterm `foregroundColor` decoration anchored on a marker of its row. The renderer paints those cells in the
 * tone's colour over whatever the row has; the buffer, copy, search, selection, the margin times (`console-time.ts`),
 * the boot rail (`boots.ts`) and the one-parse batch write (`console.tsx`) only ever see the board's own bytes.
 *
 * What decides the look is the same as on the log page:
 * - `spans()` gives the words and tones; a row the board already coloured (an SGR: a non-default cell attribute in it)
 *   is the board's to draw and is left whole, as `coloured()` leaves a line with an SGR.
 * - The tone's colour is the page's `--console-hl-error` / `--console-hl-warn` / `--console-hl-ok` custom property
 *   (`frontends/modern/styles.css`: the same mix of `--bad` / `--warn` / `--ok` toward `--console-fg` as the log page's
 *   `.ll .e-*` rules), read from the theme so a light or dark page gets its own.
 * - Only the word's own cells are painted: a blank between two words (`timed out`) stays the row's, and a character two
 *   cells wide (a CJK glyph) is covered with its second cell.
 *
 * Painting follows only what is on the screen (the viewport, plus the wrapped rows of the lines in it), so a 5,000-line
 * history costs its one parse and nothing per line: the rows are read when they are first visible, and a read row is
 * remembered by the marker anchoring it (its line id, stable while the scrollback trims) until its text changes (the
 * line being typed, a progress bar redrawn in place), the screen is cleared, or the terminal reflows.
 */
import type { IBufferCell, IBufferLine, IDecoration, IDisposable, IMarker, Terminal } from '@xterm/xterm'
import { spans, type Tone } from './highlight.ts'

/** The dark scheme's tones, used only when the page's `--console-hl-*` cannot be read (a test's jsdom, a bare page). */
const FALLBACK: Record<Tone, string> = { error: '#ff7b72', warn: '#f0b447', ok: '#5bd68f' }

/** `#rgb`/`#rrggbb`, `rgb(r, g, b)` or Chromium's computed `color(srgb r g b)` to `#rrggbb`; anything else null. */
export function hexOf(raw: string): string | null {
  const value = raw.trim().toLowerCase()
  if (!value || value === 'transparent') return null
  const hex = /^#([0-9a-f]{3,8})$/.exec(value)
  if (hex) {
    const digits = hex[1]!
    if (digits.length === 3 || digits.length === 4) return `#${[...digits.slice(0, 3)].map(ch => ch + ch).join('')}`
    if (digits.length === 6 || digits.length === 8) return `#${digits.slice(0, 6)}`
    return null
  }
  const rgb = /^rgba?\(\s*([0-9.]+)[\s,]+([0-9.]+)[\s,]+([0-9.]+)/.exec(value)
  if (rgb) return `#${[rgb[1]!, rgb[2]!, rgb[3]!].map(part => channel(Number(part))).join('')}`
  // `color(srgb 0.971765 0.551529 0.530353)` is what Chromium computes `color-mix()` to.
  const srgb = /^color\(\s*srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)/.exec(value)
  if (srgb) return `#${[srgb[1]!, srgb[2]!, srgb[3]!].map(part => channel(Number(part) * 255)).join('')}`
  return null
}
const channel = (value: number): string => Math.max(0, Math.min(255, Math.round(Number.isFinite(value) ? value : 0))).toString(16).padStart(2, '0')

/**
 * One tone's colour as the page's theme resolves it: the `--console-hl-<tone>` custom property (inherited from the
 * page's stylesheet), read through a probe when it is not directly on the host. xterm's decoration colour accepts
 * `#rrggbb` only — its CSS colour parser rejects `color-mix()` and the `color(srgb …)` a browser computes it to — so
 * the computed value is converted here. A page that defines none (a frontend of its own) gets the dark scheme's tone.
 */
export function toneColour(host: Element | null | undefined, tone: Tone): string {
  let raw = ''
  try {
    const view = host?.ownerDocument?.defaultView
    if (view && host) {
      // A custom property's value is its token stream (`color-mix(in srgb, …)`), not a resolved colour; a plain colour
      // is taken as it is, anything else — or nothing, on a page that defines none — is resolved through a probe, the
      // same way the log page's `.ll .e-*` colour is resolved for a `span`.
      raw = view.getComputedStyle(host).getPropertyValue(`--console-hl-${tone}`).trim()
      if (!raw || (!hexOf(raw) && !/^rgba?\(/.test(raw))) {
        // Resolve it where the terminal's text is drawn: the console's box is the themed surface, and a rule scoped to
        // it (`.terminal`) applies there, not to the terminal's outer host.
        const scope = host.querySelector('.xterm-screen') ?? host
        const probe = host.ownerDocument!.createElement('span')
        probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none'
        probe.style.color = `var(--console-hl-${tone})`
        scope.appendChild(probe)
        raw = view.getComputedStyle(probe).color
        probe.remove()
      }
    }
  } catch { raw = '' }
  return hexOf(raw) ?? FALLBACK[tone]
}

/** The three tones as the theme has them now. */
export function toneColours(host: Element | null | undefined): Record<Tone, string> {
  return { error: toneColour(host, 'error'), warn: toneColour(host, 'warn'), ok: toneColour(host, 'ok') }
}

/** A row already draws in a colour or style of its own — an SGR the board sent (a firmware menu, a coloured log). It is
 *  left whole, as `highlight.ts`'s `coloured()` leaves a line with an SGR. */
export function rowColoured(line: Pick<IBufferLine, 'getCell' | 'length'>): boolean {
  for (let x = 0; x < line.length; x++) {
    const cell = line.getCell(x)
    if (!cell || cell.getWidth() === 0) continue
    if (cell.getCode() === 0 || cell.getChars() === '') continue
    if (!cell.isAttributeDefault()) return true
  }
  return false
}

/** One stretch of cells on one row painted in one tone's colour. */
export interface Run { row: number, x: number, width: number, tone: Tone }

/**
 * The runs of cells the result words of a group of rows cover. `rows` are one logical line's rows in order (the first
 * is not wrapped, each next one is), each with its own text as `translateToString(true)` gives it and whether the board
 * drew it with colour. A word that crosses a wrap is split at the wrap; a blank between two words is not covered.
 */
export function runsOf(rows: ReadonlyArray<{ line: Pick<IBufferLine, 'getCell' | 'length'>, text: string, coloured?: boolean }>): Run[] {
  const runs: Run[] = []
  if (rows.some(row => row.coloured)) return runs
  const groupText = rows.map(row => row.text).join('')
  const marks = spans(groupText)
  if (!marks.length) return runs
  // Each character of the logical line → the cell that holds it and the row it is on. A blank cell takes a character
  // of the row's text; a wide glyph's second cell does not.
  const cells: Array<{ row: number, x: number, width: number, blank: boolean } | undefined> = new Array(groupText.length)
  let base = 0
  for (let r = 0; r < rows.length; r++) {
    const { line, text } = rows[r]!
    let col = 0, chars = 0
    while (chars < text.length && col < line.length) {
      const cell = line.getCell(col)
      if (!cell) break
      const width = cell.getWidth()
      if (width === 0) { col++; continue }
      const shown = cell.getChars()
      const count = shown.length || 1
      const blank = cell.getCode() === 0 || shown === '' || shown === ' '
      for (let k = 0; k < count && chars < text.length; k++) cells[base + chars++] = { row: r, x: col, width: k === 0 ? width : 0, blank: blank || k > 0 }
      col += width
    }
    base += text.length
  }
  // xterm's `foregroundColor` decoration colour overrides a row's cells only on its own layer: among decorations
  // covering the same cell, the one registered last wins. Runs are therefore kept in the order `spans()` gives them
  // (left to right, longest at the same start), so `[  OK  ]` as a whole is registered after the `OK` a word match also
  // found inside it and paints the whole bracket; two runs never share a cell (a run already overlaps another only when
  // it is inside it, and the later, longer run wins the overlap while the earlier one keeps the part it alone covers).
  for (const mark of marks) {
    const to = Math.min(mark.to, groupText.length)
    let run: Run | null = null
    let end = 0
    const flush = () => { if (run) { runs.push(run); run = null } }
    for (let at = mark.from; at < to; at++) {
      const cell = cells[at]
      if (!cell || cell.blank) { flush(); continue }
      const cellEnd = cell.x + cell.width
      if (run && run.row === cell.row && cell.x === end && run.tone === mark.tone) end = cellEnd
      else { flush(); run = { row: cell.row, x: cell.x, width: cell.width, tone: mark.tone }; end = cellEnd }
      run.width = end - run.x
    }
    flush()
  }
  return runs
}

/** What the highlighter asks of the page: the element whose computed `--console-hl-*` colours the tones are read from. */
export interface HighlighterOptions {
  host?: () => Element | null
  /** Draw the words when it starts (default true; the console's `savedConsoleHighlight`). */
  on?: boolean
}

/** Result words coloured in one terminal as decorations. */
export interface Highlighter {
  readonly on: boolean
  /** Turn the colouring on (paints what is on screen) or off (takes every decoration off at once). */
  setOn(on: boolean): void
  /** xterm is parsing a burst in slices (`true`) or has settled (`false`): paint once when it settles. */
  setBusy(busy: boolean): void
  /** The screen was cleared or reset: forget every row's paint (its markers are gone with it). */
  clear(): void
  /** A colour scheme was picked: read the tones again, and repaint when they changed. */
  retheme(): void
  /** Repaint what is on the screen now (a reflow, the console shown again). */
  paint(): void
  dispose(): void
}

/** One remembered row of a painted logical line: its marker, its text, its place in the line, and its decorations. */
interface Entry {
  marker: IMarker
  groupText: string
  text: string
  offset: number
  rows: number
  decos: IDecoration[]
}

/**
 * One highlighter for one terminal. It watches the terminal's parsed writes, scrolls, resizes and buffer switches
 * itself; the console forwards its write-queue busy state to `setBusy`, so a burst parsed in several slices is painted
 * once, after the last slice. A stand-in terminal in a unit test (no markers or decorations) gets a highlighter that
 * draws nothing.
 */
export function createHighlighter(term: Terminal, options: HighlighterOptions = {}): Highlighter {
  const drawable = typeof term.registerMarker === 'function' && typeof term.registerDecoration === 'function'
  const host = (): Element | null => {
    try { return options.host?.() ?? (term as unknown as { element?: Element | null }).element ?? null } catch { return null }
  }
  let on = options.on ?? true
  let busy = false, stale = false
  let colours: Record<Tone, string> | null = null
  /** One entry per painted row, keyed by its marker's id (stable through scrollback trims). */
  const entries = new Map<number, Entry>()
  const disposables: IDisposable[] = []
  const colour = (tone: Tone): string => (colours ??= toneColours(host()))[tone]
  /** The active buffer when it is the normal one: the alternate buffer is a full-screen program's own picture. */
  const normal = () => {
    if (!drawable) return null
    try {
      const buffer = term.buffer?.active
      return buffer && buffer.type === 'normal' ? buffer : null
    } catch { return null }
  }
  const hook = (name: string, fn: () => void) => {
    const register = (term as unknown as Record<string, unknown>)[name]
    if (typeof register !== 'function') return
    try {
      const off = (register as (listener: () => void) => IDisposable | undefined).call(term, fn)
      if (off && typeof off.dispose === 'function') disposables.push(off)
    } catch { /* a stand-in terminal without the event */ }
  }

  const dropDecos = (entry: Entry) => {
    for (const deco of entry.decos) { try { deco.dispose() } catch { /* gone with its marker */ } }
    entry.decos.length = 0
  }
  const dropEntry = (entry: Entry) => {
    dropDecos(entry)
    entries.delete(entry.marker.id)
    try { if (!entry.marker.isDisposed) entry.marker.dispose() } catch { /* gone */ }
  }
  const dropAll = () => {
    for (const entry of [...entries.values()]) dropEntry(entry)
    entries.clear()
  }
  const dropRows = (first: number, last: number) => {
    for (const entry of [...entries.values()]) {
      const line = entry.marker.isDisposed ? -1 : entry.marker.line
      if (line >= first && line <= last) dropEntry(entry)
    }
  }
  /** Let go of the entries of rows outside first..last, and of markers whose row was erased or trimmed. */
  const prune = (first: number, last: number) => {
    for (const entry of [...entries.values()]) {
      const line = entry.marker.isDisposed ? -1 : entry.marker.line
      if (line < 0 || line < first || line > last) dropEntry(entry)
    }
  }
  const markRow = (row: number, baseY: number, cursorY: number): IMarker | undefined => {
    try { return term.registerMarker(row - (baseY + cursorY)) ?? undefined } catch { return undefined }
  }
  const entriesByLine = (): Map<number, Entry> => {
    const map = new Map<number, Entry>()
    for (const entry of entries.values()) if (!entry.marker.isDisposed && entry.marker.line >= 0) map.set(entry.marker.line, entry)
    return map
  }

  /**
   * Paint one logical line (buffer rows first..last): left as remembered when its rows' text is unchanged, otherwise
   * rebuilt. A board-coloured line and a blank line are remembered with no decoration, so they are not read again.
   */
  const paintGroup = (first: number, last: number, buffer: NonNullable<ReturnType<typeof normal>>): void => {
    const lines: IBufferLine[] = []
    const texts: string[] = []
    for (let y = first; y <= last; y++) {
      const line = buffer.getLine(y)
      if (!line) return
      lines.push(line)
      texts.push(line.translateToString(true))
    }
    const groupText = texts.join('')
    const at = entriesByLine()
    const remembered = lines.every((_, index) => {
      const entry = at.get(first + index)
      return !!entry && entry.groupText === groupText && entry.text === texts[index] && entry.offset === index && entry.rows === lines.length
    })
    if (remembered) return
    dropRows(first, last)
    const coloured = lines.map(rowColoured)
    const runs = runsOf(lines.map((line, index) => ({ line, text: texts[index]!, coloured: coloured[index] })))
    const markers: Array<IMarker | undefined> = []
    for (let index = 0; index < lines.length; index++) {
      const marker = markRow(first + index, buffer.baseY, buffer.cursorY)
      markers.push(marker)
      if (!marker) continue
      const entry: Entry = { marker, groupText, text: texts[index]!, offset: index, rows: lines.length, decos: [] }
      entries.set(marker.id, entry)
      // A marker disposed with its row (erased by the board, trimmed out of the scrollback) takes its entry with it.
      try {
        marker.onDispose(() => { if (entries.get(marker.id) === entry) { dropDecos(entry); entries.delete(marker.id) } })
      } catch { /* a stand-in marker without events */ }
    }
    for (const run of runs) {
      const marker = markers[run.row]
      if (!marker || marker.isDisposed) continue
      const entry = entries.get(marker.id)
      if (!entry) continue
      try {
        const deco = term.registerDecoration({ marker, x: run.x, width: run.width, foregroundColor: colour(run.tone) })
        if (!deco) continue
        // The decoration element is an overlay over the row's cells: it must never take a click, a drag or a wheel from
        // the terminal (xterm.css gives the decoration container a z-index and pointer events).
        deco.onRender(element => { if (element.style.pointerEvents !== 'none') element.style.pointerEvents = 'none' })
        entry.decos.push(deco)
      } catch { /* xterm not open yet, or a stand-in: nothing to draw */ }
    }
  }

  /** Paint the logical lines that meet the screen now, keeping the wrapped line that starts above it; let go of the
   *  entries of rows that scrolled off (or whose rows were erased or trimmed: their markers are disposed). */
  const paintRange = (buffer: NonNullable<ReturnType<typeof normal>>, from: number, to: number): void => {
    const height = term.rows || 0
    if (!height || !buffer.length) { dropAll(); return }
    const top = Math.max(0, buffer.viewportY)
    const bottom = Math.min(buffer.length, top + height)
    if (bottom <= top) { dropAll(); return }
    let y = Math.max(0, Math.min(from, buffer.length - 1))
    while (y > 0 && buffer.getLine(y)?.isWrapped) y--
    const end = Math.min(buffer.length - 1, to)
    let lastEnd = y - 1
    while (y <= end && y < buffer.length) {
      let last = y
      while (last + 1 < buffer.length && buffer.getLine(last + 1)?.isWrapped) last++
      if (y < bottom && last >= top) { paintGroup(y, last, buffer); lastEnd = Math.max(lastEnd, last) }
      y = last + 1
    }
    let keepFirst = top
    while (keepFirst > 0 && buffer.getLine(keepFirst)?.isWrapped) keepFirst--
    prune(keepFirst, Math.max(lastEnd, bottom - 1))
  }

  /** Paint what is on the screen now. */
  const paintVisible = (): void => {
    if (busy) { stale = true; return }
    stale = false
    if (!drawable) return
    if (!on) { dropAll(); return }
    const buffer = normal()
    if (!buffer) { dropAll(); return }
    const height = term.rows || 0
    if (!height) return
    paintRange(buffer, Math.max(0, buffer.viewportY), Math.min(buffer.length - 1, buffer.viewportY + height - 1))
  }

  // Every parsed write reads the screen: a burst scrolls the view down to its end and those rows have never been
  // painted; 20 visible rows are cheap to read. `setBusy` holds the read until a burst's last slice is parsed, so a
  // 5,000-line history is one paint.
  const onParsed = () => {
    if (busy) { stale = true; return }
    if (!drawable || !on) return
    paintVisible()
  }

  if (drawable) {
    hook('onWriteParsed', onParsed)
    hook('onScroll', () => { if (busy) stale = true; else paintVisible() })
    // A scroll of the viewport's own scrollbar (a wheel, a drag of the bar) moves the screen without xterm's scroll event:
    // the renderer frame that draws those rows is what sees it, as the time column's overlay listens for too.
    hook('onRender', () => { if (busy) stale = true; else paintVisible() })
    hook('onResize', () => {
      // A resize reflowed the rows: markers moved with their lines and a row's text may differ (a line wraps
      // differently), so what was painted is forgotten and the screen read again.
      if (busy) { stale = true; return }
      if (!on) { dropAll(); return }
      dropAll()
      paintVisible()
    })
    try {
      const buffer = term.buffer as unknown as { onBufferChange?: (fn: (buffer: { type: string }) => void) => IDisposable }
      const off = buffer.onBufferChange?.(next => { if (next.type !== 'normal') dropAll(); else if (on) paintVisible() })
      if (off && typeof off.dispose === 'function') disposables.push(off)
    } catch { /* no buffer events */ }
  }
  if (on) paintVisible()

  return {
    get on() { return on },
    setOn(next: boolean) {
      if (on === next) return
      on = next
      if (!on) { dropAll(); return }
      colours = null
      paintVisible()
    },
    setBusy(next: boolean) {
      busy = next
      if (!next && stale) {
        stale = false
        if (on) paintVisible()
      }
    },
    clear() { dropAll() },
    retheme() {
      const next = toneColours(host())
      const was = colours
      colours = next
      if (!was || (was.error === next.error && was.warn === next.warn && was.ok === next.ok)) return
      if (!on) return
      dropAll()
      paintVisible()
    },
    paint() { if (on && !busy) paintVisible() },
    dispose() {
      for (const off of disposables.splice(0)) { try { off.dispose() } catch { /* gone */ } }
      dropAll()
      colours = null
    },
  }
}
