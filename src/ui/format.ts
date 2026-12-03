/** Formatting shared by frontend views. */
import type { Board } from 'boardlab-core/shared/types.ts'

const pad = (n: number) => String(n).padStart(2, '0')
/** `11-10 09:40:05`, or the clock alone. */
export function stamp(iso: string | null | undefined, withDate = true) {
  if (!iso) return '—'
  const d = new Date(iso)
  const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  return withDate ? `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${clock}` : clock
}
/** How long ago, briefly: `刚刚`, `5 分钟前`. */
export function ago(iso: string | null | undefined) {
  if (!iso) return '—'
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  return s < 45 ? '刚刚' : s < 3600 ? `${Math.round(s / 60)} 分钟前` : s < 86400 ? `${Math.round(s / 3600)} 小时前` : `${Math.round(s / 86400)} 天前`
}
/** `user:alice` → `alice`; agents keep their kind. */
export const who = (holder: string) => holder.startsWith('user:') ? holder.slice(5) : holder
/** `/dev/serial/by-path/…-usb-0:6.4.2:1.0-port0` → `USB 6.4.2`. */
export const shortLink = (link: string) => { const port = link.match(/-usb-\d+:([\d.]+):/)?.[1]; return port ? `USB ${port}` : link.split('/').at(-1)! }

export const MODE: Record<Board['mode'], string> = { unknown: '状态未知', normal: '已复位', resetting: '复位中', download: '下载模式' }
/**
 * What to call an action: the title whoever recorded it gave (the core fills its own kinds' names into the record, and
 * a module records its kinds with a title), else the kind as recorded. A page carries no table of kinds: a module's
 * kind is named by the module, in the record it wrote.
 */
export const actionTitle = (action: { kind: string, title?: string | null }) => action.title?.trim() || action.kind
/** One-click purposes when taking or queueing for a lock. */
const ENDED: Record<string, string> = { failed: '失败了', cancelled: '被取消了', interrupted: '没跟到结束' }
/**
 * How the board's last run ended, when that needs a person: it failed, was cancelled, or boardd restarted under it.
 * Null while something runs (the busy line says that) and after a run that succeeded.
 */
export function lastRun(board: Board): { title: string, text: string, tone: 'bad' | 'warn' } | null {
  const run = board.run
  if (board.busy || !run || !ENDED[run.status]) return null
  return {
    title: `${run.label.replace(/中$/, '')}${ENDED[run.status]}`,
    text: [run.message ?? run.line, run.endedAt ? stamp(run.endedAt) : null].filter(Boolean).join(' · '),
    tone: run.status === 'failed' ? 'bad' : 'warn',
  }
}
export const PURPOSES = ['临时调试', 'boardlab 调试', '临时开发任务']
