/**
 * Which lab port news is worth telling the page. A board's own console or download port re-enumerates whenever it
 * resets, enters download mode or suspends; that is the same board, not a new cable. Only a port no board of the lab
 * holds, and one not told recently, is told. Every report still refreshes the lab's free ports and boards (see
 * Backends.news), whatever is told here.
 */
import type { DatabaseSync } from 'node:sqlite'
import { str } from './text.ts'

/** What is worth telling about a host's ports. */
export interface NotedPorts { host: string, added: string[], removed: string[] }

/** A port told within this long is not told again, whichever way it changed (a flapping cable is one event). */
export const PORT_NEWS_REPEAT_MS = 5 * 60_000

/** A port id without the selector prefix a backend may put on a USB port (`usb:1-2` and `1-2` name the same port). */
const bare = (item: string) => item.trim().replace(/^usb:/i, '')

/** Every port the lab's boards hold (their consoles and download ports), in the forms news may name them. */
export function heldPorts(db: DatabaseSync, lab: string): Set<string> {
  const held = new Set<string>()
  const rows = db.prepare('SELECT chips.serial_path, chips.download_usb_path FROM chips JOIN boards ON chips.board = boards.name WHERE boards.lab=?').all(lab)
  for (const row of rows) for (const value of [str(row.serial_path), str(row.download_usb_path)]) {
    if (!value) continue
    held.add(value); held.add(bare(value))
  }
  return held
}

export class PortNews {
  /** Each port last told, by lab, host and port. */
  private readonly told = new Map<string, number>()
  constructor(private readonly now: () => number, private readonly repeatMs = PORT_NEWS_REPEAT_MS) {}

  /**
   * What to tell about `added`/`removed`, or null when there is nothing new: items a board already holds go, and an
   * item told within `repeatMs` is told once however it flaps.
   */
  note(id: string, host: string, added: string[], removed: string[], held: Set<string>): NotedPorts | null {
    const at = this.now()
    for (const [key, last] of this.told) if (at - last >= this.repeatMs) this.told.delete(key)
    const keep = (items: string[]) => [...new Set(items.map(item => item.trim()).filter(item => {
      if (!item || held.has(item) || held.has(bare(item))) return false
      const key = `${id}\0${host}\0${bare(item)}`
      if (this.told.has(key)) return false
      this.told.set(key, at)
      return true
    }))].sort()
    const addedNow = keep(added), removedNow = keep(removed)
    if (!addedNow.length && !removedNow.length) return null
    return { host, added: addedNow, removed: removedNow }
  }

  /** Forget what a lab told (its lab or backend is gone). */
  forget(id: string) {
    const prefix = `${id}\0`
    for (const key of [...this.told.keys()]) if (key.startsWith(prefix)) this.told.delete(key)
  }
}
