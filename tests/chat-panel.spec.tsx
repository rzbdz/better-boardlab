// @vitest-environment jsdom
/**
 * The chat window is a floating panel of the page (the same window a debugger gets), drawn from the `chat` module's own
 * page part: a person and the agent working on a board talk there without either leaving the page.
 *
 * A floating view is drawn while a board's page is open, so this spec opens one (as the debugger's spec does). The chat
 * part is the public market's (`BOARDLAB_PUB_MARKET`); a machine without that market skips the spec.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, expect, it as test, vi } from 'vitest'

let mounted = false
/** Set when the chat part is not beside this checkout, so a skip is a stated one rather than a quiet pass. */
const skipChat = !existsSync(join(process.env.BOARDLAB_PUB_MARKET ?? join(process.cwd(), '..', 'boardlab-modules-pub'), 'chat', 'ui.js'))
/** The conversation the mocked boardd keeps: what a person sees after the agent's last words. */
let messages: Array<{ id: number, at: string, by: 'agent' | 'person', holder: string, text: string }> = []
let closed = false
let opening = false
/** The conversation a person opened from the page (`POST /api/chat/open`), when a test does that. */
let openedName: string | null = null
let nextId = 1
const session = () => ({ name: openedName ?? 'release-check', title: '刷机前', openedAt: '2026-12-09T10:00:00.000Z', openedBy: 'user:dana', closed, closedAt: closed ? '2026-12-09T10:05:00.000Z' : null, agent: closed ? null : 'claude:abc', person: 'user:dana', messages })
const sessions = () => openedName || opening ? [{ ...session(), name: openedName ?? 'release-check' }] : []

beforeAll(async () => {
  document.body.innerHTML = '<div id="root"></div>'
  // The page's own mock boardd answers the rest; this spec adds the chat module's endpoints (`fetch` is a vi.fn set by
  // tests/frontend-setup.ts, so calling it runs the whole page's lab).
  const mock = globalThis.fetch as unknown as { getMockImplementation?: () => (input: unknown, init?: unknown) => Promise<Response> }
  const real = (input: unknown, init?: unknown) => mock.getMockImplementation!()(input, init)
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const parsed = new URL(String(input), 'http://localhost/')
    const path = parsed.pathname
    const method = (init?.method ?? 'GET').toUpperCase()
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    const reply = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
    // The module's own reads: one conversation, alive (an agent listening), with what has been said so far.
    if (path === '/api/chat/sessions') return reply({ sessions: sessions(), agents: sessions().length && !closed ? 1 : 0 })
    // A read that holds a moment, as boardd's does: the module asks again at once after each answer, so an answer that
    // came back instantly would spin the page.
    if (path === '/api/chat/wait') { await new Promise(resolve => setTimeout(resolve, 250)); return reply({ session: session(), more: false }) }
    if (path === '/api/chat/next') return reply({ session: session(), more: false })
    if (path === '/api/chat/reply' && method === 'POST') {
      messages.push({ id: nextId++, at: '2026-12-09T10:01:00.000Z', by: 'person', holder: 'user:dana', text: String(body.text) })
      return reply({ id: nextId - 1, at: '2026-12-09T10:01:00.000Z', by: 'person', holder: 'user:dana', text: body.text })
    }
    if (path === '/api/chat/close' && method === 'POST') { closed = true; return reply(session()) }
    // A person starting a conversation from the page: the window appears for it (a page draws no window before one exists).
    if (path === '/api/chat/open' && method === 'POST') { openedName = String(body.name); return reply(session()) }
    return real(input, init)
  }) as unknown as typeof fetch
  // The conversation is the page's own part of boardd's state (the module files it under its id): the mock state carries
  // it, so the page draws the window and the module never has to open a conversation for itself.

  const { PUB_MARKET } = await import('./public-market.ts')
  const file = join(PUB_MARKET, 'chat', 'ui.js')
  if (!existsSync(file)) return
  const loaded = await import(/* @vite-ignore */ file) as { ui?: unknown, default?: unknown }
  const ui = loaded.ui ?? loaded.default
  if (!ui) return
  const { MODULE_UIS } = await import('../src/uis.ts')
  const setup = await import('./frontend-setup.ts') as unknown as { state: { modules: Array<{ id: string, title: string }>, chat?: unknown } }
  setup.state.modules.push({ id: 'chat', title: '和 agent 对话' })
  // No conversation yet: the window appears when a person starts one (an empty page draws nothing for this module).
  setup.state.chat = { sessions: [], agents: 0 }
  const { mountPage } = await import('../frontends/modern/main.tsx')
  mountPage([...MODULE_UIS, ui] as never, { loadMarket: false })
  mounted = true
  // A floating view shows only while a board's page is open (the same rule as the debugger's window).
  const board = (setup.state as unknown as { boards?: Array<{ name: string }> }).boards?.[0]?.name ?? 'board-1'
  location.hash = `#/board/${encodeURIComponent(board)}`
  window.dispatchEvent(new HashChangeEvent('hashchange'))
}, 60_000)

