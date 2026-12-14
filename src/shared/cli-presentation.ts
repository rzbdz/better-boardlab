/** User-facing CLI presentation owned by this distribution, not by boardlab-core. */
import type { Board, Chip, State } from 'boardlab-core/shared/types.ts'
import type { CliPresentation } from 'boardlab-core/cli/command.ts'

function boardPlace(board: Board): string {
  return board.lab ? `[实验室 ${board.lab.id} ${board.lab.empty ? '空槽位' : board.lab.device}]` : board.slot === null ? '  -' : `[${board.slot}]`
}

function boardDetails(board: Board): string {
  const slot = board.lab && board.slotRef ? `  槽位 ${board.slotRef.split('/').slice(1).join('/')}` : ''
  // What a reset guarantees, not how the lab does it: the backend's way around a strapped download mode is its own
  // mechanism (it stays in `show --json`'s `lab.mediaBoot.method`), and a reset that takes it only tries to boot
  // the board's own system. A person who needs the board left in its download mode uses `download`.
  const media = board.lab?.mediaBoot && board.lab.mediaBoot.method !== 'reset'
    ? `  复位：${board.lab.mediaBoot.available ? '尽力从板载介质启动（不保证进系统，看串口）' : '停在下载模式'}` : ''
  // A lab that could not be reached for its latest listing (feedback #110): the online/console state below it is the
  // last one it gave, so say that here rather than let a person read it as now.
  const stale = board.lab?.stale ? `  实验室 ${board.lab.stale.since ? `自 ${board.lab.stale.since} ` : ''}问不到${board.lab.stale.message ? `（${board.lab.stale.message}）` : ''}，下面是它上次说的` : ''
  // What someone wrote on the board (`boardlab note`), on the line that names it: how same kinds of boards tell apart.
  // One line, whatever was typed: the list keeps one line per board.
  const note = board.notes ? `  「${board.notes.replace(/\s+/g, ' ').trim()}」` : ''
  return `${board.lab?.empty ? '（只有串口）' : ''}${note}${slot}${media}${stale}`
}

function chipDetails(board: Board, chip: Chip): string {
  // A stale listing's console state is not "now": say it is the lab's last word, not that the console is there.
  if (board.lab) return `串口 ${chip.serialPath ?? '-'}（实验室那边${board.lab.stale ? '上次说' : ''}${chip.online ? '在线' : '没有连上'}）  下载口 ${chip.downloadUsbPath ?? '-'}`
  return `串口 ${chip.serialPath ?? '-'}${chip.alias ? `（${chip.alias}${chip.online ? '' : '，未绑定设备'}）` : ''}  下载口 ${chip.downloadUsbPath ?? '-'}${chip.usbId ? ` (${chip.usbId})` : ''}`
}

export const presentation: CliPresentation = {
  boardPlace,
  boardDetails,
  chipDetails,
  emptyPlaces(state: State) {
    // A slot with no board in it, as the boardd that lists the slots sends them (each module's own part is under its
    // id): a list this distribution carries nothing of its own in.
    const slots = (state as unknown as { local?: { slots?: Array<{ slot: number }> } }).local?.slots ?? []
    return slots.filter(slot => !state.boards.some(board => board.slot === slot.slot)).map(slot => `[${slot.slot}] （空槽位）`)
  },
  stateDetails(state) {
    return state.proposals.length ? `\n${state.proposals.length} 条扫描改动建议待确认：boardlab proposals` : null
  },
  lockTokenHint(token) {
    return `直接往串口写入时带上 --token ${token}；不带的只能看输出`
  },
}
