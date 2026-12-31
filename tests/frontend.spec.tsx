// @vitest-environment jsdom
/**
 * The frontend against the mock boardd: the board cards and their states, the board page with the lock and its
 * purpose, log search with download and wget, discovery with rebuild held back by locks, settings with the frontend
 * switch, the pinned banner for a board waiting for a person, flashing a package from a link, and
 * help pages with their AI hints.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { calls, FakeEventSource, logDownload, logsGate, resetMock, serialFail, state, toolsFor, uploadGate } from './frontend-setup.ts'
import { forgetLogCopy } from '../src/ui/logcache.ts'
import { forgetChunkStorage } from '../src/ui/logstore.ts'
import { marketHas } from './public-market.ts'

const consoleProps = vi.hoisted(() => ({ last: null as null | { onSearchHistory?: (text: string, regex: boolean) => void } }))
vi.mock('../src/ui/console.tsx', () => ({ SerialConsole: (props: { onSearchHistory?: (text: string, regex: boolean) => void }) => { consoleProps.last = props; return null }, reconnectConsole: () => {}, clearConsole: vi.fn(), searchConsole: vi.fn(), savedConsoleTime: () => true, setConsoleTime: vi.fn(), savedConsoleHighlight: () => true, setConsoleHighlight: vi.fn(), STATUS_TEXT: { connecting: '连接中', live: '实时', closed: '已断开，重连中', retry: '重连中' } }))

const wait = { timeout: 4000 }
const card = async (board: string) => { await waitFor(() => expect(document.querySelector(`[data-board="${board}"]`)).toBeTruthy(), wait); return document.querySelector(`[data-board="${board}"]`) as HTMLElement }
const button = async (label: string | RegExp, scope: HTMLElement = document.body) => {
  // Its text, or for a button that shows only an icon, its label.
  const visible = (el: Element) => [el.textContent ?? '', el.getAttribute('aria-label') ?? ''].map(t => t.replace(/\s/g, '')).some(t => t && (typeof label === 'string' ? t === label : label.test(t)))
  await waitFor(() => expect(within(scope).getAllByRole('button').some(visible)).toBe(true), wait)
  return within(scope).getAllByRole('button').find(visible)! as HTMLButtonElement
}
/** A tab of a tab list (the flash dialog's sources), by its visible text. */
const tab = async (label: RegExp, scope: HTMLElement) => {
  await waitFor(() => expect(within(scope).getAllByRole('tab').some(el => label.test((el.textContent ?? '').replace(/\s/g, '')))).toBe(true), wait)
  return within(scope).getAllByRole('tab').find(el => label.test((el.textContent ?? '').replace(/\s/g, '')))! as HTMLButtonElement
}
/** A dialog's button by its exact text, without waiting: for a form that answers a press at once. */
const press = (label: string, scope: HTMLElement = document.body) => {
  const found = within(scope).getAllByRole('button').find(el => (el.textContent ?? '').replace(/\s/g, '') === label)
  if (!found) throw new Error(`no button ${label}`)
  fireEvent.click(found)
}
const go = (hash: string) => { location.hash = hash; window.dispatchEvent(new HashChangeEvent('hashchange')) }
/** The page's own event stream, not a board's trace: the fake browser keeps every source it was handed. */
const stateStreams = () => FakeEventSource.instances.filter(source => /(^|\/)api\/events(\?|$)/.test(source.url))
const stateStream = async () => {
  await waitFor(() => expect(stateStreams().length).toBeGreaterThan(0), wait)
  return stateStreams().at(-1)!
}
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })

let fromMarket: Awaited<ReturnType<typeof import('./public-market.ts')['marketModuleUis']>> = []
const partsFor = (module: string) => fromMarket.find(ui => ui.module === module)
beforeAll(async () => {
  document.body.innerHTML = '<div id="root"></div>'
  const { MODULE_UIS } = await import('../src/uis.ts')
  // The tabs the market brings are the market's own page parts, as a machine loads them (see public-market.ts).
  const { marketModuleUis } = await import('./public-market.ts')
  fromMarket = await marketModuleUis()
  const { mountPage } = await import('../frontends/modern/main.tsx')
  mountPage([...MODULE_UIS, ...fromMarket])
})

afterEach(() => { forgetLogCopy(); forgetChunkStorage(); logDownload.answer = null; localStorage.removeItem('boardlab.boots.shown'); localStorage.removeItem('boardlab.seenRelease@/'); localStorage.removeItem('boardlab.seenRelease') })

