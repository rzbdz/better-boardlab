/**
 * The console's cover over a firmware's status display (src/ui/console-cover.ts): a stream that erases the screen before
 * every logged line is shown as a log with its lines kept, a screen a program draws on purpose (a boot menu, a pager on
 * the alternate screen) is shown as it draws it, and a sequence cut between two chunks is still read as one.
 *
 * The frames here are copied from a real board's serial log (a K3 UEFI firmware's debug output, a GRUB menu, an EFI
 * shell prompt and a pager), with the daemon's time stamps removed: what the cover must tell apart is exactly these.
 */
import { describe, expect, it } from 'vitest'
import { createCover, draws, lead } from '../src/ui/console-cover.ts'

/** The firmware's own frame: erase, clear the line, and print where the cursor is — what it does before every line. */
const status = (text: string) => `\x1b[2J\x1b[04D\x1b[=3h\x1b[2J\x1b[09D${text}\r\n`
/** The EFI shell's prompt frame, with a huge "go to the bottom" address. */
const SHELL_FRAME = '\x1b[!p\x1b]104\x07\x1b[?7h\x1b[1G\x1b[0J\x1b[6n\x1b[32766;32766H\x1b[6n'
/** A boot menu's frame: erase, then every element at an absolute address of a screen someone can see. */
const MENU_FRAME = '\x1b[2J\x1b[01;01H\x1b[0m\x1b[37m\x1b[40m\x1b[02;30HGNU GRUB  version 2.14\r\n\x1b[05;02H|\x1b[76C|\r\n'

/** The GRUB menu a K3 board prints at boot, as it sits in the host's serial log (the daemon's stamp removed). */
const GRUB_MENU = '\x1b[1m\x1b[37m\x1b[44m\x1b[05;03H*Bianbu LXQt UEFI                                                           \x1b[0m\x1b[36m\x1b[44m\x1b[01D\x1b[0m\x1b[37m\x1b[40m\x1b[0m\x1b[36m\x1b[44m\x1b[06;03H UEFI Firmware Settings                                                     \x1b[01D'
/** The GRUB text editor's screen, as the log keeps one line of it. */
const GRUB_EDITOR = '\x1b[01;01HUEFI EDIT grub.cfg                    ASCII                \x1b[0m\x1b[37m\x1b[40m\x1b[02;01H\x1b[?25l\x1b[0m\x1b[30m\x1b[47m\x1b[50;01H                                                                               \x1b[79D 1,1       194 Lines Read\x1b[34C|INS|   Help: Ctrl-E'

/**
 * A screen a program draws over the log cannot come back as the log lines it was stored as: each line of that log is
 * one `write` of the program's paint, so a backlog drawn line by line prints the paint — the cursor addresses, the
 * erases, the colours — as a column of text. A picture line comes back as the text painted into a screen instead.
 */
describe('a screen a program draws over the log', () => {
  it('is a picture: the menu comes back as its rows, not as its paint', () => {
    const cover = createCover(() => 24)
    const shown = cover.line(GRUB_MENU)
    expect(shown).toBe('  *Bianbu LXQt UEFI\n   UEFI Firmware Settings')
    expect(shown).not.toContain('\x1b')
  })

  it('is a picture for an editor too, its status line included', () => {
    const shown = createCover(() => 24).line(GRUB_EDITOR)
    expect(shown).toContain('UEFI EDIT grub.cfg')
    expect(shown).toContain('194 Lines Read')
    expect(shown).toContain('|INS|   Help: Ctrl-E')
    expect(shown).not.toContain('\x1b')
  })

  it('is told apart from a log line that carries modes and colour', () => {
    // A status display hiding the cursor and painting a row is a log line: covered, it is its text (its colour kept).
    const cover = createCover(() => 24)
    expect(cover.line('\x1b[?25l\x1b[0m\x1b[30m\x1b[47m  2,1  Unknown Command')).toContain('  2,1  Unknown Command')
  })

  it('paints nothing for a screen cleared and left blank', () => {
    expect(createCover(() => 24).line('\x1b[2J\x1b[01;01H\x1b[?25h\x1b[0m\x1b[30m\x1b[47m                \r\r')).toBe('')
  })
})

