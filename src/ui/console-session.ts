/** Browser-independent lifecycle of a serial console stream and its ordered keyboard input. */
import { api } from './api.ts'
export type ConsoleStatus = 'connecting' | 'live' | 'closed' | 'retry' | 'stopped'

/**
 * When a line was read, as the page knows it: the backend's own stamp when its hello named one and the line carries it
 * (`stamp`), the moment the host or backend read the bytes (`time`, milliseconds since the epoch), or the page's clock
 * when neither was given (`now`, an older boardd).
 */
export type LineClock = { at: 'now' } | { at: 'stamp', stamp: string } | { at: 'time', ms: number }

/** One piece of what the screen gets: the board's bytes, and the lines they ended (with the clock each was read at). */
export interface ConsoleOutput {
  /** The bytes, exactly as the board sent them. */
  text: string
  /**
   * A line the bytes ended, and the clock it was read at. The page draws it beside the line's row once the bytes are
   * parsed (`console-time.ts`), never into them. A blank line, or a redraw of nothing, is not here.
   */
  lines: Array<{ clock: LineClock, show: string }>
  /**
   * A piece that does not end a line (the line still being written): the clock of that line, null when the bytes so
   * far show nothing (a blank row, escape sequences only). Absent for a piece that ends its line.
   */
  current?: LineClock | null
  /** A notice of the page's own (why the stream dropped, a reconnect landed on a new watch), not the board's output. */
  notice?: boolean
}
export interface ConsoleSessionOptions {
  board: string
  die?: string
  /**
   * The screen's next piece: the board's bytes exactly as they came, cut at line ends so that each line's time can be
   * placed once the bytes that ended it are parsed (the console writes the text, then stamps its lines).
   */
  onOutput: (piece: ConsoleOutput) => void
  /** `reason` says why a stream that is not live dropped, when boardd said (or the page could tell). */
  onStatus: (status: ConsoleStatus, reason: string | null) => void
  /** The screen is no longer this watch's (a reconnect landed on a new watch, whose history is the whole log): clear it
   *  before the replay that follows is drawn, so the log is not shown twice and the view goes to the newest line. */
  onReset: () => void
  /**
   * A history is about to be handed to `onOutput`: `lines` replay lines (0 when the stream came up with nothing to
   * replay). Called before the pieces (and before any notice drawn with them), so a page's loading mask can stay up
   * from the first byte of the replay to the last.
   */
  onHistory?: (lines: number) => void
  onError: (error: unknown) => void
}

export interface ConsoleSession {
  readonly status: ConsoleStatus
  /** Why the console is not live, as a person reads it (`串口断开：…`, `串口打不开：…`, `服务重启`), or null when nobody said. */
  readonly reason: string | null
  /** How the backend stamps a line with its time, as its hello said (ConsoleHello.stamp); null when it said none. */
  readonly stamp: string | null
  /** Close a failed stream and connect again now; does nothing to a live or disposed session. */
  reconnect(): void
  /** Queue keyboard data for the next 8 ms batch. */
  input(data: string): void
  /** Send the current input batch without starting a stream. */
  flush(): void
  dispose(): void
}

const MAX_RETRY_MS = 10_000
/**
 * A console that could not come back for this long stops retrying on its own (`stopped`): a port that has been gone
 * five minutes is unplugged or powered off, and a page that keeps asking every ten seconds wakes nothing but itself.
 * A person's 重连 (or opening the console again) tries once more and starts a fresh window.
 */
export const GIVE_UP_MS = 5 * 60_000
/** boardd sends a `ping` every 15 s: this long without any event means the stream hangs half-open, so it is dropped. */
export const SILENCE_MS = 40_000
/** What boardd says when it stops, and what the page says when it reconnects to a boardd that restarted meanwhile. */
export const RESTART_REASON = '服务重启'
/**
 * The words for a console's status, the same in every frontend and in the CLI's markers: a port that was live and went
 * is 串口断开, one that never came up is 串口打不开, boardd stopping is 服务重启. The page reconnects, so its markers end
 * in 重连中…; the CLI stops, so its markers are the reason alone.
 */
export const CONSOLE_WORDS: Record<ConsoleStatus, string> = { connecting: '连接中', live: '实时', closed: '串口断开，重连中', retry: '重连中', stopped: '已断开，不再自动重连' }
/** Why a stream ended, as a person reads it: whether the port had come up on that stream decides which. */
export const closedReason = (said: string, opened: boolean) => `${opened ? '串口断开' : '串口打不开'}：${said}`
const INPUT_BATCH_MS = 8
const text = (error: unknown) => error instanceof Error ? error.message : String(error)
/** Whether a line shows anything: a blank line, or one of only a firmware's escape sequences, shows nothing to time. */
const hasText = (line: string) => line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\r\n]/g, '').trim() !== ''

