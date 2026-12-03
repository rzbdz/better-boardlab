// @vitest-environment jsdom
/** TroyMitchellDefault against the mock boardd: its board cards and tabs, with the modules' views in its style. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeAll, describe, expect, it } from 'vitest'
import { calls, FakeEventSource, state } from './frontend-setup.ts'

const wait = { timeout: 4000 }

beforeAll(async () => {
  document.body.innerHTML = '<div id="root"></div>'
  const { MODULE_UIS } = await import('../src/uis.ts')
  // The tabs the market brings are the market's own page parts, as a machine loads them (see public-market.ts).
  const { marketModuleUis } = await import('./public-market.ts')
  const fromMarket = await marketModuleUis()
  const { mountPage } = await import('../frontends/troy-mitchell-default/main.tsx')
  mountPage([...MODULE_UIS, ...fromMarket])
})

const tab = async (label: string) => fireEvent.click(await screen.findByRole('tab', { name: new RegExp(label) }, wait))

describe('TroyMitchellDefault frontend', () => {
  it('shows a card per board: this machine\'s first, a lab\'s under its tab', async () => {
    expect(await screen.findByText('desk-k1', {}, wait)).toBeTruthy()
    await tab('实验室 boardctrl')
    expect(await screen.findByText('boardctrl-k1-musecard', {}, wait)).toBeTruthy()
    expect(screen.getByText('boardctrl-k1-cm1')).toBeTruthy()
  })

  it('draws the modules\' settings from their views, and offers the other frontend', async () => {
    await tab('设置')
    expect(await screen.findByText('Home Assistant', {}, wait)).toBeTruthy()
    expect(await screen.findByText('自定义槽位', {}, wait)).toBeTruthy()
    expect(await screen.findByText('Modern', {}, wait)).toBeTruthy()
  })

  it('draws the local module\'s scan and its result', async () => {
    await tab('扫描')
    expect(await screen.findByText('扫描本机槽位', {}, wait)).toBeTruthy()
    expect(await screen.findByText('最近一次扫描', {}, wait)).toBeTruthy()
  })

  const emptyCard = async () => {
    await tab('板子')
    await tab('实验室 boardctrl')
    await waitFor(() => expect(document.querySelector('[data-board=\"boardctrl-host-b-s6\"]')).toBeTruthy(), wait)
    return document.querySelector('[data-board=\"boardctrl-host-b-s6\"]') as HTMLElement
  }

  it('offers automatic or manual discovery on an empty board card', async () => {
    const card = await emptyCard()
    fireEvent.click(within(card).getByRole('button', { name: '发现这块板' }))
    const dialog = await screen.findByRole('dialog', {}, wait)
    expect(dialog.textContent).toContain('自动刷机')
    expect(dialog.textContent).toContain('人工刷机')
    fireEvent.click(within(dialog).getByRole('button', { name: /人工刷机/ }))
    // The method's own form replaces the list: a fresh dialog.
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('请保证此时只有一块还没登记的板子处于下载模式'), wait)
    const form = screen.getByRole('dialog')
    const [usb, port] = [...form.querySelectorAll('select')] as HTMLSelectElement[]
    // The board card's host: none of its two ports is guessed; the person picks the port and console.
    expect(usb!.value).toBe('')
    fireEvent.change(usb!, { target: { value: '1-1.3' } })
    await waitFor(() => expect(port!.value).toBe(''), wait)
    fireEvent.change(port!, { target: { value: 'ttyUSB8' } })
    fireEvent.click(within(form).getByRole('button', { name: '开始' }))
    await waitFor(() => expect(calls.filter(c => c.path === 'api/labs/discover').at(-1)?.body).toEqual({
      id: 'boardctrl', confirmed: true, method: 'bind', host: 'host-b', slot: 'host-b/s6', values: { usb: '1-1.3', console: 'ttyUSB8', soc: 'k3' } }), wait)
  })

  it('names every action in the history the way its record does, never a raw kind', async () => {
    const { actionTitle } = await import('../src/ui/format.ts')
    await tab('历史')
    // The record's own title is what a page shows; a record from a module is named by the module that wrote it, and a
    // page carries no table of another layer's words.
    expect(await screen.findByText(actionTitle({ kind: 'reset', title: '复位' }), {}, wait)).toBeTruthy()
    expect(actionTitle({ kind: 'ha-test', title: '验证 HA' })).toBe('验证 HA')
    expect(actionTitle({ kind: 'ha-test' })).toBe('ha-test')
    expect(actionTitle({ kind: 'reset', title: '复位' })).toBe('复位')
    // Troy re-exports this frontend's own function rather than keeping a copy that drifts.
    const kit = await import('../frontends/troy-mitchell-default/kit.tsx')
    expect(kit.actionTitle).toBe(actionTitle)
  })

  it('starts automatic discovery for the card\'s slot', async () => {
    const card = await emptyCard()
    fireEvent.click(within(card).getByRole('button', { name: '发现这块板' }))
    const dialog = await screen.findByRole('dialog', {}, wait)
    fireEvent.click(within(dialog).getByRole('button', { name: /自动刷机/ }))
    await waitFor(() => expect(screen.getByRole('dialog').querySelector('input[placeholder*="12,13"]')).toBeTruthy(), wait)
    const form = screen.getByRole('dialog')
    fireEvent.change(within(form).getByPlaceholderText(/例如 12,13/), { target: { value: '12,13' } })
    fireEvent.click(within(form).getByRole('button', { name: '开始' }))
    await waitFor(() => expect(calls.filter(c => c.path === 'api/labs/discover').at(-1)?.body).toEqual({
      id: 'boardctrl', confirmed: true, method: 'probe', host: 'host-b', slot: 'host-b/s6', values: { prefer: '12,13' } }), wait)
  })
})

describe('TroyMitchellDefault health', () => {
  it('warns that boardd restored its database from a copy until a person says they saw it', async () => {
    const { FakeEventSource, state } = await import('./frontend-setup.ts')
    state.restored = { at: '2026-11-19T03:00:00.000Z', backup: '/state/backups/boards-2026-11-18T21-00-00-000Z.sqlite', aside: '/state/boards.sqlite.corrupt-2026-11-19T03-00-00-000Z', reason: 'database disk image is malformed' }
    const source = await waitFor(() => { const found = FakeEventSource.instances.filter(item => /(^|\/)api\/events(\?|$)/.test(item.url)).at(-1); if (!found) throw new Error('no stream'); return found }, wait)
    source.opened()
    source.emit('changed', { board: null })
    const alert = await screen.findByTestId('db-restored', {}, wait)
    expect(alert.textContent).toContain('从备份恢复过')
    fireEvent.click(within(alert).getByRole('button', { name: '知道了' }))
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.path === 'api/database/acknowledge')).toBe(true), wait)
    await waitFor(() => expect(screen.queryByTestId('db-restored')).toBeNull(), wait)
  })
})

describe('TroyMitchellDefault console', () => {
  it('says on the card how the last run ended when it failed', async () => {
    const pico = state.boards.find(b => b.name === 'boardctrl-k1-pico')!
    pico.run = { ...{ id: 'run-a1b2c3d4', boards: ['boardctrl-k1-pico'], kind: 'flash', label: '刷机中', by: 'user:alice', since: '2026-11-10T09:00:00.000Z', line: 'flash rootfs', status: 'interrupted' as const, message: 'boardd 在它运行时重启了，没能跟到它结束', endedAt: '2026-11-10T09:20:00.000Z' }, status: 'failed' as const, message: 'fastboot: no device' }
    FakeEventSource.instances.filter(item => /(^|\/)api\/events(\?|$)/.test(item.url)).at(-1)!.emit('changed', { board: pico.name })
    await tab('板子')
    await tab('实验室 boardctrl')
    await waitFor(() => expect(document.querySelector('[data-board="boardctrl-k1-pico"] .last-run')?.textContent).toMatch(/^刷机失败了：fastboot: no device · \d\d-\d\d \d\d:\d\d:\d\d$/), wait)
    expect(document.querySelector('[data-board="boardctrl-k1-pico"] .last-run')!.className).toContain('warn')
    pico.run = null
    FakeEventSource.instances.filter(item => /(^|\/)api\/events(\?|$)/.test(item.url)).at(-1)!.emit('changed', { board: pico.name })
    await waitFor(() => expect(document.querySelector('[data-board="boardctrl-k1-pico"] .last-run')).toBeNull(), wait)
  })

  it('says why the console dropped in its status, and that boardd restarted', async () => {
    const { FakeEventSource } = await import('./frontend-setup.ts')
    const streamsOf = () => FakeEventSource.instances.filter(item => item.url.startsWith('api/console?raw=1&board=boardctrl-k1-musecard'))
    await tab('板子')
    await tab('实验室 boardctrl')
    const card = await waitFor(() => { const el = document.querySelector('[data-board="boardctrl-k1-musecard"]'); if (!el) throw new Error('no card'); return el as HTMLElement }, wait)
    fireEvent.click(card)
    const status = await screen.findByTestId('console-status', {}, wait)
    const stream = streamsOf().at(-1)!
    stream.emit('hello', { boot: 'b1' })
    stream.emit('history', ['root@k1:~# '])
    await waitFor(() => expect(status.textContent).toContain('实时'), wait)
    stream.emit('closed', 'adapter unplugged')
    await waitFor(() => expect(status.textContent).toContain('串口断开：adapter unplugged，重连中'), wait)
    await waitFor(() => expect(streamsOf().at(-1)).not.toBe(stream), wait)
    streamsOf().at(-1)!.emit('restart', { reason: '服务重启' })
    await waitFor(() => expect(status.textContent).toContain('服务重启，重连中'), wait)
  })

  it('switches the console to another board from its title, by click or keys', async () => {
    const consoleTitle = () => document.querySelector('.console .board-switch h3')?.textContent
    await waitFor(() => expect(consoleTitle()).toBe('boardctrl-k1-musecard'), wait)
    const name = document.querySelector('.console .board-switch [role=button]') as HTMLElement
    const list = () => document.querySelector('.console [role=listbox]') as HTMLElement | null
    fireEvent.click(name)
    await waitFor(() => expect(list()).toBeTruthy(), wait)
    // Only boards with a console, the one shown marked, each with where it is and who has it.
    const options = within(list()!).getAllByRole('option')
    expect(options.filter(o => o.getAttribute('aria-selected') === 'true').map(o => o.querySelector('b')!.textContent)).toEqual(['boardctrl-k1-musecard'])
    const cm1 = options.find(o => o.querySelector('b')!.textContent === 'boardctrl-k1-cm1')!
    expect(cm1.textContent).toContain('实验室 boardctrl')
    fireEvent.keyDown(list()!, { key: 'Escape' })
    await waitFor(() => expect(list()).toBeNull(), wait)
    expect(document.activeElement).toBe(name)
    fireEvent.keyDown(name, { key: 'Enter' })
    await waitFor(() => expect(list()).toBeTruthy(), wait)
    fireEvent.click(within(list()!).getAllByRole('option').find(o => o.querySelector('b')!.textContent === 'boardctrl-k1-cm1')!)
    await waitFor(() => expect(consoleTitle()).toBe('boardctrl-k1-cm1'), wait)
    expect(list()).toBeNull()
    const { FakeEventSource } = await import('./frontend-setup.ts')
    await waitFor(() => expect(FakeEventSource.instances.some(item => item.url.startsWith('api/console?raw=1&board=boardctrl-k1-cm1'))).toBe(true), wait)
  })

})

describe('TroyMitchellDefault tabs and asks', () => {
  const shown = () => document.querySelector('.console .board-switch h3')?.textContent ?? null
  const consoleOf = async (name: string) => {
    await tab('板子')
    await waitFor(() => expect(document.querySelector(`[data-board="${name}"]`)).toBeTruthy(), wait)
    fireEvent.click(document.querySelector(`[data-board="${name}"]`) as HTMLElement)
    await waitFor(() => expect(shown()).toBe(name), wait)
  }

  it('returns from another tab to the board it last had open, and to the overview on the next press', async () => {
    localStorage.removeItem('boardlab.troy.board')
    await consoleOf('boardctrl-k1-musecard')
    await tab('历史')
    fireEvent.click(await screen.findByRole('tab', { name: '板子' }, wait))
    await waitFor(() => expect(shown()).toBe('boardctrl-k1-musecard'), wait)
    // The board's page here is the console; pressing 板子 again goes back to the cards.
    fireEvent.click(await screen.findByRole('tab', { name: '板子' }, wait))
    await waitFor(() => expect(document.querySelector('.console')).toBeNull(), wait)
    fireEvent.click(await screen.findByRole('tab', { name: '板子' }, wait))
    await waitFor(() => expect(shown()).toBe('boardctrl-k1-musecard'), wait)
    fireEvent.click(await screen.findByRole('tab', { name: '板子' }, wait))
    await waitFor(() => expect(document.querySelector('.console')).toBeNull(), wait)
  })

  it('answers an agent\'s ask in the panel, without a trip to its page', async () => {
    const panel = await waitFor(() => {
      const el = document.querySelector('.attention-panel[aria-label="人工请求"]')
      if (!el) throw new Error('no ask panel')
      return el as HTMLElement
    }, wait)
    expect(panel.textContent).toContain('把测试板接到端口 2')
    fireEvent.click(within(panel).getByRole('button', { name: '我做好了' }))
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.path === 'api/human/resolve' && (c.body as { id: number }).id === 7)).toBe(true), wait)
    await waitFor(() => expect(document.querySelector('.attention-panel[aria-label="人工请求"]')).toBeNull(), wait)
  })
})
