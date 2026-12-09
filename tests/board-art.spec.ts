/**
 * Which drawing a board's model gets (frontends/liquid-modern/art.ts): the rules ignore case, spaces and symbols, and a drawing
 * that names a SoC takes only that SoC's boards. No drawing here is read from disk: what matters is the choice, and a
 * distribution that ships no drawings carries the file with no rules at all.
 */
import { describe, expect, it } from 'vitest'
import { boardArt } from '../frontends/liquid-modern/art.ts'

describe("a board's drawing", () => {
  it('does not care how a model spells its spaces, dashes or underscores', () => {
    for (const model of ['k1-x MUSE-Card', 'k1x_muse_card', 'k1-muse-card', 'MUSE Card', 'k1.x muse/card']) {
      expect(boardArt(model, 'k1')?.large).toBe('assets/muse-card.png')
    }
  })

  it('takes the SoC a board reports, and its model\'s own leading word when it reports none', () => {
    expect(boardArt('k1-x MUSE-Card', 'k1')?.large).toBe('assets/muse-card.png')
    expect(boardArt('k1x_bpi_f3')?.large).toBe('assets/bpi-f3.png')
    expect(boardArt('carrier-com260', 'k3')?.large).toBe('assets/com260.png')
  })

  it("never puts a board on another SoC's drawing that happens to share a word", () => {
    expect(boardArt('k3 musecard', 'k3')).toBeNull()
    expect(boardArt('k2-muse-card', 'k2')).toBeNull()
    expect(boardArt('k1-com260', 'k1')).toBeNull()
    expect(boardArt('k1-x_pico', 'k1')).toBeNull()
    expect(boardArt('k1_deb1', 'k1')).toBeNull()
    // The pico/deb1 drawing is the K3 carrier's: a K3 board with the words gets it, a board of another SoC does not.
    expect(boardArt('k3-pico-itx', 'k3')?.large).toBe('assets/pico-deb1.png')
    expect(boardArt('k1-x_pico', 'k3')).toBeNull()
  })

  it('keeps the older drawings where they were', () => {
    expect(boardArt('pico', 'k3')?.large).toBe('assets/pico-deb1.png')
    expect(boardArt('k3_deb1', 'k3')?.large).toBe('assets/pico-deb1.png')
    expect(boardArt('com260', 'k3')?.large).toBe('assets/com260.png')
    // A model with no SoC word of its own is still a K3 board when the board says so; with nothing to go on, no drawing.
    expect(boardArt('com260')).toBeNull()
  })

  it('gives a model it has nothing for no drawing at all', () => {
    expect(boardArt('k1-custom-carrier', 'k1')).toBeNull()
    expect(boardArt(null, 'k1')).toBeNull()
    expect(boardArt('')).toBeNull()
  })
})
