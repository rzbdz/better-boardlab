/**
 * Board consoles, through each board's backend. Watching is shared: everyone watching one chip shares one session,
 * which keeps recent output for late arrivals and closes a while after the last viewer leaves. Typing goes through one
 * session per board, chip and lock, kept open while typing goes on, so keystrokes are not each a new connection.
 */
import type { ConsoleTail, LogResult, SendResult } from '../shared/types.ts'
import type { LogQuery, LogRange } from './backend.ts'
import type { ConsolePlace, ConsoleSession, ConsoleView } from './console.ts'
import { BoardError } from './errors.ts'
import type { BoardLab } from './lab.ts'
import type { Caller } from './locks.ts'
import { BOOT_MARKS, badMark, bootMarks, findBootLines, type BootMark } from './boot-marks.ts'
import { badBoot, bootStartLine } from './boot-log.ts'
import { ByteRing, LineRing } from './ring.ts'
import { isHuman, stripAnsi } from './text.ts'

export interface ConsoleTiming {
  /** A watched console stays open this long after its last viewer leaves, so switching back to it is instant. */
  watchIdleMs: number
  /** A console nobody typed into for this long gives its session back. */
  typingIdleMs: number
  /** How much recent output a watched console keeps for viewers who arrive later, and for reading back as a log. */
  watchLines: number
  /** How many of its bytes it keeps, so a page that drops and reconnects is handed exactly what it missed. */
  watchBytes: number
  /**
   * A console whose backend failed to open (or closed again at once) is not opened again for this long, doubling with
   * each failure up to `openRetryMaxMs`: viewers retrying meanwhile get the last error at once, rather than each retry
   * starting another backend connection.
   */
  openRetryMs: number
  openRetryMaxMs: number
}
export const CONSOLE_TIMING: ConsoleTiming = { watchIdleMs: 30_000, typingIdleMs: 60_000, watchLines: 10_000, watchBytes: 8 * 1024 * 1024, openRetryMs: 1_000, openRetryMaxMs: 30_000 }
/** A backend session that ends sooner than this after it opened counts as a failed open. */
const SHORT_LIVED_MS = 5_000

/** The last time a console's backend failed to open: what it said, and when it may be tried again. */
interface Failure { error: string, code: BoardError['code'], count: number, until: number }

interface Watch {
  key: string
  session: Promise<ConsoleSession>
  /** Its recent lines, numbered from the first this watch saw, so a number stays a line's own (the log reader). */
  lines: LineRing
  /** The output's bytes, numbered from the first this watch saw: a viewer resumes from how far it read. */
  bytes: ByteRing
  /** This watch's own name in its lines' positions: a position from a watch gone since names no line here. */
  epoch: string
  partial: string
  /** When the line being written now was read: a console's lines arrive between the board's, not on its clock. */
  lastLineAt: number | undefined
  /** Viewers of this watch: the bytes, and when the backend read them (epoch ms), when it said. */
  outputs: Set<(data: Buffer, at?: number) => void>
  closes: Set<(reason: string) => void>
  viewers: number
  idle: ReturnType<typeof setTimeout> | null
  lastSeen: number
}

export class Consoles {
  private readonly watches = new Map<string, Watch>()
  private epochs = 0
  private readonly failures = new Map<string, Failure>()
  private readonly shutdowns = new Set<(reason: string) => void>()
  private readonly typing = new Map<string, { session: Promise<ConsoleSession>, timer: ReturnType<typeof setTimeout> | null }>()
  /** People who typed through a watched console, so their input is recorded once per console. */
  private readonly humans = new Set<string>()

  private readonly timing: ConsoleTiming

  constructor(private readonly lab: BoardLab, timing: Partial<ConsoleTiming> = {}) {
    this.timing = { ...CONSOLE_TIMING, ...timing }
    lab.locks.onEnd(board => this.closeTyping(board))
  }

  /** Streams that want to say boardd is stopping before it closes them (see `shutdown`). */
  onShutdown(listener: (reason: string) => void) { this.shutdowns.add(listener) }
  offShutdown(listener: (reason: string) => void) { this.shutdowns.delete(listener) }
  /** boardd is stopping: tell every console stream why, before its connection goes. */
  shutdown(reason: string) {
    for (const listener of [...this.shutdowns]) { this.shutdowns.delete(listener); try { listener(reason) } catch { /* a stream already gone */ } }
  }

  /** The backend failed to open the console (or its session ended at once): hold off the next open for a while. */
  private failed(key: string, error: unknown) {
    const count = (this.failures.get(key)?.count ?? 0) + 1
    const wait = Math.min(this.timing.openRetryMs * 2 ** (count - 1), this.timing.openRetryMaxMs)
    const message = error instanceof Error ? error.message : String(error)
    this.failures.set(key, { error: message, code: error instanceof BoardError ? error.code : 'hardware', count, until: this.lab.kernel.now() + wait })
  }

