/**
 * The boot rail: a thin strip beside a log's scrollbar with a tick at every boot line, where it falls in the log it is
 * drawn beside (as the scrollbar maps it), tinted by the kind of stage. A tick goes to its line; the rail's button opens
 * a small list of the boots to pick one from and of the kinds of line to show, which is remembered for the console.
 *
 * It knows lines and counts only: a console gives it the lines its buffer holds, the log view the lines of the log it
 * shows, each with how to go to a line. The lines are numbered as the caller's view numbers them (`first`..`first +
 * count - 1`). Every frontend can use it, styled by its `className`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BootRecord } from 'boardlab-core/shared/types.ts'
import { type Boot, type BootLine, type BootMark, bootNear, groupBoots, hiddenMarks, setHiddenMarks } from './boots.ts'

export interface BootRailProps {
  board: string
  die?: string
  marks: readonly BootMark[]
  /** The boot lines, oldest first, numbered as `first`..`first + count - 1` number the lines. */
  lines: readonly BootLine[]
  first: number
  count: number
  /** The line in the middle of the view, which says which boot is shown and is where both buttons step from. */
  current: number
  go: (line: number) => void
  /** How the console prefixes a line with the time, as its backend reported it (ConsoleHello.stamp): read for a boot's
   *  date. Absent: the common `[YYYY-MM-DD HH:MM:SS]` form, if the lines carry it. */
  stamp?: string
  /** Scroll the log by the wheel's distance, for a wheel the strip cannot step: at the first or last boot. The strip
   *  lies over the log rather than inside its scroller, so the log never sees the wheel itself: without this, a wheel
   *  there does nothing at all. Given in pixels, whatever the event's own unit was. Absent: the event is left to the
   *  page. */
  spin?: (pixels: number) => void
  className?: string
  /** Boot records (`api/boots`), named date-time-lock-bootinfo: a boot starting at a recorded line is listed by its name. */
  records?: readonly BootRecord[]
}

/** The most ticks drawn: more boot lines than this share ticks by position, so the rail costs the same however many. */
const MAX_TICKS = 400

