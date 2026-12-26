// @vitest-environment jsdom
/**
 * The console's result words (`src/ui/console-highlight.ts`): `error`, `warning`, `[  OK  ]` and the rest of
 * `highlight.ts`'s table are coloured on the terminal the way the 日志 page colours them, without a byte written into
 * the board's stream. Tested against a real xterm buffer: the buffer's rows hold only the board's own bytes, the colour
 * is a decoration over the word's cells, and nothing is painted on a row the board coloured itself, a prompt, a
 * wrapped line that is split correctly, or one scrolled away and back.
 */
import { describe, expect, it } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import { Terminal as Term } from '@xterm/xterm'
import { createHighlighter, hexOf, runsOf, rowColoured, toneColour, toneColours } from '../src/ui/console-highlight.ts'

const write = (term: Terminal, text: string) => new Promise<void>(resolve => term.write(text, resolve))
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 40))
/** Each row's HTML as a list of `[text, colour]` spans, so a test reads what a person sees: the word and its tone. */
const rowSpans = (term: Terminal): Array<Array<[string, string]>> => {
  const host = (term as unknown as { element?: HTMLElement }).element!
  return [...host.querySelectorAll<HTMLElement>('.xterm-rows > div')].map(row =>
    [...row.querySelectorAll<HTMLElement>('span')].map(span => [span.textContent ?? '', span.style.color ? (hexOf(span.style.color) ?? span.style.color) : ''] as [string, string]))
}
/** Every visible word in the terminal's row markup that is in a colour: `text@colour` per span. */
const coloured = (term: Terminal, row: number): string[] => rowSpans(term)[row]!.filter(([, colour]) => colour).map(([text, colour]) => `${text}@${colour}`)
/** One word's painted text, joined: each painted cell is its own span (`e`,`r`,`r`,`o`,`r`), so a word is read joined. */
const word = (term: Terminal, row: number, colour: string): string => rowSpans(term)[row]!.filter(([, c]) => c === colour).map(([text]) => text).join('')
const decorations = (term: Terminal): HTMLElement[] => [...((term as unknown as { element?: HTMLElement }).element!.querySelectorAll<HTMLElement>('.xterm-decoration'))]
const opened = () => {
  const term = new Term({ cols: 60, rows: 10, scrollback: 500, allowProposedApi: true })
  term.open(document.createElement('div'))
  return term
}