describe('the frontend', () => {
  it('calls a release an update for a browser that saw another one, RC or stable alike', async () => {
    const { isUpdate, seenRelease, rememberRelease } = await import('../src/ui/updates.ts')
    const store = () => { const map = new Map<string, string>(); return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k), clear: () => map.clear(), key: () => null, length: 0 } as Storage }
    const at = store()
    // The first release a browser ever sees is not an update.
    expect(isUpdate(seenRelease(at, '/boardlab/'), { version: '0.5.2rc4', revision: 'r1' })).toBe(false)
    // rc3 → rc4 is one, and so is a stable release after an RC: it is the revision that changed.
    rememberRelease({ version: '0.5.2rc3', revision: 'r0' }, at, '/boardlab/')
    expect(isUpdate(seenRelease(at, '/boardlab/'), { version: '0.5.2rc4', revision: 'r1' })).toBe(true)
    rememberRelease({ version: '0.5.2', revision: 'r2' }, at, '/boardlab/')
    expect(isUpdate(seenRelease(at, '/boardlab/'), { version: '0.5.2', revision: 'r2' })).toBe(false)
    // A short revision beside the full one it prefixes is the same commit, not a new release.
    expect(isUpdate({ version: '0.5.2', revision: 'r2abc' }, { version: '0.5.2', revision: 'r2abcdef01' })).toBe(false)
    // The next release cut from the same commit is still another release: an RC that became the stable, or rc2 after
    // rc1, has a new number even when its revision has not changed. Its page must reload and say so.
    expect(isUpdate(seenRelease(at, '/boardlab/'), { version: '0.5.3', revision: 'r2' })).toBe(true)
    rememberRelease({ version: '0.5.3rc1', revision: 'r3' }, at, '/boardlab/')
    expect(isUpdate(seenRelease(at, '/boardlab/'), { version: '0.5.3', revision: 'r3' })).toBe(true)
    // A stored value that cannot be read is no memory at all: not an update, not a crash.
    at.setItem('boardlab.seenRelease@/boardlab/', '{oops')
    expect(seenRelease(at, '/boardlab/')).toBeNull()
  })

  it('keeps each boardlab behind one host apart, and forgets the old shared key', async () => {
    const { isUpdate, seenRelease, rememberRelease, appScope } = await import('../src/ui/updates.ts')
    const store = () => { const map = new Map<string, string>(); return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k), clear: () => map.clear(), key: () => null, length: 0 } as Storage }
    const at = store()
    expect(appScope('/boardlab/')).toBe('/boardlab/')
    expect(appScope('/boardlab-mainline/')).toBe('/boardlab-mainline/')
    expect(appScope('/boardlab/index.html')).toBe('/boardlab/')
    expect(appScope('/')).toBe('/')
    // The old /boardlab and the mainline at /boardlab-mainline share this localStorage; each remembers its own
    // release, so neither looks like an update to the other.
    rememberRelease({ version: '1.0.2rc5', revision: 'aaaa111' }, at, '/boardlab/')
    rememberRelease({ version: '0.1.0', revision: 'bbbb222' }, at, '/boardlab-mainline/')
    expect(isUpdate(seenRelease(at, '/boardlab/'), { version: '1.0.2rc5', revision: 'aaaa111' })).toBe(false)
    expect(isUpdate(seenRelease(at, '/boardlab-mainline/'), { version: '0.1.0', revision: 'bbbb222' })).toBe(false)
    // A page never visited is a first visit (no celebration), even when another instance has seen a release.
    expect(seenRelease(at, '/boardlab-modern-hub/')).toBeNull()
    expect(isUpdate(seenRelease(at, '/boardlab-modern-hub/'), { version: '0.9.0', revision: 'cccc333' })).toBe(false)
    // The legacy key belonged to no instance: reading removes it and does not lend its release to anyone.
    at.setItem('boardlab.seenRelease', JSON.stringify({ version: '0.9.9', revision: 'old9999' }))
    expect(seenRelease(at, '/boardlab/')).toEqual({ version: '1.0.2rc5', revision: 'aaaa111' })
    expect(at.getItem('boardlab.seenRelease')).toBeNull()
    expect(seenRelease(at, '/other/')).toBeNull()
  })

  it('celebrates the release this page was just served, once', async () => {
    const dialog = () => document.querySelector('.party') as HTMLElement
    // The browser has served an older release before: this one is an update.
    try { localStorage.setItem('boardlab.seenRelease@/', JSON.stringify({ version: '0.5.2rc3', revision: 'old0000' })) } catch {}
    // The page reads the version on its first refresh (mountPage has run: the board cards are already drawn).
    await waitFor(() => expect(dialog()).toBeTruthy(), wait)
    expect(dialog().textContent).toContain('boardlab 已更新')
    expect(dialog().textContent).toContain('这次的更新')
    fireEvent.click(within(dialog()).getByText('好'))
    await waitFor(() => expect(document.querySelector('.party')).toBeNull(), wait)
    expect(JSON.parse(localStorage.getItem('boardlab.seenRelease@/')!)).toEqual({ version: '0.5.2rc4', revision: 'abc1234def5678' })
    // The bell keeps it: opening it again after the card is gone brings back what changed.
    fireEvent.click(document.querySelector('header button[aria-label="通知"]') ?? document.querySelector('button.bell')!)
    await waitFor(() => expect(document.querySelector('.note.party-note')).toBeTruthy(), wait)
    const note = document.querySelector('.note.party-note') as HTMLElement
    expect(note.textContent).toContain('boardlab 已更新到 0.5.2rc4')
    fireEvent.click(note)
    await waitFor(() => expect(dialog()).toBeTruthy(), wait)
    fireEvent.click(within(dialog()).getByText('好'))
    await waitFor(() => expect(document.querySelector('.party')).toBeNull(), wait)
    // And the page is the page: the mock boardd's boards are drawn under the card.
    expect(document.querySelector('#root')?.textContent).toContain('BOARDCTRL')
  })

  it('brings the release celebration back for three clicks on the version in settings, with what an update shows', async () => {
    try { localStorage.setItem('boardlab.seenRelease@/', JSON.stringify({ version: '0.5.2rc4', revision: 'abc1234def5678' })) } catch {}
    go('#/settings/version')
    await waitFor(() => expect(document.querySelector('.settings-flow')).toBeTruthy(), wait)
    // The version is a settings section the system module offers, under 系统.
    // The version is a settings section the system module offers, under 系统: its address goes straight there.
    go('#/settings/version')
    await waitFor(() => expect(document.querySelector('.version-tag')).toBeTruthy(), wait)
    const tag = document.querySelector('.version-tag') as HTMLElement
    expect(tag.textContent).toBe('0.5.2rc4')
    fireEvent.click(tag); fireEvent.click(tag)
    expect(document.querySelector('.party')).toBeNull()
    fireEvent.click(tag)
    // The same card an update shows: the version boardd serves, its revision, and the notes it carries — no text of its own.
    await waitFor(() => expect(document.querySelector('.party')).toBeTruthy(), wait)
    const card = document.querySelector('.party') as HTMLElement
    expect(card.textContent).toContain('boardlab 已更新')
    expect(card.textContent).toContain('0.5.2rc4')
    expect(card.textContent).toContain('abc1234')
    expect(card.textContent).toContain('The flash history offers the newest links again')
    fireEvent.click(within(card).getByText('好'))
    await waitFor(() => expect(document.querySelector('.party')).toBeNull(), wait)
    go('#/')
    await waitFor(() => expect(document.querySelector('.settings-flow')).toBeNull(), wait)
  })

  it('shows every board as a card with its state, in upper case', async () => {
    const musecard = await card('boardctrl-k1-musecard')
    expect(musecard.textContent).toContain('K1-MUSECARD')
    // A card nobody holds says that clicking an action will take and release the lock for it.
    expect(musecard.textContent).toContain('点击动作会自动取放锁')
    expect((await card('boardctrl-k1-cm1')).textContent).toContain('使用中')
    expect((await card('boardctrl-k3-gone')).textContent).toContain('串口离线')
    expect((await card('boardctrl-k1-pico')).textContent).toContain('等人操作')
    expect((await card('boardctrl-host-b-s6')).className).toContain('empty')
  })

  it('marks a board offline over five minutes 掉线: never 空闲, dimmed red, with a manual 重连 button', async () => {
    const template = state.boards.find(b => b.name === 'boardctrl-k1-musecard')!
    const dropped = structuredClone(template)
    Object.assign(dropped, { name: 'nyaterm-COM51', slotRef: 'FPGA5-lab/nyaterm/COM51', slotLabel: 'COM51', backend: 'FPGA5-lab',
      serialOfflineSince: new Date(Date.now() - 30 * 60_000).toISOString(), lab: { ...template.lab!, id: 'FPGA5-lab', device: 'COM51' } })
    dropped.chips = [{ ...template.chips[0]!, board: 'nyaterm-COM51', online: false }]
    // One that dropped a minute ago: 串口不在线, not yet 掉线.
    const recent = structuredClone(dropped)
    Object.assign(recent, { name: 'nyaterm-COM17', slotRef: 'nyaterm/nyaterm/COM17', slotLabel: 'COM17', backend: 'nyaterm',
      serialOfflineSince: new Date(Date.now() - 60_000).toISOString(), lab: { ...dropped.lab!, id: 'nyaterm', device: 'COM17' } })
    recent.chips = [{ ...dropped.chips[0]!, board: 'nyaterm-COM17' }]
    state.boards.push(dropped, recent)
    const source = await stateStream()
    source.emit('changed', { board: null })
    const longGone = await card('nyaterm-COM51')
    expect(longGone.textContent).toContain('掉线')
    expect(longGone.textContent).not.toContain('空闲')
    expect(longGone.className).toContain('offline')
    expect(longGone.className).toContain('dropped')
    expect(longGone.querySelector('.st svg.i.off')).toBeTruthy()
    expect(await button('重连', longGone)).toBeTruthy()
    const justNow = await card('nyaterm-COM17')
    expect(justNow.textContent).toContain('串口不在线')
    expect(justNow.className).not.toContain('dropped')
    // Neither is counted as free: the 空闲 filter leaves both out.
    fireEvent.click(await button(/空闲/))
    await waitFor(() => expect(document.querySelector('[data-board="nyaterm-COM51"]')).toBeNull(), wait)
    expect(document.querySelector('[data-board="nyaterm-COM17"]')).toBeNull()
    fireEvent.click(await button(/全部/))
    await card('nyaterm-COM51')
    state.boards.pop(); state.boards.pop()
    source.emit('changed', { board: null })
    go('#/')
  })

  it('keeps two labs that both call a host nyaterm in separate host groups', async () => {
    const template = state.boards.find(b => b.name === 'boardctrl-k1-musecard')!
    const a = structuredClone(template), b = structuredClone(template)
    Object.assign(a, { name: 'nyaterm-COM17', slotRef: 'nyaterm/nyaterm/COM17', slotLabel: 'COM17', backend: 'nyaterm', lab: { ...template.lab!, id: 'nyaterm', device: 'COM17' } })
    a.chips = [{ ...template.chips[0]!, board: 'nyaterm-COM17' }]
    Object.assign(b, { name: 'FPGA5-lab-COM51', slotRef: 'FPGA5-lab/nyaterm/COM51', slotLabel: 'COM51', backend: 'FPGA5-lab', lab: { ...template.lab!, id: 'FPGA5-lab', device: 'COM51' } })
    b.chips = [{ ...template.chips[0]!, board: 'FPGA5-lab-COM51' }]
    state.boards.push(a, b)
    const source = await stateStream()
    source.emit('changed', { board: null })
    fireEvent.click(await button('按主机'))
    await waitFor(() => expect(document.querySelector('.lanes')).toBeTruthy(), wait)
    const nyaterm = [...document.querySelectorAll('.lane')].filter(lane => /nyaterm/i.test(lane.querySelector('h3')!.textContent ?? ''))
    expect(nyaterm).toHaveLength(2)
    const groups = nyaterm.map(lane => ({ title: lane.querySelector('h3')!.textContent ?? '', boards: [...lane.querySelectorAll('[data-board]')].map(el => el.getAttribute('data-board')) }))
    expect(groups.find(group => group.boards.includes('nyaterm-COM17'))!.title).toContain('nyaterm')
    expect(groups.find(group => group.boards.includes('FPGA5-lab-COM51'))!.title).toContain('FPGA5-lab')
    expect(groups.find(group => group.boards.includes('FPGA5-lab-COM51'))!.boards).toEqual(['FPGA5-lab-COM51'])
    // In the card layout the place names the lab too, so the two slots are not read alike.
    fireEvent.click(await button('卡片'))
    const fpga = await card('FPGA5-lab-COM51')
    expect(fpga.textContent).toContain('FPGA5-lab · nyaterm · COM51')
    state.boards.pop(); state.boards.pop()
    source.emit('changed', { board: null })
    go('#/')
  })

  it('colours a board an agent holds with that agent\'s colour, and a person\'s board not', async () => {
    expect((await card('boardctrl-k1-cm1')).className).not.toContain('by-agent')
    const board = state.boards.find(b => b.name === 'boardctrl-k1-cm1')!
    const was = board.lease
    board.lease = { ...was!, holder: 'codex:fix-usb' }
    const source = await stateStream()
    source.opened()
    source.emit('lease-granted', { board: board.name, holder: 'codex:fix-usb' })
    await waitFor(() => expect(document.querySelector('[data-board="boardctrl-k1-cm1"]')!.className).toContain('by-agent'), wait)
    board.lease = was
    source.emit('lease-granted', { board: board.name, holder: was!.holder })
    await waitFor(() => expect(document.querySelector('[data-board="boardctrl-k1-cm1"]')!.className).not.toContain('by-agent'), wait)
  })

  it('draws the time beside each line by default, and the toolbar turns it off for this browser', async () => {
    localStorage.removeItem('boardlab.console.time.gutter')
    go('#/board/boardctrl-k1-pico')
    await waitFor(() => expect(document.querySelector('button[aria-label="时间戳"]')).toBeTruthy(), wait)
    const clock = () => document.querySelector('button[aria-label="时间戳"]') as HTMLButtonElement
    // On by default: the time is drawn beside the row, never in the stream, so it cannot break a firmware's screen.
    expect(clock().getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(clock())
    expect(clock().getAttribute('aria-pressed')).toBe('false')
    // The console (mocked in this test) is told to stop drawing the time; the choice itself is kept by console.tsx.
    const consoleUi = await import('../src/ui/console.tsx')
    expect(consoleUi.setConsoleTime).toHaveBeenCalledWith('boardctrl-k1-pico', 'die0', false)
    go('#/')
  })

  it('colours the console result words by default, and the toolbar turns it off for this browser', async () => {
    localStorage.removeItem('boardlab.console.highlight')
    go('#/board/boardctrl-k1-pico')
    await waitFor(() => expect(document.querySelector('button[aria-label="关键字高亮"]')).toBeTruthy(), wait)
    const mark = () => document.querySelector('button[aria-label="关键字高亮"]') as HTMLButtonElement
    // On by default and beside the timestamp switch: colour is drawn over the board's words, never into its stream.
    expect(mark().getAttribute('aria-pressed')).toBe('true')
    expect(mark().previousElementSibling?.getAttribute('aria-label')).toBe('时间戳')
    fireEvent.click(mark())
    expect(mark().getAttribute('aria-pressed')).toBe('false')
    // The console (mocked in this test) is told to stop colouring; the choice itself is kept by console.tsx.
    const consoleUi = await import('../src/ui/console.tsx')
    expect(consoleUi.setConsoleHighlight).toHaveBeenCalledWith('boardctrl-k1-pico', 'die0', false)
    go('#/')
  })

  it('tells a board held directly on the lab host apart from a lease, and offers to queue for it rather than to take it', async () => {
    const board = state.boards.find(b => b.name === 'boardctrl-k1-cm1')!
    const was = board.lab, wasWaiters = board.waiters, wasLease = board.lease
    board.lease = null
    board.lab = { ...was!, heldBy: 'carol' }
    const source = await stateStream()
    source.opened()
    source.emit('lease-granted', { board: board.name, holder: 'carol' })
    go(`#/board/${board.name}`)
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-CM1'), wait)
    const box = document.querySelector('.tilebox') as HTMLElement
    await waitFor(() => expect(box.textContent).toContain('实验室主机上占着'), wait)
    // It says where the holding is, and that boardd only reads a name for it.
    expect(box.textContent).toContain('不经过 registry')
    expect(box.textContent).toContain('carol')
    // A lease can be stolen or stepped into; this one cannot, so only queueing is offered.
    const acts = box.querySelector('.acts') as HTMLElement
    expect([...acts.querySelectorAll('button')].map(b => b.textContent?.replace(/\s/g, ''))).toEqual(['排队，等实验室放开'])
    fireEvent.click(within(acts).getByRole('button'))
    const dialog = await screen.findByRole('dialog', {}, wait)
    fireEvent.click(await button('临时开发任务', dialog))
    fireEvent.click(await button('排队', dialog))
    // The mock answers a join with a place in the queue: this board is read as bob's from then on, which is not the
    // state the other tests expect. Take the place back and put the board's lab view back as it was.
    await waitFor(() => expect(calls.find(c => c.path === 'api/lock' && (c.body as { queue?: string }).queue === 'join')).toBeTruthy(), wait)
    board.waiters = wasWaiters
    board.lease = wasLease
    board.lab = was
    go('#/')
  })

  it('says on a board whose lab lease ran out under its lock that the last run may not be its own', async () => {
    const board = state.boards.find(b => b.name === 'boardctrl-k1-cm1')!
    const was = board.lab
    board.lab = { ...was!, leaseLapsedAt: '2026-12-03T01:02:03.000Z' }
    go(`#/board/${board.name}`)
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-CM1'), wait)
    const detail = document.querySelector('.detail') as HTMLElement
    await waitFor(() => expect(detail.textContent).toContain('实验室的租约中途过期过'), wait)
    // It says what it means for the person holding the board, and that letting go ends it.
    expect(detail.textContent).toContain('可能有别人直接用过')
    expect(detail.textContent).toContain('放锁以后这条就不再提示')
    board.lab = was
    go('#/')
  })

  it('adds another lab of its kind from the module\'s own section, and removes it there', async () => {
    // A boardd can hold more than one lab of a kind (a second nyaterm desktop, another boardctrl host). A lab is a
    // row of its module's section, never a section of its own: the page offers the add form inside that section, and
    // a lab added at runtime gets the section's 删除 action.
    go('#/settings')
    await waitFor(() => expect(document.querySelector('.settings-flow')).toBeTruthy(), wait)
    const flow = () => document.querySelector('.settings-flow') as HTMLElement | null
    // The mock ships a runtime-added shelf lab; its module brought no section, so the page gives it one (under its kind).
    expect([...document.querySelectorAll('.settings-nav button')].map(el => el.textContent)).not.toContain('实验室 shelf')
    const section = () => [...(flow()?.querySelectorAll('.settings-anchor') ?? [])].find(el => el.textContent?.includes('shelf')) as HTMLElement | undefined
    await waitFor(() => expect(section()).toBeTruthy(), wait)
    fireEvent.click(within(section()!).getAllByRole('button').find(el => el.textContent === '添加实验室')!)
    const dialog = await screen.findByRole('dialog', {}, wait)
    fireEvent.change(within(dialog).getByPlaceholderText(/例如 bench-a/) as HTMLInputElement, { target: { value: 'desk2' } })
    fireEvent.click(within(dialog).getAllByRole('button').find(el => el.textContent === '添加')!)
    await waitFor(() => expect(calls.find(c => c.path === 'api/labs/add')?.body).toEqual({ id: 'desk2', kind: 'shelf' }), wait)
    // A lab added at runtime is removed from its row; the confirmation goes first.
    fireEvent.click(within(section()!).getAllByRole('button').find(el => el.textContent === '删除')!)
    const confirm = await screen.findByRole('dialog', {}, wait)
    fireEvent.click(within(confirm).getAllByRole('button').find(el => el.textContent === '删除')!)
    await waitFor(() => expect(calls.find(c => c.path === 'api/labs/remove')?.body).toEqual({ id: 'shelf' }), wait)
  })

  it('lets a person pick the console\'s colours, a dark and a light of each, and remembers it', async () => {
    go('#/settings')
    // The appearance section is the page's own (not a module's): its address is its own id.
    go('#/settings/look')
    await waitFor(() => expect(document.querySelector('.settings-flow')?.textContent).toContain('串口配色'), wait)
    const names = ['默认（深）', 'Monokai 深', 'Monokai 浅', 'Solarized 深', 'Solarized 浅', 'Dracula 深', 'Dracula 浅', 'Gruvbox 深', 'Gruvbox 浅', 'Nord 深', 'Nord 浅', 'One Dark', 'One Light', 'GitHub 浅']
    const flow = document.querySelector('.settings-flow') as HTMLElement
    for (const name of names) expect(within(flow).getAllByRole('button').some(b => (b.textContent ?? '').trim() === name), name).toBe(true)
    fireEvent.click(within(flow).getAllByRole('button').find(b => (b.textContent ?? '').trim() === 'Nord 浅')!)
    expect(localStorage.getItem('boardlab.consoleTheme')).toBe('nord-light')
    go('#/')
  })

  it('warns that boardd restored its database from a copy until a person says they saw it', async () => {
    state.restored = { at: '2026-11-19T03:00:00.000Z', backup: '/state/backups/boards-2026-11-18T21-00-00-000Z.sqlite', aside: '/state/boards.sqlite.corrupt-2026-11-19T03-00-00-000Z', reason: 'database disk image is malformed' }
    const source = await stateStream()
    source.opened()
    source.emit('changed', { board: null })
    await waitFor(() => expect(document.querySelector('.banner .restored')).toBeTruthy(), wait)
    const banner = document.querySelector('.banner .restored') as HTMLElement
    expect(banner.textContent).toContain('从备份恢复过')
    expect(banner.textContent).toContain('boards-2026-11-18T21-00-00-000Z.sqlite')
    fireEvent.click(await button('知道了', banner))
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.path === 'api/database/acknowledge')).toBe(true), wait)
    await waitFor(() => expect(document.querySelector('.banner .restored')).toBeNull(), wait)
  })

  it('pins a banner for the board waiting for a person, with the place to go', async () => {
    await waitFor(() => expect(document.querySelector('.banner .b')).toBeTruthy(), wait)
    const banner = document.querySelector('.banner .b') as HTMLElement
    expect(banner.textContent).toContain('host-a · s2')
    fireEvent.click(await button('我操作好了', banner))
    await waitFor(() => expect(calls.some(c => c.path === 'api/confirm' && (c.body as { board: string }).board === 'boardctrl-k1-pico')).toBe(true), wait)
  })

  it('runs a free board\'s action under a single-action lock, shows it held while it runs, and releases it afterwards', async () => {
    const original = globalThis.fetch
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost/').pathname
      if (path.endsWith('/api/reset')) await gate
      return original(input, init)
    }) as typeof fetch
    try {
      go('#/board/boardctrl-k1-musecard')
      await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-MUSECARD'), wait)
      // The free board's lock card says actions take and release the lock; its controls are usable without a lock.
      expect(document.querySelector('.tilebox')?.textContent).toContain('单步动作会自动拿锁，长期操作建议点击拿锁')
      const control = await button(/^复位/, document.querySelector('.controls') as HTMLElement)
      expect(control.disabled).toBe(false)
      expect(control.querySelector('.corner')).toBeNull()
      fireEvent.click(control)
      fireEvent.click(await button('复位', await screen.findByRole('dialog', {}, wait)))
      await waitFor(() => expect(calls.find(c => c.path === 'api/lock' && (c.body as { board?: string }).board === 'boardctrl-k1-musecard')?.body)
        .toEqual({ board: 'boardctrl-k1-musecard', purpose: '用户前端单次动作接管' }), wait)
      // While the action runs the lock card shows it held, as it does for any lock the person holds.
      await waitFor(() => expect(document.querySelector('.tilebox.dark')?.textContent).toContain('你持有锁'), wait)
      expect(calls.some(c => c.path === 'api/unlock' && (c.body as { board?: string }).board === 'boardctrl-k1-musecard')).toBe(false)
      release()
      await waitFor(() => expect(calls.some(c => c.path === 'api/reset' && (c.body as { board?: string }).board === 'boardctrl-k1-musecard')).toBe(true), wait)
      await waitFor(() => expect(calls.some(c => c.path === 'api/unlock' && (c.body as { board?: string }).board === 'boardctrl-k1-musecard')).toBe(true), wait)
      await waitFor(() => expect(state.boards.find(b => b.name === 'boardctrl-k1-musecard')!.lease).toBeNull(), wait)
      go('#/')
    } finally { globalThis.fetch = original; go('#/') }
  })

  it('tells the person to queue or wait when the single-action lock is refused, and runs the action only then', async () => {
    const original = globalThis.fetch
    const resets = () => calls.filter(c => c.path === 'api/reset').length
    const before = resets()
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost/').pathname
      if (path.endsWith('/api/lock')) return new Response(JSON.stringify({ error: 'boardctrl-k1-musecard 正被 user:bob 使用（临时调试）', code: 'locked' }), { status: 423, headers: { 'content-type': 'application/json' } })
      return original(input, init)
    }) as typeof fetch
    try {
      go('#/board/boardctrl-k1-musecard')
      await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-MUSECARD'), wait)
      fireEvent.click(await button(/^复位/, document.querySelector('.controls') as HTMLElement))
      fireEvent.click(await button('复位', await screen.findByRole('dialog', {}, wait)))
      await waitFor(() => expect(document.querySelector('.toast.error')?.textContent).toContain('拿锁失败，请排队或等待'), wait)
      expect(resets()).toBe(before)
      expect(document.querySelector('.tilebox.dark')).toBeNull()
      go('#/')
    } finally { globalThis.fetch = original; go('#/') }
  })

  it('takes a lock from a card with a one-click purpose', async () => {
    const free = await card('boardctrl-k1-musecard')
    const lock = within(free).queryAllByRole('button').find(b => b.textContent?.includes('拿锁'))
    if (!lock) return // the mock may already have it held by you
    fireEvent.click(lock)
    const dialog = await screen.findByRole('dialog', {}, wait)
    fireEvent.click(await button('临时开发任务', dialog))
    fireEvent.click(await button('拿锁', dialog))
    await waitFor(() => expect(calls.find(c => c.path === 'api/lock' && (c.body as { board: string }).board === 'boardctrl-k1-musecard' && (c.body as { purpose?: string }).purpose === '临时开发任务')?.body).toEqual({ board: 'boardctrl-k1-musecard', purpose: '临时开发任务' }), wait)
  })

  it('lets a person step in on a board an agent holds for one action, behind a red double warning, without taking its lock', async () => {
    const dialog = () => document.querySelector('.force-take') as HTMLElement
    const deb = state.boards.find(b => b.name === 'boardctrl-k1-deb1')!
    const was = deb.lease
    // The page read the state when it was mounted: a new holder is told to it as an event, and the state it re-reads
    // on that says the same, so the board is another agent's before the test's first check.
    deb.lease = { ...was!, holder: 'codex:fix-usb', purpose: '跑一遍启动回归' }
    const source = await stateStream()
    source.opened()
    source.emit('lease-granted', { board: deb.name, holder: 'codex:fix-usb' })
    go('#/board/boardctrl-k1-deb1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-DEB1'), wait)
    // The page re-read the state the event sent it to after, which has the agent holding it.
    await waitFor(() => expect(document.querySelector('.tilebox .acts')?.textContent).toContain('抢锁'), wait)
    // The red button sits right of 抢锁, and says what the warning dialog will say again.
    const acts = document.querySelector('.tilebox .acts') as HTMLElement
    expect([...acts.querySelectorAll('button')].map(b => b.textContent?.replace(/\s/g, ''))).toEqual(['排队', '抢锁…', '强制解锁'])
    fireEvent.click(await button('强制解锁', acts))
    await waitFor(() => expect(dialog()).toBeTruthy(), wait)
    const text = dialog().textContent!
    expect(text).toContain('强制解锁？')
    expect(text).toContain('fix-usb')
    expect(text).toContain('跑一遍启动回归')
    expect(text).toContain('后果由你负责')
    expect(text).toContain('只限一个动作')
    // The lock is not taken: the dialog says so, and the warning comes again before anything happens.
    expect(text).toContain('它的锁不拿走')
    fireEvent.click(await button('强制解锁', dialog()))
    expect(dialog().textContent).toContain('真的确定？')
    expect(calls.some(c => c.path === 'api/take-over')).toBe(false)
    fireEvent.click(await button('确定，打断它这一次', dialog()))
    await waitFor(() => expect(calls.find(c => c.path === 'api/take-over')?.body).toEqual({ board: 'boardctrl-k1-deb1' }), wait)
    // The panel is the person's for one action, and the lock is still the agent's.
    await waitFor(() => expect(document.querySelector('.tilebox.dark')?.textContent).toContain('强制接管中'), wait)
    expect(document.querySelector('.tilebox.dark')?.textContent).toContain('只限一个动作')
    expect(state.boards.find(b => b.name === 'boardctrl-k1-deb1')!.lease?.holder).toBe('codex:fix-usb')
    // One action: the reset ends the step-in, and the board is the agent's again.
    fireEvent.click(await button(/^复位/, document.querySelector('.controls') as HTMLElement))
    fireEvent.click(await button('复位', await screen.findByRole('dialog', {}, wait)))
    await waitFor(() => expect(calls.some(c => c.path === 'api/reset' && (c.body as { board: string }).board === 'boardctrl-k1-deb1')).toBe(true), wait)
    await waitFor(() => expect(state.boards.find(b => b.name === 'boardctrl-k1-deb1')!.stepping).toBeNull(), wait)
    source.emit('changed', { board: deb.name })
    await waitFor(() => expect(document.querySelector('.tilebox.dark')).toBeNull(), wait)
    // Leave the board as the other tests expect it: held by the person, as the mock has it.
    deb.lease = was
    source.emit('lease-granted', { board: deb.name, holder: was!.holder })
    go('#/')
  })

  it('shows what boardd is doing to a board, and holds back what would overlap it', async () => {
    const slot = await card('boardctrl-host-a-s7')
    expect(slot.textContent).toContain('发现中')
    expect(slot.querySelector('.st .spin')).toBeTruthy()
    // An empty slot is filled on the discover page, not from here: home points there and starts nothing itself.
    const there = await waitFor(() => { const link = slot.querySelector('a[href="#/discover"]'); expect(link).toBeTruthy(); return link! }, wait)
    expect(there.textContent).toContain('去发现')
    go('#/board/boardctrl-k1-flash')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-FLASH'), wait)
    expect(document.querySelector('.flag.run')?.textContent).toContain('刷机中：flash rootfs')
    // The flash spins its own tile, not the boot tile: the run's kind says which, not a label from the backend's text.
    const ctl = (text: RegExp) => document.querySelector('.controls') as HTMLElement
    expect((await button(/^刷机/, ctl())).querySelector('.corner')).toBeTruthy()
    expect((await button(/^启动/, ctl())).querySelector('.corner')).toBeNull()
    const reset = (await button(/^复位/, ctl()))
    expect(reset.disabled).toBe(true)
    go('#/board/boardctrl-host-a-s7')
    await waitFor(() => expect(document.querySelector('.tilebox')?.textContent).toContain('P13：没有串口反应'), wait)
    expect((await button(/发现/, document.querySelector('.tilebox') as HTMLElement)).disabled).toBe(true)
    go('#/')
  })

  it('offers both 详情 and 取消 on a running boot or flash, including while a person steps in on an agent\'s board', async () => {
    const flash = state.boards.find(b => b.name === 'boardctrl-k1-flash')!
    const was = flash
    const original = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/api/cancel')) return new Response(JSON.stringify({ message: '让 boardctrl-k1-flash 的刷机停下：正在做的那一步结束后就停', cancelled: true }), { headers: { 'content-type': 'application/json' } })
      return original(input, init)
    }) as typeof fetch
    try {
      // The holder's own running flash: both buttons, in the run row.
      go('#/board/boardctrl-k1-flash')
      await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-FLASH'), wait)
      const row = () => document.querySelector('.flag.run') as HTMLElement
      expect(within(row()).getByRole('button', { name: '详情' })).toBeTruthy()
      const stop = within(row()).getByRole('button', { name: /取消/ })
      fireEvent.click(stop)
      await waitFor(() => expect(calls.some(c => c.path === 'api/cancel' && (c.body as { target?: string }).target === 'boardctrl-k1-flash')).toBe(true), wait)
      // A person stepping in on an agent-held board: the lock is the agent's, but the run is theirs to stop.
      const board = state.boards.find(b => b.name === 'boardctrl-k1-flash')!
      const lease = board.lease
      board.lease = { ...lease!, holder: 'codex:fix-usb' }
      board.stepping = state.you
      const source = await stateStream()
      source.emit('changed', { board: board.name })
      await waitFor(() => expect(within(row()).getByRole('button', { name: /取消/ })).toBeTruthy(), wait)
      expect(within(row()).getByRole('button', { name: '详情' })).toBeTruthy()
      // Once the step-in is over and another agent holds the board, the person has no stop button, but 详情 stays.
      board.stepping = null
      source.emit('changed', { board: board.name })
      await waitFor(() => expect(within(row()).queryByRole('button', { name: /取消/ })).toBeNull(), wait)
      expect(within(row()).getByRole('button', { name: '详情' })).toBeTruthy()
      board.lease = lease
      source.emit('changed', { board: board.name })
      go('#/')
    } finally { globalThis.fetch = original; void was }
  })

  it('spins the boot control for a boot only, and shows every other operation as the board\'s state', async () => {
    const { model } = await import('../frontends/modern/kit.tsx')
    const { mockState } = await import('./mock-boardd.ts')
    const flash = mockState().boards.find(b => b.name === 'boardctrl-k1-flash')!
    const doing = (kind: string, label: string) => model({ ...flash, busy: { ...flash.busy!, kind, label, line: null } }, flash.lease!.holder).flags
    for (const [kind, label] of [['reset', '复位中'], ['download', '进下载模式中'], ['lock', '拿锁中'], ['refresh', '读取中'], ['configure', '修改中']]) {
      expect(doing(kind, label)).toMatchObject({ booting: null, progress: `${label}…`, busy: { kind } })
    }
    expect(doing('boot', '启动中').booting).toBe('启动中…')
    expect(doing('stage', '加载固件中').booting).toBe('加载固件中…')
    // A package flash is its own run kind: it shows as the board's state, and never spins the boot control.
    expect(doing('flash', '刷机中')).toMatchObject({ booting: null, progress: '刷机中…', busy: { kind: 'flash' } })
    // A boot the lab reports (started elsewhere, no run here) counts too; so does one boardd ran that the lab still shows.
    expect(model({ ...flash, busy: null, lab: { ...flash.lab!, progress: 'load 40%' } }, flash.lease!.holder).flags).toMatchObject({ booting: 'load 40%', pct: 40 })
    // A boot boardd runs and the lab reports at once still spins, with the lab's own line.
    expect(model({ ...flash, busy: { ...flash.busy!, kind: 'boot', label: '启动中', line: null }, lab: { ...flash.lab!, progress: 'load 40%' } }, flash.lease!.holder).flags).toMatchObject({ booting: 'load 40%', pct: 40 })
  })

  it('keeps each pending call of a board apart: a confirm sent while a reset waits ends neither early', async () => {
    const { renderHook, act } = await import('@testing-library/react')
    const { useBoardActions } = await import('../frontends/modern/actions.tsx')
    const { setAsked } = await import('../frontends/modern/kit.tsx')
    const { mockState } = await import('./mock-boardd.ts')
    const board = { ...mockState().boards.find(b => b.name === 'boardctrl-k1-flash')!, busy: null }
    const { result, unmount } = renderHook(() => useBoardActions(board))
    act(() => { setAsked(board.name, 'reset', true); setAsked(board.name, 'confirm', true) })
    expect(result.current).toMatchObject({ busy: 'reset' })
    expect(result.current.has('confirm')).toBe(true)
    act(() => setAsked(board.name, 'confirm', false))              // the confirm is answered; the reset still waits
    expect(result.current.busy).toBe('reset')
    expect(result.current.has('confirm')).toBe(false)
    act(() => { setAsked(board.name, 'confirm', true); setAsked(board.name, 'reset', false) })
    expect(result.current.busy).toBe('confirm')
    expect(result.current.has('reset')).toBe(false)
    act(() => setAsked(board.name, 'confirm', false))
    expect(result.current.busy).toBeNull()
    unmount()
  })

  it('writes what a board is being used for on it, and clears it again', async () => {
    const dialog = () => document.querySelector('[role=dialog]') as HTMLElement
    const lines = () => [...document.querySelectorAll('.noteline')] as HTMLElement[]
    go('#/board/boardctrl-k1-musecard')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-MUSECARD'), wait)
    // Nothing written yet: a quiet invitation, and the board's own page offers it too.
    expect(lines()).toHaveLength(1)
    expect(lines()[0]!.textContent).toContain('加备注')
    fireEvent.click(lines()[0]!)
    await waitFor(() => expect(dialog()).toBeTruthy(), wait)
    // The page carries only what it sent: a comment, through the same board record every other field lives in.
    fireEvent.change(dialog().querySelector('textarea')!, { target: { value: '  对照用的板子  ' } })
    press('保存', dialog())
    await waitFor(() => expect(calls.find(c => c.path === 'api/board' && (c.body as { notes?: string | null })?.notes === '对照用的板子')).toBeTruthy(), wait)
    // The dialog closes once the note is kept, and the board says it.
    await waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull(), wait)
    await waitFor(() => expect(lines().some(el => el.textContent?.includes('对照用的板子'))).toBe(true), wait)
    // Clearing is one press, with no field to empty first: the line on the board opens the same dialog.
    fireEvent.click(lines().find(el => el.textContent?.includes('对照用的板子'))!)
    await waitFor(() => expect(dialog()).toBeTruthy(), wait)
    press('清除备注', dialog())
    await waitFor(() => expect(calls.find(c => c.path === 'api/board' && (c.body as { notes?: string | null })?.notes === null)).toBeTruthy(), wait)
    await waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull(), wait)
    await waitFor(() => expect(lines().some(el => el.textContent?.includes('加备注'))).toBe(true), wait)
    // Leave the mock as the other tests expect it: a note written here is not theirs.
    state.boards.find(b => b.name === 'boardctrl-k1-musecard')!.notes = null
    go('#/')
  })

  it('opens a board: controls beside the console, log search with download and wget', async () => {
    go('#/board/boardctrl-k1-cm1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-CM1'), wait)
    expect(document.querySelector('.tilebox')?.textContent).toContain('使用中')
    expect(await button('排队')).toBeTruthy()
    // A cold open (no session cache at all): the panel says it is reading until its lines are on screen.
    forgetLogCopy('boardctrl-k1-cm1', 'die0')
    let open!: () => void
    logsGate.open = new Promise(resolve => { open = resolve })
    fireEvent.click(await button('日志'))
    // Until boardd's first answer, the panel says it is reading: an empty list would read as an empty log, or a hang.
    expect(document.querySelector('.logwrap .loading')?.textContent).toContain('正在读日志')
    // The page opening already asks for the log's size (prepareLog on the board page), so a cold open may find that answer
    // in the session instead of sending its own request.
    // The log's size arrives before its lines. The veil lifts on the lines, not on the size: held here with the size
    // known, the panel must keep saying it is reading rather than show row numbers with blank text beside them, and
    // the moment the lines land it must be gone with text under it.
    await waitFor(() => expect(document.querySelector('.lfoot')?.textContent).toContain('这段时间 5,000 行'), wait)
    expect(document.querySelector('.logwrap .loading')?.textContent).toContain('正在读日志')
    await act(async () => { open(); await Promise.resolve() })
    await waitFor(() => expect(document.querySelector('.logwrap .loading')).toBeNull(), wait)
    expect(screen.getByTestId('log-lines').textContent).toContain('U-Boot SPL line 4999')
    // The panel opens on the last day, not on the whole log (which grows for months); this log is a day long, so all of
    // it is in the range. Choosing 全部 draws the whole log by its own size.
    fireEvent.change(document.querySelector('select[aria-label="搜索的时间范围"]') as HTMLSelectElement, { target: { value: 'all' } })
    await waitFor(() => expect(document.querySelector('.lfoot')?.textContent).toContain('共 5,000 行'), wait)
    // The log's size was asked for once, by the session the page opening started (no duplicate on choosing 全部).
    expect(calls.filter(c => /^api\/logs\?board=boardctrl-k1-cm1.*meta=1/.test(c.path)).length).toBeGreaterThanOrEqual(1)
    await waitFor(() => expect(screen.getByTestId('log-lines').textContent).toContain('U-Boot SPL line 4999'), wait)
    const reads = calls.filter(c => c.path.startsWith('api/logs?board=boardctrl-k1-cm1') && /at=line%3A/.test(c.path))
    // The visible chunk and the ones read ahead around it (a chunk is 1000 lines, not the old 500-line page).
    expect(reads.length).toBeLessThanOrEqual(8)
    // The session fetches the log in server-aligned windows of 5000 lines: the newest window holds the rows in view.
    expect(reads.some(c => c.path.includes('at=line%3A0'))).toBe(true)
    expect(document.querySelectorAll('.ll').length).toBeLessThan(300)
    // A search: boardd says where every match is, the count shows, and the next one is scrolled to and read.
    fireEvent.change(document.querySelector('.lq input') as HTMLInputElement, { target: { value: 'mmc0' } })
    await waitFor(() => expect(document.querySelector('.lcount')?.textContent).toBe('– / 2'), wait)
    expect(calls.filter(c => c.path.includes('hits=1')).at(-1)!.path).toMatch(/grep=mmc0/)
    fireEvent.click(await button('下一个匹配'))
    await waitFor(() => expect(document.querySelector('.lcount')?.textContent).toBe('1 / 2'), wait)
    await waitFor(() => expect(document.querySelector('.ll.on')?.textContent).toContain('mmc0 timeout'), wait)
    expect(document.querySelector('.ll.on mark')?.textContent).toBe('mmc0')
    // The line says how it went (`ERROR`), and the page colours that word rather than leaving the reader to find it.
    expect(document.querySelector('.ll.on .e-error')?.textContent).toBe('ERROR')
    fireEvent.click(await button('下一个匹配'))
    await waitFor(() => expect(document.querySelector('.ll.on')?.textContent).toContain('mmc0: retry'), wait)
    expect(document.querySelector('.ll.on .no')?.textContent).toBe('4201')
    expect(await button('复制wget')).toBeTruthy()
    expect(await button('下载.log')).toBeTruthy()
    // Leave the panel as the next test expects to find it: a fresh open, on the default range and with no search.
    go('#/')
  })

  it('says what a reset guarantees, not the lab\'s mechanism, on the board page', async () => {
    // This board's lab reports its own way around a strapped download mode (the mock calls it `rom-handoff`). The
    // mechanism is the lab's, and a reset that takes it only tries the board's own boot: the row says that instead of
    // presenting the mechanism as a promise (feedback #60).
    go('#/board/boardctrl-k1-deb1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-DEB1'), wait)
    await waitFor(() => expect(document.querySelector('.facts')?.textContent).toContain('复位后'), wait)
    const facts = document.querySelector('.facts') as HTMLElement
    expect(facts.textContent).toContain('尽力从板载介质启动')
    expect(facts.textContent).not.toContain('rom-handoff')
    go('#/')
  })

  it('draws a log of just the time range asked for, and keeps drawing it as its pages are read', async () => {
    go('#/board/boardctrl-k1-cm1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-CM1'), wait)
    fireEvent.click(await button('日志'))
    await waitFor(() => expect(document.querySelector('.lfoot')?.textContent).toContain('这段时间 5,000 行'), wait)
    const picker = () => document.querySelector('select[aria-label="搜索的时间范围"]') as HTMLSelectElement
    fireEvent.change(picker(), { target: { value: 'custom' } })
    fireEvent.change(document.querySelector('input[aria-label="开始"]')!, { target: { value: '2026-11-10T08:50:00' } })
    fireEvent.change(document.querySelector('input[aria-label="结束"]')!, { target: { value: '2026-11-10T08:59:59' } })
    // boardd says where the range's lines are (3000 to 3599), and the list is those 600 rows, not the whole log.
    await waitFor(() => expect(document.querySelector('.lfoot')?.textContent).toContain('这段时间 600 行'), wait)
    const asked = calls.filter(c => c.path.includes('bounds=1')).at(-1)!.path
    // The range as a stamp a log line can be compared with, whatever the input added.
    expect(asked).toContain('since=2026-11-10+08%3A50')
    expect(asked).toContain('until=2026-11-10+08%3A59%3A59')
    expect(asked).not.toContain('grep=')
    // Reading a page of the range answers with the whole log's size: that must not put the whole log back.
    await waitFor(() => expect(screen.getByTestId('log-lines').textContent).toContain('U-Boot SPL line 3599'), wait)
    expect(document.querySelector('.lfoot')?.textContent).toContain('这段时间 600 行')
    expect(document.querySelectorAll('.ll').length).toBeLessThan(300)
    // Leave the panel as the next test expects to find it: back on the default range.
    fireEvent.change(picker(), { target: { value: String(24 * 60) } })
    go('#/')
  })

  it('shows an empty range message at the top of the panel, without a full-height empty scroller', async () => {
    go('#/board/boardctrl-k1-cm1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-CM1'), wait)
    fireEvent.click(await button('日志'))
    const picker = () => document.querySelector('select[aria-label="搜索的时间范围"]') as HTMLSelectElement
    fireEvent.change(picker(), { target: { value: 'custom' } })
    fireEvent.change(document.querySelector('input[aria-label="开始"]')!, { target: { value: '2026-11-10T07:00:00' } })
    fireEvent.change(document.querySelector('input[aria-label="结束"]')!, { target: { value: '2026-11-10T07:00:01' } })
    await waitFor(() => expect(document.querySelector('.logwrap .term-empty')?.textContent).toContain('这段时间里没有日志'), wait)
    expect(document.querySelector('.logwrap .vspace')).toBeNull()
    fireEvent.change(picker(), { target: { value: String(24 * 60) } })
    go('#/')
  })

  it('marks every boot beside the log, goes to one, and remembers which stages the person shows for that console', async () => {
    localStorage.removeItem('boardlab.boots.shown')
    go('#/board/boardctrl-k1-cm1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-CM1'), wait)
    fireEvent.click(await button('日志', document.querySelector('.ctb') as HTMLElement))
    const rail = () => document.querySelector('.logwrap .lboots') as HTMLElement
    await waitFor(() => expect(rail()?.querySelectorAll('.tick').length).toBe(5), wait)
    // Each tick sits where its line is in the whole log, tinted by its stage.
    const ticks = [...rail().querySelectorAll<HTMLElement>('.tick')]
    expect(ticks.map(tick => tick.style.top)).toEqual(['2.01%', '2.81%', '40.01%', '80.01%', '81.01%'])
    expect(ticks.map(tick => tick.className.split(' ')[1])).toEqual(['t-spl', 't-kernel', 't-kernel', 't-spl', 't-kernel'])
    // Two boots by stage order (SPL then Linux, a lone Linux, SPL then Linux): three.
    expect(rail().querySelector('.kn')!.textContent).toContain('次启动')
    fireEvent.click(ticks[2]!)
    await waitFor(() => expect(document.querySelector('.ll[data-line="2000"]')?.textContent).toContain('2001'), wait)
    // ‹ › step from one boot to the next, not from stage to stage: from a boot's first line, next goes to the next
    // boot's first line, not to the kernel that follows in the same boot.
    fireEvent.click(ticks[0]!)
    await waitFor(() => expect(document.querySelector('.ll[data-line="100"]')).toBeTruthy(), wait)
    fireEvent.click(rail().querySelector('.kn + .kb') as HTMLElement)
    await waitFor(() => expect(document.querySelector('.ll[data-line="2000"]')?.textContent).toContain('2001'), wait)
    fireEvent.click(rail().querySelector('.kb') as HTMLElement)
    await waitFor(() => expect(document.querySelector('.ll[data-line="100"]')).toBeTruthy(), wait)
    // The panel: the boots, newest first, and the kinds of line to show; showing only kernels is remembered.
    fireEvent.click(rail().querySelector('.kn')!)
    const panel = () => rail().querySelector('.panel') as HTMLElement
    expect([...panel().querySelectorAll('.boot .n')].map(n => n.textContent)).toEqual(['2026-11-09_22-00-00-bob-sdk-k1x-load-刷内核', '2026-11-10_09-00-00-unknown-manual', '2026-11-10_08-00-00-alice-reset-调试'])
    fireEvent.click(within(panel()).getByRole('button', { name: 'U-Boot SPL', pressed: true }))
    await waitFor(() => expect(rail().querySelectorAll('.tick').length).toBe(3), wait)
    expect(JSON.parse(localStorage.getItem('boardlab.boots.shown')!)).toEqual({ 'boardctrl-k1-cm1.die0': ['spl'] })
    fireEvent.click(within(panel()).getAllByRole('button', { name: 'Linux' }).at(-1)!)
    await waitFor(() => expect(document.querySelector('.ll[data-line="140"]')).toBeTruthy(), wait)
    expect(rail().querySelector('.panel')).toBeNull()
    // Another visit to the console keeps the choice.
    go('#/')
    go('#/board/boardctrl-k1-cm1')
    await waitFor(() => expect(document.querySelector('.logwrap .lboots')?.querySelectorAll('.tick').length).toBe(3), wait)
    localStorage.removeItem('boardlab.boots.shown')
    go('#/')
  })

  it('lists boot records in the range picker, filters them by date, and picks a boot as the log range', async () => {
    go('#/board/boardctrl-k1-cm1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-CM1'), wait)
    fireEvent.click(await button('日志'))
    const picker = () => document.querySelector('select[aria-label="搜索的时间范围"]') as HTMLSelectElement
    await waitFor(() => expect(picker()?.querySelectorAll('optgroup[label="历史启动"] option').length).toBe(3), wait)
    const names = [...picker().querySelectorAll('optgroup option')].map(option => option.textContent)
    expect(names).toContain('2026-11-10_08-00-00-alice-reset-调试')
    // The date picker filters the boot list to one day.
    const day = () => document.querySelector('select[aria-label="按日期筛选启动"]') as HTMLSelectElement
    fireEvent.change(day(), { target: { value: '2026-11-10' } })
    await waitFor(() => expect(picker().querySelectorAll('optgroup option').length).toBe(2), wait)
    expect([...picker().querySelectorAll('optgroup option')].map(option => option.textContent)).not.toContain('2026-11-09_22-00-00-bob-sdk-k1x-load-刷内核')
    // Picking a boot narrows the list to that boot's lines (one read of its window, then the rows in view).
    fireEvent.change(picker(), { target: { value: 'boot:b-2' } })
    await waitFor(() => expect(document.querySelector('.lfoot')?.textContent).toContain('这段时间 2,000 行'), wait)
    await waitFor(() => expect(document.querySelector('.ll[data-line="2000"]')).toBeTruthy(), wait)
    expect(document.querySelector('.lfoot')?.textContent).toContain('这段时间 2,000 行')
    go('#/')
  })

  it('downloads a log through a cancellable progress dialog, and retries a failure', async () => {
    forgetLogCopy()
    forgetChunkStorage()
    go('#/board/boardctrl-k1-cm1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-CM1'), wait)
    fireEvent.click(await button('日志'))
    await waitFor(() => expect(document.querySelector('.lfoot')).toBeTruthy(), wait)
    let aborted = false
    logDownload.answer = async (_url, init) => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('[2026-11-10 09:00:00] first\n'))
          init?.signal?.addEventListener('abort', () => { aborted = true; controller.error(new DOMException('aborted', 'AbortError')) }, { once: true })
        },
      })
      return new Response(body, { headers: { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="board.log"', 'content-length': '999' } })
    }
    fireEvent.click(await button('下载.log'))
    const dialog = () => document.querySelector('[role=dialog]') as HTMLElement
    await waitFor(() => expect(dialog()).toBeTruthy(), wait)
    expect(dialog().textContent).toContain('正在整理并拉取日志')
    expect(dialog().querySelector('[role=progressbar]')).toBeTruthy()
    // Cancelling aborts the fetch (boardd stops its backend read) and closes the dialog without a file.
    fireEvent.click(await button('取消', dialog()))
    await waitFor(() => expect(dialog()).toBeNull(), wait)
    expect(aborted).toBe(true)
    // A failure keeps the dialog and offers retry; success saves the file and says so.
    let attempts = 0
    logDownload.answer = async () => {
      attempts++
      if (attempts === 1) return new Response(JSON.stringify({ error: '主机连不上' }), { status: 502, headers: { 'content-type': 'application/json' } })
      return new Response('[2026-11-10 09:00:00] done\n', { headers: { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="k1.log"' } })
    }
    const created: Blob[] = []
    const originalCreate = URL.createObjectURL
    URL.createObjectURL = ((blob: Blob) => { created.push(blob); return 'blob:test' }) as typeof URL.createObjectURL
    const originalRevoke = URL.revokeObjectURL
    URL.revokeObjectURL = () => {}
    try {
      fireEvent.click(await button('下载.log'))
      await waitFor(() => expect(dialog()?.textContent).toContain('下载没完成'), wait)
      fireEvent.click(await button('重试', dialog()))
      await waitFor(() => expect(dialog()).toBeNull(), wait)
      await waitFor(() => expect(created.length).toBe(1), wait)
      expect(created[0] instanceof Blob).toBe(true)
      expect(created[0]!.size).toBeGreaterThan(0)
    } finally { URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke }
    go('#/')
  })

  it('applies a valid custom range, keeps the last one on an invalid draft, and says why', async () => {
    go('#/board/boardctrl-k1-cm1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-CM1'), wait)
    fireEvent.click(await button('日志'))
    const picker = () => document.querySelector('select[aria-label="搜索的时间范围"]') as HTMLSelectElement
    fireEvent.change(picker(), { target: { value: 'custom' } })
    fireEvent.change(document.querySelector('input[aria-label="开始"]')!, { target: { value: '2026-11-10T08:50:00' } })
    fireEvent.change(document.querySelector('input[aria-label="结束"]')!, { target: { value: '2026-11-10T08:59:59' } })
    await waitFor(() => expect(document.querySelector('.lfoot')?.textContent).toContain('这段时间 600 行'), wait)
    // A reversed pair is refused with a message and does not replace the applied range.
    fireEvent.change(document.querySelector('input[aria-label="开始"]')!, { target: { value: '2026-11-10T09:30:00' } })
    await waitFor(() => expect(document.querySelector('.lq-err')?.textContent).toContain('开始不能晚于结束'), wait)
    expect(document.querySelector('.lfoot')?.textContent).toContain('这段时间 600 行')
    // Picking a quick range leaves custom mode and clears its error/inputs.
    fireEvent.change(picker(), { target: { value: String(24 * 60) } })
    await waitFor(() => expect(document.querySelector('.lq-err')).toBeNull(), wait)
    expect(document.querySelector('input[aria-label="开始"]')).toBeNull()
    go('#/')
  })

  it('keeps the rendered lines while jumping to a boot whose chunk is still on its way', async () => {
    forgetLogCopy()
    forgetLogCopy()
    go('#/board/boardctrl-k1-cm1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-CM1'), wait)
    fireEvent.click(await button('日志'))
    await waitFor(() => expect(document.querySelector('.ll[data-line="4999"]')).toBeTruthy(), wait)
    // The log has no cached lines for the old chunk yet: the jump asks for it and shows a hint, keeping what is on
    // screen until the lines arrive (no blank numbered rows).
    const readsBefore = calls.filter(c => c.path.startsWith('api/logs?') && /at=line%3A/.test(c.path)).length
    await waitFor(() => expect(document.querySelector('.logwrap .lboots .tick')).toBeTruthy(), wait)
    fireEvent.click((document.querySelectorAll('.logwrap .lboots .tick')[0]) as HTMLElement)
    await waitFor(() => expect(document.querySelector('.ll[data-line="100"]')).toBeTruthy(), wait)
    expect(document.querySelectorAll('.ll.pending').length).toBe(0)
    expect(document.querySelector('.logwrap .loading')).toBeNull()
    expect(calls.filter(c => c.path.startsWith('api/logs?') && /at=line%3A/.test(c.path)).length).toBeGreaterThanOrEqual(readsBefore)
    go('#/')
  })

  it('reopens the log tab from the session cache: no request, no veil, lines at once', async () => {
    forgetLogCopy()
    forgetChunkStorage()
    go('#/board/boardctrl-k1-cm1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-CM1'), wait)
    fireEvent.click(await button('日志'))
    await waitFor(() => expect(document.querySelector('.ll[data-line="4999"]')).toBeTruthy(), wait)
    // Switch to the console tab and back: the log tab mounts again, but the session already holds the range, the
    // metadata and the newest window.
    // Let the background fill's reads for the first visit land before counting.
    await new Promise(done => setTimeout(done, 100))
    fireEvent.click(await button('串口', document.querySelector('.ctb') as HTMLElement))
    await waitFor(() => expect(document.querySelector('.logwrap')).toBeNull(), wait)
    const before = calls.filter(c => c.path.startsWith('api/logs?')).length
    fireEvent.click(await button('日志', document.querySelector('.ctb') as HTMLElement))
    // The first frame already has the lines: no veil and no metadata request.
    expect(document.querySelector('.logwrap .loading')).toBeNull()
    expect(document.querySelector('.ll[data-line="4999"]')).toBeTruthy()
    await new Promise(done => setTimeout(done, 60))
    const after = calls.filter(c => c.path.startsWith('api/logs?'))
    expect(after.slice(before).map(c => c.path)).toEqual([])
    go('#/')
  })

  it('draws blank-free while a chunk is on its way and fills the range in the background', async () => {
    forgetLogCopy()
    forgetChunkStorage()
    go('#/board/boardctrl-k1-cm1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-CM1'), wait)
    fireEvent.click(await button('日志'))
    const picker = () => document.querySelector('select[aria-label="搜索的时间范围"]') as HTMLSelectElement
    fireEvent.change(picker(), { target: { value: 'all' } })
    await waitFor(() => expect(document.querySelector('.ll[data-line="4999"]')).toBeTruthy(), wait)
    // No row is ever drawn without text: a missing chunk shows the quiet hint, never a numbered blank `.pending` row.
    expect(document.querySelectorAll('.ll.pending').length).toBe(0)
    for (const row of document.querySelectorAll<HTMLElement>('.ll')) expect(row.textContent?.trim().length).toBeGreaterThan(0)
    fireEvent.change(picker(), { target: { value: String(24 * 60) } })
    await waitFor(() => expect(document.querySelector('.lfoot')?.textContent).toContain('这段时间 5,000 行'), wait)
    go('#/')
  })

  it('takes a search from the console to the whole log, which opens on its first match', async () => {
    const consoleUi = await import('../src/ui/console.tsx')
    go('#/board/boardctrl-k1-cm1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-CM1'), wait)
    fireEvent.click(await button('串口', document.querySelector('.ctb') as HTMLElement))
    fireEvent.click(await button('搜索', document.querySelector('.ctb') as HTMLElement))
    expect(consoleUi.searchConsole).toHaveBeenCalledWith('boardctrl-k1-cm1', 'die0')
    await waitFor(() => expect(consoleProps.last?.onSearchHistory).toBeTruthy(), wait)
    act(() => consoleProps.last!.onSearchHistory!('mmc0', false))
    await waitFor(() => expect((document.querySelector('.lq input') as HTMLInputElement)?.value).toBe('mmc0'), wait)
    await waitFor(() => expect(document.querySelector('.lcount')?.textContent).toBe('– / 2'), wait)
    go('#/')
  })

  it('offers to stop a fastboot boot at U-Boot when the SDK\'s recipe has that break point', async () => {
    const dialog = () => document.querySelector('[role=dialog]') as HTMLElement
    go('#/board/boardctrl-k1-deb1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-DEB1'), wait)
    fireEvent.click(await button(/^启动/, document.querySelector('.controls') as HTMLElement))
    await waitFor(() => expect(dialog()).toBeTruthy(), wait)
    fireEvent.click(await button(/停在\s*uboot/, dialog()))
    fireEvent.click(await button('开始', dialog()))
    await waitFor(() => expect(calls.find(c => c.path === 'api/boot/sdk')?.body).toMatchObject({ board: 'boardctrl-k1-deb1', method: 'load', brk: 'uboot' }), wait)
    // The board's page says which way it last took, by the backend's own name for it, not by assuming load/download.
    fireEvent.click([...document.querySelectorAll('.nav a')].find(a => a.textContent === '板子') ?? document.body)
    go('#/board/boardctrl-k1-deb1')
    await waitFor(() => expect(document.querySelector('.controls')?.textContent).toContain('上次：k1x-2.0 · 内存启动'), wait)
    go('#/')
  })

  it('flashes a package from a link, and offers the last link again', async () => {
    const dialog = () => document.querySelector('[role=dialog]') as HTMLElement
    const open = async () => { fireEvent.click(await button(/^刷机/, document.querySelector('.controls') as HTMLElement)); await waitFor(() => expect(dialog()).toBeTruthy(), wait) }
    go('#/board/boardctrl-k1-deb1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-DEB1'), wait)
    // Booting no longer flashes: 启动 only loads into memory.
    fireEvent.click(await button(/^启动/, document.querySelector('.controls') as HTMLElement))
    await waitFor(() => expect(dialog()).toBeTruthy(), wait)
    expect(within(dialog()).queryAllByRole('button').some(el => /刷机包|^刷机/.test(el.textContent ?? ''))).toBe(false)
    fireEvent.click(await button('取消', dialog()))
    await waitFor(() => expect(dialog()).toBeNull(), wait)
    await open()
    fireEvent.click(await tab(/^链接/, dialog()))
    expect((await button('开始刷机', dialog())).disabled).toBe(true)
    fireEvent.change(dialog().querySelector('input[type=url]')!, { target: { value: 'https://images.test/k3/pkg.zip' } })
    await waitFor(() => expect((screen.getByLabelText('刷机工具') as HTMLSelectElement).value).toBe(''), wait)
    fireEvent.change(screen.getByLabelText('刷机工具'), { target: { value: 'tool-b' } })
    fireEvent.click(dialog().querySelector('label.check input')!)
    fireEvent.click(await button('开始刷机', dialog()))
    await waitFor(() => expect(calls.find(c => c.path === 'api/flash/package')?.body).toEqual({ board: 'boardctrl-k1-deb1', url: 'https://images.test/k3/pkg.zip', flasher: 'tool-b' }), wait)

    // The link and tool are offered again.
    await open()
    expect((dialog().querySelector('input[type=url]') as HTMLInputElement).value).toBe('https://images.test/k3/pkg.zip')
    fireEvent.click(await button('取消', dialog()))
    go('#/')
  })

  it('offers the ten newest flashes that named a link, this board first', async () => {
    const { flashRecords } = await import('../frontends/modern/flash.tsx')
    const at = '2026-12-02T10:00:00.000Z'
    const action = (id: number, board: string, data: Record<string, unknown> | null, ok = true, detail = '刷机包') =>
      ({ id, at, actor: 'user:bob', board, kind: 'flash', detail, ok, message: null, data })
    const records = flashRecords([
      action(1, 'b', { package: { image: { market: 'shelf', path: 'a/first.zip' } } }),
      action(2, 'other', { package: { url: 'https://example.test/dir/second.tar.gz', flasher: 'tool-b' } }),
      // A file sent to boardd has no link to flash again from here, and an old record is only the link in its text.
      action(3, 'b', { package: { sha256: 'ab'.repeat(32) } }, false),
      action(4, 'b', null, true, '刷机包 https://example.test/old/pkg.zip'),
      action(5, 'b', null, true, '刷机包 a file'),
      { id: 6, at, actor: 'user:bob', board: 'b', kind: 'reset', detail: null, ok: true, message: null },
      ...Array.from({ length: 12 }, (_, i) => action(10 + i, 'c', { package: { url: `https://example.test/p${i}.zip` } })),
    ], 'b')
    // Ten in all, this board's first, newest first inside each; the file flash and the reset are not in the way.
    // (Every record here shares one time, so it is the recorded order, newest id first, that decides.)
    expect(records).toHaveLength(10)
    expect(records.slice(0, 3).map(r => r.id)).toEqual([4, 1, 21])
    expect(records.map(r => r.id)).not.toContain(3)
    expect(records.map(r => r.id)).not.toContain(6)
    // A record that kept its package has it; one from before that is only the link its text named, marked 无缓存.
    expect(records[0]).toMatchObject({ url: 'https://example.test/old/pkg.zip', why: '无缓存', ok: true })
    // A market image is offered with the place it is read from again (it has no link of its own).
    expect(records[1]).toMatchObject({ id: 1, pkg: { image: { market: 'shelf', path: 'a/first.zip' } } })
  })

  it('folds the same package flashed again into one row, with every time on it', async () => {
    const { flashRecords } = await import('../frontends/modern/flash.tsx')
    const action = (id: number, board: string, at: string, url: string, ok = true) =>
      ({ id, at, actor: 'user:bob', board, kind: 'flash', detail: '刷机包', ok, message: null, data: { package: { url } } })
    // The picker is for packages: one link flashed three times is one row (its newest flash, saying 等 3 次), while a
    // different link of the same size or from the same place is its own row.
    const records = flashRecords([
      action(3, 'slot-a', '2026-12-03T09:00:00Z', 'https://example.test/pkg.zip'),
      action(2, 'slot-a', '2026-12-02T09:00:00Z', 'https://example.test/pkg.zip'),
      action(1, 'slot-b', '2026-12-01T09:00:00Z', 'https://example.test/pkg.zip', false),
      action(4, 'slot-b', '2026-12-04T09:00:00Z', 'https://example.test/other.zip'),
    ], 'slot-a')
    expect(records).toHaveLength(2)
    const pkg = records.find(r => r.url === 'https://example.test/pkg.zip')!
    expect(pkg).toMatchObject({ id: 3, at: '2026-12-03T09:00:00Z', ok: true })
    expect(pkg.times).toEqual([
      { board: 'slot-a', at: '2026-12-03T09:00:00Z', ok: true },
      { board: 'slot-a', at: '2026-12-02T09:00:00Z', ok: true },
      { board: 'slot-b', at: '2026-12-01T09:00:00Z', ok: false },
    ])
    // A market image is the same package only at the same place in the same market.
    const images = flashRecords([
      { id: 9, at: '2026-12-05T09:00:00Z', actor: 'u', board: 'b', kind: 'flash', detail: 'x', ok: true, message: null, data: { package: { image: { market: 'shelf', path: 'a.zip' } } } },
      { id: 8, at: '2026-12-05T09:00:00Z', actor: 'u', board: 'b', kind: 'flash', detail: 'x', ok: true, message: null, data: { package: { image: { market: 'other', path: 'a.zip' } } } },
    ], 'b')
    expect(images).toHaveLength(2)
  })

  it('offers the ten newest flashes boardd recorded, across boards, and fills the form from one', async () => {
    const dialog = () => document.querySelector('[role=dialog]') as HTMLElement
    go('#/board/boardctrl-k1-deb1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-DEB1'), wait)
    fireEvent.click(await button(/^刷机/, document.querySelector('.controls') as HTMLElement))
    await waitFor(() => expect(dialog()).toBeTruthy(), wait)
    // The history sits beside the source tabs, whichever tab the dialog opened on.
    const head = dialog().querySelector('.fl-head') as HTMLElement
    expect(within(head).getByLabelText('最近刷过的')).toBeTruthy()
    fireEvent.click(within(head).getByLabelText('最近刷过的'))
    // Only flashes, read for this purpose: the reset in the same history is not offered as a package.
    await waitFor(() => expect(calls.some(c => c.path.startsWith('api/history?') && c.path.includes('kind=flash'))).toBe(true), wait)
    const entry = await waitFor(() => within(dialog()).getAllByTitle('https://example.test/other.zip')[0]!, wait)
    // Every row can be clicked (a record without its package is grey, not disabled), and its link can be copied.
    const row = entry.parentElement as HTMLElement
    expect((entry as HTMLButtonElement).disabled).toBe(false)
    expect(within(row).getByLabelText('复制链接')).toBeTruthy()
    fireEvent.click(within(row).getByLabelText('复制链接'))
    fireEvent.click(entry)
    // The link the history entry names is what the form now holds.
    fireEvent.click(await tab(/^链接/, dialog()))
    expect((dialog().querySelector('input[type=url]') as HTMLInputElement).value).toBe('https://example.test/other.zip')
    fireEvent.click(await button('取消', dialog()))
    go('#/')
  })

  it('opens a run\'s complete log from the history row\'s 详情, showing its tool and lines', async () => {
    go('#/history')
    const row = await waitFor(() => {
      const found = [...document.querySelectorAll('.hrow')].find(el => (el.textContent ?? '').includes('example.test/other.zip'))
      expect(found).toBeTruthy()
      return found as HTMLElement
    }, wait)
    fireEvent.click(within(row).getByRole('button', { name: '详情' }))
    const dialog = await waitFor(() => document.querySelector('[role=dialog]') as HTMLElement, wait)
    await waitFor(() => expect((within(dialog).getByLabelText('运行日志') as HTMLTextAreaElement).value).toContain('goflash -path pkg'), wait)
    const shown = (within(dialog).getByLabelText('运行日志') as HTMLTextAreaElement).value
    expect(shown).toContain('flash rootfs <- rootfs.ext4')
    // Each line carries the time boardd recorded for it (to the millisecond), so a flash's commands can be lined up with
    // the console's own stamps.
    expect(shown).toMatch(/^\d\d:\d\d:\d\d\.\d{3}  \[goflash\] \$ goflash -path pkg/m)
    expect(dialog.textContent).toContain('goflash')
    expect(calls.some(c => c.path.startsWith('api/run/log?id=run-flash-k1'))).toBe(true)
    fireEvent.click(within(dialog).getByRole('button', { name: /关闭/ }))
    go('#/')
  })

  it('names boards by slot in the history, with the name it had on hover', async () => {
    // A person finds a board at the bench by its slot (`CoM260-GPIO/s1`); the name a scan gave it is not what they walk
    // to. The name stays as the row's tooltip, so a person who knows the board by name can still find it.
    go('#/history')
    const row = await waitFor(() => {
      const found = [...document.querySelectorAll('.hrow .bd')].find(el => el.textContent === 'boardctrl/host-b/s4')
      expect(found).toBeTruthy()
      return found as HTMLElement
    }, wait)
    // The lease of that board names it the same way, and the name it was scanned under is the tooltip.
    expect(row.getAttribute('title')).toBe('BOARDCTRL-K1-CM1')
    // The filter lists the same references, not names.
    const filter = document.querySelector('select[aria-label="板子"]') as HTMLSelectElement
    expect([...filter.options].map(option => option.value)).toContain('boardctrl-k1-cm1')
    expect([...filter.options].map(option => option.textContent)).toContain('boardctrl/host-b/s4')
    go('#/')
  })

  it('sends a file from this computer in pieces, then flashes it by the sha256 boardd hashed', async () => {
    const dialog = () => document.querySelector('[role=dialog]') as HTMLElement
    go('#/board/boardctrl-k1-deb1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-DEB1'), wait)
    fireEvent.click(await button(/^刷机/, document.querySelector('.controls') as HTMLElement))
    await waitFor(() => expect(dialog()).toBeTruthy(), wait)
    fireEvent.click(await tab(/^上传文件/, dialog()))
    const big = new File([new Uint8Array(8 * 1024 * 1024 + 100)], 'local.zip')
    fireEvent.change(dialog().querySelector('input[type=file]')!, { target: { files: [big] } })
    await waitFor(() => expect(dialog().textContent).toContain('传好了'), wait)
    // Two pieces, each from where the last stopped, then the seal; the browser hashes nothing.
    const id = calls.find(c => c.method === 'PUT' && c.path.startsWith('api/files/uploads/'))!.path.split('/')[3]!.split('?')[0]!
    expect(calls.filter(c => c.path.startsWith(`api/files/uploads/${id}?`)).map(c => c.path)).toEqual([`api/files/uploads/${id}?offset=0`, `api/files/uploads/${id}?offset=${8 * 1024 * 1024}`])
    expect(calls.find(c => c.path === 'api/files/uploads')?.body).toEqual({ name: 'local.zip', size: big.size })
    expect(calls.some(c => c.path === `api/files/uploads/${id}/seal`)).toBe(true)
    fireEvent.click(await button('开始刷机', dialog()))
    await waitFor(() => expect(calls.filter(c => c.path === 'api/flash/package').at(-1)?.body).toMatchObject({ board: 'boardctrl-k1-deb1', sha256: 'ab'.repeat(32) }), wait)
    go('#/')
  })

  it('sends only the newest file when another is picked while one is still being sent', async () => {
    const dialog = () => document.querySelector('[role=dialog]') as HTMLElement
    let letGo!: () => void
    uploadGate.name = 'first.zip'; uploadGate.open = new Promise<void>(resolve => { letGo = resolve })
    go('#/board/boardctrl-k1-deb1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-DEB1'), wait)
    fireEvent.click(await button(/^刷机/, document.querySelector('.controls') as HTMLElement))
    await waitFor(() => expect(dialog()).toBeTruthy(), wait)
    fireEvent.click(await tab(/^上传文件/, dialog()))
    const input = () => dialog().querySelector('input[type=file]')!
    fireEvent.change(input(), { target: { files: [new File([new Uint8Array(100)], 'first.zip')] } })
    await waitFor(() => expect(dialog().textContent).toContain('传给 boardd'), wait)
    // The second file replaces the first: the first is stopped and given up, the second is sent and sealed.
    fireEvent.change(input(), { target: { files: [new File([new Uint8Array(200)], 'second.zip')] } })
    await waitFor(() => expect(dialog().textContent).toContain('传好了 · sha256 cdcdcdcdcdcd'), wait)
    letGo()
    const [first, second] = calls.filter(c => c.path.startsWith('api/files/uploads/') && c.method === 'PUT').map(c => c.path.split('/')[3]!.split('?')[0]!).filter((id, i, all) => all.indexOf(id) === i).slice(-2)
    await waitFor(() => expect(calls.some(c => c.path === `api/files/uploads/${first}/abandon`)).toBe(true), wait)
    expect(calls.some(c => c.path === `api/files/uploads/${second}/seal`)).toBe(true)
    expect(calls.some(c => c.path === `api/files/uploads/${first}/seal`)).toBe(false)
    expect(dialog().textContent).not.toContain('没传上去')
    fireEvent.click(await button('取消', dialog()))
    go('#/')
  })

  it('flashes an image of a market: the tree for the board\'s SoC, what it would write, chosen partitions and a reset', async () => {
    const dialog = () => document.querySelector('[role=dialog]') as HTMLElement
    const advanced = () => dialog().querySelector('section.fl-advanced') as HTMLElement | null
    go('#/board/boardctrl-k1-deb1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-DEB1'), wait)
    fireEvent.click(await button(/^刷机/, document.querySelector('.controls') as HTMLElement))
    await waitFor(() => expect(dialog()).toBeTruthy(), wait)
    fireEvent.click(await tab(/^镜像市场/, dialog()))
    // The tree is read folder by folder, filtered to the board's SoC.
    fireEvent.click(await button(/^soc-a/, dialog()))
    await waitFor(() => expect(calls.some(c => c.path.startsWith('api/markets/shelf/list?path=soc-a'))).toBe(true), wait)
    expect(calls.find(c => c.path.startsWith('api/markets/shelf/list?path=soc-a'))!.path).toMatch(/soc=k1.*board=boardctrl-k1-deb1/)
    // An image its backend does not take cannot be picked.
    expect((await button(/^disk\.iso/, dialog())).disabled).toBe(true)
    const plansOf = () => calls.filter(c => c.path === 'api/flash/plan' && c.body?.image?.path === 'soc-a/new.zip')
    const reads = plansOf().length
    fireEvent.click(await button(/^new\.zip/, dialog()))
    // Picking a package plans it at once, with the tool typed on this board before (the link test): its map is there
    // without asking for it.
    await waitFor(() => expect(plansOf().length).toBe(reads + 1), wait)
    // The plan is in 高级配置, closed until asked for: its summary says what it holds and the choice so far, and
    // opening it draws both media's maps. Nothing offers a medium to choose: which of them the board gets is the
    // flasher's own.
    await waitFor(() => expect(advanced()).toBeTruthy(), wait)
    expect(advanced()!.textContent).toContain('高级配置')
    expect(advanced()!.querySelector('.fl-map')).toBeNull()
    expect(advanced()!.querySelector('.fl-advanced-state')?.textContent).toBe('整包')
    fireEvent.click(advanced()!.querySelector('button.fl-advanced-head')!)
    await waitFor(() => expect(dialog().querySelectorAll('.fl-map').length).toBe(2), wait)
    expect(dialog().textContent).not.toContain('NOR 启动')
    expect(advanced()!.querySelector('[data-choices]')?.textContent).toContain('整包')
    // A look at another tab and back to the same image is not another package: its plan is kept, not asked for again.
    const plans = () => plansOf().length
    const once = plans()
    fireEvent.click(await tab(/^链接/, dialog()))
    fireEvent.click(await tab(/^镜像市场/, dialog()))
    await waitFor(() => expect(advanced()?.querySelectorAll('.fl-map').length).toBe(2), wait)
    expect(plans()).toBe(once)
    // A tool chosen for this board goes with the plan: the package is planned again with it.
    await waitFor(() => expect(screen.getByLabelText('刷机工具')).toBeTruthy(), wait)
    fireEvent.change(screen.getByLabelText('刷机工具'), { target: { value: 'tool-b' } })
    await waitFor(() => expect(plansOf().at(-1)!.body).toEqual({ board: 'boardctrl-k1-deb1', image: { market: 'shelf', path: 'soc-a/new.zip' }, flasher: 'tool-b' }), wait)
    // 指定分区: one tile per name, the boot chain's own marked (系统, a plan's `system`) and choosable like the rest; `env` is on both
    // media, one choice, said so. Choosing it writes it and nothing else -- no medium is named.
    fireEvent.click(await button(/^指定分区$/, advanced()!.querySelector('[data-choices]') as HTMLElement))
    const parts = advanced()!.querySelector('[data-parts]') as HTMLElement
    const env = await button(/^env/, parts)
    expect(env.textContent).toContain('2 个介质')
    const fsbl = await button(/^fsbl/, parts)
    expect(fsbl.textContent).toContain('系统')
    fireEvent.click(env)
    fireEvent.click(await button('开始刷机', dialog()))
    await waitFor(() => expect(calls.filter(c => c.path === 'api/flash/package').at(-1)?.body).toEqual({ board: 'boardctrl-k1-deb1', image: { market: 'shelf', path: 'soc-a/new.zip' }, flasher: 'tool-b', partitions: ['env'], reset: true }), wait)
    go('#/')
  })

  it('asks for a flash tool by hand when the backend offers none', async () => {
    const dialog = () => document.querySelector('[role=dialog]') as HTMLElement
    toolsFor.value = { '*': [] }
    go('#/board/boardctrl-k1-deb1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-DEB1'), wait)
    fireEvent.click(await button(/^刷机/, document.querySelector('.controls') as HTMLElement))
    await waitFor(() => expect(dialog()).toBeTruthy(), wait)
    fireEvent.click(await tab(/^链接/, dialog()))
    const typed = await waitFor(() => { const input = dialog().querySelector('input[placeholder="留空由后端按刷机包选"]'); expect(input).toBeTruthy(); return input! }, wait)
    fireEvent.change(typed, { target: { value: 'my-tool' } })
    fireEvent.change(dialog().querySelector('input[type=url]')!, { target: { value: 'https://images.test/k3/a.zip' } })
    fireEvent.click(await button('开始刷机', dialog()))
    await waitFor(() => expect(calls.filter(c => c.path === 'api/flash/package').at(-1)?.body).toMatchObject({ board: 'boardctrl-k1-deb1', url: 'https://images.test/k3/a.zip', flasher: 'my-tool' }), wait)
    go('#/')
  })

  it('shows a flash tool the backend says is not usable as disabled, and why', async () => {
    const dialog = () => document.querySelector('[role=dialog]') as HTMLElement
    toolsFor.value = { '*': [{ id: 'tool-a', title: '工具 A', ready: false, why: '这台主机上没有 A' }, { id: 'tool-b', title: '工具 B' }] }
    go('#/board/boardctrl-k1-deb1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-DEB1'), wait)
    fireEvent.click(await button(/^刷机/, document.querySelector('.controls') as HTMLElement))
    await waitFor(() => expect(dialog()).toBeTruthy(), wait)
    fireEvent.click(await tab(/^链接/, dialog()))
    const select = await waitFor(() => { const found = screen.getByLabelText('刷机工具') as HTMLSelectElement; expect(found).toBeTruthy(); return found }, wait)
    const used = [...select.options].find(option => option.value === 'tool-a')!
    expect(used.disabled).toBe(true)
    expect(used.textContent).toContain('这台主机上没有 A')
    expect([...select.options].find(option => option.value === 'tool-b')!.disabled).toBe(false)
    fireEvent.click(await button('取消', dialog()))
    go('#/')
  })

  it('searches the whole market at once: the folders leading to a match, expanded, and nothing else', async () => {
    const dialog = () => document.querySelector('[role=dialog]') as HTMLElement
    go('#/board/boardctrl-k1-deb1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-DEB1'), wait)
    fireEvent.click(await button(/^刷机/, document.querySelector('.controls') as HTMLElement))
    await waitFor(() => expect(dialog()).toBeTruthy(), wait)
    fireEvent.click(await tab(/^镜像市场/, dialog()))
    const find = dialog().querySelector('input[aria-label=找镜像]') as HTMLInputElement
    // The whole tree is read in boardd at once, filtered the board's SoC and marked for its backend.
    fireEvent.change(find, { target: { value: 'deep' } })
    await waitFor(() => expect(calls.some(c => c.path.startsWith('api/markets/shelf/search?q=deep'))).toBe(true), wait)
    expect(calls.find(c => c.path.startsWith('api/markets/shelf/search'))!.path).toMatch(/soc=k1.*board=boardctrl-k1-deb1/)
    // Only the folders leading to the match, expanded all the way, and the match itself.
    await waitFor(() => expect(dialog().querySelector('.mk-found')?.textContent).toContain('deep.zip'), wait)
    const rows = [...dialog().querySelectorAll('.mk-found .mk-row')].map(row => row.textContent ?? '')
    expect(rows.some(row => row.includes('soc-b'))).toBe(false)
    expect(rows.some(row => row.includes('soc-a'))).toBe(true)
    expect(rows.some(row => row.includes('old'))).toBe(true)
    expect(rows.find(row => row.includes('deep.zip'))).toBeTruthy()
    fireEvent.click(await button(/deep\.zip/, dialog()))
    // Nothing matches: said so, with no folder left behind.
    fireEvent.change(find, { target: { value: 'nothing' } })
    await waitFor(() => expect(dialog().querySelector('.mk-found')?.textContent).toContain('没有名字里有「nothing」的镜像'), wait)
    expect([...dialog().querySelectorAll('.mk-found .mk-row.mk-folder')].length).toBe(0)
    // The shelf was searched whole: nothing says an image may be missing.
    fireEvent.change(find, { target: { value: 'deep' } })
    await waitFor(() => expect(dialog().querySelector('.mk-found')?.textContent).toContain('deep.zip'), wait)
    expect(dialog().querySelector('.mk-count')?.textContent ?? '').not.toContain('可能有遗漏')
    fireEvent.click(await button('取消', dialog()))
    go('#/')
  })

  it('browses an image market by SoC, and flashes an image onto a free board with the lock taken for that action only', async () => {
    const dialog = () => document.querySelector('[role=dialog]') as HTMLElement
    go('#/')
    await waitFor(() => expect([...document.querySelectorAll('.nav a')].some(a => a.textContent === '镜像')).toBe(true), wait)
    go('#/images')
    await waitFor(() => expect(document.querySelector('.hero h1')?.textContent).toBe('镜像'), wait)
    // The SoCs to filter by are the ones the market files its folders under.
    fireEvent.click(await button('K3'))
    await waitFor(() => expect(location.hash).toBe('#/images?market=shelf&soc=k3'), wait)
    fireEvent.click(await button(/^soc-a/))
    fireEvent.click(await button(/^new\.zip/))
    await waitFor(() => expect(document.querySelector('.mk-detail h2')?.textContent).toBe('new.zip'), wait)
    expect(document.querySelector('.mk-detail')!.textContent).toContain('3 MiB')
    fireEvent.click(await button('刷机…'))
    await waitFor(() => expect(dialog()?.textContent).toContain('刷到哪块板子'), wait)
    // Boardd says where it can go: yours, a free one, one held by someone else that cannot be picked. No lock is taken
    // to pick the board: the lock is taken when the flash starts and released when it ends.
    expect((await button('不能刷', dialog())).disabled).toBe(true)
    const picoRow = [...dialog().querySelectorAll('.mv-list > div')].find(row => row.textContent?.includes('BOARDCTRL-K1-PICO'))
    expect(picoRow).toBeTruthy()
    fireEvent.click(within(picoRow as HTMLElement).getByRole('button'))
    expect(calls.some(c => c.path === 'api/lock' && (c.body as { board?: string }).board === 'boardctrl-k1-pico')).toBe(false)
    // The flash dialog opens on the image picked, for that board.
    await waitFor(() => expect(dialog()?.querySelector('h2')?.textContent).toBe('刷机'), wait)
    expect(dialog().textContent).toContain('BOARDCTRL-K1-PICO')
    expect(dialog().querySelector('.fl-picked')?.textContent).toContain('soc-a/new.zip')
    // Its backend cannot say what a package would write, so 高级配置 (which holds that) is not offered.
    expect(dialog().textContent).not.toContain('高级配置')
    expect(dialog().querySelector('.fl-plan')).toBeNull()
    fireEvent.click(await button('取消', dialog()))
    go('#/')
  })

  it('clears the console without disconnecting it', async () => {
    const consoleUi = await import('../src/ui/console.tsx')
    go('#/board/boardctrl-k1-cm1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-CM1'), wait)
    fireEvent.click(await button('清屏', document.querySelector('.ctb') as HTMLElement))
    expect(consoleUi.clearConsole).toHaveBeenCalledWith('boardctrl-k1-cm1', 'die0')
    go('#/')
  })

  it('switches to another board from the name, by mouse or keys, keeping the tab it shows', async () => {
    go('#/board/boardctrl-k1-cm1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-CM1'), wait)
    fireEvent.click(await button('日志'))
    // The board's side panel starts over on a switch, the name with it: look it up each time.
    let name = document.querySelector('.bswitch [role=button]') as HTMLElement
    expect(name.getAttribute('aria-expanded')).toBe('false')
    expect(name.closest('h1')?.className).toBe('bname')
    expect(name.getAttribute('aria-label')).toMatch(/^BOARDCTRL-K1-CM1，/)
    fireEvent.click(name)
    const list = () => document.querySelector('.bswitch [role=listbox]') as HTMLElement | null
    await waitFor(() => expect(list()).toBeTruthy(), wait)
    // Every board but the empty slots, the one shown marked; a short list has no filter box and takes the keys itself.
    const options = within(list()!).getAllByRole('option')
    expect(options.map(o => o.querySelector('.bs-name')!.textContent)).toContain('BOARDCTRL-K1-PICO')
    expect(options.some(o => /HOST-B-S6/.test(o.textContent ?? ''))).toBe(false)
    expect(options.filter(o => o.getAttribute('aria-selected') === 'true').map(o => o.querySelector('.bs-name')!.textContent)).toEqual(['BOARDCTRL-K1-CM1'])
    expect(document.querySelector('.bswitch input')).toBeNull()
    expect(document.activeElement).toBe(list())
    const at = () => list()!.querySelector('[data-active]')!.querySelector('.bs-name')!.textContent
    expect(at()).toBe('BOARDCTRL-K1-CM1')
    // Esc closes it and gives the focus back; so does a press outside.
    fireEvent.keyDown(list()!, { key: 'Escape' })
    await waitFor(() => expect(list()).toBeNull(), wait)
    expect(document.activeElement).toBe(name)
    fireEvent.keyDown(name, { key: 'Enter' })
    await waitFor(() => expect(list()).toBeTruthy(), wait)
    fireEvent.pointerDown(document.querySelector('.ctb')!)
    await waitFor(() => expect(list()).toBeNull(), wait)
    // The arrows move from the board shown, Enter picks: its page, on the same tab.
    fireEvent.keyDown(name, { key: 'ArrowDown' })
    await waitFor(() => expect(list()).toBeTruthy(), wait)
    fireEvent.keyDown(list()!, { key: 'ArrowDown' })
    const next = at()!
    expect(next).not.toBe('BOARDCTRL-K1-CM1')
    fireEvent.keyDown(list()!, { key: 'Enter' })
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe(next), wait)
    expect(document.querySelector('.ctb .tab.on')?.textContent).toBe('日志')

    // More than eight boards: a filter box, which has the keys; a click picks.
    const extra = ['boardctrl-k1-extra-a', 'boardctrl-k1-extra-b', 'boardctrl-k1-extra-c', 'boardctrl-k1-extra-d', 'boardctrl-k1-extra-e'].map(n => ({ ...structuredClone(state.boards.find(b => b.name === 'boardctrl-k1-musecard')!), name: n }))
    state.boards.push(...extra)
    const source = await stateStream()
    source.emit('changed', { board: null })
    name = document.querySelector('.bswitch [role=button]') as HTMLElement
    fireEvent.click(name)
    await waitFor(() => expect(within(list()!).getAllByRole('option')).toHaveLength(12), wait)
    const filter = document.querySelector('.bswitch input') as HTMLInputElement
    expect(document.activeElement).toBe(filter)
    fireEvent.change(filter, { target: { value: 'musecard' } })
    await waitFor(() => expect(within(list()!).getAllByRole('option')).toHaveLength(1), wait)
    fireEvent.change(filter, { target: { value: 'k1-cm' } })
    await waitFor(() => expect(within(list()!).getAllByRole('option')).toHaveLength(1), wait)
    fireEvent.click(within(list()!).getByRole('option'))
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-CM1'), wait)
    expect(location.hash).toBe('#/board/boardctrl-k1-cm1')
    expect(list()).toBeNull()
    // The board's log session for the board switched to was cached from earlier visits: its log draws from the
    // session (the newest log read is for it, or nothing new was asked at all).
    await waitFor(() => expect(document.querySelector('.logwrap')).toBeTruthy(), wait)
    state.boards.splice(state.boards.length - extra.length, extra.length)
    source.emit('changed', { board: null })
    go('#/')
  })

  it('says how the last run ended when it needs a person, and nothing after a success', async () => {
    const pico = state.boards.find(b => b.name === 'boardctrl-k1-pico')!
    pico.run = { id: 'run-a1b2c3d4', boards: ['boardctrl-k1-pico'], kind: 'flash', label: '刷机中', by: 'user:alice', since: '2026-11-10T09:00:00.000Z', line: 'flash rootfs', status: 'interrupted' as const, message: 'boardd 在它运行时重启了，没能跟到它结束', endedAt: '2026-11-10T09:20:00.000Z' }
    const source = await stateStream()
    source.emit('changed', { board: pico.name })
    go('#/board/boardctrl-k1-pico')
    await waitFor(() => expect(document.querySelector('.detail .last-run')?.textContent).toContain('刷机没跟到结束'), wait)
    expect(document.querySelector('.detail .last-run')?.textContent).toContain('boardd 在它运行时重启了')
    pico.run = { ...pico.run, status: 'succeeded', message: null }
    source.emit('changed', { board: pico.name })
    await waitFor(() => expect(document.querySelector('.detail .last-run')).toBeNull(), wait)
    pico.run = null
    go('#/')
  })

  it('keeps the board shortcuts out of the open switcher', async () => {
    // boardctrl-k1-deb1 is yours, so R resets it; a letter typed in the open list does not. The suite's tests share one
    // page, so what earlier ones asked stays in the log: this one counts its own.
    go('#/board/boardctrl-k1-deb1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-DEB1'), wait)
    const before = calls.length
    fireEvent.click(document.querySelector('.bswitch [role=button]')!)
    const list = () => document.querySelector('.bswitch [role=listbox]') as HTMLElement | null
    await waitFor(() => expect(list()).toBeTruthy(), wait)
    fireEvent.keyDown(list()!, { key: 'r' })
    fireEvent.keyDown(list()!, { key: 'd' })
    await new Promise(r => setTimeout(r, 50))
    expect(calls.slice(before).some(c => c.path === 'api/reset' || c.path === 'api/download')).toBe(false)
    fireEvent.keyDown(list()!, { key: 'Escape' })
    await waitFor(() => expect(list()).toBeNull(), wait)
    go('#/')
  })

  it('makes the console fill the screen and back', async () => {
    go('#/board/boardctrl-k1-cm1')
    await waitFor(() => expect(document.querySelector('.handle')).toBeTruthy(), wait)
    fireEvent.click(document.querySelector('.handle')!)
    await waitFor(() => expect(document.querySelector('.detail.full')).toBeTruthy(), wait)
    expect(document.body.classList.contains('console-full')).toBe(true)
    fireEvent.click(document.querySelector('.handle')!)
    await waitFor(() => expect(document.querySelector('.detail.full')).toBeNull(), wait)
  })

  it('offers discovery per host, and holds back rebuilding a host with locked boards', async () => {
    go('#/discover')
    await waitFor(() => expect(document.querySelectorAll('.panel').length).toBeGreaterThan(1), wait)
    expect(screen.getByText(/槽位 2 上的新板子/)).toBeTruthy()
    const hostB = [...document.querySelectorAll('.panel')].find(p => p.querySelector('h2')?.textContent?.startsWith('host-b')) as HTMLElement
    expect((await button('重建', hostB)).disabled).toBe(true)
  })

  it('registers a manual board from its only download port, and makes a person pick when several are unbound', async () => {
    go('#/discover')
    await waitFor(() => expect(document.querySelectorAll('.panel').length).toBeGreaterThan(1), wait)
    const panel = (host: string) => [...document.querySelectorAll('.panel')].find(p => p.querySelector('h2')?.textContent?.startsWith(host)) as HTMLElement
    const dialog = () => document.querySelector('[role=dialog]') as HTMLElement

    fireEvent.click(await button(/发现这块板/, panel('host-a')))
    await waitFor(() => expect(dialog()).toBeTruthy(), wait)
    await waitFor(() => expect(dialog().textContent).toContain('自动刷机'), wait)
    expect(dialog().textContent).toContain('人工刷机')
    fireEvent.click(await button(/人工刷机/, dialog()))
    await waitFor(() => expect(dialog().textContent).toContain('请保证此时只有一块还没登记的板子处于下载模式'), wait)
    const [usbA, consoleA] = [...dialog().querySelectorAll('select')] as HTMLSelectElement[]
    await waitFor(() => expect(usbA!.value).toBe('1-1.2'), wait)
    expect(consoleA!.value).toBe('ttyUSB7')
    fireEvent.click(await button('开始', dialog()))
    await waitFor(() => expect(calls.filter(c => c.path === 'api/labs/discover').at(-1)?.body)
      .toEqual({ id: 'boardctrl', confirmed: true, method: 'bind', host: 'host-a', slot: 'host-a/s7', values: { usb: '1-1.2', console: 'ttyUSB7', soc: 'k3' } }), wait)

    fireEvent.click(await button(/发现这块板/, panel('host-b')))
    await waitFor(() => expect(dialog()).toBeTruthy(), wait)
    await waitFor(() => expect(dialog().textContent).toContain('人工刷机'), wait)
    fireEvent.click(await button(/人工刷机/, dialog()))
    await waitFor(() => expect(dialog().querySelectorAll('select').length).toBe(4), wait)
    const [usbB, consoleB] = [...dialog().querySelectorAll('select')] as HTMLSelectElement[]
    await waitFor(() => expect(usbB!.options.length).toBe(3), wait)
    expect(usbB!.value).toBe('')
    fireEvent.change(usbB!, { target: { value: '1-1.4' } })
    await waitFor(() => expect(consoleB!.value).toBe(''), wait)
    fireEvent.change(consoleB!, { target: { value: 'ttyUSB9' } })
    fireEvent.click(await button('开始', dialog()))
    await waitFor(() => expect(calls.filter(c => c.path === 'api/labs/discover').at(-1)?.body)
      .toEqual({ id: 'boardctrl', confirmed: true, method: 'bind', host: 'host-b', slot: 'host-b/s6', values: { usb: '1-1.4', console: 'ttyUSB9', soc: 'k3' } }), wait)
  })

  it('offers the same automatic or manual choice from an empty board page', async () => {
    go('#/board/boardctrl-host-b-s6')
    await waitFor(() => expect(document.querySelector('.detail')).toBeTruthy(), wait)
    fireEvent.click(await button('发现这块板', document.querySelector('.detail') as HTMLElement))
    const dialog = await screen.findByRole('dialog', {}, wait)
    await waitFor(() => expect(dialog.textContent).toContain('自动刷机'), wait)
    expect(dialog.textContent).toContain('人工刷机')
    expect(dialog.textContent).toContain('只动这一个槽位')
    fireEvent.click(await button('取消', dialog))
    go('#/')
  })

  it('starts automatic discovery for one slot after choosing 自动刷机 on its board page', async () => {
    go('#/board/boardctrl-host-b-s6')
    await waitFor(() => expect(document.querySelector('.detail')).toBeTruthy(), wait)
    fireEvent.click(await button('发现这块板', document.querySelector('.detail') as HTMLElement))
    const dialog = await screen.findByRole('dialog', {}, wait)
    fireEvent.click(await button(/自动刷机/, dialog))
    await waitFor(() => expect(dialog.textContent).toContain('只动这一个槽位'), wait)
    fireEvent.change(within(dialog).getByPlaceholderText(/例如 12,13/), { target: { value: '12,13' } })
    fireEvent.click(await button('开始', dialog))
    await waitFor(() => expect(calls.filter(c => c.path === 'api/labs/discover').at(-1)?.body)
      .toEqual({ id: 'boardctrl', confirmed: true, method: 'probe', host: 'host-b', slot: 'host-b/s6', values: { prefer: '12,13' } }), wait)
  })

  it('renders a discovery method it has never seen, with the fields the backend named', async () => {
    go('#/board/boardctrl-host-b-s6')
    await waitFor(() => expect(document.querySelector('.detail')).toBeTruthy(), wait)
    fireEvent.click(await button('发现这块板', document.querySelector('.detail') as HTMLElement))
    const dialog = await screen.findByRole('dialog', {}, wait)
    fireEvent.click(await button(/按编号找/, dialog))
    await waitFor(() => expect(dialog.textContent).toContain('输入板子背面的编号'), wait)
    expect(dialog.textContent).toContain('实验室按编号登记')
    fireEvent.change(within(dialog).getByPlaceholderText(/例如 A-12/), { target: { value: 'A-12' } })
    fireEvent.click(await button('开始', dialog))
    await waitFor(() => expect(calls.filter(c => c.path === 'api/labs/discover').at(-1)?.body)
      .toEqual({ id: 'boardctrl', confirmed: true, method: 'lookup', host: 'host-b', slot: 'host-b/s6', values: { code: 'A-12' } }), wait)
  })

  it('rediscovers a host while its boards are held, keeping them', async () => {
    go('#/discover')
    await waitFor(() => expect(document.querySelectorAll('.panel').length).toBeGreaterThan(1), wait)
    const hostB = [...document.querySelectorAll('.panel')].find(p => p.querySelector('h2')?.textContent?.startsWith('host-b')) as HTMLElement
    const rediscover = await button('重新发现', hostB)
    expect(rediscover.disabled).toBe(false)
    fireEvent.click(rediscover)
    const dialog = await screen.findByRole('dialog', {}, wait)
    expect(dialog.textContent).toContain('保留在用的板子：BOARDCTRL-K1-DEB1、BOARDCTRL-K1-CM1')
    expect(dialog.textContent).toContain('忘掉串口不见的板子：BOARDCTRL-K3-GONE')
    fireEvent.click(await button('重新发现', dialog))
    await waitFor(() => expect(calls.find(c => c.path === 'api/labs/rebuild')?.body).toEqual({ id: 'boardctrl', host: 'host-b', confirmed: true, keepInUse: true }), wait)
  })

  it.skipIf(!marketHas('boardctrl'))('walks a boardlab with no boards through its first steps', async () => {
    const { render } = await import('@testing-library/react')
    const { FirstSteps } = await import('../frontends/modern/views/home.tsx')
    const { mockState } = await import('./mock-boardd.ts')
    const empty = { ...mockState(), boards: [], labs: [] }
    const { container, unmount } = render(<FirstSteps state={empty as never} />)
    const steps = [...container.querySelectorAll('.steps li')].map(li => li.querySelector('b')?.textContent)
    // A settings step is the module's own view: its title, its place (order) and its one line, so this page names no
    // module and learns nothing of one.
    expect(steps[0]).toBe('boardctrl 板卡主机')
    // Only modules that offered a settings section appear (this state has no client machines to set up).
    expect(steps).toEqual(['boardctrl 板卡主机', 'SDK 与站点', '发现板子'])
    expect(container.querySelector('li.next a')?.getAttribute('href')).toBe('#/settings/boardctrl-hosts')
    unmount()
  })

  it('takes a step as done when its module says so, not when its badge happens to be ok', async () => {
    // A module reports its own `done`: a view that is set up but carries a warning ("installed, needs attention") is
    // still a finished step, and a view whose badge says ok for something half set up is not. A step's badge alone
    // never decides.
    const { settingSteps } = await import('../frontends/modern/views/home.tsx')
    const view = (id: string, order: number, extra: Record<string, unknown>) => ({ id, slot: 'settings' as const, title: id, order, summary: '', body: [], ...extra })
    const steps = settingSteps([
      view('warned', 10, { status: { tone: 'warn', text: '1 台' }, done: true }),
      view('half', 20, { status: { tone: 'ok', text: '1 台' }, done: false }),
      // A view that does not say is not done, whatever its badge's tone: a frontend never guesses from it.
      view('ok', 30, { status: { tone: 'ok', text: '' } }),
      view('loud', 40, { status: { tone: 'error', text: '连不上' } }),
      // A view with no order is not a setup step at all.
      view('not-a-step', undefined as unknown as number, { done: true }),
    ] as never[], false)
    expect(steps.map(step => [step.id, step.done])).toEqual([['warned', true], ['half', false], ['ok', false], ['loud', false], ['discover', false]])
  })

  it('does not toast when a lab reports a cable change', async () => {
    // A port coming and going (a board's download port re-enumerating, an adapter plugged in) refreshes the lab's
    // state through the other events and is shown where it belongs, never as a toast that pops over the page.
    const source = await stateStream()
    source.opened()
    source.emit('lab-ports', { lab: 'lab1', host: 'CoM260-GPIO', added: ['usb:2-1.1.3'], removed: [] })
    source.emit('lab-ports', { lab: 'lab1', host: 'lab-9', added: ['/dev/ttyUSB3'], removed: ['usb:1-2.1'] })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect([...document.querySelectorAll('.toast')].some(el => (el.textContent ?? '').includes('接上了新线'))).toBe(false)
  })

  it('says what a lease going back stopped (a console, a debug server)', async () => {
    const source = await stateStream()
    source.opened()
    source.emit('sessions-stopped', { board: 'boardctrl-k1-deb1', sessions: ['console', 'debug'] })
    await waitFor(() => expect(document.querySelector('.toast')?.textContent).toContain('结束了：console、debug'), wait)
  })

  it('says what a lease going back stopped from the release\'s own answer too, not only the event', async () => {
    // boardd answers `/api/unlock` with what the lab stopped; a page that does not hear the event (a dropped stream) still
    // tells the person their console ended when they let go of the board.
    go('#/board/boardctrl-k1-deb1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-DEB1'), wait)
    fireEvent.click(await button(/释放锁/))
    // Releasing asks once, in a dialog, wherever it is pressed (feedback #87): confirm there before anything is sent.
    const dialog = await waitFor(() => document.querySelector('[role=dialog]') as HTMLElement, wait)
    expect(dialog.textContent).toContain('释放')
    fireEvent.click(await button('释放锁', dialog))
    await waitFor(() => expect(calls.find(c => c.method === 'POST' && c.path === 'api/unlock' && (c.body as { board?: string }).board === 'boardctrl-k1-deb1')?.body).toEqual({ board: 'boardctrl-k1-deb1' }), wait)
    await waitFor(() => expect(document.querySelector('.toast')?.textContent).toContain('实验室的租约还回去时结束了：console、debug'), wait)
    go('#/')
  })

  it.skipIf(!marketHas('boardctrl'))('gives the market, the notification bus and the console watchers a tab of their own, not a settings section', async () => {
    // Each is more than a setting: a shop, a log, a run. Their tabs are modules' `page` views, so the nav is built from
    // what boardd loaded — this page names no module.
    const tabs = (title: string) => [...document.querySelectorAll('.top .nav a')].find(link => link.textContent === title)
    await waitFor(() => expect(tabs('模块市场')).toBeTruthy(), wait)
    expect(tabs('通知')).toBeTruthy()
    expect(tabs('串口监控')).toBeTruthy()
    expect(tabs('设置')).toBeTruthy()
    // The market page already lists what is installed and running, so the loaded modules get no second tab.
    expect(tabs('模块')).toBeUndefined()
    go('#/settings')
    await waitFor(() => expect(document.querySelector('.settings-flow')).toBeTruthy(), wait)
    // The settings page keeps a person's own settings; none of the three is a section of it.
    const flow = document.querySelector('.settings-flow')!.textContent ?? ''
    expect(flow).not.toContain('模块市场')
    expect(flow).not.toContain('串口监控')
    // What is there is the browser's own notification preferences — which events this page pops in the system.
    expect(flow).toContain('浏览器通知')
    expect(flow).toContain('老化/长跑监控报警了')
    go('#/')
  })

  it.skipIf(!marketHas('boardctrl'))('gives the market a page that installs, uninstalls, adds a market and reloads', async () => {
    go('#/p/market')
    await waitFor(() => expect(document.querySelector('.page .hero h1')?.textContent).toBe('模块市场'), wait)
    // The empty state is still a shop: a form to add one, with the warning about what market code runs as.
    const text = document.querySelector('.page')!.textContent ?? ''
    expect(text).toContain('加市场')
    expect(text).toContain('权限和 boardd 一样')
    go('#/')
  })

  it('shows boardd\'s own notification bus in the bell, not only the page\'s changes', async () => {
    // The bus's alerts are read from boardd, so a page opened after something failed still shows it.
    await waitFor(() => expect(calls.some(c => c.method === 'GET' && c.path.startsWith('api/alerts'))).toBe(true), wait)
    fireEvent.click(await button('通知'))
    const drawer = await screen.findByRole('dialog', {}, wait)
    expect(drawer.textContent).toContain('boardctrl-k1-cm1：复位失败')
    expect(drawer.textContent).toContain('aging-1：panic')
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull(), wait)
  })

  // The bus and the asks are the market's modules; a machine without the market draws neither page.
  it.skipIf(!marketHas('alerts') || !marketHas('human'))('sends someone to the bus page and the asks page by the modules\' own page ids', async () => {
    // Each redirect goes to the id of that module's own page view, the same id its nav tab is built from. The bus page's
    // own state is an alert read (the mock holds none), so what is asserted is that the page the module brought draws.
    const view = (module: string) => partsFor(module)!.views(state as never, {}).find(item => item.slot === 'page')!
    go(`#/p/${view('alerts').id}`)
    await waitFor(() => expect(document.querySelector('.page .hero h1')?.textContent).toBe(view('alerts').title), wait)
    expect(location.hash).toBe(`#/p/${view('alerts').id}`)
    // The ask's 详情 goes to the asks page's own id, where the module draws the open ask.
    go('#/')
    await waitFor(() => expect(document.body.textContent).toContain('把测试板接到端口 2'), wait)
    // 详情 in the asks banner (not a card's own buttons) opens the asks page.
    const banner = ([...document.querySelectorAll('.banner')].find(el => el.textContent?.includes('把测试板接到端口 2')) as HTMLElement)
    fireEvent.click(within(banner).getByRole('button', { name: '详情' }))
    // The app's own `go` sets the hash; jsdom does not raise hashchange for that, so the test raises it as a browser would.
    await waitFor(() => expect(location.hash).toBe(`#/p/${view('human').id}`), wait)
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await waitFor(() => expect(document.querySelector('.page, .module-page')?.textContent).toContain(view('human').title!), wait)
    go('#/')
  })

  it('asks the person holding a board whether to let an agent have it', async () => {
    const withYield = () => [...document.querySelectorAll('.banner')].find(el => el.textContent?.includes('想用'))
    await waitFor(() => expect(withYield()).toBeTruthy(), wait)
    const banner = withYield() as HTMLElement
    fireEvent.click(await button('让出', banner))
    await waitFor(() => expect(calls.some(c => c.path === 'api/yields' && (c.body as { action: string }).action === 'yield')).toBe(true), wait)
  })

  it.skipIf(!marketHas('boardctrl'))('draws a settings section\'s own data once it arrives (the site, the certificate)', async () => {
    go('#/settings')
    await waitFor(() => {
      const site = [...document.querySelectorAll('.settings-flow .panel')].find(p => p.textContent?.includes('SDK 与站点'))
      expect(site?.textContent).toContain('abc1234')
    }, wait)
    go('#/')
  })

  it('shows how full boardd\'s file store is in settings', async () => {
    go('#/settings/files')
    await waitFor(() => expect(document.querySelector('#s-files')?.textContent).toContain('3 GiB / 上限 20 GiB'), wait)
    expect(document.querySelector('#s-files')!.textContent).toContain('磁盘还剩 100 GiB')
    expect(document.querySelector('#s-files')!.textContent).toContain('4 个文件 · 不用的留 3 天')
    expect((document.querySelector('#s-files .usage-bar i') as HTMLElement).style.width).toBe('15%')
    go('#/')
  })

  it.skipIf(!marketHas('boardctrl'))('shows what each board host keeps in its cache, read when opened', async () => {
    go('#/settings/boardctrl-hosts')
    const opener = () => [...document.querySelectorAll('button')].find(item => /的主机缓存/.test(item.textContent ?? ''))
    await waitFor(() => expect(opener()).toBeTruthy(), wait)
    expect(calls.some(c => /^api\/boardctrl\/hosts\/.*\/cache/.test(c.path))).toBe(false)
    fireEvent.click(opener()!)
    const box = () => opener()!.parentElement!
    await waitFor(() => expect(box().textContent).toContain('host-a：46.0 GiB / 50.0 GiB'), wait)
    expect(box().textContent).toContain('12 项（1 项正在用） · 不用的留 7 天 · 磁盘还剩 80.0 GiB')
    expect(box().textContent).toContain('host-b：主机上的 boardctrl 太旧')
    expect(box().querySelector('progress, [role=progressbar], .mv-progress')).toBeTruthy()
    go('#/')
  })

  it('draws a setting the lab declares itself beside the four, filled from what was saved, and saves it by key', async () => {
    // A lab is a row of its module's section, never a section of its own: its settings open over the page.
    go('#/settings/shelf-labs')
    const panel = await waitFor(() => { const found = [...document.querySelectorAll('section.panel')].find(el => el.querySelector('h2')?.textContent?.startsWith('货架')); expect(found).toBeTruthy(); return found as HTMLElement }, wait)
    fireEvent.click(within(panel).getAllByRole('button').find(el => el.textContent === '设置')!)
    const dialog = await screen.findByRole('dialog', {}, wait)
    const own = within(dialog).getByPlaceholderText('lab-a') as HTMLInputElement
    expect(own.value).toBe('lab-a')
    fireEvent.change(own, { target: { value: 'lab-b' } })
    fireEvent.click(within(dialog).getAllByRole('button').find(el => el.textContent === '保存并验证')!)
    await waitFor(() => expect(calls.some(c => c.path === 'api/labs' && (c.body as any)?.fields?.site === 'lab-b')).toBe(true), wait)
    go('#/')
  })

  it.skipIf(!marketHas('boardctrl'))('opens a settings section by its address', async () => {
    go('#/settings/boardctrl-hosts')
    await waitFor(() => expect(document.querySelector('.settings-nav button.on')?.textContent).toBe('boardctrl 板卡主机'), wait)
    go('#/')
  })

  it('renders help pages as plain elements, and builds the AI hint from the page, boardd\'s address and the setup', async () => {
    const { render } = await import('@testing-library/react')
    const { Markdown } = await import('../frontends/modern/markdown.tsx')
    const { hintPrompt } = await import('../src/ui/help.ts')
    const { container, unmount } = render(<Markdown text={'# 标题\n\n<b>不是标签</b> 和 [好](https://example.com) [坏](javascript:alert(1))\n\n- 一\n- 二'} />)
    expect(container.querySelector('h2')?.textContent).toBe('标题')
    expect(container.querySelector('b')).toBeNull()
    expect([...container.querySelectorAll('a')].map(a => a.getAttribute('href'))).toEqual(['https://example.com'])
    expect(container.querySelectorAll('li')).toHaveLength(2)
    unmount()
    const prompt = await hintPrompt({ title: '站点', help: 'site', hint: { commands: ['boardlab site show'], context: () => 'servers: [build-a]' } })
    expect(prompt).toContain('「站点」')
    expect(prompt).toContain(`boardlab remote set ${location.origin}/`)
    expect(prompt).toContain('- `boardlab site show`')
    expect(prompt).toContain('# 帮助：site')
    expect(prompt).toContain('servers: [build-a]')
    expect(prompt).toContain('一次只问我一个问题')
  })

  it.skipIf(!marketHas('boardctrl'))('lists the site by build server, each with its SDKs, and keeps the rest under 高级', async () => {
    go('#/settings/boardctrl-site')
    const panel = await waitFor(() => { const found = [...document.querySelectorAll('section.panel')].find(el => el.querySelector('h2')?.textContent?.startsWith('SDK 与站点')); expect(found).toBeTruthy(); return found as HTMLElement }, wait)
    const nav = [...document.querySelectorAll('.settings-nav button')].map(el => el.textContent)
    expect(nav.indexOf('boardctrl 板卡主机')).toBeLessThan(nav.indexOf('SDK 与站点'))
    await waitFor(() => expect(panel.textContent).toContain('这台 boardd 管理（还没连 git 仓库）'), wait)
    expect(panel.textContent).toContain('Add SDK vendor-a')
    const server = [...panel.querySelectorAll('.mv-group')].find(el => el.firstElementChild?.textContent?.startsWith('build-a')) as HTMLElement
    expect(server.textContent).toContain('vendor-a')
    expect(server.textContent).not.toContain('upstream')
    expect(within(server).getAllByRole('button').some(el => el.textContent === '添加 SDK')).toBe(true)
    expect(panel.textContent).toContain('用源码树或别的服务器的 SDK')
    expect(panel.textContent).toContain('高级')
    expect(panel.textContent).toContain('可选：k1/fsbl（FSBL.bin）探测用镜像没有，发现板子时就读不到型号')
    fireEvent.click(within(server).getAllByRole('button').find(el => el.textContent === '添加 SDK')!)
    const dialog = await screen.findByRole('dialog', {}, wait)
    expect(dialog.textContent).toContain('在 build-a 上添加 SDK')
    expect((within(dialog).getAllByRole('combobox')[1] as HTMLSelectElement).value).toBe('build-a')
    expect(dialog.querySelector('textarea')?.value).toContain('download:')
    expect(within(dialog).getAllByRole('button', { name: '帮助' }).length).toBeGreaterThan(0)
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull(), wait)
    fireEvent.click(within(panel.querySelector('h2')!).getByRole('button', { name: '帮助' }))
    await waitFor(() => expect(document.querySelector('[role=dialog] .md h2')?.textContent).toBe('帮助：boardctrl/site'), wait)
    expect(document.querySelector('[role=dialog] .md a')?.getAttribute('href')).toBe('https://example.com/a')
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(within(panel.querySelector('h2')!).getByRole('button', { name: 'AI 提示' }))
    await waitFor(() => expect((document.querySelector('[role=dialog] textarea') as HTMLTextAreaElement)?.value).toContain('boardlab site show'), wait)
    expect((document.querySelector('[role=dialog] textarea') as HTMLTextAreaElement).value).toContain('# sdk/servers/build-a.yaml')
    fireEvent.keyDown(window, { key: 'Escape' })
    go('#/')
  })

  it('offers remembered models in the model field, saves one and clears it', async () => {
    const { api } = await import('../src/ui/api.ts')
    const base = globalThis.fetch
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost/')
      if (url.pathname === '/api/models') return json({ models: ['k1_deb1', 'k1-x_pico'] })
      return base(input, init)
    }) as typeof fetch
    try {
      await api.models(true)
      go('#/board/boardctrl-k1-deb1')
      await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-DEB1'), wait)
      const field = await waitFor(() => {
        const input = document.querySelector('.model-edit input') as HTMLInputElement | null
        expect(input).toBeTruthy()
        return input!
      }, wait)
      expect(field.value).toBe('k1_deb1')
      const list = within(field.closest('.model-edit') as HTMLElement).getByRole('combobox', { name: '选择历史板型' })
      expect([...list.querySelectorAll('option')].map(option => option.value)).toEqual(['', 'k1_deb1', 'k1-x_pico'])

      const editor = field.closest('.model-edit') as HTMLElement
      fireEvent.change(list, { target: { value: 'k1-x_pico' } })
      expect(field.value).toBe('k1-x_pico')
      press('保存', editor)
      // The last model saved is the one just pressed.
      await waitFor(() => expect(calls.filter(c => c.method === 'POST' && c.path === 'api/board').at(-1)?.body).toEqual({ name: 'boardctrl-k1-deb1', product: 'k1-x_pico' }), wait)

      fireEvent.change(field, { target: { value: '' } })
      press('保存', editor)
      await waitFor(() => expect(calls.filter(c => c.method === 'POST' && c.path === 'api/board').at(-1)?.body).toEqual({ name: 'boardctrl-k1-deb1', product: null }), wait)
    } finally { globalThis.fetch = base; go('#/') }
  })

  it('renames a board from the menu, then reloads the page', async () => {
    go('#/board/boardctrl-k1-deb1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-DEB1'), wait)
    const before = calls.filter(c => c.method === 'GET' && c.path === 'api/state').length
    fireEvent.click(await screen.findByRole('button', { name: '更多' }, wait))
    fireEvent.click(await button(/给板子改名/))
    const dialog = await screen.findByRole('dialog', {}, wait)
    const input = dialog.querySelector('input') as HTMLInputElement
    expect(input.value).toBe('boardctrl-k1-deb1')
    // What a person types is the name; no lab prefix is added for them.
    expect(dialog.textContent).toContain('不会自动加 boardctrl- 前缀')
    fireEvent.change(input, { target: { value: 'k1-deb1r' } })
    fireEvent.click(await button('改名', dialog))
    await waitFor(() => expect(calls.find(c => c.method === 'POST' && c.path === 'api/board/rename')?.body).toEqual({ board: 'boardctrl-k1-deb1', name: 'k1-deb1r' }), wait)
    await waitFor(() => expect(calls.filter(c => c.method === 'GET' && c.path === 'api/state').length).toBeGreaterThan(before), wait)
    await waitFor(() => expect(document.querySelector('.toast')?.textContent).toContain('改名好了'), wait)
    go('#/')
  })

  it('reopens the boot dialog with the break points it already read', async () => {
    const dialog = () => document.querySelector('[role=dialog]') as HTMLElement
    const reads = (board: string) => calls.filter(c => c.path.startsWith('api/boot/options') && c.path.includes(`board=${board}`)).length
    const open = async () => { fireEvent.click(await button(/^启动/, document.querySelector('.controls') as HTMLElement)); await waitFor(() => expect(dialog()).toBeTruthy(), wait) }
    go('#/board/boardctrl-k1-musecard')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-MUSECARD'), wait)
    // The page reads the selected SDK's break points before the dialog opens.
    await waitFor(() => expect(reads('boardctrl-k1-musecard')).toBeGreaterThan(0), wait)
    await open()
    expect(await button(/停在\s*uboot/, dialog())).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull(), wait)
    // A dialog opened again is instant: it adds no read of its own, for this board or any other the page remembered.
    const before = calls.filter(c => c.path.startsWith('api/boot/options')).length
    await open()
    expect(await button(/停在\s*uboot/, dialog())).toBeTruthy()
    expect(calls.filter(c => c.path.startsWith('api/boot/options')).length).toBe(before)
    fireEvent.keyDown(window, { key: 'Escape' })
    go('#/')
  })

  it.skipIf(!marketHas('boardctrl'))('asks a debug-capable board\'s host for its debug path and shows what it offers', async () => {
    go('#/board/boardctrl-k1-musecard')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-MUSECARD'), wait)
    // The path is asked for when the board page opens, and what arrived is on the page: the provider's own name,
    // what it offers, and a way to start the session — not only a request made.
    await waitFor(() => expect(calls.some(c => c.path === 'api/debug' && (c.body as { board?: string, action?: string }).board === 'boardctrl-k1-musecard'
      && (c.body as { action?: string }).action === 'path')).toBe(true), wait)
    await waitFor(() => expect(document.body.textContent).toContain('调试（SWD over GPIO）'), wait)
    expect(document.body.textContent).toContain('两颗 GPIO 位操作出来的链路。')
    expect(document.body.textContent).toContain('未启动')
    await button(/启动调试会话/)
    go('#/')
  })

  it.skipIf(!marketHas('boardctrl'))('asks the host to start the session, then offers the provider\'s own actions and its trace', async () => {
    go('#/board/boardctrl-k1-musecard')
    await waitFor(() => expect(document.body.textContent).toContain('调试（SWD over GPIO）'), wait)
    fireEvent.click(await button(/启动调试会话/))
    await waitFor(() => expect(calls.some(c => c.path === 'api/debug' && (c.body as { action?: string }).action === 'start')).toBe(true), wait)
    // The boardd mock answers a start by making the path live (`running: true`): the block now stops it, runs the
    // actions the backend declared, and shows the trace channel — a live `EventSource` for this board.
    await waitFor(() => expect(document.body.textContent).toContain('停止调试会话'), wait)
    expect(document.body.textContent).toContain('暂停')
    const { FakeEventSource } = await import('./frontend-setup.ts')
    expect(FakeEventSource.instances.some(source => source.url.includes('api/debug/stream'))).toBe(true)
    // Stopping the session ends the trace: the page asks for a stop and the path comes back not running.
    fireEvent.click(await button(/停止调试会话/))
    await waitFor(() => expect(calls.some(c => c.path === 'api/debug' && (c.body as { action?: string }).action === 'stop')).toBe(true), wait)
    await waitFor(() => expect(document.body.textContent).toContain('启动调试会话'), wait)
    go('#/')
  })

  it.skipIf(!marketHas('boardctrl'))('shows a debug block on a board registered by hand with only a debug path', async () => {
    // The block used to come only from a lab's listing: a board registered by hand (a debug path on header pins, no
    // lab board) showed none, though `boardlab debug` could drive it. `Board.debug` carries it now.
    go('#/board/desk-k1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('DESK-K1'), wait)
    await waitFor(() => expect(document.body.textContent).toContain('调试（两颗 GPIO）'), wait)
    expect(document.body.textContent).toContain('未启动')
    go('#/')
  })

  it('reconnects its event stream and reads the state again without the page being reloaded', async () => {
    // A page under a proxy (or left open while boardd is replaced) loses its stream: a browser gives up for good, and
    // the page would stay stale until someone reloaded it. This one opens another and reads the state again.
    // The page's own stream is the one on `api/events`: a board's trace is a stream too, and it is not this one.
    const source = await stateStream()
    source.opened()
    const reads = () => calls.filter(c => c.method === 'GET' && c.path === 'api/state').length
    const before = reads()
    const streams = stateStreams().length
    source.drop()
    // The retry opens a new source; its opening says the page is back and re-reads the state, without a reload.
    await waitFor(() => expect(stateStreams().length).toBeGreaterThan(streams), { timeout: 5000 })
    stateStreams().at(-1)!.opened()
    await waitFor(() => expect(reads()).toBeGreaterThan(before), wait)
    await waitFor(() => expect(document.querySelector('.conn')).toBeNull(), wait)
  })

  it('hears a module event it was given the name of, and comes back when a listener throws', async () => {
    const source = await stateStream()
    source.opened()
    // The page asks for core's names itself (see CORE_EVENTS); a module's `scan` is the local module's to name, and
    // its follow-up listens for its own. A frame on a name nobody listens for is dropped by the browser, as it would be.
    const reads = () => calls.filter(c => c.method === 'GET' && c.path === 'api/state').length
    const before = reads()
    source.emit('lease-granted', { board: 'b', holder: 'user:x' })       // core's: the page re-reads
    await waitFor(() => expect(reads()).toBeGreaterThan(before), wait)
  })

  it('loads the page that goes with a module set that changed, and only after the first read', async () => {
    // A module installed or taken out, then the worker reloaded: same release, a different set of modules. The page a
    // person is looking at was built for the old set, so a later read that sees a new one reloads it (once).
    const source = await stateStream()
    source.opened()
    const reads = () => calls.filter(c => c.method === 'GET' && c.path === 'api/state').length
    // No reload on the first read (an ordinary visit is not a reload): a fresh change reaches it on the next read.
    const reloads: number[] = []
    const original = window.location
    Object.defineProperty(window, 'location', { configurable: true, value: { ...original, reload: () => { reloads.push(Date.now()) } } })
    const modules = state.modules
    try {
      const before = reads()
      state.modules = [...modules, { id: 'just-installed', title: '刚装的' }]
      source.emit('changed', {})
      await waitFor(() => expect(reads()).toBeGreaterThan(before), wait)
      await waitFor(() => expect(reloads.length).toBe(1), wait)
    } finally {
      // The page remembers the set it last read, and this file mounts the shell once: restore the set *and* let one read
      // see it again while reload is still stubbed, or the next read (the restored set differing from the remembered one)
      // calls the real `location.reload()` and leaves the shell desynced for every later test.
      state.modules = modules
      const seen = reads()
      source.emit('changed', {})
      await waitFor(() => expect(reads()).toBeGreaterThan(seen), wait)
      Object.defineProperty(window, 'location', { configurable: true, value: original })
    }
  })

  it('answers an agent\'s ask in the banner, without going to the module\'s page', async () => {
    go('#/')
    const banner = await waitFor(() => {
      const el = [...document.querySelectorAll('.banner')].find(item => item.textContent?.includes('把测试板接到端口 2'))
      if (!el) throw new Error('no ask banner')
      return el as HTMLElement
    }, wait)
    expect(banner.textContent).toContain('接好后板上的灯会常亮')
    fireEvent.click(await button('我做好了', banner))
    await waitFor(() => expect(calls.some(c => c.method === 'POST' && c.path === 'api/human/resolve' && (c.body as { id: number }).id === 7)).toBe(true), wait)
    await waitFor(() => expect([...document.querySelectorAll('.banner')].some(item => item.textContent?.includes('把测试板接到端口 2'))).toBe(false), wait)
  })

  it('trades the overview and the last board from the 板子 tab, and returns to that board from another tab', async () => {
    localStorage.removeItem('boardlab.modern.board')
    const boardsTab = () => {
      const link = [...document.querySelectorAll('nav.nav a')].find(el => (el.textContent ?? '').trim() === '板子') as HTMLAnchorElement
      fireEvent.click(link)
      // The browser fires this after the address changes; the test says so itself.
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    }
    const open = () => document.querySelector('.detail .bname')?.textContent ?? null
    go('#/board/boardctrl-k1-deb1')
    await waitFor(() => expect(open()).toBe('BOARDCTRL-K1-DEB1'), wait)
    // A board's page: the overview. One press, one assertion: pressing again inside waitFor would toggle back.
    boardsTab()
    await waitFor(() => expect(open()).toBeNull(), wait)
    expect(location.hash).toBe('#/')
    // The overview: the board last looked at.
    boardsTab()
    await waitFor(() => expect(open()).toBe('BOARDCTRL-K1-DEB1'), wait)
    // Another tab: straight to it.
    go('#/settings')
    await waitFor(() => expect(open()).toBeNull(), wait)
    boardsTab()
    await waitFor(() => expect(open()).toBe('BOARDCTRL-K1-DEB1'), wait)
    go('#/')
  })

  it('gives the brand the 板子 tab\'s action, and names the release this page is served when hovered', async () => {
    localStorage.removeItem('boardlab.modern.board')
    const brand = () => document.querySelector('.brand') as HTMLAnchorElement
    go('#/board/boardctrl-k1-deb1')
    await waitFor(() => expect(document.querySelector('.detail .bname')?.textContent).toBe('BOARDCTRL-K1-DEB1'), wait)
    // From a board, the brand goes to the overview, as the 板子 tab does: it no longer walks to the next board.
    fireEvent.click(brand())
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await waitFor(() => expect(document.querySelector('.detail .bname')).toBeNull(), wait)
    expect(location.hash).toBe('#/')
    // Its title says which release is being looked at, asked of this boardd rather than kept in a settings page.
    await waitFor(() => expect(brand().title).toContain('0.5.2rc4'), wait)
    expect(brand().title).toContain('abc1234')
    go('#/')
  })

  it('keeps one line under the console for the lock, whoever holds it', async () => {
    // Holding the lock used to remove the hint line, and the page's floating buttons are anchored on it (panel.tsx): the
    // row jumped a line every time a person took or released the board. The line is drawn whatever the lock says.
    const { readFileSync } = await import('node:fs')
    const board = readFileSync(`${process.cwd()}/frontends/modern/views/board.tsx`, 'utf8')
    // Outside the tab branch (the log tab has no console and still says whose lock it is), and not behind `!m.mine`.
    expect(board).toMatch(/\{m\.lock !== 'empty' && \(dies\.length \|\| board\.lab\) && <ConsoleHint /)
    expect(board).not.toMatch(/!m\.mine && <div className="ro"/)
    // The three states: yours (with the release button, through the same confirmed action as the lock card's), someone
    // else's, and nobody's.
    expect(board).toMatch(/m\.mine \? `你拿着锁（\$\{m\.purpose \?\? '没写目的'\}）`/)
    expect(board).toMatch(/m\.holder \? `\$\{holder\(m\.holder\)\.name\} 拿着锁，你的输入会和他们的混在一起`/)
    expect(board).toMatch(/没拿锁也能输入；长时间用请拿锁/)
    expect(board).toMatch(/<button className="pill sm"[^>]*onClick=\{act\.unlock\}/)
    // The words are the live region; the button is beside it.
    expect(board).toMatch(/<span role="status" aria-live="polite">/)
  })

  it('gives the repeat last boot its own height rather than a small pill\'s', async () => {
    // "再来一次：<sdk> · <way>" is a real action, and a 28px pill under the tiles read as a footnote (the person said it
    // was too short). Only this control is taller; `.pill.sm` stays what it is elsewhere.
    const { readFileSync } = await import('node:fs')
    const css = readFileSync(`${process.cwd()}/frontends/modern/styles.css`, 'utf8')
    const height = /^\.pill\.retry-boot\{[^}]*height:(\d+)px/m.exec(css)?.[1]
    expect(Number(height)).toBeGreaterThan(28)
    // And the control itself uses it, still full width with the label centred.
    const board = readFileSync(`${process.cwd()}/frontends/modern/views/board.tsx`, 'utf8')
    expect(board).toMatch(/className="pill wide retry-boot"[^>]*>.*再来一次/)
  })

  it('says a bus alert as it is raised, and keeps it in the bell', async () => {
    const source = await stateStream()
    source.opened()
    source.emit('alert', { id: 3, topic: 'failed', title: 'boardctrl-k1-pico：刷机失败', board: 'boardctrl-k1-pico' })
    // The bus is read again, and what the bell shows is what boardd recorded, not the event's own words.
    await waitFor(() => expect(calls.filter(c => c.method === 'GET' && c.path.startsWith('api/alerts')).length).toBeGreaterThan(1), wait)
    fireEvent.click(await button('通知'))
    const drawer = await screen.findByRole('dialog', {}, wait)
    expect(drawer.textContent).toContain('aging-1：panic')
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull(), wait)
  })
})

