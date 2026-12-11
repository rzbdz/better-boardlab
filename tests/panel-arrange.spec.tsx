// @vitest-environment jsdom
/**
 * The page's floating panel buttons are arranged as one set along the console pane's bottom edge: the ones nobody
 * dragged sit in a row left to right, a step apart, so a page with a chat window and a debugger never puts one over the
 * other. A button a person dragged keeps its place for the visit, and is what the row arranges around; the row is
 * computed from the pane as it is each time, so the panels coming and going and a resize never leave it misaligned.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { custom, type Element } from '../src/ui/contract.ts'
import { Elements, PanelLayer } from '../frontends/modern/render.tsx'

const ctx = { selections: {} as Record<string, string[]>, setSelection: () => {}, defaults: {} as Record<string, string[]> }
const body: Element[] = [{ kind: 'text', text: '内容' }]
const Page = ({ elements }: { elements: Element[] }) => <> <Elements body={elements} ctx={ctx} /> <PanelLayer /> </>
/** A panel button as the page draws it: white pill, label `打开…`. */
const plug = (label: string) => screen.getAllByRole('button').find(item => item.getAttribute('aria-label') === `打开${label}`)!
const spot = (button: HTMLElement) => ({ x: parseFloat(button.style.left), y: parseFloat(button.style.top) })

afterEach(() => {
  cleanup(); localStorage.clear()
  // A pane built by hand is not React's to unmount; one left behind would be the `.con` the next test's layout found.
  for (const el of document.querySelectorAll('.con')) el.remove()
})

/** A console pane, as a board's page has one: from the left edge to the right, under a 42px bar, to the window's bottom. */
function con(rect: { left: number, top: number, bottom: number }) {
  const el = document.createElement('div')
  el.className = 'con'
  el.getBoundingClientRect = () => ({ ...rect, right: window.innerWidth, width: window.innerWidth - rect.left, height: rect.bottom - rect.top, x: rect.left, y: rect.top, toJSON() {} }) as DOMRect
  document.body.appendChild(el)
  return el
}

