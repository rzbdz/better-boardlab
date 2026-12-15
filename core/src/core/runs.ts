/**
 * The runs boardd does to boards (`Kernel.doing`), kept in its database from start to end: a client that lost its
 * connection follows one by its id, a board shows how its last one ended, and a boardd that starts again finds those a
 * previous boardd left running.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { DatabaseSync } from 'node:sqlite'
import type { Run, RunLog, RunLogLine, RunStatus } from '../shared/types.ts'

/** The ids a client may choose for a run it starts (`x-boards-run`); any other is replaced by one boardd makes. */
export const RUN_ID = /^[A-Za-z0-9_-]{8,64}$/

/**
 * The run id a request asked for: the first run `Kernel.doing` starts while handling it takes the id (and clears it,
 * so a second run in the same request gets one of its own).
 */
export const requestedRun = new AsyncLocalStorage<{ id: string | null }>()

/** Handle a request under the run id its client chose; one that is not a valid id is ignored (boardd makes its own). */
export function withRunId<T>(id: string | null | undefined, handle: () => T): T {
  return id && RUN_ID.test(id) ? requestedRun.run({ id }, handle) : handle()
}

/** How many ended runs each board keeps. */
const KEPT = 10
/** A run's progress line is written at most this often (the latest one is written when it ends). */
const LINE_MS = 2000
/** What one run's complete log may hold before its oldest lines go. */
export const MAX_LOG_BYTES = 4 * 1024 * 1024
/** How much all run logs together keep when `logs.maxBytes` does not say: the oldest runs' logs go first. */
export const MAX_LOG_TOTAL = 64 * 1024 * 1024
/** A run's log is kept this long after it ended (the same week a console log keeps, like serial-mux's default). */
export const LOG_KEEP_MS = 7 * 86_400_000
/** The longest single log line kept (a long line is cut, it is a progress/output line, not a file). */
export const LOG_LINE_MAX = 16 * 1024

/** A boardd running a run writes down that it still does this often (`Kernel` beats while it runs any). */
export const BEAT_MS = 15_000
/** A run whose boardd has not said so for this long is taken to have lost it (its process hung, or its pid was reused). */
export const STALE_MS = 6 * BEAT_MS

/** A run as kept, with what boardd needs to follow it again: the backend's handle, the process that ran it and when it last said it still does. */
export interface RunRow extends Run { handle: string | null, cancellable: boolean, boot: string, pid: number, beat: string | null }

/** Whether process `pid` is there (EPERM: there, another user's); this process's own pid counts as gone (a boardd before it). */
export function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false
  try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' }
}

export class RunStore {
  private readonly written = new Map<string, number>()
  /** The next seq and bytes held, per run that logged in this process. */
  private readonly logSeq = new Map<string, number>()
  private readonly logBytes = new Map<string, number>()
  private prunedAt = 0
  constructor(private readonly db: DatabaseSync, private readonly now: () => number, private readonly totalQuota: () => number = () => MAX_LOG_TOTAL) {}

  private iso() { return new Date(this.now()).toISOString() }

  /** Append one line to a run's complete log; past the run's bound its oldest lines go, past the quota the oldest runs' logs go. */
  log(id: string, source: string | null, text: string) {
    const line = text.length > LOG_LINE_MAX ? `${text.slice(0, LOG_LINE_MAX)} …` : text
    const at = this.iso()
    let seq = this.logSeq.get(id) ?? 0
    let held = this.logBytes.get(id) ?? 0
    if (!seq) {
      const row = this.db.prepare('SELECT MAX(seq) AS seq, COALESCE(SUM(LENGTH(text)), 0) AS bytes FROM run_logs WHERE run=?').get(id)
      seq = Number(row?.seq ?? 0); held = Number(row?.bytes ?? 0)
    }
    this.db.prepare('INSERT INTO run_logs(run, seq, at, source, text) VALUES(?,?,?,?,?)').run(id, seq + 1, at, source, line)
    this.logSeq.set(id, seq + 1)
    const size = Buffer.byteLength(line)
    held += size
    // The run's own bound: drop its oldest lines until it fits.
    let cut = false
    while (held > MAX_LOG_BYTES) {
      const old = this.db.prepare('SELECT seq FROM run_logs WHERE run=? ORDER BY seq LIMIT 1').get(id)
      if (!old) break
      const row = this.db.prepare('SELECT text FROM run_logs WHERE run=? AND seq=?').get(id, old.seq)
      held -= row ? Buffer.byteLength(String(row.text)) : 0
      this.db.prepare('DELETE FROM run_logs WHERE run=? AND seq=?').run(id, old.seq)
      cut = true
    }
    if (cut) this.db.prepare('UPDATE runs SET log_truncated=1 WHERE id=?').run(id)
    this.logBytes.set(id, Math.max(0, held))
    // The global quota (and the age policy), checked every so often: the oldest runs' logs go first.
    const now = this.now()
    if (now - this.prunedAt > 5000) {
      this.prunedAt = now
      this.trimLogs()
    }
  }

