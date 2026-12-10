// @vitest-environment jsdom
/**
 * The boot rail over the live console: the board's log is what it shows, not only the boots the console watched happen.
 * A board whose boot ran before this page was opened has no boot line in the console's buffer (it holds the recent
 * output only), and its rail must still be there, drawn from the log's copy the board's page read (`logcache.ts`), a
 * click on it opening the 日志 tab at that line (`onBootHistory`). A boot the buffer itself found is drawn too.
 */
import { act, fireEvent, render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const term = vi.hoisted(() => ({
  buffer: { active: { viewportY: 0, baseY: 0, length: 51 } as { viewportY: number, baseY: number, length: number } },
  scrollToLine: vi.fn(), scrollToBottom: vi.fn(), resized: [] as Array<[number, number]>, focus: vi.fn(),
}))
/** The addon the console loads: its lines are set by a test, and its `onChange` is what the rail listens to. */
const addon = vi.hoisted(() => ({
  live: [] as Array<{ id: string, text: string, marker: { line: number, isDisposed: boolean, dispose: () => void } }>,
  marks: [] as Array<{ id: string, title: string, pattern: string, stage: number, tone: string }>,
  listeners: new Set<() => void>(),
}))
/** The board's copy of its log (`logcache.ts`), as the board page would have read it. It is made anew on every read, as
 *  the real view is a new object each time the copy grows, so a component that takes it when it changes sees each one. */
const copy = vi.hoisted(() => ({
  value: null as null | { base: number, total: number, span: Record<string, unknown>, boots: Array<{ line: number, id: string, text: string }>, first: number },
  listeners: new Set<(board: string, die?: string) => void>(),
}))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80; rows = 24
    options: Record<string, unknown> = { fontSize: 13, fontFamily: 'monospace' }
    get buffer() { return term.buffer }
    loadAddon() {} write() {} clear() {} dispose() {} onData() {} onScroll() {} onWriteParsed() {}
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
  createConsoleSession: () => ({ input: () => {}, reconnect: () => {}, dispose: () => {}, stamp: null }),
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
      setMarks() {} reset() {}
    },
  }
})
vi.mock('../src/ui/logcache.ts', async () => {
  const actual = await vi.importActual<typeof import('../src/ui/logcache.ts')>('../src/ui/logcache.ts')
  return {
    ...actual,
    logCopy: () => copy.value && {
      ...copy.value,
      holds: () => true,
      page: () => null,
      reading: () => false,
      release: () => {},
    },
    onLogCopy: (fn: (board: string, die?: string) => void) => { copy.listeners.add(fn); return () => copy.listeners.delete(fn) },
    refreshLogCopy: () => Promise.resolve(),
  }
})
globalThis.ResizeObserver ??= class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof ResizeObserver
for (const [property, value] of [['clientWidth', 816], ['clientHeight', 616]] as const) {
  Object.defineProperty(HTMLElement.prototype, property, { get: () => value, configurable: true })
}

const { SerialConsole } = await import('../src/ui/console.tsx')
const SHOWN = [
  { id: 'spl', title: 'U-Boot SPL', pattern: 'U-Boot SPL', stage: 1, tone: 'spl' },
  { id: 'linux', title: 'Linux', pattern: 'Linux version', stage: 4, tone: 'kernel' },
]

