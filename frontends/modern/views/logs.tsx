/**
 * A board's serial log, the whole of it: a list as long as the log, of which only the lines in view are drawn, read
 * from boardd in aligned chunks (cached in memory and in the browser's persistent store, and read ahead around the
 * view so a scroll or a jump finds its lines ready). Lines that are not read yet are never drawn as blank numbered
 * rows: the view keeps what it showed and says it is reading, rather than showing hole after hole.
 *
 * A search asks boardd where every match is; the count shows at once, and the next and previous match are scrolled to
 * exactly by their line numbers. At the bottom it follows new lines as they come, through boardd's tail stream (one
 * long-lived stream, not a poll per page). A time range or a boot (one of the board's boot records, named
 * `日期时间-lock-bootinfo`) narrows what the list is, drawing a log of just those rows.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { logs, rangeOf, RANGES, type BootRecord, type LogMeta, type LogResult, type LogSearch } from '../../../src/ui/logs.ts'
import { CHUNK, inView, isHit, LogPages, nextHit } from '../../../src/ui/logview.ts'
import { segments } from '../../../src/ui/highlight.ts'
import { BootRail } from '../../../src/ui/bootrail.tsx'
import { bootMarks, type BootLine, type BootMark } from '../../../src/ui/boots.ts'
import { cachedBoots, cachedBounds, cachedMeta, cachedPage, cachedRecords, cachedView, focusLine, metaFresh, noteBoots, noteBounds, noteMeta, noteRecords, noteTail, noteView, onLogCopy, openLogStorage, selectRange, sessionOf, sessionReader, sessionHasMeta, sessionHasRange, showCachedRange, ensureBoots, ensureRecords, ensureMeta, fillRange } from '../../../src/ui/logcache.ts'
import { copyText, Icon, useUI } from '../kit.tsx'

const STAMP = /^\[(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\] ?/
/** A range picked in an input, as a serial log stamps a line: `2026-11-10 08:50:00`, without the `.000` a browser may add. */
const asStamp = (value: string): string | undefined => value ? value.replace('T', ' ').replace(/\.\d+$/, '') : undefined
const plain = (text: string) => text.replace(/\u0000/g, '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b./g, '')
/** One line's height: every line is one row (long lines scroll sideways), so line n is at n rows. */
const ROW = 19
/** Browsers stop scrolling an element past a few million pixels: a longer log is scaled into this height. */
const MAX_HEIGHT = 8_000_000
/** How many matches a page takes from boardd: enough to step through, few enough that the answer stays small. */
const MAX_HITS = 100_000
/** Boot records kept: the dropdown groups them by date; a log of many years only fills memory. */
const MAX_BOOTS = 20_000

function pattern(grep: string, regex: boolean): RegExp | null | 'bad' {
  if (!grep) return null
  try { return new RegExp(regex ? grep : grep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') } catch { return 'bad' }
}
function Marked({ text, rx }: { text: string, rx: RegExp | null }) {
  if (!rx) return <>{text}</>
  const parts: Array<string | JSX.Element> = []
  let last = 0
  for (const match of text.matchAll(new RegExp(rx.source, 'gi'))) { if (!match[0]) break; parts.push(text.slice(last, match.index), <mark key={match.index}>{match[0]}</mark>); last = match.index! + match[0].length }
  parts.push(text.slice(last))
  return <>{parts}</>
}

/** A line's text with its result words coloured (`highlight.ts`), and the search's matches marked inside them: a word
 *  that both says how the line went and matches the search keeps both, its colour and its mark. */
function LogText({ text, rx }: { text: string, rx: RegExp | null }) {
  return <>{segments(text).map((part, index) => part.tone
    ? <span key={index} className={`e-${part.tone}`}><Marked text={part.text} rx={rx} /></span>
    : <Marked key={index} text={part.text} rx={rx} />)}</>
}

/** What the log opens on: a search handed over from the console. */
export interface LogQuery { grep: string, regex: boolean, line?: number }

const dateOf = (stamp: string) => stamp.slice(0, 10)

/** The range picker: quick ranges, a custom range, and the board's boot records (grouped by date, filterable by date). */
function RangePicker({ range, onRange, boots, boot, onBoot, bootDate, onBootDate, bootsLoading }: {
  range: string, onRange: (value: string) => void, boots: BootRecord[], boot: BootRecord | null, onBoot: (id: string) => void,
  bootDate: string, onBootDate: (value: string) => void, bootsLoading?: boolean,
}) {
  const dates = useMemo(() => [...new Set(boots.map(item => dateOf(item.at)))].sort().reverse(), [boots])
  const shown = useMemo(() => boots.filter(item => !bootDate || dateOf(item.at) === bootDate), [boots, bootDate])
  const value = boot ? `boot:${boot.id}` : range
  return <>
    <select value={value} onChange={event => {
      const next = event.target.value
      if (next.startsWith('boot:')) onBoot(next.slice(5))
      else { onBoot(''); onRange(next) }
    }} aria-label="搜索的时间范围">
      {RANGES.map(item => <option key={item.label} value={item.minutes === null ? 'all' : String(item.minutes)}>{item.label}</option>)}
      <option value="custom">自定义…</option>
      {(boots.length > 0 || bootsLoading) && <optgroup label="历史启动">
        {shown.map(item => <option key={item.id} value={`boot:${item.id}`}>{item.name}</option>)}
        {!boots.length && <option value="" disabled>正在读启动记录…</option>}
      </optgroup>}
    </select>
    {boots.length > 0 && <select value={bootDate} onChange={event => onBootDate(event.target.value)} aria-label="按日期筛选启动">
      <option value="">全部日期</option>
      {dates.map(day => <option key={day} value={day}>{day}</option>)}
    </select>}
    {boot && <span className="lbootnote" title={boot.name}>{boot.name}</span>}
  </>
}

export function LogPanel({ board, die, query }: { board: string, die?: string, query?: LogQuery | null }) {
  const ui = useUI()
  // The log opens on the last day, not on all of it: a console's log grows for months, and reading all of it is a
  // wait and a half-scrolled page before anything is seen. A person who wants older lines picks a range or 全部.
  // The view the board's log was last on (range, custom bounds, the boot picked): restored from the session or the
  // persistent store, so switching tabs or reloading opens where the person was, on cached rows.
  const saved = useMemo(() => cachedView(board, die), [board, die])
  // The range the view opens on, from what the session already knows: a cached range's bounds (or the whole log's
  // metadata). Seeded into the pages before the first frame so a cached view draws its rows at once, never an empty
  // "no rows" frame.
  const savedRange = saved?.range ?? String(24 * 60)
  const savedBoot = saved?.bootId ? cachedRecords(board, die).find(item => item.id === saved.bootId) : undefined
  const initScope = savedBoot ? `boot:${savedBoot.id}` : savedRange === 'all' ? 'range:all' : savedRange === 'custom' ? `custom:${asStamp(saved?.since ?? '') ?? ''}|${asStamp(saved?.until ?? '') ?? ''}` : `range:${savedRange}`
  const initBox = (() => {
    const box = cachedBounds(board, die, initScope)
    if (box) return box
    if (savedBoot) return null
    const meta = cachedMeta(board, die)
    return meta && (savedRange === 'all' || !saved || savedRange === String(24 * 60)) ? { base: meta.base, total: meta.total, origin: meta.origin ?? null, at: 0 } : null
  })()
  const [range, setRange] = useState(savedRange)
  const [since, setSince] = useState(saved?.since ?? '')
  const [until, setUntil] = useState(saved?.until ?? '')
  const [grep, setGrep] = useState(query?.grep ?? '')
  const [regex, setRegex] = useState(query?.regex ?? false)
  const [found, setFound] = useState<LogResult | null>(null)
  const [searching, setSearching] = useState(false)
  const [current, setCurrent] = useState(-1)
  const [source, setSource] = useState<LogResult['source'] | null>(null)
  // How the backend prefixes a line with its time, as boardd reports it: the view strips and draws it by this format, not
  // one of its own. A log from before this answer, or a backend that stamps nothing, keeps the common `[YYYY-MM-DD …]`.
  const [sourceStamp, setSourceStamp] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Whether the first read is in AND the lines in view have been read: the veil stays until the person has text to
  // read, not just the log's size — the size arrives first, and the lines are a second read after it.
  const [sized, setSized] = useState(() => !!initBox)
  // Whether the first screen has text to show: on a cached board (the session or IndexedDB holds its range and lines)
  // the first frame already has it, so the veil never shows at all; a cold log shows the veil until its visible chunks
  // are read and drawn.
  const [loaded, setLoaded] = useState(() => !!initBox && sessionHasRange(board, die, initBox.base, initBox.total))
  const [follow, setFollow] = useState(true)
  const [jumping, setJumping] = useState(false)
  const [view, setView] = useState({ top: 0, height: 400 })
  const [marks, setMarks] = useState<BootMark[]>([])
  const [bootLines, setBootLines] = useState<BootLine[]>(() => [...cachedBoots(board, die)])
  const [records, setRecords] = useState<BootRecord[]>(() => [...cachedRecords(board, die)])
  const [recordsLoading, setRecordsLoading] = useState(() => cachedRecords(board, die).length === 0)
  const [linesTick, setLinesTick] = useState(0)
  const [bootId, setBootId] = useState(saved?.bootId ?? '')
  const [bootDate, setBootDate] = useState(saved?.bootDate ?? '')
  const boot = useMemo(() => records.find(item => item.id === bootId) ?? null, [records, bootId])
  // Bumped when a chunk of lines is read: what the veil waits for is a chunk arriving, which changes nothing else the
  // view is drawn from.
  const [revision, redraw] = useReducer((n: number) => n + 1, 0)
  const box = useRef<HTMLDivElement>(null)
  // The shared session of this board's log (`logcache.ts`): it lives across tab switches, other pages and reloads
  // (IndexedDB holds chunks, metadata, boot lines and records). A view reads its lines through it, and a cached range
  // renders on the first frame without a request or a veil.
  const session = useMemo(() => sessionOf(board, die), [board, die])
  const pages = useMemo(() => new LogPages(sessionReader(board, die), redraw, page => cachedPage(board, die, page)), [board, die])
  useEffect(() => { void openLogStorage() }, [])
  // Every change the session reports (a background window landed, metadata or bounds refreshed) redraws the view.
  useEffect(() => onLogCopy((who, chip) => { if (who === board && (chip ?? '') === (die ?? '')) { redraw(); setLinesTick(t => t + 1) } }), [board, die])
  const span = useMemo(() => {
    if (boot) return {}
    return range === 'custom' ? { since: asStamp(since), until: asStamp(until) } : rangeOf(range === 'all' ? null : Number(range))
  }, [boot, range, since, until])
  const ranged = !!(span.since || span.until) && !boot
  const text = grep.trim(), rx = pattern(text, regex)
  const bootSpan = useMemo(() => {
    if (!boot) return null
    const next = records.filter(item => item.line > boot.line).sort((a, b) => a.line - b.line)[0] ?? null
    return { since: boot.at, ...(next ? { until: next.at } : {}) }
  }, [boot, records])
  const search: LogSearch = { board, die, ...(bootSpan ?? span), grep: text || undefined, regex }
  const scope = boot ? `boot:${boot.id}` : range === 'all' ? 'range:all' : range === 'custom' ? `custom:${span.since ?? ''}|${span.until ?? ''}` : `range:${range}`

  // A search handed over from the console: take it as this panel's own.
  useEffect(() => { if (query) { setGrep(query.grep); setRegex(query.regex) } }, [query])

  // The view's rows: the whole log (`base`/`total` of its metadata), or a range's (the cached bounds of the selected
  // range/boot). Only `meta` and bounds answers set them; a window answer says how big the *log* is, not the list.
  const rangeBase = useRef<number | null>(null)
  const rangeEmpty = useRef(false)
  const spanRef = useRef(span)
  spanRef.current = span
  const bootRef = useRef<BootRecord | null>(boot)
  bootRef.current = boot
  // A read that answers after the panel moved to another board writes nothing: its lines are another board's.
  const keyRef = useRef('')
  keyRef.current = `${board}\0${die ?? ''}`

  /** Show a range's rows from the session's bounds (cache first) and let its fill begin; returns the bounds. */
  const showRange = useCallback(async (live: () => boolean, force = false) => {
    const key = keyRef.current
    try {
      const box = await selectRange(board, die, spanRef.current, scope, force)
      if (key !== keyRef.current || !live() || !box) return
      rangeBase.current = box.total ? box.base : null
      rangeEmpty.current = box.total === 0
      pages.show(rangeBase.current ?? 0, box.total, box.origin ?? null)
      setError(null)
    } catch (failure) { if (key === keyRef.current && live()) setError((failure as Error).message) }
    finally { if (key === keyRef.current && live()) setSized(true) }
  }, [pages, board, die, scope])

  /** The whole log: its metadata from the session (cache first) drawn at once; when the session's answer is not fresh
   *  it is revalidated in the background (the session notifies every view, no request blocks the first screen). */
  const readEnd = useCallback((options: { fresh?: boolean } = {}) => {
    const key = keyRef.current
    const cached = cachedMeta(board, die)
    const apply = (meta: LogMeta) => {
      setSource(meta.source); setSourceStamp(meta.stamp ?? null)
      const start = rangeBase.current
      const end = meta.base + meta.total
      if (start === null) {
        pages.show(meta.base, meta.total, meta.origin ?? null)
        // 全部: the background fill reads the whole log after the newest screen is there.
        if (!ranged && !bootRef.current) fillRange(board, die, { base: meta.base, total: meta.total, origin: meta.origin ?? null })
      }
      // A range that closes where a person said does not grow; an open one grows with the log.
      else if (!spanRef.current.until && !bootRef.current) { const from = Math.max(start, meta.base); pages.show(from, Math.max(0, end - from), meta.origin ?? null) }
      setError(null); setSized(true)
    }
    if (cached) apply(cached)
    if (cached && !options.fresh && metaFresh(board, die)) return
    void ensureMeta(board, die, !!options.fresh).then(meta => {
      if (!meta || key !== keyRef.current) return
      apply(meta)
    }).catch(failure => { if (key === keyRef.current && !cached) setError((failure as Error).message) })
  }, [pages, board, die, ranged])

  // The rows the panel opens on. A cached range draws on the first frame (its bounds and chunks in memory or IndexedDB),
  // then is validated in the background; an uncached one waits for the persistent store to restore before it calls
  // itself cold, then reads its bounds once and shows the veil until its lines land.
  useLayoutEffect(() => {
    let live = true
    rangeBase.current = null
    rangeEmpty.current = false
    const key = keyRef.current
    const cachedBox = boot ? null : cachedBounds(board, die, scope)
    const meta = cachedMeta(board, die)
    if (boot && cachedRecords(board, die).some(item => item.id === boot.id) && meta) {
      // A boot's bounds are known (or read below): the effect below shows them. Nothing to block the first frame here.
      const box = cachedBounds(board, die, scope)
      if (box) { pages.show(box.base, box.total, box.origin ?? null); setSized(true) }
      return () => { live = false }
    }
    if (cachedBox) {
      rangeBase.current = cachedBox.total ? cachedBox.base : null
      rangeEmpty.current = cachedBox.total === 0
      pages.show(rangeBase.current ?? 0, cachedBox.total, cachedBox.origin ?? null)
      setSized(true)
      if (ranged) void showRange(() => live)
      else void readEnd()
      return () => { live = false }
    }
    if (!ranged) {
      // The whole log: cached metadata (when there is one) draws now; the fresh answer is asked in the background.
      if (meta) {
        rangeBase.current = meta.base
        pages.show(meta.base, meta.total, meta.origin ?? null)
        setSource(meta.source); setSourceStamp(meta.stamp ?? null)
        setSized(true)
        void readEnd()
        return () => { live = false }
      }
      // After a reload the index still holds the range and metadata: wait for it before showing the veil.
      if (session.hydrating) {
        setSized(false)
        void session.hydrating.then(() => {
          if (!live || key !== keyRef.current) return
          const box = cachedBounds(board, die, scope)
          const got = cachedMeta(board, die)
          if (box) {
            rangeBase.current = box.total ? box.base : null
            rangeEmpty.current = box.total === 0
            pages.show(rangeBase.current ?? 0, box.total, box.origin ?? null)
            setSized(true)
            if (ranged) void showRange(() => live)
            else void readEnd()
          } else if (got) {
            rangeBase.current = got.base
            pages.show(got.base, got.total, got.origin ?? null)
            setSource(got.source); setSourceStamp(got.stamp ?? null)
            setSized(true)
            void readEnd()
          } else {
            setSized(false)
            void readEnd()
          }
        })
        return () => { live = false }
      }
      setSized(false)
      void readEnd()
      return () => { live = false }
    }
    setSized(false)
    void showRange(() => live)
    return () => { live = false }
  }, [board, die, scope, ranged, pages, readEnd, showRange, session])

  // A boot picked in the dropdown: its range is the boot's first line to the next boot's (or the log's end). The boot's
  // line is looked up once for the log's shape and its bounds cached, so returning to the boot draws at once too.
  useEffect(() => {
    if (!boot) return
    const cachedBox = cachedBounds(board, die, scope)
    if (cachedBox) {
      rangeBase.current = cachedBox.total ? cachedBox.base : null
      rangeEmpty.current = cachedBox.total === 0
      pages.show(rangeBase.current ?? 0, cachedBox.total, cachedBox.origin ?? null)
      fillRange(board, die, { base: cachedBox.base, total: cachedBox.total, origin: cachedBox.origin ?? null })
      setSized(true)
      setFollow(false)
      const el = box.current
      if (el) { el.scrollTop = 0; setView({ top: 0, height: el.clientHeight || 400 }) }
      // Validate and keep the fill going in the background.
      if (ranged) void showRange(() => true, true)
      return
    }
    if (rangeBase.current === boot.line) return
    let live = true
    setSized(false)
    const key = keyRef.current
    void (async () => {
      try {
        // The next boot in line order (records are newest first): this boot's lines run to its first line.
        const next = records.filter(item => item.line > boot.line).sort((a, b) => a.line - b.line)[0] ?? null
        const got = await logs.window({ board, die, at: `line:${boot.line}`, before: 0, after: 0 })
        if (!live || key !== keyRef.current) return
        const start = boot.line
        const origin = got.origin ?? null
        const total = got.total ?? 0, base = got.base ?? 0
        let end = total + base
        if (next) end = Math.min(end, next.line)
        noteBounds(board, die, scope, { base: start, total: Math.max(0, end - start), origin })
        fillRange(board, die, { base: start, total: Math.max(0, end - start), origin: origin ?? null })
        rangeBase.current = start
        rangeEmpty.current = false
        setFollow(false)
        pages.show(start, Math.max(0, end - start), origin)
        const el = box.current
        if (el) { el.scrollTop = 0; setView({ top: 0, height: el.clientHeight || 400 }) }
        setError(null)
      } catch (failure) { if (live && key === keyRef.current) setError((failure as Error).message) }
      finally { if (live && key === keyRef.current) setSized(true) }
    })()
    return () => { live = false }
  }, [boot?.id, board, die, pages, records, scope])

  const boardRef = useRef(board); boardRef.current = board
  const dieRef = useRef(die); dieRef.current = die

  // Another board's log is another view: its own boot and range. The session's cache carries across tabs and pages.
  useEffect(() => { setBootId(''); setBootDate(''); setRange(String(24 * 60)); setSince(''); setUntil(''); setLinesTick(0) }, [board, die])

  // Remember the view picked for this board (restored on the next mount/reload).
  useEffect(() => { noteView(board, die, { range, since, until, bootId, bootDate }) }, [board, die, range, since, until, bootId, bootDate])

  // Boot lines, boot records and the boot mark definitions: from the session at once (cached in memory and IndexedDB),
  // revalidated in the session's background. Nothing here blocks the log's first screen. One listener keeps both the
  // cache and the view in step (an effect that reads the snapshot is run again on every change, no second listener).
  const bootCountRef = useRef(0)
  const recordsKey = useRef('')
  useEffect(() => {
    let live = true
    const meta = cachedMeta(board, die)
    if (meta) { setSource(meta.source); setSourceStamp(meta.stamp ?? null) }
    void bootMarks(board, die).then(found => { if (live) setMarks(found) }, () => {})
    // The session reads them in the background when stale (or already holds fresh ones): no response here is waited on.
    void ensureBoots(board, die).then(list => {
      if (!live || !list.length) return
      noteBoots(board, die, [...list])
    }).catch(() => {})
    void ensureRecords(board, die).then(list => {
      if (!live) return
      setRecordsLoading(false)
      if (!list.length) return
      noteRecords(board, die, [...list])
    }).catch(() => { if (live) setRecordsLoading(false) })
    return () => { live = false }
  }, [board, die])
  useEffect(() => {
    const apply = () => {
      if (board !== boardRef.current || (die ?? '') !== dieRef.current) return
      const nextBoots = [...cachedBoots(board, die)]
      setBootLines(prev => prev.length === nextBoots.length && prev.every((line, i) => line === nextBoots[i]) ? prev : nextBoots)
      const nextRecords = [...cachedRecords(board, die)]
      setRecords(prev => prev.length === nextRecords.length && prev.every((r, i) => r === nextRecords[i]) ? prev : nextRecords)
      const meta = cachedMeta(board, die)
      if (meta) { setSource(meta.source); setSourceStamp(meta.stamp ?? null) }
      // A new boot record: the range picker's selected boot may have been restored from the last visit.
      const list = nextRecords.map(item => item.id).join(',')
      if (recordsKey.current && recordsKey.current !== list && bootId && !nextRecords.some(item => item.id === bootId)) setBootId('')
      recordsKey.current = list
    }
    const off = onLogCopy((who, chip) => { if (who === board && (chip ?? '') === (die ?? '')) apply() })
    return off
  }, [board, die, bootId])

  // A new boot line arrived (the tail stream saw the log grow): read the records again for the new boot.
  const bootCount = bootLines.length
  useEffect(() => {
    if (!bootCount) return
    if (bootCount > bootCountRef.current) void ensureRecords(board, die, true).then(list => { if (list.length) noteRecords(board, die, [...list]) }).catch(() => {})
    bootCountRef.current = bootCount
  }, [bootCount, board, die])

  // Following: one long-lived tail stream per board while the panel is open and the tab is visible. The stream says the
  // log's meta (`hello`), new lines as they are written, and a reset when its oldest lines were purged or it was cut.
  // Nothing polls: a quiet log costs nothing, and a page hidden in another tab is not followed at all.
  const reloadRef = useRef<() => void>(() => {})
  const tailMeta = useRef<{ base: number, total: number, origin: string | null } | null>(null)
  useEffect(() => {
    if (!follow) return
    let stream: EventSource | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    let stopped = false
    let attempt = 0
    const connect = () => {
      if (stopped) return
      const meta = pages
      const fromLine = meta.base + meta.total
      try { stream = new EventSource(logs.tailUrl({ board, die, fromLine })) } catch { schedule(); return }
      const source_ = stream
      const on = (name: string, fn: (data: any) => void) => source_.addEventListener(name, event => {
        if (source_ !== stream) return
        attempt = 0
        let data: any = null
        try { data = JSON.parse((event as MessageEvent).data) } catch { return }
        fn(data)
      })
      on('hello', data => {
        tailMeta.current = data
        noteTail(board, die, data)
        if (data.source !== source) setSource(data.source)
        if (data.stamp !== undefined) setSourceStamp(data.stamp ?? null)
      })
      on('lines', data => {
        // New lines arrived: the list grows to the log's new end, and only the new range is read (at line end, one
        // chunk) — what was read before is cached. The follow effect at the bottom scrolls there.
        const metaNow = tailMeta.current
        if (metaNow && data.origin !== undefined && metaNow.origin !== null && data.origin !== null && metaNow.origin !== data.origin) return
        noteTail(board, die, data)
        const start = rangeBase.current
        const end = (data.base ?? 0) + (data.total ?? 0)
        const before = pages.total
        if (start === null) pages.show(data.base ?? 0, data.total ?? 0, data.origin ?? null)
        else if (!spanRef.current.until && !bootRef.current) { const from = Math.max(start, data.base ?? 0); pages.show(from, Math.max(0, end - from), data.origin ?? null) }
        if (pages.total > before) {
          // Read the newly arrived rows (their chunk) without waiting, so the view has text when it scrolls down.
          pages.prefetch(Math.max(pages.base, pages.base + before), pages.end)
          setLinesTick(t => t + 1)
        }
        void ensureBoots(board, die, true).then(list => { if (list.length) noteBoots(board, die, list) }).catch(() => {})
      })
      on('reset', data => {
        tailMeta.current = data
        // The log's numbering changed: what the view showed is another log's now. Draw the new one from its end.
        setSized(false)
        rangeBase.current = null
        pages.forget()
        noteTail(board, die, data)
        pages.show(data.base ?? 0, data.total ?? 0, data.origin ?? null)
        setBootLines([])
        if (ranged) void showRange(() => true)
        else void readEnd()
        void ensureBoots(board, die, true).then(list => { if (list.length) noteBoots(board, die, list) }).catch(() => {})
        void ensureRecords(board, die, true).then(list => { if (list.length) noteRecords(board, die, [...list]) }).catch(() => {})
      })
      source_.onerror = () => {
        if (source_ !== stream) return
        source_.close(); stream = null
        schedule()
      }
    }
    const schedule = () => {
      if (stopped) return
      const wait = Math.min(1000 * 2 ** attempt, 10_000)
      attempt++
      timer = setTimeout(connect, wait)
    }
    const start = () => { attempt = 0; connect() }
    const visibility = () => {
      if (document.hidden) { if (stream) { stream.close(); stream = null } if (timer) { clearTimeout(timer); timer = null } }
      else if (!stream) start()
    }
    if (!document.hidden) start()
    document.addEventListener('visibilitychange', visibility)
    return () => {
      stopped = true
      document.removeEventListener('visibilitychange', visibility)
      if (timer) clearTimeout(timer)
      if (stream) stream.close()
    }
  }, [follow, board, die, pages, ranged, showRange, readEnd])

  // Scaled when the log is taller than a browser scrolls: a row's place is still its number, times `scale`.
  const rows = pages.total, height = Math.min(rows * ROW, MAX_HEIGHT), scale = rows * ROW > MAX_HEIGHT ? MAX_HEIGHT / (rows * ROW) : 1
  const rowAt = (top: number) => top / (ROW * scale)
  const shown = inView(rowAt(view.top) * ROW, view.height, ROW, pages.base, rows, Math.max(200, Math.ceil(view.height / ROW) * 2))
  useEffect(() => { pages.need(shown.from, shown.to).catch(failure => setError((failure as Error).message)) }, [pages, shown.from, shown.to, linesTick])
  // Rows about to scroll into view are read ahead, as many screens as the read time says is safe (a fast scroll reads
  // further ahead; a slow link needs fewer screens to cover the same time), and only while the tab is visible: a tab
  // in the background neither needs the lines nor should spend the host's reads for them.
  useEffect(() => {
    if (rows <= 0) return
    const run = () => {
      if (document.hidden) return
      const screen = Math.max(1, Math.ceil((view.height || 400) / ROW))
      const latency = pages.latencyMs
      // 300 ms is a couple of screens; a second of latency asks for several; bounded so a slow backend is not flooded.
      const screens = Math.max(2, Math.min(6, Math.ceil((latency || 200) / 150) + 1))
      const extra = screen * screens
      pages.prefetchAround(shown.from, shown.to, extra)
    }
    run()
    document.addEventListener('visibilitychange', run)
    return () => document.removeEventListener('visibilitychange', run)
  }, [pages, rows, view.height, shown.from, shown.to, revision])
  // The rows the view shows are read and on screen: the veil lifts only after a frame has actually painted them (so
  // it never leaves a blank grid behind or flashes an empty frame between the veil and the text). A cached view sets
  // `loaded` on its first render and never shows the veil at all.
  useEffect(() => {
    if (loaded || !sized) return
    // No rows at all (an empty log, an empty range): nothing to read, and the panel says so itself.
    if (pages.total <= 0) { setLoaded(true); return }
    // The view has text once every chunk it spans is read: a chunk boardd answers short at a log's edge leaves its
    // last rows empty and they stay empty, so the veil waits for the chunks, not for a row that will never come.
    if (!pages.have(shown.from, shown.to)) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setLoaded(true))
    })
    return () => cancelAnimationFrame(frame)
  }, [loaded, sized, pages, revision, shown.from, shown.to, view.top, view.height])

  // Following: the newest line stays in view as the log grows. The bottom is where the rows say it is, not where the
  // browser measured it last.
  useLayoutEffect(() => {
    const el = box.current
    if (!follow || !el) return
    const bottom = Math.max(0, height - (el.clientHeight || view.height))
    el.scrollTop = bottom
    setView(now => now.top === bottom ? now : { top: bottom, height: el.clientHeight || now.height })
  }, [follow, height])
  /** Read the rows just past where the view is going, so the next flick of the wheel already has them. */
  const lastTop = useRef(0)
  const frame = useRef(0)
  const pending = useRef<{ top: number, height: number, follow: boolean } | null>(null)
  const setFollowers = (value: boolean) => setFollow(value)
  const onScroll = () => {
    const el = box.current
    if (!el) return
    const top = el.scrollTop, height_ = el.clientHeight || view.height
    const before = lastTop.current
    lastTop.current = top
    pending.current = { top, height: height_, follow: top + height_ >= height - ROW }
    // A scroll tells the session where the person is looking (that window is read ahead of the rest of the range).
    // The rows about to be shown are read by the view's `need`; only a short read-ahead is started directly here, so a
    // fast flick does not queue a screen's worth of windows behind the rows the person is looking at now.
    if (top !== before) {
      const first = pages.base + Math.floor(rowAt(top)), last = pages.base + Math.ceil(rowAt(top + height_))
      const screen = Math.max(1, Math.ceil(height_ / ROW))
      const fast = Math.abs(top - before) > height_
      const ahead = screen * (fast ? 4 : 2)
      focusLine(board, die, Math.floor((first + last) / 2))
      if (top > before) pages.prefetch(last, Math.min(pages.end, last + ahead))
      else pages.prefetch(Math.max(pages.base, first - ahead), first)
    }
    if (!frame.current) {
      frame.current = requestAnimationFrame(() => {
        frame.current = 0
        const next = pending.current
        if (!next) return
        setView({ top: next.top, height: next.height })
        setFollow(next.follow)
      })
    }
  }
  useEffect(() => () => { if (frame.current) cancelAnimationFrame(frame.current) }, [])
  useLayoutEffect(() => { const el = box.current; if (el) setView({ top: el.scrollTop, height: el.clientHeight || 400 }) }, [])

  // A list that got shorter — a time range picked while scrolled deep in the whole log, or a log that was cut — leaves
  // the scroll past its end, where no row is drawn and the list looks empty: pull it back into the list, at its end.
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const bottom = Math.max(0, height - (el.clientHeight || view.height))
    if (el.scrollTop <= bottom) return
    el.scrollTop = bottom
    setView({ top: bottom, height: el.clientHeight || view.height })
    // A boot picked was scrolled to its start already: its range is shorter than the log's end the view followed.
    if (!bootRef.current) setFollow(true)
  }, [height])

  // Where every match is: boardd counts them and gives their numbers; the lines are read only as they come into view.
  // A newer search stops the one still running, so typing does not leave a queue of scans behind it.
  useEffect(() => {
    if (!rx || rx === 'bad') { setFound(null); setCurrent(-1); return }
    let live = true
    const stop = new AbortController()
    setSearching(true)
    const timer = setTimeout(() => {
      logs.hits({ ...search, maxHits: MAX_HITS }, stop.signal).then(result => { if (!live) return; pages.size(result); setFound(result); setCurrent(-1) }, failure => { if (live && (failure as Error).name !== 'AbortError') { setFound(null); ui.fail('搜不了日志', failure) } })
        .finally(() => { if (live) setSearching(false) })
    }, 250)
    return () => { live = false; clearTimeout(timer); stop.abort() }
  }, [board, die, text, regex, span.since, span.until, boot?.id])

  const hits = found?.hits ?? []
  /**
   * Scroll so line `number` is in the middle of the view (or near its top: a boot is read from where it starts). When
   * the line's chunk is not read yet, the current content stays on screen with a small jumping hint until it arrives
   * (boardd answers a chunk in one round trip), rather than blanking the list.
   */
  const goTo = (number: number, where: 'middle' | 'top' = 'middle') => {
    const el = box.current
    if (!el) return
    setFollow(false)
    const row = Math.max(0, number - pages.base)
    const offset = where === 'top' ? ROW * 2 : (el.clientHeight || view.height) / 2 - ROW / 2
    const top = Math.max(0, row * ROW * scale - offset)
    const move = () => {
      if (box.current !== el) return
      el.scrollTop = top
      setView({ top, height: el.clientHeight || view.height })
      setJumping(false)
    }
    focusLine(board, die, number)
    if (pages.line(number)) { move(); return }
    setJumping(true)
    // The line's place in the list is its own number (`number - pages.base`), not a page index; a jump reads the chunk
    // holding it and its neighbours, and `need` starts that read as foreground.
    const from = Math.max(pages.base, number - 100), to = Math.min(pages.end, number + 101)
    pages.need(from, to).then(move, move)
  }
  const step = (direction: 'next' | 'previous') => {
    if (!hits.length) return
    const from = current >= 0 ? hits[current]! : pages.base + Math.floor(rowAt(view.top + view.height / 2))
    const index = nextHit(hits, from, direction)
    setCurrent(index)
    goTo(hits[index]!)
  }
  const pickBoot = (id: string) => {
    setFollowers(false)
    setBootId(id)
  }

  // The boots the list shows: with a time range, only those whose lines it holds (the rail places a line by its number).
  const shownBoots = useMemo(() => ranged ? bootLines.filter(line => line.line >= pages.base && line.line < pages.end) : bootLines, [ranged, bootLines, pages.base, pages.total])

  const lines: JSX.Element[] = []
  // The time at a line's start, by the backend's own declared format when it named one (else the common bracket).
  const stampRx = useMemo(() => {
    if (!sourceStamp) return STAMP
    try { return new RegExp(sourceStamp) } catch { return STAMP }
  }, [sourceStamp])
  const hitsSet = useMemo(() => new Set(hits), [found])
  // Take any chunk the session already holds for the rows in view before drawing them, so a cached range (or the
  // background fill that has reached this part) draws on this very frame rather than after a read.
  useMemo(() => {
    if (!pages.total) return
    for (let page = Math.floor(shown.from / CHUNK); page <= Math.floor((shown.to - 1) / CHUNK); page++) {
      if (pages.line(page * CHUNK) || pages.line(Math.min(page * CHUNK + CHUNK - 1, shown.to - 1))) continue
      const cached = cachedPage(board, die, page)
      if (cached) pages.prime(page, cached)
    }
  }, [pages, board, die, shown.from, shown.to, revision])
  let missing = 0
  for (let number = shown.from; number < shown.to; number++) {
    const line = pages.line(number)
    // A row not read yet is not drawn: no blank numbered lines. The area shows a quiet loading hint instead until the
    // chunk arrives (the background fill normally has it long before the scroll gets here).
    if (!line) { missing++; continue }
    const stamp = stampRx.exec(line.text)
    const body = plain(stamp ? line.text.slice(stamp[0].length) : line.text)
    const hit = hitsSet.has(number)
    lines.push(<div key={number} className={`ll${hit ? ' hit' : ''}${hit && hits[current] === number ? ' on' : ''}`} style={{ top: (number - pages.base) * ROW * scale }} data-line={number}>
      <span className="no">{number + 1}</span><span className="ts">{stamp ? stamp[1]!.slice(5) : ''}</span><LogText text={body || ' '} rx={hit && rx !== 'bad' ? rx : null} />
    </div>)
  }
  const download: LogSearch = { board, die, ...(bootSpan ?? span), grep: text || undefined, regex }
  const title = useMemo(() => boot ? boot.name : '', [boot])
  return <>
    <div className="lq">
      <label className="in"><Icon name="search" /><input className={rx === 'bad' ? 'bad' : ''} value={grep} onChange={e => setGrep(e.target.value)} placeholder={regex ? '正则，比如 mmc[0-9]: (error|timeout)' : '搜整个日志：error、mmc、U-Boot…'}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? 'previous' : 'next') } }} /></label>
      {found && <span className="lcount">{hits.length ? `${current >= 0 ? current + 1 : '–'} / ${found.matched}` : '没有匹配'}{found.hitsTruncated ? '+' : ''}</span>}
      {searching && <span className="spin" />}
      <button className="chip" title="上一个（Shift+Enter）" aria-label="上一个匹配" disabled={!hits.length} onClick={() => step('previous')}><Icon name="chev" className="up" /></button>
      <button className="chip" title="下一个（Enter）" aria-label="下一个匹配" disabled={!hits.length} onClick={() => step('next')}><Icon name="chev" className="down" /></button>
      <button className={`chip${regex ? ' on' : ''}`} title="正则" onClick={() => setRegex(!regex)}>.*</button>
      <RangePicker range={range} onRange={value => { setBootId(''); setRange(value) }} boots={records} boot={boot} onBoot={pickBoot} bootDate={bootDate} onBootDate={setBootDate} bootsLoading={recordsLoading} />
      {!boot && range === 'custom' && <><input type="datetime-local" step={1} value={since} onChange={e => setSince(e.target.value)} aria-label="开始" /><span>到</span><input type="datetime-local" step={1} value={until} onChange={e => setUntil(e.target.value)} aria-label="结束" /></>}
    </div>
    <div className="logwrap">
      <div ref={box} className={`logs virt${found ? ' searching' : ''}`} data-testid="log-lines" onScroll={onScroll} title={title || undefined}>
        {rows > 0 && <div className="vspace" style={{ height }}>{lines}</div>}
        {!rows && loaded && <div className="term-empty" style={{ height: '100%' }}>{error ?? (boot ? '这次启动里没有日志' : ranged ? '这段时间里没有日志' : '日志里还没有行')}</div>}
        {missing > 0 && loaded && !jumping && <div className="ljump" role="status"><span className="spin" />正在读这一段…</div>}
        {jumping && <div className="ljump" role="status"><span className="spin" />跳转中…</div>}
      </div>
      {/* The first read says how long the log is and what its end holds; until then an empty panel would read as a log
          with nothing in it, or a page that hung. It covers the list while the answer is on its way. */}
      {!loaded && <div className="loading"><span className="in"><span className="spin" />正在读日志…</span></div>}
      <BootRail board={board} die={die} marks={marks} lines={shownBoots} first={pages.base} count={rows} current={pages.base + Math.floor(rowAt(view.top + view.height / 2))}
        go={line => goTo(line, 'top')} spin={pixels => { const el = box.current; if (el) el.scrollTop += pixels }} className="lboots" records={records} />
    </div>
    <div className="lfoot">
      <span>{rows ? `${ranged || boot ? '这段时间 ' : '共 '}${rows.toLocaleString()} 行` : ''}{found ? ` · ${found.matched.toLocaleString()} 行匹配` : ''}{source === 'buffer' ? ' · 来自串口缓冲（最近的输出）' : ''}{error && rows ? ` · ${error}` : ''}</span>
      <span className="gap" />
      {!follow && <button className="pill" onClick={() => { setFollow(true); setCurrent(-1) }}><Icon name="dl" />到最新</button>}
      <button className="pill" onClick={() => void copyText(ui, logs.wget(download), '复制了 wget 命令')}><Icon name="copy" />复制 wget</button>
      <button className="pill dark" onClick={() => logs.download(download)}><Icon name="dl" />下载 .log</button>
    </div>
  </>
}

