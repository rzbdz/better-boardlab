/** The shared browser console lifecycle, with every stream, timer and input request under test control. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../src/ui/api.ts'
import { CONSOLE_WORDS, consoleErrorText, consoleStatusText, createConsoleSession, type ConsoleStatus } from '../src/ui/console-session.ts'

const STATUS_TEXT: Record<ConsoleStatus, string> = CONSOLE_WORDS

vi.mock('../src/ui/api.ts', () => ({ api: { input: vi.fn() } }))

class FakeEventSource {
  static readonly instances: FakeEventSource[] = []
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 2
  readonly readyState = FakeEventSource.OPEN
  onerror: ((event: Event) => void) | null = null
  close = vi.fn()
  private readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>()

  constructor(readonly url: string) { FakeEventSource.instances.push(this) }
  addEventListener(name: string, listener: (event: MessageEvent) => void) {
    const listeners = this.listeners.get(name) ?? []
    listeners.push(listener)
    this.listeners.set(name, listeners)
  }
  emit(name: 'history' | 'output' | 'closed' | 'ping' | 'hello' | 'restart' | 'place', data: unknown, encoded = false) {
    const event = { data: encoded || name === 'output' || typeof data !== 'string' ? JSON.stringify(data) : data } as MessageEvent
    for (const listener of this.listeners.get(name) ?? []) listener(event)
  }
  error() { this.onerror?.(new Event('error')) }
}

const streams = FakeEventSource.instances
const input = vi.mocked(api.input)
let output: string[]
/** Each line the stream ended, in order: its shown text and the clock it was read at ('now' when the page read it). */
let timedLines: Array<[string, string]>
let statuses: ConsoleStatus[]
let reasons: Array<string | null>
let errors: unknown[]

let resets = 0
function open() {
  return createConsoleSession({
    board: 'a board', die: 'die/0',
    onOutput: piece => { output.push(piece.text); for (const line of piece.lines) timedLines.push([line.show, line.clock.at === 'stamp' ? line.clock.stamp : line.clock.at === 'time' ? String(line.clock.ms) : 'now']) },
    onStatus: (status, reason) => { statuses.push(status); reasons.push(reason) },
    onReset: () => { resets++ },
    onError: error => errors.push(error),
  })
}
const tick = async () => { await vi.advanceTimersByTimeAsync(0) }

