/**
 * Persistent storage for log chunks in the browser: an IndexedDB database `boardlab-logs`, one object store `chunks`
 * keyed by `<logKey>\0<origin>\0<chunk>` holding `{ key, logKey, origin, page, base, total, at, lines }`. The store is
 * a pure cache of what boardd answered for one log generation (`origin`), bounded by entry count and age (the oldest
 * entries are dropped when it grows past its budget), so a log read once renders at once on the next visit and costs no
 * request.
 *
 * The interface (`ChunkStorage`) has an in-memory implementation for tests and for a browser with no IndexedDB (private
 * mode, an old engine): the log view works the same with either, only reading from the network when a chunk is absent.
 *
 * Reading and writing never block the page's first frame: the view calls `get` while drawing what it has in memory, and
 * the value that arrives fills the chunk in.
 */
import type { LogLine } from './logview.ts'

/** One stored chunk of a log generation. */
export interface StoredChunk {
  base: number
  total: number
  origin: string
  lines: LogLine[]
}

/** What the browser remembers about a log beside its lines: its shape, its boot lines and boot records, the range
 *  it was last shown with. Opaque to the store (`unknown` JSON): the cache layer (`logcache.ts`) owns the shape. */
export interface ChunkStorage {
  get(logKey: string, origin: string, page: number): Promise<StoredChunk | null>
  put(logKey: string, origin: string, page: number, chunk: StoredChunk): Promise<void>
  /** Drop everything stored for a log except the given generation (`origin`), e.g. after the log was purged. */
  keep(logKey: string, origin: string): Promise<void>
  /** A small named value kept for a log (`meta`, `boots`, `records`, `view`), or null when there is none. */
  getMeta?(logKey: string, name: string): Promise<unknown>
  putMeta?(logKey: string, name: string, value: unknown): Promise<void>
  /** Several chunks written in one transaction (a batch read of the backend). */
  putMany?(logKey: string, origin: string, chunks: Array<{ page: number, chunk: StoredChunk }>): Promise<void>
  clear(): Promise<void>
}

const DB_NAME = 'boardlab-logs'
const STORE = 'chunks'
const META_STORE = 'meta'
/** Entries kept at most: about 400 MB of typical lines, trimmed oldest first past this. */
export const MAX_ENTRIES = 4000
/** Days after which a stored chunk is dropped when the store is opened. */
export const KEEP_DAYS = 7

interface Row {
  key: string
  logKey: string
  origin: string
  page: number
  base: number
  total: number
  at: number
  lines: LogLine[]
}

const rowKey = (logKey: string, origin: string, page: number) => `${logKey}\0${origin}\0${page}`

/** The store in memory: for tests, and as a fallback where IndexedDB is absent or refuses. */
export class MemoryChunkStorage implements ChunkStorage {
  private readonly rows = new Map<string, Row>()
  private readonly limit: number
  private tick = 0
  constructor(limit = MAX_ENTRIES) { this.limit = limit }
  async get(logKey: string, origin: string, page: number): Promise<StoredChunk | null> {
    const row = this.rows.get(rowKey(logKey, origin, page))
    if (!row) return null
    return { base: row.base, total: row.total, origin: row.origin, lines: row.lines }
  }
  async put(logKey: string, origin: string, page: number, chunk: StoredChunk): Promise<void> {
    const key = rowKey(logKey, origin, page)
    this.rows.delete(key)
    this.rows.set(key, { key, logKey, origin, page, base: chunk.base, total: chunk.total, at: ++this.tick, lines: chunk.lines })
    while (this.rows.size > this.limit) {
      const oldest = this.rows.keys().next().value
      if (oldest === undefined) break
      this.rows.delete(oldest)
    }
  }
  async keep(logKey: string, origin: string): Promise<void> {
    for (const [key, row] of [...this.rows]) if (row.logKey === logKey && row.origin !== origin) this.rows.delete(key)
  }
  private readonly metas = new Map<string, unknown>()
  async getMeta(logKey: string, name: string): Promise<unknown> { return this.metas.get(`${logKey}\0${name}`) ?? null }
  async putMeta(logKey: string, name: string, value: unknown): Promise<void> { this.metas.set(`${logKey}\0${name}`, value) }
  async putMany(logKey: string, origin: string, chunks: Array<{ page: number, chunk: StoredChunk }>): Promise<void> {
    for (const { page, chunk } of chunks) await this.put(logKey, origin, page, chunk)
  }
  async clear(): Promise<void> { this.rows.clear(); this.metas.clear() }
  /** What it holds (tests). */
  get size(): number { return this.rows.size }
}

