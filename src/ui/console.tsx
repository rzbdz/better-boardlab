/**
 * The serial console: a live xterm on a chip's port, streamed from boardd. Kept per board while the page is open, so
 * switching boards and back shows it as it was. `className` styles its box in the frontend's look. A frontend that uses
 * this gets the newest output on opening and a view that stays where its person put it; one that draws its own xterm
 * shares only the session (`console-session.ts`).
 *
 * A console that drops (the port went away, boardd restarted, the network hiccuped) connects again by itself, sooner at
 * first and then every few seconds, and at once when it is opened again or `reconnect` is called (a frontend's button).
 */
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon, type ISearchOptions } from '@xterm/addon-search'
import { Terminal } from '@xterm/xterm'
import { useEffect, useRef, useState } from 'react'
import { BootRail } from './bootrail.tsx'
import { BootMarksAddon, bootMarks, forgetBootMarks, type BootLine, type BootMark } from './boots.ts'
import { createHighlighter } from './console-highlight.ts'
import { clockOf, clockOfTime, createGutter, GAP, nowClock } from './console-time.ts'
import { CONSOLE_WORDS, consoleErrorText, createConsoleSession, type ConsoleOutput, type ConsoleSession, type LineClock } from './console-session.ts'

import type { ConsoleStatus } from './console-session.ts'
export type { ConsoleStatus } from './console-session.ts'
export { consoleStatusText } from './console-session.ts'

/** The least time between two redraws of a console's boot rail: four a second is as often as a strip of it is seen to move. */
const RAIL_GAP = 250

/**
 * What the console is showing: `loading` while the first screen of a stream is on its way (its history, or a replay
 * after a reconnect), `empty` once that screen is on and the console is usable with nothing on it yet (the stream is
 * live with no history and no output, or the person cleared it), and `ready` once there is output on the screen or the
 * person has started typing. A console in `empty` is not covered: it takes focus and input, and a quiet hint says
 * there is no output yet; the first line the board prints (or the first key typed) replaces the hint.
 */
export type ConsolePhase = 'loading' | 'empty' | 'ready'

/** A console of one chip, kept per board while the page is open (see `open`). */
interface Live {
  el: HTMLDivElement
  status: ConsoleStatus
  /** Why it is not live, when boardd said (see ConsoleSession.reason). */
  reason: string | null
  onStatus: (status: ConsoleStatus, reason: string | null) => void
  /**
   * What the console is showing, for the loading mask: `loading` until the first screen of a stream (its history, or
   * its first output when there is none) is drawn, `empty` when the stream came up with no history and nothing since
   * (or the console was cleared) — a usable console with nothing on it — and `ready` once there is something on the
   * screen. A reconnect clears the screen only when it lands on a new watch (the session's `onReset`), and the mask
   * covers that replay; reopening a kept console shows what it already holds.
   */
  phase: ConsolePhase
  onPhase: (phase: ConsolePhase) => void
  onError: (text: string) => void
  fit(): void
  focus(): void
  /** Connect again now, if not live. */
  reconnect(): void
  /** Clear the screen and everything scrolled out of it; the console stays connected. */
  clear(): void
  /** Go to the newest output and type there again. */
  bottom(): void
  /** The console's box was (re)placed on the page: measure it and show the newest output. */
  show(): void
  /** Whether the view is scrolled up from the newest output, and how many lines arrived since. */
  away: { up: boolean, unseen: number }
  onAway: (away: { up: boolean, unseen: number }) => void
  /**
   * Find `term` in what the console holds (its screen and scrollback), every match highlighted and the next (or
   * previous) one selected and scrolled to; false when there is none. `onResults` says which match of how many.
   */
  search(term: string, options: { regex: boolean, caseSensitive: boolean }, direction: 'next' | 'previous'): boolean
  clearSearch(): void
  onResults: (results: { index: number, count: number }) => void
  /** Open the search bar (a frontend's button, or Ctrl+F in the console). */
  openSearch(): void
  onOpenSearch: () => void
  /** The boot lines in what the console holds (see BootMarksAddon), and the marks they were found with. */
  boots: BootMarksAddon
  marks: BootMark[]
  /** How the backend stamps a line with its time, as its hello said: a boot's date is read the same way. */
  stamp(): string | null
  /** The buffer's size and the line in the middle of the view, for the boot rail. */
  view(): { first: number, count: number, current: number }
  /** Scroll so line `line` of the buffer is near the top, and stop following the output. */
  scrollTo(line: number): void
  /** Scroll the view by a wheel's distance in pixels: the rail a wheel stepped nothing with hands it here, and the view
   *  scrolls as it does under any wheel. A viewport that cannot say where it is is measured first, not scrolled. */
  wheel(pixels: number): void
  /** Told when the view moves (scrolled, or output arrived). */
  onView: Set<() => void>
  /** Draw it in another of the console's schemes (see CONSOLE_THEMES), without touching what it holds. */
  theme(name: string): void
  /** Whether each new line is drawn with the time it was read (see `savedConsoleTime`), beside the row, not in it. */
  time: boolean
  /** Draw each new line's time beside it, or stop; the choice is kept for this browser. The stream is never touched. */
  setTime(on: boolean): void
  /** Colour result words (`console-highlight.ts`), or stop; kept per browser, never in the stream. */
  setHighlight(on: boolean): void
  /** The page placed the console's box: remember its inset and put the margin the times need back on top of it. */
  place(inset: string): void
  dispose(): void
}

/**
 * The search's highlights: every match amber, the current one brighter, and both marked on the scrollbar. The blocks are
 * translucent amber rather than a fixed dark brown: a match's text keeps the terminal's own foreground, so the block has
 * to read under a light scheme's dark text and a dark scheme's light text alike, and only a tint over the scheme's own
 * background does.
 */
