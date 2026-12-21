/**
 * Splitting a console log by boot: the boot lines found in it (see `boot-marks.ts`) grouped into boots, and the line
 * range of the last N boots. The grouping rule is the one the page's boot rail and the boot records use: a stage no
 * later than the one before it starts a new boot (a reset).
 */
import { findBootLines, type BootMark } from './boot-marks.ts'

/** Why a `boot` query is not a positive integer, or null. */
export function badBoot(value: unknown): string | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? null : `boot 要写正整数：${String(value)}`
}

/** A `boot` parameter as a request writes it: a positive integer decimal, or null when it is not one. */
export function bootOf(value: string): number | null {
  if (!/^[1-9]\d*$/.test(value)) return null
  const count = Number(value)
  return Number.isSafeInteger(count) ? count : null
}

/** Group boot lines (in line order) into boots: a stage no later than the one before it starts a new boot (a reset). */
export function groupBootLines<T extends { line: number, id: string }>(lines: readonly T[], marks: readonly BootMark[]): T[][] {
  const stage = new Map(marks.map(mark => [mark.id, mark.stage]))
  const boots: T[][] = []
  let last = Infinity
  for (const found of lines) {
    const at = stage.get(found.id) ?? 0
    if (!boots.length || at <= last) boots.push([])
    boots.at(-1)!.push(found)
    last = at
  }
  return boots
}

/** The last `count` boots (all of them when there are fewer), in line order. */
export function lastBoots<T extends { line: number, id: string }>(lines: readonly T[], marks: readonly BootMark[], count: number): T[][] {
  const boots = groupBootLines(lines, marks)
  return count >= boots.length ? boots : boots.slice(-count)
}

/**
 * The first line of the last `count` boots among `marks`, or null when no boot line was found. A log without a
 * recognizable boot line is one whole boot to a reader: null makes `boot` select the log as it is.
 */
export function bootStartLine(marks: readonly { line: number, id: string }[], defs: readonly BootMark[], count: number): number | null {
  const selected = lastBoots(marks, defs, count)
  return selected[0]?.[0]?.line ?? null
}

/** The lines of the last `count` boots (all of them when there is no boot mark: one whole log). */
export function bootSliceLines(lines: readonly string[], marks: readonly BootMark[], count: number): string[] {
  const found = findBootLines({ length: lines.length, at: index => lines[index]! }, 0, marks).marks
  const start = bootStartLine(found, marks, count)
  return start === null ? [...lines] : lines.slice(start)
}
