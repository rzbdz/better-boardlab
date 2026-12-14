// @vitest-environment jsdom
/**
 * The console's times against a real terminal, through the same write-then-stamp path `console.tsx` uses: a burst of
 * lines written in one chunk gets every time on its own row (a stamp placed before the bytes are parsed lands on the row
 * above it — the defect this guards against), and the rows hold only the board's words.
 */
import { describe, expect, it } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import { Terminal as Term } from '@xterm/xterm'
import { createGutter } from '../src/ui/console-time.ts'

/** What the console does with one piece: write the bytes, then stamp the line they ended on the row the cursor left. */
const consoleWrite = (term: Terminal, gutter: ReturnType<typeof createGutter>, text: string, clock: string | null) => new Promise<void>(resolve => {
  term.write(text, () => {
    if (clock) gutter.stamp(clock, term.buffer.active.baseY + term.buffer.active.cursorY - 1)
    resolve()
  })
})
/** One piece per line end, as the session cuts the bytes: `['line\r\n', 'line\r\n', …]` with each line's clock. */
const pieces = (lines: Array<[string, string | null]>) => lines
const drawn = (term: Terminal): Array<{ line: number, text: string }> => {
  const layer = (term as unknown as { element?: HTMLElement }).element?.querySelector('.xtime-layer')
  if (!layer) return []
  return [...layer.querySelectorAll<HTMLElement>('.xtime')]
    .filter(cell => cell.style.display !== 'none')
    .map(cell => { const line = Number(cell.dataset.line); return { line, text: term.buffer.active.getLine(line)?.translateToString(true) ?? '' } })
}

describe('times through the console\'s write path', () => {
  it('puts every time of a burst on its own row, aligned with its line, however many lines arrive at once', async () => {
    const term = new Term({ cols: 40, rows: 12, scrollback: 1000, allowProposedApi: true })
    term.open(document.createElement('div'))
    const gutter = createGutter(term)
    // Six prompt lines in one burst, the way a console that logs each command shows them; then two lines still being
    // drawn, with no line feed yet — the screenshot's case, where the last two carried no time at all.
    const burst = Array.from({ length: 6 }, (_, i) => [`root@board:~# ${i}\r\n`, `21:42:5${i}`] as [string, string | null])
    for (const [text, clock] of pieces(burst)) await consoleWrite(term, gutter, text, clock)
    await consoleWrite(term, gutter, 'root@board:~# ', null)
    await consoleWrite(term, gutter, 'root@board:~# ', null)
    expect(drawn(term)).toEqual(Array.from({ length: 6 }, (_, i) => ({ line: i, text: `root@board:~# ${i}` })))
    gutter.dispose()
    term.dispose()
  })

  it('does not put a time on the row above when the marker is placed after the write (the parse is what makes the row)', async () => {
    const term = new Term({ cols: 40, rows: 6, scrollback: 100, allowProposedApi: true })
    term.open(document.createElement('div'))
    const gutter = createGutter(term)
    // The first line would land above the first row if stamped before the bytes were parsed; after parsing, it is row 0.
    await consoleWrite(term, gutter, 'the first line\r\n', '21:00:00')
    expect(drawn(term)).toEqual([{ line: 0, text: 'the first line' }])
    await consoleWrite(term, gutter, 'the second line\r\n', '21:00:01')
    expect(drawn(term)).toEqual([{ line: 0, text: 'the first line' }, { line: 1, text: 'the second line' }])
    gutter.dispose()
    term.dispose()
  })
})
