// @vitest-environment jsdom
/**
 * The console's result-word colouring through `console.tsx`'s real terminal and write path: a board's output is drawn
 * with `error`, `warning` and `[  OK  ]` coloured over its cells, in one write for a burst; clearing the screen, a new
 * watch's reset and the toolbar switch all leave the screen right, and the switch's choice is kept in this browser.
 */
import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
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

const { SerialConsole, clearConsole, savedConsoleHighlight, setConsoleHighlight } = await import('../src/ui/console.tsx')

const pause = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
/** Each visible row's text, split into `[text, colour]` spans (a painted cell has the decoration's colour). */
const rows = (view: { container: HTMLElement }): Array<Array<[string, string]>> =>
  [...view.container.querySelectorAll<HTMLElement>('.xterm-rows > div')].map(row =>
    [...row.querySelectorAll<HTMLElement>('span')].map(span => [span.textContent ?? '', span.style.color] as [string, string]))
const rowText = (view: { container: HTMLElement }, y: number): string => rows(view)[y]!.map(([text]) => text).join('')
const painted = (view: { container: HTMLElement }, y: number, colour: string): string => rows(view)[y]!.filter(([, c]) => c && c.startsWith(colour)).map(([text]) => text).join('')
const colourOf = (view: { container: HTMLElement }, y: number): string | undefined => rows(view)[y]!.find(([, c]) => c)?.[1]

beforeEach(() => { localStorage.clear(); FakeEventSource.last = null })

describe('result-word colours through the console', () => {
  it('colours a board burst in one write, keeps the buffer plain, and clears with the screen', async () => {
    const writes: string[] = []
    const original = Term.prototype.write
    const spy = (await import('vitest')).vi.spyOn(Term.prototype, 'write').mockImplementation(function (this: Term, data: string | Uint8Array, cb?: () => void) {
      writes.push(typeof data === 'string' ? data : '')
      return original.call(this, data, cb)
    })
    const view = render(<SerialConsole board="mark-live-a" />)
    await pause(20)
    const source = FakeEventSource.last!
    source.emit('hello', { boot: 'one', stamp: null })
    source.emit('place', { epoch: 'e1', at: 0, lost: 0 })
    source.emit('history', [])
    writes.length = 0
    const burst = 'mmc0: error -110 on read\r\n[  OK  ] Started foo\r\nWARNING: CPU: 0 PID: 1\r\nplain line\r\n'
    await act(async () => { source.emit('output', burst) })
    await pause(60)
    expect(writes).toEqual([burst])
    // The rows hold the board's words only, and the result words are painted.
    expect([0, 1, 2, 3].map(y => rowText(view, y))).toEqual(['mmc0: error -110 on read', '[  OK  ] Started foo', 'WARNING: CPU: 0 PID: 1', 'plain line'])
    const error = colourOf(view, 0)!
    const ok = colourOf(view, 1)!
    const warn = colourOf(view, 2)!
    expect(error).toBeTruthy()
    expect(ok).toBeTruthy(); expect(ok).not.toBe(error)
    expect(warn).toBeTruthy(); expect(warn).not.toBe(error); expect(warn).not.toBe(ok)
    expect(painted(view, 0, error)).toBe('error')
    expect(painted(view, 1, ok)).toBe('[OK]')
    expect(painted(view, 2, warn)).toBe('WARNING')
    expect(rows(view)[3]!.some(([, c]) => c)).toBe(false)
    // Clearing the screen takes the paint with it; output after it is painted again.
    act(() => { clearConsole('mark-live-a') })
    await pause(40)
    expect([0, 1, 2, 3].every(y => !rows(view)[y]!.some(([, c]) => c))).toBe(true)
    await act(async () => { source.emit('output', 'fresh error line\r\n') })
    await pause(60)
    expect(rowText(view, 0)).toBe('fresh error line')
    expect(painted(view, 0, colourOf(view, 0)!)).toBe('error')
    spy.mockRestore()
    view.unmount()
  })

  it('keeps the choice in this browser, paints a new output after it is switched back on, and repaints a reset', async () => {
    // On by default; off is remembered and means no colour is drawn.
    expect(savedConsoleHighlight()).toBe(true)
    const view = render(<SerialConsole board="mark-live-b" />)
    await pause(20)
    const source = FakeEventSource.last!
    source.emit('hello', { boot: 'one', stamp: null })
    source.emit('place', { epoch: 'e1', at: 0, lost: 0 })
    source.emit('history', [])
    await pause(20)
    await act(async () => { source.emit('output', 'first error line\r\n') })
    await pause(60)
    expect(rows(view)[0]!.some(([, c]) => c)).toBe(true)
    setConsoleHighlight('mark-live-b', undefined, false)
    expect(savedConsoleHighlight()).toBe(false)
    await pause(30)
    expect(rows(view)[0]!.some(([, c]) => c)).toBe(false)
    await act(async () => { source.emit('output', 'second warning line\r\n') })
    await pause(60)
    expect(rows(view)[0]!.some(([, c]) => c)).toBe(false)
    expect(rows(view)[1]!.some(([, c]) => c)).toBe(false)
    // On again: what is still in the buffer is coloured, and the choice is remembered.
    setConsoleHighlight('mark-live-b', undefined, true)
    expect(savedConsoleHighlight()).toBe(true)
    await pause(60)
    expect(rows(view)[0]!.some(([, c]) => c)).toBe(true)
    expect(rows(view)[1]!.some(([, c]) => c)).toBe(true)
    // A new watch (a boardd restart) resets the screen: its replay is painted and the old screen's paint is gone.
    source.emit('place', { epoch: 'e2', at: 0, lost: 0 })
    await act(async () => { source.emit('history', ['replayed error line']) })
    await pause(80)
    const lines = [...view.container.querySelectorAll<HTMLElement>('.xterm-rows > div')].map(r => r.textContent ?? '')
    const at = lines.findIndex(text => text.includes('replayed error line'))
    expect(at).toBeGreaterThanOrEqual(0)
    expect(painted(view, at, colourOf(view, at)!)).toBe('error')
    view.unmount()
  })
})
