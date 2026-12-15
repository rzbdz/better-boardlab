// @vitest-environment jsdom
/**
 * A notification for something a person was asked to do (a board waiting for an operation, an agent's ask): once the
 * person answers it (我操作好了 / 我做好了), the notification is read — the bell stops counting it, and the operating
 * system's notification is taken back — without opening the bell by hand.
 */
import { fireEvent, waitFor, within } from '@testing-library/react'
import { beforeAll, describe, expect, it } from 'vitest'
import { FakeEventSource, state } from './frontend-setup.ts'

const wait = { timeout: 4000 }
const button = async (label: string | RegExp, scope: HTMLElement = document.body) => {
  const visible = (el: Element) => [el.textContent ?? '', el.getAttribute('aria-label') ?? ''].map(t => t.replace(/\s/g, '')).some(t => t && (typeof label === 'string' ? t === label : label.test(t)))
  await waitFor(() => expect(within(scope).getAllByRole('button').some(visible)).toBe(true), wait)
  return within(scope).getAllByRole('button').find(visible)! as HTMLButtonElement
}
const stateStream = async () => {
  await waitFor(() => expect(FakeEventSource.instances.some(source => /(^|\/)api\/events(\?|$)/.test(source.url))).toBe(true), wait)
  return FakeEventSource.instances.filter(source => /(^|\/)api\/events(\?|$)/.test(source.url)).at(-1)!
}
const bellCount = () => document.querySelector('button.bell b')?.textContent ?? '0'

const shown: Array<{ title: string, closed: boolean }> = []
class FakeNotification {
  static permission = 'granted'
  onclick: (() => void) | null = null
  readonly entry: { title: string, closed: boolean }
  constructor(title: string) { this.entry = { title, closed: false }; shown.push(this.entry) }
  close() { this.entry.closed = true }
}

beforeAll(async () => {
  localStorage.clear()
  document.body.innerHTML = '<div id="root"></div>'
  Object.defineProperty(window, 'Notification', { configurable: true, value: FakeNotification })
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
  if ((globalThis as unknown) !== (window as unknown)) Object.defineProperty(globalThis, 'Notification', { configurable: true, value: FakeNotification })
  // Two things already wait on a person; two more arrive after the page is open, so the page raises notes for them.
  const { MODULE_UIS } = await import('../src/uis.ts')
  const { mountPage } = await import('../frontends/modern/main.tsx')
  mountPage([...MODULE_UIS], { loadMarket: false })
  await stateStream()
  ;(state as unknown as { human: { open: number, items: unknown[] } }).human = {
    open: 1,
    items: [
      { id: 8, at: state.now, actor: 'claude:bench-test', kind: 'task', title: '拔掉旧线', body: '', status: 'open', subject: null, source: 'ask', resolution: null },
    ],
  }
  state.attention = [
    { target: 'boardctrl-k1-pico', message: '请按一下 k1-pico 的 RESET 键', request: 'req-pico' },
    { target: 'boardctrl-k1-deb1', message: '请按住 BOOT 再复位', request: 'req-deb' },
  ]
  const source = await stateStream()
  source.opened()
  source.emit('changed', {})
  await waitFor(() => expect([...document.querySelectorAll('.banner .b')].some(el => el.textContent?.includes('拔掉旧线'))).toBe(true), wait)
}, 60_000)

describe('a notification a person answered', () => {
  it('stops counting and leaves the operating system when the ask is marked done in its banner', async () => {
    await waitFor(() => expect(shown.some(item => item.title === '人工请求：拔掉旧线')).toBe(true), wait)
    const note = shown.find(item => item.title === '人工请求：拔掉旧线')!
    expect(note.closed).toBe(false)
    const before = Number(bellCount())
    expect(before).toBeGreaterThan(0)
    const banner = ([...document.querySelectorAll('.banner')].find(el => el.textContent?.includes('拔掉旧线')) as HTMLElement)
    fireEvent.click(await button('我做好了', banner))
    await waitFor(() => expect(note.closed).toBe(true), wait)
    await waitFor(() => expect(Number(bellCount())).toBe(before - 1), wait)
  })

  it('stops counting and leaves the operating system when the board\'s ask is confirmed', async () => {
    await waitFor(() => expect(shown.some(item => item.title === 'boardctrl-k1-deb1：需要你操作')).toBe(true), wait)
    const note = shown.find(item => item.title === 'boardctrl-k1-deb1：需要你操作')!
    expect(note.closed).toBe(false)
    const before = Number(bellCount())
    // The board's banner says what boardd asked; the same ask is in the bell's notes (raised from the read before).
    const banner = ([...document.querySelectorAll('.banner .b')].find(el => el.textContent?.includes('BOARDCTRL-K1-DEB1')) as HTMLElement)
    fireEvent.click(await button('我操作好了', banner))
    await waitFor(() => expect(note.closed).toBe(true), wait)
    await waitFor(() => expect(Number(bellCount())).toBe(before - 1), wait)
  })
})
