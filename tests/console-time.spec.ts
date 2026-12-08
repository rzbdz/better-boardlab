// @vitest-environment jsdom
/**
 * The console's times (`src/ui/console-time.ts`): drawn beside a line's row by a marker and a decoration, never written
 * into the stream. Tested against a real xterm buffer: the rows hold the board's own bytes, and a marker put where a
 * line ended stays on that line as the scrollback trims its oldest.
 */
import { describe, expect, it } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import { Terminal as Term } from '@xterm/xterm'
import { clockOf, createGutter, nowClock } from '../src/ui/console-time.ts'

const write = (term: Terminal, text: string) => new Promise<void>(resolve => term.write(text, resolve))
/** The row each decoration is on, and that row's text — what a person sees the time beside. */
const drawn = (term: Terminal): Array<{ line: number, text: string }> => {
  const decorations = [...(term as unknown as { _core: { _decorationService: { decorations: Iterable<{ marker: { line: number } }> } } })._core._decorationService.decorations]
  return decorations.map(item => ({ line: item.marker.line, text: term.buffer.active.getLine(item.marker.line)?.translateToString(true) ?? '' }))
}

describe('the console\'s times', () => {
  it('reads a clock off a backend stamp of either shape, and the clock now when it has none', () => {
    expect(clockOf('2026-11-05 14:39:11')).toBe('14:39:11')
    expect(clockOf('14:39:11')).toBe('14:39:11')
    expect(clockOf('no time here')).toBeNull()
    expect(nowClock()).toMatch(/^\d\d:\d\d:\d\d$/)
  })

  it('puts a time on the row of the line it was read for, and leaves every row holding only the board\'s words', async () => {
    const term = new Term({ cols: 40, rows: 6, scrollback: 100, allowProposedApi: true })
    term.open(document.createElement('div'))
    const gutter = createGutter(term)
    await write(term, 'alpha\r\n'); gutter.stamp('10:00:01', 0)
    await write(term, 'beta\r\n'); gutter.stamp('10:00:02', 1)
    await write(term, 'gamma\r\n')
    // Each time is on the line it was read for — not the line after it, and not the line before it.
    expect(drawn(term)).toEqual([{ line: 0, text: 'alpha' }, { line: 1, text: 'beta' }])
    // And no row holds a stamp of ours: the board's bytes are the whole of what the terminal printed.
    for (let y = 0; y < term.buffer.active.length; y++) expect(term.buffer.active.getLine(y)?.translateToString(true) ?? '').not.toMatch(/\d\d:\d\d:\d\d/)
    gutter.dispose()
    term.dispose()
  })

  it('keeps a time on its line as the scrollback drops its oldest, and takes the drawn ones off when turned off', async () => {
    const term = new Term({ cols: 40, rows: 4, scrollback: 10, allowProposedApi: true })
    term.open(document.createElement('div'))
    const gutter = createGutter(term)
    await write(term, 'the line to keep\r\n'); gutter.stamp('09:00:00', 0)
    await write(term, 'next\r\n')
    for (let i = 0; i < 10; i++) await write(term, `filler ${i}\r\n`)
    // Once the line is trimmed out of the scrollback its marker is gone and so is its time: nothing points at a row
    // that is not the line it was put on.
    expect(drawn(term).every(item => item.line >= 0)).toBe(true)
    gutter.setOn(false)
    expect(gutter.on).toBe(false)
    expect(drawn(term)).toEqual([])
    // With it off, a stamp is a no-op.
    expect(() => gutter.stamp('11:11:11', 0)).not.toThrow()
    expect(drawn(term)).toEqual([])
    gutter.dispose()
    term.dispose()
  })

  it('drops the times a firmware\'s own screen clear erased, and keeps drawing after it', async () => {
    const term = new Term({ cols: 40, rows: 6, scrollback: 100, allowProposedApi: true })
    term.open(document.createElement('div'))
    const gutter = createGutter(term)
    await write(term, 'boot line one\r\n'); gutter.stamp('10:00:01', 0)
    await write(term, 'boot line two\r\n'); gutter.stamp('10:00:02', 1)
    // A boot menu clears the display and paints at the top (EDK2, GRUB): the rows above are erased in place and xterm
    // takes their markers. Nothing may be left drawn at row -1 (above the screen); the times on those lines are gone.
    await write(term, '\x1b[2J\x1b[01;01Hmenu row one\r\nmenu row two\r\n')
    expect(drawn(term)).toEqual([])
    // Drawing goes on: the next lines are timed again, on their own rows.
    await write(term, 'after the menu\r\n'); gutter.stamp('10:00:03', 2)
    await write(term, 'end\r\n')
    expect(drawn(term)).toEqual([{ line: 2, text: 'after the menu' }])
    gutter.dispose()
    term.dispose()
  })

  it('draws again when turned back on, starting with the lines read after it, not the ones read while it was off', async () => {
    const term = new Term({ cols: 40, rows: 4, scrollback: 100, allowProposedApi: true })
    term.open(document.createElement('div'))
    const gutter = createGutter(term)
    gutter.setOn(false)
    await write(term, 'while off\r\n'); gutter.stamp('08:00:00', 0)
    gutter.setOn(true)
    await write(term, 'while on\r\n'); gutter.stamp('08:00:01', 1)
    await write(term, 'end\r\n')
    expect(drawn(term)).toEqual([{ line: 1, text: 'while on' }])
    gutter.dispose()
    term.dispose()
  })
})
