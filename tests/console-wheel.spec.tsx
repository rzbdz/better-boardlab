// @vitest-environment jsdom
/**
 * A wheel the boot strip cannot step to, handed to the console: the strip lies over xterm's scroller, so the log never
 * sees the wheel itself, and the console scrolls its own viewport by the distance the rail converted to pixels. This is
 * the half of the pass-through the rail's tests cannot see: the rail calls `spin`, and this is what `spin` does.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scrollViewport } from '../src/ui/console.tsx'

describe('the console scrolling by a wheel', () => {
  it('moves the viewport by the wheel\'s pixels, in either direction', () => {
    const viewport = { scrollTop: 500 }
    scrollViewport(viewport, 120)
    expect(viewport.scrollTop).toBe(620)
    scrollViewport(viewport, -48)
    expect(viewport.scrollTop).toBe(572)
  })

  it('does nothing without a viewport: a console whose xterm is not in the page yet', () => {
    expect(() => scrollViewport(null, 120)).not.toThrow()
  })

  it('is what the console\'s own wheel path uses, with the viewport it finds', () => {
    // The console passes its measured viewport here, so the box it scrolls is the same one xterm reads a person's
    // scroll from: a separate scroller would move nothing anyone sees.
    const source = readFileSync(join(process.cwd(), 'src/ui/console.tsx'), 'utf8')
    expect(source).toMatch(/wheel\(pixels\) \{[\s\S]{0,600}scrollViewport\(viewport \?\? el\.querySelector\('\.xterm-viewport'\), pixels\)/)
  })
})
