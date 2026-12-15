/**
 * Per-boot records: every boot found in a board's log (from the boot marks, grouped the way the console's rail groups
 * them), named `YYYY-MM-DD_HH-MM-SS-<lock>-<bootinfo>` after who held the lock, what they said they were doing
 * (`Lock.purpose`) and what boardd did to start it (a reset, a download mode, an SDK boot or a flash).
 *
 * Boardd records what it did (`trigger`, from the relay and download) in its database; the lines that open a boot come
 * from the log's boot marks. A boot nobody recorded (a reset button pressed by hand, an external reset) still has a
 * record, with `lock` and `cause` null. A module that knows more about a boot (a backend's SDK, method, variant) adds
 * fields through the extension point `addProvider`, called with the boot and its cause; the result goes in `extra`.
 * The core and the generic frontends never interpret `extra`'s fields.
 */
import type { BootCause, BootLine, BootLock, BootRecord } from '../shared/types.ts'
import type { BootMark } from './boot-marks.ts'
import type { LogQuery } from './backend.ts'
import type { BoardLab } from './lab.ts'

/** What a provider is told about one boot; it returns extra description fields (or null). */
export interface BootInfoInput {
  board: string
  die?: string
  at: string
  line: number
  position?: string | null
  marks: BootLine[]
  lock: BootLock | null
  cause: BootCause | null
}
export type BootInfoProvider = (boot: BootInfoInput) => Record<string, unknown> | null | undefined | Promise<Record<string, unknown> | null | undefined>

interface TriggerRow {
  id: number
  at: string
  atMs: number
  stamp: string
  board: string
  holder: string
  purpose: string
  kind: string
  title: string
  detail: string | null
  fields: Record<string, unknown> | null
}

const TABLE = `
  CREATE TABLE IF NOT EXISTS boot_triggers (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, at_ms INTEGER NOT NULL, stamp TEXT NOT NULL,
    board TEXT NOT NULL, holder TEXT NOT NULL, purpose TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, detail TEXT,
    fields TEXT
  );
  CREATE INDEX IF NOT EXISTS boot_trigger_board ON boot_triggers(board, at_ms);
  CREATE TABLE IF NOT EXISTS boot_records (
    id TEXT PRIMARY KEY, board TEXT NOT NULL, die TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, at TEXT NOT NULL,
    line INTEGER NOT NULL, position TEXT, data TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS boot_record_board ON boot_records(board, die, at);
`
/** Triggers kept per board: older ones belong to logs no longer kept. */
const TRIGGER_KEEP = 2000
/** How far apart a boot line and the operation that caused it may be (a boot's first line may come after the reset). */
const MATCH_BEFORE_MS = 10 * 60_000
const MATCH_AFTER_MS = 5_000
const STAMP = /^\[(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\]/

const pad = (n: number) => String(n).padStart(2, '0')
/** A time as a boot name writes it: `YYYY-MM-DD_HH-MM-SS` (local time). */
export function bootStamp(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
}
/** The time a log stamp names (`YYYY-MM-DD HH:MM:SS`, local time), in milliseconds; null when it is not one. */
export function parseStamp(text: string): number | null {
  const match = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(text)
  if (!match) return null
  const [, year, month, day, hour, minute, second] = match
  const at = new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second))
  return Number.isNaN(at.getTime()) ? null : at.getTime()
}
/** A name part safe in a file name: letters (any script), digits, `_.-`, at most 40 characters. */
export function slug(value: string): string {
  return [...(value.trim().toLowerCase().replace(/[^\p{L}\p{N}_.-]+/gu, '-').replace(/^-+|-+$/g, ''))].slice(0, 40).join('').replace(/-+$/g, '')
}
/** The holder's name without its kind: `user:alice` → `alice`, `claude:abc` → `claude-abc`. */
function lockName(holder: string): string {
  const bare = holder.replace(/^user:/, '')
  return slug(bare) || 'unknown'
}
/**
 * A boot's name: `YYYY-MM-DD_HH-MM-SS-<lock>-<bootinfo>`. `bootinfo` says what started the boot (and what the lock
 * holder said they were doing), or `manual` for a boot nobody recorded; `lock` is `unknown` without a holder.
 */
