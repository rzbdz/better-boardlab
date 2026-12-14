// @vitest-environment jsdom
/**
 * The boot rail over the live console: the console is its own range, not the board's whole log. Its rail counts the boots
 * in what the screen holds — the ones the buffer found while it was watched, shifted nowhere — and a clear empties that
 * buffer, so the rail starts over from it (`BootMarksAddon.reset`). A boot outside what the screen holds is the 日志
 * tab's business, not a tick here.
 */
import { act, fireEvent, render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const term = vi.hoisted(() => ({
  buffer: { active: { viewportY: 0, baseY: 0, length: 51 } as { viewportY: number, baseY: number, length: number } },
  scrollToLine: vi.fn(), scrollToBottom: vi.fn(), clear: vi.fn(), resized: [] as Array<[number, number]>, focus: vi.fn(),
}))
/** The addon the console loads: its lines are set by a test, and its `onChange` is what the rail listens to. */
const addon = vi.hoisted(() => ({
  live: [] as Array<{ id: string, text: string, marker: { line: number, isDisposed: boolean, dispose: () => void } }>,
  marks: [] as Array<{ id: string, title: string, pattern: string, stage: number, tone: string }>,
  listeners: new Set<() => void>(),
  resets: 0,
}))
/** Every read of the board's log that the page made (`logcache.ts`), so a test can say the rail took none of it. */
const logcopy = vi.hoisted(() => ({ reads: 0 }))
/** The session's `onReset`, captured so a test can fire it as a reconnect onto a new watch does. */
const session = vi.hoisted(() => ({ onReset: undefined as undefined | (() => void) }))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80; rows = 24
    options: Record<string, unknown> = { fontSize: 13, fontFamily: 'monospace' }
    get buffer() { return term.buffer }
    loadAddon() {} write() {} clear() { term.clear() } dispose() {} onData() {} onScroll() {} onWriteParsed() {}
    open(parent: HTMLElement) {
      const box = document.createElement('div')
      box.className = 'xterm-viewport'
      Object.defineProperty(box, 'scrollHeight', { get: () => 1000, configurable: true })
      Object.defineProperty(box, 'clientHeight', { get: () => 500, configurable: true })
      parent.appendChild(box)
    }
    attachCustomKeyEventHandler() {}
    clearSelection() {}
    scrollToBottom() {}
    scrollToLine(line: number) { term.scrollToLine(line) }
    resize(cols: number, rows: number) { term.resized.push([cols, rows]); this.cols = cols; this.rows = rows }
    focus() { term.focus() }
    registerMarker() { return { line: 0, isDisposed: false, dispose() {} } }
  },
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { proposeDimensions() { return { cols: 100, rows: 30 } } } }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class { onDidChangeResults() {} clearDecorations() {} findNext() { return false } findPrevious() { return false } } }))
vi.mock('../src/ui/console-session.ts', () => ({
  // The session's `onReset` is kept, so a test can fire it as a reconnect landing on a new watch does.
  createConsoleSession: (options: { onReset?: () => void }) => { session.onReset = options.onReset; return { input: () => {}, reconnect: () => {}, dispose: () => {}, stamp: null } },
  consoleErrorText: (e: unknown) => String(e),
  CONSOLE_WORDS: { connecting: '连接中', live: '实时', closed: '串口断开，重连中', retry: '重连中' },
}))
vi.mock('../src/ui/boots.ts', async () => {
  const actual = await vi.importActual<typeof import('../src/ui/boots.ts')>('../src/ui/boots.ts')
  return {
    ...actual,
    bootMarks: () => Promise.resolve(addon.marks),
    forgetBootMarks: () => {},
    BootMarksAddon: class {
      get lines() { return addon.live }
      onChange(fn: () => void) { addon.listeners.add(fn); return () => addon.listeners.delete(fn) }
      // A clear empties the buffer and forgets what was found in it, as the addon does (`BootMarksAddon.reset`).
      reset() { addon.resets++; addon.live.length = 0; addon.listeners.forEach(fn => fn()) }
      setMarks() {}
    },
  }
})
vi.mock('../src/ui/logcache.ts', async () => {
  const actual = await vi.importActual<typeof import('../src/ui/logcache.ts')>('../src/ui/logcache.ts')
  return {
    ...actual,
    logCopy: () => { logcopy.reads++; return null },
    onLogCopy: () => () => {},
  }
})
globalThis.ResizeObserver ??= class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof ResizeObserver
for (const [property, value] of [['clientWidth', 816], ['clientHeight', 616]] as const) {
  Object.defineProperty(HTMLElement.prototype, property, { get: () => value, configurable: true })
}

