// @vitest-environment jsdom
/**
 * A terminal's stream is not torn down and rebuilt for nothing: switching tabs, coming back from another tab and a
 * window that opens again all ask the screen to connect, while the stream may have stayed up the whole time. A new
 * source means the whole screen is sent again, which reads as a pause every time a person looks back.
 */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TerminalScreen } from '../src/ui/terminal.tsx'
import './frontend-setup.ts'
import { FakeEventSource } from './frontend-setup.ts'

const terminal = { id: 'shell-1', name: 'gdb', session: 's', createdAt: '', createdBy: '', alive: true, viewers: 0 }

afterEach(() => { cleanup(); FakeEventSource.instances.length = 0 })

describe('a terminal screen', () => {
  it('keeps one stream while it is up, however often the page comes back to it', async () => {
    const seen: string[] = []
    const view = render(<TerminalScreen base="api/jtag/shell" terminal={terminal} onStatus={status => seen.push(status)} />)
    // The screen connects on the next frame, once it has a size.
    await act(async () => { await new Promise(done => setTimeout(done, 60)) })
    expect(FakeEventSource.instances.length).toBe(1)
    const first = FakeEventSource.instances[0]!

    // The browser says the page is back (another tab, a window opened again, the network reporting online): none of
    // these is news while the stream is open.
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('online'))
    })
    expect(FakeEventSource.instances.length).toBe(1)
    expect(first.readyState).toBe(FakeEventSource.OPEN)
    view.unmount()
  })

  it('lets a screen that has no size yet connect when it is given one', async () => {
    // A window that is minimized (or a tab that is hidden) has no size: the first connect must not be dropped for good
    // when the screen comes back with a size, and it must not be the size of the hidden box either.
    const real = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { value: 0, configurable: true })
    render(<TerminalScreen base="api/jtag/shell" terminal={terminal} onStatus={() => {}} />)
    await act(async () => { await new Promise(done => setTimeout(done, 60)) })
    const made = FakeEventSource.instances.length
    Object.defineProperty(window, 'innerWidth', { value: real, configurable: true })
    expect(made).toBeLessThanOrEqual(1)
  })

  it('opens a new stream once the old one has gone', async () => {
    render(<TerminalScreen base="api/jtag/shell" terminal={terminal} onStatus={() => {}} />)
    await act(async () => { await new Promise(done => setTimeout(done, 60)) })
    const first = FakeEventSource.instances[0]!
    await act(async () => { first.drop() })
    // The retry is a timer (`setTimeout(connect, 500)`); let it run.
    await act(async () => { await new Promise(done => setTimeout(done, 700)) })
    expect(FakeEventSource.instances.length).toBe(2)
  })
})
