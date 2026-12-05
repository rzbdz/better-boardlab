// @vitest-environment jsdom
/**
 * The boot rail's hover effect: the strip of boot ticks is only a few pixels wide, so a pointer over it lifts the whole
 * rail for as long as it is there, and a wheel over it steps the console to the boot before or after — the way a person
 * scans a log for "the boot before this one" without aiming at a tick.
 */
import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BootRail } from '../src/ui/bootrail.tsx'

const marks = [
  { id: 'spl', title: 'U-Boot SPL', pattern: 'U-Boot SPL', stage: 0, tone: 'spl' },
  { id: 'loader', title: 'U-Boot', pattern: 'U-Boot ', stage: 1, tone: 'loader' },
  { id: 'kernel', title: 'Linux', pattern: 'Linux version', stage: 2, tone: 'kernel' },
] as const
/** Three boots, each printing its three stages: lines 0–8, of a log of 9 lines. */
const lines = [0, 1, 2].flatMap(boot => marks.map((mark, i) => ({ id: mark.id, line: boot * 3 + i, text: `${boot}: ${mark.pattern}` })))

describe('the boot rail under the pointer', () => {
  // A wheel steps once a gesture: the rail ignores deltas arriving within 120 ms of the last one (a trackpad sends many
  // per flick), so each step in a test is a gesture of its own.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-05T00:00:00Z')) })
  afterEach(() => { vi.useRealTimers() })
  const gesture = (element: Element, deltaY: number) => {
    act(() => { fireEvent.wheel(element, { deltaY }) })
    vi.setSystemTime(new Date(Date.now() + 200))
  }

  it('lifts for a pointer anywhere on it, and says so with data-hot', () => {
    const { container } = render(<BootRail board="b" marks={marks as never} lines={lines} first={0} count={9} current={7} go={() => {}} />)
    const rail = container.querySelector('.bl-boots')!
    expect(rail.hasAttribute('data-hot')).toBe(false)
    fireEvent.pointerEnter(rail.querySelector('.rail')!)
    expect(rail.hasAttribute('data-hot')).toBe(true)
    fireEvent.pointerLeave(container.querySelector('.rail')!)
    expect(rail.hasAttribute('data-hot')).toBe(false)
  })

  it('steps a boot back or on for a wheel, from the boot being read', () => {
    const go = vi.fn()
    // The view is in the second boot (lines 3–5): a wheel goes to the boot after it or before it, not to a stage. The
    // rail is read again after a step, so it has to be read as it is at that moment: each boot's first line.
    const { container, rerender } = render(<BootRail board="b" marks={marks as never} lines={lines} first={0} count={9} current={4} go={go} />)
    const rail = container.querySelector('.rail') as HTMLElement
    gesture(rail, 120)
    expect(go).toHaveBeenLastCalledWith(6)
    // The console goes to line 6, and the view is now in the third boot: back from there is the second's first line.
    rerender(<BootRail board="b" marks={marks as never} lines={lines} first={0} count={9} current={7} go={go} />)
    gesture(container.querySelector('.rail')!, -120)
    expect(go).toHaveBeenLastCalledWith(3)
  })

  it('steps a console whose first render had no boot lines: the strip appears later than the first render', () => {
    // A console draws its rail as its boot lines arrive. The listener must be on the strip that is drawn then, not on
    // one an effect looked for when there was nothing to find — which is why a wheel over a live console did nothing.
    const go = vi.fn()
    const { container, rerender } = render(<BootRail board="late" marks={marks as never} lines={[]} first={0} count={0} current={0} go={go} />)
    expect(container.querySelector('.rail')).toBeNull()
    rerender(<BootRail board="late" marks={marks as never} lines={lines} first={0} count={9} current={4} go={go} />)
    gesture(container.querySelector('.rail')!, 120)
    expect(go).toHaveBeenLastCalledWith(6)
  })

  it('hands a wheel with nowhere to step to the log, and keeps one that stepped', () => {
    // The strip lies over the log, not in its scroller: a wheel on it never reaches the log by itself. At the first boot
    // a wheel back steps nothing, so it is given to `spin` — the console scrolls as it does under any wheel, rather than
    // a console that does not scroll under the pointer reading as broken.
    const go = vi.fn(), spin = vi.fn()
    const { container } = render(<BootRail board="b" marks={marks as never} lines={lines} first={0} count={9} current={1} go={go} spin={spin} />)
    const rail = container.querySelector('.rail')!
    let stopped: boolean | null = null
    const listener = (event: Event) => { stopped = event.defaultPrevented }
    rail.addEventListener('wheel', listener)
    gesture(rail, -120)
    rail.removeEventListener('wheel', listener)
    expect(go).not.toHaveBeenCalled()
    expect(spin).toHaveBeenCalledWith(-120)
    expect(stopped).toBe(true)
    // A browser may report a wheel in lines (Firefox, three a notch) rather than pixels: a scroller moved by 3 pixels
    // would not look like a wheel at all, so the distance reaches `spin` in pixels whatever the event's own unit was.
    spin.mockClear()
    act(() => { fireEvent.wheel(rail, { deltaY: -3, deltaMode: 1 }) })
    expect(spin).toHaveBeenCalledWith(-48)
    vi.setSystemTime(new Date(Date.now() + 200))
    // A step is the strip's: the log is not also scrolled by the same gesture, nor by its follow-up events.
    spin.mockClear()
    gesture(rail, 120)
    expect(go).toHaveBeenLastCalledWith(3)
    expect(spin).not.toHaveBeenCalled()
  })

  it('leaves a wheel it cannot place to the page when the frontend gave it no log to scroll', () => {
    const go = vi.fn()
    const { container } = render(<BootRail board="b" marks={marks as never} lines={lines} first={0} count={9} current={1} go={go} />)
    const rail = container.querySelector('.rail')!
    let stopped = true
    const listener = (event: Event) => { stopped = event.defaultPrevented }
    rail.addEventListener('wheel', listener)
    gesture(rail, -120)
    rail.removeEventListener('wheel', listener)
    expect(go).not.toHaveBeenCalled()
    expect(stopped).toBe(false)
  })

  it('goes a whole boot, not a stage, whose later stages are hidden — and stays put at either end', () => {
    // Only SPL is shown (the boot kinds are remembered per console): each boot starts at its SPL line, so the last
    // boot's start is line 6 and the first's is line 0. A wheel back from the last goes to the middle boot's start.
    localStorage.setItem('boardlab.boots.shown', JSON.stringify({ 'hidden.d0': ['loader', 'kernel'] }))
    const go = vi.fn()
    const quiet = render(<BootRail board="hidden" die="d0" marks={marks as never} lines={lines} first={0} count={9} current={7} go={go} />)
    gesture(quiet.container.querySelector('.rail')!, -120)
    expect(go).toHaveBeenLastCalledWith(3)
    // The first boot: nothing before it, and the rail does not invent a line to go to.
    go.mockClear()
    quiet.rerender(<BootRail board="hidden" die="d0" marks={marks as never} lines={lines} first={0} count={9} current={1} go={go} />)
    gesture(quiet.container.querySelector('.rail')!, -120)
    expect(go).not.toHaveBeenCalled()
    quiet.unmount()
    localStorage.removeItem('boardlab.boots.shown')
  })
})