const { SerialConsole, clearConsole } = await import('../src/ui/console.tsx')
const SHOWN = [
  { id: 'spl', title: 'U-Boot SPL', pattern: 'U-Boot SPL', stage: 1, tone: 'spl' },
  { id: 'linux', title: 'Linux', pattern: 'Linux version', stage: 4, tone: 'kernel' },
]
const tick = (container: HTMLElement, label: string) => [...container.querySelectorAll<HTMLElement>('.tboots .tick')].find(item => item.getAttribute('aria-label')!.includes(label))!

describe('the boot rail over the live console', () => {
  beforeEach(() => {
    localStorage.clear()
    addon.live = []; addon.marks = SHOWN; addon.listeners.clear(); addon.resets = 0; logcopy.reads = 0; session.onReset = undefined
  })

  it('counts the boots in the console\'s buffer, numbered as the console numbers its rows', async () => {
    // A boot that ran while the console was watched: its lines are in the buffer at rows 30 and 34.
    addon.live.push({ id: 'spl', text: 'U-Boot SPL 2022.10', marker: { line: 30, isDisposed: false, dispose() {} } })
    addon.live.push({ id: 'linux', text: 'Linux version 6.6.36', marker: { line: 34, isDisposed: false, dispose() {} } })
    const { container } = render(<SerialConsole board="boots-a" bootsClassName="tboots" />)
    await act(async () => {})
    addon.listeners.forEach(fn => fn())
    await waitFor(() => expect(container.querySelector('.tboots .kn')?.textContent).toContain('1次启动'))
    // The rail is the console's own: one boot of its two stages, at the buffer's rows.
    expect([...container.querySelectorAll('.tboots .tick')].map(item => item.getAttribute('aria-label'))).toEqual(['U-Boot SPL，第 31 行', 'Linux，第 35 行'])
    // Its place on the rail is the console's: both near the bottom of its 51 rows.
    const ticks = [...container.querySelectorAll<HTMLElement>('.tboots .tick')]
    expect(ticks.every(item => parseFloat(item.style.top) > 50)).toBe(true)
    // A click goes to the buffer's own row — never into the log, which the rail no longer reads.
    fireEvent.click(ticks[0]!)
    expect(term.scrollToLine).toHaveBeenCalledWith(28)
    expect(logcopy.reads).toBe(0)
  })

  it('reads nothing of the board\'s log: the console holds its own output and nothing outside it is a tick here', async () => {
    const { container } = render(<SerialConsole board="boots-b" bootsClassName="tboots" />)
    await act(async () => {})
    // No boot in the buffer: no rail at all, even though the board's page could have read a day of log.
    expect(container.querySelector('.tboots')).toBeNull()
    expect(logcopy.reads).toBe(0)
  })

  it('starts over when the screen is cleared: the boots are counted again from the empty buffer', async () => {
    addon.live.push({ id: 'spl', text: 'U-Boot SPL 2022.10', marker: { line: 30, isDisposed: false, dispose() {} } })
    const { container } = render(<SerialConsole board="boots-c" bootsClassName="tboots" />)
    await act(async () => {})
    addon.listeners.forEach(fn => fn())
    await waitFor(() => expect(container.querySelectorAll('.tboots .tick').length).toBe(1))
    // 清屏: the screen's own boots are forgotten with its lines, and the rail has none until the next boot prints. (The
    // rail draws from a revision its change bump raises, at most four a second: the redraw is waited for.)
    act(() => clearConsole('boots-c'))
    expect(addon.resets).toBe(1)
    await act(async () => { await new Promise(done => setTimeout(done, 400)) })
    expect(container.querySelector('.tboots')).toBeNull()
  })

  it('empties the screen when a reconnect lands on a new watch, so the log is not drawn a second time', async () => {
    // A new watch replays its whole log; drawing that over the screen already on hand repeated it. `onReset` is the page
    // being told the screen is another watch's now: it clears the terminal before the replay is drawn onto it.
    render(<SerialConsole board="boots-d" bootsClassName="tboots" />)
    await act(async () => {})
    const cleared = term.clear.mock.calls.length, resets = addon.resets
    act(() => session.onReset!())
    expect(term.clear.mock.calls.length).toBe(cleared + 1)
    expect(addon.resets).toBe(resets + 1)
  })
})
