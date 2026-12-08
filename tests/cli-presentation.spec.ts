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
      id: 'boardctrl', device: 'lab-board', online: false, ip: null, heldBy: null, leaseError: null, leaseLapsedAt: null,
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
