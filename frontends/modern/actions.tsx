/**
 * What a person can do to a board, the same from a card, a list row and the board page: every call goes to boardd,
 * spins its button, and shows boardd's own message when it fails. Hardware-touching actions ask first and say what
 * will happen.
 */
import { useState, type ReactNode } from 'react'
import { api, isCancelled } from '../../src/ui/api.ts'
import { PURPOSES } from '../../src/ui/format.ts'
import type { Board, LabSettings } from 'boardlab-core/shared/types.ts'
import { Confirm, Icon, holder, refreshNow, setAsked, settleAsk, slotOf, upper, useAsked, useUI, Who } from './kit.tsx'
import { DiscoverBoardDialog } from './discover.tsx'
import type { Attention } from 'boardlab-core/shared/types.ts'

let current: { boards: Board[], you: string, rediscover: Set<string>, labs: LabSettings[], attention: Attention[] } = { boards: [], you: '', rediscover: new Set(), labs: [], attention: [] }
/** The page tells the actions the latest state (who you are, every board, which labs can rediscover, what waits for a person). */
export function setActionState(boards: Board[], you: string, rediscover: string[] = [], labs: LabSettings[] = [], attention: Attention[] = []) { current = { boards, you, rediscover: new Set(rediscover), labs, attention } }
export const canRediscover = (board: Board) => !!board.lab && current.rediscover.has(board.lab.id)

function PurposeDialog({ board, queue, close, onDone }: { board: Board, queue: boolean, close: () => void, onDone: (purpose: string) => Promise<void> }) {
  const [purpose, setPurpose] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => { if (!purpose.trim()) return; setBusy(true); try { await onDone(purpose.trim()); close() } finally { setBusy(false) } }
  return (
    <form onSubmit={e => { e.preventDefault(); void submit() }}>
      <h2>{queue ? '排队' : '拿锁'}</h2>
      <p className="lead"><b>{upper(board.name)}</b> · {queue ? <>现在由 <Who id={board.lease?.holder ?? board.lab?.heldBy ?? ''} you={current.you} full /> 使用。轮到你时 boardd 把锁交给你并通知你。</> : '说一下用来做什么，别人看得到。用完请释放，有人排队时自动交给下一位。'}</p>
      <div className="chips">{PURPOSES.map(p => <button type="button" key={p} className={`chip${purpose === p ? ' on' : ''}`} onClick={() => setPurpose(p)}>{p}</button>)}</div>
      <label className="field">目的<input className="input" autoFocus value={purpose} onChange={e => setPurpose(e.target.value)} placeholder="例如：调 PCIe 枚举" /></label>
      <div className="foot"><button type="button" className="pill" onClick={close}>取消</button>
        <button className="pill dark" disabled={busy || !purpose.trim()}>{busy ? <span className="spin" /> : <Icon name={queue ? 'queue' : 'lock'} />}{queue ? '排队' : '拿锁'}</button></div>
    </form>
  )
}

/**
 * A flash package: a link the board's backend downloads itself, a file sent to boardd first (its sha256), or an image
 * of a market by its place there. Only the
 * chosen partitions are written when some are given, and the board is reset after when asked.
 */
export interface FlashPackage { url?: string, sha256?: string, image?: { market: string, path: string }, flasher?: string, partitions?: string[], reset?: boolean }

/**
 * The purpose boardd records for a lock a person's page takes for one action and hands straight back. The lock is held
 * only while the action runs; a board someone already holds is used under that lock without taking another.
 */
export const SINGLE_ACTION_PURPOSE = '用户前端单次动作接管'

export type SingleLocked<T> = { ok: true, value: T } | { ok: false, error: unknown, refused: boolean }

/** One page's single-action locks, one at a time per board: a plan read and the flash started after it never overlap. */
const singleLocks = new Map<string, Promise<unknown>>()

/**
 * Run one manual action under the board's lock: when the page does not already hold it, take a single-action lock first
 * and release it afterwards, whatever the action did (RAII). If the lock is refused (someone else took the board in the
 * meantime), the action does not run and `refused` says so. Calls on one board run one after another, so two actions
 * never hold the same single lock or release each other's.
 */