export function createConsoleSession(options: ConsoleSessionOptions): ConsoleSession {
  const { board, die, onOutput, onStatus, onError, onReset, onHistory } = options
  // Where boardd left this viewer: what its last stream said it had been given. A reconnect asks for what came after
  // it (`since=`), so output printed twice, or scrolled out of the backlog, cannot be repeated or missed.
  let place: { epoch: string, at: number } | null = null
  // `times=1`: boardd hands each line the moment it (or the backend, where the backend knows it) read the bytes, so
  // the times the page draws are when the line was read — not the second a busy browser got around to painting it.
  const address = () => `api/console?raw=1&times=1&board=${encodeURIComponent(board)}${die ? `&die=${encodeURIComponent(die)}` : ''}${place ? `&since=${place.epoch}:${place.at}` : ''}`
  let source: EventSource | null = null
  let status: ConsoleStatus = 'connecting'
  let shown = false, disposed = false, attempts = 0
  let reason: string | null = null
  // When the console started failing to come back (a drop that has not reached `history` since), and whether it has
  // stopped retrying on its own: a fresh live stream clears the first, a person's reconnect clears both.
  let failingSince: number | null = null
  // What boardd said in the last marker on the screen: a console that keeps failing for the same reason says so once,
  // even when the words around it change (串口断开 for the stream it was live on, 串口打不开 for the retries after).
  let marked: string | null = null
  // The boardd process the last stream came from (its `hello`): another one on reconnect means boardd restarted.
  let boot: string | null = null, restarted = false
  // The watch this viewer has been drawing (`place.epoch`), and the one the stream being opened just named: a different
  // watch after a reconnect means the screen on hand is another watch's replay, and must be cleared rather than added to.
  let handed: string | null = null
  let pendingPlace: { epoch: string, at: number } | null = null
  // How the backend prefixes a line with the time it was read, as its hello says (a console's own stamp, say): the
  // page draws that time beside the line instead of the prefix. No backend stamp, no reading of one.
  let LOG_STAMP: RegExp | null = null
  /** The pattern as the backend wrote it, for a reader that reads other lines (a boot's date) the same way. */
  let source_stamp: string | null = null
  let retry: ReturnType<typeof setTimeout> | undefined
  let silence: ReturnType<typeof setTimeout> | undefined
  let pending = '', inputTimer: ReturnType<typeof setTimeout> | undefined
  let chain = Promise.resolve()
  // Whether the line being drawn has already shown something (one time per line, however many writes it arrives in),
  // the text of that unfinished line (for the backend's own stamp, which frames the whole line), and when its first
  // visible bytes were read.
  let inLine = false
  let inLineText = ''
  let inLineAt: number | undefined

  const report = (error: unknown) => {
    if (disposed) return
    try { onError(error) } catch { /* A notification must not break the console stream. */ }
  }
  const read = (event: Event): unknown => {
    try { return JSON.parse((event as MessageEvent).data) }
    catch (error) { report(error); return undefined }
  }
  const setStatus = (next: ConsoleStatus, why: string | null = next === 'live' ? null : reason) => {
    if (disposed) return
    status = next
    reason = why
    onStatus(next, why)
  }
  const closeSource = () => {
    clearTimeout(silence)
    silence = undefined
    const old = source
    source = null
    old?.close()
  }
  // Every console of every page that lost one boardd would come back at the same moment: each waits a random part
  // of its backoff (between half and all of it), and starts again from one second once a stream is live.
  const schedule = () => {
    clearTimeout(retry)
    if (failingSince === null) failingSince = Date.now()
    if (Date.now() - failingSince >= GIVE_UP_MS) {
      // Gone too long: stop asking by itself and say so; the page's 重连 (`reconnect`) insists once more.
      if (!disposed) setStatus('stopped', reason)
      return
    }
    const full = Math.min(1000 * 2 ** attempts++, MAX_RETRY_MS)
    retry = setTimeout(connect, Math.round(full / 2 + Math.random() * full / 2))
  }
  /**
   * The stream ended: try again a while later. With `said` (what boardd said, or '' when nothing), the screen is told
   * why, unless its last marker said the same.
   */
  const dropped = (next: 'closed' | 'retry', why: string | null, said?: string) => {
    closeSource()
    if (disposed) return
    if (said !== undefined && said !== marked) { note(`\r\n\x1b[2m[${why ?? '串口断开'}，重连中…]\x1b[0m\r\n`); marked = said }
    setStatus(next, why)
    schedule()
  }
  /** A sign of life from the stream: the next one must come within SILENCE_MS. */
  const heard = (stream: EventSource) => {
    clearTimeout(silence)
    silence = setTimeout(() => { if (source === stream && !disposed) dropped('retry', '连接没有回应') }, SILENCE_MS)
  }
  /**
   * The board's output, drawn exactly as the board sent it: the page writes nothing of its own into the stream and folds
   * no screen. A stamp written in front of a line moves every cursor address the firmware issues after it, and a cover
   * that folded a status display into log lines erased a screen the firmware painted — both broke an EDK2 boot in a way
   * a real terminal showed (see `console-time.ts`). A line's time travels with the bytes that ended it, as a note the
   * page draws beside the line once those bytes are parsed (`onOutput`), never into them.
   *
   * The bytes are cut at each line end, so the console writes a piece and then places the time of the line it ended: a
   * line written in several writes is timed by the write that ends it, and a blank line or a redraw of nothing is drawn
   * without one. `inLine` is a line already begun (it showed something in an earlier write).
   */
  const draw = (data: string, readAt?: number): ConsoleOutput[] => {
    if (!data) return []
    const pieces: ConsoleOutput[] = []
    let out = ''
    let lines: ConsoleOutput['lines'] = []
    let at = 0
    let shows = inLine
    let text = inLineText
    let lineAt = inLine ? inLineAt : undefined
    const flush = (piece: string, ends: boolean) => {
      out += piece
      // Whether this piece shows anything: an escape sequence, a carriage return or a line feed does not.
      text += piece.replace(/[\r\n]/g, '')
      if (hasText(piece.replace(/[\r\n]/g, ''))) shows = true
      if (!ends) return
      // The line was read at the moment its line end arrived (what the backend's daemon uses for its log), or by the
      // backend's own stamp when the backend wrote one into the line.
      if (shows) lines.push({ clock: stampOf(text, readAt), show: text })
      // Each line end closes a piece: what the screen gets next is written after this one's time is placed.
      pieces.push({ text: out, lines })
      out = ''
      lines = []
      shows = false
      inLine = false
      text = ''
      lineAt = undefined
    }
    // The stream is drawn as it came: no erase folded into a line, no cursor rewrite. Each line end is timed once.
    for (const match of data.matchAll(/\r\n|\r(?!\n)|\n/g)) {
      const end = match.index! + match[0].length
      flush(data.slice(at, end), true)
      at = end
    }
    flush(data.slice(at), false)
    // The line the write leaves unfinished: its first visible bytes were read when the line began (this write when it
    // began here, the earlier write's time when the line started before it).
    if (out) pieces.push({ text: out, lines, current: shows ? stampOf(text, lineAt ?? readAt) : null })
    // A line the write leaves unfinished is still being written only if it already shows something; a blank partial
    // line (no more than escape sequences so far) is still a blank row, not a line begun.
    if (!/[\r\n]$/.test(data)) {
      inLine = shows
      if (shows && lineAt === undefined) lineAt = readAt
    }
    inLineText = text
    inLineAt = lineAt
    return pieces
  }
  /**
   * The clock a line was read at: the backend's own stamp where the hello said how it stamps and the line carries one,
   * else the moment the backend or host read the bytes (`readAt`, from `times=1`), else the page's clock now.
   */
  function stampOf(line: string, readAt?: number): LineClock {
    const match = LOG_STAMP?.exec(line)
    if (match?.[1]) return { at: 'stamp', stamp: match[1] }
    return typeof readAt === 'number' ? { at: 'time', ms: readAt } : { at: 'now' }
  }
  /**
   * The backlog, one piece per line: each line carries the same clock a live line would — the backend's own stamp
   * where it wrote one into the line, else the time the host or backend read it (`times=1`), else the clock now. The
   * backend's stamp prefix is dropped from the text and drawn in the margin instead, so a replayed line and a live
   * line look alike (the logs tab reads its lines the same way).
   *
   * Each line is its own piece, but they arrive together and are written in one xterm write (`console.tsx` batches a
   * burst of pieces), so a busy log's replay is still one parse and one overlay pass.
   */
  const backfill = (lines: ReadonlyArray<{ line: string, at?: number }>): ConsoleOutput[] => {
    const pieces: ConsoleOutput[] = []
    for (const item of lines) {
      const match = LOG_STAMP?.exec(item.line)
      const clock: LineClock = match?.[1] ? { at: 'stamp', stamp: match[1] } : item.at !== undefined ? { at: 'time', ms: item.at } : { at: 'now' }
      const shown = match ? item.line.slice(match[0].length) : item.line
      pieces.push({ text: `${shown}\r\n`, lines: hasText(shown) ? [{ clock, show: shown }] : [] })
    }
    return pieces
  }
  /** Text on the screen: the page's notice as it is; a line of the board's, cut at its line ends so each is timed. */
  const write = (data: string, ofBoard = true, readAt?: number) => {
    if (!data) return
    if (!ofBoard) { onOutput({ text: data, lines: [], notice: true }); return }
    for (const piece of draw(data, readAt)) onOutput(piece)
  }
  /** A notice of the page's own: why the stream ended, a console brought up to date. */
  const note = (said: string) => write(said, false)

  function history(event: Event) {
    const value = read(event)
    // With `times=1` boardd sends each line with when it read it (`{ line, at }`); an older boardd sends the lines as
    // they are, and the page falls back to the backend's own stamp in their text, or to its clock now.
    const valid = Array.isArray(value) && value.every((item: unknown) => typeof item === 'string' || (item !== null && typeof item === 'object' && typeof (item as { line?: unknown }).line === 'string'))
    if (!valid) {
      report(new Error('Invalid console history'))
      return
    }
    const lines = (value as Array<string | { line: string, at?: unknown }>).map(item => typeof item === 'string'
      ? { line: item }
      : { line: item.line, ...(typeof item.at === 'number' ? { at: item.at } : {}) })
    // What boardd sent is exactly what came after this viewer's place — nothing when nothing did — and `place` (the
    // `place` event, which comes with it) is where it leaves the viewer: none of it is guessed from the text.
    const missed = lines.length > 0 && lines[lines.length - 1]!.line === '' ? lines.slice(0, -1) : lines
    // One piece per backlog line, each with its own time (see `backfill`); they are batched into one write by the page.
    const body = backfill(missed)
    // The replay's lines, handed over after the screen is (re)set and with the notice drawn beside them: the page keeps
    // its loading mask from the first byte of the replay to the last (or, with no lines, knows the stream came up empty).
    const emit = () => {
      onHistory?.(body.length)
      for (const piece of body) onOutput(piece)
    }
    // The watch this stream came from. A boardd restart, or a watch dropped and made again, gives the viewer a new place:
    // that watch replayed its whole log, not "what came after where you were". Drawing the replay after the screen
    // already on hand repeated the log — the same day of lines a second time, and the view left hours behind the newest
    // line (a person had to clear the screen to see live output again). A new watch is a new screen: clear, draw the
    // replay once, and the console goes to its end. A reconnect to the same watch still appends what was missed.
    const epoch = pendingPlace?.epoch ?? null
    const fresh = shown && epoch !== null && handed !== null && epoch !== handed
    if (!shown) {
      emit()
      shown = true
    } else if (fresh) {
      onReset()
      note(`\x1b[2m[${restarted ? `${RESTART_REASON}，` : ''}串口重新连接，从头重画了最近的 ${missed.length} 行]\x1b[0m\r\n`)
      emit()
    } else {
      note(`\r\n\x1b[2m[${restarted ? `${RESTART_REASON}，` : ''}串口重新连接${missed.length ? `，补上断开期间的 ${missed.length} 行` : ''}]\x1b[0m\r\n`)
      emit()
    }
    if (epoch !== null) handed = epoch
    pendingPlace = null
    attempts = 0
    failingSince = null
    restarted = false
    marked = null
    setStatus('live')
  }

  function connect() {
    if (disposed) return
    clearTimeout(retry)
    retry = undefined
    closeSource()
    // A new stream is a new screen: a line the last one left half-said is not this one's.
    inLine = false
    inLineText = ''
    inLineAt = undefined
    setStatus(shown ? 'retry' : 'connecting')
    const stream = new EventSource(address())
    source = stream
    // Closing an EventSource does not guarantee that an already queued callback will not run. Identity checks keep
    // events from an old connection from changing output, retry timers, or status on its replacement.
    const active = () => source === stream && !disposed
    // Whether this stream's port came up (its history arrived): a `closed` before it means the port did not open.
    let opened = false
    // An EventSource that hangs half-open never errors: silence is what tells.
    heard(stream)
    stream.addEventListener('ping', () => { if (active()) heard(stream) })
    stream.addEventListener('hello', event => {
      if (!active()) return
      heard(stream)
      const value = read(event) as { boot?: unknown, stamp?: unknown } | undefined
      if (typeof value?.boot !== 'string') return
      // The backend's stamp: the page reads the time it gives and draws it beside the line, whatever the format.
      try { LOG_STAMP = typeof value.stamp === 'string' && value.stamp ? new RegExp(value.stamp) : null; source_stamp = LOG_STAMP ? String(value.stamp) : null } catch { LOG_STAMP = null; source_stamp = null }
      if (boot && boot !== value.boot) { restarted = true; setStatus('retry', RESTART_REASON) }
      boot = value.boot
    })
    stream.addEventListener('place', event => {
      if (!active()) return
      const value = read(event) as { epoch?: unknown, at?: unknown, lost?: unknown } | undefined
      if (typeof value?.epoch !== 'string' || typeof value.at !== 'number') return
      // Where boardd has given this viewer to: what a reconnect asks for. What could not be filled in (a console that
      // printed more than it keeps, or one whose boardd went away and whose watch started over) is said on screen.
      place = { epoch: value.epoch, at: value.at }
      // `place` comes just before `history` on the same stream: it names the watch that history is the replay of.
      pendingPlace = place
      if (typeof value.lost === 'number' && value.lost > 0) note(`\r\n\x1b[2m[断开的这段时间里有约 ${value.lost} 行没能补上：串口输出得比留着的多]\x1b[0m\r\n`)
    })
    stream.addEventListener('history', event => { if (active()) { heard(stream); opened = true; history(event) } })
    stream.addEventListener('output', event => {
      if (!active()) return
      heard(stream)
      const value = read(event)
      // With `times=1` a piece is `{ text, at }`, the moment the backend or host read those bytes; an older boardd
      // sends the text alone.
      const piece = typeof value === 'string' ? { text: value } : value !== null && typeof value === 'object' && typeof (value as { text?: unknown }).text === 'string' ? value as { text: string, at?: unknown } : null
      if (!piece) { if (value !== undefined) report(new Error('Invalid console output')); return }
      write(piece.text, true, typeof piece.at === 'number' ? piece.at : undefined)
      if (place) place = { ...place, at: place.at + new TextEncoder().encode(piece.text).length }
    })
    stream.addEventListener('closed', event => {
      if (!active()) return
      const said = read(event)
      if (event.data && said === undefined) return
      const text = event.data && typeof said === 'string' ? said : ''
      // A console that keeps failing says so once on the screen, and stays in the status, not again at every retry.
      dropped('closed', text ? closedReason(text, opened) : null, text)
    })
    // boardd stopping (a restart, an update): not the port.
    stream.addEventListener('restart', event => {
      if (!active()) return
      const said = read(event) as { reason?: unknown } | undefined
      const why = typeof said?.reason === 'string' && said.reason ? said.reason : RESTART_REASON
      dropped('retry', why, `\0${why}`)
    })
    stream.onerror = () => { if (active()) dropped('retry', status === 'live' ? null : reason) }
  }

  const flush = () => {
    clearTimeout(inputTimer)
    inputTimer = undefined
    const data = pending
    pending = ''
    if (!data) return
    chain = chain.then(async () => { await api.input(board, die, data) }).catch(report)
  }
  const session: ConsoleSession = {
    get status() { return status },
    get reason() { return reason },
    get stamp() { return source_stamp },
    reconnect() { if (!disposed && status !== 'live') { failingSince = null; connect() } },
    input(data) {
      if (disposed) return
      pending += data
      clearTimeout(inputTimer)
      inputTimer = setTimeout(flush, INPUT_BATCH_MS)
    },
    flush,
    dispose() {
      if (disposed) return
      flush()
      disposed = true
      clearTimeout(retry)
      retry = undefined
      closeSource()
    },
  }
  connect()
  return session
}

/** The status a frontend shows: its own word for it, with the reason boardd gave when there is one. */
export function consoleStatusText(status: ConsoleStatus, reason: string | null, words: Record<ConsoleStatus, string>): string {
  if (status === 'stopped') return reason ? `${reason}，${words.stopped}` : words.stopped
  return status === 'live' || !reason ? words[status] : `${reason}，重连中`
}

/** Consistent text for both browser notification styles, including non-Error failures. */
export function consoleErrorText(error: unknown): string { return text(error) }
