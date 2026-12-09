// @vitest-environment jsdom
/**
 * The boot rail's hover effect: the strip of boot ticks is only a few pixels wide, so a pointer over it lifts the whole
 * rail for as long as it is there, and a wheel over it steps the console to the boot before or after — the way a person
 * scans a log for "the boot before this one" without aiming at a tick.
 */
import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BootRail } from '../src/ui/bootrail.tsx'
// What `console.tsx` hands the rail (`ConsoleBoots`): which lines are the whole log's, and which are the console's own.
import { bootLineKey } from '../src/ui/boots.ts'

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

describe('a rail of the whole log, in a view that holds only part of it', () => {
  // The live console holds its recent output, not the whole log: the rail over it draws the log's boots (numbered as
  // the log numbers them, its buffer's own lines shifted into that numbering), and going to one of the log's opens the
  // log at its line (`openLog`) rather than scrolling a buffer that does not hold it. A boot the console's buffer found
  // itself, which the log's copy does not hold yet, is the console's own: it is scrolled to (`go`).
  const logMarks = [
    { id: 'spl', title: 'U-Boot SPL', pattern: 'U-Boot SPL', stage: 1, tone: 'spl' },
    { id: 'linux', title: 'Linux', pattern: 'Linux version', stage: 4, tone: 'kernel' },
  ] as const
  // Two boots of the log, at lines 100 and 9000, of a log of 10000 lines: each its SPL and its kernel.
  const logLines = [100, 9000].flatMap(line => [{ line, id: 'spl', text: 'U-Boot SPL' }, { line: line + 5, id: 'linux', text: 'Linux version' }])
  // The console's own boot, found in its buffer as it was watched: the console has shifted its buffer's line 10 to the
  // log's line 9986 (24 rows are the log's tail). The log's copy does not hold it, so it is drawn and scrolled to here.
  const own = [{ line: 9986, id: 'spl', text: 'U-Boot SPL' }, { line: 9991, id: 'linux', text: 'Linux version' }]
  const logSet = new Set(logLines.map(line => bootLineKey(line)))
  const part = (line: { line: number, id: string, text: string }) => logSet.has(bootLineKey(line)) ? 'log' as const : 'view' as const
  const all = [...logLines, ...own].sort((a, b) => a.line - b.line)
  // The buffer's row of a line of the log's: the console's own line 10 is the log's 9986, so the row is 10.
  const row = (line: number) => line - 9976

  it('draws the log\'s boots on the log\'s place and opens the log there, and its own at the console\'s row', () => {
    const go = vi.fn(), openLog = vi.fn()
    const { container } = render(<BootRail board="b" marks={logMarks as never} lines={all} first={0} count={10000} current={10000} go={line => go(row(line))} openLog={openLog}
      logFirst={0} logCount={10000} part={part} />)
    const ticks = [...container.querySelectorAll<HTMLElement>('.tick')]
    // The log's two boots at 1% and 90% of the whole log, and the console's own at 9986 (its kernel at 9991 is a tick of
    // its own only when the log's copy holds neither: the strip keeps one tick per pixel row, and these are a row apart).
    expect(ticks.map(tick => tick.style.top).slice(0, 2)).toEqual(['1.005%', '90.005%'])
    // A tick of the log opens the log at its line; a tick of the console's own boot is scrolled to in the console.
    fireEvent.click(ticks[0]!)
    expect(openLog).toHaveBeenLastCalledWith(100, false)
    expect(go).not.toHaveBeenCalled()
    fireEvent.click(ticks[2]!)
    expect(go).toHaveBeenLastCalledWith(10)
    expect(openLog).toHaveBeenCalledTimes(1)
  })

  it('steps boot by boot into the log with ‹ ›, from the newest boot when the view names no line', () => {
    const go = vi.fn(), openLog = vi.fn()
    const { container } = render(<BootRail board="b" marks={logMarks as never} lines={all} first={0} count={10000} current={null} go={line => go(row(line))} openLog={openLog}
      logFirst={0} logCount={10000} part={part} />)
    const buttons = container.querySelectorAll<HTMLElement>('.kb')
    // At the newest boot (the console's own), "previous" is the log's newest boot at 9000 — a boot's first line, not
    // its kernel's.
    fireEvent.click(buttons[0]!)
    expect(openLog).toHaveBeenLastCalledWith(9000, true)
    // At the newest boot, there is no boot after it: the wheel there is the console's own scroll, and `go` is not
    // called (the console's own boot is never stepped over as if it were a log line).
    fireEvent.click(buttons[1]!)
    expect(go).not.toHaveBeenCalled()
  })

  it('is drawn even for a view that is not laid out yet, on the log\'s place', () => {
    const openLog = vi.fn()
    const { container } = render(<BootRail board="b" marks={logMarks as never} lines={logLines} first={0} count={0} current={null} go={() => {}}
      openLog={openLog} logFirst={0} logCount={10000} part={() => 'log'} />)
    const ticks = [...container.querySelectorAll<HTMLElement>('.tick')]
    expect(ticks.length).toBeGreaterThanOrEqual(2)
    fireEvent.click(ticks[0]!)
    expect(openLog).toHaveBeenLastCalledWith(100, false)
  })
})
