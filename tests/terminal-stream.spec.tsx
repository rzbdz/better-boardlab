// @vitest-environment jsdom
/**
 * A terminal's stream is not torn down and rebuilt for nothing, and one that is half dead is not trusted:
 *
 * - coming back to the tab, reopening the window and the network reporting online keep a stream that is still up
 *   (opening a new one re-sends the whole screen, which reads as a pause every time a person looks back);
 * - a stream that opened and then went silent is dropped by a quiet timer (a host that hung before its first frame,
 *   a proxy holding a dead connection), so the screen retries instead of staying blank;
 * - a session that answers `ready` and dies at once does not reset the backoff, so it cannot reconnect in a tight loop.
 */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TerminalScreen } from '../src/ui/terminal.tsx'
import './frontend-setup.ts'
import { FakeEventSource } from './frontend-setup.ts'

const terminal = { id: 'shell-1', name: 'gdb', session: 's', createdAt: '', createdBy: '', alive: true, viewers: 0 }
const streams = () => FakeEventSource.instances
const tick = async (ms = 0) => { await vi.advanceTimersByTimeAsync(ms) }
/** Render a screen and let its first connect happen (it connects on the next frame, once it has a size). */
async function mount() {
  const view = render(<TerminalScreen base="api/jtag/shell" terminal={terminal} onStatus={() => {}} />)
  await act(async () => { await tick(60) })
  return view
}
function fakeScreen() {
  vi.useFakeTimers()
  vi.stubGlobal('EventSource', FakeEventSource)
}

afterEach(() => {
  cleanup(); streams().length = 0; vi.useRealTimers(); vi.unstubAllGlobals()
  // The tests pin the tab as visible; a later suite must not inherit a property that is not jsdom's own.
  delete (document as unknown as Record<string, unknown>).visibilityState
  // A scheme a test chose is not left behind: the next suite's consoles would open in it.
  localStorage.removeItem('boardlab.consoleTheme')
  for (const name of ['--console-bg', '--console-fg', '--console-scheme']) document.documentElement.style.removeProperty(name)
})

describe('the console\'s colours', () => {
  it('paints the surface behind a terminal as the chosen scheme, not as one fixed dark', async () => {
    fakeScreen()
    const { applyConsoleSurface, rememberConsoleTheme, CONSOLE_THEMES } = await import('../src/ui/console-themes.ts')
    // A light scheme: the surface a person sees behind and beside the terminal follows it, as does the console's text.
    rememberConsoleTheme('nord-light')
    const light = CONSOLE_THEMES['nord-light']!
    expect(document.documentElement.style.getPropertyValue('--console-bg')).toBe(light.theme.background)
    expect(document.documentElement.style.getPropertyValue('--console-fg')).toBe(light.theme.foreground)
    expect(document.documentElement.style.getPropertyValue('--console-scheme')).toBe('light')
    // A dark one, and an unknown name falls back to the default rather than leaving the surface at the last colour.
    applyConsoleSurface('dracula-dark')
    expect(document.documentElement.style.getPropertyValue('--console-bg')).toBe(CONSOLE_THEMES['dracula-dark']!.theme.background)
    applyConsoleSurface('no-such-scheme')
    expect(document.documentElement.style.getPropertyValue('--console-bg')).toBe(CONSOLE_THEMES.auto!.theme.background)
  })

  it('has a background and a foreground in every scheme, so no surface has to fall back to the page\'s', async () => {
    const { CONSOLE_THEMES } = await import('../src/ui/console-themes.ts')
    // A scheme without either would set the property to nothing and leave the console painting the page's colour.
    for (const [name, scheme] of Object.entries(CONSOLE_THEMES)) {
      expect(scheme.theme.background, `${name} has no background`).toMatch(/^#[0-9a-f]{6}$/i)
      expect(scheme.theme.foreground, `${name} has no foreground`).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })
})

describe('a terminal screen', () => {
  it('keeps one stream while it is up, however often the page comes back to it', async () => {
    fakeScreen()
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    const view = await mount()
    expect(streams()).toHaveLength(1)
    const first = streams()[0]!
    first.opened()
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(streams()).toHaveLength(1)
    expect(first.readyState).toBe(FakeEventSource.OPEN)
    // The network reporting online is the same: a live stream is kept.
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(streams()).toHaveLength(1)
    view.unmount()
  })

  it('opens a new stream once the old one has gone', async () => {
    fakeScreen()
    await mount()
    const first = streams()[0]!
    await act(async () => { first.drop() })
    await act(async () => { await tick(700) })
    expect(streams()).toHaveLength(2)
  })

  it('drops a stream that opened and then said nothing, instead of leaving the screen blank', async () => {
    fakeScreen()
    await mount()
    // Open, but the host never answered with `ready` (an ssh that hung): nothing will ever come.
    expect(streams()).toHaveLength(1)
    streams()[0]!.opened()
    await act(async () => { await tick(46_000) })
    expect(streams()).toHaveLength(2)
  })

  it('opens nothing when the page leaves before the first frame runs', async () => {
    // `connect` is called from a requestAnimationFrame, so the screen has its size first. A page left in that moment
    // (a window closed, the board page closed) unmounts the screen before the frame: a stream opened after the cleanup
    // would have nothing to close it.
    fakeScreen()
    const view = render(<TerminalScreen base="api/jtag/shell" terminal={terminal} onStatus={() => {}} />)
    view.unmount()
    await act(async () => { await tick(60) })
    expect(streams()).toHaveLength(0)
  })

  it('does not reset the backoff on `ready` alone, so a session that dies at once cannot loop', async () => {
    fakeScreen()
    await mount()
    // First end: the backoff is at its first step (500 ms), so it comes back quickly.
    await act(async () => { streams()[0]!.emit('ready', { id: 'shell-1' }); streams()[0]!.drop() })
    await act(async () => { await tick(520) })
    expect(streams()).toHaveLength(2)
    // Second end after answering `ready` again: the delay must have grown (1000 ms). A stream that reset the backoff
    // on `ready` would come back within 520 ms here, and a broken session would reconnect at that rate for ever.
    await act(async () => { streams()[1]!.emit('ready', { id: 'shell-1' }); streams()[1]!.drop() })
    await act(async () => { await tick(520) })
    expect(streams()).toHaveLength(2)
    await act(async () => { await tick(600) })
    expect(streams()).toHaveLength(3)
  })
})
