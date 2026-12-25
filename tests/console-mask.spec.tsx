// @vitest-environment jsdom
/**
 * The console's loading mask and its empty state. While a board's console is being opened (the first history on its
 * way, or a replay after a reconnect onto a new watch) a mask with a spinner says it is loading, so an empty dark box
 * is not taken for a console with nothing in it. Once the stream comes up with no history and no output, the mask is
 * gone and the console is usable: the terminal is there, takes focus and input, and only a quiet hint (`.cterm-hint`)
 * says there is no output yet; the first line the board prints takes the hint away. The hint never covers or blocks
 * the terminal. A stream that only got as far as a note of the page's own (the port could not be opened) keeps the mask
 * with the reason until there is output.
 */
import { act, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
const { api } = await import('../src/ui/api.ts')

const mask = (view: ReturnType<typeof render>) => view.container.querySelector('.cterm-mask')
const empty = (view: ReturnType<typeof render>) => view.container.querySelector('.cterm-empty')
const hint = (view: ReturnType<typeof render>) => view.container.querySelector('.cterm-hint')
const rows = (view: ReturnType<typeof render>) => view.container.querySelector('.xterm-rows')?.textContent ?? ''
const term = (view: ReturnType<typeof render>) => view.container.querySelector<HTMLElement>('.xterm')
/** Type a key at the console's own textarea, as the keyboard does: xterm's `onData` carries it to `session.input`. */
const press = (view: ReturnType<typeof render>, key: string) => {
  const field = view.container.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!
  field.focus()
  // xterm reads the legacy keyCode: an Enter is 13, a printable key its char code.
  const code = key === 'Enter' ? 13 : key.toUpperCase().charCodeAt(0)
  fireEvent.keyDown(field, { key, keyCode: code, which: code, code: key === 'Enter' ? 'Enter' : `Key${key.toUpperCase()}`, bubbles: true })
}

const input = vi.spyOn(api, 'input').mockResolvedValue({ ok: true } as never)
// xterm's own open() needs a layout jsdom has not got; the terminal's input comes through the textarea xterm focuses.
beforeEach(() => {
  localStorage.clear()
  FakeEventSource.instances.length = 0
  FakeEventSource.last = null
  input.mockClear()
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
    expect(hint(view)).toBeNull()
    await act(async () => { source.emit('history', ['first line', 'second line']) })
    await waitFor(() => expect(mask(view)).toBeNull(), { timeout: 2000 })
    expect(empty(view)).toBeNull()
    expect(hint(view)).toBeNull()
    expect(rows(view)).toContain('second line')
    view.unmount()
  })

  it('goes straight into a usable console when the stream comes up with no history: no blocking overlay, the mask leaves, and input reaches the board', async () => {
    const view = render(<SerialConsole board="mask-b" />)
    await act(async () => {})
    const source = FakeEventSource.last!
    source.emit('hello', { boot: 'one', stamp: null, times: true })
    source.emit('place', { epoch: 'e1', at: 0, lost: 0 })
    await act(async () => { source.emit('history', []) })
    // The first screen is dealt with: the mask lifts and the console is the terminal, not an overlay.
    await waitFor(() => expect(mask(view)).toBeNull(), { timeout: 2000 })
    expect(empty(view)).toBeNull()
    // A quiet hint says there is no output yet, and never covers the terminal: no pointer events, not over `inset:0`.
    const note = hint(view)
    expect(note?.textContent).toContain('串口暂无输出')
    const css = (await import('node:fs')).readFileSync(`${process.cwd()}/frontends/modern/styles.css`, 'utf8')
    const rule = /\.terminal \.cterm-hint\{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(rule).toContain('pointer-events:none')
    expect(rule).not.toMatch(/inset:\s*0/)
    expect(rule).not.toMatch(/z-index:\s*[4-9]/)
    expect(rule).not.toContain('background:')
    // The terminal is on the page, focused and listening (no overlay between the keyboard and xterm): a key typed at
    // the empty console reaches the board as input at once, and is the person's own way to ask for output — the hint
    // goes on the first key, before any answer arrives; then the board's answer lands on the screen.
    expect(term(view)).toBeTruthy()
    await act(async () => { press(view, 'a'); await new Promise(resolve => setTimeout(resolve, 30)) })
    expect(input.mock.calls.some(call => call[0] === 'mask-b' && String(call[2]).includes('a'))).toBe(true)
    await waitFor(() => expect(hint(view)).toBeNull(), { timeout: 2000 })
    await act(async () => { source.emit('output', { text: 'prompt> ', at: Date.now() }) })
    await waitFor(() => expect(rows(view)).toContain('prompt>'), { timeout: 2000 })
    view.unmount()
  })

  it('takes a cleared console\'s hint away on the first key typed, even before the board answers', async () => {
    const view = render(<SerialConsole board="mask-h" />)
    await act(async () => {})
    const source = FakeEventSource.last!
    source.emit('hello', { boot: 'one', stamp: null, times: true })
    source.emit('place', { epoch: 'e1', at: 0, lost: 0 })
    await act(async () => { source.emit('history', ['something']) })
    await waitFor(() => expect(mask(view)).toBeNull(), { timeout: 2000 })
    await act(async () => { clearConsole('mask-h') })
    await waitFor(() => expect(hint(view)).toBeTruthy(), { timeout: 2000 })
    await act(async () => { press(view, 'Enter') })
    await waitFor(() => expect(hint(view)).toBeNull(), { timeout: 2000 })
    // No mask comes back: the console stays usable, just without the hint.
    expect(mask(view)).toBeNull()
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
    expect(hint(view)).toBeNull()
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

  it('lifts the mask after a reconnect replay that is empty too: the console is usable, with only the quiet hint', async () => {
    const view = render(<SerialConsole board="mask-g" />)
    await act(async () => {})
    const first = FakeEventSource.last!
    first.emit('hello', { boot: 'one', stamp: null, times: true })
    first.emit('place', { epoch: 'e1', at: 0, lost: 0 })
    await act(async () => { first.emit('history', ['old line']) })
    await waitFor(() => expect(mask(view)).toBeNull(), { timeout: 2000 })
    const streams = () => FakeEventSource.instances.filter(item => item.url.includes('board=mask-g'))
    const count = streams().length
    first.drop()
    await waitFor(() => expect(streams().length).toBeGreaterThan(count), { timeout: 3000 })
    const second = streams().at(-1)!
    second.emit('hello', { boot: 'one', stamp: null, times: true })
    second.emit('place', { epoch: 'e2', at: 0, lost: 0 })
    await act(async () => { second.emit('history', []) })
    await waitFor(() => expect(mask(view)).toBeNull(), { timeout: 2000 })
    await waitFor(() => expect(hint(view)?.textContent).toContain('串口暂无输出'), { timeout: 2000 })
    expect(empty(view)).toBeNull()
    view.unmount()
  })

  it('shows only the quiet hint after a clear until the board prints again, not the loading mask', async () => {
    const view = render(<SerialConsole board="mask-f" />)
    await act(async () => {})
    const source = FakeEventSource.last!
    source.emit('hello', { boot: 'one', stamp: null, times: true })
    source.emit('place', { epoch: 'e1', at: 0, lost: 0 })
    await act(async () => { source.emit('history', ['something']) })
    await waitFor(() => expect(mask(view)).toBeNull(), { timeout: 2000 })
    await act(async () => { clearConsole('mask-f') })
    await waitFor(() => expect(hint(view)?.textContent).toContain('串口暂无输出'), { timeout: 2000 })
    expect(mask(view)).toBeNull()
    expect(empty(view)).toBeNull()
    await act(async () => { source.emit('output', { text: 'after clear\r\n', at: Date.now() }) })
    await waitFor(() => expect(hint(view)).toBeNull(), { timeout: 2000 })
    await waitFor(() => expect(rows(view)).toContain('after clear'), { timeout: 2000 })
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
    expect(hint(again)).toBeNull()
    expect(rows(again)).toContain('kept line')
    again.unmount()
  })
})

