/**
 * What a serial console *draws* and what it *logs*.
 *
 * Some firmware uses the terminal as a full-screen status display while it logs: almost every debug line is preceded by
 * "erase the display", and the line is written wherever the cursor then is — often the bottom, because the firmware
 * addresses a screen taller than the one a console shows. Over a serial wire that is a screen being repainted; read as
 * a log in a console it is a screen wiped several times a second, one line at the bottom and blank rows above it.
 * A program that redraws a screen on purpose (a boot menu, an editor) is a different thing: it erases and then
 * *positions* what it draws where the screen can show it, and the console must leave it alone.
 *
 * So, on a stream that is not on the alternate screen, an erase (`CSI J`, what clears a display) is kept only when the
 * stream follows it with a cursor address the visible screen can hold (`CSI H`/`f`/`d`) or a switch to the alternate
 * screen; an erase followed by ordinary text or anything else was a status display clearing itself before printing, and
 * everything of that frame up to the text is dropped, so the text becomes another line of a log. A cursor address the
 * screen cannot hold (`CSI 32766;32766H`) is dropped on its own — a real terminal lands it on the bottom row and the
 * next line would overwrite that row for good. On the alternate screen (a pager, an editor) everything is passed
 * through untouched: that program owns the screen.
 *
 * Nothing here knows which board or firmware prints what; it reads the stream's own shapes.
 */

/** One escape sequence at the start of a string. */
export interface Sequence {
  /** The sequence exactly as it came. */
  raw: string
  kind: 'csi' | 'esc'
  /** CSI parameter bytes (`05;02`). */
  params: string
  /** CSI intermediate bytes (`!`, `$` …). */
  inter: string
  /** CSI's final byte (`H`, `J`, `m` …), or an ESC sequence's last character. */
  final: string
}

const CSI = /^\x1b\[([\x30-\x3f]*)([\x20-\x2f]*)([\x40-\x7e])/
/** A control string (`OSC`, `DCS`, `SOS`, `PM`, `APC`) runs to `BEL` or `ESC \`. */
const STRING = /^\x1b[\]PX^_](?:[^\x07\x1b]|\x1b(?!\\))*(?:\x07|\x1b\\)/
/**
 * `ESC` with optional intermediate bytes (`( ) # %`) and a final byte, a charset select (`ESC % G`) included. A `[`
 * starts a CSI, never this; and a final byte cannot be another escape's introducer or its `[`.
 */
const ESCAPE = /^\x1b[\x20-\x2f]*[\x30-\x5a\x5c-\x7e]/

/**
 * The escape sequence `text` starts with, `null` when it starts with ordinary text, or `{ incomplete }` when it starts
 * with one that is still arriving (it is held until the next chunk).
 */
export function lead(text: string): Sequence | { incomplete: string } | null {
  if (!text.startsWith('\x1b')) return null
  if (text.length === 1) return { incomplete: text }
  let match = CSI.exec(text)
  if (match) return { raw: match[0], kind: 'csi', params: match[1]!, inter: match[2]!, final: match[3]! }
  match = STRING.exec(text)
  if (match) return { raw: match[0], kind: 'esc', params: '', inter: '', final: '' }
  // A control string with no end yet: held. `ESC ]` with nothing after it is the same.
  if (/^\x1b[\]PX^_]/.test(text)) return { incomplete: text }
  match = ESCAPE.exec(text)
  if (match) return { raw: match[0], kind: 'esc', params: '', inter: '', final: match[0].slice(-1) }
  // `ESC [` and its parameters with no final byte yet, or any other sequence still arriving.
  if (/^\x1b\[[\x30-\x3f]*[\x20-\x2f]*$/.test(text)) return { incomplete: text }
  return { incomplete: text.slice(0, 2) }
}

/** A CSI sequence's numeric parameters: `05;02` → `[5, 2]`, an empty parameter is 1 (the default every one of them has). */
const numbers = (params: string) => params.replace(/^[?>=<]/, '').split(';').map(value => value === '' ? 1 : Number(value) || 1)
/** The private prefix of a CSI sequence (`?` in `CSI ? 1049 h`). */
const prefix = (params: string) => params.match(/^[?>=<]/)?.[0] ?? ''