  /**
   * A chip's line speed was changed and verified. The watch stays open (its session carries the same port; the daemon
   * reconfigured it in place), so its log rings and viewers keep running; only the hello's speed changes for viewers
   * attached later, and a failed-open backoff is cleared so a console can be opened again at the new speed.
   */
  setBaud(board: string, die: string, baud: number) {
    const key = `${board}\0${die}`
    this.failures.delete(key)
    const watch = this.watches.get(key)
    if (!watch) return
    void watch.session.then(session => {
      if (session.hello) session.hello.baud = baud
      // A backend's daemon may broadcast its own update to an open session; core's answer is authoritative for the
      // persisted, verified speed, so the page sees it even if the backend's event has not arrived.
      this.lab.kernel.changed(board)
    }, () => {})
  }

  /**
   * Watch a chip's console. Close the returned session to leave; input never goes through it. A backend that lists its
   * boards may report a port down a minute late, so opening asks the backend itself. What the watch holds is numbered
   * in bytes (`place`), so a viewer that drops can say where it read to and be handed exactly what came after —
   * `lines` and `partial` are the same output as lines, for reading it as a log.
   */
  async open(board: string, die?: string): Promise<ConsoleView> {
    const chip = this.lab.boards.chip(board, die)
    const key = `${board}\0${chip.die}`
    let watch = this.watches.get(key)
    if (!watch) {
      // A console that just failed is not opened again yet: every viewer retrying gets the backend's last word, as it
      // said it. The wait is not in the message (`reap` reports it): a viewer compares reasons to tell a new one.
      const failure = this.failures.get(key)
      const now = this.lab.kernel.now()
      if (failure && now < failure.until) throw new BoardError(failure.code, failure.error)
      const route = this.lab.backends.route(board, chip.die)
      const opening = route.backend.serial.open(route.config, route.target, { history: true })
      const created: Watch = { key, session: opening, lines: new LineRing(this.timing.watchLines), bytes: new ByteRing(this.timing.watchBytes), epoch: (++this.epochs).toString(36), partial: '', lastLineAt: undefined, outputs: new Set(), closes: new Set(), viewers: 0, idle: null, lastSeen: now }
      watch = created
      this.watches.set(key, created)
      opening.then(session => {
        const opened = this.lab.kernel.now()
        created.lines = new LineRing(this.timing.watchLines)
        // The backlog's lines are timed where the backend knows when it read them (a log it keeps read back); the rest
        // are taken in now, with the lines that follow: the host's clock is the console's own, not the board's.
        const known = session.historyAt
        // A line the backend stamped into its text (`[2026-12-09 10:00:10] …`, its `ConsoleHello.stamp`) already says
        // when it was read, even where the backend gave no `historyAt`; that time is read with its own pattern rather
        // than taking the moment the watch opened.
        const stamp = session.hello.stamp
        session.history.forEach((line, at) => created.lines.push(line, known?.[at] ?? stampTimeOf(line, stamp, opened) ?? opened))
        // The history is the watch's output too, from its first byte: a page resuming from before the watch existed
        // gets it back, and live output starts on a line of its own after it.
        if (session.history.length) created.bytes.push(`${session.history.join('\n')}\n`)
        session.onOutput((data, at) => {
          created.bytes.push(data)
          const text = created.partial + data.toString('utf8')
          const parts = text.split('\n')
          created.partial = parts.pop() ?? ''
          // The backend's own read time when it gave one (a daemon that stamps each chunk as its read loop got it);
          // otherwise the moment boardd received the chunk, which is as close as this watch can know it.
          const readAt = at ?? this.lab.kernel.now()
          for (const line of parts) created.lines.push(line.replace(/\r$/, ''), readAt)
          if (created.partial) created.lastLineAt = readAt
          created.outputs.forEach(fn => fn(data, readAt))
        })
        session.onClose(reason => {
          // Gone as soon as it came (a pipe that dies after its handshake): a failure like one that never opened.
          if (this.lab.kernel.now() - opened < SHORT_LIVED_MS) this.failed(key, reason || '串口刚打开就断了')
          this.drop(created)
          created.closes.forEach(fn => fn(reason))
        })
      }, error => { this.failed(key, error); this.drop(created) })
      void opening.then(() => {
        // Held a while: the console works again, and a later failure starts its backoff over.
        const timer = setTimeout(() => { if (this.watches.get(key) === created) this.failures.delete(key) }, SHORT_LIVED_MS)
        timer.unref?.()
      }, () => {})
    }
    const shared = watch
    const session = await shared.session
    shared.viewers++
    shared.lastSeen = this.lab.kernel.now()
    if (shared.idle) { clearTimeout(shared.idle); shared.idle = null }
    const outputs = new Set<(data: Buffer, at?: number) => void>(), closes = new Set<(reason: string) => void>()
    const relay = (data: Buffer, at?: number) => outputs.forEach(fn => fn(data, at))
    const ended = (reason: string) => closes.forEach(fn => fn(reason))
    shared.outputs.add(relay)
    shared.closes.add(ended)
    let left = false
    const view: ConsoleView = {
      hello: session.hello,
      history: [...shared.lines.slice(), ...(shared.partial ? [shared.partial] : [])],
      place: { epoch: shared.epoch, at: shared.bytes.end },
      /**
       * What came after `place`: the bytes it left off at to where the watch is now, as lines (a last one still being
       * written goes as it is), and where they end. A place of another watch (the console reconnected under it) or one
       * older than the watch holds is not guessed at: the answer starts at the oldest byte the watch has, and `lost`
       * counts about how many lines could not be filled in (the bytes gone by over an average line's width).
       */
      from(place: ConsolePlace | null): { lines: string[], times: Array<number | null>, place: ConsolePlace, lost: number | null } {
        const base = shared.bytes.base
        const from = place && place.epoch === shared.epoch ? Math.max(place.at, base) : base
        let lost: number | null = null
        if (place) {
          const gone = place.epoch === shared.epoch ? base - place.at : base - 0
          if (gone > 0) lost = Math.max(1, Math.round(gone / 80))
        }
        const bytes = shared.bytes.slice(from).toString('utf8')
        const lines = bytes ? bytes.split('\n') : []
        if (lines.at(-1) === '') lines.pop()
        // The watch's lines as it holds them, the still-unfinished one last: a suffix of these is what goes out, so the
        // times are read off the same tail (a line cut by the place still maps to the line it belongs to).
        const tail = [...shared.lines.sliceAt(), ...(shared.partial ? [shared.lastLineAt ?? null] : [])]
        return { lines, times: tail.slice(Math.max(0, tail.length - lines.length)), place: { epoch: shared.epoch, at: shared.bytes.end }, lost }
      },
      send: () => { throw new BoardError('invalid', '看串口的连接不能输入；输入要拿锁走 /api/console/input') },
      onOutput: fn => { outputs.add(fn); return () => outputs.delete(fn) },
      onClose: fn => { closes.add(fn) },
      close: () => {
        if (left) return
        left = true
        shared.outputs.delete(relay)
        shared.closes.delete(ended)
        shared.viewers--
        shared.lastSeen = this.lab.kernel.now()
        if (shared.viewers <= 0 && this.watches.get(key) === shared) shared.idle = setTimeout(() => this.drop(shared), this.timing.watchIdleMs)
        shared.idle?.unref?.()
      },
    }
    return view
  }