const FOUND: NonNullable<ISearchOptions['decorations']> = {
  matchBackground: 'rgba(250, 204, 21, .28)', matchBorder: 'rgba(250, 204, 21, .55)', matchOverviewRuler: '#d4a72c',
  activeMatchBackground: 'rgba(250, 204, 21, .62)', activeMatchBorder: '#facc15', activeMatchColorOverviewRuler: '#facc15',
}
/** Move a scroll box by a wheel's distance in pixels. Exported for the test that a wheel over the boot strip's
 *  pass-through moves the console: it is the one place the console's view is scrolled by a wheel. */
export function scrollViewport(viewport: { scrollTop: number } | null, pixels: number): void {
  if (viewport) viewport.scrollTop += pixels
}
const lives = new Map<string, Live>()
const MAX = 4

import { CONSOLE_THEMES, consoleTheme, onConsoleTheme, transparentConsole, xtermTheme } from './console-themes.ts'
export { CONSOLE_THEMES, consoleTheme, savedConsoleTheme, rememberConsoleTheme, onConsoleTheme, type ConsoleTheme } from './console-themes.ts'

function open(board: string, die: string | undefined): Live {
  const key = `${board}\0${die ?? ''}`
  const known = lives.get(key)
  if (known) { known.reconnect(); return known }
  // The terminal fills its box absolutely, so its own size never feeds back into the box it is measured from.
  const el = document.createElement('div')
  el.style.cssText = 'position:absolute;inset:0;overflow:hidden'
  const term = new Terminal({
    cursorBlink: true, fontSize: 13, lineHeight: 1.25, scrollback: 200_000, allowProposedApi: true,
    // A look from a page that draws glass behind the console asks xterm for no background of its own (console-themes.ts):
    // the page shows through, and the scheme's colours still draw the text. Taken only at creation, so a page that can
    // change it sets it before any console exists.
    allowTransparency: transparentConsole(),
    fontFamily: '"SF Mono", ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace',
    theme: xtermTheme(consoleTheme()),
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  // At most this many matches are highlighted; past it the count says so (and the log tab searches it all).
  const finder = new SearchAddon({ highlightLimit: 2000 })
  term.loadAddon(finder)
  // Where each boot starts in what the console holds, found as output is written.
  const boots = new BootMarksAddon()
  term.loadAddon(boots)
  // The time each line was read, drawn beside its row: a marker and a decoration, never a byte in the board's stream
  // (console-time.ts). The theme's own colours flow into it through the page's CSS.
  const gutter = createGutter(term)
  // Result words (`error`, `warning`, `[  OK  ]`, …) coloured as the log page does (`console-highlight.ts`): a decoration
  // over the word's cells, never a byte in the board's stream.
  const marks = createHighlighter(term, { host: () => el, on: savedConsoleHighlight() })
  let hostInset = ''
  /**
   * Room for the time in the console's left margin: the terminal's box is moved right by the width of a time plus a gap,
   * so the decoration drawn at `right: 100%` (console-time.ts) lands in that margin and never over the board's first cell.
   * With the times off the box is the whole console again. The margin is part of the box's placement, not its padding:
   * xterm's fit reads the box's computed width and subtracts only the terminal's own padding, so a padding laid over the
   * content-box area drew the screen `room` pixels past the box's right edge, over the scrollbar. It is set again whenever
   * xterm opens, because a console opened for the first time has not measured a font yet — a margin applied only after
   * the first fit left a fresh console clipping its times at its left edge.
   */
  const paint = () => {
    const room = live.time ? gutter.width() + GAP : 0
    // The page's own padding is the box's inset when it said one; until it does, the creation's `inset: 0`. The box is
    // never moved: the time is drawn to the left of the grid (`right: 100%`, console-time.ts), and the box's own
    // `overflow: hidden` would clip it if the box started where the times are.
    live.el.style.inset = hostInset || '0'
    // Room for the times is padding on the terminal itself (`.xterm`), not the box: the decoration hangs into that padding
    // — inside the element's clip — so the times stay visible, and xterm's fit subtracts the terminal's own padding, so
    // the grid is not drawn over the scrollbar. The box's padding is none; the terminal fills it.
    live.el.style.paddingLeft = ''
    if (term.element) term.element.style.paddingLeft = room ? `${room}px` : ''
  }
  const inset = (on: boolean) => {
    if (!opened) return
    live.time = on
    paint()
    live.fit()
  }
  // Ctrl+F (Cmd+F on a Mac) in the console opens its search instead of being typed to the board.
  term.attachCustomKeyEventHandler(event => {
    if (event.type === 'keydown' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') { event.preventDefault(); live.openSearch(); return false }
    return true
  })
  let opened = false, frame = 0
  let session!: ConsoleSession
  const live: Live = {
    el, status: 'connecting', reason: null, onStatus: () => {}, phase: 'loading', onPhase: () => {}, onError: text => console.error(`Console input: ${text}`),
    // xterm redraws what it holds in the new theme; the result words' tones (--console-hl-*) are read again too.
    theme(name: string) { term.options.theme = xtermTheme(name); marks.retheme() },
    // Turning the time off takes it off everything already drawn and shows what follows as the board sent it; turning
    // it back on puts a time beside every line still held (the gutter keeps each line's clock), so the two are one
    // consistent view of the same output rather than a console whose older lines have no time.
    time: savedConsoleTime(),
    setTime(on: boolean) {
      live.time = on
      gutter.setOn(on)
      rememberConsoleTime(on)
      inset(on)
    },
    // On colours every row on screen, off takes the colour away; the board's bytes are never touched either way.
    setHighlight(on: boolean) { marks.setOn(on); rememberConsoleHighlight(on) },
    place(next: string) { hostInset = next; paint(); if (opened) live.fit() },
    // At most once a frame, and only when the cell grid changes: resizing to the same rows and columns is what made
    // a maximised window shake (fit → reflow → resize event → fit …).
    fit() {
      if (!opened) { term.open(el); opened = true; el.querySelector('.xterm-viewport')?.addEventListener('scroll', () => look(), { passive: true }) }
      // The terminal's own font is now known (a resize or another scheme may have changed it): the time's margin is
      // measured against it again before the grid is proposed, so the margin and the columns it leaves agree.
      paint()
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (!el.isConnected || !el.clientWidth || !el.clientHeight) return
        const next = fit.proposeDimensions()
        if (next && Number.isFinite(next.cols) && Number.isFinite(next.rows) && (next.cols !== term.cols || next.rows !== term.rows)) term.resize(Math.max(next.cols, 2), Math.max(next.rows, 1))
        // A console that was taken off the page and put back (another board, the log tab, back) comes back with a
        // scroll area xterm never re-measured: its viewport then reads every scroll as line 0, and one flick sends
        // the whole view to the oldest line. `settle()` puts the measurement and the place right after every fit.
        settle()
      })
    },
    focus() { term.focus() },
    reconnect() { session.reconnect() },
    // The screen is emptied, and its boots are counted again from what is left: the console is its own range, so a
    // cleared console's rail starts over (`BootMarksAddon.reset` forgets its lines and scans the empty buffer).
    clear() { flushPending(); term.clear(); boots.reset(); gutter.clear(); marks.clear(); settle(true); term.focus(); outputWritten = false; expecting = 'none'; setPhase('empty') },
    bottom() { following = true; settle(true); term.focus() },
    // A console is opened on the newest output, and opened again on it after the page put it back (another board,
    // the log tab): a person entering a board wants its console where it is now, not where they last left the scroll.
    show() { following = true; settle(true) },
    away: { up: false, unseen: 0 }, onAway: () => {},
    search(text, options, direction) {
      if (!text) { finder.clearDecorations(); live.onResults({ index: -1, count: 0 }); return false }
      const how: ISearchOptions = { regex: options.regex, caseSensitive: options.caseSensitive, decorations: FOUND }
      return direction === 'next' ? finder.findNext(text, { ...how, incremental: true }) : finder.findPrevious(text, how)
    },
    clearSearch() { finder.clearDecorations(); term.clearSelection(); live.onResults({ index: -1, count: 0 }) },
    onResults: () => {},
    openSearch() { live.onOpenSearch() },
    onOpenSearch: () => {},
    boots, marks: [],
    stamp: () => session.stamp,
    view() { const buffer = term.buffer.active; return { first: 0, count: buffer.length, current: buffer.viewportY + Math.floor(term.rows / 2) } },
    scrollTo(line) { following = false; if (!usable()) settle(); term.scrollToLine(Math.max(0, line - 2)) },
    wheel(pixels) {
      // The viewport is the scroller: moved through it, xterm's own scroll listener runs and the view's place is
      // recorded as a person's scroll would be. A viewport that cannot show the buffer (a bar never measured on this
      // page) is measured first, so the wheel after it is not a gesture that did nothing.
      if (!usable()) { settle(); return }
      scrollViewport(viewport ?? el.querySelector('.xterm-viewport'), pixels)
    },
    onView: new Set(),
    dispose() { session.dispose(); gutter.dispose(); marks.dispose(); term.dispose(); el.remove(); lives.delete(key) },
  }
  // Whether the view follows the newest output. xterm has a flag of its own, but it only knows what the scrollbar
  // told it: a viewport whose scroll area is not measured yet reports every scroll as line 0 and calls it a person
  // scrolling up. Ours is kept from what the person does to a viewport that can answer (`usable()`), and the view
  // is put back where it should be whenever that answer cannot be trusted.
  let following = true
  /**
   * The console's phase, which the page's loading mask reads: `loading` while the first screen of a stream is on its
   * way (before its history, or its first output if it has none) or while a replay after a reconnect is being drawn;
   * `empty` when the stream came up with nothing to draw and nothing has arrived since (or the person cleared it) — the
   * console is usable then, and a quiet hint says there is no output yet; `ready` once the screen has output on it, or
   * the person has typed at the empty console.
   */
  const setPhase = (next: ConsolePhase) => {
    if (live.phase === next) return
    live.phase = next
    live.onPhase(next)
  }
  /**
   * A stream's screen is drawn: the mask lifts after the frame that painted it (two frames, as the log view waits),
   * so it never leaves a blank grid behind. `ready` false: the stream came up with nothing, so the console is usable
   * with no output on it (an empty console, not a mask). A console already out of `loading` stays where it is: output
   * on screen stays `ready`, and a cleared console stays `empty` until a line arrives (which makes it `ready`).
   */
  let lift = 0
  const settleMask = (ready: boolean) => {
    if (live.phase !== 'loading') return
    cancelAnimationFrame(lift)
    lift = requestAnimationFrame(() => {
      lift = requestAnimationFrame(() => {
        lift = 0
        if (live.phase !== 'loading') return
        setPhase(ready ? 'ready' : 'empty')
      })
    })
  }
  /** What the stream whose first screen is on its way has told us: no history yet, a replay of `count` lines coming,
   *  or a history of nothing. The mask is decided when everything written has been parsed. */
  let expecting: 'none' | 'replay' | 'empty' = 'none'
  /** Writes handed to xterm whose parse has not finished yet, and whether any of them is the board's output (a note of
   *  the page's own is not: a stream that only said why it was not up has nothing on its screen). */
  let writesInFlight = 0
  let outputWritten = false
  /** Whether xterm's write queue still has bytes to parse after the item whose callback just ran: a burst queued in
   *  several writes is parsed over several slices, and the time column waits for the last slice before redrawing. */
  const parserBusy = () => {
    const wb = (term as unknown as { _core?: { _writeBuffer?: { _writeBuffer?: unknown[], _bufferOffset?: number } } })._core?._writeBuffer
    return !!wb && Array.isArray(wb._writeBuffer) && (wb._writeBuffer.length - (wb._bufferOffset ?? 0) > 1)
  }
  const writeToTerm = (text: string, board: boolean, then?: () => void) => {
    if (board) outputWritten = true
    writesInFlight++
    // The bytes are about to be parsed: the overlay waits until the last queued write has been parsed before it
    // redraws, so a burst written in several pieces does not redraw the viewport for every piece's line feeds. The
    // callback runs after the parse of this write is done (and after its `onWriteParsed` events for that slice): a
    // busy parser leaves the overlay stale for the next slice, a settled one draws.
    gutter.setBusy(true)
    marks.setBusy(true)
    term.write(text, () => {
      writesInFlight--
      then?.()
      if (!parserBusy()) { gutter.setBusy(false); marks.setBusy(false) }
      if (writesInFlight > 0) return
      // Everything written is parsed: the first screen is on the screen (its last byte is), the mask can lift after the
      // frame that paints it. A stream that came up with nothing, or that only wrote the page's notice of why it is
      // not up, is an empty console unless the screen already holds output.
      if (expecting === 'replay') { expecting = 'none'; settleMask(true) }
      else if (expecting === 'empty') { expecting = 'none'; settleMask(outputWritten || term.buffer.active.length > term.rows) }
      // Output arriving on a console that is already usable (the stream came up empty, or the person cleared it) ends
      // the empty state at once; while the mask is up, it lifts it once the frame is painted.
      if (outputWritten) { if (live.phase === 'empty') setPhase('ready'); else if (live.phase === 'loading') settleMask(true) }
    })
  }
  /** Whether the viewport can say where in the buffer it is: a pinned scrollbar (a bar not yet measured, or a
   *  console whose rows all fit) has no position to report, so it can be neither read nor believed. The viewport
   *  element is found once and asked through it: `querySelector` per write was a walk of the console's DOM on every
   *  line the board printed. */
  let viewport: HTMLElement | null = null
  const usable = () => (viewport ??= el.querySelector('.xterm-viewport')) && viewport.scrollHeight > viewport.clientHeight + 1
  // `usable()` is a layout read (scrollHeight/clientHeight), and `look()` runs on every scroll event xterm fires during
  // a parse; within one task several of them read the layout after it was just dirtied. The answer is kept for the rest
  // of the task: nothing can change the layout between two synchronous calls, and the next task measures again.
  let usableInTask = false, usableValue = false
  const canScroll = () => {
    if (usableInTask) return usableValue
    usableValue = !!usable()
    usableInTask = true
    queueMicrotask(() => { usableInTask = false })
    return usableValue
  }
  /** Put the view where it belongs after the box or the console's place on the page changed: a scroll area that
   *  cannot show the buffer's height is one xterm never measured on this page (a console put back after another
   *  board or the log tab), so it is measured again — one row down and back is the public way to do that, and it is
   *  done at most every few fits so a window being dragged does not reflow the buffer on every frame. A following view
   *  then goes to the newest output, where a person coming back to a console expects to be. */
  let nudged = 0
  const settle = (toBottom = false) => {
    // However the person left it, the bar is made trustworthy again: a scroll that arrives before that would read as
    // line 0 and take a person reading scrollback to the top, which is the complaint this fixes.
    if (term.buffer.active.length > term.rows + 1 && !usable() && Date.now() - nudged > 250) {
      nudged = Date.now()
      const rows = term.rows
      term.resize(term.cols, rows + 1)
      term.resize(term.cols, rows)
      viewport = null
      usableInTask = false
    }
    if (toBottom || following) term.scrollToBottom()
  }
  // Scrolled up means the viewport is above the newest line. New output while away is counted (in lines it moved the
  // bottom by), so the button can say how much is waiting below.
  let base = 0
  const tell = (next: { up: boolean, unseen: number }) => {
    if (next.up === live.away.up && next.unseen === live.away.unseen) return
    live.away = next; live.onAway(next)
  }
  // A correction made from inside a scroll event fires another one: the flag keeps that one from correcting again.
  let fixing = false
  /** Report where the view is: scrolled away from the newest line and, while away, how many lines arrived below. */
  const place = (up: boolean) => {
    const buffer = term.buffer.active
    const grew = Math.max(0, buffer.baseY - base); base = buffer.baseY
    tell({ up, unseen: up ? live.away.unseen + (live.away.up ? grew : 0) : 0 })
  }
  // A scroll: the person moved the view, or xterm did. Where it is can only be believed from a viewport that can
  // show the buffer's height (`usable()`).
  const look = () => {
    live.onView.forEach(fn => fn())
    const buffer = term.buffer.active
    if (canScroll()) following = buffer.viewportY >= buffer.baseY
    // A scroll the bar could not describe: nobody can have scrolled a pinned bar, so this is xterm reading line 0 out
    // of it. A following view is put back on the newest output; a person reading scrollback is left where they are.
    else if (following && !fixing) {
      fixing = true
      try { term.scrollToBottom() } finally { fixing = false }
    }
    place(following ? false : buffer.viewportY < buffer.baseY)
  }
  // Output arrived. A following view goes to the newest line — a no-op when it is already there, xterm's scroll
  // returning at once for no distance — and nothing here reads the page's layout: the viewport's measured height is
  // asked for when the person scrolls (`look`), not on every write. Readers of the view are told on the next frame
  // (`live.onView` is debounced by whoever draws), not before this batch of output is parsed.
  const arrival = () => {
    if (following) term.scrollToBottom()
    live.onView.forEach(fn => fn())
    if (!following) place(true)
  }
  term.onScroll(look)
  term.onWriteParsed(arrival)
  // -1 as the index: more matches than are highlighted.
  finder.onDidChangeResults(({ resultIndex, resultCount }) => live.onResults({ index: resultIndex, count: resultCount }))
  gutter.setOn(live.time)
  inset(live.time)
  /**
   * Where the line being written is: the cursor's row, or null when the screen is not a log (a firmware's own screen,
   * a full-screen application). A time beside a line only means something for a screen drawn as lines; the alternate
   * buffer (a program's own picture) is left as the program drew it.
   */
  const unfinished = (): number | null => {
    const buffer = term.buffer.active
    if (buffer.type !== 'normal') return null
    return buffer.baseY + buffer.cursorY
  }
  /**
   * A line's row, worked out from the buffer after a batch was parsed. Every line end in the batch is walked backwards
   * from the cursor: a line feed moved the cursor below the line, while a carriage return with no line feed (a progress
   * bar redrawing its row) stayed on it. A wrapped line ends on its last row, and its time goes on the row it began on.
   */
  const firstRowOf = (row: number): number => {
    const buffer = term.buffer.active
    let at = Math.max(0, row)
    while (at > 0 && buffer.getLine(at)?.isWrapped) at--
    return at
  }
  /** The drawn clock of a line's read time, in the console's `HH:MM:SS` form; null when there is no time. */
  const clockText = (clock: LineClock): string =>
    clock.at === 'stamp' ? clockOf(clock.stamp) ?? nowClock() : clock.at === 'time' ? clockOfTime(clock.ms) : nowClock()
  /** One piece the console writes: its bytes, the clock of the line it ended (null for a blank one or no line), and the
   *  clock of the line it leaves unfinished. */
  interface Piece { text: string, clock: string | null, live: string | null, endsLF: boolean, endsCR: boolean, notice?: boolean }
  /** Write a burst as one xterm write (a parse per burst, not per line), then stamp every line the burst ended. */
  const writePieces = (pieces: Piece[]) => {
    if (!pieces.length) return
    const text = pieces.map(piece => piece.text).join('')
    const last = pieces[pieces.length - 1]!
    // The line the burst leaves unfinished (if any) keeps the clock of the moment its first bytes were read — the
    // backend/host read time of the write that began it, not the second the page painted or redrew it.
    const liveClock = !last.endsLF && !last.endsCR && last.live !== null ? last.live ?? undefined : undefined
    writeToTerm(text, pieces.some(piece => !piece.notice), () => {
      const buffer = term.buffer.active
      let nextStart: number | null = null
      const cursorRow = buffer.baseY + buffer.cursorY
      if (!last.endsLF && !last.endsCR) nextStart = firstRowOf(cursorRow)
      // The clocks are placed in the order the lines were read (oldest first) into one list, then stamped in one pass:
      // each line on the row of the logical line it ended (a wrapped line keeps its time on its first row).
      const stamps: Array<{ clock: string, row: number }> = []
      for (let index = pieces.length - 1; index >= 0; index--) {
        const piece = pieces[index]!
        if (piece.endsCR && !piece.endsLF) {
          // A redraw in place is the same logical line as what follows it on that row.
          const start = nextStart ?? firstRowOf(cursorRow)
          if (piece.clock) stamps.push({ clock: piece.clock, row: start })
          nextStart = start
        } else if (piece.endsLF) {
          const endRow = (nextStart ?? cursorRow) - 1
          const start = firstRowOf(endRow)
          if (piece.clock) stamps.push({ clock: piece.clock, row: start })
          nextStart = start
        }
      }
      if (stamps.length) gutter.stampMany(stamps.reverse())
      // The unfinished line shows the time it was first read at; a line already open keeps it when later writes add
      // to it or redraw it.
      gutter.live(unfinished(), liveClock)
    })
  }
  // Output pieces arriving in one stream event are written together: a burst of a thousand lines is one xterm parse
  // (and one renderer frame), not a thousand timers. The microtask runs as soon as the event handler returns, so a
  // lone line is still drawn at once.
  let pending: Piece[] | null = null
  const flushPending = () => {
    const pieces = pending
    pending = null
    if (pieces) writePieces(pieces)
  }
  /**
   * A piece with no cursor-moving byte (no escape sequence, no carriage return other than in a CRLF): a plain line end
   * whose row the batch can work out from the end state. Anything else (a firmware repainting its screen, a progress
   * bar redrawing its row) is written on its own and its time placed by the cursor where its write left it.
   *
   * A line may still carry the sequences a shell colours its words with (SGR, `CSI … m`), erase to the end of its own
   * row (`CSI K`), or erase from the cursor down (`CSI J`, no parameter or 0), and a backspace: none of them moves the
   * cursor to another row, so a history full of `ls --color` output is still one write and one parse rather than one
   * write per coloured line (which made a coloured log's replay a burst of parses and redraws). A sequence that moves
   * the cursor or clears more than the row it is on (home, cursor up, an entire screen erase) is not one of these.
   */
  const NEUTRAL_ESCAPES = /\x1b\[[0-9;]*m|\x1b\[[0-9;]*K|\x1b\[0?J|\x08/g
  const batchable = (text: string) => !text.startsWith('\n') && !/\r(?!\n)/.test(text) && !/[\x1b\x08]/.test(text.replace(NEUTRAL_ESCAPES, ''))
  const receive = (output: ConsoleOutput) => {
    const { text, lines, notice } = output
    const line = lines[0]
    // Every line gets a margin time, whatever backend carries it: the backend's own stamp when its hello named one and
    // the line carries it, else the time the backend/host read the bytes (the console stream's `times=1`), else the
    // page's clock. A replayed line and a live line are timed the same way.
    const clock = line ? clockText(line.clock) : null
    const liveClockText = output.current ? clockText(output.current) : null
    if (!batchable(text)) {
      flushPending()
      // A bare carriage return redraws the row the cursor is on: that row is still the open line, with the clock of
      // the write that just redrew it. A line feed moves to a fresh row, which starts without a clock of its own.
      const redraw = /\r(?!\n)$/.test(text)
      const open = output.current ? liveClockText ?? undefined : redraw ? clock ?? undefined : undefined
      writeToTerm(text, !notice, () => {
        if (clock) {
          const buffer = term.buffer.active
          const row = buffer.baseY + buffer.cursorY
          gutter.stamp(clock, redraw ? row : row - 1)
        }
        gutter.live(unfinished(), open)
      })
      return
    }
    const piece: Piece = { text, clock, live: liveClockText, endsLF: /\n$/.test(text), endsCR: /\r$/.test(text), notice }
    if (pending) pending.push(piece)
    else {
      pending = [piece]
      queueMicrotask(flushPending)
    }
  }
  session = createConsoleSession({
    // The board's bytes reach the screen exactly as they came. Pieces arriving together are written as one xterm write,
    // and the times of the lines they ended are placed once xterm has parsed them (the callback): before that the
    // buffer does not yet hold the line, so a time would land on the row above it. Writing a stamp into the stream
    // itself is what broke a firmware's own screen — see `console-time.ts`.
    board, die,
    onOutput: receive,
    // The replay's lines are about to be handed over; the mask lifts when the last of the bytes written is parsed and
    // a frame has painted them. Nothing to replay: the stream is up, empty unless the screen already holds output.
    onHistory: count => {
      if (count > 0) { expecting = 'replay'; return }
      expecting = 'empty'
      // The replay's notice (if any) is written in the microtask after this event: decide once that is written.
      queueMicrotask(() => {
        if (expecting === 'empty' && writesInFlight === 0) {
          expecting = 'none'
          settleMask(outputWritten || term.buffer.active.length > term.rows)
        }
      })
    },
    onStatus: (status, reason) => { live.status = status; live.reason = reason; live.onStatus(status, reason) },
    // A reconnect landed on a new watch, whose history is the whole log: the screen is this watch's now, not the old
    // one's, so it is emptied first — drawing the replay over the old screen repeated the whole log on it. The times and
    // the boots go with it (the replay the session draws next is scanned again as it lands), and the view is taken to
    // the newest line — a person returning to a board wants its console where it is now.
    onReset: () => { flushPending(); term.clear(); gutter.clear(); marks.clear(); boots.reset(); settle(true); outputWritten = false; expecting = 'none'; setPhase('loading') },
    onError: error => live.onError(consoleErrorText(error)),
  })
  // Typing at an empty console is the person's own way to ask the board for output: the first key takes the hint away
  // (the board's answer itself would anyway), and the terminal is already what received it.
  term.onData(data => { session.input(data); if (live.phase === 'empty') setPhase('ready') })
  void bootMarks(board, die).then(marks => { live.marks = marks; boots.setMarks(marks) }, () => {})
  lives.set(key, live)
  while (lives.size > MAX) [...lives.values()][0]!.dispose()
  return live
}

window.addEventListener('pagehide', () => { for (const live of [...lives.values()]) live.dispose() })
// A person picking a scheme redraws every console on the page (a theme picked in another tab arrives as a storage event).
onConsoleTheme(name => { for (const live of lives.values()) live.theme(name) })

/** Connect a board's console again now (a frontend's 重连 button). Its boot marks are read again with it: a site sync
 * may have changed them while the console was open. */
export function reconnectConsole(board: string, die?: string) {
  forgetBootMarks(board, die)
  lives.get(`${board}\0${die ?? ''}`)?.reconnect()
}

/** Clear a board's console (a frontend's 清屏 button): the screen and its scrollback, without disconnecting. */
export function clearConsole(board: string, die?: string) { lives.get(`${board}\0${die ?? ''}`)?.clear() }

// A new key, not the one the byte-stamping switch wrote: that switch's stored value was read against a design that
// changed the stream, and this one draws the time beside the row (`console-time.ts`). Every browser starts with the
// times on, and its own clicks from here are kept under this key.
const TIME_KEY = 'boardlab.console.time.gutter'
/**
 * Whether this browser's consoles show each line's time. On unless this browser turned it off (the toolbar): the time is
 * a column beside the board's output, never a byte in its stream, so it cannot break a firmware's own screen. Kept per
 * browser (not per console).
 */
export function savedConsoleTime(): boolean {
  try { return localStorage.getItem(TIME_KEY) !== 'off' } catch { return true }
}
function rememberConsoleTime(on: boolean) { try { localStorage.setItem(TIME_KEY, on ? 'on' : 'off') } catch {} }
/** Show each new line with the time it was read, or the stream as it came (a frontend's 时间 button). */
export function setConsoleTime(board: string, die: string | undefined, on: boolean) { lives.get(`${board}\0${die ?? ''}`)?.setTime(on) }

// The result words' switch (`console-highlight.ts`), beside the time column's. Every browser starts with the words
// coloured, as the log page does, and its own clicks are kept under this key.
const MARK_KEY = 'boardlab.console.highlight'
/** Whether this browser's consoles colour each line's result words (error red, warning amber, ok green). On unless
 *  this browser turned it off (the toolbar). Kept per browser (not per console). */
export function savedConsoleHighlight(): boolean {
  try { return localStorage.getItem(MARK_KEY) !== 'off' } catch { return true }
}
function rememberConsoleHighlight(on: boolean) { try { localStorage.setItem(MARK_KEY, on ? 'on' : 'off') } catch {} }
/** Colour each line's result words, or stop (a frontend's 高亮 button). */
export function setConsoleHighlight(board: string, die: string | undefined, on: boolean) { lives.get(`${board}\0${die ?? ''}`)?.setHighlight(on) }

/** Open the search bar of a board's console (a frontend's 搜索 button). */
export function searchConsole(board: string, die?: string) { lives.get(`${board}\0${die ?? ''}`)?.openSearch() }

const SPOT_KEY = 'boardlab.console.jump'
/** Where the person left the button, as fractions of the console box (so it stays put when the box resizes). */
function savedSpot(): { x: number, y: number } | null {
  try { const v = JSON.parse(localStorage.getItem(SPOT_KEY) ?? 'null'); return v && Number.isFinite(v.x) && Number.isFinite(v.y) ? { x: Math.min(1, Math.max(0, v.x)), y: Math.min(1, Math.max(0, v.y)) } : null } catch { return null }
}

/**
 * The floating "to the newest output" button: shown only while the view is scrolled up, with the number of lines
 * that arrived since. It can be dragged anywhere inside the console (a press that moves is a drag, not a click) and
 * stays where it was left. `className` lets a frontend give it its look.
 */
function JumpToBottom({ live, box, className }: { live: Live, box: HTMLDivElement | null, className: string }) {
  const [away, setAway] = useState(live.away)
  const [moving, setMoving] = useState(false)
  const [spot, setSpot] = useState(savedSpot)
  const drag = useRef<{ id: number, x: number, y: number, moved: boolean } | null>(null)
  const self = useRef<HTMLButtonElement>(null)
  useEffect(() => { live.onAway = setAway; setAway(live.away); return () => { live.onAway = () => {} } }, [live])
  const place = (clientX: number, clientY: number) => {
    if (!box || !self.current || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return
    const r = box.getBoundingClientRect(), b = self.current.getBoundingClientRect()
    // The same formula the style uses: left = 8 + x * (width - 16 - own width), so it stays inside at any width.
    const roomX = r.width - 16 - b.width, roomY = r.height - 16 - b.height
    const x = roomX > 0 ? (clientX - r.left - b.width / 2 - 8) / roomX : 1, y = roomY > 0 ? (clientY - r.top - b.height / 2 - 8) / roomY : 1
    setSpot({ x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) })
  }
  if (!away.up) return null
  // Unmoved, it sits bottom centre, clear of the scrollbar and the boot rail beside it.
  const at = spot ?? { x: 0.5, y: 1 }
  return (
    <button ref={self} type="button" className={`${className}${away.unseen ? ' has-new' : ''}${moving ? ' dragging' : ''}`} aria-label="滚到最新输出" title="滚到最新输出（可拖动）"
      style={{ position: 'absolute', zIndex: 4, touchAction: 'none', left: `calc(8px + (100% - 16px) * ${at.x})`, top: `calc(8px + (100% - 16px) * ${at.y})`, transform: `translate(${-at.x * 100}%, ${-at.y * 100}%)` }}
      onPointerDown={event => { if (event.button > 0) return; drag.current = { id: event.pointerId ?? 0, x: event.clientX, y: event.clientY, moved: false }; try { event.currentTarget.setPointerCapture(event.pointerId) } catch {} }}
      onPointerMove={event => {
        const d = drag.current
        if (!d || d.id !== (event.pointerId ?? 0)) return
        if (!d.moved && Math.hypot(event.clientX - d.x, event.clientY - d.y) < 4) return
        d.moved = true; setMoving(true); place(event.clientX, event.clientY)
      }}
      onPointerUp={event => {
        const d = drag.current; drag.current = null; setMoving(false)
        if (!d || d.id !== (event.pointerId ?? 0)) return
        if (d.moved) { setSpot(current => { try { if (current) localStorage.setItem(SPOT_KEY, JSON.stringify(current)) } catch {} return current }) }
        else live.bottom()
      }}
      onPointerCancel={() => { drag.current = null; setMoving(false) }}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); live.bottom() } }}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
      {away.unseen > 0 && <span>{away.unseen > 999 ? '999+' : away.unseen} 行新输出</span>}
    </button>
  )
}

