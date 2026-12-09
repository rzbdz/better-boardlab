// @vitest-environment jsdom
/**
 * The page's floating panel buttons share the console's lower-left corner, and a page can have several (a chat window,
 * a debugger). They are arranged as one set: the ones nobody dragged start at the corner, a button apart, and rise
 * until each clears the others — so two panels opened for the first time never land on one another. A button a person
 * dragged keeps its place, and is what the rest arrange around; the arrangement follows the panels coming and going.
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
  it('stacks two panels a button apart instead of on one another', () => {
    render(<Page elements={[custom('one.panel', { title: '甲窗' }, body), custom('two.panel', { title: '乙窗' }, body)]} />)
    const first = spot(plug('甲窗'))
    const second = spot(plug('乙窗'))
    // jsdom measures nothing: the pill's height is the 36px the stylesheet gives it, and the gap is 44px.
    expect(Math.abs(first.y - second.y)).toBeGreaterThanOrEqual(36)
    // They share the corner's column and do not overlap.
    expect(first.x).toBe(second.x)
    // The stack is stable across a reload: the types' names decide who is on top (`one` before `two`).
    const top = first.y < second.y ? '甲窗' : '乙窗'
    cleanup()
    render(<Page elements={[custom('two.panel', { title: '乙窗' }, body), custom('one.panel', { title: '甲窗' }, body)]} />)
    expect(spot(plug(top)).y).toBe(Math.min(first.y, second.y))
  })

  it('leaves a dragged button where it was put and arranges the others around it', () => {
    const { rerender } = render(<Page elements={[custom('one.panel', { title: '甲窗' }, body)]} />)
    const button = plug('甲窗') as HTMLButtonElement
    const start = spot(button)
    // A person drags it well away from the corner.
    act(() => { fireEvent.mouseDown(button, { clientX: start.x + 10, clientY: start.y + 10 }) })
    act(() => { fireEvent.mouseMove(window, { clientX: 900, clientY: 300 }) })
    act(() => { fireEvent.mouseUp(window) })
    const dragged = spot(button)
    expect(dragged.x).toBeGreaterThan(800)
    // A third panel arrives: the dragged one does not move; the new one takes the corner the first had left.
    rerender(<Page elements={[custom('one.panel', { title: '甲窗' }, body), custom('three.panel', { title: '丙窗' }, body)]} />)
    expect(spot(plug('甲窗'))).toEqual(dragged)
    const third = spot(plug('丙窗'))
    expect(third.x).toBeLessThan(dragged.x)
    expect(third.y).toBeGreaterThan(dragged.y)
    // Its place is remembered per panel type, so a reload puts it back there (the old shared key is not used).
    expect(JSON.parse(localStorage.getItem('boardlab.panel.plug.one.panel')!)).toMatchObject({ x: dragged.x, y: dragged.y, moved: true })
    expect(localStorage.getItem('boardlab.panel.plug')).toBeNull()
  })

  it('closes the gap when a panel leaves, and an old shared place does not crash it', () => {
    // A place saved by an older page under the shared key, with a value that would break a reader that trusted it.
    localStorage.setItem('boardlab.panel.plug', '{not json')
    const { rerender } = render(<Page elements={[custom('two.panel', { title: '乙窗' }, body)]} />)
    const corner = spot(plug('乙窗'))
    // A second panel joins it: it takes the place a button above, and the first keeps the corner.
    rerender(<Page elements={[custom('one.panel', { title: '甲窗' }, body), custom('two.panel', { title: '乙窗' }, body)]} />)
    rerender(<Page elements={[custom('two.panel', { title: '乙窗' }, body)]} />)
    // With the other panel gone, 乙窗 is back at the corner it had alone — and the legacy key was cleared.
    expect(spot(plug('乙窗'))).toEqual(corner)
    expect(localStorage.getItem('boardlab.panel.plug')).toBeNull()
  })

  it('follows the window: a shorter page moves the stack up with the console\'s corner', () => {
    const was = window.innerHeight
    try {
      window.innerHeight = 900
      render(<Page elements={[custom('one.panel', { title: '甲窗' }, body), custom('two.panel', { title: '乙窗' }, body)]} />)
      const before = spot(plug('甲窗')).y
      act(() => { window.innerHeight = 700; window.dispatchEvent(new Event('resize')) })
      // jsdom measures no console, so the corner is the window's: both buttons rise, still a stack apart.
      const after = [spot(plug('甲窗')).y, spot(plug('乙窗')).y]
      expect(after[0]).toBeLessThan(before)
      expect(Math.abs(after[0]! - after[1]!)).toBeGreaterThanOrEqual(36)
    } finally { window.innerHeight = was; window.dispatchEvent(new Event('resize')) }
  })
})