describe('what a stream draws', () => {
  it('reads a sequence off the start of a string, and says when one has not finished arriving', () => {
    expect(lead('\x1b[05;02Hrest')).toMatchObject({ kind: 'csi', params: '05;02', final: 'H', raw: '\x1b[05;02H' })
    expect(lead('\x1b[?1049h')).toMatchObject({ kind: 'csi', params: '?1049', final: 'h' })
    expect(lead('\x1b]104\x07x')).toMatchObject({ kind: 'esc', raw: '\x1b]104\x07' })
    expect(lead('\x1b[05;0')).toEqual({ incomplete: '\x1b[05;0' })
    expect(lead('\x1b')).toEqual({ incomplete: '\x1b' })
    expect(lead('plain')).toBeNull()
  })

  it('never holds an escape sequence it knows does not finish, so a stream cannot go silent', () => {
    // A charset select (`ESC % G`, UTF-8 mode) has intermediates and a final byte: it is a sequence with a normal end.
    expect(lead('\x1b%Ghello')).toMatchObject({ kind: 'esc', raw: '\x1b%G' })
    const cover = createCover()
    expect(cover.text('\x1b%Ghello\r\n')).toBe('\x1b%Ghello\r\n')
    expect(cover.text('next\r\n')).toBe('next\r\n')
  })

  it('drops a lone screen erase, even when only a newline follows it', () => {
    const cover = createCover()
    // A status display that clears and draws nothing: the erase is noise. Printing `CSI 2J` to a real screen would
    // erase the whole scrollback for a line that shows nothing at all.
    expect(cover.text('\x1b[2J\x1b[K\r\nPROGRESS CODE: V01040001\r\n')).toBe('\r\nPROGRESS CODE: V01040001\r\n')
    expect(cover.text('\x1b[2J \r\nInstall method\r\n')).toBe(' \r\nInstall method\r\n')
    // A fresh stream is a fresh screen: what the last one left half-said (an alt screen, half a sequence) is not this
    // one's, or a drop inside an alt screen would keep every later clear forever.
    cover.text('\x1b[?1049h')
    cover.reset()
    expect(cover.text('\x1b[2Jtext\r\n')).toBe('text\r\n')
  })

  it('tells a screen being drawn from a line being logged', () => {
    // A cursor sent somewhere, a display erased, a screen switched: the line is a picture.
    expect(draws(MENU_FRAME)).toBe(true)
    expect(draws(SHELL_FRAME)).toBe(true)
    expect(draws('\r  Boot in  3 second(s)')).toBe(true)
    // Colour and modes are not drawing: the line is logged, in colour.
    expect(draws('\x1b[0m\x1b[37m\x1b[40mLoading Linux 6.18.3-generic ...')).toBe(false)
    expect(draws('\x1b[?2004hroot@k3:~# ')).toBe(false)
    expect(draws('InstallProtocolInterface: D3B36F2B')).toBe(false)
  })
})

describe('a status display read as a log', () => {
  it('keeps every logged line and drops the erases around them', () => {
    const cover = createCover(() => 24)
    const out = cover.text(status('PROGRESS CODE: V01040001 I0') + status('InstallProtocolInterface: X') + status('Start : 20C00000'))
    expect(out).toBe('PROGRESS CODE: V01040001 I0\r\nInstallProtocolInterface: X\r\nStart : 20C00000\r\n')
  })

  it('does not let a firmware scroll to a bottom nobody has reach the screen', () => {
    const cover = createCover(() => 24)
    const out = cover.text(SHELL_FRAME + 'Bianbu 4.0.8 k3 ttyS0\r\n')
    expect(out).not.toContain('\x1b[32766;32766H')
    // Everything else of the prompt is what the shell said, and the line it printed follows.
    expect(out).toBe('\x1b[!p\x1b]104\x07\x1b[?7h\x1b[1GBianbu 4.0.8 k3 ttyS0\r\n')
  })

  it('keeps nothing of a screen clear that a hundred lines depend on, and nothing else is lost', () => {
    const cover = createCover(() => 24)
    const lines = Array.from({ length: 100 }, (_, index) => `SetUefiImageMemoryAttributes - 0x${index.toString(16)}`)
    const out = cover.text(lines.map(status).join(''))
    expect(out.split('\r\n').filter(Boolean)).toEqual(lines)
    expect(out).not.toContain('\x1b[2J')
  })
})

describe('a screen a program draws', () => {
  it('passes a boot menu through exactly, erase and all, because it positions what it draws', () => {
    const cover = createCover(() => 24)
    const out = cover.text(MENU_FRAME)
    expect(out).toBe(MENU_FRAME)
  })

  it('passes a pager on the alternate screen untouched, even plain erases', () => {
    const cover = createCover(() => 24)
    const frame = '\x1b[?1049h\x1b[2Jmore text\x1b[2J\x1b[H\x1b[?1049l'
    expect(cover.text(frame)).toBe(frame)
    // After leaving it, a status display's erases are covered again.
    expect(cover.text(status('back'))).toBe('back\r\n')
  })

  it('holds an erase while the stream pauses after it, and shows it once the redraw arrives', () => {
    const cover = createCover(() => 24)
    expect(cover.text('\x1b[2J')).toBe('')
    expect(cover.text('\x1b[02;30H')).toBe('\x1b[2J\x1b[02;30H')
  })
})

describe('a stream cut between chunks', () => {
  it('reads a sequence split across chunks as one sequence', () => {
    const cover = createCover(() => 24)
    // The shell's frame split in the middle of its huge address and of its OSC.
    const frame = SHELL_FRAME
    let out = ''
    for (const piece of [frame.slice(0, 5), frame.slice(5, 20), frame.slice(20, 41), frame.slice(41)])
      out += cover.text(piece)
    expect(out).not.toContain('\x1b[32766;32766H')
    expect(out).toBe('\x1b[!p\x1b]104\x07\x1b[?7h\x1b[1G')
  })

  it('keeps a split colour sequence, which is a logged line in colour', () => {
    const cover = createCover(() => 24)
    expect(cover.text('\x1b[0') + cover.text('m\x1b[37mU-Boot')).toBe('\x1b[0m\x1b[37mU-Boot')
  })
})