describe('the page\'s floating panel buttons', () => {
  it('lays two panels out in a row instead of on one another', () => {
    render(<Page elements={[custom('one.panel', { title: '甲窗' }, body), custom('two.panel', { title: '乙窗' }, body)]} />)
    const first = spot(plug('甲窗'))
    const second = spot(plug('乙窗'))
    // One row: the same top, the second past the first (jsdom measures nothing: the pill is 96px wide plus its gap).
    expect(first.y).toBe(second.y)
    expect(second.x - first.x).toBeGreaterThanOrEqual(96)
    // The order is the types' names, so a reload draws the same row left to right: `one` before `two`.
    expect(first.x).toBeLessThan(second.x)
    cleanup()
    render(<Page elements={[custom('two.panel', { title: '乙窗' }, body), custom('one.panel', { title: '甲窗' }, body)]} />)
    expect(spot(plug('甲窗')).x).toBeLessThan(spot(plug('乙窗')).x)
  })

  it('leaves a dragged button where it was put and arranges the row around it', () => {
    const { rerender } = render(<Page elements={[custom('one.panel', { title: '甲窗' }, body)]} />)
    const button = plug('甲窗') as HTMLButtonElement
    const start = spot(button)
    // A person drags it well away from the row.
    act(() => { fireEvent.mouseDown(button, { clientX: start.x + 10, clientY: start.y + 10 }) })
    act(() => { fireEvent.mouseMove(window, { clientX: 900, clientY: 300 }) })
    act(() => { fireEvent.mouseUp(window) })
    const dragged = spot(button)
    expect(dragged.x).toBeGreaterThan(800)
    // A third panel arrives: the dragged one does not move; the new one takes the row the first had left.
    rerender(<Page elements={[custom('one.panel', { title: '甲窗' }, body), custom('three.panel', { title: '丙窗' }, body)]} />)
    expect(spot(plug('甲窗'))).toEqual(dragged)
    const third = spot(plug('丙窗'))
    expect(third.y).toBe(start.y)
    expect(Math.abs(third.x - dragged.x)).toBeGreaterThan(100)
    // A dragged place is this visit's: nothing of it is saved, so a reload starts the row again (the old shared key too).
    expect(localStorage.getItem('boardlab.panel.plug.one.panel')).toBeNull()
    expect(localStorage.getItem('boardlab.panel.plug')).toBeNull()
    cleanup()
    render(<Page elements={[custom('one.panel', { title: '甲窗' }, body), custom('three.panel', { title: '丙窗' }, body)]} />)
    // The page after a reload: both back in the row.
    expect(spot(plug('甲窗')).y).toBe(spot(plug('丙窗')).y)
  })

  it('closes the gap when a panel leaves', () => {
    const { rerender } = render(<Page elements={[custom('two.panel', { title: '乙窗' }, body)]} />)
    const alone = spot(plug('乙窗'))
    // A second panel joins it: it takes the place beside, and the first stays where it was.
    rerender(<Page elements={[custom('one.panel', { title: '甲窗' }, body), custom('two.panel', { title: '乙窗' }, body)]} />)
    rerender(<Page elements={[custom('two.panel', { title: '乙窗' }, body)]} />)
    // With the other panel gone, 乙窗 is back at the place it had alone.
    expect(spot(plug('乙窗'))).toEqual(alone)
  })

  it('wraps to a row above when the window is too narrow, never over the console\'s top bar', () => {
    const was = window.innerWidth
    try {
      window.innerWidth = 260
      render(<Page elements={[custom('one.panel', { title: '甲窗' }, body), custom('two.panel', { title: '乙窗' }, body), custom('three.panel', { title: '丙窗' }, body)]} />)
      const spots = [spot(plug('甲窗')), spot(plug('乙窗')), spot(plug('丙窗'))]
      // The rows stack upward from the bottom (jsdom's window is 768 high), each inside it.
      for (const at of spots) expect(at.y).toBeLessThan(768)
      expect(Math.min(...spots.map(at => at.y))).toBeLessThan(Math.max(...spots.map(at => at.y)))
      // Every button is inside the window.
      for (const at of spots) expect(at.x).toBeLessThan(260)
    } finally { window.innerWidth = was; window.dispatchEvent(new Event('resize')) }
  })

  it('sits along the console pane\'s bottom-left, and follows the pane when it resizes', () => {
    const pane = con({ left: 300, top: 42, bottom: 500 })
    render(<Page elements={[custom('one.panel', { title: '甲窗' }, body), custom('two.panel', { title: '乙窗' }, body)]} />)
    // A margin off the pane's own left and bottom edges — the same on both — and one row left to right.
    const first = spot(plug('甲窗')), second = spot(plug('乙窗'))
    expect(first.x).toBe(300 + 12)
    expect(first.y).toBe(500 - 28 - 12)
    expect(second).toEqual({ x: first.x + 96 + 8, y: first.y })
    // The console takes the whole window (`占满`): the pane's box changes without the window's, and the row moves with it.
    pane.getBoundingClientRect = () => ({ left: 0, top: 0, bottom: 768, right: window.innerWidth, width: window.innerWidth, height: 768, x: 0, y: 0, toJSON() {} }) as DOMRect
    act(() => { window.dispatchEvent(new Event('resize')) })
    const moved = spot(plug('甲窗'))
    expect(moved).toEqual({ x: 12, y: 768 - 28 - 12 })
    expect(spot(plug('乙窗'))).toEqual({ x: moved.x + 96 + 8, y: moved.y })
    pane.remove()
  })

  it('sits on the console\'s hint line when there is one, at the pane\'s bottom when there is not', async () => {
    // The console's last row is the hint ("没拿锁也能输入…"), and the row of controls belongs on that line: anchored to the
    // serial output's bottom edge instead, the buttons floated a hint-line above the label a person compares them with.
    const pane = con({ left: 0, top: 42, bottom: 500 })
    const hint = document.createElement('div')
    hint.className = 'ro'
    hint.getBoundingClientRect = () => ({ left: 600, top: 460, bottom: 492, right: 980, width: 380, height: 32, x: 600, y: 460, toJSON() {} }) as DOMRect
    pane.appendChild(hint)
    render(<Page elements={[custom('one.panel', { title: '甲窗' }, body)]} />)
    // A 28px pill centred on the hint line's middle (460..492), so its top is 462 — and the arithmetic says so, rather
    // than a hand-written number that drifts from it.
    expect(spot(plug('甲窗'))).toEqual({ x: 12, y: (460 + 492) / 2 - 28 / 2 })
    // The hint goes (the page left the console tab): the page's observer on the pane sees the console's children change,
    // and the row is back on the pane's bottom edge, with its own margin.
    hint.remove()
    await waitFor(() => expect(spot(plug('甲窗'))).toEqual({ x: 12, y: 500 - 28 - 12 }))
    expect(spot(plug('甲窗'))).toEqual({ x: 12, y: 500 - 28 - 12 })
    pane.remove()
  })

  it('starts a narrow console\'s row at the pane\'s top and grows down, so no button is off the screen', () => {
    // A pane shorter than two rows: wrapping above the row would put a button over the bar and off the pane.
    con({ left: 0, top: 42, bottom: 100 })
    const was = window.innerWidth
    try {
      window.innerWidth = 200
      render(<Page elements={[custom('one.panel', { title: '甲窗' }, body), custom('two.panel', { title: '乙窗' }, body), custom('three.panel', { title: '丙窗' }, body)]} />)
      const spots = [spot(plug('甲窗')), spot(plug('乙窗')), spot(plug('丙窗'))]
      // From the pane's top, going down.
      expect(Math.min(...spots.map(at => at.y))).toBe(42)
      expect(Math.max(...spots.map(at => at.y))).toBeGreaterThan(42)
    } finally { window.innerWidth = was; window.dispatchEvent(new Event('resize')) }
  })
})
