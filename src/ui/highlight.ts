/**
 * Does a serial log say how a line went — `error`, `failed`, `[ OK ]`, `warning` — so a person reading it at a glance
 * sees a build's complaints without reading every line? The words are a kernel's, a boot loader's, an init system's
 * and a build tool's (see `WORDS`): nothing here names a vendor or a product, so a board nobody has seen reads the
 * same.
 *
 * Two ways to draw one answer: a terminal (`highlight`) puts colour around just the word, and a page that draws its own
 * elements (`segments`) gets the line split into text and tone. A line already coloured (a firmware's menu) is the
 * board's to draw: both leave it whole.
 */

/** Severities. A word with a tone says how its line went. */
export type Tone = 'error' | 'warn' | 'ok'

interface Word { tone: Tone, pattern: RegExp }

/**
 * Result words. Where the case is the word (`PASS`, `FAIL`, `OK` are how a build tool prints them) it is kept; `error`
 * and `warning` are how a log says them. Each is matched whole, so `ok` does not colour `broken`, and `up` is left out
 * because it is an ordinary word in a sentence.
 */
const WORDS: Word[] = [
  { tone: 'error', pattern: /\b(?:errors?|failed|failure|fatal|panic(?:ked)?|segfault|oops|denied|refused|timed out|Traceback|[A-Za-z]*Exception|assert(?:ion)?|ERROR|FAIL(?:ED|URE)?)\b/i },
  { tone: 'warn', pattern: /\b(?:warnings?|deprecated|degraded|retrying|skipped|broken|WARN(?:ING)?)\b/i },
  { tone: 'ok', pattern: /\b(?:success(?:ful(?:ly)?)?|passed|PASS(?:ED)?|OK|ok|done|ready|booted)\b/i },
]
/** The brackets a build tool puts around a result (`[  OK  ]`, `[FAILED]`): the result is the whole of it. */
const MARKED = /\[ *OK *\]|\[ *FAIL(?:ED)? *\]|\[ *WARN(?:ING)? *\]/
/**
 * What a line with its own colour has (a firmware menu, a coloured log): that is the board's to draw, not ours. Only an
 * SGR (`m`) is colour — a cursor-home or an erase at the start of a line is not, and a line starting with one still has
 * its result words coloured.
 */
export const coloured = (text: string): boolean => /\x1b\[[0-9;?]*m/.test(text)

/** A prompt (`root@board:~# `, `login: `) is the board waiting for a person, not a result it reports. */
const PROMPT = /(?:^|\s)(?:login|Password):\s*$|\S[$#] $/

/**
 * The tone a line is called by: the strongest of the result words it says, or null. A page that shows one colour per
 * line reads this (`views/logs.tsx`); the word itself is what is coloured there (see `segments`).
 */
export function toneOf(text: string): Tone | null {
  if (!text || coloured(text) || PROMPT.test(text)) return null
  for (const tone of ['error', 'warn', 'ok'] as const) if (WORDS.some(word => word.tone === tone && word.pattern.test(text))) return tone
  return null
}

/** Every result word of a line, with its tone, in the order they appear. A bracketed result wins over the word inside it. */
function words(text: string): Array<{ text: string, tone: Tone, at: number }> {
  const found: Array<{ text: string, tone: Tone, at: number }> = []
  for (const { tone, pattern } of WORDS) for (const match of text.matchAll(new RegExp(pattern.source, 'gi'))) if (match[0]) found.push({ text: match[0], tone, at: match.index! })
  const marked = [...text.matchAll(new RegExp(MARKED.source, 'gi'))].map(match => ({
    text: match[0], tone: (/WARN/i.test(match[0]) ? 'warn' : /OK/i.test(match[0]) ? 'ok' : 'error') as Tone, at: match.index!,
  }))
  for (const mark of marked) for (let i = found.length - 1; i >= 0; i--) if (found[i]!.at >= mark.at && found[i]!.at + found[i]!.text.length <= mark.at + mark.text.length) found.splice(i, 1)
  return [...found, ...marked].sort((a, b) => a.at - b.at || b.text.length - a.text.length)
}

const SGR: Record<Tone, string> = { error: '31', warn: '33', ok: '32' }

/**
 * One test for every word and bracket, a case-insensitive superset of what `WORDS` and `MARKED` match: a line that does
 * not match cannot hold a result word, so `highlight` returns it without building a match list. A 5,000-line history
 * with a handful of complaints is mostly lines this rejects, and those lines are written exactly as they came.
 */
const ANY = new RegExp(`(?:${[...WORDS.map(word => word.pattern.source), MARKED.source].join('|')})`, 'i')

/**
 * Every result word of a line as a character range `[from, to)` with its tone, in the order the words read: the same
 * words `highlight` colours and `segments` splits. A terminal that colours cells rather than text (`console-highlight.ts`)
 * places colour around the cells these ranges cover, without writing a byte into the board's stream.
 */
export function spans(text: string): Array<{ from: number, to: number, tone: Tone }> {
  if (!text || coloured(text) || !ANY.test(text)) return []
  const out: Array<{ from: number, to: number, tone: Tone }> = []
  let last = 0
  for (const word of words(text)) {
    if (word.at < last) continue
    out.push({ from: word.at, to: word.at + word.text.length, tone: word.tone })
    last = word.at + word.text.length
  }
  return out
}

/**
 * The line with each result word in the colour of its tone, as a terminal draws it. Nothing else is touched: the console's
 * own dim time stamp at the start of a line stays dim, and a line that is already coloured comes back as it is.
 */
export function highlight(text: string): string {
  if (!text || coloured(text) || !ANY.test(text)) return text
  let out = '', last = 0
  for (const word of words(text)) {
    if (word.at < last) continue
    // `[39m` restores the default foreground rather than resetting every attribute, so what surrounded the word stays.
    out += `${text.slice(last, word.at)}\x1b[${SGR[word.tone]}m${word.text}\x1b[39m`
    last = word.at + word.text.length
  }
  return out + text.slice(last)
}

/** A line as segments of text and tone, for a page that draws its own elements: the words are the toned segments. */
export function segments(text: string): Array<{ text: string, tone: Tone | null }> {
  if (!text || coloured(text) || !ANY.test(text)) return [{ text, tone: null }]
  const out: Array<{ text: string, tone: Tone | null }> = []
  let last = 0
  for (const word of words(text)) {
    if (word.at < last) continue
    if (word.at > last) out.push({ text: text.slice(last, word.at), tone: null })
    out.push({ text: word.text, tone: word.tone })
    last = word.at + word.text.length
  }
  if (last < text.length) out.push({ text: text.slice(last), tone: null })
  return out.length ? out : [{ text, tone: null }]
}
