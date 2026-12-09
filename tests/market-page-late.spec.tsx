// @vitest-environment jsdom
/**
 * A market module's page part is imported after the page is first drawn: `mountPage` starts the import and renders at
 * once (the page must not wait for the market to load to show its boards). When the parts come in, the module's tab and
 * its page have to appear then — before this, registering them only assigned a module-level list and nothing re-rendered
 * the shell, so a person who opened `#/p/<module>` or a tab straight after load saw neither until the next unrelated
 * render (the 30 s state read, or moving to another page).
 *
 * The module here is a made-up one, as the page knows no module's names: it is registered into state, then its part is
 * registered as the market's would be, and the tab and the page are checked.
 */
import { act, waitFor } from '@testing-library/react'
import { beforeAll, describe, expect, it } from 'vitest'
import type { ModuleUi } from '../src/ui/contract.ts'
import { text } from '../src/ui/contract.ts'

const wait = { timeout: 4000 }
const ui: ModuleUi = {
  module: 'probe-pages',
  views: () => [{ id: 'probes', slot: 'page', title: '探针', body: [text('探针页')] }],
}
const navText = () => [...document.querySelectorAll('nav a')].map(a => a.textContent ?? '').join('|')
const go = (hash: string) => { location.hash = hash; window.dispatchEvent(new HashChangeEvent('hashchange')) }

beforeAll(() => { document.body.innerHTML = '<div id="root"></div>' })

describe('a market page part that arrives after the page is drawn', () => {
  it('brings its tab and its page without waiting for the next state read', async () => {
    // The module is loaded on this machine (boardd's state lists it), and is not one of the build's own parts.
    const setup = await import('./frontend-setup.ts') as unknown as { state: { modules: Array<{ id: string, title: string }> } }
    if (!setup.state.modules.some(m => m.id === 'probe-pages')) setup.state.modules.push({ id: 'probe-pages', title: '探针模块' })
    const { MODULE_UIS } = await import('../src/uis.ts')
    const { registerModuleUis } = await import('../frontends/modern/render.tsx')
    const { mountPage } = await import('../frontends/modern/main.tsx')
    // Mounted as the page mounts while the market's parts are still being imported, the person already at the module's
    // address.
    go('#/p/probes')
    mountPage(MODULE_UIS, { loadMarket: false })
    // The module has no tab yet: its part is not in.
    await waitFor(() => expect(navText()).toContain('板子'), wait)
    expect(navText()).not.toContain('探针')
    // Let the page settle exactly as it does in a browser: every effect and microtask runs, and no state is read again
    // (a browser's next read is the 30 s tick, or an event). Then the part is registered. The shell must redraw on the
    // registration alone; without the subscription, the tab and page wait for that next read.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    expect(navText()).not.toContain('探针')
    await act(async () => { registerModuleUis([...MODULE_UIS, ui]) })
    await waitFor(() => expect(navText()).toContain('探针'), wait)
    // The address the person was at is the module's page now, not the boards.
    await waitFor(() => expect(document.querySelector('main')?.textContent).toContain('探针页'), wait)
    const tab = [...document.querySelectorAll('nav a')].find(a => a.textContent === '探针') as HTMLAnchorElement
    expect(tab.getAttribute('href')).toBe('#/p/probes')
  })
})