/**
 * The console's search bar: what the console holds is searched as the person types, every match highlighted, Enter
 * for the next and Shift+Enter for the one before, Esc to close. `onHistory` offers the same search over the whole log
 * (what has scrolled out of the console too), for a frontend that has one.
 */
function SearchBar({ live, className, onHistory }: { live: Live, className: string, onHistory?: (text: string, regex: boolean) => void }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [regex, setRegex] = useState(false)
  const [caseSensitive, setCase] = useState(false)
  const [results, setResults] = useState<{ index: number, count: number } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    live.onOpenSearch = () => { setOpen(true); requestAnimationFrame(() => { input.current?.focus(); input.current?.select() }) }
    live.onResults = setResults
    return () => { live.onOpenSearch = () => {}; live.onResults = () => {} }
  }, [live])
  const bad = regex && !!text && (() => { try { new RegExp(text); return false } catch { return true } })()
  // As the person types: the match nearest the cursor, the rest highlighted.
  useEffect(() => { if (open && !bad) live.search(text, { regex, caseSensitive }, 'next') }, [open, text, regex, caseSensitive])
  const close = () => { setOpen(false); setResults(null); live.clearSearch(); live.focus() }
  if (!open) return null
  const count = !text || bad ? '' : results === null ? '' : results.count === 0 ? '没有匹配' : results.index < 0 ? `${results.count}+ 处` : `${results.index + 1} / ${results.count}`
  const go = (direction: 'next' | 'previous') => { if (text && !bad) live.search(text, { regex, caseSensitive }, direction) }
  return (
    <div className={className} role="search" style={{ position: 'absolute', zIndex: 5, top: 8, right: 8 }}>
      <input ref={input} value={text} aria-label="在串口里搜索" placeholder="在串口里搜索" className={bad ? 'bad' : ''} spellCheck={false}
        onChange={event => setText(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); close() }
          else if (event.key === 'Enter') { event.preventDefault(); go(event.shiftKey ? 'previous' : 'next') }
        }} />
      <span className="count" aria-live="polite">{count}</span>
      <button type="button" className={caseSensitive ? 'on' : ''} aria-pressed={caseSensitive} title="区分大小写" onClick={() => setCase(!caseSensitive)}>Aa</button>
      <button type="button" className={regex ? 'on' : ''} aria-pressed={regex} title="正则" onClick={() => setRegex(!regex)}>.*</button>
      <button type="button" aria-label="上一个匹配" title="上一个（Shift+Enter）" disabled={!text || bad} onClick={() => go('previous')}>↑</button>
      <button type="button" aria-label="下一个匹配" title="下一个（Enter）" disabled={!text || bad} onClick={() => go('next')}>↓</button>
      {onHistory && <button type="button" className="wide" title="串口里只留着最近的输出；在整个日志里搜" disabled={!text || bad} onClick={() => { onHistory(text, regex); close() }}>搜整个日志</button>}
      <button type="button" aria-label="关闭搜索" title="关闭（Esc）" onClick={close}>×</button>
    </div>
  )
}