beforeEach(() => {
  vi.useFakeTimers()
  streams.length = 0
  output = []
  timedLines = []
  statuses = []
  reasons = []
  errors = []
  resets = 0
  // The full backoff, unless a test asks for the jitter.
  vi.spyOn(Math, 'random').mockReturnValue(1)
  input.mockReset()
  input.mockResolvedValue(undefined)
  vi.stubGlobal('EventSource', FakeEventSource)
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('console session streams', () => {
  it('uses the board and die URL, keeps one stream, and retries with a bounded backoff', async () => {
    const session = open()
    expect(streams).toHaveLength(1)
    expect(streams[0]!.url).toBe('api/console?raw=1&times=1&board=a%20board&die=die%2F0')
    expect(statuses).toEqual(['connecting'])

    const delays = [1000, 2000, 4000, 8000, 10_000, 10_000]
    for (const delay of delays) {
      const dropped = streams.at(-1)!
      dropped.error()
      const count = streams.length
      expect(dropped.close).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(streams).toHaveLength(count)
      await vi.advanceTimersByTimeAsync(1)
      expect(streams).toHaveLength(count + 1)
    }
    expect(statuses).toEqual(Array.from({ length: 13 }, (_, index) => index % 2 ? 'retry' : 'connecting'))
    streams.at(-1)!.error()
    expect(session.status).toBe('retry')
    session.dispose()
  })

  it('resets the retry delay after a successful history', async () => {
    const session = open()
    streams[0]!.error()
    await vi.advanceTimersByTimeAsync(1000)
    streams[1]!.emit('history', ['live'])
    streams[1]!.error()
    await vi.advanceTimersByTimeAsync(999)
    expect(streams).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(streams).toHaveLength(3)
    session.dispose()
  })

  it('reconnects immediately when asked, cancels the old retry, and ignores every stale event', async () => {
    const session = open()
    const old = streams[0]!
    old.emit('history', ['ready'])
    expect(session.status).toBe('live')
    session.reconnect()
    expect(streams).toHaveLength(1)

    old.error()
    expect(streams).toHaveLength(1)
    session.reconnect()
    expect(streams).toHaveLength(2)
    expect(old.close).toHaveBeenCalledOnce()
    const current = streams[1]!
    output.length = 0
    old.emit('history', ['stale'])
    old.emit('output', 'stale')
    old.emit('closed', 'stale close')
    old.error()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(output).toEqual([])
    expect(streams).toHaveLength(2)
    expect(session.status).toBe('retry')

    current.emit('place', { epoch: 'a1', at: 10, lost: null })
    current.emit('history', ['new'])
    expect(session.status).toBe('live')
    expect(output.join('')).toContain('补上断开期间的 1 行')
    expect(output.join('')).toContain('new\r\n')
    session.dispose()
  })

  it('keeps the explicit closed status and reason while it schedules a reconnect', async () => {
    const session = open()
    streams[0]!.emit('history', ['boot'])
    output.length = 0
    streams[0]!.emit('closed', 'port gone', true)
    expect(session.status).toBe('closed')
    expect(output.join('')).toContain('串口断开：port gone，重连中…')
    await vi.advanceTimersByTimeAsync(1000)
    expect(streams).toHaveLength(2)
    expect(session.status).toBe('retry')
    session.dispose()
  })

  it('waits a random part of each backoff, so the consoles of every page do not all come back at once', async () => {
    vi.mocked(Math.random).mockReturnValue(0)
    const session = open()
    for (const delay of [500, 1000, 2000, 4000, 5000]) {
      streams.at(-1)!.error()
      const count = streams.length
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(streams).toHaveLength(count)
      await vi.advanceTimersByTimeAsync(1)
      expect(streams).toHaveLength(count + 1)
    }
    session.dispose()
  })

  it('takes 40 s without a ping or any other event as a dropped stream, and reconnects', async () => {
    const session = open()
    streams[0]!.emit('history', ['boot'])
    // boardd's pings keep a quiet console alive.
    for (let i = 0; i < 4; i++) { await vi.advanceTimersByTimeAsync(15_000); streams[0]!.emit('ping', Date.now()) }
    expect(streams).toHaveLength(1)
    expect(session.status).toBe('live')
    await vi.advanceTimersByTimeAsync(39_999)
    expect(streams[0]!.close).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(streams[0]!.close).toHaveBeenCalledOnce()
    expect(session.status).toBe('retry')
    expect(session.reason).toBe('连接没有回应')
    await vi.advanceTimersByTimeAsync(1000)
    expect(streams).toHaveLength(2)
    // A stream that never says anything at all is dropped the same way.
    await vi.advanceTimersByTimeAsync(40_000)
    expect(streams[1]!.close).toHaveBeenCalledOnce()
    session.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps why the port closed in the status until the console is live again, without repeating it on screen', async () => {
    const session = open()
    streams[0]!.emit('history', ['boot'])
    streams[0]!.emit('closed', 'adapter unplugged', true)
    expect([session.status, session.reason]).toEqual(['closed', '串口断开：adapter unplugged'])
    expect(consoleStatusText(session.status, session.reason, STATUS_TEXT)).toBe('串口断开：adapter unplugged，重连中')
    await vi.advanceTimersByTimeAsync(1000)
    // Reconnecting still says why.
    expect([session.status, session.reason]).toEqual(['retry', '串口断开：adapter unplugged'])
    output.length = 0
    // The port does not come back: the same reason, now for a port that did not open, and not again on the screen.
    streams[1]!.emit('closed', 'adapter unplugged', true)
    expect(output).toEqual([])
    expect(session.reason).toBe('串口打不开：adapter unplugged')
    await vi.advanceTimersByTimeAsync(2000)
    streams[2]!.error()
    expect(session.reason).toBe('串口打不开：adapter unplugged')
    await vi.advanceTimersByTimeAsync(4000)
    streams[3]!.emit('history', ['boot'])
    expect([session.status, session.reason]).toEqual(['live', null])
    expect(consoleStatusText('live', null, STATUS_TEXT)).toBe('实时')
    expect(consoleStatusText('retry', null, STATUS_TEXT)).toBe('重连中')
    session.dispose()
  })

  it('calls a console that never came up 串口打不开, and marks the screen again only when the reason changes', async () => {
    const session = open()
    // boardd holds off a failing console and answers every retry with the backend's own words, the same each time.
    for (let i = 0; i < 4; i++) {
      streams.at(-1)!.emit('closed', 'no such device', true)
      expect([session.status, session.reason]).toEqual(['closed', '串口打不开：no such device'])
      await vi.advanceTimersByTimeAsync(10_000)
    }
    expect(output).toEqual(['\r\n\x1b[2m[串口打不开：no such device，重连中…]\x1b[0m\r\n'])
    expect(output.join('')).not.toContain('串口断开')
    streams.at(-1)!.emit('closed', 'permission denied', true)
    expect(output.at(-1)).toBe('\r\n\x1b[2m[串口打不开：permission denied，重连中…]\x1b[0m\r\n')
    expect(output).toHaveLength(2)
    expect(consoleStatusText(session.status, session.reason, STATUS_TEXT)).toBe('串口打不开：permission denied，重连中')
    // Once live, the next failure is news again, even for a reason said before.
    await vi.advanceTimersByTimeAsync(10_000)
    streams.at(-1)!.emit('history', ['boot'])
    streams.at(-1)!.emit('closed', 'permission denied', true)
    expect(output.at(-1)).toBe('\r\n\x1b[2m[串口断开：permission denied，重连中…]\x1b[0m\r\n')
    session.dispose()
  })

  it('says boardd restarted, when it says it is stopping or the next stream comes from another boardd', async () => {
    const session = open()
    streams[0]!.emit('hello', { boot: 'one' })
    // boardd always names its watch (place) just before the history that is that watch's replay.
    streams[0]!.emit('place', { epoch: 'a1', at: 10, lost: null })
    streams[0]!.emit('history', ['boot'])
    output.length = 0
    streams[0]!.emit('restart', { reason: '服务重启' })
    expect([session.status, session.reason]).toEqual(['retry', '服务重启'])
    expect(output.join('')).toContain('[服务重启，重连中…]')
    expect(consoleStatusText(session.status, session.reason, STATUS_TEXT)).toBe('服务重启，重连中')
    await vi.advanceTimersByTimeAsync(1000)
    streams[1]!.emit('hello', { boot: 'one' })
    streams[1]!.emit('history', ['boot'])
    // A worker that crashed says nothing: the stream just errors, and the next one is from another boardd.
    streams[1]!.error()
    expect(session.reason).toBeNull()
    await vi.advanceTimersByTimeAsync(1000)
    output.length = 0
    streams[2]!.emit('hello', { boot: 'two' })
    expect([session.status, session.reason]).toEqual(['retry', '服务重启'])
    // The new boardd's watch is another one (another place): its history is its whole log, not "what came after".
    // The screen is cleared before it is drawn, so the log is not shown twice and the view goes to the newest line.
    streams[2]!.emit('place', { epoch: 'b2', at: 20, lost: null })
    streams[2]!.emit('history', ['after'])
    expect(resets).toBe(1)
    expect(output.join('')).toContain('[服务重启，串口重新连接，从头重画了最近的 1 行]')
    expect(output.join('')).toContain('after\r\n')
    expect(session.status).toBe('live')
    session.dispose()
  })

  it('reports malformed stream data rather than silently dropping the event', () => {
    const session = open()
    streams[0]!.emit('history', '{not json', true)
    streams[0]!.emit('history', ['valid', 42])
    streams[0]!.emit('output', 42)
    expect(errors).toHaveLength(3)
    expect(session.status).toBe('connecting')
    expect(output).toEqual([])
    session.dispose()
  })

  it('stops retrying on its own after five minutes of failure, and a person\'s reconnect tries again', async () => {
    const session = open()
    streams[0]!.emit('history', ['boot'])
    streams[0]!.emit('closed', 'port gone', true)
    expect(session.status).toBe('closed')
    // It keeps retrying (up to the ten-second cap) while the five minutes run.
    await vi.advanceTimersByTimeAsync(4 * 60_000)
    expect(session.status).not.toBe('stopped')
    const before = streams.length
    expect(before).toBeGreaterThan(3)
    // Past five minutes since the drop: the next failure stops the schedule instead of setting another timer.
    for (let i = 0; i < 20 && session.status !== 'stopped'; i++) {
      streams.at(-1)!.error()
      await vi.advanceTimersByTimeAsync(10_000)
    }
    expect(session.status).toBe('stopped')
    expect(consoleStatusText(session.status, session.reason, STATUS_TEXT)).toContain('已断开，不再自动重连')
    const stopped = streams.length
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(streams).toHaveLength(stopped)

    // 重连: tries once more at once and starts a fresh five-minute window.
    session.reconnect()
    expect(streams).toHaveLength(stopped + 1)
    expect(session.status).toBe('retry')
    streams.at(-1)!.emit('history', ['boot'])
    expect(session.status).toBe('live')
    streams.at(-1)!.error()
    await vi.advanceTimersByTimeAsync(1000)
    expect(streams).toHaveLength(stopped + 2)
    // A stream that comes up resets the clock too: a later drop is retried for a full five minutes again.
    streams.at(-1)!.emit('history', ['boot'])
    streams.at(-1)!.error()
    await vi.advanceTimersByTimeAsync(4 * 60_000)
    expect(session.status).not.toBe('stopped')
    session.dispose()
  })
})


describe('a firmware that paints its own screen', () => {
  /** One debug line of a K3 UEFI firmware: erase both halves of the display, clear the line, print the text. */
  const frame = (text: string) => `\x1b[2J\x1b[04D\x1b[=3h\x1b[2J\x1b[09D${text}`
  /** The EFI shell's prompt, with its "go to the very bottom" address. */
  const shell = '\x1b[!p\x1b]104\x07\x1b[?7h\x1b[1G\x1b[0J\x1b[6n\x1b[32766;32766H\x1b[6n'

  it('hands every byte of the stream to the screen, a status display and a menu included, and never writes a time into it', () => {
    const session = open()
    // A firmware repainting its display while it logs, then the shell drawing its prompt where it says: every byte is
    // the board's. The page no longer folds an erase into a log line or stamps a line in front — both moved the
    // firmware's own picture (`console-time.ts`).
    const boot = frame('PROGRESS CODE: V01040001 I0') + '\r\n' + frame('Start : 20C00000') + '\r\n' + shell + 'UEFI Interactive Shell v2.2\r\n'
    streams[0]!.emit('output', boot)
    expect(output.join('')).toBe(boot)
    // A menu drawn on purpose, and a progress bar redrawing its own row: untouched, byte for byte.
    const menu = '\x1b[2J\x1b[01;01H\x1b[02;30HGNU GRUB  version 2.14'
    streams[0]!.emit('output', menu)
    streams[0]!.emit('output', '  50%\r 75%')
    expect(output.join('')).toBe(boot + menu + '  50%\r 75%')
    session.dispose()
  })

  it('reports each line a chunk ends, with its text, after showing something — not for a blank row or a redraw of nothing', () => {
    const session = open()
    streams[0]!.emit('output', 'first line\r\n\r\na blank line above is not timed\r\n', true)
    // Two lines showed something, the empty row between them was left alone, and each report carries the line's text.
    expect(timedLines).toEqual([['first line', 'now'], ['a blank line above is not timed', 'now']])
    timedLines.length = 0
    // A line written in several writes is timed once, by the write that ends it; a keystroke echo is not a line yet.
    for (const chunk of ['U-Boot ', 'SPL 2022.10', '\r\n']) streams[0]!.emit('output', chunk, true)
    expect(timedLines).toEqual([['U-Boot SPL 2022.10', 'now']])
    timedLines.length = 0
    // A progress bar redrawing its own row ends a line each time it redraws: a carriage return that redraws the row it
    // is on ends that line, so each redraw was read now (there is no line feed: the row is drawn over).
    streams[0]!.emit('output', ' 50%\r', true)
    expect(timedLines).toEqual([[' 50%', 'now']])
    streams[0]!.emit('output', ' 75%\r', true)
    expect(timedLines).toEqual([[' 50%', 'now'], [' 75%', 'now']])
    session.dispose()
  })

  it('times every backlog line like a live one, dropping the backend stamp prefix the margin now draws', () => {
    const session = open()
    streams[0]!.emit('hello', { boot: 'one', stamp: '^\\[\\d{4}-\\d\\d-\\d\\d (\\d\\d:\\d\\d:\\d\\d)\\] ?' })
    streams[0]!.emit('history', ['[2026-11-05 14:39:11] old', 'unstamped', '', 'kept'])
    // Each replayed line gets the clock a live line would: its own stamp where the backend wrote one into it, else the
    // clock now (no `times=1` time arrived here). The stamp prefix is drawn in the margin, not left in the text.
    expect(timedLines).toEqual([['old', '14:39:11'], ['unstamped', 'now'], ['kept', 'now']])
    expect(output).toEqual(['old\r\n', 'unstamped\r\n', '\r\n', 'kept\r\n'])
    session.dispose()
  })

  it('takes the time each line was read from the stream (times=1): read time for live and backlog lines alike', () => {
    vi.setSystemTime(new Date(2026, 11, 9, 10, 0, 30))
    const session = open()
    streams[0]!.emit('hello', { boot: 'one', stamp: '^\\[\\d{4}-\\d\\d-\\d\\d (\\d\\d:\\d\\d:\\d\\d)\\] ?', times: true })
    // A line the host read at 10:00:01 and one from a backend log stamped 09:59:59: each keeps its own time, not the
    // second the page drew it (10:00:30).
    streams[0]!.emit('history', [{ line: 'host line', at: new Date(2026, 11, 9, 10, 0, 1).getTime() }, { line: '[2026-12-09 09:59:59] logged', at: null }])
    expect(timedLines).toEqual([['host line', String(new Date(2026, 11, 9, 10, 0, 1).getTime())], ['logged', '09:59:59']])
    timedLines.length = 0
    // Live output arrives as `{ text, at }`: each line ended by a piece carries the read time of the piece that ended
    // it (what the daemon stamps its log with, at the line end), not the second the page drew it. A line written in
    // two writes is timed by the write that ended it; its unfinished part carried the earlier write's time.
    streams[0]!.emit('output', { text: 'first\r\nsecond ', at: new Date(2026, 11, 9, 10, 0, 2).getTime() })
    streams[0]!.emit('output', { text: 'line\r\n', at: new Date(2026, 11, 9, 10, 0, 3).getTime() })
    expect(timedLines).toEqual([['first', String(new Date(2026, 11, 9, 10, 0, 2).getTime())], ['second line', String(new Date(2026, 11, 9, 10, 0, 3).getTime())]])
    session.dispose()
  })
})

describe('console session backlog recovery', () => {
  it('draws the first line after a reconnect as a new line, not as the rest of one from the old stream', async () => {
    vi.setSystemTime(new Date(2026, 11, 7, 16, 9, 8))
    const session = open()
    streams[0]!.emit('history', ['boot'])
    // Half a line, and half an escape sequence, left when the stream dropped: neither belongs to the new stream.
    streams[0]!.emit('output', 'half a line')
    streams[0]!.emit('output', '\x1b[')
    output.length = 0
    streams[0]!.error()
    await vi.advanceTimersByTimeAsync(1000)
    streams[1]!.emit('history', [])
    output.length = 0
    streams[1]!.emit('output', 'next line\r\n')
    // The new line is the board's own bytes, exactly as it would have been without the drop.
    expect(output.join('')).toBe('next line\r\n')
    session.dispose()
  })

  it('continues a dropped stream from the place boardd gave, not from anything in the text', async () => {
    const session = open()
    streams[0]!.emit('place', { epoch: 'a1', at: 0, lost: null })
    streams[0]!.emit('history', ['boot', 'prompt'])
    streams[0]!.emit('output', '\r\nlast command\r\n')
    // The place arrived with that output: a dropped stream asks for what comes after it.
    streams[0]!.emit('place', { epoch: 'a1', at: 25, lost: null })
    streams[0]!.error()
    await vi.advanceTimersByTimeAsync(1000)
    expect(streams[1]!.url).toBe('api/console?raw=1&times=1&board=a%20board&die=die%2F0&since=a1:25')
    output.length = 0
    streams[1]!.emit('output', 'after disconnect\r\n')
    streams[1]!.emit('place', { epoch: 'a1', at: 41, lost: null })
    streams[1]!.emit('history', [])
    streams[1]!.error()
    await vi.advanceTimersByTimeAsync(1000)
    expect(streams[2]!.url).toBe('api/console?raw=1&times=1&board=a%20board&die=die%2F0&since=a1:41')
    // Nothing came after it: a marker, and no line drawn twice.
    output.length = 0
    streams[2]!.emit('place', { epoch: 'a1', at: 41, lost: null })
    streams[2]!.emit('history', [])
    expect(output.join('')).toBe('\r\n\x1b[2m[串口重新连接]\x1b[0m\r\n')
    session.dispose()
  })

  it('says when the console printed more than it keeps, and draws whatever came after a place it no longer has', async () => {
    const session = open()
    streams[0]!.emit('place', { epoch: 'a1', at: 0, lost: null })
    streams[0]!.emit('history', ['boot'])
    output.length = 0
    streams[0]!.error()
    await vi.advanceTimersByTimeAsync(1000)
    // The watch printed more than it holds: what the page missed is gone, and boardd says about how much.
    streams[1]!.emit('place', { epoch: 'a1', at: 900_000, lost: 120 })
    streams[1]!.emit('history', ['oldest kept'])
    expect(output.join('')).toContain('约 120 行没能补上')
    expect(output.join('')).toContain('oldest kept')
    // A place of a watch gone since (boardd restarted, or the console was reopened): nothing is guessed, it starts over.
    output.length = 0
    streams[1]!.emit('place', { epoch: 'b2', at: 40, lost: null })
    expect([session.status, session.reason]).toEqual(['live', null])
    expect(output).toEqual([])
    session.dispose()
  })

  it('draws the stream as the board sent it, however it is cut into writes — the page writes no stamp and rewrites no byte', () => {
    const session = open()
    // A backlog line's backend stamp moves to the margin (drawn by `console-time.ts`), as a live line's time is; the
    // board's own words stay in the text.
    streams[0]!.emit('hello', { boot: 'one', stamp: '^\\[\\d{4}-\\d\\d-\\d\\d (\\d\\d:\\d\\d:\\d\\d)\\] ?' })
    streams[0]!.emit('history', ['[2026-11-05 14:39:11] old', 'unstamped'])
    expect(output.join('')).toBe('old\r\nunstamped\r\n')
    output.length = 0
    // A line written in pieces keeps every byte, in order; a carriage return redrawing a row (a progress bar) keeps its
    // own carriage return; a CRLF written in two writes keeps both halves; and a blank line, or a lone screen erase, is
    // drawn as it came (nothing is dropped).
    for (const piece of ['U-Boot ', 'SPL 2022.10', '\r\n', ' 50%', '\r', ' 75%', '\r\n', '\r\n', '\x1b[2J\x1b[04D\r\n']) streams[0]!.emit('output', piece)
    expect(output.join('')).toBe('U-Boot SPL 2022.10\r\n 50%\r 75%\r\n\r\n\x1b[2J\x1b[04D\r\n')
    output.length = 0
    // A CRLF written in two pieces: each half is drawn as it came, and the screen gets the board's bytes exactly.
    streams[0]!.emit('output', 'one\r')
    expect(output.join('')).toBe('one\r')
    streams[0]!.emit('output', '\ntwo\r\n')
    expect(output.join('')).toBe('one\r\ntwo\r\n')
    session.dispose()
  })

  it('a console that does not ask shows the stream as it is', () => {
    const session = open()
    streams[0]!.emit('history', ['[2026-11-05 14:39:11] old'])
    streams[0]!.emit('output', 'plain\r\n')
    // A result word is not coloured either: no time asked, the console draws no line of its own.
    streams[0]!.emit('output', 'mmc0: error -110 on read\r\n')
    expect(output.join('')).toBe('[2026-11-05 14:39:11] old\r\nplain\r\nmmc0: error -110 on read\r\n')
    session.dispose()
  })

  it('shows only a reconnect marker when nothing came while it was away', async () => {
    const session = open()
    streams[0]!.emit('place', { epoch: 'a1', at: 30, lost: null })
    streams[0]!.emit('history', ['line no longer retained'])
    output.length = 0
    streams[0]!.error()
    await vi.advanceTimersByTimeAsync(1000)
    streams[1]!.emit('history', [])
    streams[1]!.emit('place', { epoch: 'a1', at: 30, lost: null })
    expect(output).toEqual(['\r\n\x1b[2m[串口重新连接]\x1b[0m\r\n'])
    session.dispose()
  })
})

describe('console session input', () => {
  it('batches for 8 ms and sends every batch in order, even when an earlier request is slow', async () => {
    let finishFirst!: () => void
    input.mockImplementationOnce(() => new Promise<void>(resolve => { finishFirst = resolve }))
    const session = open()
    session.input('a')
    await vi.advanceTimersByTimeAsync(7)
    session.input('b')
    await vi.advanceTimersByTimeAsync(7)
    expect(input).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(input).toHaveBeenCalledTimes(1)
    expect(input).toHaveBeenLastCalledWith('a board', 'die/0', 'ab')

    session.input('c')
    await vi.advanceTimersByTimeAsync(8)
    expect(input).toHaveBeenCalledTimes(1)
    finishFirst()
    await tick()
    expect(input).toHaveBeenCalledTimes(2)
    expect(input).toHaveBeenLastCalledWith('a board', 'die/0', 'c')
    session.dispose()
  })

  it('reports input failures, preserves later input order, and flushes on dispose', async () => {
    input.mockRejectedValueOnce(new Error('input rejected'))
    const session = open()
    session.input('first')
    await vi.advanceTimersByTimeAsync(8)
    await tick()
    expect(errors).toEqual([new Error('input rejected')])
    session.input('second')
    session.dispose()
    expect(input).toHaveBeenCalledTimes(1)
    await tick()
    expect(input).toHaveBeenCalledTimes(2)
    expect(input).toHaveBeenLastCalledWith('a board', 'die/0', 'second')
    await tick()
    expect(consoleErrorText('plain failure')).toBe('plain failure')
  })

  it('flushes only pending input and does not reconnect a live session', () => {
    const session = open()
    streams[0]!.emit('history', ['live'])
    session.flush()
    expect(input).not.toHaveBeenCalled()
    session.reconnect()
    expect(streams).toHaveLength(1)
    expect(streams[0]!.close).not.toHaveBeenCalled()
    session.dispose()
  })
})

describe('console session disposal', () => {
  it('closes the source, cancels reconnect and input timers, flushes once, and is idempotent', async () => {
    const session = open()
    const source = streams[0]!
    source.error()
    session.input('last keys')
    session.dispose()
    session.dispose()
    session.input('ignored')
    session.flush()
    session.reconnect()
    await vi.advanceTimersByTimeAsync(30_000)
    await tick()
    expect(source.close).toHaveBeenCalledOnce()
    expect(streams).toHaveLength(1)
    expect(input).toHaveBeenCalledTimes(1)
    expect(input).toHaveBeenCalledWith('a board', 'die/0', 'last keys')
    expect(vi.getTimerCount()).toBe(0)
    source.emit('history', ['after dispose'])
    source.error()
    expect(output).toEqual([])
    expect(statuses).toEqual(['connecting', 'retry'])
    expect(errors).toEqual([])
  })
})