export function BootRail({ board, die, marks, lines, first, count, current, go, stamp, spin, className = 'bl-boots', records = [] }: BootRailProps) {
  const [hidden, setHidden] = useState(() => hiddenMarks(board, die))
  const [open, setOpen] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => setHidden(hiddenMarks(board, die)), [board, die])
  useEffect(() => {
    if (!open) return
    const away = (event: MouseEvent) => { if (!panel.current?.contains(event.target as Node)) setOpen(false) }
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', away); document.addEventListener('keydown', key)
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', key) }
  }, [open])
  const byId = useMemo(() => new Map(marks.map(mark => [mark.id, mark])), [marks])
  const shown = useMemo(() => hidden.length ? lines.filter(line => !hidden.includes(line.id)) : lines, [lines, hidden])
  const boots = useMemo(() => groupBoots(lines, marks), [lines, marks])
  // The boots a person can go to: those with a stage they show, each named by its first such stage — as the panel lists
  // them. A boot whose stages are all hidden is not counted and not stepped over.
  const visible = useMemo(() => boots.map(boot => boot.stages.filter(stage => !hidden.includes(stage.id))).filter(stages => stages.length), [boots, hidden])
  // ‹ › go to the boot before or after the one being read, not to the stages inside it: a boot is a whole run of
  // stages, and a person pressing "上一次启动" means the boot, not U-Boot's banner after the kernel's. Both step from
  // the boot the counter names, so the counter and the buttons always agree however the view is scrolled. The wheel
  // over the strip steps the same way.
  // A boot is entered at its first shown stage, which is its Boot ROM line whenever the backend marks one — a person
  // scrolling the strip is scanning for boots, not for a stage inside one, and the stages themselves are reached by
  // clicking their ticks. Boots are grouped in stage order (`groupBoots`), so a boot's first shown line is its earliest.
  const starts = visible.map(stages => stages[0]!)
  // Where the view is among the boots: the last boot that began at or before the line in the middle of the view.
  const here = bootNear(starts, current + 1, 'previous')
  const step = (direction: 'next' | 'previous'): boolean => {
    if (!starts.length) return false
    // From the boot's own first line: the last start before it is the boot before, and the first after it the next. At
    // either end there is nowhere to go, and the wheel is the log's again.
    const from = here ? here.line : current
    const to = bootNear(starts, from, direction)
    if (!to) return false
    go(to.line)
    return true
  }
  const [hot, setHot] = useState(false)
  const stepping = useRef(0)
  const stepNow = useRef(step)
  stepNow.current = step
  const spinNow = useRef(spin)
  spinNow.current = spin
  const attached = useRef<{ element: HTMLDivElement, wheel: (event: WheelEvent) => void } | null>(null)
  const rail = useCallback((element: HTMLDivElement | null) => {
    if (attached.current) { attached.current.element.removeEventListener('wheel', attached.current.wheel); attached.current = null }
    if (!element) return
    const wheel = (event: WheelEvent) => {
      // A trackpad sends many small deltas in a hundred milliseconds; the step is one per gesture, not per event. The
      // rest of a gesture that stepped is that step, not a scroll under it.
      const pixels = wheelPixels(event)
      if (!pixels) return
      const at = Date.now()
      if (at - stepping.current < 120) { event.preventDefault(); return }
      if (stepNow.current(pixels > 0 ? 'next' : 'previous')) { stepping.current = at; event.preventDefault(); return }
      // Nowhere to step — the first boot going back, the last one going on: the wheel is the log's, wherever the pointer
      // is over the console. The strip overlays the log rather than sitting in its scroller, so the log never sees the
      // wheel itself: `spin` hands it over. Without one, the event is left as it is, and the page scrolls it.
      const scroll = spinNow.current
      if (scroll) { event.preventDefault(); scroll(pixels) }
    }
    // The first wheel's own default scroll is stopped before a step can take it: the strip is over the log, and a log
    // scrolled by half a line for every step is a jump a person did not ask for.
    element.addEventListener('wheel', wheel, { passive: false })
    attached.current = { element, wheel }
  }, [])
  // No lines, nothing to draw; a view that is not laid out yet (`count` 0) draws nothing either.
  if (!lines.length || count <= 0) return null
  // Every line is numbered in the caller's view (`first`..`first + count - 1`), and is scrolled to there.
  const place = (line: number) => Math.min(1, Math.max(0, (line - first + 0.5) / count))
  // One tick per pixel row's worth of the log at most: the rail stays light on a log with thousands of boots.
  const ticks: BootLine[] = []
  let last = -1
  for (const line of shown) { const at = Math.floor(place(line.line) * MAX_TICKS); if (at !== last) { ticks.push(line); last = at } }
  const toggle = (id: string) => setHidden(now => {
    const next = now.includes(id) ? now.filter(other => other !== id) : [...now, id]
    // Hiding every kind would leave nothing to go to: showing all again.
    const kept = marks.every(mark => next.includes(mark.id) || !lines.some(line => line.id === mark.id)) ? [] : next
    setHiddenMarks(board, die, kept)
    return kept
  })
  const at = here ? starts.findIndex(start => start.line === here.line) : -1
  const now = at >= 0 ? boots.find(boot => boot.stages.includes(starts[at]!)) ?? null : null
  const present = marks.filter(mark => lines.some(line => line.id === mark.id))
  return (
    <div className={className} data-open={open || undefined} data-hot={hot || undefined}
      onPointerEnter={() => setHot(true)} onPointerLeave={() => setHot(false)}>
      <div className="rail" role="navigation" aria-label="启动" ref={rail}>
        {ticks.map(line => {
          const mark = byId.get(line.id)
          return <button key={line.line} type="button" className={`tick t-${mark?.tone ?? 'loader'}${now?.stages.some(stage => stage.line === line.line) ? ' now' : ''}`}
            style={{ top: `${place(line.line) * 100}%` }} title={`${mark?.title ?? line.id} · 第 ${line.line + 1} 行\n${line.text}`} aria-label={`${mark?.title ?? line.id}，第 ${line.line + 1} 行`} onClick={() => go(line.line)} />
        })}
      </div>
      <div className="knob" ref={panel}>
        <button type="button" className="kb" aria-label="上一次启动" title="上一次启动" onClick={() => step('previous')}>‹</button>
        <button type="button" className="kn" aria-expanded={open} title="启动：选一次，或只看某些阶段" onClick={() => setOpen(!open)}>
          {at >= 0 ? `${at + 1}/${visible.length}` : `${visible.length}`}<i>次启动</i>{hidden.length > 0 && <b className="dot" />}
        </button>
        <button type="button" className="kb" aria-label="下一次启动" title="下一次启动" onClick={() => step('next')}>›</button>
        {open && <div className="panel" role="dialog" aria-label="启动">
          <div className="kinds">{present.map(mark => (
            <button key={mark.id} type="button" className={`kind t-${mark.tone}${hidden.includes(mark.id) ? '' : ' on'}`} aria-pressed={!hidden.includes(mark.id)} onClick={() => toggle(mark.id)}>{mark.title}</button>
          ))}</div>
          <div className="blist">{[...boots].reverse().slice(0, 200).map(boot => <BootRow key={boot.line} boot={boot} byId={byId} hidden={hidden} now={boot === now} stamp={stamp} record={recordNear(records, boot.line)} go={line => { go(line); setOpen(false) }} />)}</div>
          {boots.length > 200 && <div className="more">只列了最近 200 次</div>}
        </div>}
      </div>
    </div>
  )
}

