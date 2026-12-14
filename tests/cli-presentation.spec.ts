/**
 * `boardlab list`'s line for a reset (feedback #60). A lab that can boot a strapped board's media reports its own name
 * for the way it does it (`mediaBoot.method`); that name is a mechanism, not a promise. An agent read
 * "复位：经 <办法> 从介质启动" as "a reset reliably reaches a system" and then waited for a download device that a reset
 * never promised. The list says what a reset does (it only tries the board's own boot) without the mechanism; the
 * method itself stays available in `show --json`'s `lab.mediaBoot`. The name below is made up: no lab's own is here.
 */
import { describe, expect, it } from 'vitest'
import type { Board } from 'boardlab-core/shared/types.ts'
import { presentation } from '../src/shared/cli-presentation.ts'

const METHOD = 'some-lab-way'

function labBoard(mediaBoot: NonNullable<Board['lab']>['mediaBoot']): Board {
  return {
    name: 'lab-board', slot: null, serial: null, product: null, baseMac: null, soc: null, notes: null, source: 'lab', mode: 'normal',
    chips: [], lease: null, waiters: [], lastSeenAt: null, backend: 'boardctrl', slotRef: 'host-b/s3', busy: null,
    lab: {
      id: 'boardctrl', device: 'lab-board', online: false, ip: null, stale: null, heldBy: null, leaseError: null, leaseLapsedAt: null,
      attention: null, attentionRequest: null, canConfirm: true, empty: false, slotGone: false, canRefresh: true,
      mediaBoot, sdks: [], progress: null, packages: null, canFlashPackage: false,
    },
  } as Board
}

describe('what list says a reset does', () => {
  it('describes a best-effort boot without naming the lab\'s mechanism', () => {
    const detail = presentation.boardDetails!(labBoard({ method: METHOD, available: true, why: null }))
    // The mechanism a lab uses is its own: it is in `show --json`, not on the line a person scans.
    expect(detail).not.toContain(METHOD)
    // A reset is not a promise that the board reaches a system, and the line says so.
    expect(detail).toContain('尽力')
    expect(detail).toContain('不保证')
  })

  it('says plainly when a reset leaves the board in its download mode', () => {
    const detail = presentation.boardDetails!(labBoard({ method: null, available: false, why: '下载模式短接没有拿掉' }))
    expect(detail).toContain('停在下载模式')
  })

  it('keeps the line quiet when a plain reset is the whole story', () => {
    expect(presentation.boardDetails!(labBoard({ method: 'reset', available: true, why: null }))).not.toContain('复位')
  })
})

describe('what list says when the lab could not be reached', () => {
  const board = (stale: NonNullable<Board['lab']>['stale']) => {
    const b = labBoard({ method: 'reset', available: true, why: null })
    b.lab = { ...b.lab!, stale }
    b.chips = [{ board: b.name, die: 'die0', serialPath: 'h1:s1', baud: 115200, alias: null, downloadUsbPath: '1-2.1', usbId: null, lastSeenAt: null, online: true, gateError: null }]
    return b
  }

  it('says the console state is the lab\'s last word, not now (feedback #110)', () => {
    // The state boardd still holds says the console is online, but the lab has not answered since: the line must not
    // read as "online now", and must say why it cannot say.
    const detail = presentation.boardDetails!(board({ since: '2026-12-14T08:00:00.000Z', message: '连不上 boardctrl' }))
    expect(detail).toContain('问不到')
    expect(detail).toContain('连不上 boardctrl')
    expect(detail).toContain('上次说的')
    const chip = presentation.chipDetails!(board({ since: null, message: null }), board({ since: null, message: null }).chips[0]!)
    // Not "在线" as if it were now: the stale marker says this is the last word, not the present.
    expect(chip).toContain('上次说')
  })

  it('says nothing extra when the lab answered its last listing', () => {
    const fresh = board(null)
    expect(presentation.boardDetails!(fresh)).not.toContain('问不到')
    expect(presentation.chipDetails!(fresh, fresh.chips[0]!)).not.toContain('上次说')
  })
})
