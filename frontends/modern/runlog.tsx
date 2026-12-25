/**
 * One run's complete log (a boot's commands, a flash tool's command sequences and output), as its backend reported
 * them: the lines from `api/run/log` after `since`, refreshed while the run is going and once it ends, each with its
 * time and tool so it can be lined up with the console; when the run's log is gone (trimmed by the quota or an older
 * boardd), the action's own recorded message is shown instead.
 */
import { useEffect, useRef, useState } from 'react'
import { api } from '../../src/ui/api.ts'
import type { Action, RunLog, RunLogLine } from 'boardlab-core/shared/types.ts'
import { actionTitle } from '../../src/ui/format.ts'
import { Icon, upper } from './kit.tsx'

const POLL_MS = 500

/** The run id a history action points at, when it has one. */
export function runOf(action: Action): string | null {
  const run = action.data?.run
  return typeof run === 'string' && run ? run : null
}

const STATUS: Record<string, string> = { running: '运行中，实时刷新…', succeeded: '已完成', failed: '失败了', cancelled: '已取消', interrupted: '没跟到结束' }

/** A log line's time: this machine's clock to the millisecond, so a step can be lined up with the console's stamps. */
function lineTime(at: string): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number, width = 2) => String(value).padStart(width, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
}

/** One line of a run's log as shown: its time, its tool (when the backend named one), and what it said. */
export function runLogText(line: RunLogLine): string {
  const when = lineTime(line.at)
  return `${when ? `${when}  ` : ''}${line.source ? `[${line.source}] ` : ''}${line.text}`
}

export function RunLogDialog({ action, run: given, board, close }: { action?: Action, run?: string, board?: string, close: () => void }) {
  const run = given ?? (action ? runOf(action) : null)
  const [lines, setLines] = useState<RunLogLine[]>([])
  const [log, setLog] = useState<RunLog | null>(null)
  const [gone, setGone] = useState(false)
  const [ready, setReady] = useState(!run)
  const box = useRef<HTMLTextAreaElement | null>(null)
  const follow = useRef(true)
  useEffect(() => {
    if (!run) return
    let live = true, since = 0, timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      try {
        const got = await api.runLog(run, since)
        if (!live) return
        since = got.next
        if (got.lines.length) setLines(previous => [...previous, ...got.lines])
        setLog(got)
        setGone(false)
        setReady(true)
        if (got.status === 'running') timer = setTimeout(() => void read(), POLL_MS)
      } catch {
        if (!live) return
        // A run its boardd no longer has (trimmed, or an older boardd): the action's own message is all there is.
        setGone(true)
        setReady(true)
      }
    }
    void read()
    return () => { live = false; if (timer) clearTimeout(timer) }
  }, [run])
  // Keep the view at the end while the run is going, unless the person scrolled up to read an earlier line.
  useEffect(() => {
    const el = box.current
    if (!el || !follow.current) return
    el.scrollTop = el.scrollHeight
  }, [lines])
  const onScroll = () => {
    const el = box.current
    if (!el) return
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
  }
  const source = [...lines].reverse().find(line => line.source)?.source ?? null
  const status = log?.status
  const fallback = gone || !run
  const shown = lines.length ? lines.map(runLogText).join('\n')
    : fallback ? (action?.message ?? '') : ''
  const state = fallback ? '这次运行没有保存完整日志，下面是操作记录里的输出。' : status ? STATUS[status] ?? status : ''
  const placeholder = !ready ? '读取日志中…' : !shown && status !== 'running' ? '没有输出。' : ''
  return <>
    <h2>日志{action ? ` · ${actionTitle(action)}` : ''}{action?.board ?? board ? ` · ${upper(action?.board ?? board!)}` : ''}</h2>
    <p className="lead">
      {source ? <>工具 <b>{source}</b> · </> : null}
      {log?.truncated ? '较早的行已被清掉（总量或这次运行超过上限） · ' : ''}
      {state}
    </p>
    <textarea ref={box} className="runlog" readOnly value={shown} onScroll={onScroll}
      placeholder={placeholder} aria-label="运行日志" />
    <div className="foot"><span className="sub small grow">{shown ? `${shown.split('\n').length} 行` : ''}</span>
      <button className="pill" onClick={close}><Icon name="x" />关闭</button></div>
  </>
}