  /** Keep all run logs within the quota and the age policy: the oldest runs' logs go first, marked truncated on their run. */
  trimLogs() {
    this.db.prepare("DELETE FROM run_logs WHERE run IN (SELECT id FROM runs WHERE status != 'running' AND ended_at IS NOT NULL AND ended_at < ?)").run(new Date(this.now() - LOG_KEEP_MS).toISOString())
    this.db.prepare('UPDATE runs SET log_truncated=1 WHERE log_truncated=0 AND id IN (SELECT run FROM run_logs) AND NOT EXISTS (SELECT 1 FROM run_logs l WHERE l.run=runs.id AND l.seq=1)')
    const quota = Math.max(0, this.totalQuota())
    let total = Number(this.db.prepare('SELECT COALESCE(SUM(LENGTH(text)), 0) AS n FROM run_logs').get()?.n ?? 0)
    if (total <= quota) return
    const runs = this.db.prepare(`SELECT l.run AS run, MAX(r.since) AS since, SUM(LENGTH(l.text)) AS bytes FROM run_logs l JOIN runs r ON r.id=l.run GROUP BY l.run ORDER BY since ASC`).all()
    const drop: string[] = []
    for (const row of runs) {
      if (total <= quota) break
      total -= Number(row.bytes ?? 0)
      drop.push(String(row.run))
    }
    const del = this.db.prepare('DELETE FROM run_logs WHERE run=?')
    const cut = this.db.prepare('UPDATE runs SET log_truncated=1 WHERE id=?')
    for (const run of drop) { del.run(run); cut.run(run); this.logSeq.delete(run); this.logBytes.delete(run) }
    // A run's own bound may have cut its first line before its quota trim: tell a reader its start is gone.
    this.db.prepare('UPDATE runs SET log_truncated=1 WHERE log_truncated=0 AND id IN (SELECT l.run FROM run_logs l WHERE l.seq > 1)').run()
  }

  /** A run's complete log after `since` (seq > since), its status and whether earlier lines are gone. */
  logOf(id: string, since = 0): RunLog | null {
    const row = this.db.prepare('SELECT status, log_truncated FROM runs WHERE id=?').get(id)
    if (!row) return null
    const lines = this.db.prepare('SELECT seq, at, source, text FROM run_logs WHERE run=? AND seq>? ORDER BY seq').all(id, since)
      .map(item => ({ seq: Number(item.seq), at: String(item.at), source: item.source === null || item.source === undefined ? null : String(item.source), text: String(item.text) } as RunLogLine))
    const last = lines.at(-1)?.seq ?? since
    const truncated = Number(row.log_truncated ?? 0) === 1 || (since === 0 && Number(this.db.prepare('SELECT MIN(seq) AS m FROM run_logs WHERE run=?').get(id)?.m ?? 1) > 1)
    return { id, status: String(row.status) as RunStatus, lines, truncated, next: last }
  }

