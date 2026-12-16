/** Rendering one log line: its result words coloured and the search's matches marked; and the search pattern. */
import { segments } from './highlight.ts'

export function pattern(grep: string, regex: boolean): RegExp | null | 'bad' {
  if (!grep) return null
  try { return new RegExp(regex ? grep : grep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') } catch { return 'bad' }
}
export function Marked({ text, rx }: { text: string, rx: RegExp | null }) {
  if (!rx) return <>{text}</>
  const parts: Array<string | JSX.Element> = []
  let last = 0
  for (const match of text.matchAll(new RegExp(rx.source, 'gi'))) { if (!match[0]) break; parts.push(text.slice(last, match.index), <mark key={match.index}>{match[0]}</mark>); last = match.index! + match[0].length }
  parts.push(text.slice(last))
  return <>{parts}</>
}

/** A line's text with its result words coloured (`highlight.ts`), and the search's matches marked inside them: a word
 *  that both says how the line went and matches the search keeps both, its colour and its mark. */
export function LogText({ text, rx }: { text: string, rx: RegExp | null }) {
  return <>{segments(text).map((part, index) => part.tone
    ? <span key={index} className={`e-${part.tone}`}><Marked text={part.text} rx={rx} /></span>
    : <Marked key={index} text={part.text} rx={rx} />)}</>
}

export const plain = (text: string) => text.replace(/\u0000/g, '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b./g, '')
