// @vitest-environment jsdom
/**
 * The console's loading mask and empty state: while a board's console is being opened (the first history on its way,
 * or a replay after a reconnect onto a new watch) a mask with a spinner says it is loading, so an empty dark box is
 * not taken for a console with nothing in it; once the replay is parsed and painted the mask lifts, and a stream that
 * came up with no history and no output says so plainly ("串口暂无输出") rather than loading forever.
 */
import { act, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

class FakeEventSource {
  static readonly instances: FakeEventSource[] = []
  static last: FakeEventSource | null = null
  readonly url: string
  onerror: ((event: Event) => void) | null = null
  private readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>()
  constructor(url: string) { this.url = url; FakeEventSource.instances.push(this); FakeEventSource.last = this }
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
  drop() { this.onerror?.(new Event('error')) }
}
;(globalThis as unknown as { EventSource: unknown }).EventSource = FakeEventSource
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
for (const [property, value] of [['clientWidth', 816], ['clientHeight', 616]] as const) {
  Object.defineProperty(HTMLElement.prototype, property, { get: () => value, configurable: true })
}

const { SerialConsole, clearConsole } = await import('../src/ui/console.tsx')

const mask = (view: ReturnType<typeof render>) => view.container.querySelector('.cterm-mask')
const empty = (view: ReturnType<typeof render>) => view.container.querySelector('.cterm-empty')
const rows = (view: ReturnType<typeof render>) => view.container.querySelector('.xterm-rows')?.textContent ?? ''

beforeEach(() => {
  localStorage.clear()
  FakeEventSource.instances.length = 0
  FakeEventSource.last = null
})
afterEach(() => { localStorage.clear() })

describe('the console\'s loading mask', () => {
  it('covers the console while the first history is on its way and lifts once the replay is on screen', async () => {
    const view = render(<SerialConsole board="mask-a" />)
    await act(async () => {})
    expect(mask(view)?.textContent).toContain('正在加载串口历史')
    const source = FakeEventSource.last!
    source.emit('hello', { boot: 'one', stamp: null, times: true })
    source.emit('place', { epoch: 'e1', at: 0, lost: 0 })
    // The port is open, the history is not here yet: still loading, not an empty console.
    expect(mask(view)).toBeTruthy()
    expect(empty(view)).toBeNull()
    await act(async () => { source.emit('history', ['first line', 'second line']) })
    await waitFor(() => expect(mask(view)).toBeNull(), { timeout: 2000 })
    expect(empty(view)).toBeNull()
    expect(rows(view)).toContain('second line')
    view.unmount()
  })

  it('shows an explicit empty state, not the mask, when the stream comes up with nothing — and leaves it on output', async () => {
    const view = render(<SerialConsole board="mask-b" />)
    await act(async () => {})
    const source = FakeEventSource.last!
    source.emit('hello', { boot: 'one', stamp: null, times: true })
    source.emit('place', { epoch: 'e1', at: 0, lost: 0 })
    await act(async () => { source.emit('history', []) })
    await waitFor(() => expect(empty(view)?.textContent).toContain('串口暂无输出'), { timeout: 2000 })
    expect(mask(view)).toBeNull()
    // The first line the board prints takes the empty state away.
    await act(async () => { source.emit('output', { text: 'prompt> ', at: Date.now() }) })
    await waitFor(() => expect(empty(view)).toBeNull(), { timeout: 2000 })
    expect(rows(view)).toContain('prompt>')
    view.unmount()
  })

  it('says why it is waiting when the port cannot be opened, and keeps the mask until there is output', async () => {
    const view = render(<SerialConsole board="mask-c" />)
    await act(async () => {})
    const source = FakeEventSource.last!
    source.emit('hello', { boot: 'one', stamp: null, times: true })
    source.emit('closed', 'port not found')
    await waitFor(() => expect(mask(view)?.textContent).toContain('串口打不开'), { timeout: 2000 })
    expect(empty(view)).toBeNull()
    // A note of the page's own is not board output: the mask does not lift over a console with only the note on it.
    expect(view.container.querySelector('.cterm-mask')).toBeTruthy()
    view.unmount()
  })

  it('covers a replay after a reconnect that lands on a new watch, and lifts when that replay is on screen', async () => {
    const view = render(<SerialConsole board="mask-d" />)
    await act(async () => {})
    const first = FakeEventSource.last!
    first.emit('hello', { boot: 'one', stamp: null, times: true })
    first.emit('place', { epoch: 'e1', at: 0, lost: 0 })
    await act(async () => { first.emit('history', ['old line']) })
    await waitFor(() => expect(mask(view)).toBeNull(), { timeout: 2000 })
    await waitFor(() => expect(rows(view)).toContain('old line'), { timeout: 3000 })
    // This board's own streams: a console opened by another test is kept on the page and keeps reconnecting.
    const streams = () => FakeEventSource.instances.filter(item => item.url.includes('board=mask-d'))
    const count = streams().length
    first.drop()
    // The retry backoff is a real timer: its events before the new stream is open go nowhere.
    await waitFor(() => expect(streams().length).toBeGreaterThan(count), { timeout: 3000 })
    const second = streams().at(-1)!
    second.emit('hello', { boot: 'one', stamp: null, times: true })
    second.emit('place', { epoch: 'e2', at: 0, lost: 0 })
    // A new watch (a different epoch): the screen is cleared for its replay, so the mask is back until the replay is drawn.
    await act(async () => { second.emit('history', ['replayed line']) })
    await waitFor(() => expect(mask(view)).toBeNull(), { timeout: 2000 })
    await waitFor(() => expect(rows(view)).toContain('replayed line'), { timeout: 3000 })
    await waitFor(() => expect(rows(view)).not.toContain('old line'), { timeout: 3000 })
    view.unmount()
  })

  it('shows the empty state after a clear until the board prints again, not the loading mask', async () => {
    const view = render(<SerialConsole board="mask-f" />)
    await act(async () => {})
    const source = FakeEventSource.last!
    source.emit('hello', { boot: 'one', stamp: null, times: true })
    source.emit('place', { epoch: 'e1', at: 0, lost: 0 })
    await act(async () => { source.emit('history', ['something']) })
    await waitFor(() => expect(mask(view)).toBeNull(), { timeout: 2000 })
    await act(async () => { clearConsole('mask-f') })
    await waitFor(() => expect(empty(view)?.textContent).toContain('串口暂无输出'), { timeout: 2000 })
    expect(mask(view)).toBeNull()
    await act(async () => { source.emit('output', { text: 'after clear\r\n', at: Date.now() }) })
    await waitFor(() => expect(empty(view)).toBeNull(), { timeout: 2000 })
    expect(rows(view)).toContain('after clear')
    view.unmount()
  })

  it('shows no mask when a kept console is opened again: what it holds is already on screen', async () => {
    const first = render(<SerialConsole board="mask-e" />)
    await act(async () => {})
    const source = FakeEventSource.last!
    source.emit('hello', { boot: 'one', stamp: null, times: true })
    source.emit('place', { epoch: 'e1', at: 0, lost: 0 })
    await act(async () => { source.emit('history', ['kept line']) })
    await waitFor(() => expect(mask(first)).toBeNull(), { timeout: 2000 })
    first.unmount()
    const again = render(<SerialConsole board="mask-e" />)
    await act(async () => {})
    expect(mask(again)).toBeNull()
    expect(empty(again)).toBeNull()
    expect(rows(again)).toContain('kept line')
    again.unmount()
  })
})