/**
 * The boot rail over the live console. The console is a screen, not the log: what it shows is the boot lines in its own
 * buffer — the boots that ran while it was watched, and the ones in the history it was opened or replayed with — so a
 * boot a person can scroll to here is a boot they can also go to here. A clear empties that buffer, and its boots are
 * counted again from it (`boots.reset` and the scan that follows), which is the rail's history, not boardd's.
 *
 * A boot a clear took out is no longer on the console. A person who wants a boot from before this screen reads it in
 * the 日志 tab, which shows the whole log.
 */
function ConsoleBoots({ live, board, die, className }: { live: Live, board: string, die?: string, className: string }) {
  const [revision, redraw] = useState(0)
  useEffect(() => {
    // Output and scrolling move where the view is. A scroll (every line feed while following) and a new boot line are one
    // redraw per frame, and the rail is a strip of the log: four a second is as often as it can be seen to move. A change
    // that arrives inside that gap is not dropped — it is drawn when the gap ends, or the last change of a burst (a
    // clear emptying the rail) would never reach the page.
    let frame = 0, timer: ReturnType<typeof setTimeout> | undefined, last = 0
    const draw = () => {
      frame = 0
      const wait = RAIL_GAP - (Date.now() - last)
      if (wait > 0) { clearTimeout(timer); timer = setTimeout(draw, wait); return }
      last = Date.now()
      redraw(n => n + 1)
    }
    const later = () => { if (!frame) frame = requestAnimationFrame(draw) }
    const off = live.boots.onChange(later)
    live.onView.add(later)
    return () => { off(); live.onView.delete(later); cancelAnimationFrame(frame); clearTimeout(timer) }
  }, [live])
  // The buffer's own boot lines, numbered as the console's view numbers them: the console is its own range. Redrawn with
  // the rail (`revision`): the buffer's markers move as it scrolls and drops its oldest lines.
  const view = live.view()
  // Read here, in the render, not inside the memo below: the addon's list is a live array, and a memo over it would not
  // see a line added to it (a boot that ran while the console watched) until something else changed. `revision` is what
  // says a render is owed for it (the addon's `onChange` bumps it).
  void revision
  const lines: BootLine[] = live.boots.lines.map(item => ({ line: item.marker.line, id: item.id, text: item.text }))
  // `stamp`: how the backend prefixes a line with its time, read from its hello — the rail dates a boot by the same
  // format the console does, not by one baked into the page (a second backend that stamps another way still dates its).
  return <BootRail board={board} die={die} marks={live.marks} lines={lines} first={0} count={view.count} current={view.current}
    stamp={live.stamp() ?? undefined} go={line => live.scrollTo(line)} spin={pixels => live.wheel(pixels)} className={className} />
}

