// @vitest-environment jsdom
/**
 * The page's floating panel buttons are arranged as one set under the console's toolbar: the ones nobody dragged sit in
 * a row left to right, a step apart, so a page with a chat window and a debugger never puts one over the console's
 * output or over the other. A button a person dragged keeps its place, and is what the row arranges around; the row
 * follows the panels coming and going and the window resizing.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { custom, type Element } from '../src/ui/contract.ts'
import { Elements, PanelLayer } from '../frontends/modern/render.tsx'

const ctx = { selections: {} as Record<string, string[]>, setSelection: () => {}, defaults: {} as Record<string, string[]> }
const body: Element[] = [{ kind: 'text', text: '内容' }]
const Page = ({ elements }: { elements: Element[] }) => <> <Elements body={elements} ctx={ctx} /> <PanelLayer /> </>
/** A panel button as the page draws it: white pill, label `打开…`. */
const plug = (label: string) => screen.getAllByRole('button').find(item => item.getAttribute('aria-label') === `打开${label}`)!
const spot = (button: HTMLElement) => ({ x: parseFloat(button.style.left), y: parseFloat(button.style.top) })

afterEach(() => { cleanup(); localStorage.clear() })

describe('the page\'s floating panel buttons', () => {
  it('lays two panels out in a row instead of on one another', () => {
    render(<Page elements={[custom('one.panel', { title: '甲窗' }, body), custom('two.panel', { title: '乙窗' }, body)]} />)
    const first = spot(plug('甲窗'))
    const second = spot(plug('乙窗'))
    // One row: the same top, the second past the first (jsdom measures nothing: the pill is 120px wide plus its gap).
    expect(first.y).toBe(second.y)
    expect(second.x - first.x).toBeGreaterThanOrEqual(120)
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
    // Its place is remembered per panel type, so a reload puts it back there (the old shared key is not used).
    expect(JSON.parse(localStorage.getItem('boardlab.panel.plug.one.panel')!)).toMatchObject({ x: dragged.x, y: dragged.y, moved: true })
    expect(localStorage.getItem('boardlab.panel.plug')).toBeNull()
  })

  it('closes the gap when a panel leaves, and an old shared place does not crash it', () => {
    // A place saved by an older page under the shared key, with a value that would break a reader that trusted it.
    localStorage.setItem('boardlab.panel.plug', '{not json')
    const { rerender } = render(<Page elements={[custom('two.panel', { title: '乙窗' }, body)]} />)
    const alone = spot(plug('乙窗'))
    // A second panel joins it: it takes the place beside, and the first stays where it was.
    rerender(<Page elements={[custom('one.panel', { title: '甲窗' }, body), custom('two.panel', { title: '乙窗' }, body)]} />)
    rerender(<Page elements={[custom('two.panel', { title: '乙窗' }, body)]} />)
    // With the other panel gone, 乙窗 is back at the place it had alone — and the legacy key was cleared.
    expect(spot(plug('乙窗'))).toEqual(alone)
    expect(localStorage.getItem('boardlab.panel.plug')).toBeNull()
  })

  it('wraps to a new row under the toolbar when the window is too narrow, never rising over the console', () => {
    const was = window.innerWidth
    try {
      window.innerWidth = 260
      render(<Page elements={[custom('one.panel', { title: '甲窗' }, body), custom('two.panel', { title: '乙窗' }, body), custom('three.panel', { title: '丙窗' }, body)]} />)
      const spots = [spot(plug('甲窗')), spot(plug('乙窗')), spot(plug('丙窗'))]
      // The first row sits under the toolbar (y >= 42), and a wrapped button is lower still — the row grows downward.
      for (const at of spots) expect(at.y).toBeGreaterThanOrEqual(42)
      expect(Math.max(...spots.map(at => at.y))).toBeGreaterThan(Math.min(...spots.map(at => at.y)))
      // Every button is inside the window.
      for (const at of spots) expect(at.x).toBeLessThan(260)
    } finally { window.innerWidth = was; window.dispatchEvent(new Event('resize')) }
  })
})