describe('the boot rail over the live console', () => {
  beforeEach(() => {
    localStorage.clear()
    addon.live = []; addon.marks = SHOWN; addon.listeners.clear(); copy.listeners.clear()
    copy.value = { base: 0, total: 10000, span: {}, first: 100, boots: [{ line: 100, id: 'spl', text: 'U-Boot SPL' }, { line: 105, id: 'linux', text: 'Linux version' }] }
  })

  it('is drawn from the log when the console\'s buffer holds no boot line, and opens the log at a boot\'s line', async () => {
    // The buffer holds the recent output only (51 rows and no boot banner): the old rail, drawn from it alone, was absent.
    const opened = vi.fn()
    const { container } = render(<SerialConsole board="boots-a" bootsClassName="tboots" onBootHistory={opened} />)
    await act(async () => {})
    const rail = container.querySelector('.tboots')
    expect(rail).toBeTruthy()
    const ticks = [...rail!.querySelectorAll<HTMLElement>('.tick')]
    // Two ticks: the log's boots at 1% and 0.5% of 10,000 lines fall on one row of the strip's 400, so one is drawn.
    expect(ticks.length).toBeGreaterThanOrEqual(1)
    expect(ticks[0]!.getAttribute('aria-label')).toContain('第 101 行')
    // The knob says how many boots, and a tick of the log opens the log at its line (not the console's buffer).
    expect(rail!.querySelector('.kn')!.textContent).toContain('次启动')
    fireEvent.click(ticks[0]!)
    expect(opened).toHaveBeenCalledWith(100)
  })

  it('draws the boots the buffer found too, placed in the log\'s numbering', async () => {
    // A boot that ran while the console was open, in its buffer at row 40; the log's copy predates it. The console's 51
    // rows are the log's tail, so row 40 is the log's line 10000 - 51 + 40 = 9989, drawn at the rail's 1-based line 9990.
    addon.live.length = 0
    addon.live.push({ id: 'spl', text: 'U-Boot SPL', marker: { line: 40, isDisposed: false, dispose() {} } })
    copy.value = { base: 0, total: 10000, span: {}, first: 100, boots: [{ line: 100, id: 'spl', text: 'U-Boot SPL' }, { line: 105, id: 'linux', text: 'Linux version' }] }
    const opened = vi.fn()
    const { container } = render(<SerialConsole board="boots-b" bootsClassName="tboots" onBootHistory={opened} />)
    await act(async () => {})
    // The addon's line is a change after the first render (as output arriving is): the rail redraws for it.
    addon.listeners.forEach(fn => fn())
    await act(async () => {})
    const labels = [...container.querySelectorAll('.tboots .tick')].map(tick => tick.getAttribute('aria-label'))

    // The log's own two boots are all `U-Boot SPL` and share the log's first percent of the strip, and the buffer's line
    // is a boot of its own at the log's 9990 (the console's row 40 of 51, the log's 10,000 lines being its tail).
    expect(labels).toContain('spl，第 9990 行')
    // That one is the console's own: a click scrolls the console there, not into the log.
    const tick = [...container.querySelectorAll('.tboots .tick')].find(item => item.getAttribute('aria-label')!.includes('第 9990 行'))!
    fireEvent.click(tick)
    expect(opened).not.toHaveBeenCalled()
    expect(term.scrollToLine).toHaveBeenCalledWith(38)
  })

  it('does not draw a boot twice when the buffer\'s copy of it sits at another place than the log\'s', async () => {
    // A console opened on the newest output holds less than the log's tail (the log's line 9989 is the buffer's row 40
    // only when the buffer is the log's last 51 lines). Read by place, the same boot line was drawn a second time at a
    // made-up line — one boot more than the log has — and it vanished when the screen was cleared. The line is the same
    // boot line: same kind, same stamped second.
    addon.live.length = 0
    addon.live.push({ id: 'spl', text: 'U-Boot SPL 2022.10 (Nov 10 2026)', marker: { line: 40, isDisposed: false, dispose() {} } })
    copy.value = {
      base: 0, total: 10000, span: {}, first: 100,
      boots: [{ line: 9989, id: 'spl', text: 'U-Boot SPL 2022.10 (Nov 10 2026)' }, { line: 10050, id: 'linux', text: 'Linux version 6.6.36' }],
    }
    const { container } = render(<SerialConsole board="boots-d" bootsClassName="tboots" onBootHistory={() => {}} />)
    await act(async () => {})
    addon.listeners.forEach(fn => fn())
    await act(async () => {})
    // One boot, as the log has one: the buffer's line is the copy's SPL, not a second boot made by the tail's arithmetic.
    // (The boot marks arrive after the rail is first drawn: the count waits for them, or every line is a boot of its own.)
    await waitFor(() => expect(container.querySelector('.tboots .kn')?.textContent).toContain('1次启动'))
    fireEvent.click(container.querySelector('.tboots .kn')!)
    await act(async () => {})
    const boots = [...container.querySelectorAll('.tboots .panel .boot')]
    expect(boots).toHaveLength(1)
    expect(boots[0]!.querySelectorAll('.st')).toHaveLength(2)
    // The copy's line is the one the rail draws, at the log's own place.
    expect([...container.querySelectorAll('.tboots .tick')].map(tick => tick.getAttribute('aria-label')))
      .toContain('Linux，第 10051 行')
  })

  it('is drawn for a board with no boot at all in the log either: nothing, without an error', async () => {
    copy.value = null
    const { container } = render(<SerialConsole board="boots-c" bootsClassName="tboots" onBootHistory={() => {}} />)
    await act(async () => {})
    expect(container.querySelector('.tboots')).toBeNull()
  })
})
