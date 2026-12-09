// @vitest-environment jsdom
/**
 * The debugger is a resource over the page: one floating plug button (not a widget inside a board's panel) opens a
 * manager that lists the debuggers a host offers, what each is attached to, and — since it is idle — the form that
 * attaches it to a board. A panel whose content throws says so in the window instead of taking the page down.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, it as test } from 'vitest'

let mounted = false
/** The debugger's api, answered here (the shared mock knows no module's names): one host's OpenOCD, not yet attached. */
let attached: string | null = null
/** Finishes the pending reset request: the test decides when the rebuild ends. */
let resetDone: (() => void) | null = null
beforeAll(async () => {
  document.body.innerHTML = '<div id="root"></div>'
  // The shared mock answers `api/module-markets`; a market the page would import is not what is under test.
  const { registerModuleUis } = await import('../frontends/liquid-modern/render.tsx')
  void registerModuleUis
  const real = globalThis.fetch as unknown as (input: string | URL | Request, init?: RequestInit) => Promise<Response>
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const path = new URL(url, 'http://x').pathname
    const method = (init?.method ?? 'GET').toUpperCase()
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    const reply = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
    if (path === '/api/jtag/debuggers') return reply({
      debuggers: [{ id: 'k3-75', title: 'build-host 上的 J-Link', ssh: 'root@build-host', state: attached ? 'attached' : 'idle', attached, holder: attached ? 'user:alice' : null, since: null, shell: !!attached, gdb: attached ? 'live' : 'idle' }],
      snapshots: [{ host: 'k3-75', reachable: true, targets: [{ name: 'hart0', state: 'halted' }], registers: [{ label: 'pc', value: '0x0' }], at: '2026-12-03T10:00:00Z' }],
    })
    if (path === '/api/jtag/attach' && method === 'POST') { attached = body.board ?? null; return reply({ attachment: { board: attached } }) }
    if (path === '/api/jtag/detach' && method === 'POST') { attached = null; return reply({ detached: {} }) }
    // A reset the test decides when to finish, so the veil is observed without racing a timer.
    if (path === '/api/jtag/shell/reset' && method === 'POST') { await new Promise<void>(done => { resetDone = done }); return reply({ ok: true, openocd: true, note: '' }) }
    if (path === '/api/jtag/shell/stream') return new Response('', { headers: { 'content-type': 'text/event-stream' } })
    return real(input, init)
  }) as typeof fetch
  const { MODULE_UIS } = await import('../src/uis.ts')
  // The jtag module's page part comes from the public market this checkout runs against (`BOARDLAB_PUB_MARKET`); when
  // it is not there this spec has nothing to draw and skips. The market it points at is the one that carries the module,
  // so this build never depends on a market branch of its own.
  const { PUB_MARKET } = await import('./public-market.ts')
  const file = join(PUB_MARKET, 'jtag-debugger', 'ui.js')
  if (!existsSync(file)) return
  const loaded = await import(/* @vite-ignore */ file) as { ui?: unknown, default?: unknown }
  const ui = loaded.ui ?? loaded.default
  if (!ui) return
  // The page answers a module's views only for the modules its state says are loaded: this spec adds the market's
  // debugger to the state, then mounts with its page part.
  const setup = await import('./frontend-setup.ts') as unknown as { state: { modules: Array<{ id: string, title: string }> } }
  setup.state.modules.push({ id: 'jtag-debugger', title: 'JTAG 调试' })
  const { mountPage } = await import('../frontends/liquid-modern/main.tsx')
  mountPage([...MODULE_UIS, ui] as never, { loadMarket: false })
  mounted = true
  setTimeout(() => {
    import('../frontends/liquid-modern/render.tsx').then(({ viewsFor }) => {
      import('./mock-boardd.ts').then(() => {})
    })
  }, 500)
  // A floating view is a board's: it shows on a board's own page, with that board. Open the first board's page.
  const board = (setup.state as unknown as { boards?: Array<{ name: string }> }).boards?.[0]?.name ?? 'board-1'
  location.hash = `#/board/${encodeURIComponent(board)}`
  window.dispatchEvent(new HashChangeEvent('hashchange'))
})

