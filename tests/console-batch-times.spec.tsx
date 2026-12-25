// @vitest-environment jsdom
/**
 * A burst of lines arriving as one stream event is written to xterm as one write (a parse per burst, not per line),
 * and every line still ends up with its own time on its own row: the time of a line is the clock of the piece that
 * ended it, in order, including lines that wrap over two rows and a last line left unfinished (the ticking one).
 */
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Terminal as Term } from '@xterm/xterm'

class FakeEventSource {
  static last: FakeEventSource | null = null
  private readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>()
  constructor(readonly url: string) { FakeEventSource.last = this }
  addEventListener(name: string, listener: (event: MessageEvent) => void) {
    const list = this.listeners.get(name) ?? []
    list.push(listener)
    this.listeners.set(name, list)
  }
  close() {}
  emit(name: string, data: unknown) {
    const event = { data: JSON.stringify(data) } as MessageEvent
    for (const listener of this.listeners.get(name) ?? []) listener(event)
  }
}
;(globalThis as unknown as { EventSource: unknown }).EventSource = FakeEventSource
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
for (const [property, value] of [['clientWidth', 816], ['clientHeight', 616]] as const) {
  Object.defineProperty(HTMLElement.prototype, property, { get: () => value, configurable: true })
}

const { SerialConsole } = await import('../src/ui/console.tsx')

beforeEach(() => {
  localStorage.clear()
  FakeEventSource.last = null
})
afterEach(() => { vi.restoreAllMocks() })

describe('a burst written as one xterm write', () => {
  it('places each line\'s clock on its own row, including wrapped lines and the unfinished last one', async () => {
    const view = render(<SerialConsole board="batch-a" />)
    await act(async () => {})
    const source = FakeEventSource.last!
    source.emit('hello', { boot: 'one', stamp: '^\\[(\\d{4}-\\d\\d-\\d\\d (\\d\\d:\\d\\d:\\d\\d))\\] ?' })
    source.emit('place', { epoch: 'e1', at: 0, lost: 0 })
    source.emit('history', [])
    // Ten lines with distinct stamped clocks, one of them longer than the 80 columns (it wraps over two rows), then a
    // partial line still being written.
    const long = `[2026-12-09 10:00:05] ${'w'.repeat(90)}`
    const lines = [
      '[2026-12-09 10:00:01] first',
      '[2026-12-09 10:00:02] second',
      long,
      '[2026-12-09 10:00:06] after the wrap',
    ]
    await act(async () => {
      source.emit('output', lines.join('\r\n') + '\r\n[2026-12-09 10:00:07] unfinished')
    })
    // Let xterm's write finish and its callback stamp.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
    const host = view.container.querySelector('.xtime-layer')
    expect(host).not.toBeNull()
    const cells = [...host!.querySelectorAll<HTMLElement>('.xtime')]
      .filter(cell => cell.style.display !== 'none')
      .map(cell => ({ line: Number(cell.dataset.line), clock: cell.textContent }))
    // Rows: 0 first, 1 second, 2-3 the wrapped line (time on its first row 2), 4 after the wrap, 5 the unfinished
    // line — which has no line end yet, so its clock is the page's ticking one (the clock now).
    expect(cells).toEqual([
      { line: 0, clock: '10:00:01' },
      { line: 1, clock: '10:00:02' },
      { line: 2, clock: '10:00:05' },
      { line: 4, clock: '10:00:06' },
      { line: 5, clock: expect.stringMatching(/^\d\d:\d\d:\d\d$/) },
    ])
    view.unmount()
  })

  it('writes a burst of many lines in one xterm write, not one per line', async () => {
    const writes: string[] = []
    const original = Term.prototype.write
    // Spy on the real terminal's write: record how many calls one burst takes.
    const spy = vi.spyOn(Term.prototype, 'write').mockImplementation(function (this: Term, data: string | Uint8Array, cb?: () => void) {
      writes.push(typeof data === 'string' ? data : '')
      return original.call(this, data, cb)
    })
    const view = render(<SerialConsole board="batch-b" />)
    await act(async () => {})
    const source = FakeEventSource.last!
    source.emit('hello', { boot: 'one', stamp: null })
    source.emit('place', { epoch: 'e1', at: 0, lost: 0 })
    source.emit('history', [])
    writes.length = 0
    const burst = Array.from({ length: 500 }, (_, i) => `line ${i} message here`).join('\r\n') + '\r\n'
    await act(async () => { source.emit('output', burst) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
    expect(writes).toHaveLength(1)
    expect(writes[0]).toBe(burst)
    spy.mockRestore()
    view.unmount()
  })

  it('writes a history whose lines carry colour escapes and backspaces as one write, not one per coloured line', async () => {
    const writes: string[] = []
    const original = Term.prototype.write
    const spy = vi.spyOn(Term.prototype, 'write').mockImplementation(function (this: Term, data: string | Uint8Array, cb?: () => void) {
      writes.push(typeof data === 'string' ? data : '')
      return original.call(this, data, cb)
    })
    const view = render(<SerialConsole board="batch-c" />)
    await act(async () => {})
    const source = FakeEventSource.last!
    source.emit('hello', { boot: 'one', stamp: '^\\[(\\d{4}-\\d\\d-\\d\\d (\\d\\d:\\d\\d:\\d\\d))\\] ?' })
    source.emit('place', { epoch: 'e1', at: 0, lost: 0 })
    writes.length = 0
    // `ls --color` output: SGR colour runs on every row, a backspace and an erase-to-end-of-line erasing a typed word.
    const history = [
      '[2026-12-09 10:00:01] \x1b[1;34mbin\x1b[m  \x1b[1;32mrun.sh\x1b[m',
      '[2026-12-09 10:00:02] ~ # echo m\x08\x1b[Jhost',
      '[2026-12-09 10:00:03] plain line',
    ]
    await act(async () => { source.emit('history', history) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
    expect(writes).toHaveLength(1)
    expect(writes[0]).toContain('run.sh')
    // Every line still got its own clock, on its own row.
    const host = view.container.querySelector('.xtime-layer')!
    const cells = [...host.querySelectorAll<HTMLElement>('.xtime')]
      .filter(cell => cell.style.display !== 'none')
      .map(cell => ({ line: Number(cell.dataset.line), clock: cell.textContent }))
    // The blank row the history's last line feed leaves the cursor on is the unfinished line (clock now).
    expect(cells).toEqual([
      { line: 0, clock: '10:00:01' },
      { line: 1, clock: '10:00:02' },
      { line: 2, clock: '10:00:03' },
      { line: 3, clock: expect.stringMatching(/^\d\d:\d\d:\d\d$/) },
    ])
    spy.mockRestore()
    view.unmount()
  })
})
