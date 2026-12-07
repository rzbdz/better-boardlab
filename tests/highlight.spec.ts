/**
 * A log line's result words, coloured where they are said: a console and a page both read the same words (see
 * `src/ui/highlight.ts`), so one test covers what both draw. Only the word is coloured; a menu or a line already
 * coloured is left whole, and a prompt says nothing about a result.
 */
import { describe, expect, it } from 'vitest'
import { coloured, highlight, segments, toneOf } from '../src/ui/highlight.ts'

const strip = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '')

describe('a log line\'s result words', () => {
  it('colours a failure red, a warning amber and a success green, and nothing else', () => {
    expect(highlight('mmc0: error -110')).toBe('mmc0: \x1b[31merror\x1b[39m -110')
    expect(highlight('[    2.410] WARNING: CPU: 0 PID: 1')).toContain('\x1b[33mWARNING\x1b[39m')
    expect(highlight('Starting kernel ... done')).toContain('\x1b[32mdone\x1b[39m')
    // The rest of the line keeps its own text: only the word is inside the colour.
    expect(strip(highlight('mmc0: error -110'))).toBe('mmc0: error -110')
  })

  it('colours a build tool\'s bracketed result whole, not the word inside it', () => {
    expect(highlight('[  OK  ] Started Serial Getty on ttyS0.')).toBe('\x1b[32m[  OK  ]\x1b[39m Started Serial Getty on ttyS0.')
    expect(highlight('[FAILED] Failed to start Foo.')).toContain('\x1b[31m[FAILED]\x1b[39m')
    expect(highlight('[FAILED] Failed to start Foo.')).toContain('\x1b[31mFailed\x1b[39m')
  })

  it('leaves a line that says nothing about a result, and a prompt, as it is', () => {
    expect(highlight('Bianbu 4.0.8 k3 ttyS0')).toBe('Bianbu 4.0.8 k3 ttyS0')
    expect(toneOf('root@k3-pico-itx:~# ')).toBeNull()
    expect(toneOf('bianbu login: ')).toBeNull()
    expect(highlight('root@k3-pico-itx:~# ')).toBe('root@k3-pico-itx:~# ')
    // `ok` in `broken` is not a result: whole words only.
    expect(toneOf('the link is broken')).toBe('warn')
    expect(toneOf('a token, not OK')).toBe('ok')
  })

  it('colours a line that starts with a cursor move or an erase: only SGR is the board\'s own colour', () => {
    // A cursor-home (`CSI 1G`) or an erase (`CSI K`) is drawing, not colour: the result word after it is still coloured.
    expect(highlight('\x1b[1Gmmc0: error -110')).toBe('\x1b[1Gmmc0: \x1b[31merror\x1b[39m -110')
    expect(highlight('\x1b[K  failed')).toBe('\x1b[K  \x1b[31mfailed\x1b[39m')
    // An SGR is the board's own colour, and the line is left whole.
    expect(highlight('\x1b[37mfailed\x1b[0m')).toBe('\x1b[37mfailed\x1b[0m')
  })

  it('leaves a line the board already coloured alone (a firmware menu)', () => {
    const menu = '\x1b[2J\x1b[05;02H\x1b[1m  UEFI Boot Manager  \x1b[0m'
    expect(coloured(menu)).toBe(true)
    expect(highlight(menu)).toBe(menu)
    expect(segments(menu)).toEqual([{ text: menu, tone: null }])
  })

  it('splits a line into text and tone for a page, with the search\'s words between them', () => {
    expect(segments('mmc0: error -110 on read')).toEqual([
      { text: 'mmc0: ', tone: null }, { text: 'error', tone: 'error' }, { text: ' -110 on read', tone: null },
    ])
    expect(segments('nothing here')).toEqual([{ text: 'nothing here', tone: null }])
  })

  it('reads a line that says more than one thing by its strongest word', () => {
    expect(toneOf('warning: mmc timeout, read failed')).toBe('error')
    expect(toneOf('ok, deprecated option')).toBe('warn')
  })
})
