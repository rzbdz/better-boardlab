/** Browser-independent lifecycle of a serial console stream and its ordered keyboard input. */
import { api } from './api.ts'
import { createCover, draws } from './console-cover.ts'
import { highlight } from './highlight.ts'
export type ConsoleStatus = 'connecting' | 'live' | 'closed' | 'retry'

export interface ConsoleSessionOptions {
  board: string
  die?: string
  onOutput: (text: string) => void
  /** `reason` says why a stream that is not live dropped, when boardd said (or the page could tell). */
  onStatus: (status: ConsoleStatus, reason: string | null) => void
  onError: (error: unknown) => void
  /**
   * Show each line with the time it was read, as `[HH:MM:SS] ` at its start: the backlog's own time where the backend
   * stamped the line, and the time it arrives for output that just came in. Off, the console shows the raw stream.
   */
  time?: boolean
  /**
   * How many rows the console shows, for the cover over a firmware's status display (`console-cover.ts`): an erase is
   * kept only when what follows it addresses a row this screen has. Not asked, a classic 24-row terminal is assumed.
   */
  rows?: () => number
}

export interface ConsoleSession {
  readonly status: ConsoleStatus
  /** Why the console is not live, as a person reads it (`串口断开：…`, `串口打不开：…`, `服务重启`), or null when nobody said. */
  readonly reason: string | null
  /** How the backend stamps a line with its time, as its hello said (ConsoleHello.stamp); null when it said none. */
  readonly stamp: string | null
  /** Whether each line is drawn with the time it was read. Turning it off leaves the stream as the board sent it, so a
   *  firmware that paints its own screen is shown exactly as it painted it. */
  setTime(on: boolean): void
  /** Close a failed stream and connect again now; does nothing to a live or disposed session. */
  reconnect(): void
  /** Queue keyboard data for the next 8 ms batch. */
  input(data: string): void
  /** Send the current input batch without starting a stream. */
  flush(): void
  dispose(): void
}

const MAX_RETRY_MS = 10_000
/** boardd sends a `ping` every 15 s: this long without any event means the stream hangs half-open, so it is dropped. */
export const SILENCE_MS = 40_000
/** What boardd says when it stops, and what the page says when it reconnects to a boardd that restarted meanwhile. */
export const RESTART_REASON = '服务重启'
/**
 * The words for a console's status, the same in every frontend and in the CLI's markers: a port that was live and went
 * is 串口断开, one that never came up is 串口打不开, boardd stopping is 服务重启. The page reconnects, so its markers end
 * in 重连中…; the CLI stops, so its markers are the reason alone.
 */