  private drop(watch: Watch) {
    if (watch.idle) { clearTimeout(watch.idle); watch.idle = null }
    if (this.watches.get(watch.key) !== watch) return
    this.watches.delete(watch.key)
    void watch.session.then(session => session.close(), () => {})
  }

  /**
   * Close console sessions nobody uses any more: watches whose viewers left without saying so. boardd runs it on a timer,
   * so a viewer that vanished never leaves a connection behind.
   */
  reap() {
    const now = this.lab.kernel.now()
    for (const watch of [...this.watches.values()]) {
      if (watch.viewers <= 0 && now - watch.lastSeen > this.timing.watchIdleMs) this.drop(watch)
    }
    for (const [key, failure] of this.failures) if (now >= failure.until + this.timing.openRetryMaxMs) this.failures.delete(key)
    return {
      watching: [...this.watches.values()].map(watch => ({ console: watch.key.replace('\0', '.'), viewers: watch.viewers })), typing: this.typing.size,
      // Consoles whose backend failed to open lately, with what it said.
      failing: [...this.failures].map(([key, failure]) => ({ console: key.replace('\0', '.'), error: failure.error, failures: failure.count, retryInMs: Math.max(0, failure.until - now) })),
    }
  }

  /**
   * A chip's log over a time range, searched, for export and search: from the backend when it keeps logs it can read
   * back, else from what this console has buffered.
   */
  async logs(board: string, die: string | undefined, query: LogQuery, signal?: AbortSignal): Promise<LogResult> {
    const chip = this.lab.boards.chip(board, die)
    const route = this.lab.backends.route(board, chip.die)
    const limit = Math.max(1, Math.min(query.limit ?? 20000, 200000))
    if (query.regex && query.grep) { try { new RegExp(query.grep) } catch (error) { throw new BoardError('invalid', `不是合法的正则：${(error as Error).message}`) } }
    const window = { before: span(query.before), after: span(query.after) }
    if (query.marks) for (const mark of query.marks) { const bad = badMark(mark); if (bad) throw new BoardError('invalid', bad) }
    if (query.fromLine !== undefined && !(Number.isInteger(query.fromLine) && query.fromLine >= 0)) throw new BoardError('invalid', `fromLine 要写行号：${query.fromLine}`)
    if (query.boot !== undefined) {
      const bad = badBoot(query.boot)
      if (bad) throw new BoardError('invalid', bad)
      if (query.at != null) throw new BoardError('invalid', 'boot（最近 N 次启动）和 at（一段窗口）不能一起用：要读某一行前后用 at，要最近 N 次启动用 boot')
    }
    const maxHits = Math.max(1, Math.min(query.maxHits ?? MAX_HITS, MAX_HITS))
    if (query.at != null && !/^[\x21-\x7e]{1,80}$/.test(query.at)) throw new BoardError('invalid', `at 不对：${query.at}`)
    // A window and a search are two different reads of a log: `at` takes the lines around one place, and never looks at
    // `grep`/`regex`/`hits`/`since`/`until` (see `readLog`). Taking those quietly would search nothing and answer a
    // window the caller did not ask for, so the two given together are refused rather than one silently dropped.
    if (query.at != null) {
      const together = [query.grep ? 'grep' : null, query.regex ? 'regex' : null, query.hits ? 'hits' : null, query.since ? 'since' : null, query.until ? 'until' : null].filter(Boolean)
      if (together.length) throw new BoardError('invalid', `at（一段窗口）和 ${together.join('、')}（一次搜索）不能一起用：看某一行前后用 at 加 before、after，搜日志用 grep 加可选的 since、until`)
    }
    // Where a range's lines are: a plain search over it that asks for one number instead of the lines. An indexed
    // backend answers this from its own files without reading them (its log answers a range with its ends).
    const bounds = query.bounds === true
    const metaOnly = query.meta === true
    // `boot` is cut here for every backend: find the last N boots among the log's boot lines, then read from the first
    // line of the earliest selected boot on. The backend only needs marks, fromLine and its log read.
    const { boot, ...plain } = query
    let asked: LogQuery = bounds
      ? { since: query.since, until: query.until, hits: true, maxHits: 1 }
      : {
          ...plain, limit, ...(query.at != null ? window : {}), ...(query.hits ? { maxHits } : {}),
          ...(query.marks ? { marks: query.marks.map(({ id, pattern, flags }) => ({ id, pattern, flags: flags ?? '' }) as BootMark), maxMarks: Math.max(1, Math.min(query.maxMarks ?? 100_000, 100_000)) } : {}),
        }
    if (boot !== undefined && bounds) throw new BoardError('invalid', 'boot（最近 N 次启动）和 bounds（时间范围占哪几行）不能一起用')
    if (route.backend.serial.logs) {
      try {
        if (boot !== undefined && !metaOnly) {
          const defs = query.marks?.length ? query.marks : await this.bootMarks(board, chip.die)
          const marks = defs.map(({ id, pattern, flags }) => ({ id, pattern, flags: flags ?? '' }) as BootMark)
          const marked = await route.backend.serial.logs(route.config, route.target, { marks, maxMarks: 100_000 }, signal)
          if (marked.marksTruncated) throw new BoardError('invalid', '日志里的启动标记超过 100000 个，无法定位最近 N 次启动')
          const start = bootStartLine(marked.marks ?? [], defs, boot)
          if (start !== null) asked = { ...asked, fromLine: Math.max(start, asked.fromLine ?? start) }
        }
        const found = await route.backend.serial.logs(route.config, route.target, asked, signal)
        // A backend that ignored `hits` cannot say where the range is: an answer built from it would name other lines.
        if (bounds && !found.hits) throw new BoardError('invalid', '这个后端说不出时间范围占哪几行（它不支持 hits）')
        return { ...(bounds ? inRange(found) : found), source: 'backend' }
      }
      catch (error) {
        if (signal?.aborted) throw new BoardError('cancelled', '已取消')
        throw error instanceof BoardError ? error : new BoardError('hardware', (error as Error).message)
      }
    }
    // No log of its own: the console's buffer, numbered from the first line this watch saw. Each line knows when the
    // console read it (the host's clock, which keeps going while the board's own stands still), and so does the last
    // line still being written.
    if (signal?.aborted) throw new BoardError('cancelled', '已取消')
    const session = await this.open(board, die)
    if (signal?.aborted) { session.close(); throw new BoardError('cancelled', '已取消') }
    const watch = this.watches.get(`${board}\0${chip.die}`)!
    // Read in place: a line is taken (and its colours stripped) only when the answer needs it.
    const held = watch.lines, partial = watch.partial
    const lines: LogLines = { length: held.length + (partial ? 1 : 0), at: index => stripAnsi(index < held.length ? held.get(held.base + index)! : partial) }
    if (metaOnly) {
      session.close()
      return { lines: [], matched: lines.length, truncated: false, total: lines.length, base: held.base, origin: `base:${held.base}`, positions: [], numbers: [], source: 'buffer', stamp: session.hello.stamp ?? null }
    }
    // The range is read where the backend stamps the time, by that backend's own pattern (the console's `stamp`). The
    // same format goes back in the answer, so a page strips and draws it without knowing whose console it is.
    let within = asked
    if (boot !== undefined) {
      const defs = query.marks?.length ? query.marks : await this.bootMarks(board, chip.die)
      const found = findBootLines(lines, held.base, defs)
      if (found.marksTruncated) throw new BoardError('invalid', '日志里的启动标记超过 100000 个，无法定位最近 N 次启动')
      const start = bootStartLine(found.marks, defs, boot)
      if (start !== null) within = { ...within, fromLine: Math.max(start, within.fromLine ?? start) }
    }
    const read = readLog(lines, held.base, watch.epoch, within, session.hello.stamp, signal)
    session.close()
    const stamp = session.hello.stamp ?? null
    return { ...(bounds ? inRange(read) : read), source: 'buffer', stamp }
  }

