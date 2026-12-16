/**
 * The log panel's picker and export dialog: generic UI pieces over the log contract (ranges, boot records, export
 * progress). They know no backend's names, modes or text; the log view passes the data and callbacks in.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { RANGES, type BootRecord } from './logs.ts'

export type PickerMode = 'range' | 'custom' | 'boot'

export const dateOf = (stamp: string) => stamp.slice(0, 10)

/** The newest boot first (records arrive newest first, but a refresh may reorder them). */
export const newestBoot = (list: BootRecord[]): BootRecord | undefined => [...list].sort((a, b) => b.at.localeCompare(a.at) || b.line - a.line)[0]

/** The range picker: quick ranges, a custom range (draft bounds, applied when complete and ordered) and the board's
 *  boot records (grouped by date, filterable by date). A custom range is valid only with both bounds, and changing a
 *  filter never leaves the main selector on a value it no longer lists. */
export function RangePicker({ mode, range, onRange, onCustom, boots, bootId, onBoot, bootDate, onBootDate, bootsLoading,
  draftSince, draftUntil, onDraftSince, onDraftUntil, onApplyCustom, customError }: {
  mode: PickerMode, range: string, onRange: (value: string) => void, onCustom: () => void,
  boots: BootRecord[], bootId: string, onBoot: (id: string) => void, bootDate: string, onBootDate: (value: string) => void,
  bootsLoading?: boolean, draftSince: string, draftUntil: string, onDraftSince: (value: string) => void,
  onDraftUntil: (value: string) => void, onApplyCustom: () => void, customError: string | null,
}) {
  const dates = useMemo(() => [...new Set(boots.map(item => dateOf(item.at)))].sort().reverse(), [boots])
  const shown = useMemo(() => boots.filter(item => !bootDate || dateOf(item.at) === bootDate), [boots, bootDate])
  const value = mode === 'boot' ? (bootId ? `boot:${bootId}` : '') : mode === 'custom' ? 'custom' : range
  return <>
    <select value={value} onChange={event => {
      const next = event.target.value
      if (next.startsWith('boot:')) onBoot(next.slice(5))
      else if (next === 'custom') onCustom()
      else if (next) onRange(next)
    }} aria-label="搜索的时间范围">
      {RANGES.map(item => <option key={item.label} value={item.minutes === null ? 'all' : String(item.minutes)}>{item.label}</option>)}
      <option value="custom">自定义…</option>
      {(boots.length > 0 || bootsLoading || mode === 'boot') && <optgroup label="历史启动">
        {shown.map(item => <option key={item.id} value={`boot:${item.id}`}>{item.name}</option>)}
        {!boots.length && <option value="" disabled>正在读启动记录…</option>}
        {boots.length > 0 && !shown.length && <option value="" disabled>这一天没有启动记录</option>}
      </optgroup>}
    </select>
    {mode === 'custom' && <>
      <input type="datetime-local" step={1} value={draftSince} onChange={event => onDraftSince(event.target.value)} aria-label="开始"
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); onApplyCustom() } }} />
      <span>到</span>
      <input type="datetime-local" step={1} value={draftUntil} onChange={event => onDraftUntil(event.target.value)} aria-label="结束"
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); onApplyCustom() } }} />
      <button className="chip on" onClick={onApplyCustom}>应用</button>
      {customError && <span className="lq-err" role="alert">{customError}</span>}
    </>}
    {(boots.length > 0 || mode === 'boot') && <select value={bootDate} onChange={event => onBootDate(event.target.value)} aria-label="按日期筛选启动">
      <option value="">全部日期</option>
      {dates.map(day => <option key={day} value={day}>{day}</option>)}
    </select>}
  </>
}

/** The export's dialog: progress while boardd and the backend produce the file, with cancel; an error with retry. */
export function ExportDialog({ state, onCancel, onRetry, onClose }: {
  state: { phase: 'running' | 'error', received: number, total: number | null, error?: string } | null,
  onCancel: () => void, onRetry: () => void, onClose: () => void,
}) {
  // Closing the dialog by any way (取消, 关闭, Escape, the scrim) aborts an export still running: a person who
  // dismisses the wait does not leave a backend read going for a file nobody is waiting to save. The parent unmounts
  // the dialog when the export finishes, so only a close while running stops it.
  const stopRef = useRef(onCancel)
  stopRef.current = onCancel
  const runningRef = useRef(true)
  runningRef.current = !state || state.phase === 'running'
  useEffect(() => () => { if (runningRef.current) stopRef.current() }, [])
  const running = !state || state.phase === 'running'
  const pct = state && state.total && state.total > 0 ? Math.min(100, Math.round((state.received / state.total) * 100)) : null
  const received = state?.received ?? 0
  const total = state?.total ?? null
  const amount = total
    ? `${received.toLocaleString()} / ${total.toLocaleString()} 字节${pct !== null ? `（${pct}%）` : ''}`
    : received ? `已收到 ${received.toLocaleString()} 字节` : '正在准备…'
  return <>
    <h2>下载日志</h2>
    {running
      ? <p className="lead"><span className="spin" style={{ marginRight: 8 }} />正在整理并拉取日志，完成后浏览器会保存文件。</p>
      : <p className="lead"><b>下载没完成：</b>{state?.error ?? '失败'}</p>}
    <div className={`mv-progress${running && pct === null ? ' busy' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}><i style={{ width: pct !== null ? `${pct}%` : received ? '35%' : '12%' }} /></div>
    <p className="lead" style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>{amount}</p>
    <p className="lead" style={{ fontSize: 12, opacity: 0.7 }}>取消会断开连接，boardd 会停止读取后端日志，不留下半截文件。</p>
    <div className="foot">
      {running
        ? <button className="pill" onClick={onCancel}>取消</button>
        : <><button className="pill" onClick={onRetry}>重试</button><button className="pill dark" onClick={onClose}>关闭</button></>}
    </div>
  </>
}
