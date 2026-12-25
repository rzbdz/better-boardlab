// @vitest-environment jsdom
/**
 * The console's times (`src/ui/console-time.ts`): drawn beside a line's row by a marker and a decoration, never written
 * into the stream. Tested against a real xterm buffer: the rows hold the board's own bytes, and a marker put where a
 * line ended stays on that line as the scrollback trims its oldest.
 */
import { describe, expect, it, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import { Terminal as Term } from '@xterm/xterm'
import { clockOf, createGutter, nowClock } from '../src/ui/console-time.ts'

const write = (term: Terminal, text: string) => new Promise<void>(resolve => term.write(text, resolve))
/** The row each decoration is on, and that row's text — what a person sees the time beside. */
const drawn = (term: Terminal): Array<{ line: number, text: string }> => {
  const layer = (term as unknown as { element?: HTMLElement }).element?.querySelector('.xtime-layer')
  if (!layer) return []
  return [...layer.querySelectorAll<HTMLElement>('.xtime')]
    .filter(cell => cell.style.display !== 'none')
    .map(cell => { const line = Number(cell.dataset.line); return { line, text: term.buffer.active.getLine(line)?.translateToString(true) ?? '' } })
}
/** The text of every drawn time (what the decoration renders), in the order the renderer holds them. */
const decorationText = (term: Terminal): string => {
  const layer = (term as unknown as { element?: HTMLElement }).element?.querySelector('.xtime-layer')
  if (!layer) return ''
  return [...layer.querySelectorAll<HTMLElement>('.xtime')].filter(cell => cell.style.display !== 'none').map(cell => cell.textContent ?? '').join('|')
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

  it('draws again when turned back on, from the times the lines already had, not only the ones read after it', async () => {
    const term = new Term({ cols: 40, rows: 4, scrollback: 100, allowProposedApi: true })
    term.open(document.createElement('div'))
    const gutter = createGutter(term)
    gutter.setOn(false)
    await write(term, 'while off\r\n'); gutter.stamp('08:00:00', 0)
    // A line read while the times were off keeps its clock: nothing is drawn beside it yet.
    expect(drawn(term)).toEqual([])
    await write(term, 'while on\r\n'); gutter.stamp('08:00:01', 1)
    await write(term, 'end\r\n')
    expect(drawn(term)).toEqual([])
    // Turning them on draws every line still held, each with the time it was read — not just what follows.
    gutter.setOn(true)
    expect(drawn(term)).toEqual([{ line: 0, text: 'while off' }, { line: 1, text: 'while on' }])
    // And turning them off takes them all away again.
    gutter.setOn(false)
    expect(drawn(term)).toEqual([])
    gutter.dispose()
    term.dispose()
  })

  it('keeps one time per line: a row redrawn with a carriage return, or stamped again, replaces its time', async () => {
    const term = new Term({ cols: 40, rows: 6, scrollback: 100, allowProposedApi: true })
    term.open(document.createElement('div'))
    const gutter = createGutter(term)
    await write(term, 'header\r\n'); gutter.stamp('10:00:00', 0)
    // A progress bar redrawn in place: the carriage return leaves the cursor on the row it redrew, so the time goes on
    // that row (not the row above it), and redrawing again replaces the time rather than adding a second one.
    await write(term, ' 50%\r'); gutter.stamp('10:00:01', term.buffer.active.baseY + term.buffer.active.cursorY)
    await write(term, ' 75%\r'); gutter.stamp('10:00:02', term.buffer.active.baseY + term.buffer.active.cursorY)
    expect(drawn(term)).toEqual([{ line: 0, text: 'header' }, { line: 1, text: ' 75%' }])
    gutter.dispose()
    term.dispose()
  })

  it('puts a wrapped long line\'s time on the row it began on, not on the row the line ended on', async () => {
    const term = new Term({ cols: 20, rows: 6, scrollback: 100, allowProposedApi: true })
    term.open(document.createElement('div'))
    const gutter = createGutter(term)
    // A line that wraps exactly once: the cursor ends two rows below where the line began.
    await write(term, 'the long line that wraps over more than one row\r\n')
    gutter.stamp('11:00:00', term.buffer.active.baseY + term.buffer.active.cursorY - 1)
    expect(drawn(term)).toEqual([{ line: 0, text: 'the long line that w' }])
    gutter.dispose()
    term.dispose()
  })

  it('never draws a time on the row above when the marker is placed after a finished line and the cursor sits on a blank row', async () => {
    const term = new Term({ cols: 40, rows: 6, scrollback: 100, allowProposedApi: true })
    term.open(document.createElement('div'))
    const gutter = createGutter(term)
    await write(term, 'one\r\n'); gutter.stamp('10:00:01', term.buffer.active.baseY + term.buffer.active.cursorY - 1)
    await write(term, 'two\r\n'); gutter.stamp('10:00:02', term.buffer.active.baseY + term.buffer.active.cursorY - 1)
    // Two lines, two times, each on its own row; the blank rows below carry none.
    expect(drawn(term)).toEqual([{ line: 0, text: 'one' }, { line: 1, text: 'two' }])
    gutter.dispose()
    term.dispose()
  })

  it('keeps the unfinished line\'s first read time while it is still being written, and replaces it with the line\'s final one', async () => {
    vi.useFakeTimers()
    try {
      const term = new Term({ cols: 40, rows: 6, scrollback: 100, allowProposedApi: true })
      term.open(document.createElement('div'))
      const gutter = createGutter(term)
      vi.setSystemTime(new Date(2026, 11, 9, 14, 30, 5))
      // A line still being written (no line feed yet): its time is the clock of the moment it was read (14:30:05).
      const written = write(term, 'root@board:~# ')
      await vi.advanceTimersByTimeAsync(20)
      await written
      const row = term.buffer.active.baseY + term.buffer.active.cursorY
      gutter.live(row, '14:30:05')
      expect(drawn(term)).toEqual([{ line: 0, text: 'root@board:~# ' }])
      await vi.advanceTimersByTimeAsync(50)
      expect(decorationText(term)).toBe('14:30:05')
      // Another write to the same line (a redraw, more output before its line end) keeps the time it was first read:
      // the clock does not move to the second the page happened to redraw it.
      vi.setSystemTime(new Date(2026, 11, 9, 14, 30, 7))
      await vi.advanceTimersByTimeAsync(1000)
      gutter.live(row, '14:30:05')
      expect(decorationText(term)).toBe('14:30:05')
      // The line ends: its final time replaces the unfinished one, and one time is left on the row.
      const ended = write(term, '\r\n')
      await vi.advanceTimersByTimeAsync(20)
      await ended
      gutter.stamp('14:30:08', 0)
      gutter.live(term.buffer.active.baseY + term.buffer.active.cursorY)
      await vi.advanceTimersByTimeAsync(80)
      expect(decorationText(term).split('|')).toContain('14:30:08')
      expect(drawn(term).filter(item => item.line === 0)).toEqual([{ line: 0, text: 'root@board:~# ' }])
      // Turning the times off takes the unfinished line's time off too; turning them back on gives it back with the
      // clock it was read at, not the clock now.
      gutter.setOn(false)
      expect(drawn(term)).toEqual([])
      vi.setSystemTime(new Date(2026, 11, 9, 14, 30, 9))
      await vi.advanceTimersByTimeAsync(2000)
      expect(decorationText(term)).toBe('')
      gutter.setOn(true)
      await vi.advanceTimersByTimeAsync(50)
      expect(decorationText(term)).toContain('14:30:08')
      gutter.dispose()
      term.dispose()
    } finally { vi.useRealTimers() }
  })

  it('keeps the unfinished line\'s first read time across later writes and a time toggle', async () => {
    vi.useFakeTimers()
    try {
      const term = new Term({ cols: 40, rows: 6, scrollback: 100, allowProposedApi: true })
      term.open(document.createElement('div'))
      const gutter = createGutter(term)
      vi.setSystemTime(new Date(2026, 11, 9, 14, 30, 5))
      const written = write(term, 'prompt> ')
      await vi.advanceTimersByTimeAsync(20)
      await written
      const row = term.buffer.active.baseY + term.buffer.active.cursorY
      gutter.live(row, '14:30:05')
      await vi.advanceTimersByTimeAsync(50)
      expect(decorationText(term)).toBe('14:30:05')
      // More output on the same line (no line end) brings a later clock: the line already appeared at 14:30:05, so it
      // keeps that time; a redraw does not move it to the second the view painted it.
      vi.setSystemTime(new Date(2026, 11, 9, 14, 30, 40))
      gutter.live(row, '14:30:40')
      await vi.advanceTimersByTimeAsync(50)
      expect(decorationText(term)).toBe('14:30:05')
      // The times are turned off while the line is still open; when they come back on the line shows the time it was
      // first read, not the second they were turned back on.
      gutter.setOn(false)
      await vi.advanceTimersByTimeAsync(12_000)
      expect(drawn(term)).toEqual([])
      vi.setSystemTime(new Date(2026, 11, 9, 14, 30, 57))
      gutter.live(row, '14:30:57')
      gutter.setOn(true)
      await vi.advanceTimersByTimeAsync(50)
      expect(decorationText(term)).toBe('14:30:05')
      gutter.dispose()
      term.dispose()
    } finally { vi.useRealTimers() }
  })

  it('redraws for a parsed write only what changed: a write that leaves the same rows and clocks makes no DOM change', async () => {
    const term = new Term({ cols: 40, rows: 6, scrollback: 100, allowProposedApi: true })
    term.open(document.createElement('div'))
    const gutter = createGutter(term)
    await write(term, 'alpha\r\nbeta\r\n')
    gutter.stampMany([{ clock: '10:00:01', row: 0 }, { clock: '10:00:02', row: 1 }])
    const layer = (term as unknown as { element?: HTMLElement }).element!.querySelector('.xtime-layer')!
    // Settle the frame xterm's own parse scheduled, then watch the overlay: an empty write fires every onWriteParsed and
    // render listener the overlay has, and it must not touch a single cell when nothing it draws has changed.
    await new Promise(resolve => setTimeout(resolve, 30))
    const mutations = vi.fn()
    const observer = new MutationObserver(list => mutations(list.length))
    observer.observe(layer, { subtree: true, childList: true, attributes: true, characterData: true })
    term.write('')
    await new Promise(resolve => setTimeout(resolve, 30))
    observer.disconnect()
    expect(mutations).not.toHaveBeenCalled()
    // A changed clock does reach the cell.
    gutter.stamp('10:00:03', 1)
    expect(drawn(term)).toContainEqual({ line: 1, text: 'beta' })
    expect(decorationText(term)).toContain('10:00:03')
    gutter.dispose()
    term.dispose()
  })

  it('defers its redraws while xterm is parsing a burst in slices, and draws once when the parser settles', async () => {
    const term = new Term({ cols: 40, rows: 6, scrollback: 100, allowProposedApi: true })
    term.open(document.createElement('div'))
    const gutter = createGutter(term)
    await write(term, 'one\r\n')
    gutter.stamp('10:00:01', 0)
    // The parser is busy: a scroll or write parsed now leaves the overlay stale until `setBusy(false)`.
    gutter.setBusy(true)
    gutter.stamp('10:00:02', 1)
    gutter.setBusy(false)
    // The time put while the parser was busy is on the screen once it settled.
    expect(decorationText(term)).toContain('10:00:02')
    gutter.dispose()
    term.dispose()
  })
})
