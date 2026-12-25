// @vitest-environment jsdom
/**
 * The console's speed, kept from regressing: a burst of output is drawn as one xterm write and one stamp pass, not a
 * write, a decoration and a redraw per line. The numbers are the cost of the console's own work — the session cutting
 * the bytes into pieces, xterm parsing them into rows, and the margin times kept and painted — measured on a real
 * xterm in jsdom with 5 000 lines. They are asserted several times looser than the measured cost, so a busy host does
 * not fail the suite, while the old per-line decoration and linear scan (milliseconds a line) fails it by orders of
 * magnitude.
 */
import { describe, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { createGutter } from '../src/ui/console-time.ts'
import { createConsoleSession } from '../src/ui/console-session.ts'

class FakeEventSource {
  static last: FakeEventSource | null = null
  private readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>()
  constructor(readonly url: string) { FakeEventSource.last = this }
  addEventListener(name: string, listener: (event: MessageEvent) => void) {
    const list = this.listeners.get(name) ?? []
    list.push(listener)
    this.listeners.set(name, list)
  }
  close() {}
  emit(name: string, data: unknown) {
    const event = { data: JSON.stringify(data) } as MessageEvent
    for (const listener of this.listeners.get(name) ?? []) listener(event)
  }
}

/** One burst as the console draws it: session pieces written in one xterm write and stamped in one pass. */
async function burst(term: Terminal, gutter: ReturnType<typeof createGutter>, lines: number) {
  ;(globalThis as unknown as { EventSource: unknown }).EventSource = FakeEventSource
  const pieces: Array<{ text: string, clock: string | null, endsLF: boolean }> = []
  const session = createConsoleSession({
    board: 'speed',
    onOutput: ({ text, lines: ended }) => {
      const line = ended[0]
      const clock = line ? (line.clock.at === 'stamp' ? line.clock.stamp.slice(11, 19) : '10:00:00') : null
      pieces.push({ text, clock, endsLF: /\n$/.test(text) })
    },
    onStatus: () => {}, onError: () => {}, onReset: () => {},
  })
  const source = FakeEventSource.last!
  source.emit('hello', { boot: 'one', stamp: '^\\[(\\d{4}-\\d\\d-\\d\\d (\\d\\d:\\d\\d:\\d\\d))\\] ?' })
  source.emit('place', { epoch: 'e', at: 0, lost: 0 })
  source.emit('history', [])
  const text = Array.from({ length: lines }, (_, i) => `[2026-12-09 10:00:${String(i % 60).padStart(2, '0')}] line ${i} kernel message here`).join('\r\n') + '\r\n'
  const start = performance.now()
  source.emit('output', text)
  const drawn = pieces.map(piece => piece.text).join('')
  const stamps: Array<{ clock: string, row: number }> = []
  await new Promise<void>(resolve => term.write(drawn, () => {
    const buffer = term.buffer.active
    let cursor = buffer.baseY + buffer.cursorY
    for (let i = pieces.length - 1; i >= 0; i--) {
      const piece = pieces[i]!
      if (!piece.endsLF) continue
      const end = cursor - 1
      if (piece.clock) stamps.push({ clock: piece.clock, row: end })
      cursor = end
    }
    gutter.stampMany(stamps.reverse())
    gutter.live(buffer.baseY + buffer.cursorY)
    resolve()
  }))
  const elapsed = performance.now() - start
  session.dispose()
  return { elapsed, pieces: pieces.length }
}

describe('console speed', () => {
  it('draws and stamps a 5 000-line burst at a fraction of a millisecond a line, one write and one pass', async () => {
    const term = new Terminal({ cols: 120, rows: 30, scrollback: 200_000, allowProposedApi: true })
    term.open(document.createElement('div'))
    const gutter = createGutter(term)
    // A warm run first: the first parse pays xterm's own one-time setup.
    await burst(term, gutter, 200)
    term.clear(); gutter.clear()
    const { elapsed, pieces } = await burst(term, gutter, 5000)
    const perLine = elapsed / pieces
    // A hundredth of a millisecond a line end to end on jsdom (xterm's own parse included); the old path was ~8 ms a
    // line. Asserted several times looser than measured, so a busy host does not fail the suite.
    expect(pieces).toBe(5000)
    expect(perLine).toBeLessThan(0.05)
    // Every line still got its own clock, on the row of the line it was read for.
    const cells = [...(term.element as HTMLElement).querySelectorAll<HTMLElement>('.xtime')].filter(cell => cell.style.display !== 'none')
    expect(cells.length).toBe(term.rows)
    const lastRow = term.buffer.active.baseY + term.buffer.active.cursorY - 1
    const last = cells.find(cell => Number(cell.dataset.line) === lastRow)
    expect(last?.textContent).toMatch(/^\d\d:\d\d:\d\d$/)
    gutter.dispose()
    term.dispose()
  })

  it('paints no cell for a viewport whose rows and clocks did not change', async () => {
    const term = new Terminal({ cols: 120, rows: 30, scrollback: 200_000, allowProposedApi: true })
    term.open(document.createElement('div'))
    const gutter = createGutter(term)
    const items = Array.from({ length: 5000 }, (_, i) => ({ clock: '10:00:01', row: i }))
    gutter.stampMany(items)
    const layer = (term.element as HTMLElement).querySelector('.xtime-layer')!
    const cells = [...layer.querySelectorAll<HTMLElement>('.xtime')]
    // A redraw with the same rows, the same clock and the same buffer place: every cell is written to only when its
    // text or place changes, so the same state costs no DOM write (a parse in slices, a render frame, a scroll that
    // lands where the view already was).
    const written = vi.spyOn(cells[0]!.style, 'display', 'set')
    const start = performance.now()
    for (let round = 0; round < 200; round++) gutter.afterParse()
    const elapsed = performance.now() - start
    expect(written).not.toHaveBeenCalled()
    // 200 redraws of a viewport that did not change: a microsecond each, not a DOM write per row.
    expect(elapsed / 200).toBeLessThan(0.1)
    written.mockRestore()
    gutter.dispose()
    term.dispose()
  })

  it('keeps and paints times at a microsecond a line', async () => {
    const term = new Terminal({ cols: 120, rows: 30, scrollback: 200_000, allowProposedApi: true })
    term.open(document.createElement('div'))
    const gutter = createGutter(term)
    const items = Array.from({ length: 20_000 }, (_, i) => ({ clock: '10:00:01', row: i % 25 }))
    const start = performance.now()
    for (let round = 0; round < 10; round++) gutter.stampMany(items)
    const perLine = (performance.now() - start) / 200_000
    expect(perLine).toBeLessThan(0.005)
    gutter.dispose()
    term.dispose()
  })
})