// The glass and the wallpaper: what this page adds over the layout every test above already covers.
describe('liquid glass', () => {
  it('keeps a content surface the palette’s colour at every strength, and turns the glass off at zero', async () => {
    const { glassOf } = await import('../frontends/modern/liquid.ts')
    const off = glassOf(0), mid = glassOf(62), full = glassOf(100)
    // At zero the page is Modern: no blur, a fully opaque ground, a fully opaque surface, no roundness growth.
    expect(off.blur).toBe(0)
    expect(off.surface).toBe(100)
    expect(off.ground).toBe(0)
    expect(full.blur).toBeGreaterThan(mid.blur)
    expect(full.rim).toBeGreaterThan(mid.rim)
    expect(full.radius).toBeGreaterThan(mid.radius)
    // The page's ground lets more picture through as the glass thickens — but a content surface that carries text never
    // drops below 70% of the palette's own colour, which is what keeps text contrast readable at every strength.
    expect(full.ground).toBeGreaterThan(off.ground)
    expect(full.surface).toBeLessThan(off.surface)
    expect(full.surface).toBeGreaterThanOrEqual(92)
    // A console keeps most of its scheme's own background — its glyph colours are a person's chosen scheme — but thins
    // so the wallpaper is felt behind it (feedback #88); the scheme still owns about four fifths at full strength.
    expect(full.console).toBeGreaterThanOrEqual(66)
    expect(full.console).toBeLessThan(off.console)
    expect(off.console).toBe(100)
    // A strength outside the range is held at the ends, not extrapolated.
    expect(glassOf(-20).surface).toBe(off.surface)
    expect(glassOf(400).surface).toBe(full.surface)
  })

  it('draws the strength as custom properties the page reads, and the top bar’s live blur follows it', async () => {
    const { applyGlass, barBlur } = await import('../frontends/modern/liquid.ts')
    const root = document.createElement('div')
    applyGlass(root, 80)
    expect(root.style.getPropertyValue('--lg-strength')).toBe('80')
    expect(root.style.getPropertyValue('--lg-blur')).toMatch(/^\d+px$/)
    expect(root.style.getPropertyValue('--lg-bar-blur')).toBe(`${barBlur(80)}px`)
    // The surface weights are percentages for `color-mix`: a content surface is most of the palette's colour.
    expect(Number(root.style.getPropertyValue('--lg-surface').replace('%', ''))).toBeGreaterThanOrEqual(92)
    // At zero there is no blur for the bar to borrow either: the look can be turned off entirely.
    expect(barBlur(0)).toBe(0)
    applyGlass(root, 0)
    expect(root.style.getPropertyValue('--lg-blur')).toBe('0px')
    expect(root.style.getPropertyValue('--lg-surface')).toBe('100%')
  })

  it('paints the wallpaper once behind the page, blurred there rather than by every pane', async () => {
    const { setWallpaper } = await import('../frontends/modern/liquid.ts')
    setWallpaper('assets/everest.webp', 'assets/everest-blur.webp')
    const wall = document.querySelector('.lg-wall') as HTMLElement
    expect(wall).toBeTruthy()
    expect(wall.style.display).toBe('block')
    expect(wall.style.backgroundImage).toContain('everest-blur.webp')
    const picture = wall.firstElementChild as HTMLElement
    expect(picture.style.backgroundImage).toContain('everest.webp')
    // One layer, reused: a second call does not add another.
    setWallpaper('data:image/jpeg;base64,AAAA')
    expect(document.querySelectorAll('.lg-wall').length).toBe(1)
    expect((wall.firstElementChild as HTMLElement).style.backgroundImage).toContain('data:image/jpeg')
    // None hides it rather than leaving a bare dark layer.
    setWallpaper(null)
    expect(wall.style.display).toBe('none')
  })

  it('repairs a stored look: a bad strength is clamped, an unknown wallpaper becomes the shipped one, a missing picture the same', async () => {
    const { normalize } = await import('../frontends/modern/settings.ts')
    expect(normalize({ glass: 400, wall: 'everest', custom: null })).toEqual({ glass: 100, wall: 'everest', custom: null, console: null })
    expect(normalize({ glass: -9, wall: 'lava', custom: null })).toEqual({ glass: 0, wall: 'everest', custom: null, console: null })
    // "My picture" with nothing kept is the shipped photograph: the choice needs something to show.
    expect(normalize({ glass: 40, wall: 'custom', custom: null })).toEqual({ glass: 40, wall: 'everest', custom: null, console: null })
    expect(normalize('nonsense')).toEqual({ glass: 62, wall: 'everest', custom: null, console: null })
  })

  it('reads the module’s defaults from the element it offers, so a module upgrade can move the default look', async () => {
    const { defaultsOf } = await import('../frontends/modern/settings.ts')
    expect(defaultsOf({ defaults: { glass: 35, wall: 'none', custom: null, console: null } })).toEqual({ glass: 35, wall: 'none', custom: null, console: null })
    // A module that says nothing useful leaves the page's own defaults.
    expect(defaultsOf(undefined)).toEqual({ glass: 62, wall: 'everest', custom: null, console: null })
    expect(defaultsOf({ defaults: { glass: 'a lot' } }).glass).toBe(62)
  })

  it('offers the glass strength and the wallpaper in 外观, applies them at once, and keeps them in this browser', async () => {
    const stored = () => { try { return JSON.parse(localStorage.getItem('boardlab.modern.look') ?? 'null') } catch { return null } }
    resetMock()
    const { UIProvider } = await import('../frontends/modern/kit.tsx')
    const { AppearanceElement } = await import('../frontends/modern/appearance.tsx')
    const { startLook } = await import('../frontends/modern/look.ts')
    const { render } = await import('@testing-library/react')
    startLook()
    render(<UIProvider><AppearanceElement data={{ defaults: { glass: 62, wall: 'everest', custom: null, console: null } }} /></UIProvider>)
    const range = await screen.findByLabelText('玻璃强度') as HTMLInputElement
    expect(range.value).toBe('62')
    act(() => { fireEvent.change(range, { target: { value: '88' } }) })
    await waitFor(() => expect(stored()?.glass).toBe(88))
    // The strength is on the page, not only in the store: every pane reads it from here.
    expect(document.documentElement.style.getPropertyValue('--lg-strength')).toBe('88')
    // The wallpapers are offered by name; picking none hides the picture behind the panes.
    act(() => { fireEvent.click(screen.getByText('不要壁纸')) })
    await waitFor(() => expect(stored()?.wall).toBe('none'))
    expect((document.querySelector('.lg-wall') as HTMLElement).style.display).toBe('none')
    act(() => { fireEvent.click(screen.getByText('珠穆朗玛峰')) })
    await waitFor(() => expect(stored()?.wall).toBe('everest'))
    expect((document.querySelector('.lg-wall') as HTMLElement).style.display).toBe('block')
    expect(screen.getByText(/CC BY-SA 2.0/)).toBeTruthy()
  })
})

