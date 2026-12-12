/**
 * Where a board sits on the page: a lab board under its lab, never 本机 — even when its slot ref no longer splits into
 * `<lab>/<host>/<slot>` (a lab that failed to load leaves its board rows behind with a two-part ref), which is what put
 * a lab's boards under 本机 after nyaterm was uninstalled.
 */
import { describe, expect, it } from 'vitest'
import { slotOf } from '../frontends/modern/kit.tsx'

const board = (patch: Record<string, unknown>) => ({ name: 'b', source: 'scan', backend: 'local', slot: null, slotRef: null, slotLabel: null, ...patch }) as never

describe('slotOf', () => {
  it('reads a lab board\'s three-part slot ref as its lab, host and slot', () => {
    expect(slotOf(board({ source: 'lab', backend: 'nyaterm', slotRef: 'nyaterm/nyaterm/COM17', slotLabel: 'COM17' })))
      .toEqual({ lab: 'nyaterm', host: 'nyaterm', slot: 'COM17' })
  })
  it('keeps a lab board under its lab when the slot ref is malformed, never 本机', () => {
    const where = slotOf(board({ source: 'lab', backend: 'nyaterm', slotRef: 'nyaterm/COM17', slotLabel: 'COM17' }))
    expect(where.lab).toBe('nyaterm')
    expect(where.host).not.toBe('本机')
  })
  it('puts a local board on this machine', () => {
    expect(slotOf(board({ source: 'scan', backend: 'local', slot: 2 })).host).toBe('本机')
  })
})