/** An IndexedDB-backed store; null when the browser has no usable IndexedDB. */
export class IndexedChunkStorage implements ChunkStorage {
  private constructor(private readonly db: IDBDatabase) {}
  static async open(): Promise<IndexedChunkStorage | null> {
    if (typeof indexedDB === 'undefined') return null
    try {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 2)
        request.onupgradeneeded = () => {
          const db = request.result
          if (!db.objectStoreNames.contains(STORE)) {
            const store = db.createObjectStore(STORE, { keyPath: 'key' })
            store.createIndex('logKey', 'logKey')
            store.createIndex('at', 'at')
          }
          if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE, { keyPath: 'key' })
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
        request.onblocked = () => reject(new Error('blocked'))
      })
      const store = new IndexedChunkStorage(db)
      void store.trim()
      return store
    } catch { return null }
  }
  private run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      try {
        const tx = this.db.transaction(STORE, mode)
        const request = work(tx.objectStore(STORE))
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      } catch (error) { reject(error) }
    })
  }
  async get(logKey: string, origin: string, page: number): Promise<StoredChunk | null> {
    const row = await this.run<Row | undefined>('readonly', store => store.get(rowKey(logKey, origin, page)) as IDBRequest<Row | undefined>)
    if (!row) return null
    return { base: row.base, total: row.total, origin: row.origin, lines: row.lines }
  }
  async put(logKey: string, origin: string, page: number, chunk: StoredChunk): Promise<void> {
    await this.run('readwrite', store => store.put({ key: rowKey(logKey, origin, page), logKey, origin, page, base: chunk.base, total: chunk.total, at: Date.now(), lines: chunk.lines } as Row) as IDBRequest<IDBValidKey>)
  }
  async keep(logKey: string, origin: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = this.db.transaction(STORE, 'readwrite')
        const store = tx.objectStore(STORE)
        const request = store.index('logKey').openCursor(IDBKeyRange.only(logKey))
        request.onsuccess = () => {
          const cursor = request.result
          if (!cursor) { resolve(); return }
          const row = cursor.value as Row
          if (row.origin !== origin) cursor.delete()
          cursor.continue()
        }
        request.onerror = () => reject(request.error)
      } catch (error) { reject(error) }
    })
  }
  async getMeta(logKey: string, name: string): Promise<unknown> {
    try {
      const row = await new Promise<{ key: string, value: unknown } | undefined>((resolve, reject) => {
        try {
          const tx = this.db.transaction(META_STORE, 'readonly')
          const request = tx.objectStore(META_STORE).get(`${logKey}\0${name}`) as IDBRequest<{ key: string, value: unknown } | undefined>
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        } catch (error) { reject(error) }
      })
      return row ? row.value : null
    } catch { return null }
  }
  async putMeta(logKey: string, name: string, value: unknown): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = this.db.transaction(META_STORE, 'readwrite')
        tx.objectStore(META_STORE).put({ key: `${logKey}\0${name}`, value })
        tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error)
      } catch (error) { reject(error) }
    })
  }
  async putMany(logKey: string, origin: string, chunks: Array<{ page: number, chunk: StoredChunk }>): Promise<void> {
    if (!chunks.length) return
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = this.db.transaction(STORE, 'readwrite')
        const store = tx.objectStore(STORE)
        const at = Date.now()
        for (const { page, chunk } of chunks) store.put({ key: rowKey(logKey, origin, page), logKey, origin, page, base: chunk.base, total: chunk.total, at, lines: chunk.lines } as Row)
        tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error)
      } catch (error) { reject(error) }
    })
  }
  async clear(): Promise<void> { await new Promise<void>(resolve => { try { const tx = this.db.transaction([STORE, META_STORE], 'readwrite'); tx.objectStore(STORE).clear(); tx.objectStore(META_STORE).clear(); tx.oncomplete = () => resolve(); tx.onerror = () => resolve() } catch { resolve() } }) }
  /** Drop rows older than `KEEP_DAYS` and the oldest past `MAX_ENTRIES`. */
  private async trim(): Promise<void> {
    try {
      const cutoff = Date.now() - KEEP_DAYS * 86_400_000
      const rows = await this.run<Row[]>('readonly', store => store.getAll() as IDBRequest<Row[]>)
      const kept = rows.filter(row => row.at >= cutoff)
      const drop = rows.filter(row => row.at < cutoff)
      if (kept.length > MAX_ENTRIES) {
        kept.sort((a, b) => a.at - b.at)
        drop.push(...kept.splice(0, kept.length - MAX_ENTRIES))
      }
      if (!drop.length) return
      await new Promise<void>(resolve => {
        try {
          const tx = this.db.transaction(STORE, 'readwrite')
          const store = tx.objectStore(STORE)
          for (const row of drop) store.delete(row.key)
          tx.oncomplete = () => resolve(); tx.onerror = () => resolve()
        } catch { resolve() }
      })
    } catch { /* trimming is best effort */ }
  }
}

/** The persistent store the page uses: IndexedDB when it opens (opened once, lazily), in memory otherwise. */
let shared: Promise<ChunkStorage> | null = null
let opened: ChunkStorage | null = null
let memory: MemoryChunkStorage | null = null
export function browserChunkStorage(): Promise<ChunkStorage> {
  if (!shared) shared = IndexedChunkStorage.open().then(store => {
    opened = store ?? (memory = new MemoryChunkStorage())
    return opened
  })
  return shared
}
/** The store opened already (null until the lazy open settles), for a view's synchronous use. */
export function chunkStorageNow(): ChunkStorage | null { return opened }
/** For tests and when the page forgets everything: the next use opens again. */
export function forgetChunkStorage(): void { shared = null; opened = null; memory = null }
export { memory as memoryChunkStorage }
