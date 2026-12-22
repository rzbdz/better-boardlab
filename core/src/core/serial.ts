/**
 * A board chip's serial configuration and its one-shot line-speed switch. The backend owns the port (termios, a mux,
 * a remote boardd); core owns the board's lock, the busy state, the action history and the persisted speed. Reading a
 * configuration changes nothing. Switching takes the board's lock, runs once, keeps the console's log and watch alive
 * across the brief drop, and persists the new speed only once the backend verified it.
 */
import type { SerialConfig, SerialConfigResult, SerialConfigState } from '../shared/types.ts'
import { BoardError, CancelledError } from './errors.ts'
import type { BoardLab } from './lab.ts'
import type { Caller } from './locks.ts'

const DEFAULT_PRESETS = [115200, 921600, 1500000, 3000000]
const MIN_BAUD = 50
const MAX_BAUD = 10_000_000

export class Serial {
  constructor(private readonly lab: BoardLab) {}

  /** A chip's serial configuration, read without the lock. A backend without the capability is unsupported, not an error. */
  async config(ref: string, die?: string): Promise<SerialConfigState> {
    const board = this.lab.boards.resolve(ref)
    const chip = this.lab.boards.chip(board, die)
    const route = this.lab.backends.route(board, chip.die)
    const unsupported = (reason: string): SerialConfigState => ({ board, die: chip.die, supported: false, reason, baud: chip.baud, presets: DEFAULT_PRESETS })
    if (!route.isBoard) return unsupported(`${board} 不是一块板子，不能配置串口`)
    const capability = route.backend.serial.config
    if (!capability) return unsupported(`${board} 所在的后端不支持切换串口波特率`)
    try {
      const got = await capability(route.config, route.target)
      const baud = Number(got?.baud) > 0 ? Number(got.baud) : chip.baud
      const presets = Array.isArray(got?.presets) && got.presets.length ? got.presets.filter(value => Number.isInteger(value) && Number(value) > 0) : DEFAULT_PRESETS
      return {
        board, die: chip.die, supported: !!got?.supported, reason: got?.supported ? null : got?.reason ?? `${board} 所在的后端不能切换串口波特率`,
        baud, presets: presets.length ? presets : DEFAULT_PRESETS,
        ...(got?.min != null ? { min: got.min } : {}), ...(got?.max != null ? { max: got.max } : {}),
      }
    } catch (error) {
      return unsupported((error as Error).message)
    }
  }

  /**
   * Switch one chip's line speed once, under the board's lock. A backend that cannot verify or roll back rejects, so
   * the persisted speed never claims a change that did not happen. A failed attempt that rolled back is returned as
   * `verified: false, rolledBack: true`, so a caller can show what is current without treating it as a success.
   */
  async setBaud(ref: string, caller: Caller, input: { baud: number, die?: string, signal?: AbortSignal }): Promise<SerialConfigResult> {
    const board = this.lab.boards.resolve(ref)
    const chip = this.lab.boards.chip(board, input.die)
    const baud = Number(input.baud)
    if (!Number.isInteger(baud) || baud < MIN_BAUD || baud > MAX_BAUD) throw new BoardError('invalid', `波特率要是 ${MIN_BAUD} 到 ${MAX_BAUD} 的整数：${input.baud}`)
    const route = this.lab.backends.route(board, chip.die)
    if (!route.isBoard) throw new BoardError('invalid', `${board} 不是一块板子，不能配置串口`)
    const capability = route.backend.serial.setBaud
    if (!capability) throw new BoardError('invalid', `${board} 所在的后端不支持切换串口波特率`)
    const held = this.lab.locks.authorize(board, caller)
    const previous = Number(route.target.baud ?? chip.baud) || chip.baud
    let result: SerialConfigResult
    try {
      result = await this.lab.kernel.doing([board], 'serial-config', '切换串口波特率中', caller.holder, async (_line, signal) => {
        const taken = new AbortController()
        const abort = () => taken.abort(signal.reason)
        if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true })
        const outer = () => taken.abort(input.signal!.reason ?? new CancelledError('已取消'))
        if (input.signal) { if (input.signal.aborted) outer(); else input.signal.addEventListener('abort', outer, { once: true }) }
        try { return await capability(route.config, route.target, baud, { signal: taken.signal }) }
        catch (error) {
          if (signal.aborted && signal.reason instanceof CancelledError) throw signal.reason
          if (error instanceof CancelledError) throw error
          throw error instanceof BoardError ? error : new BoardError('hardware', (error as Error).message)
        } finally {
          signal.removeEventListener('abort', abort)
          input.signal?.removeEventListener('abort', outer)
        }
      }, { lease: held.id, cancellable: true })
    } catch (error) {
      const failure = error instanceof BoardError ? error : new BoardError('hardware', (error as Error).message)
      this.lab.kernel.record(caller.holder, board, 'serial-config', `${chip.die} → ${baud}`, false, failure.message, { baud, previous, requested: baud }, { title: '串口配置' })
      this.lab.locks.finishOperation(board)
      this.lab.kernel.changed(board)
      // A failure inside the operation must still restore a network-configured console to its previous speed; a
      // backend that could not do so itself says so in the error. Core does not retry: the backend owns the port.
      throw failure
    }
    const verified = result?.verified === true
    const rolledBack = result?.rolledBack === true
    const shown = Number(result?.baud) > 0 ? Number(result.baud) : verified ? baud : previous
    // On a successful switch use the verified speed the backend read back; on a rolled-back failure show the speed
    // restored (the backend's `baud`, or the previous speed); on a failed change with no rollback keep what the backend
    // reports. Never raise the persisted setting unless the backend verified the new speed.
    const normalized: SerialConfigResult = {
      board, die: chip.die, baud: verified ? shown : rolledBack ? (Number(result?.baud) > 0 ? Number(result.baud) : previous) : shown,
      previous, verified, rolledBack, message: result?.message ?? (verified ? `已切换到 ${baud}` : '切换失败'),
    }
    this.lab.kernel.record(caller.holder, board, 'serial-config', `${chip.die} ${previous}→${baud}${verified ? '' : rolledBack ? '（失败，已回滚）' : '（失败）'}`, verified,
      normalized.message, { baud: normalized.baud, previous, requested: baud, verified, rolledBack }, { title: '串口配置' })
    if (verified) {
      this.lab.boards.upsertChip(board, chip.die, { baud: normalized.baud })
      this.lab.consoles.setBaud(board, chip.die, normalized.baud)
    }
    this.lab.kernel.changed(board)
    this.lab.locks.finishOperation(board)
    return normalized
  }
}
