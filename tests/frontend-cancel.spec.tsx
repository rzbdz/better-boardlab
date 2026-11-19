// @vitest-environment jsdom
/**
 * Stopping long work from both frontends: a module's `job` gets a signal its 取消 button aborts (the contract's
 * signal is alive), and a board boardd is busy with shows one stop button whenever its busy entry is cancellable.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { job, type View } from '../src/ui/contract.ts'
import { calls, state } from './frontend-setup.ts'

vi.mock('../src/ui/console.tsx', () => ({ SerialConsole: () => null, reconnectConsole: () => {}, clearConsole: vi.fn(), STATUS_TEXT: { connecting: '连接中', live: '实时', closed: '已断开，重连中', retry: '重连中' } }))

const wait = { timeout: 4000 }
afterEach(() => cleanup())

/** A module view with one long job that runs until its signal aborts. */
function waitingJob() {
  const seen: { signal: AbortSignal | null } = { signal: null }
  const view: View = {
    id: 'long', slot: 'settings', title: '长任务',
    body: [{ kind: 'actions', actions: [job('run', '开始', (_input, sink, signal) => new Promise((_resolve, reject) => {
      seen.signal = signal
      sink.line('working')
      signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true })
    }))] }],
  }
  return { view, seen }
}

describe('a module job can be cancelled', () => {
  it('in Modern: 取消 aborts the signal the job was started with', async () => {
    const { ViewPanel } = await import('../frontends/modern/render.tsx')
    const { UIProvider } = await import('../frontends/modern/kit.tsx')
    const { view, seen } = waitingJob()
    render(createElement(UIProvider, null, createElement(ViewPanel, { view })))
    fireEvent.click(await screen.findByRole('button', { name: /开始/ }, wait))
    await waitFor(() => expect(seen.signal).not.toBeNull(), wait)
    expect(seen.signal!.aborted).toBe(false)
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /取消/ }, wait)) })
    expect(seen.signal!.aborted).toBe(true)
    await waitFor(() => expect(screen.queryByRole('button', { name: /取消/ })).toBeNull(), wait)
  })

  it('in TroyMitchellDefault: 取消 aborts the signal the job was started with', async () => {
    const { ViewPanel } = await import('../frontends/troy-mitchell-default/render.tsx')
    const { view, seen } = waitingJob()
    const said: string[] = []
    const onRun = async (label: string, fn: () => Promise<unknown>) => { said.push(String(await fn().catch((error: Error) => `失败：${error.message}`))) }
    render(createElement(ViewPanel, { view, onRun, onPrompt: () => {} }))
    fireEvent.click(await screen.findByRole('button', { name: '开始' }, wait))
    await waitFor(() => expect(seen.signal).not.toBeNull(), wait)
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: '取消' }, wait)) })
    expect(seen.signal!.aborted).toBe(true)
    await waitFor(() => expect(said).toEqual(['已取消']), wait)
  })
})

describe('a busy board has a stop button when what runs can be stopped', () => {
  it('in TroyMitchellDefault: shows 停止 on the card and asks boardd to cancel', async () => {
    const { BoardsTab } = await import('../frontends/troy-mitchell-default/views/boards.tsx')
    const flash = state.boards.find(board => board.name === 'bsp-k1-flash')!
    const run = async (_label: string, fn: () => Promise<unknown>) => { await fn() }
    // A boardd with only a lab opens on that lab's boards.
    const page = { ...state, boards: state.boards.filter(board => board.lab), slots: [], scan: null, ha: null } as never
    const drawn = render(createElement(BoardsTab, { state: page, busy: false, onPrompt: () => {}, onRun: run, onConsole: () => {}, onTab: () => {} }))
    const card = await waitFor(() => { const el = document.querySelector('[data-board="bsp-k1-flash"]'); expect(el).toBeTruthy(); return el as HTMLElement }, wait)
    expect(card.textContent).toContain('刷机中：flash rootfs')
    calls.length = 0
    fireEvent.click(within(card).getByRole('button', { name: '停止' }))
    await waitFor(() => expect(calls.some(call => call.path === 'api/cancel' && (call.body as { target?: string }).target === 'bsp-k1-flash')).toBe(true), wait)
    // What cannot be stopped halfway has no button.
    drawn.unmount()
    flash.busy = { ...flash.busy!, cancellable: false }
    try {
      render(createElement(BoardsTab, { state: page, busy: false, onPrompt: () => {}, onRun: run, onConsole: () => {}, onTab: () => {} }))
      const again = await waitFor(() => { const el = document.querySelector('[data-board="bsp-k1-flash"]'); expect(el).toBeTruthy(); return el as HTMLElement }, wait)
      expect(within(again).queryByRole('button', { name: '停止' })).toBeNull()
    } finally { flash.busy = { ...flash.busy!, cancellable: true } }
  })

  it('in Modern: a cancellable busy entry of any kind offers 取消 to its holder, and none otherwise', async () => {
    const { canStop } = await import('../frontends/modern/views/board.tsx')
    const { model } = await import('../frontends/modern/kit.tsx')
    const flash = state.boards.find(board => board.name === 'bsp-k1-flash')!
    const as = (busy: typeof flash.busy, lease = flash.lease, you = flash.lease!.holder) => { const board = { ...flash, busy, lease }; return canStop(board, model(board, you)) }
    for (const kind of ['boot', 'reset', 'fastboot', 'refresh', 'discover', 'install']) expect(as({ ...flash.busy!, kind, cancellable: true })).toBe(true)
    expect(as({ ...flash.busy!, cancellable: false })).toBe(false)
    expect(as({ ...flash.busy!, cancellable: true }, flash.lease, 'user:someone-else')).toBe(false)
    expect(as({ ...flash.busy!, cancellable: true }, null, 'user:someone-else')).toBe(true)
    expect(as(null)).toBe(false)
  })
})
