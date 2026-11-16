// @vitest-environment jsdom
/** TroyMitchellDefault against the mock boardd: its board cards and tabs, with the modules' views in its style. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeAll, describe, expect, it } from 'vitest'
import { calls } from './frontend-setup.ts'

const wait = { timeout: 4000 }

beforeAll(async () => {
  document.body.innerHTML = '<div id="root"></div>'
  const { MODULE_UIS } = await import('../src/uis.ts')
  const { mountPage } = await import('../frontends/troy-mitchell-default/main.tsx')
  mountPage(MODULE_UIS)
})

const tab = async (label: string) => fireEvent.click(await screen.findByRole('tab', { name: new RegExp(label) }, wait))

describe('TroyMitchellDefault frontend', () => {
  it('shows a card per board: this machine\'s first, a lab\'s under its tab', async () => {
    expect(await screen.findByText('desk-k1', {}, wait)).toBeTruthy()
    await tab('实验室 bsp')
    expect(await screen.findByText('bsp-k1-musecard', {}, wait)).toBeTruthy()
    expect(screen.getByText('bsp-k3-cm1')).toBeTruthy()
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
    await tab('实验室 bsp')
    await waitFor(() => expect(document.querySelector('[data-board=\"bsp-host-b-s6\"]')).toBeTruthy(), wait)
    return document.querySelector('[data-board=\"bsp-host-b-s6\"]') as HTMLElement
  }

  it('offers automatic or manual discovery on an empty board card', async () => {
    const card = await emptyCard()
    fireEvent.click(within(card).getByRole('button', { name: '发现这块板' }))
    const dialog = await screen.findByRole('dialog', {}, wait)
    expect(dialog.textContent).toContain('自动刷机')
    expect(dialog.textContent).toContain('人工刷机')
    fireEvent.click(within(dialog).getByRole('button', { name: /人工刷机/ }))
    await waitFor(() => expect(dialog.textContent).toContain('请保证此时只有一块还没登记的板子处于下载模式'), wait)
    const [usb, port] = [...dialog.querySelectorAll('select')] as HTMLSelectElement[]
    // The board card's host: none of its two ports is guessed; the person picks the port and console.
    expect(usb!.value).toBe('')
    fireEvent.change(usb!, { target: { value: 'host-b\u00001-1.3' } })
    await waitFor(() => expect(port!.value).toBe(''), wait)
    fireEvent.change(port!, { target: { value: 'ttyUSB8' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '登记' }))
    await waitFor(() => expect(calls.filter(c => c.path === 'api/labs/bind').at(-1)?.body).toEqual({ id: 'bsp', host: 'host-b', console: 'ttyUSB8', usb: '1-1.3' }), wait)
  })

  it('starts automatic discovery for the card\'s slot', async () => {
    const card = await emptyCard()
    fireEvent.click(within(card).getByRole('button', { name: '发现这块板' }))
    const dialog = await screen.findByRole('dialog', {}, wait)
    fireEvent.click(within(dialog).getByRole('button', { name: /自动刷机/ }))
    fireEvent.change(within(dialog).getByPlaceholderText(/例如 12,13/), { target: { value: '12,13' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '开始自动发现' }))
    await waitFor(() => expect(calls.filter(c => c.path === 'api/labs/discover').at(-1)?.body).toEqual({ id: 'bsp', slots: ['host-b/s6'], confirmed: true, prefer: '12,13' }), wait)
  })
})