/** An erase of the display (`CSI J`), which is what a status display wipes before each line. */
const erase = (s: Sequence) => s.kind === 'csi' && s.inter === '' && s.final === 'J'
const altScreen = (s: Sequence) => s.kind === 'csi' && prefix(s.params) === '?' && s.final === 'h' && ['47', '1047', '1049'].includes(s.params.slice(1))
const leavesAlt = (s: Sequence) => s.kind === 'csi' && prefix(s.params) === '?' && s.final === 'l' && ['47', '1047', '1049'].includes(s.params.slice(1))
/** Whether a sequence puts the cursor at a row and column (`CSI H`, `f`, `d`). */
const address = (s: Sequence) => s.kind === 'csi' && s.inter === '' && prefix(s.params) === '' && (s.final === 'H' || s.final === 'f' || s.final === 'd')
/**
 * An address the visible screen can hold — what a redraw on purpose starts with (`CSI 05;02 H`). A huge one
 * (`CSI 32766;32766 H`, a firmware scrolling to a bottom it thinks exists) is not: a terminal clamps it to the last row
 * and everything printed after it overwrites that row.
 */
const visible = (s: Sequence, rows: number) => address(s) && numbers(s.params)[0]! <= rows
/** Moves and erases that shape a screen: a line starting with one is a picture, not a logged line. */
const DRAWS = /^[ABCDEFGHJKSTdfG`']$/

/**
 * What a line draws, when it draws a screen rather than logging it: a picture painted into a screen the console shows
 * (a menu, an editor, a pager), or a status display whose frame is painted on a screen taller than this console's (its
 * text lands on a row nobody can see). Null when the line is a log line, whatever sequences it carries.
 */
function shapeOf(line: string, rows: number): 'picture' | null {
  let rest = line
  // Colours and modes before anything else are not drawing; the line is still being read as a log.
  while (rest.startsWith('\x1b')) {
    const seq = lead(rest)
    if (!seq || 'incomplete' in seq) return null
    if (seq.kind === 'csi' && (seq.final === 'm' || seq.inter !== '' || (prefix(seq.params) !== '' && (seq.final === 'h' || seq.final === 'l')))) { rest = rest.slice(seq.raw.length); continue }
    break
  }
  if (!rest.startsWith('\x1b')) return null
  const seq = lead(rest)
  if (!seq || 'incomplete' in seq) return null
  // The alternate screen is a program's own: whatever it paints there is a picture.
  if (altScreen(seq) || leavesAlt(seq)) return 'picture'
  if (seq.kind !== 'csi') return null
  // An address no screen here holds is a firmware scrolling to a bottom it does not have, not a picture.
  if (address(seq) && !visible(seq, rows)) return null
  if (!address(seq) && !erase(seq)) return null
  // An erase or an address: a picture paints again where a screen can show it before it prints anything. A clear
  // followed only by a row set (`CSI 06;01H`) is a status display placing its text, whose text says it is a log line.
  let next = rest.slice(seq.raw.length), addressSeen = address(seq) && visible(seq, rows)
  const cols: number[] = []
  while (next.startsWith('\x1b')) {
    const more = lead(next)
    if (!more || 'incomplete' in more) break
    if (more.kind === 'csi' && address(more)) {
      if (!visible(more, rows)) return null
      if (addressSeen) { cols.push(numbers(more.params)[1] ?? 1); if (cols.length >= 2) return 'picture' }
      addressSeen = true
    } else if (!more || (more.kind === 'csi' && more.final === 'm')) { /* colour is part of it */ }
    else if (more.kind === 'csi' && !addressSeen && erase(more)) { /* a second clear is still the display's own */ }
    else if (more.kind === 'csi' && ['h', 'l'].includes(more.final)) { /* modes and the cursor's visibility */ }
    else return null
    next = next.slice(more.raw.length)
  }
  return addressSeen ? 'picture' : null
}

/**
 * Whether a line starts by drawing a screen — the cursor moved or the display erased or cleared — rather than by being
 * logged. Such a line is a picture whose position matters, so a console that stamps each line with its time does not
 * stamp it. Colour changes, bracket modes and the like are not drawing: `\x1b[0mA boot loader` is a logged line in colour.
 */
export function draws(line: string): boolean {
  if (line.startsWith('\r') || line.startsWith('\b')) return true
  let rest = line
  while (rest.startsWith('\x1b')) {
    const seq = lead(rest)
    if (!seq || 'incomplete' in seq) return false
    if (seq.kind === 'csi' && (altScreen(seq) || leavesAlt(seq))) return true
    if (seq.kind === 'csi' && prefix(seq.params) === '' && DRAWS.test(seq.final)) return true
    // A mode (the cursor hidden, bracket-paste on) or a colour is not a picture by itself: the text after it is a log
    // line's, in colour. Only a move, an erase or a screen switch makes a line a picture.
    if (seq.kind === 'csi' && ['m', 'h', 'l', 'n', 'p', 'q', 'r'].includes(seq.final)) { rest = rest.slice(seq.raw.length); continue }
    if (seq.kind === 'esc') { rest = rest.slice(seq.raw.length); continue }
    return false
  }
  return false
}

/**
 * A cover over one console's stream. It keeps the alternate-screen depth, a sequence cut between two chunks, and the
 * sequences of a frame it is deciding about: a frame is everything from an erase (or an address a screen cannot hold)
 * up to the text it prints or the visible address that makes it a drawing.
 */
export interface Cover {
  /** What of the stream to show: the same bytes without a status display's erases, deliberate redraws kept. */
  text(data: string): string
  /** A new stream (a reconnect): whatever the last one left half-said is not this one's. */
  reset(): void
  /**
   * A backlog line, as what a person would see of it: a firmware's status-display frame (erase, then text where the
   * paint put the cursor) is a log line once covered; a screen a program drew over the log (a menu, an editor, a
   * pager) comes back as the text painted into a screen `rows` tall, the stream's own frame sequences gone — over a
   * console's log, those sequences print its picture as a column of text.
   */
  line(line: string): string
}

export function createCover(rows: () => number = () => 24): Cover {
  let alt = 0
  /** Bytes waiting for the rest of a sequence cut between chunks. */
  let held = ''
  /** The sequences of a frame whose verdict is not in yet. */
  let frame = ''
  return {
    reset() { alt = 0; held = ''; frame = '' },
    line(raw: string): string {
      // A log line (and a status display's frame, which is a log line once covered) is covered the way the live stream
      // covers it. A line that paints a screen comes back as the picture it painted.
      // A picture that paints nothing visible (a screen cleared and left blank) is nothing a log shows.
      if (shapeOf(raw, rows()) === 'picture') return paint(raw, rows())
      return this.text(raw)
    },
    text(data: string): string {
      let rest = held + data
      held = ''
      let out = ''
      while (rest.length) {
        if (rest.startsWith('\x1b')) {
          const seq = lead(rest)
          if (!seq || 'incomplete' in seq) { held = rest; break }
          rest = rest.slice(seq.raw.length)
          if (altScreen(seq)) alt++
          else if (leavesAlt(seq)) alt = Math.max(0, alt - 1)
          // A screen switch is part of whatever frame it comes in, and decides that frame is a picture.
          const switchScreen = altScreen(seq) || leavesAlt(seq)
          if (frame) {
            // A frame whose verdict is not in: a visible address or a screen switch says it was a picture (keep all of
            // it); anything else is still part of the frame, until text says it was a status display printing.
            if (visible(seq, rows()) || switchScreen) { out += frame + seq.raw; frame = '' }
            else frame += seq.raw
          } else if (address(seq) && alt === 0 && !visible(seq, rows())) { /* an address nobody can show */ }
          else if (switchScreen) out += seq.raw
          else if (erase(seq) && alt === 0) frame = seq.raw
          else out += seq.raw
          continue
        }
        const next = rest.indexOf('\x1b')
        const plain = next < 0 ? rest : rest.slice(0, next)
        // Text (or a line feed with nothing on it) says a held frame was a status display clearing itself: the frame
        // was noise and is dropped. A frame only survives when a visible address or a screen switch made it a picture
        // (above); a lone `CSI 2J` is never printed, because on a real screen it would erase the whole scrollback.
        frame = ''
        out += plain
        rest = next < 0 ? '' : rest.slice(next)
      }
      return out
    },
  }
}

/** What a screen looks like after a line of the stream has painted on it: a grid of cells, `rows` tall. */
interface Screen { rows: string[][], row: number, col: number }

/** A CSI sequence's parameters in screen terms: the first two numbers, an empty one as its default. */
const at = (s: Sequence) => { const [row, col] = numbers(s.params); return { row: row ?? 1, col: col ?? 1 } }

/**
 * A line of a stream painted into a screen `rows` tall and as wide as the widest of it: what a person watching the
 * stream would see of that line where the console shows it. Every shaping sequence is honoured (moves, row and column
 * sets, clears, scrolls, the alternate screen as a screen of its own); colour is dropped, because the line comes back
 * to a console that draws its own. The picture is what the line painted, trimmed — a screen's blank rows carry nothing
 * a person needs above it.
 */
function paint(raw: string, rows: number): string {
  const cols = 80
  const blank = () => Array.from({ length: rows }, () => Array<string>(cols).fill(' '))
  let screen: Screen = { rows: blank(), row: 0, col: 0 }
  let saved = screen
  let rest = raw
  const put = (text: string) => {
    for (const ch of text) {
      if (ch === '\r') { screen.col = 0; continue }
      if (ch === '\n') { screen.row = Math.min(rows - 1, screen.row + 1); continue }
      if (ch === '\b') { screen.col = Math.max(0, screen.col - 1); continue }
      if (ch === '\x07' || ch === '\t') { if (ch === '\t') screen.col = Math.min(cols - 1, (Math.floor(screen.col / 8) + 1) * 8); continue }
      if (screen.col >= cols) { screen.col = 0; screen.row = Math.min(rows - 1, screen.row + 1) }
      screen.rows[screen.row]![screen.col] = ch
      screen.col++
    }
  }
  while (rest.length) {
    if (!rest.startsWith('\x1b')) {
      const next = rest.indexOf('\x1b')
      put(next < 0 ? rest : rest.slice(0, next))
      rest = next < 0 ? '' : rest.slice(next)
      continue
    }
    const seq = lead(rest)
    if (!seq || 'incomplete' in seq) break
    rest = rest.slice(seq.raw.length)
    if (seq.kind !== 'csi') continue
    const { row, col } = at(seq)
    const privateMode = prefix(seq.params) === '?'
    switch (seq.final) {
      case 'H': case 'f': screen.row = Math.min(rows - 1, Math.max(0, (row || 1) - 1)); screen.col = Math.min(cols - 1, Math.max(0, (col || 1) - 1)); break
      case 'd': screen.row = Math.min(rows - 1, Math.max(0, (row || 1) - 1)); break
      case 'G': case '`': screen.col = Math.min(cols - 1, Math.max(0, (row || 1) - 1)); break
      case 'A': screen.row = Math.max(0, screen.row - (row || 1)); break
      case 'B': screen.row = Math.min(rows - 1, screen.row + (row || 1)); break
      case 'C': screen.col = Math.min(cols - 1, screen.col + (row || 1)); break
      case 'D': screen.col = Math.max(0, screen.col - (row || 1)); break
      case 'J':
        // 2 (or a bare `J` from the top) is the whole screen; 0 clears from here on; 1 clears up to here.
        if (row === 2 || row === 3) screen.rows = blank()
        else if (row === 0) { for (let c = screen.col; c < cols; c++) screen.rows[screen.row]![c] = ' '; for (let r = screen.row + 1; r < rows; r++) screen.rows[r] = Array<string>(cols).fill(' ') }
        else { for (let r = 0; r < screen.row; r++) screen.rows[r] = Array<string>(cols).fill(' '); for (let c = 0; c <= screen.col && c < cols; c++) screen.rows[screen.row]![c] = ' ' }
        break
      case 'K':
        if (row === 2) screen.rows[screen.row] = Array<string>(cols).fill(' ')
        else if (row === 0) for (let c = screen.col; c < cols; c++) screen.rows[screen.row]![c] = ' '
        else for (let c = 0; c <= screen.col && c < cols; c++) screen.rows[screen.row]![c] = ' '
        break
      case 'm': break
      case 'h': case 'l':
        // The alternate screen is a screen of its own: a program that opens it paints there and leaves the log under it.
        if (privateMode && ['47', '1047', '1049'].includes(seq.params.slice(1))) {
          if (seq.final === 'h') { saved = screen; screen = { rows: blank(), row: 0, col: 0 } }
          else screen = saved
        }
        break
      case 'S': screen.rows.shift(); screen.rows.push(Array<string>(cols).fill(' ')); break
      default: break
    }
  }
  // A screen is `cols` wide; the picture is what of it a person reads, without the blanks a terminal's width leaves.
  const painted = screen.rows.map(line => line.join('').trimEnd())
  while (painted.length && !painted[0]!.trim()) painted.shift()
  while (painted.length && !painted[painted.length - 1]!.trim()) painted.pop()
  return painted.join('\n')
}