  /**
   * The console's latest lines, as `/api/log` answers: the newest `lines` of what the watch holds, optionally only those
   * the console read from `since` to `until` (milliseconds since the epoch, either may be absent). Each line carries the
   * host's time for it: a line with none (one that arrived before this watch, from a backend that keeps no times) is
   * `null`.
   */
  async recent(board: string, die: string | undefined, options: { lines: number, since?: number, until?: number }): Promise<ConsoleTail> {
    const session = await this.open(board, die)
    const watch = this.watches.get(`${board}\0${(this.lab.boards.chip(board, die)).die}`)!
    session.close()
    const held = watch.lines
    const inside = (at: number | null) => (options.since === undefined || (at !== null && at >= options.since)) && (options.until === undefined || (at !== null && at <= options.until))
    const complete: Array<{ number: number, line: string, at: number | null }> = []
    for (let index = 0; index < held.length; index++) {
      const number = held.base + index, at = held.at(number) ?? null
      if (inside(at)) complete.push({ number, line: held.get(number)!, at })
    }
    // The line still being written is the newest one and has the watch's next number; a partial line is not in the ring.
    if (watch.partial) {
      const at = watch.lastLineAt ?? null
      if (inside(at)) complete.push({ number: held.end, line: watch.partial, at })
    }
    const kept = options.lines > 0 ? complete.slice(-options.lines) : complete
    const entries = kept.map(item => ({ line: stripAnsi(item.line), at: item.at }))
    return { lines: entries.map(item => item.line), times: entries.map(item => item.at), entries, base: kept[0]?.number ?? held.base, total: complete.length }
  }