  /** Write a run down as started; false when the id is already written (another run, or one boardd kept: never reused). */
  start(run: { id: string, boards: string[], kind: string, label: string, by: string, since: string, cancellable: boolean, boot: string, pid: number }): boolean {
    const inserted = Number(this.db.prepare('INSERT OR IGNORE INTO runs(id, kind, label, holder, since, cancellable, status, boot, pid, beat) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(run.id, run.kind, run.label, run.by, run.since, run.cancellable ? 1 : 0, 'running', run.boot, run.pid, this.iso()).changes) === 1
    if (!inserted) return false
    const board = this.db.prepare('INSERT OR IGNORE INTO run_boards(run, board) VALUES(?,?)')
    for (const name of run.boards) board.run(run.id, name)
    return true
  }

  /** Take over a run a gone boardd (`from`) left running; false when another process took it first. */
  take(id: string, from: string, boot: string, pid: number): boolean {
    return Number(this.db.prepare("UPDATE runs SET boot=?, pid=?, beat=? WHERE id=? AND boot=? AND status='running'").run(boot, pid, this.iso(), id, from).changes) === 1
  }

  /** Say that boardd `boot` still runs its runs. */
  beat(boot: string) { this.db.prepare("UPDATE runs SET beat=? WHERE boot=? AND status='running'").run(this.iso(), boot) }

  /**
   * Whether the boardd that runs `row` still does: its process is there and it said so lately. A row from a boardd
   * that never says (an older one) goes by its process alone.
   */
  live(row: RunRow, isAlive: (pid: number) => boolean): boolean {
    if (!isAlive(row.pid)) return false
    return row.beat === null || this.now() - Date.parse(row.beat) < STALE_MS
  }

  /**
   * The boards runs of another live boardd hold (a worker being replaced finishing its own): the same boards are busy
   * here too, so nothing starts on them, and their backend leases are kept, until those runs end.
   */
  elsewhere(boot: string, isAlive: (pid: number) => boolean): Map<string, RunRow> {
    const held = new Map<string, RunRow>()
    for (const row of this.leftover(boot)) if (this.live(row, isAlive)) for (const board of row.boards) held.set(board, row)
    return held
  }

  line(id: string, text: string) {
    const at = this.now()
    if (at - (this.written.get(id) ?? 0) < LINE_MS) return
    this.written.set(id, at)
    this.db.prepare('UPDATE runs SET line=? WHERE id=?').run(text, id)
  }

  handle(id: string, handle: string) { this.db.prepare('UPDATE runs SET handle=? WHERE id=?').run(handle, id) }

  end(id: string, status: Exclude<RunStatus, 'running'>, message: string | null, line: string | null) {
    this.written.delete(id)
    this.db.prepare('UPDATE runs SET status=?, message=?, line=COALESCE(?, line), ended_at=? WHERE id=?').run(status, message, line, this.iso(), id)
    // Each board keeps its last few runs.
    for (const board of this.boardsOf(id)) {
      this.db.prepare(`DELETE FROM runs WHERE status != 'running' AND id IN (
        SELECT r.id FROM run_boards b JOIN runs r ON r.id = b.run WHERE b.board = ? ORDER BY r.since DESC, r.rowid DESC LIMIT -1 OFFSET ?)`).run(board, KEPT)
    }
  }

  get(id: string): RunRow | null {
    const row = this.db.prepare('SELECT * FROM runs WHERE id=?').get(id)
    return row ? this.toRow(row) : null
  }

  /** Each board's current or last run. */
  latest(): Map<string, Run> {
    const rows = this.db.prepare(`SELECT * FROM (
      SELECT b.board AS board, r.*, ROW_NUMBER() OVER (PARTITION BY b.board ORDER BY r.since DESC, r.rowid DESC) AS n
      FROM run_boards b JOIN runs r ON r.id = b.run) WHERE n = 1`).all()
    const boards = new Map<string, string[]>()
    const ids = rows.map(row => String(row.id))
    for (const row of ids.length ? this.db.prepare(`SELECT run, board FROM run_boards WHERE run IN (${ids.map(() => '?').join(',')})`).all(...ids) : []) {
      const list = boards.get(String(row.run)) ?? []
      list.push(String(row.board)); boards.set(String(row.run), list)
    }
    return new Map(rows.map(row => [String(row.board), toRun(row, boards.get(String(row.id)) ?? [])]))
  }

  /** Runs still marked running by a boardd other than `boot`. */
  leftover(boot: string): RunRow[] {
    return this.db.prepare("SELECT * FROM runs WHERE status='running' AND boot != ? ORDER BY since").all(boot).map(row => this.toRow(row))
  }

  /** A board renamed keeps its runs. */
  rename(from: string, to: string) { this.db.prepare('UPDATE run_boards SET board=? WHERE board=?').run(to, from) }

  private boardsOf(id: string): string[] {
    return this.db.prepare('SELECT board FROM run_boards WHERE run=? ORDER BY board').all(id).map(row => String(row.board))
  }

  private toRow(row: Record<string, unknown>): RunRow {
    return { ...toRun(row, this.boardsOf(String(row.id))), handle: row.handle === null ? null : String(row.handle), cancellable: !!row.cancellable, boot: String(row.boot), pid: Number(row.pid), beat: row.beat === null || row.beat === undefined ? null : String(row.beat) }
  }
}

function toRun(row: Record<string, unknown>, boards: string[]): Run {
  const text = (value: unknown) => value === null || value === undefined ? null : String(value)
  return {
    id: String(row.id), boards, kind: String(row.kind), label: String(row.label), by: String(row.holder), since: String(row.since),
    line: text(row.line), status: String(row.status) as RunStatus, message: text(row.message), endedAt: text(row.ended_at),
  }
}
