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
import { inView, isHit, LogPages, nextHit } from '../../../src/ui/logview.ts'
import { segments } from '../../../src/ui/highlight.ts'
import { BootRail } from '../../../src/ui/bootrail.tsx'
import { bootMarks, type BootLine, type BootMark } from '../../../src/ui/boots.ts'
import { logCopy, onLogCopy, openLogStorage } from '../../../src/ui/logcache.ts'
import { browserChunkStorage, type ChunkStorage } from '../../../src/ui/logstore.ts'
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
function RangePicker({ range, onRange, boots, boot, onBoot, bootDate, onBootDate }: {
  range: string, onRange: (value: string) => void, boots: BootRecord[], boot: BootRecord | null, onBoot: (id: string) => void,
  bootDate: string, onBootDate: (value: string) => void,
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
      {boots.length > 0 && <optgroup label="历史启动">
        {shown.map(item => <option key={item.id} value={`boot:${item.id}`}>{item.name}</option>)}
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
  const [range, setRange] = useState(String(24 * 60))
  const [since, setSince] = useState('')
  const [until, setUntil] = useState('')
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
  const [sized, setSized] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [follow, setFollow] = useState(true)
  const [jumping, setJumping] = useState(false)
  const [view, setView] = useState({ top: 0, height: 400 })
  const [marks, setMarks] = useState<BootMark[]>([])
  const [bootLines, setBootLines] = useState<BootLine[]>([])
  const [records, setRecords] = useState<BootRecord[]>([])
  const [linesTick, setLinesTick] = useState(0)
  const [bootId, setBootId] = useState('')
  const [bootDate, setBootDate] = useState('')
  const boot = useMemo(() => records.find(item => item.id === bootId) ?? null, [records, bootId])
  // Bumped when a chunk of lines is read: what the veil waits for is a chunk arriving, which changes nothing else the
  // view is drawn from.
  const [revision, redraw] = useReducer((n: number) => n + 1, 0)
  const box = useRef<HTMLDivElement>(null)
  const storage = useRef<ChunkStorage | null>(logCopy(board, die)?.storage() ?? null)
  // The board's page read the last day of this log as it opened (`logcache.ts`): the chunks it holds are served from
  // there, so the log and a jump to a boot are drawn without a read as long as that copy covers them.
  const pages = useMemo(() => {
    const copy = logCopy(board, die)
    const found = new LogPages((where, before, after) => logs.window({ board, die, at: where, before, after }), redraw, page => logCopy(board, die)?.page(page) ?? null,
      { storage: storage.current, logKey: `${board}\0${die ?? ''}` })
    if (copy) found.copyOf(copy.base, copy.total, copy.origin)
    return found
  }, [board, die])
  // The persistent store opens lazily: once it is there, the store keeps what it reads.
  useEffect(() => {
    let live = true
    void browserChunkStorage().then(opened => { if (!live) return; storage.current = opened; pages.setStorage(opened) }).catch(() => {})
    void openLogStorage()
    return () => { live = false }
  }, [pages])
  useEffect(() => () => { pages.release() }, [pages])
  // The copy's numbering moves as the log grows, or a chunk's own re-read renumbers it (`logcache.ts`): the view is told
  // the copy's size again as it changes, so a chunk the copy still holds is served after the move rather than refused
  // as another log's.
  useEffect(() => {
    const bind = () => { const copy = logCopy(board, die); if (copy) pages.copyOf(copy.base, copy.total, copy.origin) }
    bind()
    return onLogCopy((who, chip) => { if (who === board && (chip ?? '') === (die ?? '')) bind() })
  }, [pages, board, die])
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

  // A search handed over from the console: take it as this panel's own.
  useEffect(() => { if (query) { setGrep(query.grep); setRegex(query.regex) } }, [query])

  // The log's size, and the lines at its end; then, while following, again as the tail stream says it grew. With a
  // time range the list is the range's rows: it starts where boardd said it does, and grows with the log when the range
  // is open. Only this and a range's bounds set what the list shows: a window answer says how big the *log* is, and
  // taking it as the view would put the whole log back the first time a chunk was read.
  const rangeBase = useRef<number | null>(null)
  const rangeEmpty = useRef(false)
  const spanRef = useRef(span)
  spanRef.current = span
  const bootRef = useRef<BootRecord | null>(boot)
  bootRef.current = boot
  // A read that answers after the panel moved to another board writes nothing: its lines are another board's.
  const keyRef = useRef('')
  keyRef.current = `${board}\0${die ?? ''}`

  /** Ask boardd where the time range's lines are, and draw exactly those rows. */
  const readRange = useCallback(async () => {
    const key = keyRef.current
    try {
      const got = await logs.bounds({ board, die, ...spanRef.current })
      if (key !== keyRef.current) return
      const total = got.total ?? 0
      // An empty range has no first line; it stays empty until lines fall inside it.
      rangeBase.current = total ? got.base ?? 0 : null
      rangeEmpty.current = total === 0
      pages.show(rangeBase.current ?? 0, total, got.origin ?? null)
      setError(null)
    } catch (failure) { if (key === keyRef.current) setError((failure as Error).message) }
  }, [pages, board, die])

  const readEnd = useCallback(async (options: { fresh?: boolean } = {}) => {
    const key = keyRef.current
    try {
      const meta: LogMeta = await logs.meta({ board, die })
      if (key !== keyRef.current) return
      setSource(meta.source)
      setSourceStamp(meta.stamp ?? null)
      const start = rangeBase.current
      const end = meta.base + meta.total
      if (start === null) pages.show(meta.base, meta.total, meta.origin ?? null)
      // A range that closes where a person said does not grow; an open one grows with the log.
      else if (!spanRef.current.until && !bootRef.current) { const from = Math.max(start, meta.base); pages.show(from, Math.max(0, end - from), meta.origin ?? null) }
      setError(null)
      void options
    } catch (failure) { if (key === keyRef.current) setError((failure as Error).message) }
    // Boardd has said how long the log is: the rows exist now, and the chunk that fills them is asked for next.
    finally { if (key === keyRef.current) setSized(true) }
  }, [pages, board, die])

  // A time range: where its lines are, asked once and drawn as those rows.
  useEffect(() => {
    let live = true
    rangeBase.current = null
    rangeEmpty.current = false
    if (!ranged) { void readEnd(); return () => { live = false } }
    // A range is read by `readRange`, which tells of its answer through the pages it draws; the veil comes off once
    // those rows' lines are read too (the effect below).
    void readRange().finally(() => { if (live) setSized(true) })
    return () => { live = false }
  }, [board, die, span.since, span.until, pages, readEnd, readRange, ranged])

  // A boot picked in the dropdown: its range is the boot's first line to the next boot's (or the log's end), read once.
  useEffect(() => {
    if (!boot) return
    let live = true
    rangeBase.current = null
    rangeEmpty.current = false
    // The boot's window is read before the rows exist; the veil waits for those rows and their first chunk.
    setSized(false); setLoaded(false)
    const key = keyRef.current
    void (async () => {
      try {
        // The next boot in line order (records are newest first): this boot's lines run to its first line.
        const next = records.filter(item => item.line > boot.line).sort((a, b) => a.line - b.line)[0] ?? null
        const got = await logs.window({ board, die, at: `line:${boot.line}`, before: 0, after: 0 })
        if (!live || key !== keyRef.current) return
        const start = boot.line
        let end = (got.total ?? 0) + (got.base ?? 0)
        if (next) end = Math.min(end, next.line)
        // A range that closes at the next boot does not grow; the newest boot's runs to the log's end.
        rangeBase.current = start
        rangeEmpty.current = false
        setFollow(false)
        pages.show(start, Math.max(0, end - start), got.origin ?? null)
        const el = box.current
        if (el) { el.scrollTop = 0; setView({ top: 0, height: el.clientHeight || 400 }) }
        setError(null)
      } catch (failure) { if (live && key === keyRef.current) setError((failure as Error).message) }
      finally { if (live && key === keyRef.current) setSized(true) }
    })()
    return () => { live = false }
  }, [boot?.id, board, die, pages, records])

  // Another board's log is another first read: the veil comes back until boardd has said how long it is and the lines
  // in view are read.
  useEffect(() => { setSized(false); setLoaded(false); setBootId(''); setRecords([]); setBootDate('') }, [board, die])

  // Every boot line in the log, read once; then only what is new, as the log grows. A read that fails as a whole (an
  // answer too large for boardd to carry, say) is not tried again every few seconds: the rail keeps what it has, and
  // the log itself is unaffected.
  const bootsRead = useRef<{ key: string, next: number, base: number }>({ key: '', next: 0, base: 0 })
  const bootsFailed = useRef(false)
  const readBootLines = useCallback(async () => {
    const key = `${board}\0${die ?? ''}`
    if (bootsFailed.current) return
    const known = bootsRead.current.key === key ? bootsRead.current : { key, next: 0, base: 0 }
    try {
      const result = await logs.boots({ board, die, maxMarks: MAX_BOOTS, ...(known.next ? { fromLine: known.next } : {}) })
      if (keyRef.current !== key) return
      const base = result.base ?? 0, end = base + (result.total ?? 0)
      const found = result.marks ?? []
      // The oldest lines went (or this is the first read): all of them, else the new ones after those known.
      setBootLines(now => {
        const all = known.next && known.next >= base ? [...now.filter(line => line.line >= base), ...found] : found
        const kept = all.length > MAX_BOOTS ? all.slice(all.length - MAX_BOOTS) : all
        // Nothing new (the usual answer while the log is quiet): the same list, so the rail is not rebuilt every few
        // seconds for an answer that says what it already had.
        return !found.length && kept.length === now.length && kept.every((line, i) => line === now[i]) ? now : kept
      })
      bootsRead.current = { key, next: end, base }
    } catch { if (keyRef.current === key) bootsFailed.current = true }
  }, [board, die])
  // Boot records (`api/boots`): what started each boot, named. Read when the log opens and when its boot marks grow
  // (a new boot at the end), without blocking the log's first screen.
  const recordsRead = useRef<{ key: string, at: number }>({ key: '', at: 0 })
  const readRecords = useCallback(async (force = false) => {
    const key = `${board}\0${die ?? ''}`
    const now = Date.now()
    if (!force && recordsRead.current.key === key && now - recordsRead.current.at < 5000) return
    recordsRead.current = { key, at: now }
    try {
      const got = await logs.records({ board, die, limit: MAX_BOOTS })
      if (keyRef.current !== key) return
      setRecords(got.boots ?? [])
    } catch { /* an older boardd has no /api/boots: the rail works from the marks alone */ }
  }, [board, die])
  useEffect(() => {
    let live = true
    setBootLines([]); bootsRead.current = { key: '', next: 0, base: 0 }; bootsFailed.current = false; recordsRead.current = { key: '', at: 0 }
    void bootMarks(board, die).then(found => { if (live) setMarks(found) }, () => {})
    // The board's page read the log's boot lines as it opened (`logcache.ts`): the rail has them at once, and boardd is
    // asked only for what came after them.
    const take = () => {
      const copy = logCopy(board, die)
      if (!live || !copy?.boots.length) return
      // The rail is drawn with these while boardd answers for the whole log (`readBootLines`): a boot in the copy is
      // there at once, and the answer's own list replaces it when it comes.
      setBootLines(now => now.length ? now : [...copy.boots])
    }
    take()
    const off = onLogCopy((who, chip) => { if (who === board && (chip ?? '') === (die ?? '')) take() })
    void readBootLines()
    void readRecords(true)
    return () => { live = false; off() }
  }, [board, die, readBootLines, readRecords])
  useEffect(() => { void readEnd() }, [readEnd])
  // A new boot line arrived (the tail stream saw the log grow): the records are read again, and the rail's marks.
  const bootCount = bootLines.length
  useEffect(() => {
    if (bootCount === 0) return
    void readRecords()
  }, [bootCount, readRecords])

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
        if (data.source !== source) setSource(data.source)
        if (data.stamp !== undefined) setSourceStamp(data.stamp ?? null)
      })
      on('lines', data => {
        // New lines arrived: the list grows to the log's new end, and only the new range is read (at line end, one
        // chunk) — what was read before is cached. The follow effect at the bottom scrolls there.
        const metaNow = tailMeta.current
        if (metaNow && data.origin !== undefined && metaNow.origin !== null && data.origin !== null && metaNow.origin !== data.origin) return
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
        void readBootLines()
      })
      on('reset', data => {
        tailMeta.current = data
        // The log's numbering changed: what the view showed is another log's now. Draw the new one from its end.
        setSized(false); setLoaded(false)
        rangeBase.current = null
        pages.forget()
        pages.show(data.base ?? 0, data.total ?? 0, data.origin ?? null)
        bootsRead.current = { key: '', next: 0, base: 0 }
        setBootLines([])
        if (ranged) void readRange().finally(() => setSized(true))
        else void readEnd()
        void readBootLines()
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
  }, [follow, board, die, pages, ranged, readBootLines, readEnd, readRange])

  // Scaled when the log is taller than a browser scrolls: a row's place is still its number, times `scale`.
  const rows = pages.total, height = Math.min(rows * ROW, MAX_HEIGHT), scale = rows * ROW > MAX_HEIGHT ? MAX_HEIGHT / (rows * ROW) : 1
  const rowAt = (top: number) => top / (ROW * scale)
  const shown = inView(rowAt(view.top) * ROW, view.height, ROW, pages.base, rows, Math.max(200, Math.ceil(view.height / ROW) * 2))
  useEffect(() => { pages.need(shown.from, shown.to).catch(failure => setError((failure as Error).message)) }, [pages, shown.from, shown.to, linesTick])
  // Rows about to scroll into view are read ahead, as many screens as the read time says is safe (a fast scroll reads
  // further ahead; a slow link needs fewer screens to cover the same time).
  useEffect(() => {
    if (rows <= 0) return
    const screen = Math.max(1, Math.ceil((view.height || 400) / ROW))
    const latency = pages.latencyMs
    // 300 ms is a couple of screens; a second of latency asks for several; bounded so a slow backend is not flooded.
    const screens = Math.max(2, Math.min(6, Math.ceil((latency || 200) / 150) + 1))
    const extra = screen * screens
    const onScroll = () => pages.prefetchAround(shown.from, shown.to, extra)
    onScroll()
    return () => { void onScroll }
  }, [pages, rows, view.height, shown.from, shown.to, revision])
  // The rows the view shows are read: a log with no rows has nothing to read, so it is loaded once its size is known.
  // Until both are true the veil covers the list, so a person never sees the row numbers with blank text beside them.
  useEffect(() => {
    if (loaded || !sized) return
    // No rows at all (an empty log, an empty range): nothing to read, and the panel says so itself.
    if (pages.total <= 0) { setLoaded(true); return }
    // The view has text once every chunk it spans is read: a chunk boardd answers short at a log's edge leaves its
    // last rows empty and they stay empty, so the veil waits for the chunks, not for a row that will never come.
    if (pages.have(shown.from, shown.to)) setLoaded(true)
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
    // The direction and speed of the scroll decide how far ahead to read.
    if (top !== before) {
      const first = pages.base + Math.floor(rowAt(top)), last = pages.base + Math.ceil(rowAt(top + height_))
      const screen = Math.max(1, Math.ceil(height_ / ROW))
      const fast = Math.abs(top - before) > height_
      const ahead = screen * (fast ? 4 : 2)
      if (top > before) pages.prefetch(last, last + ahead)
      else pages.prefetch(first - ahead, first)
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
    if (pages.line(number)) { move(); return }
    setJumping(true)
    pages.prefetch(row - 100, row + 100)
    pages.need(row - 100, row + 100).then(move, move)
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
  for (let number = shown.from; number < shown.to; number++) {
    const line = pages.line(number)
    // A row not read yet (a jump into a region still on its way) is not drawn as a blank numbered line: its place is
    // kept with a faint placeholder bar, and the current content stays until the chunk lands.
    const stamp = line ? stampRx.exec(line.text) : null
    const body = line ? plain(stamp ? line.text.slice(stamp[0].length) : line.text) : ''
    const hit = hitsSet.has(number)
    lines.push(<div key={number} className={`ll${hit ? ' hit' : ''}${hit && hits[current] === number ? ' on' : ''}${line ? '' : ' pending'}`} style={{ top: (number - pages.base) * ROW * scale }} data-line={number}>
      <span className="no">{number + 1}</span><span className="ts">{stamp ? stamp[1]!.slice(5) : ''}</span>{line ? <LogText text={body || ' '} rx={hit && rx !== 'bad' ? rx : null} /> : ' '}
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
      <RangePicker range={range} onRange={value => { setBootId(''); setRange(value) }} boots={records} boot={boot} onBoot={pickBoot} bootDate={bootDate} onBootDate={setBootDate} />
      {!boot && range === 'custom' && <><input type="datetime-local" step={1} value={since} onChange={e => setSince(e.target.value)} aria-label="开始" /><span>到</span><input type="datetime-local" step={1} value={until} onChange={e => setUntil(e.target.value)} aria-label="结束" /></>}
    </div>
    <div className="logwrap">
      <div ref={box} className={`logs virt${found ? ' searching' : ''}`} data-testid="log-lines" onScroll={onScroll} title={title || undefined}>
        <div className="vspace" style={{ height }}>{lines}</div>
        {!rows && loaded && <div className="term-empty" style={{ height: '100%' }}>{error ?? (boot ? '这次启动里没有日志' : ranged ? '这段时间里没有日志' : '日志里还没有行')}</div>}
        {jumping && <div className="ljump" role="status">跳转中…</div>}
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