  /** The lines that open a boot on this chip's console: the core's, and those its backend adds. */
  async bootMarks(board: string, die?: string): Promise<BootMark[]> {
    const chip = this.lab.boards.chip(board, die)
    const route = this.lab.backends.route(board, chip.die)
    let own: BootMark[] = []
    try { own = (await route.backend.serial.bootMarks?.(route.config, route.target)) ?? [] } catch { own = [] }
    // A backend's mark that is not one is left out, not passed on to every page.
    return bootMarks(BOOT_MARKS, own.filter(mark => !badMark(mark)))
  }

  /** The newest lines the console holds (`GET /api/log`'s older form), without their times. */
  async log(board: string, die?: string, lines = 200): Promise<string[]> {
    const tail = await this.recent(board, die, { lines })
    return tail.lines
  }

  /**
   * Type into a chip's console under the board's lock, as a terminal does: the bytes go out as they are. People type
   * without the lock (`human`), so a person can always step in next to an agent; agents need it.
   */
  async input(board: string, caller: Caller, input: { die?: string, data: string, human?: boolean }): Promise<void> {
    const asHuman = !!input.human && isHuman(caller.holder)
    const lease = asHuman ? { id: `human:${caller.holder}`, holder: caller.holder } : this.lab.locks.authorize(board, caller)
    if (!input.data) return
    if (input.data.length > 64 * 1024) throw new BoardError('invalid', '一次输入太多')
    const chip = this.lab.boards.chip(board, input.die)
    // A person types where they watch: the console they have open already carries the bytes, with no new session to
    // open first (for a lab, a new connection to its host). Agents keep a session of their own under the lock.
    // On a port whose input gate follows the lock, the watched session holds the gate token of when it opened, so it
    // types through its own session there as before.
    const gated = !!this.lab.backends.route(board, chip.die).backend.serial.gated
    const watched = asHuman && !gated ? this.watches.get(`${board}\0${chip.die}`) : undefined
    if (watched && watched.viewers > 0) {
      let session: ConsoleSession | null = null
      try { session = await watched.session } catch {}
      if (session) {
        if (!this.humans.has(`${board}\0${chip.die}\0${caller.holder}`)) {
          this.humans.add(`${board}\0${chip.die}\0${caller.holder}`)
          const held = this.lab.locks.held(board)
          this.lab.kernel.record(lease.holder, board, 'console-input', `${chip.die}（人，不查锁${held && held.holder !== caller.holder ? `；锁在 ${held.holder} 手里` : ''}）`, true, null, null, { title: '串口交互' })
        }
        session.send(Buffer.from(input.data, 'utf8'))
        return
      }
    }
    const key = `${board}\0${chip.die}\0${lease.id}`
    let entry = this.typing.get(key)
    if (!entry) {
      const route = this.lab.backends.route(board, chip.die)
      const opening = route.backend.serial.open(route.config, route.target, { history: false })
      entry = { session: opening, timer: null }
      this.typing.set(key, entry)
      const forget = () => { if (this.typing.get(key) === entry) { this.typing.delete(key); if (entry!.timer) clearTimeout(entry!.timer) } }
      opening.then(session => session.onClose(forget), forget)
      const held = this.lab.locks.held(board)
      this.lab.kernel.record(lease.holder, board, 'console-input', asHuman ? `${chip.die}（人，不查锁${held && held.holder !== caller.holder ? `；锁在 ${held.holder} 手里` : ''}）` : chip.die, true, null, null, { title: '串口交互' })
    }
    let session: ConsoleSession
    try { session = await entry.session }
    catch (error) { throw error instanceof BoardError ? error : new BoardError('hardware', `打不开 ${board}.${chip.die} 的串口：${(error as Error).message}`) }
    session.send(Buffer.from(input.data, 'utf8'))
    if (entry.timer) clearTimeout(entry.timer)
    const current = entry
    current.timer = setTimeout(() => { if (this.typing.get(key) === current) this.typing.delete(key); session.close() }, this.timing.typingIdleMs)
    current.timer.unref?.()
  }

