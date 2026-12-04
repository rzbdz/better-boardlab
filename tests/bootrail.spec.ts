// @vitest-environment jsdom
/** A boot's date in the rail's list: read where the console's backend puts the time, not only in the common form. */
import { describe, expect, it } from 'vitest'
import { bootTime } from '../src/ui/bootrail.tsx'

describe('a boot\'s date', () => {
  it('is read from the backend\'s own stamp when the console reported one, and from the common form otherwise', () => {
    // The common form, for a console that stamps nothing of its own.
    expect(bootTime('[2026-12-03 08:15:00] U-Boot SPL 2024.01')).toBe('2026-12-03 08:15:00')
    // The backend's own: here unframed, with a three-letter month; the common form sees nothing in it.
    const own = 'Dec 03 08:15:00 U-Boot SPL 2024.01'
    expect(bootTime(own)).toBeUndefined()
    expect(bootTime(own, '^(\\w{3} \\d\\d \\d\\d:\\d\\d:\\d\\d) ')).toBe('Dec 03 08:15:00')
    // A line the pattern does not match still falls back to the common form, and an unusable pattern is not used at all.
    expect(bootTime('[2026-12-03 08:15:00] Linux version 6.18', '^nomatch ')).toBe('2026-12-03 08:15:00')
    expect(bootTime(own, '(?<=x)y')).toBeUndefined()
  })
})
