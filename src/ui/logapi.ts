/** The endpoints the browser's log session reads (boardd's log and boot queries). */
import type { BootLine } from './boots.ts'
import type { BootRecord, LogMeta, LogResult } from 'boardlab-core/shared/types.ts'
import { call, serves } from './api.ts'

export const at = (board: string, die?: string) => `board=${encodeURIComponent(board)}${die ? `&die=${encodeURIComponent(die)}` : ''}`
export const boundsOf = (board: string, die: string | undefined, span: { since?: string, until?: string }) => {
  const p = new URLSearchParams({ board, ...(die ? { die } : {}), bounds: '1' })
  if (span.since) p.set('since', span.since)
  if (span.until) p.set('until', span.until)
  return call<LogResult>('GET', `api/logs?${p}`)
}
export const bootsOf = (board: string, die?: string) => call<LogResult & { marks?: BootLine[] }>('GET', `api/logs?${at(board, die)}&marks=1`)
// A boardd without boot records says 404: none, rather than a read that fails where a person sees it.
export const recordsOf = (board: string, die?: string) => serves('GET', '/api/boots').then(offered => offered
  ? call<{ board: string, die?: string, boots: BootRecord[] }>('GET', `api/boots?${at(board, die)}&limit=20000`)
  : { board, ...(die ? { die } : {}), boots: [] })
export const windowOf = (board: string, die: string | undefined, at: string, before: number, after: number, signal?: AbortSignal) => {
  const p = new URLSearchParams({ board, ...(die ? { die } : {}), at, before: String(before), after: String(after) })
  return call<LogResult>('GET', `api/logs?${p}`, undefined, signal)
}
export const logsMeta = (board: string, die?: string) => call<LogMeta>('GET', `api/logs?${at(board, die)}&meta=1`)