  /** Close the typing sessions of locks that ended; a person's does not depend on the lock and ends when they stop. */
  private closeTyping(board: string) {
    const held = this.lab.locks.held(board)?.id
    for (const [key, entry] of this.typing) {
      const [name, , lease] = key.split('\0')
      if (name !== board || lease === held || lease?.startsWith('human:')) continue
      this.typing.delete(key)
      if (entry.timer) clearTimeout(entry.timer)
      void entry.session.then(session => session.close(), () => {})
    }
  }

  /**
   * Send text to a chip's console under the board's lock and optionally wait for a pattern. A console that is a serial
   * port takes a CR as Enter (a firmware shell such as a UEFI shell treats LF as a character, so a line sent with it
   * never runs). A backend whose console is a running system's own line discipline declares its ending
   * (`SerialCapability.ending`); the caller can name one (`eol`), or send none (`newline: false`): the answer says which
   * bytes went out, so a person can see it.
   *
   * A console that echoes what is typed — a shell's line editor does — repeats the sent text as output before the
   * command's own answer. The echo is the console's copy of the input, not its answer: `--wait` is tested on the text
   * after it (a pattern that only occurs in the command itself, `send b 'echo READY' --wait READY`, waits for the
   * output), and the returned `output` is what the console said after the echo.
   */
  async send(board: string, caller: Caller, input: { die?: string, text: string, newline?: boolean, eol?: string, wait?: string, timeoutMs?: number }): Promise<SendResult> {
    const lease = this.lab.locks.authorize(board, caller)
    const chip = this.lab.boards.chip(board, input.die)
    let pattern: RegExp | null = null
    if (input.wait) {
      try { pattern = new RegExp(input.wait) } catch { throw new BoardError('invalid', `等待模式不是合法正则：${input.wait}`) }
    }
    const route = this.lab.backends.route(board, chip.die)
    // What ends the line: the caller's own choice; else what the backend says its console's line discipline takes; else
    // CR, what a terminal's Enter sends (a firmware shell such as a UEFI shell answers only to CR, and a line ended with
    // LF leaves the shell waiting). `raw` (newline: false) sends the text as it is. The lock's input gate says nothing
    // about this: a gated console can still be a firmware's, as a local board's is.
    if (input.eol !== undefined && !['cr', 'lf', 'crlf', 'none'].includes(String(input.eol))) throw new BoardError('invalid', `eol 只能是 cr、lf、crlf 或 none：${input.eol}`)
    const ending = input.newline === false ? 'none' : input.eol === undefined ? (route.backend.serial.ending ?? 'cr') : String(input.eol)
    const eol = ending === 'lf' ? '\n' : ending === 'crlf' ? '\r\n' : ending === 'cr' ? '\r' : ''
    const session = await route.backend.serial.open(route.config, route.target, { history: false })
    let output = ''
    try {
      const matched = await new Promise<boolean>(resolve => {
        const timeoutMs = Math.min(input.timeoutMs ?? (pattern ? 10_000 : 1_000), 300_000)
        const timer = setTimeout(() => resolve(false), timeoutMs)
        session.onOutput(data => {
          output += data.toString('utf8')
          if (pattern?.test(afterEcho(stripAnsi(output), stripAnsi(input.text)))) { clearTimeout(timer); resolve(true) }
        })
        session.onClose(() => { clearTimeout(timer); resolve(false) })
        session.send(input.text + eol)
      })
      this.lab.kernel.record(lease.holder, board, 'send', `${chip.die}: ${input.text.slice(0, 120)}`, true, pattern ? (matched ? '匹配' : '超时') : null, null, { title: '串口输入' })
      // `eol` names what was appended after the text (`none` for `--raw` and `--eol none`), so a line that did nothing
      // on a shell can be told from one that was never ended.
      return { output: afterEcho(stripAnsi(output), stripAnsi(input.text)), matched, eol: ending }
    } finally { session.close() }
  }
}

/**
 * What a console printed after echoing the line just sent. A console that echoes repeats the typed text (and the line
 * ending) before the command's answer; the echo starts at the first occurrence of `sent` and runs through the first
 * newline after it. A console that does not echo has no such line, and its output is all there is. A line sent with no
 * text (a bare Enter) has an empty echo — the newline the console echoes for it — and the answer starts on the next line.
 */
function afterEcho(output: string, sent: string): string {
  const at = sent ? output.indexOf(sent) : 0
  if (at < 0) return output
  const rest = output.slice(at + sent.length)
  const newline = rest.indexOf('\n')
  return newline < 0 ? rest : rest.slice(newline + 1)
}

const STAMP = /^\[(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\]/
/** A moment as a person writes one: a whole date and time, or a date alone (its whole day, on the side named). */
const DATED_BOUND = /^(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d)(?::(\d\d))?)?$/
/**
 * The moment `value` names, in milliseconds since the epoch, in this machine's own time zone: `2026-12-09 03:09:57`, or
 * `2026-12-09` for a whole day (`low` its first moment, `high` its last). What is not a moment is refused, never guessed.
 */