export const CONSOLE_WORDS: Record<ConsoleStatus, string> = { connecting: '连接中', live: '实时', closed: '串口断开，重连中', retry: '重连中' }
/** Why a stream ended, as a person reads it: whether the port had come up on that stream decides which. */
export const closedReason = (said: string, opened: boolean) => `${opened ? '串口断开' : '串口打不开'}：${said}`
const INPUT_BATCH_MS = 8
const text = (error: unknown) => error instanceof Error ? error.message : String(error)
const pad = (n: number) => String(n).padStart(2, '0')
/** A time of day at the start of a line, dimmed so it reads as a stamp and not as the board's own words. */
const dim = (clock: string) => `\x1b[2m[${clock}]\x1b[22m `
/** How wide a stamp is on the screen (`[HH:MM:SS] `): what a line drawn over from column 0 must start past. */
export const STAMP_CELLS = 11
const nowClock = () => { const at = new Date(); return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}` }
/** A string's length in bytes as boardd counts output (UTF-8), which is what a resume point is in. */
const utf8 = (value: string) => new TextEncoder().encode(value).length
/** Whether a line shows anything: a blank line, or one of only a firmware's escape sequences, shows nothing to time. */
const hasText = (line: string) => line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\r\n]/g, '').trim() !== ''

export function createConsoleSession(options: ConsoleSessionOptions): ConsoleSession {
  const { board, die, onOutput, onStatus, onError } = options
  // Whether each line is stamped where it is drawn; a person may turn it off on a live console (a firmware that paints
  // its own screen is then shown exactly as it painted it), and what is already drawn stays as it was.
  let time = !!options.time
  // What a firmware draws on a full-screen status display, as opposed to what it logs: see console-cover.ts. Each line
  // the stream sends through here is shown as a log — its screen erases covered — while a screen drawn on purpose is
  // kept as it is. The cover is per stream: it holds a sequence cut between two chunks.
  const cover = createCover(options.rows ?? (() => 24))
  // Where boardd left this viewer: what its last stream said it had been given. A reconnect asks for what came after
  // it (`since=`), so output printed twice, or scrolled out of the backlog, cannot be repeated or missed.
  let place: { epoch: string, at: number } | null = null
  const address = () => `api/console?raw=1&board=${encodeURIComponent(board)}${die ? `&die=${encodeURIComponent(die)}` : ''}${place ? `&since=${place.epoch}:${place.at}` : ''}`
  let source: EventSource | null = null
  let status: ConsoleStatus = 'connecting'
  let shown = false, disposed = false, attempts = 0
  let reason: string | null = null
  // What boardd said in the last marker on the screen: a console that keeps failing for the same reason says so once,
  // even when the words around it change (串口断开 for the stream it was live on, 串口打不开 for the retries after).
  let marked: string | null = null
  // The boardd process the last stream came from (its `hello`): another one on reconnect means boardd restarted.
  let boot: string | null = null, restarted = false
  // How the backend prefixes a line with the time it was read, as its hello says (a console's own stamp, say): the time is shown
  // at the line's start and the prefix is not drawn. No backend stamp, no reading of one.
  let LOG_STAMP: RegExp | null = null
  /** The pattern as the backend wrote it, for a reader that reads other lines (a boot's date) the same way. */
  let source_stamp: string | null = null
  let retry: ReturnType<typeof setTimeout> | undefined
  let silence: ReturnType<typeof setTimeout> | undefined
  let pending = '', inputTimer: ReturnType<typeof setTimeout> | undefined
  let chain = Promise.resolve()
  // The line's own bytes before it said whether it draws anything: a line of only a newline, spaces or escape
  // sequences (a firmware's redraw, a blank log line) is drawn as it is, never with a time in front of it.
  let leading = ''
  // Whether the line being drawn has already started (so its time was decided), and whether it carries a time of its
  // own (a carriage return over it must start past the stamp; over a line with none, it goes back to the column 0).
  let inLine = false
  let stampedLine = false
  // A trailing carriage return of a write, held until the next write says whether it was half of a CRLF.
  let heldCr = ''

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
   * A console that shows the time of each line draws that line with the time it was read at its start, once: the rest
   * of the line, however many writes it arrives in (a shell echoes each keystroke on its own), is drawn without one. A
   * line of only a newline or a firmware's escape sequences is drawn exactly as the board sent it, with no time of its
   * own; its leading bytes wait until it shows what it is, so a time never lands before a redraw. The cover (see
   * `console-cover.ts`) is applied to each line first: what a firmware painted as a status display is not a log line.
   */
  const timed = (data: string): string => {
    if (!data) return ''
    // With the time off, nothing of the page touches the stream: the board's bytes reach the screen exactly as they
    // came (the cover that folds a firmware's status display into log lines is off too). This is what a person looking
    // at a firmware's own screen needs; the console then also writes to the alternate screen a full-screen UI uses.
    if (!time) return data
    // A carriage return at the end of a write may be the first half of a CRLF the board writes in two pieces: held,
    // the next write decides — a line feed ends the line cleanly, anything else is a redraw of the same row.
    data = heldCr + data
    heldCr = ''
    if (data.endsWith('\r') && !data.endsWith('\r\n')) { heldCr = '\r'; data = data.slice(0, -1) }
    if (!data) return ''
    let out = ''
    // A carriage return that goes back over a stamped line starts past the stamp's cells, so the redraw overwrites the
    // line's own text and not the time (` 75%` over ` 50%`); an unstamped line keeps its own carriage returns.
    const redraw = (line: string) => stampedLine ? line.replace(/\r(?!\n)/g, `\r\x1b[${STAMP_CELLS}C\x1b[K`) : line
    for (const line of data.split(/(?<=\n)/)) {
      if (!line) continue
      // The cover holds a sequence cut between two writes itself, so it sees each piece as it came; what it resolves but
      // shows nothing yet (spaces, a colour with no word) waits in `leading` until the line shows what it is.
      const covered = leading + cover.text(line), ends = line.endsWith('\n')
      leading = ''
      // A line that only draws a screen (a boot menu's addresses) is a picture whose position matters: it is drawn as
      // it is, with no time in front of it (a time there would move the whole picture right). The picture may still
      // redraw over itself with a bare carriage return (a countdown), which must not eat the line before it.
      if (covered && draws(covered)) {
        out += redraw(covered)
        inLine = !ends
        stampedLine = false
        continue
      }
      if (hasText(covered)) {
        // A line takes its time once, at its start: a line already being drawn (the characters before this write) is
        // continued as it is, and a carriage return goes back to the same row. The colour is inside the time: applied
        // before the stamp, a line keeps its dim time and only its result words are coloured.
        if (!inLine && time) { out += dim(nowClock()); stampedLine = true }
        // With no time asked the console shows the stream as it is, colour included: a line is only coloured when the
        // console is drawing lines of its own (the same rule the backlog follows).
        out += redraw(time ? highlight(covered) : covered)
        inLine = !ends
      } else if (ends) {
        // A blank line or a redraw of nothing: drawn as it is, and the next line is a new one.
        if (covered) out += redraw(covered)
        inLine = false
        stampedLine = false
      } else {
        // Nothing visible yet: it may still be a firmware's cursor moves that draw nothing, so what it resolved waits
        // until the line shows what it is (or ends).
        leading = covered
      }
    }
    return out
  }
  /** The backlog with the time of each line: a line keeps the time of the stamped line before it, so a boot log shows
   *  the clock of its reads, not the second the page happened to reconnect. The backend's own stamp is drawn as its
   *  group 1 (the clock, or its date too) and not as the text it is. The backlog goes through the same cover and the
   *  same colour as the live output; a line with no text keeps no time. */
  const backfill = (lines: readonly string[], before: string | null) => {
    if (!time) return lines
    let clock = before
    const out: string[] = []
    for (const line of lines) {
      const mark = time ? LOG_STAMP?.exec(line) : null
      if (mark) clock = mark[1] ?? clock
      const body = mark ? line.replace(LOG_STAMP!, '') : line
      // A screen the stream drew over its own log (a boot menu, an editor) comes back as the picture it painted, not as
      // a column of its frame's escape sequences; a log line is covered as the live stream covers it.
      const covered = cover.line(body)
      if (!covered) continue
      // A picture is kept without a time, as it was drawn; a log line takes the time it was read. A line that shows
      // nothing (a blank one, a firmware's cursor moves) is kept as it is and never given a time.
      out.push(draws(covered) || !time || !hasText(covered) ? covered : dim(clock ?? nowClock()) + highlight(covered))
    }
    return out
  }
  /** Text on the screen: the page's notice as it is, a line of the board's with the time it is drawn when the console
   *  shows times. A log line's result words (`error`, `[ OK ]`, `failed`) are coloured where they are, which a menu
   *  drawn on purpose never is (it carries its own colour, and `highlight` leaves such a line whole). */
  const write = (data: string, ofBoard = true) => {
    if (!data) return
    if (!ofBoard) { onOutput(data); return }
    onOutput(timed(data))
  }
  /** A notice of the page's own: why the stream ended, a console brought up to date. A line the board did not say, so it
   *  carries no time; whether output follows is up to the notice (a backlog does, a status line does not). */
  const note = (said: string) => write(said, false)

  function history(event: Event) {
    const value = read(event)
    if (!Array.isArray(value) || !value.every((line: unknown) => typeof line === 'string')) {
      report(new Error('Invalid console history'))
      return
    }
    const lines = value as string[]
    // What boardd sent is exactly what came after this viewer's place — nothing when nothing did — and `place` (the
    // `place` event, which comes with it) is where it leaves the viewer: none of it is guessed from the text.
    const missed = lines.length > 0 && lines[lines.length - 1] === '' ? lines.slice(0, -1) : lines
    if (!shown) {
      // The backlog is drawn at once, each line with the time it was read (see `backfill`).
      note(backfill(missed, null).join('\r\n') + (missed.length ? '\r\n' : ''))
      shown = true
    } else {
      note(`\r\n\x1b[2m[${restarted ? `${RESTART_REASON}，` : ''}串口重新连接${missed.length ? `，补上断开期间的 ${missed.length} 行` : ''}]\x1b[0m\r\n` + (missed.length ? backfill(missed, null).join('\r\n') + '\r\n' : ''))
    }
    attempts = 0
    restarted = false
    marked = null
    setStatus('live')
  }

  function connect() {
    if (disposed) return
    clearTimeout(retry)
    retry = undefined
    closeSource()
    // A new stream is a new screen: what the last one left half-said (a line never ended, half an escape sequence, an
    // alternate screen) is not this one's. Without this, a live line after a reconnect would be drawn as the
    // continuation of a line from before it, unstamped and without its colour.
    leading = ''
    heldCr = ''
    inLine = false
    stampedLine = false
    cover.reset()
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
      // The backend's stamp: the page reads the time it gives and draws no prefix of its own, whatever the format.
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
      if (typeof value.lost === 'number' && value.lost > 0) note(`\r\n\x1b[2m[断开的这段时间里有约 ${value.lost} 行没能补上：串口输出得比留着的多]\x1b[0m\r\n`)
    })
    stream.addEventListener('history', event => { if (active()) { heard(stream); opened = true; history(event) } })
    stream.addEventListener('output', event => {
      if (!active()) return
      heard(stream)
      const value = read(event)
      if (typeof value !== 'string') { if (value !== undefined) report(new Error('Invalid console output')); return }
      write(value)
      if (place) place = { ...place, at: place.at + utf8(value) }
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
    setTime(on: boolean) {
      if (time === on) return
      time = on
      // Whatever the stream had half-told the reader (an unfinished line, a held carriage return, a sequence waiting
      // to see whether it draws) belongs to the mode it was read in; the next write starts one.
      heldCr = ''; leading = ''; inLine = false; stampedLine = false
    },
    reconnect() { if (!disposed && status !== 'live') connect() },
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
  return status === 'live' || !reason ? words[status] : `${reason}，重连中`
}

/** Consistent text for both browser notification styles, including non-Error failures. */
export function consoleErrorText(error: unknown): string { return text(error) }