export function withSingleLock<T>(board: Board, fn: () => Promise<T>, unlockAs?: (value: T) => string): Promise<SingleLocked<T>> {
  const run = async (): Promise<SingleLocked<T>> => {
    const fresh = current.boards.find(item => item.name === board.name) ?? board
    const you = current.you
    const mine = !!you && (!!fresh.lease && fresh.lease.holder === you || fresh.stepping === you)
    let took = false, value: T | undefined
    if (!mine) {
      try {
        await api.lock(board.name, SINGLE_ACTION_PURPOSE)
        took = true
        await refreshNow().catch(() => {})
      } catch (error) {
        // Another action of this page took the lock after `fresh` was read (the board was free then): that is under
        // this person's own name, not another agent's. Run on it; the action that took it releases it afterwards.
        if (await api.state().then(next => next.boards.find(item => item.name === board.name)?.lease?.holder === you).catch(() => false)) {
          try { return { ok: true, value: await fn() } } catch (caught) { return { ok: false, error: caught, refused: false } }
        }
        return { ok: false, error, refused: true }
      }
    }
    try { value = await fn(); return { ok: true, value } }
    catch (error) { return { ok: false, error, refused: false } }
    finally {
      if (took) {
        const target = value !== undefined && unlockAs ? unlockAs(value) : board.name
        try { await api.unlock(target) } catch { /* the lock is already gone (stolen, board renamed); nothing to give back */ }
        await refreshNow().catch(() => {})
      }
    }
  }
  const previous = singleLocks.get(board.name) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(run)
  singleLocks.set(board.name, next)
  void next.finally(() => { if (singleLocks.get(board.name) === next) singleLocks.delete(board.name) })
  return next
}

/** boardd's operations (`Board.busy.kind`) as the buttons that start them. */
const SERVER: Record<string, string> = { reset: 'reset', download: 'download', boot: 'boot', stage: 'boot', refresh: 'refresh', remove: 'remove', discover: 'discover', rebuild: 'rebuild', lock: 'lock' }

/**
 * A person stepping in on a board someone else uses: the panel's operations are theirs for one action, and then boardd
 * hands the board back to the same holder, whose lock was never taken. What it costs is the holder's own run on the
 * board: it stops so the person can drive it, and the holder sees why in its history. The dialog says that in the
 * holder's own terms and makes the person confirm it twice: the danger button, then the same warning again.
 */
function ForceTake({ board, close, onTake }: { board: Board, close: () => void, onTake: () => void }) {
  const [sure, setSure] = useState(false)
  const who = <Who id={board.lease?.holder ?? ''} you={current.you} full />
  return (
    <div className="force-take">
      <h2 className="danger-t"><Icon name="warn" />强制解锁？</h2>
      <div className={`force-warn${sure ? ' sure' : ''}`}>
        <p><b>{upper(board.name)}</b> 现在由 {who} 使用，正在做：{board.lease?.purpose || '（没写）'}。</p>
        <p>强制解锁会<b>打断它正在做的操作</b>，它会在命令行里看到为什么停。<b>它的锁不拿走</b>，还是它的；<b>后果由你负责。</b></p>
        <p>接下来你能操作这块板子的整个面板——可以复位、刷机、往串口打字——<b>只限一个动作</b>；这个动作一结束，板子自动交回给它。</p>
      </div>
      {!sure
        ? <div className="foot"><button type="button" className="pill" onClick={close}>取消</button>
            <button type="button" className="pill danger" onClick={() => setSure(true)}><Icon name="warn" />强制解锁</button></div>
        : <>
            <p className="force-again"><Icon name="warn" /><b>真的确定？</b>按下去，{who} 现在做的事就被打断了，没有撤销。</p>
            <div className="foot"><button type="button" className="pill" onClick={() => { setSure(false); close() }}>算了</button>
              <button type="button" className="pill danger" onClick={() => { close(); onTake() }}><Icon name="warn" />确定，打断它这一次</button></div>
          </>}
    </div>
  )
}

/** The backend's id for what waits on a board now (`state.attention`), or null when boardd does not name it. */
export const confirmRequest = (board: string) => current.attention.find(item => item.target === board)?.request ?? null