/**
 * A wheel event's distance in pixels. A browser reports a wheel in pixels, in lines (Firefox, three lines a notch, which
 * it means as the log's own rows) or in pages; both callers scroll a box in pixels, so the two are converted here once.
 * The row is a console's own: 16px matches xterm's default cell height, and is what the log list draws per line.
 */
export function wheelPixels(event: WheelEvent): number {
  if (event.deltaMode === 1) return event.deltaY * 16
  if (event.deltaMode === 2) return event.deltaY * (event.view?.innerHeight ?? 800)
  return event.deltaY
}

/** The time a line carries at its start, in the console's own form (`stamp`), or the common one when it names none. */
export function bootTime(text: string, source?: string): string | undefined {
  const own = source ? safely(source) : null
  return own?.exec(text)?.[1] ?? (/^\[(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\]/.exec(text)?.[1])
}
const safely = (source: string): RegExp | null => { try { return source && source.length <= 400 && !/\(\?<|\(\?P/.test(source) ? new RegExp(source) : null } catch { return null } }

/** The boot record whose first line is `line` (or starts on that line), when one was recorded. */
function recordNear(records: readonly BootRecord[], line: number): BootRecord | null {
  let lo = 0, hi = records.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (records[mid]!.line < line) lo = mid + 1; else hi = mid }
  const found = records[lo]
  return found && found.line === line ? found : null
}

function BootRow({ boot, byId, hidden, now, stamp: source, record, go }: { boot: Boot, byId: Map<string, BootMark>, hidden: string[], now: boolean, stamp?: string, record?: BootRecord | null, go: (line: number) => void }) {
  const stages = boot.stages.filter(stage => !hidden.includes(stage.id))
  if (!stages.length) return null
  // The time the boot began, where the console's lines carry it in the backend's own form.
  const stamp = record?.at || bootTime(boot.stages[0]!.text, source)
  return (
    <div className={`boot${now ? ' now' : ''}`}>
      <button type="button" className="head" title={record?.name ?? undefined} onClick={() => go(stages[0]!.line)}><span className="n">{record ? record.name : `#${boot.number}`}</span>{record ? null : stamp ? <span className="ts">{stamp.slice(5)}</span> : <span className="ts">第 {boot.line + 1} 行</span>}</button>
      <span className="stages">{stages.map(stage => <button key={stage.line} type="button" className={`st t-${byId.get(stage.id)?.tone ?? 'loader'}`} title={stage.text} onClick={() => go(stage.line)}>{byId.get(stage.id)?.title ?? stage.id}</button>)}</span>
    </div>
  )
}