test('is one plug button over the page, opening a manager that attaches to a board', async () => {
  if (!mounted) return   // no market with the module here: nothing to draw
  await waitFor(() => expect(screen.getAllByRole('button').some(b => (b.getAttribute('aria-label') ?? '').startsWith('打开调试器'))).toBe(true), { timeout: 20_000 })
  const button = screen.getAllByRole('button').find(b => (b.getAttribute('aria-label') ?? '').startsWith('打开调试器'))!
  expect(button.className).toContain('float-btn')
  expect(button.querySelector('svg')).toBeTruthy()
  // The debugger is not a part of any board's panel; it is a floating control that can be dragged.
  expect(button.closest('.side')).toBeNull()
  // Born somewhere (its place is inline, from the console's corner or where it was left), and draggable.
  expect(button.style.left).not.toBe('')
  expect(button.style.top).not.toBe('')
  expect(button.getAttribute('title')).toContain('拖动')
  await act(async () => { fireEvent.click(button) })
  const dialog = await waitFor(() => screen.getByRole('dialog'), { timeout: 10_000 })
  // The module reads its debuggers when the page first draws it; the window shows them once that answer is in.
  await waitFor(() => expect(within(dialog).getByText(/J-Link/)).toBeTruthy(), { timeout: 10_000 })
  expect(within(dialog).getAllByText(/未接/).length).toBeGreaterThan(0)
  const form = await waitFor(() => dialog.querySelector('form') as HTMLFormElement, { timeout: 10_000 })
  // The form offers attaching to a board, with the page's boards to pick from.
  expect(form.querySelectorAll('select option').length).toBeGreaterThan(0)
  expect([...form.querySelectorAll('button')].some(b => (b.textContent ?? '') === '标记接上')).toBe(true)
  // Closing hides the window and keeps it alive: the shell inside is not torn down, so opening it again is instant.
  const close = [...dialog.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '关闭')!
  await act(async () => { fireEvent.click(close) })
  // Hidden, and out of the accessibility tree — `getByRole` finds no dialog — but the element is still there, mounted.
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 5000 })
  expect(document.querySelector('.float-panel')).toBe(dialog)
  expect(dialog.hasAttribute('hidden')).toBe(true)
  const again = screen.getAllByRole('button').find(b => (b.getAttribute('aria-label') ?? '').startsWith('打开调试器'))!
  await act(async () => { fireEvent.click(again) })
  // The same window element comes back, not a new one built from scratch.
  await waitFor(() => expect(screen.getByRole('dialog')).toBe(dialog), { timeout: 5000 })
  expect(dialog.hasAttribute('hidden')).toBe(false)
  // Leave it closed for the tests after this one (the button says 收起 while it is open).
  await act(async () => { fireEvent.click([...dialog.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '关闭')!) })
})

test('veils the window while its debugger is being rebuilt, and lifts it after', async () => {
  if (!mounted) return
  await waitFor(() => expect(screen.getAllByRole('button').some(b => (b.getAttribute('aria-label') ?? '').startsWith('打开调试器'))).toBe(true), { timeout: 20_000 })
  await act(async () => { fireEvent.click(screen.getAllByRole('button').find(b => (b.getAttribute('aria-label') ?? '').startsWith('打开调试器'))!) })
  const dialog = await waitFor(() => screen.getByRole('dialog'), { timeout: 10_000 })
  const form = await waitFor(() => dialog.querySelector('form') as HTMLFormElement, { timeout: 10_000 })
  const select = form.querySelector('select') as HTMLSelectElement | null
  if (select) await act(async () => { fireEvent.change(select, { target: { value: (select.options[1] ?? select.options[0])!.value } }) })
  const attach = [...form.querySelectorAll('button')].find(b => (b.textContent ?? '') === '标记接上')
  if (attach) await act(async () => { fireEvent.click(attach) })
  const restart = await waitFor(() => {
    const found = screen.getAllByRole('button').find(b => (b.textContent ?? '').includes('重开调试') || (b.textContent ?? '').includes('已断开'))
    if (!found) throw new Error('no restart button yet')
    return found
  }, { timeout: 10_000 })
  await act(async () => { fireEvent.click(restart) })
  const ok = await waitFor(() => screen.getAllByRole('button').find(b => (b.textContent ?? '') === '重开'), { timeout: 5000 })
  await act(async () => { fireEvent.click(ok!) })
  // While the reset runs, the window says so; when it is done the veil is gone.
  // The reset is still running (the mock holds it): the window says so.
  await waitFor(() => expect(dialog.querySelector('.float-veil')).toBeTruthy(), { timeout: 10_000 })
  // Let it finish: the veil goes away.
  await act(async () => { resetDone?.(); resetDone = null })
  await waitFor(() => expect(dialog.querySelector('.float-veil')).toBeNull(), { timeout: 10_000 })
  await act(async () => { fireEvent.click([...dialog.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '关闭')!) })
})