/** The white plug button that opens the window over the page (its label is the conversation's title, or the module's). */
const plug = () => waitFor(() => {
  const button = screen.getAllByRole('button').find(item => (item.getAttribute('aria-label') ?? '').startsWith('打开'))
  if (!button) throw new Error('no plug button yet')
  return button
}, { timeout: 20_000 })

test('a conversation started in the page opens as a floating window over a board\'s page, and says who is listening', async () => {
  // The chat part is the public market's; a machine without that market skips (see beforeAll).
  if (!mounted) return expect(skipChat).toBe(true)
  // The window is a floating view: one plug button over the page, the same shape a debugger's takes.
  const button = await plug()
  expect(button.className).toContain('float-btn')
  await act(async () => { fireEvent.click(button) })
  const dialog = await waitFor(() => screen.getByRole('dialog'), { timeout: 10_000 })
  // No conversation yet: the window is where a person starts one, the same thing the agent's opener says.
  const form = await waitFor(() => dialog.querySelector('form') as HTMLFormElement, { timeout: 10_000 })
  expect([...form.querySelectorAll('button')].some(item => (item.textContent ?? '') === '开始')).toBe(true)
  const input = form.querySelector('input') as HTMLInputElement
  await act(async () => { fireEvent.change(input, { target: { value: 'release-check' } }) })
  await act(async () => { await fireEvent.submit(form) })
  // The window is the conversation now (its title the conversation's), with the agent listening.
  await waitFor(() => expect(within(dialog).getAllByText(/claude:abc 在听/).length).toBeGreaterThan(0), { timeout: 10_000 })
  expect(dialog.getAttribute('aria-label')).toContain('刷机前')
  expect(dialog.querySelector('form')).toBeTruthy()
  // The window closes to its × (hidden, still mounted), as the debugger's does.
  await act(async () => { fireEvent.click([...dialog.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '关闭')!) })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 5000 })
  expect(dialog.hasAttribute('hidden')).toBe(true)
})

test('a Markdown answer is drawn as rich text, and saying something reaches the agent', async () => {
  if (!mounted) return expect(skipChat).toBe(true)
  messages = [{ id: nextId++, at: '2026-12-09T10:02:00.000Z', by: 'agent', holder: 'claude:abc', text: '看 `pc` 和 **mcause**\n```\nboardlab jtag regs k3\n```\n<script>alert(1)</script>' }]
  // The conversation is still open (only the window was closed): the plug opens it again.
  const button = await plug()
  await act(async () => { fireEvent.click(button) })
  const dialog = await waitFor(() => screen.getByRole('dialog'), { timeout: 10_000 })
  await waitFor(() => expect(within(dialog).getByText('boardlab jtag regs k3')).toBeTruthy(), { timeout: 10_000 })
  expect(within(dialog).getByText('pc').tagName).toBe('CODE')
  expect(within(dialog).getByText('mcause').tagName).toBe('B')
  // The tag an agent wrote is text a person reads, never markup: it is on the page, and no script was made of it.
  expect(dialog.textContent).toContain('<script>alert(1)</script>')
  expect(dialog.querySelector('script')).toBeNull()
  const input = dialog.querySelector('form input') as HTMLInputElement
  await act(async () => { fireEvent.change(input, { target: { value: '先别复位' } }) })
  await act(async () => { await fireEvent.submit(dialog.querySelector('form')!) })
  await waitFor(() => expect(messages.some(message => message.text === '先别复位' && message.by === 'person')).toBe(true), { timeout: 10_000 })
})