/** `onStatus` gets the console's status and, when it is not live, why (as `consoleStatusText` shows it). */
export function SerialConsole({ board, die, onStatus, className = 'bl-terminal', jumpClassName = 'bl-jump', searchClassName = 'bl-search', bootsClassName = 'bl-boots', onSearchHistory }: {
  board: string, die?: string, onStatus?: (status: ConsoleStatus, reason: string | null) => void, className?: string, jumpClassName?: string
  searchClassName?: string, bootsClassName?: string
  /** Search the whole log for what the console's search has (a frontend's log view). */
  onSearchHistory?: (text: string, regex: boolean) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const [, setStatus] = useState<ConsoleStatus>('connecting')
  const [current, setCurrent] = useState<Live | null>(null)
  const [phase, setPhase] = useState<ConsolePhase>('loading')
  useEffect(() => {
    const live = open(board, die)
    setCurrent(live)
    setPhase(live.phase)
    live.onStatus = (status, reason) => { setStatus(status); onStatus?.(status, reason) }
    live.onPhase = setPhase
    // Inside the box's padding, so a frontend still pads its console; the times' margin is added after it.
    const pad = getComputedStyle(host.current!)
    host.current!.appendChild(live.el)
    live.place(`${pad.paddingTop} ${pad.paddingRight} ${pad.paddingBottom} ${pad.paddingLeft}`)
    const observer = new ResizeObserver(() => live.fit())
    observer.observe(host.current!)
    live.fit(); live.show(); requestAnimationFrame(() => live.focus())
    onStatus?.(live.status, live.reason)
    return () => { observer.disconnect(); live.el.remove(); live.onStatus = () => {}; live.onPhase = () => {}; setCurrent(null) }
  }, [board, die])
  return <div ref={host} className={className} style={{ position: 'relative', overflow: 'hidden' }}>
    {current && phase === 'loading' && <div className="loading cterm-mask" role="status" aria-live="polite"><span className="in"><span className="spin" />{showReason(current.status, current.reason)}</span></div>}
    {/* No output yet: the console itself is live and usable (focus, typing, scrollback), so the hint is a quiet line
        near the bottom that takes no pointer events, never covers the terminal or its cursor, and goes as soon as the
        board prints (or a clear is followed by output). It never replaces the terminal. */}
    {current && phase === 'empty' && <div className="cterm-hint" role="status">{current.status === 'live' ? '串口暂无输出，可直接输入' : showReason(current.status, current.reason)}</div>}
    {current && <JumpToBottom live={current} box={host.current} className={jumpClassName} />}
    {current && <SearchBar live={current} className={searchClassName} onHistory={onSearchHistory} />}
    {current && <ConsoleBoots live={current} board={board} die={die} className={bootsClassName} />}
  </div>
}

/** The word for each status; `consoleStatusText(status, reason, STATUS_TEXT)` adds why, when boardd said. */
export const STATUS_TEXT: Record<ConsoleStatus, string> = CONSOLE_WORDS

/** What the loading mask says: loading history while the stream connects, and why it is not there when boardd said
 *  the port could not be opened or the stream kept dropping (the mask stays over the console until there is output
 *  or the first history of the stream has been dealt with). */
function showReason(status: ConsoleStatus, reason: string | null): string {
  if (status === 'live' || status === 'connecting') return '正在加载串口历史…'
  if (status === 'stopped') return reason ? `${reason}，已停止自动重连` : '已停止自动重连'
  if (reason) return `${reason}，重连中…`
  return `${STATUS_TEXT[status]}…`
}