export function bootName(at: string, lock: BootLock | null, cause: BootCause | null, extra?: Record<string, unknown>): string {
  const when = at ? bootStamp(new Date(parseStamp(at) ?? (Date.parse(at) || 0))) : 'unknown'
  const who = lock ? lockName(lock.holder) : 'unknown'
  const parts: string[] = []
  if (cause) {
    const sdk = typeof extra?.sdk === 'string' && extra.sdk ? slug(extra.sdk) : ''
    const method = typeof extra?.method === 'string' && extra.method ? slug(extra.method) : ''
    if (sdk) parts.push(`sdk-${sdk}${method ? `-${method}` : ''}`)
    else if (cause.kind === 'reset') parts.push('reset')
    else if (cause.kind === 'download') parts.push('download')
    else if (cause.kind === 'flash') parts.push('flash')
    else if (cause.kind === 'boot' || cause.kind === 'stage') parts.push('boot')
    else parts.push(slug(cause.kind) || 'boot')
  }
  if (lock?.purpose) { const purpose = slug(lock.purpose); if (purpose) parts.push(purpose) }
  if (!parts.length) parts.push('manual')
  return `${when}-${who}-${parts.join('-')}`
}

function safeFields(text: string): Record<string, unknown> | null {
  try { const value = JSON.parse(text); return value && typeof value === 'object' ? value as Record<string, unknown> : null } catch { return null }
}

export class Boots {
  private readonly providers: BootInfoProvider[] = []

  constructor(private readonly lab: BoardLab) {
    this.lab.kernel.schema(TABLE)
  }

  /** Add a provider of extra boot description fields; returns the way to take it back. */
  addProvider(provider: BootInfoProvider): () => void {
    this.providers.push(provider)
    const drop = () => { const at = this.providers.indexOf(provider); if (at >= 0) this.providers.splice(at, 1) }
    this.lab.track(drop)
    return drop
  }
  removeProvider(provider: BootInfoProvider): void { const at = this.providers.indexOf(provider); if (at >= 0) this.providers.splice(at, 1) }

