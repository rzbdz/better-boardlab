/** Browser-independent lifecycle of a serial console stream and its ordered keyboard input. */
import { api } from './api.ts'
export type ConsoleStatus = 'connecting' | 'live' | 'closed' | 'retry'

export interface ConsoleSessionOptions {
  board: string
  die?: string
  onOutput: (text: string) => void
  /** `reason` says why a stream that is not live dropped, when boardd said (or the page could tell). */
  onStatus: (status: ConsoleStatus, reason: string | null) => void
  onError: (error: unknown) => void
  /**
   * A line of the stream ended: the page draws the time it was read beside that line's row, and it is not written into
   * the stream (`console-time.ts`). The backlog calls it once per line, in order, before the line is drawn; live output
   * calls it for each line a chunk ends, before the chunk is drawn. The console's own output never carries a stamp.
   */
  onLine?(clock: { at: 'now' } | { at: 'stamp', stamp: string }): void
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
/** Whether a line shows anything: a blank line, or one of only a firmware's escape sequences, shows nothing to time. */
const hasText = (line: string) => line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\r\n]/g, '').trim() !== ''
/** A carriage return that redraws the row it is on (a progress bar, a countdown) ends a line too: the line was read now. */
const REDRAW = /\r(?!\n)/

export function createConsoleSession(options: ConsoleSessionOptions): ConsoleSession {
  const { board, die, onOutput, onStatus, onError, onLine } = options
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
  // How the backend prefixes a line with the time it was read, as its hello says (a console's own stamp, say): the
  // page draws that time beside the line instead of the prefix. No backend stamp, no reading of one.
  let LOG_STAMP: RegExp | null = null
  /** The pattern as the backend wrote it, for a reader that reads other lines (a boot's date) the same way. */
  let source_stamp: string | null = null
  let retry: ReturnType<typeof setTimeout> | undefined
  let silence: ReturnType<typeof setTimeout> | undefined
  let pending = '', inputTimer: ReturnType<typeof setTimeout> | undefined
  let chain = Promise.resolve()
  // Whether the line being drawn has already shown something (one time per line, however many writes it arrives in).
  let inLine = false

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
  /** Tell the page a line ended here, once per line it shows: the page draws the time beside it (`console-time.ts`). */
  const timed = (stamp: string | null) => {
    if (!onLine) return
    try { stamp === null ? onLine({ at: 'now' }) : onLine({ at: 'stamp', stamp }) }
    catch (error) { report(error) }
  }
  /**
   * The board's output, drawn exactly as the board sent it. The page writes nothing of its own into the stream and folds
   * no screen: a stamp written in front of a line moves every cursor address the firmware issues after it, and an EDK2
   * boot paints its shell on the bottom row and its progress lines on the top — a page that edited the stream broke
   * both (a verified failure, see `console-time.ts`). A line's time is a note to the page (`onLine`), drawn beside the
   * row. Each line a chunk ends is timed once, after what it shows has been decided.
   */
  const draw = (data: string): string => {
    if (!data) return ''
    // Nothing is held back: everything a chunk says is drawn, in the order it came, so the screen gets every byte. A
    // CRLF the board writes in two chunks comes as they arrive (`\r` ends the line, `\n` ends an empty one) — a line
    // end either way, and what the screen draws is the board's own bytes either way.
    let out = ''
    let at = 0
    // A line that shows something takes its time where it ends: a line written in several writes is timed once, by the
    // write that ends it, and a blank line or a redraw of nothing is drawn without one. `inLine` is a line already
    // begun (it showed something in an earlier write).
    let shows = inLine
    const flush = (piece: string, ends: boolean) => {
      out += piece
      // Whether this piece shows anything: an escape sequence, a carriage return or a line feed does not.
      if (hasText(piece.replace(/[\r\n]/g, ''))) shows = true
      if (!ends) return
      if (shows) timed(backendStamp(piece))
      shows = false
      inLine = false
    }
    // The stream is drawn as it came: no erase folded into a line, no cursor rewrite. Each line end a chunk shows is
    // timed once, where it is.
    for (const match of data.matchAll(/\r\n|\r(?!\n)|\n/g)) {
      const end = match.index! + match[0].length
      flush(data.slice(at, end), true)
      at = end
    }
    flush(data.slice(at), false)
    // A line the write leaves unfinished is still being written only if it already shows something; a blank partial
    // line (no more than escape sequences so far) is still a blank row, not a line begun.
    if (!/[\r\n]$/.test(out)) inLine = shows
    return out
  }
  /** The time the backend stamped a line with, read off the line as it ends: its first group where the hello said it is. */
  function backendStamp(piece: string): string | null {
    if (!LOG_STAMP) return null
    const match = LOG_STAMP.exec(piece)
    return match?.[1] ?? null
  }
  /**
   * The backlog, drawn as it is: boardd's lines are what the board printed (a live journal is line by line, a boot log
   * is line by line), and each is timed as it is drawn — the backend's own stamp where it stamped the line, else the
   * time of the stamped line before it, so a boot shows the clock of its reads rather than the second the page
   * happened to reconnect. A line that shows nothing is drawn and not timed.
   */
  const backfill = (lines: readonly string[]) => {
    let clock: string | null = null
    for (const line of lines) {
      const match = LOG_STAMP?.exec(line)
      if (match) clock = match[1] ?? clock
      if (line && hasText(line)) timed(clock)
    }
    return lines.join('\r\n')
  }
  /** Text on the screen: the page's notice as it is; a line of the board's as the board sent it. */
  const write = (data: string, ofBoard = true) => {
    if (!data) return
    if (!ofBoard) { onOutput(data); return }
    onOutput(draw(data))
  }
  /** A notice of the page's own: why the stream ended, a console brought up to date. */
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
      const body = backfill(missed)
      note(body + (missed.length ? '\r\n' : ''))
      shown = true
    } else {
      const body = backfill(missed)
      note(`\r\n\x1b[2m[${restarted ? `${RESTART_REASON}，` : ''}串口重新连接${missed.length ? `，补上断开期间的 ${missed.length} 行` : ''}]\x1b[0m\r\n` + (missed.length ? body + '\r\n' : ''))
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
    // A new stream is a new screen: a line the last one left half-said is not this one's.
    inLine = false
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
      if (typeof value.lost === 'number' && value.lost > 0) note(`\r\n\x1b[2m[断开的这段时间里有约 ${value.lost} 行没能补上：串口输出得比留着的多]\x1b[0m\r\n`)
    })
    stream.addEventListener('history', event => { if (active()) { heard(stream); opened = true; history(event) } })
    stream.addEventListener('output', event => {
      if (!active()) return
      heard(stream)
      const value = read(event)
      if (typeof value !== 'string') { if (value !== undefined) report(new Error('Invalid console output')); return }
      write(value)
      if (place) place = { ...place, at: place.at + new TextEncoder().encode(value).length }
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