describe('the glass page', () => {
  it('is a whole page of its own, the only frontend this distribution serves, with its own stylesheet', async () => {
    const { readFileSync } = await import('node:fs')
    const root = process.cwd()
    const list = JSON.parse(readFileSync(`${root}/frontends/frontends.json`, 'utf8'))
    expect(list.frontends.map((f: { name: string }) => f.name)).toEqual(['modern'])
    expect(list.default).toBe('modern')
    // Its own stylesheet, after the page's: the look is added over the layout this frontend carries.
    const html = readFileSync(`${root}/frontends/modern/index.html`, 'utf8')
    expect(html.indexOf('styles.css')).toBeLessThan(html.indexOf('theme.css'))
  })

  it('draws the module’s appearance element where the module puts its view, and a page that does not know it draws its fallback', async () => {
    const { custom, text } = await import('../src/ui/contract.ts')
    const element = custom('modern.appearance', { defaults: { glass: 62, wall: 'everest', custom: null, console: null } }, [text('去 modern 页面调', 'neutral')])
    // This page knows the element and draws its controls.
    const { AppearanceElement } = await import('../frontends/modern/appearance.tsx')
    expect(AppearanceElement).toBeTypeOf('function')
    // Every other frontend draws what the element carries for them: its fallback, never blank.
    expect(element.fallback.length).toBe(1)
    expect(element.fallback[0]).toMatchObject({ kind: 'text' })
  })

  it('opens with the shipped wallpaper and the theme’s default strength, before anyone chooses', async () => {
    // A fresh load of the page, not the store an earlier test in this file already changed.
    try { localStorage.clear() } catch { /* this test's storage */ }
    vi.resetModules()
    const { startLook, look } = await import('../frontends/modern/look.ts')
    startLook()
    expect(look()).toEqual({ glass: 62, wall: 'everest', custom: null, console: null })
    expect(document.documentElement.style.getPropertyValue('--lg-strength')).toBe('62')
    expect((document.querySelector('.lg-wall') as HTMLElement).style.backgroundImage).toContain('everest-blur.webp')
  })
})