export function parseTime(value: string, what: string, edge: 'low' | 'high' = 'low'): number {
  const match = DATED_BOUND.exec(value.trim())
  if (!match) throw new BoardError('invalid', `${what} 要写成 YYYY-MM-DD HH:MM:SS 或 YYYY-MM-DD：${value}`)
  const [year, month, day, hour = '0', minute = '0', second = '0'] = match.slice(1)
  const parts = [Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)] as const
  const at = new Date(parts[0], parts[1], parts[2], parts[3], parts[4], parts[5])
  // A date that rolled over (`2026-02-31` becoming March) is a typo, not a moment.
  if (at.getFullYear() !== parts[0] || at.getMonth() !== parts[1] || at.getDate() !== parts[2] || at.getHours() !== parts[3] || at.getMinutes() !== parts[4] || at.getSeconds() !== parts[5]) {
    throw new BoardError('invalid', `${what} 不是真实的时间：${value}`)
  }
  // A date with no time is the whole day: from its first moment (low) to its last (high).
  const wholeDay = match[4] === undefined
  return at.getTime() + (wholeDay && edge === 'high' ? 86_399_999 : 0)
}
const stampPatterns = new Map<string, RegExp | null>()
/** A backend's own stamp pattern, when it is one core can use: a first group of the time, no lookbehind or capture tricks. */
function stampPattern(source: string): RegExp | null {
  if (!source || source.length > 400 || /\(\?<|\(\?P/.test(source)) return null
  const known = stampPatterns.get(source)
  if (known !== undefined) return known
  let made: RegExp | null = null
  try { made = new RegExp(source) } catch {}
  if (stampPatterns.size < 64) stampPatterns.set(source, made)
  return made
}
/** A stamp with the whole date and time (`2026-12-08 03:09:57`), or only the clock (`03:09:57`). */
const DATED = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/
/**
 * The moment a backend's line stamp names (its `ConsoleHello.stamp` first group, `2026-12-09 10:00:10` or the clock
 * alone `10:00:10`), in this machine's zone, in milliseconds since the epoch; null when it names none. A clock alone
 * has no date: it is taken as the day `at` falls on (today's, unless a caller says otherwise).
 */
export function stampedTime(stamp: string, at: number = Date.now()): number | null {
  if (DATED.test(stamp)) {
    const [y, m, d, hh, mm, ss] = stamp.split(/[- :]/).map(Number) as [number, number, number, number, number, number]
    const when = new Date(y, m - 1, d, hh, mm, ss)
    // A date that rolled over (`2026-02-31`) is not a moment: refuse it rather than guess the following month.
    if (when.getFullYear() !== y || when.getMonth() !== m - 1 || when.getDate() !== d || when.getHours() !== hh || when.getMinutes() !== mm || when.getSeconds() !== ss) return null
    return when.getTime()
  }
  const clock = /^(\d\d):(\d\d):(\d\d)$/.exec(stamp)
  if (!clock) return null
  const [hh, mm, ss] = [Number(clock[1]), Number(clock[2]), Number(clock[3])]
  if (hh > 23 || mm > 59 || ss > 59) return null
  const when = new Date(at)
  when.setHours(hh, mm, ss, 0)
  return when.getTime()
}
/** The read time of a line the backend stamped into its text, by its `ConsoleHello.stamp` pattern; null otherwise. */
export function stampTimeOf(line: string, stamp: string | null | undefined, at?: number): number | null {
  if (!stamp) return null
  const rx = stampPattern(stamp)
  const said = rx?.exec(line)?.[1]
  return said ? stampedTime(said, at) : null
}
const CLOCK = /^\d\d:\d\d:\d\d$/
/**
 * The time of day a range's bound names, whichever form it was written in: `2026-12-08 03:00:00` and `03:00:00` alike.
 * An absent bound is the whole day on that side (`00:00:00` / `99:99:99`), so it reads the same as a clock.
 */
const clockOf = (bound: string, edge: 'low' | 'high') =>
  CLOCK.test(bound) ? bound : DATED.test(bound) ? bound.slice(11, 19) : edge === 'low' ? '00:00:00' : '99:99:99'
/**
 * Whether a line whose stamp `said` (`2026-12-08 03:09:57`, or the clock alone `03:09:57`) falls in a range. A range
 * is written as a whole date and time or as a clock. A stamp that carries only a clock is compared on the time of day,
 * since that is all it has (the line's own day is the host's, and the log's day is the range's); a stamp with a date is
 * compared whole, unless the range itself was written as a clock.
 */
function withinRange(said: string, lo: string, hi: string): boolean {
  const byClock = CLOCK.test(lo) || CLOCK.test(hi)
  if (DATED.test(said) && !byClock) return lo <= said && said <= hi
  const saidClock = DATED.test(said) ? said.slice(11, 19) : said
  if (!CLOCK.test(saidClock)) return lo <= said && said <= hi
  return clockOf(lo, 'low') <= saidClock && saidClock <= clockOf(hi, 'high')
}
/** At most this many lines on either side of a window, and this many match numbers from one search. */
export const MAX_SPAN = 5000
export const MAX_HITS = 1_000_000
const span = (value: number | undefined) => Math.max(0, Math.min(Math.floor(Number(value) || 0), MAX_SPAN))

/**
 * Where a time range's lines are, from a search that asked for one hit instead of the lines: the range's first line
 * number as `base` and how many lines it holds as `total`, which is what a page draws its scrollbar by. An empty
 * range has no first line, so it has no `base`: saying 0 would read as a range that starts at line 0.
 */
export function inRange(found: LogRange): LogRange {
  const first = found.hits?.[0]
  return { lines: [], matched: found.matched, truncated: false, total: found.matched, ...(first === undefined ? {} : { base: first }), ...(found.origin !== undefined ? { origin: found.origin } : {}), hits: [], numbers: [], positions: [] }
}

/**
 * Read `lines` (numbered from `base`, named in positions by `epoch`) as a query asks: a window around `at`, or a search
 * (see `filterLog`), each line with its number and position.
 */
/** Lines read by index without copying them: an array, or a console's ring. */
export interface LogLines { length: number, at(index: number): string }

export function readLog(lines: LogLines | string[], base: number, epoch: string, query: LogQuery, stamp?: string, signal?: AbortSignal): LogRange {
  if (Array.isArray(lines)) { const list = lines; lines = { length: list.length, at: index => list[index]! } }
  const log = lines
  const total = lines.length
  const name = (index: number) => `b${epoch}:${base + index}`
  if (query.at == null) {
    // From a line on: the lines before it are not searched (a page following the log asks only for what is new).
    const skip = Math.max(0, Math.min(total, (query.fromLine ?? base) - base))
    const rest: LogLines = skip ? { length: total - skip, at: index => log.at(skip + index) } : log
    const boots = query.marks ? findBootLines(rest, base + skip, query.marks, query.maxMarks) : null
    if (boots && !query.grep) return { lines: [], matched: 0, truncated: false, total, base, positions: [], numbers: [], ...boots }
    const { indexes, ...found } = filterLog(rest, query, stamp, signal)
    if (found.hits) found.hits = found.hits.map(index => base + skip + index)
    return { ...found, total, base, positions: indexes.map(index => name(skip + index)), numbers: indexes.map(index => base + skip + index), ...boots }
  }
  // Where `at` is: a number, a position of this buffer, or either end. A line gone (or a position from another
  // buffer) is the nearest one kept.
  let index: number | null, snapped = false
  const at = query.at
  const own = new RegExp(`^b${epoch}:(\\d+)$`).exec(at)
  const numbered = /^line:(\d+)$/.exec(at) ?? own
  if (at === 'start') index = null
  else if (at === 'end') index = null
  else if (numbered) index = Number(numbered[1]) - base
  else { index = total - 1; snapped = true }
  if (index !== null && (index < 0 || index >= total)) { snapped = true; index = Math.max(0, Math.min(index, total - 1)) }
  const before = query.before ?? 0, after = query.after ?? 0
  let from: number, to: number
  if (at === 'start') { from = 0; to = Math.min(total, after) }
  else if (at === 'end') { from = Math.max(0, total - before); to = total }
  else if (total === 0) { from = 0; to = 0 }
  else { from = Math.max(0, index! - before); to = Math.min(total, index! + after + 1) }
  const indexes = Array.from({ length: to - from }, (_, i) => from + i)
  return {
    lines: Array.from({ length: to - from }, (_, i) => log.at(from + i)), matched: to - from, truncated: false, total, base,
    positions: indexes.map(name), numbers: indexes.map(i => base + i),
    at: index === null || total === 0 ? null : name(index), moreBefore: from > 0, moreAfter: to < total, snapped,
  }
}

/**
 * Lines stamped within the range (unstamped ones go with the line before), matching the search, capped; with `hits`,
 * the indexes of every match (at most `maxHits`) instead of the lines. `indexes` says where each line kept is in `lines`.
 */
export function filterLog(lines: LogLines | string[], query: LogQuery, stamp?: string, signal?: AbortSignal): LogRange & { indexes: number[] } {
  if (Array.isArray(lines)) { const list = lines; lines = { length: list.length, at: index => list[index]! } }
  const log = lines
  const lo = (query.since ?? '').slice(0, 19), hi = (query.until ?? '9999').slice(0, 19)
  const needle = query.grep && !query.regex ? query.grep.toLowerCase() : null
  const rx = query.grep && query.regex ? new RegExp(query.grep) : null
  const limit = query.limit ?? 20000, maxHits = query.maxHits ?? MAX_HITS
  let inside = !lo
  const found: number[] = []
  let matched = 0
  // A backend that reports how it stamps a line says where its time is; one that does not keeps the common form.
  const pattern = stamp ? stampPattern(stamp) : null
  for (let index = 0; index < lines.length; index++) {
    if (signal?.aborted && (index & 0x3ff) === 0) throw new BoardError('cancelled', '已取消')
    const line = log.at(index)
    const said = (pattern ?? STAMP).exec(line)?.[1] ?? (pattern ? STAMP.exec(line)?.[1] : undefined)
    if (said) inside = withinRange(said, lo, hi)
    if (!inside || (needle && !line.toLowerCase().includes(needle)) || (rx && !rx.test(line))) continue
    matched++
    if (query.hits ? found.length < maxHits : true) found.push(index)
  }
  if (query.hits) return { lines: [], matched, truncated: false, hits: found, hitsTruncated: matched > found.length, indexes: [] }
  const indexes = found.length <= limit ? found : query.first ? found.slice(0, limit) : found.slice(-limit)
  return { lines: indexes.map(index => log.at(index)), matched, truncated: matched > indexes.length, indexes }
}
