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
let statuses: ConsoleStatus[]
let reasons: Array<string | null>
let errors: unknown[]

function open() {
  return createConsoleSession({
    board: 'a board', die: 'die/0',
    onOutput: text => output.push(text),
    onStatus: (status, reason) => { statuses.push(status); reasons.push(reason) },
    onError: error => errors.push(error),
  })
}
const tick = async () => { await vi.advanceTimersByTimeAsync(0) }

beforeEach(() => {
  vi.useFakeTimers()
  streams.length = 0
  output = []
  statuses = []
  reasons = []
  errors = []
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
    expect(streams[0]!.url).toBe('api/console?raw=1&board=a%20board&die=die%2F0')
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
    // The new boardd's watch is another one (another place): what it sends is what the page draws from here on.
    streams[2]!.emit('place', { epoch: 'b2', at: 20, lost: null })
    streams[2]!.emit('history', ['after'])
    expect(output.join('')).toContain('[服务重启，串口重新连接，补上断开期间的 1 行]')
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
})

describe('a firmware that repaints its status display while logging', () => {
  /** One debug line of a K3 UEFI firmware: erase both halves of the display, clear the line, print where the cursor is. */
  const frame = (text: string) => `\x1b[2J\x1b[04D\x1b[=3h\x1b[2J\x1b[09D${text}`
  /** The EFI shell's prompt, with its "go to the very bottom" address. */
  const shell = '\x1b[!p\x1b]104\x07\x1b[?7h\x1b[1G\x1b[0J\x1b[6n\x1b[32766;32766H\x1b[6n'
  function timed() {
    return createConsoleSession({
      board: 'a board', die: 'die/0', time: true,
      onOutput: text => output.push(text),
      onStatus: (status, reason) => { statuses.push(status); reasons.push(reason) },
      onError: error => errors.push(error),
    })
  }
  beforeEach(() => { vi.setSystemTime(new Date(2026, 11, 7, 16, 9, 8)) })

  it('shows the lines it logs as a log — no screen erased under them — and none of them lost', () => {
    const session = timed()
    for (const text of ['PROGRESS CODE: V01040001 I0', 'InstallProtocolInterface: X', 'Start : 20C00000']) streams[0]!.emit('output', frame(text) + '\r\n')
    const shown = output.join('')
    expect(shown).not.toContain('\x1b[2J')
    expect(shown).toContain('PROGRESS CODE: V01040001 I0\r\n')
    expect(shown).toContain('InstallProtocolInterface: X\r\n')
    expect(shown).toContain('Start : 20C00000\r\n')
    session.dispose()
  })

  it('does not let the shell\'s address beyond the screen take the printed line with it', () => {
    const session = timed()
    streams[0]!.emit('output', shell + 'Bianbu 4.0.8 k3 ttyS0\r\n')
    expect(output.join('')).not.toContain('\x1b[32766;32766H')
    expect(output.join('')).toContain('Bianbu 4.0.8 k3 ttyS0')
    session.dispose()
  })

  it('keeps a menu the firmware draws on purpose — erase, then every element where the person can see it', () => {
    const session = timed()
    const menu = '\x1b[2J\x1b[01;01H\x1b[02;30HGNU GRUB  version 2.14'
    streams[0]!.emit('output', menu)
    // The screen is drawn, not logged: the erase is the menu's own, and no time of ours is written into it.
    expect(output.join('')).toBe(menu)
    session.dispose()
  })

  it('covers the backlog the same way, so a boot drawn as a status display scrolls as a log', () => {
    const session = timed()
    streams[0]!.emit('hello', { boot: 'one', stamp: '^\\[\\d{4}-\\d\\d-\\d\\d (\\d\\d:\\d\\d:\\d\\d)\\] ?' })
    streams[0]!.emit('history', [`[2026-12-07 16:09:08] ${frame('SetUefiImageMemoryAttributes - 0x1')}`, '[2026-12-07 16:09:09] plain'])
    const shown = output.join('')
    expect(shown).not.toContain('\x1b[2J')
    expect(shown).toBe('\x1b[2m[16:09:08]\x1b[22m SetUefiImageMemoryAttributes - 0x1\r\n\x1b[2m[16:09:09]\x1b[22m plain\r\n')
    session.dispose()
  })

  it('lets a screen\'s own redraw start past the time of the line before it', () => {
    const session = timed()
    streams[0]!.emit('output', 'Loading Linux 6.18.3\r\n')
    output.length = 0
    // A boot loader counting down redraws its own line with a bare carriage return: drawn as a picture, but starting
    // past the stamp of the line above, or it erases that line's time along with it.
    streams[0]!.emit('output', '\r  Boot in 3 second(s)')
    expect(output.join('')).toBe('\r\x1b[11C\x1b[K  Boot in 3 second(s)')
    session.dispose()
  })

  it('gives no time to a backlog line that shows nothing', () => {
    const session = timed()
    streams[0]!.emit('hello', { boot: 'one', stamp: '^\\[\\d{4}-\\d\\d-\\d\\d (\\d\\d:\\d\\d:\\d\\d)\\] ?' })
    // A blank line and a firmware's redraw in the backlog: drawn as they are, never as an empty `[time]` row.
    streams[0]!.emit('history', ['[2026-12-07 16:09:08] ', '[2026-12-07 16:09:09] \\x1b[2J\\x1b[04D', '[2026-12-07 16:09:10] kept'])
    const shown = output.join('')
    expect(shown).not.toMatch(/\x1b\[2m\[[0-9:]+\]\x1b\[22m\s*(\r\n|$)/)
    expect(shown).toContain('\x1b[2m[16:09:10]\x1b[22m kept')
    session.dispose()
  })

  it('colours a result word where it is, inside the time stamp the console draws', () => {
    const session = timed()
    streams[0]!.emit('output', 'mmc0: error -110 on read\r\n')
    streams[0]!.emit('output', '[  OK  ] Started Serial Getty on ttyS0.\r\n')
    const shown = output.join('')
    // The line keeps its dim time (the highlight restores the foreground, not every attribute), and only the word is red.
    expect(shown).toContain('\x1b[2m[16:09:08]\x1b[22m mmc0: \x1b[31merror\x1b[39m -110')
    expect(shown).toContain('\x1b[32m[  OK  ]\x1b[39m Started Serial Getty')
    session.dispose()
  })

  it('stops drawing the time when it is turned off, and the stream after it is the board\'s own', () => {
    const session = timed()
    streams[0]!.emit('output', 'first line\r\n')
    session.setTime(false)
    streams[0]!.emit('output', 'second line\r\n')
    // What was drawn keeps its time; what follows is shown as it came (a firmware's own screen is then untouched).
    expect(output.join('')).toBe('\x1b[2m[16:09:08]\x1b[22m first line\r\nsecond line\r\n')
    session.dispose()
  })

  it('hands the board\'s stream to the screen untouched with the time off, a firmware\'s own screen included', () => {
    const session = timed()
    session.setTime(false)
    // A full-screen UI: an alternate screen, an erase, addresses, colour, and a redraw over its own row. Every byte is
    // the board's: the page adds no time, folds no display into log lines, and rewrites no carriage return.
    const ui = '\x1b[?1049h\x1b[2J\x1b[01;01H\x1b[32mEDK2\x1b[0m\r\x1b[K\x1b[02;01H> '
    streams[0]!.emit('output', ui)
    expect(output.join('')).toBe(ui)
    // The backlog is the lines boardd gave, as they are: the backend's own stamp stays in the text, not drawn as ours.
    streams[0]!.emit('hello', { boot: 'one', stamp: '^\\[\\d{4}-\\d\\d-\\d\\d (\\d\\d:\\d\\d:\\d\\d)\\] ?' })
    streams[0]!.emit('history', ['[2026-12-07 16:09:08] plain'])
    expect(output.join('')).toContain('[2026-12-07 16:09:08] plain')
    expect(output.join('')).not.toContain('\x1b[2m[16:09:08]')
    session.dispose()
  })

  it('starts a fresh line when the time is switched, so neither mode reads the other\'s half-line', () => {
    const session = timed()
    streams[0]!.emit('output', 'half a line')
    session.setTime(false)
    streams[0]!.emit('output', 'done\r\n')
    // The half-line drawn before the switch keeps its own time; the rest is the board's, with no stamp of ours.
    expect(output.join('')).toBe('\x1b[2m[16:09:08]\x1b[22m half a linedone\r\n')
    session.dispose()
  })

  it('reads a sequence the stream cut in two as one, so half an erase never reaches the screen', () => {
    const session = timed()
    streams[0]!.emit('output', '\x1b[2')
    streams[0]!.emit('output', 'Jfirst line\r\n')
    expect(output.join('')).toBe('\x1b[2m[16:09:08]\x1b[22m first line\r\n')
    session.dispose()
  })
})

describe('console session backlog recovery', () => {
  it('draws the first line after a reconnect as a new line, not as the rest of one from the old stream', async () => {
    vi.setSystemTime(new Date(2026, 11, 7, 16, 9, 8))
    const session = createConsoleSession({
      board: 'a board', die: 'die/0', time: true,
      onOutput: text => output.push(text),
      onStatus: (status, reason) => { statuses.push(status); reasons.push(reason) },
      onError: error => errors.push(error),
    })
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
    // The new line takes its own time and shows its result word coloured, exactly as it would have without the drop.
    expect(output.join('')).toBe('\x1b[2m[16:09:09]\x1b[22m next line\r\n')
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
    expect(streams[1]!.url).toBe('api/console?raw=1&board=a%20board&die=die%2F0&since=a1:25')
    output.length = 0
    streams[1]!.emit('output', 'after disconnect\r\n')
    streams[1]!.emit('place', { epoch: 'a1', at: 41, lost: null })
    streams[1]!.emit('history', [])
    streams[1]!.error()
    await vi.advanceTimersByTimeAsync(1000)
    expect(streams[2]!.url).toBe('api/console?raw=1&board=a%20board&die=die%2F0&since=a1:41')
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

  it('shows each line with the time it was read: the backlog\'s own stamp, and the clock for output as it arrives', () => {
    // Local time, the same clock serial-mux reads its dates by.
    vi.setSystemTime(new Date(2026, 10, 30, 10, 11, 12))
    const session = createConsoleSession({
      board: 'a board', die: 'die/0', time: true,
      onOutput: text => output.push(text),
      onStatus: (status, reason) => { statuses.push(status); reasons.push(reason) },
      onError: error => errors.push(error),
    })
    // The backend says how it stamps a line (its hello): the date goes and the time of day stays at the line's start.
    streams[0]!.emit('hello', { boot: 'one', stamp: '^\\[\\d{4}-\\d\\d-\\d\\d (\\d\\d:\\d\\d:\\d\\d)\\] ?' })
    // A backlog line's stamp is stripped and its group 1 (the time of day) drawn, dimmed, at the line's start. A line it did not stamp has no time of its own, so it shows the time of the stamped line before
    // it (or, above the first stamped line, when the backlog arrived) rather than each line of a boot claiming it was
    // read at the same second.
    streams[0]!.emit('history', ['[2026-11-05 14:39:11] old', 'unstamped'])
    expect(output.join('')).toBe('\x1b[2m[14:39:11]\x1b[22m old\r\n\x1b[2m[14:39:11]\x1b[22m unstamped\r\n')
    output.length = 0
    // Live output: a chunk cut mid-line continues its line, and a carriage return alone does not start one (a progress
    // bar redraws one line rather than filling the screen). The redraw starts past the stamp, so it overwrites the
    // line's own text instead of eating the stamp's cells, and the rest of what was drawn is cleared. A line with no
    // visible text of its own (a blank one, a firmware's cursor moves) is never given a time.
    vi.setSystemTime(new Date(2026, 10, 30, 10, 11, 13))
    streams[0]!.emit('output', 'U-Boot \r\n')
    vi.setSystemTime(new Date(2026, 10, 30, 10, 11, 14))
    streams[0]!.emit('output', 'SPL 2022.10')
    streams[0]!.emit('output', '\r\n')
    vi.setSystemTime(new Date(2026, 10, 30, 10, 11, 15))
    streams[0]!.emit('output', ' 50%\r 75%')
    expect(output.join('')).toBe('\x1b[2m[10:11:13]\x1b[22m U-Boot \r\n\x1b[2m[10:11:14]\x1b[22m SPL 2022.10\r\n\x1b[2m[10:11:15]\x1b[22m  50%\r\x1b[11C\x1b[K 75%')
    output.length = 0
    // A firmware's redraw, and a blank line: nothing is drawn, so nothing gets a time (the old console printed an empty
    // `[time]` row for each of them).
    vi.setSystemTime(new Date(2026, 10, 30, 10, 11, 16))
    streams[0]!.emit('output', '\r\n')
    // A lone screen erase draws nothing, and printing it to a real screen would wipe the scrollback: it is dropped, and
    // only the line feed it came with is drawn.
    streams[0]!.emit('output', '\x1b[2J\x1b[04D\r\n')
    expect(output.join('')).toBe('\r\n\r\n')
    output.length = 0
    // A shell echoes each keystroke as its own write, and a backspace is a character like any other: the line takes the
    // time once, at its start, and the rest of what it draws — every character, every erase — is drawn without one.
    vi.setSystemTime(new Date(2026, 10, 30, 10, 11, 17))
    for (const keystroke of ['l', 's', '\b', 'u', 's', 'b', '\r\n']) streams[0]!.emit('output', keystroke)
    expect(output.join('')).toBe('\x1b[2m[10:11:17]\x1b[22m ls\busb\r\n')
    output.length = 0
    // A CRLF written in two pieces: the carriage return waits for the next write, and the line ends cleanly, the next
    // line starting at column 0 with its own time — not indented as if the carriage return redrew the row.
    vi.setSystemTime(new Date(2026, 10, 30, 10, 11, 18))
    streams[0]!.emit('output', 'one\r')
    expect(output.join('')).toBe('\x1b[2m[10:11:18]\x1b[22m one')
    streams[0]!.emit('output', '\ntwo\r\n')
    expect(output.join('')).toBe('\x1b[2m[10:11:18]\x1b[22m one\r\n\x1b[2m[10:11:18]\x1b[22m two\r\n')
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
