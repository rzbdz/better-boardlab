// @vitest-environment jsdom
/**
 * A console whose backend both stamps some lines inline (`[2026-12-09 10:00:10] …`, the bytes the backend sent — serial-mux
 * puts that stamp on the lines it replayed from its log, and on its history, while the live bytes it broadcasts are
 * raw) and streams other lines as plain bytes. Every line gets the page's margin time: a replayed line's margin time is
 * read from its own inline stamp, so the margin and the line's text agree, and a live line gets the clock at which the
 * page read it. Neither is ever written into the board's stream; the board's text is never altered.
 */
import { act, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import './frontend-setup.ts'

/** What the console writes into xterm, and the gutter calls it makes — through the real console-time, into a fake terminal. */
const term = vi.hoisted(() => ({
  writes: [] as Array<{ text: string, done: (() => void) | undefined }>,
  decorations: [] as Array<{ clock: string }>,
  live: [] as Array<number | null>,
  open: null as null | HTMLElement,
  buffer: { active: { baseY: 0, cursorY: 0, length: 4, getLine: () => undefined } },
}))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80; rows = 24
    options: Record<string, unknown> = { fontSize: 13, fontFamily: 'monospace' }
    get buffer() { return term.buffer }
    loadAddon() {} clear() {} dispose() {} onData() {}
    open(parent: HTMLElement) { const box = document.createElement('div'); box.className = 'xterm'; parent.appendChild(box); term.open = box; (this as unknown as { element: HTMLElement }).element = box }
    attachCustomKeyEventHandler() {}
    clearSelection() {}
    onScroll() {}
    onWriteParsed() {}
    onResize() {}
    scrollToBottom() {}
    scrollToLine() {}
    focus() {}
    resize() {}
    // A write resolves at once, as xterm's does for a piece that fits its buffer: the console stamps in that callback.
    write(text: string, done?: () => void) { term.writes.push({ text, done }); done?.() }
    registerMarker() { return { line: 0, isDisposed: false, dispose() {} } }
    registerDecoration(options: { marker: { line: number } }) {
      const item = { clock: '', disposed: false, options, element: undefined as HTMLElement | undefined,
        get isDisposed() { return this.disposed }, dispose() { this.disposed = true }, onDispose() {},
        // As xterm's renderer does: the element appears, and the time is drawn into it.
        onRender(fn: (element: HTMLElement) => void) { const element = document.createElement('div'); this.element = element; fn(element); item.clock = element.textContent ?? '' } }
      term.decorations.push(item as { clock: string })
      return item
    }
  },
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { proposeDimensions() { return { cols: 80, rows: 24 } } } }))
vi.mock('@xterm/addon-search', () => ({
  SearchAddon: class { findNext() { return false } findPrevious() { return false } clearDecorations() {} onDidChangeResults() {} },
}))
/** The session, replaced by one a test feeds: its pieces go to `onOutput`, as a live stream's would. */
let feed: ((text: string, lines: Array<{ clock: { at: 'now' } | { at: 'stamp', stamp: string }, show: string }>) => void) | null = null
vi.mock('../src/ui/console-session.ts', () => ({
  createConsoleSession: (options: { onOutput: (piece: { text: string, lines: unknown[] }) => void }) => {
    feed = (text, lines) => options.onOutput({ text, lines })
    return { input: () => {}, reconnect: () => {}, dispose: () => {} }
  },
  consoleErrorText: (error: unknown) => String(error),
  CONSOLE_WORDS: { connecting: '连接中', live: '实时', closed: '串口断开，重连中', retry: '重连中' },
}))
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
for (const [property, value] of [['clientWidth', 816], ['clientHeight', 616]] as const) {
  Object.defineProperty(HTMLElement.prototype, property, { get: () => value, configurable: true })
}

const { SerialConsole, setConsoleTime } = await import('../src/ui/console.tsx')

// The terminal reports the cursor after each piece, as xterm does: a finished line leaves it on the row below.
let row = 0
const write = async (text: string, lines: Array<{ clock: { at: 'now' } | { at: 'stamp', stamp: string }, show: string }>) => {
  // The cursor is on the row the write left it: the bytes are parsed before the callback stamps (xterm's cursor moves
  // first), and the finished line's time goes on the row the cursor left. The console coalesces a burst into one write
  // in a microtask, so the act is awaited.
  if (/\r\n$/.test(text)) row += (text.match(/\r\n/g) ?? []).length
  term.buffer.active.cursorY = row
  await act(async () => { feed!(text, lines) })
}
const drawn = () => term.open ? [...term.open.querySelectorAll<HTMLElement>('.xtime-layer .xtime')].filter(cell => cell.style.display !== 'none').map(cell => cell.textContent ?? '') : []

afterEach(() => {
  term.writes.length = 0; term.decorations.length = 0; term.live.length = 0; row = 0
  term.buffer.active = { baseY: 0, cursorY: 0, length: 4, getLine: () => undefined }
  let i = 0
  vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(fn => { return ++i as unknown as number })
  localStorage.clear()
})

const mount = async (board: string) => { const view = render(<SerialConsole board={board} />); await act(async () => {}); return view }

describe('a backend that stamps its logged lines inline', () => {
  it('draws the margin time of a replayed line from its own stamp, leaving the board\'s text as it came', async () => {
    await mount('inline-a')
    await write('[2026-12-09 10:00:10] a stamped line\r\n', [{ clock: { at: 'stamp', stamp: '2026-12-09 10:00:10' }, show: '[2026-12-09 10:00:10] a stamped line' }])
    // The board's bytes are what the screen gets: the stamp stays in the text, untouched.
    expect(term.writes.map(item => item.text)).toEqual(['[2026-12-09 10:00:10] a stamped line\r\n'])
    // And the margin reads that same clock off it, so the two agree: the time the line was read at, not the second the
    // page happened to replay it.
    expect(drawn()).toEqual(['10:00:10'])
  })

  it('draws the margin time of a live line, which carries no inline stamp, from the clock the page read it', async () => {
    await mount('inline-b')
    await write('a live line\r\n', [{ clock: { at: 'now' }, show: 'a live line' }])
    expect(term.writes.map(item => item.text)).toEqual(['a live line\r\n'])
    expect(drawn()).toEqual([expect.stringMatching(/^\d\d:\d\d:\d\d$/)])
  })
})

describe('turning the times on and off', () => {
  it('puts a margin time beside every line again, the replayed and the live ones alike', async () => {
    await mount('inline-c')
    await write('[2026-12-09 10:00:10] a stamped line\r\n', [{ clock: { at: 'stamp', stamp: '2026-12-09 10:00:10' }, show: '[2026-12-09 10:00:10] a stamped line' }])
    await write('a live line\r\n', [{ clock: { at: 'now' }, show: 'a live line' }])
    expect(drawn()).toEqual(['10:00:10', expect.stringMatching(/^\d\d:\d\d:\d\d$/)])
    // Turning them off takes them all away; on again puts them all back, each with the clock its line had.
    setConsoleTime('inline-c', undefined, false)
    expect(drawn()).toEqual([])
    setConsoleTime('inline-c', undefined, true)
    expect(drawn()).toEqual(['10:00:10', expect.stringMatching(/^\d\d:\d\d:\d\d$/)])
  })
})