  /**
   * Record that boardd started a boot on `board`: who held the lock (`holder`), what they said they were doing
   * (`purpose`), and what was done (`kind`, `title`, `detail`). Called by the relay and the download.
   */
  trigger(board: string, lease: { holder: string, purpose: string } | null, action: { kind: string, title: string, detail?: string | null, fields?: Record<string, unknown> | null }): void {
    const now = this.lab.kernel.now()
    const date = new Date(now)
    const at = date.toISOString()
    const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    const db = this.lab.kernel.db
    const fields = action.fields && Object.keys(action.fields).length ? JSON.stringify(action.fields) : null
    db.prepare('INSERT INTO boot_triggers(at, at_ms, stamp, board, holder, purpose, kind, title, detail, fields) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(at, now, stamp, board, lease?.holder ?? '', lease?.purpose ?? '', action.kind, action.title, action.detail ?? null, fields)
    db.prepare('DELETE FROM boot_triggers WHERE board=? AND id NOT IN (SELECT id FROM boot_triggers WHERE board=? ORDER BY id DESC LIMIT ?)').run(board, board, TRIGGER_KEEP)
  }

  private triggers(board: string): TriggerRow[] {
    return (this.lab.kernel.db.prepare('SELECT * FROM boot_triggers WHERE board=? ORDER BY at_ms, id').all(board) as unknown as Array<Record<string, unknown>>).map(row => ({
      id: Number(row.id), at: String(row.at), atMs: Number(row.at_ms), stamp: String(row.stamp), board: String(row.board),
      holder: String(row.holder ?? ''), purpose: String(row.purpose ?? ''), kind: String(row.kind), title: String(row.title), detail: row.detail == null ? null : String(row.detail),
      fields: row.fields ? safeFields(String(row.fields)) : null,
    }))
  }

  /**
   * The boots of a board's log (newest first), optionally only those whose first line falls in `[since, until]` (log
   * stamps, `YYYY-MM-DD HH:MM:SS` or a date). Each boot is named, matched to the operation that caused it, and given
   * whatever the providers add. Records seen are kept in the database, so a boot stays listed after its lines are purged.
   */
  async list(board: string, die?: string, options: { since?: string | null, until?: string | null, limit?: number } = {}): Promise<BootRecord[]> {
    const chip = this.lab.boards.chip(board, die)
    const marks = await this.lab.consoles.bootMarks(board, chip.die)
    const query: LogQuery = { marks, maxMarks: 100_000 }
    const found = await this.lab.logs.marks(board, chip.die, query)
    const lines = found.marks ?? []
    const boots = groupBootLines(lines, marks)
    const stampRx = this.stampPattern(found.stamp)
    // What boardd itself recorded when a boot started: its trigger table, and (for boots from before that table had
    // the entry, or for bootd started elsewhere) the operations and leases it kept all along.
    const triggers = this.triggers(board)
    const historical = triggers.length ? [] : this.historical(board)
    const candidates = triggers.length ? triggers : historical
    const used = new Set<number>()
    const stamps = boots.map(stages => {
      const stamp = (stampRx ?? STAMP).exec(stages[0]!.text)?.[1] ?? STAMP.exec(stages[0]!.text)?.[1] ?? ''
      return { stamp, bootMs: parseStamp(stamp) }
    })
    const previous = stamps.map(item => item.bootMs ?? NaN)
    const records: BootRecord[] = []
    const now = this.lab.kernel.iso()
    const db = this.lab.kernel.db
    for (let index = 0; index < boots.length; index++) {
      const stages = boots[index]!
      const first = stages[0]!
      const { stamp, bootMs } = stamps[index]!
      let trigger: TriggerRow | null = null
      if (bootMs !== null) {
        const prevMs = index > 0 ? previous[index - 1]! : NaN
        const lo = Math.max(Number.isFinite(prevMs) ? prevMs : bootMs - MATCH_BEFORE_MS, bootMs - MATCH_BEFORE_MS)
        const hi = bootMs + MATCH_AFTER_MS
        for (const item of candidates) {
          if (used.has(item.id) || item.atMs < lo || item.atMs > hi) continue
          if (!trigger || item.atMs > trigger.atMs) trigger = item
        }
        if (trigger) used.add(trigger.id)
      }
      const lock: BootLock | null = trigger && trigger.holder ? { holder: trigger.holder, purpose: trigger.purpose } : null
      const cause: BootCause | null = trigger ? { kind: trigger.kind, title: trigger.title, detail: trigger.detail, by: trigger.holder || 'boardd', at: trigger.at } : null
      const position = first.position ?? null
      const id = `${board}\0${chip.die}\0${position ?? `${stamp}\0${first.line}`}`
      // What boardd itself knows of the boot (the SDK and method it started) and what providers add (backend/site
      // fields). The core only uses `sdk`/`method` to name the boot; `extra` is never interpreted by core or pages.
      const extra: Record<string, unknown> = { ...(trigger?.fields ?? {}) }
      for (const provider of [...this.providers]) {
        try {
          const added = await provider({ board, die: chip.die, at: stamp, line: first.line, position, marks: stages, lock, cause, causeFields: trigger?.fields ?? {} } as never)
          if (added && typeof added === 'object') Object.assign(extra, added)
        } catch { /* a provider that fails adds nothing; the record still is */ }
      }
      const record: BootRecord = {
        id, board, die: chip.die, name: bootName(stamp, lock, cause, extra), at: stamp, line: first.line,
        position, marks: stages, lock, cause, ...(Object.keys(extra).length ? { extra } : {}),
      }
      records.push(record)
      const stored: BootRecord = { ...record, die: undefined }
      db.prepare(`INSERT INTO boot_records(id, board, die, name, at, line, position, data, updated_at) VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, line=excluded.line, position=excluded.position, data=excluded.data, updated_at=excluded.updated_at`)
        .run(record.id, board, chip.die, record.name, record.at, record.line, position, JSON.stringify(stored), now)
    }
    let list = records
    const since = (options.since ?? '').slice(0, 19)
    const until = (options.until ?? '9999').slice(0, 19)
    if (since || options.until) list = list.filter(record => (!since || record.at >= since) && (!options.until || record.at <= until))
    list.sort((a, b) => b.at.localeCompare(a.at) || b.line - a.line)
    const limit = Math.max(1, Math.min(options.limit ?? 2000, 10_000))
    return list.slice(0, limit)
  }

  /**
   * Operations from the action log and the leases (who held the lock, what they were doing, when) as candidate
   * triggers for boots whose own trigger was never recorded (boardd before per-boot triggers, a boot started from a
   * host's own CLI): the successful reset, download, boot and flash actions, and the lease covering each action's
   * start. Only read when a board has no trigger rows at all, so a board that runs newer boardd does not pay for it.
   */
  private historical(board: string): TriggerRow[] {
    const db = this.lab.kernel.db
    let actions: Array<Record<string, unknown>> = []
    try {
      actions = db.prepare(`SELECT * FROM actions WHERE board=? AND ok=1 AND kind IN ('reset','download','boot','flash','stage') ORDER BY id DESC LIMIT 400`).all(board) as unknown as Array<Record<string, unknown>>
    } catch { return [] }
    let leases: Array<Record<string, unknown>> = []
    try {
      leases = db.prepare('SELECT * FROM leases WHERE board=? ORDER BY started_at DESC LIMIT 400').all(board) as unknown as Array<Record<string, unknown>>
    } catch { /* older databases: no leases table */ }
    const leaseSpans = leases.map(row => ({
      board: String(row.board ?? ''), holder: String(row.holder ?? ''), purpose: String(row.purpose ?? ''),
      from: Date.parse(String(row.started_at ?? '')) || 0, to: row.ended_at ? (Date.parse(String(row.ended_at ?? '')) || 0) : Infinity,
    }))
    const out: TriggerRow[] = []
    for (const row of actions) {
      const atMs = Date.parse(String(row.at ?? '')) || 0
      const kind = String(row.kind ?? ''), detail = row.detail == null ? null : String(row.detail)
      const actor = String(row.actor ?? '')
      // A reset or download action was taken by someone holding the lock (or by a person stepping in without one):
      // the covering lease is the lock, when there is one.
      const lease = leaseSpans.find(item => item.from <= atMs && atMs <= item.to && item.board === board)
      const holder = lease?.holder || (actor.startsWith('human:') ? actor : '')
      const purpose = lease?.purpose ?? ''
      let fields: Record<string, unknown> | null = null
      if (kind === 'boot' && detail) {
        const words = detail.trim().split(/\s+/)
        if (words[0] && words[0] !== 'die0:' && words[0] !== 'die1:') fields = { sdk: words[0], ...(words[1] && /^(load|download)$/.test(words[1]) ? { method: words[1] } : {}) }
        else if (detail.includes(': ')) {
          const rest = detail.slice(detail.indexOf(': ') + 2).trim()
          if (rest && !rest.includes(' ')) fields = { sdk: rest }
        }
      }
      const title = row.title == null ? '' : String(row.title)
      out.push({ id: -1 - out.length, at: String(row.at ?? ''), atMs, stamp: '', board, holder, purpose, kind,
        title: title || (kind === 'reset' ? '复位' : kind === 'download' ? '进入下载模式' : kind === 'boot' ? '内存启动' : kind === 'flash' ? '刷机包' : '加载镜像'), detail, fields })
    }
    out.sort((a, b) => a.atMs - b.atMs || a.id - b.id)
    return out
  }

  private stampPattern(source: string | null | undefined): RegExp | null {
    if (!source || source.length > 400 || /\(\?<|\(\?P/.test(source)) return null
    try { return new RegExp(source) } catch { return null }
  }

  /** All records kept for a board (die), newest first, from the database (history of purged lines included). */
  stored(board: string, die?: string, options: { limit?: number } = {}): BootRecord[] {
    const rows = this.lab.kernel.db.prepare(`SELECT * FROM boot_records WHERE board=?${die ? ' AND die=?' : ''} ORDER BY at DESC, line DESC LIMIT ?`)
      .all(...(die ? [board, die] : [board]), Math.max(1, Math.min(options.limit ?? 2000, 10_000))) as unknown as Array<Record<string, unknown>>
    return rows.flatMap(row => {
      try {
        const data = JSON.parse(String(row.data)) as BootRecord
        return [{ ...data, board, ...(die ? { die } : {}), line: Number(row.line), position: row.position == null ? null : String(row.position), name: String(row.name) }]
      } catch { return [] }
    })
  }
}

/**
 * Group boot lines (in line order) into boots: a stage no later than the one before it starts a new boot (a reset).
 * The same rule the console's rail groups them by (`src/ui/boots.ts`), kept here for records.
 */
export function groupBootLines(lines: readonly BootLine[], marks: readonly BootMark[]): BootRecord['marks'][] {
  const stage = new Map(marks.map(mark => [mark.id, mark.stage]))
  const boots: BootLine[][] = []
  let last = Infinity
  for (const found of lines) {
    const at = stage.get(found.id) ?? 0
    if (!boots.length || at <= last) boots.push([])
    boots.at(-1)!.push(found)
    last = at
  }
  return boots
}

/** The log query boot records read: the service's marks cache when the lab has one. */
export async function bootLogMarks(lab: BoardLab, board: string, die: string | undefined, query: LogQuery) {
  return lab.logs.marks(board, die, query)
  return lab.consoles.logs(board, die, query)
}

