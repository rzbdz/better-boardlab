/**
 * The skill's model of a board (feedback #135): a board is shared, temporary and one-off — the system on it is a debug
 * system an agent booted, with nothing long-running to keep. With no data or artifacts to collect, reset is the
 * cleanup: leftover processes, temporary scripts and test loops are gone after it, so an agent need not inspect the
 * process tree or clean up piece by piece. Only when logs or artifacts must be kept, or something must keep running,
 * is there anything to collect or arrange first.
 */
const intro = () => {
  const end = skill.search(/\n## /)
  return end < 0 ? skill : skill.slice(0, end)
}

describe('the skill on what a board is', () => {
  it('says a board is one-off, and its system is a temporary debug system with nothing to keep', () => {
    const text = intro()
    expect(text).toMatch(/一次性的/)
    expect(text).toMatch(/共享、临时/)
    expect(text).toMatch(/临时起的调试系统/)
    expect(text).toMatch(/没有长期运行的需求/)
  })

  it('says reset is the cleanup: processes, temporary scripts and test loops go with it', () => {
    const text = intro()
    expect(text).toMatch(/复位就是 `reset`/)
    expect(text).toMatch(/进程/)
    expect(text).toMatch(/临时脚本/)
    expect(text).toMatch(/测试循环/)
    expect(text).toMatch(/不用去查进程树/)
  })

  it('says to collect first or make an arrangement only when logs, artifacts or long-running work matter', () => {
    const text = intro()
    expect(text).toMatch(/保留日志\/产物/)
    expect(text).toMatch(/长期/)
  })
})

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

/**
 * The skill's recipe for a board whose own system no longer boots (feedback #59): a kernel swapped into the board's
 * `/boot` panics before it can mount its rootfs, and a UEFI Shell cannot fix it because the bootfs is read-only. The
 * skill now says to boot a *clean* SDK from RAM (an initramfs of its own, not the tree being changed) and mount the
 * board's partition there to put the file back. The recipe is the same whatever the board: which SDK is the clean one
 * and how its system brings up a shell is the site's and the SDK's to report, so the test keeps those words out.
 */
const rescue = () => {
  const part = skill.split('\n## ').find(text => text.startsWith('救砖'))
  expect(part, 'the skill has a section on rescuing a board that will not boot').toBeDefined()
  return part!
}

describe('the skill on rescuing a board that will not boot', () => {
  it('says to boot a clean SDK from RAM rather than flash the board or edit it from the UEFI Shell', () => {
    const text = rescue()
    expect(text).toMatch(/干净的/)
    expect(text).toMatch(/boardlab boot <板> --sdk <sdk>/)
    expect(text).toMatch(/boardlab download <板>/)
    expect(text).toMatch(/UEFI Shell/)
    expect(text).toMatch(/Write protected/)
  })

  it('says to mount the board partition in that SDK system and put the file back, then reset to it', () => {
    const text = rescue()
    expect(text).toMatch(/mount <板载 rootfs 分区> \/mnt/)
    expect(text).toMatch(/\.orig/)
    expect(text).toMatch(/umount/)
    expect(text).toMatch(/boardlab reset <板>/)
  })

  it("leaves which SDK is the clean one and how its shell comes up to the site and the SDK", () => {
    const text = rescue()
    expect(text).toMatch(/boardlab guidance/)
    expect(text).toMatch(/lab\.sdks/)
    // No SDK id, board name, partition device or site-specific step: those belong to the layer that owns them.
    expect(text).not.toMatch(/k2-clean|k1x|upstream-k3|spacemit|bianbu/i)
    expect(text).not.toMatch(/\/dev\/sd[a-z]/)
  })
})

/**
 * The skill on what a reset guarantees (feedback #60): an agent reset a board and waited for a download device, which a
 * reset never promised. A reset only tries the board's own boot, and whether it got there is read on the console; a
 * board that must stop in its download mode is put there with download (fastboot is that command's old name), never
 * with reset. The lab's own mechanism for booting a strapped board's media is not a guarantee and stays out of it.
 */
const guarantees = () => {
  const part = skill.split('\n').find(text => text.startsWith('- `reset`'))
  expect(part, 'the skill has a line on what reset does').toBeDefined()
  return part!
}

describe('the skill on what a reset guarantees', () => {
  it("says a reset only tries the board's own boot, and that the console says whether it got there", () => {
    const text = guarantees()
    expect(text).toMatch(/尽力/)
    expect(text).toMatch(/不保证/)
    expect(text).toMatch(/看串口确认/)
  })

  it("names what a reset does instead of booting, and the list's line as where it goes", () => {
    const text = guarantees()
    expect(text).toMatch(/停在 boot ROM/)
    expect(text).toMatch(/中途失败/)
    expect(text).toMatch(/「复位：」/)
  })

  it('sends a board that must stop in download mode to download, not reset', () => {
    const text = guarantees()
    expect(text).toMatch(/一定停在下载/)
    expect(text).toMatch(/`download`/)
    expect(text).toMatch(/不要拿 `reset` 代替/)
    // The lab's way around a strapped download mode is a mechanism, not a promise: the skill names where to read it,
    // and keeps any one lab's name for it out.
    expect(text).not.toMatch(/brom|rom-handoff|media-handoff/)
  })
})

/**
 * The skill on debugging a boot or a flash (feedback #130): a flash or an SDK boot is a sequence of commands run by the
 * backend, and an agent trying to find out why it is slow or which command failed had to guess. The skill points at the
 * generic hooks (a run's complete log with times and tool names, the console's own times, --dry-run, booting files one
 * supplies, --break, --plan/--partitions/--flasher) and leaves the backend's own mechanisms to guidance and the backend's
 * docs.
 */
const flashDebug = () => {
  const start = skill.indexOf('**调试一次启动/刷机')
  expect(start, 'the skill has a paragraph on debugging a boot or flash').toBeGreaterThanOrEqual(0)
  const rest = skill.slice(start)
  const end = rest.search(/\n## /)
  return end < 0 ? rest : rest.slice(0, end)
}

describe('the skill on debugging a boot or flash', () => {
  it('says where a run\'s commands and times come from, and how to line them up with the console', () => {
    const text = flashDebug()
    expect(text).toMatch(/history <board> --kind flash --verbose --timestamps/)
    expect(text).toMatch(/history <board> --kind boot --verbose --timestamps/)
    expect(text).toMatch(/boardlab log <board> --timestamps/)
    expect(text).toMatch(/--dry-run/)
    expect(text).toMatch(/boardlab flash <board> --sdk <sdk> --dry-run/)
  })

  it('names the generic hooks for a custom boot, a stop point and a single partition or tool', () => {
    const text = flashDebug()
    expect(text).toMatch(/boardlab boot <board> <本机文件>/)
    expect(text).toMatch(/--break <名字>/)
    expect(text).toMatch(/--no-reset/)
    expect(text).toMatch(/--plan/)
    expect(text).toMatch(/--partitions a,b/)
    expect(text).toMatch(/--flasher <工具>/)
  })

  it("leaves a backend's own mechanisms to guidance, module docs and names no vendor, tool or host path", () => {
    const text = flashDebug()
    expect(text).toMatch(/boardlab guidance --soc <soc>/)
    expect(text).toMatch(/boardlab guidance --sdk <sdk>/)
    expect(text).toMatch(/boardlab docs/)
    expect(text).toMatch(/boardlab docs <模块>\/<页>/)
    expect(text).not.toMatch(/goflash|spacemit|\bK3\b/i)
    expect(text).not.toMatch(/ssh \d+\.\d+\.\d+\.\d+/)
  })
})

/**
 * The skill's help section names `boardlab docs`: the help pages modules report (how a flash or boot runs, where its
 * debug hooks and logs are), by module. The command is generic: no module, tool or host is named here.
 */
describe('the skill on module help pages (boardlab docs)', () => {
  const helpSection = () => {
    const start = skill.indexOf('## 不知道某个参数怎么用')
    expect(start, 'the skill has a help section').toBeGreaterThanOrEqual(0)
    const rest = skill.slice(start + 1)
    const end = rest.search(/\n## /)
    return end < 0 ? rest : rest.slice(0, end)
  }

  it('lists and reads module mechanics docs by module or by page', () => {
    const text = helpSection()
    expect(text).toMatch(/boardlab docs --module <模块>/)
    expect(text).toMatch(/boardlab docs <模块>\/<页>/)
  })

  it('names no flasher, vendor tool or SoC', () => {
    const lines = helpSection().split('\n').filter(line => /boardlab docs/.test(line)).join('\n')
    expect(lines).toMatch(/boardlab docs/)
    expect(lines).not.toMatch(/goflash|spacemit|boardctrl|\bK3\b/i)
  })
})