export function useBoardActions(board: Board) {
  const ui = useUI()
  // Busy while this page waits on boardd, or while boardd runs something on the board for anyone: every button that
  // would start another operation is off until it ends. Confirming a person's step stays open (a running reset may be
  // waiting for exactly that), and the operation it confirms stays the one shown.
  const pending = useAsked(board.name)
  const has = (key: string) => pending.includes(key)
  const busy = pending.find(key => key !== 'confirm') ?? pending[0] ?? (board.busy ? SERVER[board.busy.kind] ?? board.busy.kind : null)
  const name = upper(board.name), host = slotOf(board).host, labId = board.lab?.id ?? ''
  const run = async (key: string, label: string, fn: () => Promise<unknown>, done?: string, autoLock = true) => {
    setAsked(board.name, key, true)
    try {
      const result = autoLock ? await withSingleLock(board, fn) : await fn().then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error, refused: false }))
      if (!result.ok) {
        if (result.refused) ui.fail('拿锁失败，请排队或等待', result.error)
        // A cancelled operation is neither done nor failed: boardd says it was stopped.
        else if (isCancelled(result.error)) ui.toast(`${name} · ${label}已取消`, (result.error as Error).message)
        else ui.fail(`${name} · ${label}失败`, result.error)
      } else {
        const out = result.value as { message?: string } | undefined
        ui.toast(done ?? `${name} · ${label}好了`, out && typeof out === 'object' && out.message ? out.message : undefined)
      }
    } finally { await refreshNow().catch(() => {}); setAsked(board.name, key, false) }
  }
  const ask = (title: string, body: ReactNode, ok: string, go: (reason: string) => void, opts: { danger?: boolean, reason?: string } = {}) =>
    ui.layer(close => <Confirm title={title} ok={ok} danger={opts.danger} reason={opts.reason} close={close} onOk={go}>{body}</Confirm>)
  const mb = board.lab?.mediaBoot
  const release = async () => {
    setAsked(board.name, 'unlock', true)
    try {
      const out = await api.unlock(board.name)
      const done = board.waiters[0] ? `释放了 ${name}，锁交给了 ${holder(board.waiters[0].holder).name}` : `释放了 ${name}`
      const lines = [
        out.leaseErrors?.length ? `实验室的租约没能还回去（${out.leaseErrors.join('；')}）：boardd 会在下一次同步再试` : null,
        out.sessions?.length ? `实验室的租约还回去时结束了：${out.sessions.join('、')}` : null,
      ].filter(Boolean)
      ui.toast(done, lines.length ? lines.join(' ') : undefined)
    } catch (error) { ui.fail(`释放 ${name}失败`, error) }
    finally { await refreshNow().catch(() => {}); setAsked(board.name, 'unlock', false) }
  }

  return {
    busy, has,
    lock: () => ui.layer(close => <PurposeDialog board={board} queue={false} close={close} onDone={async purpose => {
      setAsked(board.name, 'lock', true)
      try { const out = await api.lock(board.name, purpose); ui.toast(out.queued ? `${name} 刚被人拿走了` : `拿到了 ${name}`, out.queued ? `已经帮你排队，第 ${out.queued.position} 位` : purpose) } catch (e) { ui.fail(`拿不到 ${name} 的锁`, e) }
      finally { await refreshNow().catch(() => {}); setAsked(board.name, 'lock', false) }
    }} />),
    lockWith: (purpose: string) => run('lock', '拿锁', () => api.lock(board.name, purpose), `拿到了 ${name}`, false),
    queue: () => ui.layer(close => <PurposeDialog board={board} queue close={close} onDone={async purpose => {
      try { const out = await api.queue(board.name, purpose); ui.toast(`排上了 ${name}`, out.queued ? `第 ${out.queued.position} 位，轮到你时通知你` : undefined) } catch (e) { ui.fail(`排不上 ${name}`, e) }
    }} />),
    unqueue: () => run('unqueue', '退出排队', () => api.unqueue(board.name), `不排 ${name} 了`, false),
    // The lock goes at once; the lab's own lease follows in the background, and what could not be given back is said
    // here instead of waiting for the next poll to show it on the card (`lab.leaseError`). What the lease stopped as it
    // went back comes with the answer too: the event says it, and this says it even if that is heard late.
    // Releasing asks once, wherever it is pressed: the card, the list row and the board page all go through here, and
    // it is the same question in each (a lock handed to a waiting person is as worth confirming as one let go bare).
    unlock: () => ask(board.waiters[0] ? `释放 ${name}，交给排队的人？` : `释放 ${name}？`,
      board.waiters[0]
        ? <><Who id={board.waiters[0].holder} you={current.you} full /> 在排队（{board.waiters[0].purpose}）。释放后锁马上交给它，别人就抢不到中间这一下。</>
        : <>板子会空出来，别人马上可以拿。正在跑的动作不受影响，但做完就没人替你看着了。</>,
      board.waiters[0] ? '释放并交给它' : '释放锁', () => void release(), { danger: true }),
    unlockNow: release,
    steal: () => ask(`抢 ${name} 的锁`, <>现在由 <Who id={board.lease?.holder ?? ''} you={current.you} full /> 使用（{board.lease?.purpose}）。对方会收到通知，Claude 会在命令行里看到理由。只在对方确实不用了的时候抢。</>,
      '抢锁', reason => void run('steal', '抢锁', () => api.steal(board.name, reason), `抢到了 ${name}`, false), { danger: true, reason: '理由（对方会看到）' }),
    forceTake: () => ui.layer(close => <ForceTake board={board} close={close} onTake={() => {
      setAsked(board.name, 'force-take', true)
      api.takeOver(board.name)
        .then(() => ui.toast(`可以操作 ${name} 了`, '面板现在归你，只限一个动作；做完自动交还给原来的使用者。'))
        .catch(error => ui.fail(`没能接管 ${name}`, error))
        .finally(() => { void refreshNow().catch(() => {}); setAsked(board.name, 'force-take', false) })
    }} />),
    reset: () => ask('复位', <>复位 <b>{name}</b>，板子会立即重启。{mb && (!mb.available
      ? <><br /><span className="warn-t">复位后它会停在下载模式：{mb.why}</span></>
      : mb.method !== 'reset' && <><br /><span className="warn-t">复位只是尽力从板载介质启动，进没进系统看串口；要保证停在下载模式用「进下载模式」。</span></>)}</>, '复位', () => void run('reset', '复位', () => api.reset(board.name))),
    download: () => ask('进下载模式', <>让 <b>{name}</b> 重启进 boot ROM，停在那里等下载文件。</>, '进下载模式', () => void run('download', '进下载模式', () => api.download(board.name))),
    /** The old action name, for a keyboard or a module view written before it. */

    // The lab's id for this ask goes with it: a click after it already saw the board arrive is answered, not an error.
    // The ask is boardd's (its `attention` state); the id it answers by goes with the confirmation, so a click after
    // boardd already saw the board arrive answers that ask instead of failing.
    confirm: () => void run('confirm', '确认', async () => { const out = await api.confirm(board.name, confirmRequest(board.name)); settleAsk(board.name); return out }, `${name} 继续了`, false),
    boot: (sdk: string, method: string, brk?: string, variant?: string) => run('boot', '内存启动', () => api.bootSdk(board.name, sdk, method, brk, variant)),
    cancel: () => run('cancel', '取消', () => api.cancel(board.name), `${name} 正在停下`, false),
    flashPackage: (pkg: FlashPackage) => run('boot', '刷机', () => api.flashPackage(board.name, {
      ...(pkg.image ? { image: pkg.image } : pkg.sha256 ? { sha256: pkg.sha256 } : { url: pkg.url }), flasher: pkg.flasher || undefined,
      ...(pkg.partitions?.length ? { partitions: pkg.partitions } : {}), ...(pkg.reset ? { reset: true } : {}),
    })),
    refresh: () => ask(`重新读取 ${name}`, '复位板子，从 EEPROM 读型号；换了板子时用。', '读取', () => void run('refresh', '重新读取', () => api.refresh(board.name, {}))),
    remove: () => ask(`移除 ${name}`, '只删登记，不碰板子。以后可以重新发现。', '移除', () => void run('remove', '移除', () => api.removeBoard(board.name), `移除了 ${name}`, false), { danger: true }),
    discoverSlot: () => {
      const lab = current.labs.find(item => item.id === labId)
      if (!lab) return ui.fail('不能发现', '这块板子的实验室不在了', true)
      ui.layer(close => <DiscoverBoardDialog lab={lab} host={host} slot={`${host}/${slotOf(board).slot}`} close={close} />)
    },
    rediscover: () => ask(`重新发现 ${host}`, <>保留在用的板子，忘掉串口不见的（比如 <b>{name}</b>），给新接上的串口建槽位并在空闲串口上找板子。只会复位没人用的复位线。</>,
      '重新发现', () => void run('rebuild', '重新发现', () => api.rebuildLab(labId, host, true), `${host} 重新发现好了`, false)),
    rebuild: () => {
      const on = current.boards.filter(b => b.lab?.id === labId && slotOf(b).host === host), held = on.filter(b => b.lease || b.lab?.heldBy)
      if (held.length) return ui.fail(`现在不能重建 ${host}`, `${held.map(b => upper(b.name)).join('、')} 有锁，要等释放`)
      ask(`重建 ${host}`, <>boardd 会<b>忘掉</b>这台主机上的板子和槽位，然后复位每条复位线，按现在的接线重新对出串口和下载口：
        <ul className="blist">{on.map(b => <li key={b.name}>{b.lab?.empty ? `空槽位 ${slotOf(b).slot}` : `${upper(b.name)} · ${slotOf(b).slot}`}</li>)}</ul>认出来的板子沿用原名。</>,
        '重建', () => void run('rebuild', '重建', () => api.rebuildLab(labId, host), `${host} 重建好了`, false), { danger: true })
    },
  }
}