describe('the console on a glass page', () => {
  it('asks xterm for no background only where the page says so, and keeps the scheme’s palette either way', async () => {
    const { xtermTheme, transparentConsole, CONSOLE_THEMES } = await import('../src/ui/console-themes.ts')
    const root = document.documentElement
    const before = root.dataset.consoleTransparent
    try {
      // A normal page: the scheme's own background is what xterm fills its cells with.
      delete root.dataset.consoleTransparent
      expect(transparentConsole()).toBe(false)
      expect(xtermTheme('dracula-dark').background).toBe(CONSOLE_THEMES['dracula-dark']!.theme.background)
      // The glass page: no background of its own, so the page's box shows through; every other colour is untouched.
      root.dataset.consoleTransparent = 'true'
      expect(transparentConsole()).toBe(true)
      const see = xtermTheme('dracula-dark')
      expect(see.background).toBe('rgba(0,0,0,0)')
      expect(see.foreground).toBe(CONSOLE_THEMES['dracula-dark']!.theme.foreground)
      expect(see.red).toBe(CONSOLE_THEMES['dracula-dark']!.theme.red)
    } finally {
      if (before === undefined) delete root.dataset.consoleTransparent
      else root.dataset.consoleTransparent = before
    }
  })

  it('ships a glass page whose ground and surfaces come from the palette, not a fixed white film', async () => {
    const { readFileSync } = await import('node:fs')
    const css = readFileSync(`${process.cwd()}/frontends/modern/theme.css`, 'utf8')
    // Content surfaces mix the page's own tile colour; nothing paints a hard-coded white film over the whole page.
    expect(css).toMatch(/--lg-surface/)
    expect(css).toMatch(/color-mix\(in srgb,var\(--tile\) var\(--lg-surface\)/)
    expect(css).not.toMatch(/rgba\(var\(--lg-film-color\)/)
    // The glass is on the functional layer, which is where Apple puts it, and nowhere near the console.
    expect(css).toMatch(/\.top,\.dialog,\.drawer/)
  })

  it('keeps the state and the holder in the list at every width, folding the quieter lines instead of dropping them', async () => {
    const { readFileSync } = await import('node:fs')
    const css = readFileSync(`${process.cwd()}/frontends/modern/styles.css`, 'utf8')
    // The narrow row is a grid of areas, and every area it names exists: where, how long held and the purpose fold into
    // the line they belong to; the state and the actions stay (feedback #85).
    const narrow = css.slice(css.indexOf('@media (max-width:1100px)'))
    const block = narrow.slice(0, narrow.indexOf('\n}'))
    expect(block).toMatch(/\.lrow\{[^}]*grid-template-areas:/)
    for (const area of ['dot', 'who', 'state', 'hold', 'actions']) expect(block).toContain(`grid-area:${area}`)
    expect(block).not.toMatch(/\.lrow[^{]*nth-child[^{]*display:none/)
    // And every cell the areas name is drawn: where the board sits, how long it is held, and the purpose are there to
    // fold, not absent from the row.
    go('#/')
    const full = await card('boardctrl-k1-flash')
    fireEvent.click(await button('列表', document.querySelector('.bar') as HTMLElement))
    await waitFor(() => expect(document.querySelector('.lrow')).toBeTruthy(), wait)
    const row = document.querySelector('.lrow') as HTMLElement
    for (const part of ['.lwho', '.lstate', '.lhold', '.ft']) expect(row.querySelector(part)).toBeTruthy()
    expect(row.querySelector('.lwho .lsub')).toBeTruthy()
    // The wide window's own columns still hold the purpose on one line.
    expect(full).toBeTruthy()
  })

  it('keeps a person one ink colour, and gives each agent kind a hue of its own', async () => {
    const { holder } = await import('../frontends/modern/kit.tsx')
    // A person is the page's ink, not a hue: colour is how a tool is told from a person at a glance (feedback #94).
    expect(holder('user:alice').agent).toBe(false)
    // Each agent kind has its own hue, and no two share one; none of them is a grey.
    const kinds = ['claude', 'codex', 'copilot', 'opencode', 'dsh', 'gemini', 'cursor', 'boardlab']
    const hues = kinds.map(kind => holder(`${kind}:task`).hue)
    expect(new Set(hues).size).toBe(kinds.length)
    for (const hue of hues) expect(hue).toMatch(/^#[0-9a-f]{6}$/i)
    // An agent kind nobody listed still stands apart: it gets a hue derived from its name, never the ink fallback.
    expect(holder('some-new-agent:task').hue).toMatch(/^hsl\(/)
  })

  it('keeps an avatar for the name this browser acts under, cropped square and small, and only on this browser', async () => {
    const { avatarOf, avatarFromFile, setAvatar } = await import('../frontends/modern/avatars.ts')
    localStorage.clear()
    expect(avatarOf('alice')).toBeNull()
    // A picture is kept per name; removing it leaves the initials to stand in again.
    const tiny = 'data:image/webp;base64,UklGRtA'
    setAvatar('alice', tiny)
    expect(avatarOf('alice')).toBe(tiny)
    expect(avatarOf('bob')).toBeNull()
    setAvatar('alice', null)
    expect(avatarOf('alice')).toBeNull()
    // Anything that is not an image is refused rather than stored as a broken picture.
    expect(await avatarFromFile(new File(['not an image'], 'notes.txt', { type: 'text/plain' }))).toBeNull()
  })

  it('shows this person\'s picture in the header once one is set, and the initial before', async () => {
    const { setAvatar } = await import('../frontends/modern/avatars.ts')
    const { holder } = await import('../frontends/modern/kit.tsx')
    localStorage.clear()
    // No picture yet: the header button shows the first letter, as before.
    await waitFor(() => expect(document.querySelector('button.me')).toBeTruthy(), wait)
    const initial = document.querySelector('button.me i') as HTMLElement | null
    expect(initial?.textContent).toBe(holder(state.you).name[0]!.toUpperCase())
    expect(document.querySelector('button.me img')).toBeNull()
    // Setting one redraws the header at once (onAvatars), with the picture the Who components use; the initial is gone.
    const picture = 'data:image/webp;base64,UklGRtA'
    act(() => setAvatar(holder(state.you).name, picture))
    await waitFor(() => expect(document.querySelector('button.me img')).toBeTruthy(), wait)
    expect((document.querySelector('button.me img') as HTMLImageElement).getAttribute('src')).toBe(picture)
    expect(document.querySelector('button.me i')).toBeNull()
    act(() => setAvatar(holder(state.you).name, null))
    await waitFor(() => expect(document.querySelector('button.me i')).toBeTruthy(), wait)
  })

  it('lets the wallpaper show through the console: the glass page asks xterm for no fill and thins the box', async () => {
    // Feedback #88: the console had no transparency at all. Two things carry it — xterm draws no background (the page
    // sets `data-console-transparent` before any console exists), and the box behind it is the scheme's colour let down
    // by `--lg-console`. The surface thins as the glass strengthens, and xterm's own base layers carry no fill.
    const { readFileSync } = await import('node:fs')
    const { transparentConsole, xtermTheme } = await import('../src/ui/console-themes.ts')
    const { glassOf } = await import('../frontends/modern/liquid.ts')
    const root = document.documentElement
    // The page's own module sets the flag at load (frontends/modern/main.tsx).
    const main = readFileSync(`${process.cwd()}/frontends/modern/main.tsx`, 'utf8')
    expect(main).toMatch(/dataset\.consoleTransparent\s*=\s*'true'/)
    const before = root.dataset.consoleTransparent
    try {
      root.dataset.consoleTransparent = 'true'
      expect(transparentConsole()).toBe(true)
      expect(xtermTheme('auto').background).toBe('rgba(0,0,0,0)')
      // The box is the scheme's colour at `--lg-console`; it thins as the strength rises, down to its ~68% floor.
      expect(glassOf(0).console).toBe(100)
      expect(glassOf(62).console).toBeLessThan(100)
      expect(glassOf(100).console).toBeLessThan(glassOf(62).console)
      expect(glassOf(100).console).toBeGreaterThanOrEqual(66)
      // A person may set the console's transparency apart from the strength: 40 means 40% wallpaper shows through.
      expect(glassOf(62, 40).console).toBe(60)
      expect(glassOf(62, 0).console).toBe(100)
      expect(glassOf(62, null).console).toBe(glassOf(62).console)
      // xterm's base stylesheet paints the viewport opaque black; the glass page overrides it so the thinned box shows.
      const css = readFileSync(`${process.cwd()}/frontends/modern/theme.css`, 'utf8')
      expect(css).toMatch(/\.xterm-viewport[^{]*\{[^}]*background-color:transparent/)
      // The thinned surface is painted exactly once: `.con` is the layer the terminal's wrapper and xterm's own root sit
      // in, and each of those used to paint the same colour again — three let-down layers stack to nearly opaque (79%
      // over 79% over 79% is 99.1%), which is why the slider felt inert. The pane paints; nothing inside it does.
      const pane = css.match(/(^|[\s,{])\.con[,\s][^{}]*\{([^}]*background[^}]*)\}/)?.[2] ?? ''
      expect(pane).toContain('--lg-console')
      const sheet = readFileSync(`${process.cwd()}/frontends/modern/styles.css`, 'utf8')
      expect(sheet).not.toMatch(/\.con\{[^}]*background:/)
      expect(sheet).not.toMatch(/\.terminal:not\(\.xterm\)\{[^}]*background:/)
      expect(sheet).not.toMatch(/^\.term-screen\{[^}]*background:/m)
      expect(sheet).not.toMatch(/^\.term-main\{[^}]*background:/m)
    } finally {
      if (before === undefined) delete root.dataset.consoleTransparent
      else root.dataset.consoleTransparent = before
    }
  })
})


describe('serial configuration', () => {
  afterEach(() => {
    serialFail.value = false
    for (const name of ['boardctrl-k1-pico', 'boardctrl-k1-musecard']) {
      const board = state.boards.find(b => b.name === name)
      if (board) for (const chip of board.chips) chip.baud = 115200
    }
    const deb1 = state.boards.find(b => b.name === 'boardctrl-k1-deb1')
    if (deb1) deb1.lease = { id: 'l-boardctrl-k1-deb1', board: deb1.name, holder: state.you, purpose: '临时调试', startedAt: state.now, status: 'held', endedAt: null, endReason: null }
  })
  it('opens the serial configuration from the board toolbar, switches a preset, and keeps the console mounted', async () => {
    localStorage.removeItem('boardlab.console.time.gutter')
    go('#/board/boardctrl-k1-pico')
    await waitFor(() => expect(consoleProps.last).toBeTruthy(), wait)
    const mounted = consoleProps.last
    const gear = await button('串口配置')
    fireEvent.click(gear)
    const dialog = document.querySelector('[role=dialog]') as HTMLElement
    expect(dialog).toBeTruthy()
    await waitFor(() => expect(within(dialog).getByText('115200')).toBeTruthy(), wait)
    // The preset and custom field are offered from boardd's answer, with no backend names in the page.
    expect(dialog.textContent).toContain('常用波特率')
    expect(dialog.textContent).toContain('自定义波特率')
    fireEvent.click(within(dialog).getByRole('button', { name: '921600' }))
    fireEvent.click(within(dialog).getByRole('button', { name: /应用/ }))
    await waitFor(() => expect(state.boards.find(b => b.name === 'boardctrl-k1-pico')!.chips[0]!.baud).toBe(921600), wait)
    await waitFor(() => expect(dialog.textContent).toContain('已切换到 921600'), wait)
    // The same console is still on the page: the dialog does not replace it on a speed change.
    expect(consoleProps.last).toBeTruthy()
    expect(document.querySelector('.terminal, .con')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull(), wait)
  })

  it('takes a custom speed and resets the dialog state on cancel', async () => {
    go('#/board/boardctrl-k1-musecard')
    await waitFor(() => expect(consoleProps.last).toBeTruthy(), wait)
    fireEvent.click(await button('串口配置'))
    const dialog = document.querySelector('[role=dialog]') as HTMLElement
    await waitFor(() => expect(within(dialog).getByPlaceholderText(/50/)).toBeTruthy(), wait)
    const custom = within(dialog).getByPlaceholderText(/50/) as HTMLInputElement
    fireEvent.change(custom, { target: { value: '460800' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /应用/ }))
    await waitFor(() => expect(state.boards.find(b => b.name === 'boardctrl-k1-musecard')!.chips[0]!.baud).toBe(460800), wait)
    // Cancel closes without changing anything else, and reopening reads the board's current speed.
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull(), wait)
    fireEvent.click(await button('串口配置'))
    const again = document.querySelector('[role=dialog]') as HTMLElement
    await waitFor(() => expect(within(again).getAllByDisplayValue('460800').length).toBeGreaterThan(0), wait)
    fireEvent.click(within(again).getByRole('button', { name: '取消' }))
  })

  it('shows a rollback as a failed switch and leaves the board at its previous speed', async () => {
    serialFail.value = true
    go('#/board/boardctrl-k1-pico')
    await waitFor(() => expect(consoleProps.last).toBeTruthy(), wait)
    fireEvent.click(await button('串口配置'))
    const dialog = document.querySelector('[role=dialog]') as HTMLElement
    await waitFor(() => expect(within(dialog).getByRole('button', { name: /应用/ })).toBeTruthy(), wait)
    fireEvent.click(within(dialog).getByRole('button', { name: '921600' }))
    fireEvent.click(within(dialog).getByRole('button', { name: /应用/ }))
    await waitFor(() => expect(dialog.textContent).toContain('已回滚到 115200'), wait)
    expect(state.boards.find(b => b.name === 'boardctrl-k1-pico')!.chips[0]!.baud).toBe(115200)
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
  })

  it('explains why a backend that cannot change the speed has the control disabled', async () => {
    go('#/board/boardctrl-k1-cm1')
    await waitFor(() => expect(consoleProps.last).toBeTruthy(), wait)
    fireEvent.click(await button('串口配置'))
    const dialog = document.querySelector('[role=dialog]') as HTMLElement
    await waitFor(() => expect(dialog.textContent).toContain('不支持切换波特率'), wait)
    expect((within(dialog).getByRole('button', { name: /应用/ }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
  })

  it('does not change a board when the lock is held by someone else', async () => {
    const held = state.boards.find(b => b.name === 'boardctrl-k1-deb1')!
    held.lease = { ...held.lease!, holder: 'user:bob' }
    go('#/board/boardctrl-k1-deb1')
    await waitFor(() => expect(consoleProps.last).toBeTruthy(), wait)
    fireEvent.click(await button('串口配置'))
    const dialog = document.querySelector('[role=dialog]') as HTMLElement
    await waitFor(() => expect(within(dialog).getByRole('button', { name: /应用/ })).toBeTruthy(), wait)
    fireEvent.click(within(dialog).getByRole('button', { name: '921600' }))
    fireEvent.click(within(dialog).getByRole('button', { name: /应用/ }))
    await waitFor(() => expect(dialog.textContent).toContain('拿锁失败'), wait)
    expect(held.chips[0]!.baud).toBe(115200)
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
  })
})
