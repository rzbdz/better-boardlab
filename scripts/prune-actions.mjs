#!/usr/bin/env node
/**
 * Remove rows from boardd's `actions` history by kind, for a kind that was written far too often (a cable change
 * recorded every few seconds, say). Dry run by default: it only counts what would go; `--apply` deletes them, then
 * checkpoints and vacuums the file so its size comes back down.
 *
 *   node scripts/prune-actions.mjs --db /var/lib/boardlab/boards.sqlite --kind lab-ports [--before 2026-12-29T00:00:00Z] [--apply]
 *
 * While boardd runs the database is in WAL mode: stop boardd first (no board locked), or take the write lock the
 * script waits for (`busy_timeout`) — deleting rows is not affected by boardd reading the same file.
 */
import { DatabaseSync } from 'node:sqlite'

const args = process.argv.slice(2)
const option = name => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : undefined }
const dbPath = option('db')
const kind = option('kind')
if (!dbPath || !kind) {
  console.error('usage: node scripts/prune-actions.mjs --db <boards.sqlite> --kind <action kind> [--before <ISO time>] [--apply]')
  process.exit(2)
}
const before = option('before') ?? null
const apply = args.includes('--apply')
const db = new DatabaseSync(dbPath)
db.exec('PRAGMA busy_timeout=5000;')
const where = before ? 'WHERE kind=? AND at < ?' : 'WHERE kind=?'
const params = before ? [kind, before] : [kind]
const count = Number(db.prepare(`SELECT count(*) AS n FROM actions ${where}`).get(...params).n)
console.log(`${dbPath}: ${count} action(s) of kind ${kind}${before ? ` before ${before}` : ''}${apply ? '' : ' (dry run)'}`)
if (!apply || !count) process.exit(0)
const result = db.prepare(`DELETE FROM actions ${where}`).run(...params)
console.log(`deleted ${Number(result.changes)} row(s)`)
db.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM;')
db.close()
