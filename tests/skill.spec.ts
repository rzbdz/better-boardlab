/**
 * The skill's warning about measuring a suspend (feedback #52): the kernel stamps a serial line with monotonic time,
 * and that clock does not advance while the board is suspended — a suspend that lasted twelve seconds can look like
 * two milliseconds in dmesg, because the wake-up lines are printed right after the sleep's last line. An agent that
 * does not know this concludes "it never entered D2" from the print gap. The duration is the wall clock's (the
 * journal's, or when the host read the two lines), and whether the SoC suspended at all is read from a register —
 * facts of the SoC and the SDK, which the skill asks `boardlab guidance` for rather than writing here.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const skill = readFileSync(join(process.cwd(), 'skills/boardlab/SKILL.md'), 'utf8')
const section = () => {
  const part = skill.split('\n## ').find(text => text.startsWith('测休眠和唤醒'))
  expect(part, 'the skill has a section on measuring a suspend').toBeDefined()
  return part!
}

describe('the skill on measuring a suspend', () => {
  it('says the kernel stamp does not advance during suspend, so it cannot time one', () => {
    const text = section()
    expect(text).toMatch(/单调时间/)
    expect(text).toMatch(/不前进/)
    // The wrong conclusion an agent draws from the print gap, named so it is recognised.
    expect(text).toMatch(/dmesg 相邻两行/)
    expect(text).toMatch(/没进 D2/)
  })

  it('says how to time one instead: the wall clock, on the board or where the host read the lines', () => {
    const text = section()
    expect(text).toMatch(/journalctl -b -o short-precise/)
    expect(text).toMatch(/PM: suspend entry/)
    expect(text).toMatch(/主机侧/)
    expect(text).toMatch(/boardlab help logs/)
  })

  it("leaves the SoC's own facts to its notes, and says both layers answer them", () => {
    const text = section()
    expect(text).toMatch(/boardlab guidance --soc <soc>/)
    expect(text).toMatch(/boardlab guidance --sdk <sdk>/)
    // No register value, SoC name or image quirk of this site's boards: those are the notes' to give.
    expect(text).not.toMatch(/0x[0-9A-Fa-f]{6,}/)
    expect(text).not.toMatch(/K3|K1|SpacemiT|spacemit/)
  })
})
