// @vitest-environment jsdom
/**
 * The panel veil: a module's own action that rebuilds a window (a debugger's reset) marks it through `markPanel`, and
 * the window covers its content until the action ends. The layer is told through a store, so its snapshot must be a new
 * value on every change — `useSyncExternalStore` re-renders only on one, and a live map would leave the veil up, or
 * never draw it, until some unrelated render came along.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { custom, type Element } from '../src/ui/contract.ts'
import { Elements, markPanel, PanelLayer } from '../frontends/modern/render.tsx'

const ctx = { selections: {} as Record<string, string[]>, setSelection: () => {}, defaults: {} as Record<string, string[]> }
const body: Element[] = [{ kind: 'text', text: '内容' }]

function Page({ elements }: { elements: Element[] }) {
  return <> <Elements body={elements} ctx={ctx} /> <PanelLayer /> </>
}

afterEach(() => { cleanup(); markPanel('test.panel', null) })

describe('a panel being rebuilt', () => {
  it('veils an open window when marked, and lifts the veil when the work ends', () => {
    const element = custom('test.panel', { title: '测试窗', tabTitle: '管理' }, body)
    render(<Page elements={[element]} />)
    // The window is drawn with the page, folded; opened by its own button (a window opened on a rebuild of itself —
    // what the veil is for — is the one in front of a person, never folded).
    const dialog = screen.getByRole('dialog')
    const open = [...dialog.querySelectorAll('button')].find(item => item.getAttribute('aria-label') === '展开')
    if (open) act(() => { fireEvent.click(open) })
    expect(dialog.classList.contains('folded')).toBe(false)
    expect(dialog.querySelector('.float-veil')).toBeNull()
    // The module starts its rebuild: the veil is drawn at once, with the module's own words.
    act(() => { markPanel('test.panel', '正在重开调试…') })
    expect(dialog.querySelector('.float-veil')?.textContent).toContain('正在重开调试…')
    // And it lifts the moment the work ends, without another render having to come along.
    act(() => { markPanel('test.panel', null) })
    expect(dialog.querySelector('.float-veil')).toBeNull()
  })
})