test('shows its one plug only on a board\'s page, and nothing on the overview', async () => {
  if (!mounted) return
  await waitFor(() => expect(screen.getAllByRole('button').some(b => (b.getAttribute('aria-label') ?? '').startsWith('打开调试器'))).toBe(true), { timeout: 20_000 })
  // The overview: no board is open, so the debugger — a board's resource — is not offered.
  await act(async () => { location.hash = '#/'; window.dispatchEvent(new HashChangeEvent('hashchange')) })
  await waitFor(() => expect(screen.queryAllByRole('button').some(b => (b.getAttribute('aria-label') ?? '').startsWith('打开调试器'))).toBe(false), { timeout: 10_000 })
  // Back to the board, where the rest of this spec's tests are.
  const board = ((await import('./frontend-setup.ts')) as unknown as { state: { boards?: Array<{ name: string }> } }).state.boards?.[0]?.name ?? 'board-1'
  await act(async () => { location.hash = `#/board/${encodeURIComponent(board)}`; window.dispatchEvent(new HashChangeEvent('hashchange')) })
  await waitFor(() => expect(screen.getAllByRole('button').some(b => (b.getAttribute('aria-label') ?? '').startsWith('打开调试器'))).toBe(true), { timeout: 10_000 })
})

test('keeps the shell tab mounted when switching to 管理 and back, so it does not reconnect and redraw', async () => {
  if (!mounted) return
  // Attach first (the idleness above left it idle): the window then has both tabs.
  const { state } = await import('./frontend-setup.ts') as unknown as { calls: Array<{ method: string, path: string, body: unknown }> }
  // The manager's form attach, through the page's own path.
  await act(async () => { fireEvent.click(screen.getAllByRole('button').find(b => (b.getAttribute('aria-label') ?? '').startsWith('打开调试器'))!) })
  const dialog = await waitFor(() => screen.getByRole('dialog'), { timeout: 10_000 })
  const form = dialog.querySelector('form') as HTMLFormElement | null
  if (form) {
    const select = form.querySelector('select') as HTMLSelectElement | null
    const button = [...form.querySelectorAll('button')].find(b => (b.textContent ?? '') === '标记接上')
    if (select && button) {
      await act(async () => { fireEvent.change(select, { target: { value: (select.options[1] ?? select.options[0])!.value } }) })
      await act(async () => { fireEvent.click(button) })
    }
  }
  void state
  // From here the window has a Shell tab; switching away must not destroy its xterm host.
  const shellTab = await waitFor(() => [...dialog.querySelectorAll('button')].find(b => (b.textContent ?? '') === 'Shell')!, { timeout: 10_000 })
  const mainTab = [...dialog.querySelectorAll('button')].find(b => (b.textContent ?? '') === '管理')!
  await act(async () => { fireEvent.click(shellTab) })
  const screenEl = dialog.querySelector('.term-screen') as HTMLElement | null
  expect(screenEl).toBeTruthy()
  await act(async () => { fireEvent.click(mainTab) })
  // Same node, still attached: not recreated by the switch, and its pane is only hidden.
  expect(dialog.querySelector('.term-screen')).toBe(screenEl)
  expect(screenEl!.closest('.float-pane')!.hasAttribute('hidden')).toBe(true)
})