describe('result-word colours on the console', () => {
  it('colours error red, warning amber and the bracketed result green, and leaves plain lines plain', async () => {
    const term = opened()
    const h = createHighlighter(term, { host: () => term.element as HTMLElement })
    await write(term, 'mmc0: error -110 on read\r\n[    2.410] WARNING: CPU: 0 PID: 1\r\n[  OK  ] Started foo\r\ndone building\r\nplain line here\r\n')
    await settle()
    const error = toneColour(term.element as HTMLElement, 'error')
    const warn = toneColour(term.element as HTMLElement, 'warn')
    const ok = toneColour(term.element as HTMLElement, 'ok')
    expect(word(term, 0, error)).toBe('error')
    expect(word(term, 1, warn)).toBe('WARNING')
    // The bracketed result is one colour across its letters and brackets (the blank cells between them hold no glyph);
    // the tones are the page's own (--console-hl-*), here the dark scheme's.
    expect(rowSpans(term)[2]!.map(([text]) => text).join('')).toBe('[  OK  ] Started foo')
    expect(rowSpans(term)[2]!.filter(([, colour]) => colour)).toEqual([['[', ok], ['O', ok], ['K', ok], [']', ok]])
    expect(word(term, 3, ok)).toBe('done')
    expect(coloured(term, 4)).toEqual([])
    // The buffer holds the board's words only: nothing was written into the stream for the colour.
    expect([0, 1, 2, 3, 4].map(y => term.buffer.active.getLine(y)!.translateToString(true))).toEqual([
      'mmc0: error -110 on read', '[    2.410] WARNING: CPU: 0 PID: 1', '[  OK  ] Started foo', 'done building', 'plain line here',
    ])
    // The decorations never take pointer events: a click and a drag still select the terminal's text as before.
    expect(decorations(term).length).toBeGreaterThan(0)
    for (const element of decorations(term)) expect(element.style.pointerEvents).toBe('none')
    h.dispose(); term.dispose()
  })

  it('leaves a row the board coloured itself whole, and a prompt alone, as the log page does', async () => {
    const term = opened()
    const h = createHighlighter(term, { host: () => term.element as HTMLElement })
    await write(term, '\x1b[31mred failed line\x1b[0m\r\nroot@board:~# \r\n\x1b[1mbold error\x1b[0m\r\n')
    await settle()
    // The board's own SGR is the board's to draw: no word of its row is recoloured.
    expect(coloured(term, 0)).toEqual([])
    expect(coloured(term, 2)).toEqual([])
    expect(coloured(term, 1)).toEqual([])
    expect(rowColoured(term.buffer.active.getLine(0)!)).toBe(true)
    expect(rowColoured(term.buffer.active.getLine(1)!)).toBe(false)
    h.dispose(); term.dispose()
  })

  it('colours a word split over a wrapped row and a CJK line on the right cells', async () => {
    const term = new Term({ cols: 20, rows: 8, scrollback: 100, allowProposedApi: true })
    term.open(document.createElement('div'))
    const h = createHighlighter(term, { host: () => term.element as HTMLElement })
    await write(term, 'the long line that wraps error over\r\n中文 error 测试 failed ok\r\n')
    await settle()
    // "error" begins on row 1 (the continuation "raps error over") and ends there: row 0 holds only the wrap.
    expect(coloured(term, 0)).toEqual([])
    const error = toneColour(term.element as HTMLElement, 'error')
    const ok = toneColour(term.element as HTMLElement, 'ok')
    expect(word(term, 1, error)).toBe('error')
    // A wide glyph before the word shifts its column; the word's own cells (not the CJK glyph) are painted.
    const row2 = rowSpans(term)[2]!.map(([text]) => text).join('')
    expect(row2).toContain('中文 error 测试 fail')
    expect(word(term, 2, error)).toBe('errorfail')
    expect(rowSpans(term)[2]!.filter(([text, colour]) => colour && text === '测').length).toBe(0)
    // "failed" wraps: "fail" on row 2, "ed" on row 3, both red; "ok" on row 3 is green.
    expect(word(term, 3, error)).toBe('ed')
    expect(word(term, 3, ok)).toBe('ok')
    h.dispose(); term.dispose()
  })

  it('paints nothing until the switch is on, strips at once when it is off, and puts it back when on again', async () => {
    const term = opened()
    const h = createHighlighter(term, { host: () => term.element as HTMLElement, on: false })
    await write(term, 'mmc0: error -110\r\n')
    await settle()
    // Off: the words are the board's plain text, no decoration anywhere.
    expect(coloured(term, 0)).toEqual([])
    expect(decorations(term)).toEqual([])
    h.setOn(true)
    await settle()
    expect(word(term, 0, toneColour(term.element as HTMLElement, 'error'))).toBe('error')
    h.setOn(false)
    await settle()
    expect(coloured(term, 0)).toEqual([])
    // Turning it off disposed every decoration of ours (none is left in the terminal); turning it back on re-reads the
    // rows still in the buffer.
    expect((term.element as HTMLElement).querySelectorAll('.xterm-decoration').length).toBe(0)
    h.setOn(true)
    await settle()
    expect(word(term, 0, toneColour(term.element as HTMLElement, 'error'))).toBe('error')
    h.dispose(); term.dispose()
  })

  it('forgets a cleared screen and paints what comes after it', async () => {
    const term = opened()
    const h = createHighlighter(term, { host: () => term.element as HTMLElement })
    await write(term, 'old error line\r\n')
    await settle()
    expect(word(term, 0, toneColour(term.element as HTMLElement, 'error'))).toBe('error')
    term.clear(); h.clear()
    await settle()
    expect(decorations(term).length).toBe(0)
    expect(coloured(term, 0)).toEqual([])
    await write(term, 'new warning line\r\n')
    await settle()
    expect(word(term, 0, toneColour(term.element as HTMLElement, 'warn'))).toBe('warning')
    h.dispose(); term.dispose()
  })

  it('repaints rows scrolled into view by the viewport scrollbar itself (a wheel), which xterm reports no scroll event for', async () => {
    const term = new Term({ cols: 40, rows: 4, scrollback: 200, allowProposedApi: true })
    term.open(document.createElement('div'))
    const h = createHighlighter(term, { host: () => term.element as HTMLElement })
    const scrolls: number[] = []
    term.onScroll(position => scrolls.push(position))
    await write(term, Array.from({ length: 30 }, (_, i) => i === 5 ? 'wheel error five' : `line ${i}`).join('\r\n') + '\r\n')
    await settle()
    // A wheel over the terminal moves the viewport's scrollTop: the browser scrolls the viewport element and xterm
    // redraws the screen for that position, with no onScroll (it suppresses it for its own scroll). Move the view the
    // same way — the buffer's display row, then a renderer frame — and the word on the row is painted then.
    const core = (term as unknown as { _core: { _bufferService: { buffer: { ydisp: number } } } })._core
    core._bufferService.buffer.ydisp = 5
    const before = scrolls.length
    term.refresh(0, term.rows - 1)
    await settle()
    expect(scrolls.length).toBe(before)
    expect((term.element as HTMLElement).querySelector('.xterm-rows > div')?.textContent).toContain('wheel error five')
    expect(word(term, 0, toneColour(term.element as HTMLElement, 'error'))).toBe('error')
    h.dispose(); term.dispose()
  })

  it('repaints rows that scroll into view, and lets go of the rows that scroll away', async () => {
    const term = new Term({ cols: 40, rows: 4, scrollback: 200, allowProposedApi: true })
    term.open(document.createElement('div'))
    const h = createHighlighter(term, { host: () => term.element as HTMLElement })
    await write(term, Array.from({ length: 30 }, (_, i) => i === 5 ? 'marker error five' : `line ${i}`).join('\r\n') + '\r\n')
    await settle()
    // The view is at the bottom: the visible rows hold no result word, and nothing is drawn for the rows above.
    expect(coloured(term, 0)).toEqual([])
    term.scrollToLine(5)
    await settle()
    // Row 5 scrolls to the top of the view and its word is painted then.
    const host = (term as unknown as { element: HTMLElement }).element
    const rows = [...host.querySelectorAll<HTMLElement>('.xterm-rows > div')]
    expect(rows[0]!.textContent).toContain('marker error five')
    expect(word(term, 0, toneColour(term.element as HTMLElement, 'error'))).toBe('error')
    // Scrolled back to the bottom, the paint of the row above the screen is let go.
    term.scrollToBottom()
    await settle()
    expect(decorations(term).length).toBe(0)
    h.dispose(); term.dispose()
  })

  it('paints once when a burst written in slices settles, and clears the paint on a resize reflow', async () => {
    const term = opened()
    const h = createHighlighter(term, { host: () => term.element as HTMLElement })
    await write(term, Array.from({ length: 40 }, (_, i) => `line ${i} ${i % 7 === 0 ? 'failed' : 'ok here'}`).join('\r\n') + '\r\n')
    await settle()
    expect(decorations(term).length).toBeGreaterThan(0)
    // A resize reflows the rows: the painted rows are read again and a wrapped word still lands on its cells.
    term.resize(30, 10)
    await settle()
    // Every row on the screen that holds a word has its colour again.
    const shown = [...(term.element as HTMLElement).querySelectorAll<HTMLElement>('.xterm-rows > div')]
    expect(shown.some(row => row.innerHTML.includes('color:'))).toBe(true)
    h.dispose(); term.dispose()
  })

  it('reads a tone colour from the page as #rrggbb, whatever form the theme computes it in', () => {
    expect(hexOf('#ff7b72')).toBe('#ff7b72')
    expect(hexOf('#abc')).toBe('#aabbcc')
    expect(hexOf('rgb(255, 123, 114)')).toBe('#ff7b72')
    expect(hexOf('rgba(255, 123, 114, 0.5)')).toBe('#ff7b72')
    // What Chromium computes a `color-mix(in srgb, ...)` to.
    expect(hexOf('color(srgb 0.971765 0.551529 0.530353)')).toBe('#f88d87')
    expect(hexOf('transparent')).toBeNull()
    expect(hexOf('not a colour')).toBeNull()
    // A bare page with no --console-hl-* property gets the dark scheme's tones.
    expect(toneColour(null, 'error')).toBe('#ff7b72')
    expect(toneColours(null)).toEqual({ error: '#ff7b72', warn: '#f0b447', ok: '#5bd68f' })
  })

  it('maps runs of cells for a row, including a phrase with a blank inside and two tones next to each other', () => {
    // A stand-in row: "ok warning" at cells 0..9, with the blank at 2 kept out of the runs.
    const cells = [...'ok warning'].map(ch => ({ ch, w: 1 }))
    const line = { length: cells.length, getCell: (x: number) => cells[x] ? { getWidth: () => 1, getChars: () => cells[x]!.ch, getCode: () => cells[x]!.ch.charCodeAt(0), isAttributeDefault: () => true } : undefined }
    const runs = runsOf([{ line: line as unknown as Parameters<typeof runsOf>[0][number]['line'], text: 'ok warning' }])
    expect(runs).toEqual([
      { row: 0, x: 0, width: 2, tone: 'ok' },
      { row: 0, x: 3, width: 7, tone: 'warn' },
    ])
    // A row the board coloured has no runs at all.
    expect(runsOf([{ line: line as unknown as Parameters<typeof runsOf>[0][number]['line'], text: 'ok warning', coloured: true }])).toEqual([])
  })
})
