/**
 * Board art: a board's model, matched against the drawings this frontend ships, so a card can wear the board itself
 * as a faded background and a row or a page title can lead with its small drawing. Models are the product names a scan
 * reads from a board (a SoC prefix and the carrier's own name), which a person can also type in.
 *
 * Matching is forgiving on purpose. A model and a drawing's words are both reduced to letters and digits — case, spaces,
 * `-`, `_`, `/`, `.` and every other symbol go — and a drawing's pattern takes the model when its letters appear inside
 * it in order: `k1-x MUSE-Card`, `k1x_muse_card` and `MUSE Card` all reduce to something `*muse*card*` covers. A drawing
 * that names a SoC takes that SoC's boards only: the board's reported SoC, or the leading `k1`/`k3` word of its model,
 * must be one of the drawing's (`k1x…` is `k1`'s family), so a K1 board never wears a K3 carrier's picture just for
 * sharing a word with it. First match wins, so the more specific drawing goes first. A model with no drawing gets the
 * generic board glyph, never another board's picture.
 *
 * The drawings live in ./assets as the frontend's own files (built to dist/ui/modern/assets), and a distribution that
 * ships none carries this file with no rules: every board then gets the generic glyph.
 */
export interface BoardArt {
  /** The drawing across a card's background (a product photo, cut out). */
  large: string
  /** The small drawing beside a name where there is no card (a list row, a page title). */
  icon: string
}

/** One shipped drawing: the file's base name is `name` (`assets/<name>.png`); `match`/`not` are wildcard patterns. */
const ART: Array<{ name: string, soc?: string[], match: string[], not?: string[] }> = [
  // The green pico/deb1 carrier (26-pin) is a K3 board; the K1 boards (`k1-x_pico`, `k1-x_deb1`) share the words and
  // must not borrow its picture.
  { name: 'pico-deb1', soc: ['k3'], match: ['*pico*', '*deb1*'], not: ['*k1*'] },
  { name: 'com260', soc: ['k3'], match: ['*com260*'] },
  // The SpacemiT K3 EVB V2.0 carrier; a K1 board that calls itself an `evb` is not it.
  { name: 'evb', soc: ['k3'], match: ['*evb*'], not: ['*k1*'] },
  { name: 'bpi-f3', soc: ['k1'], match: ['*bpi*f3*', '*bapif3*'] },
  { name: 'muse-card', soc: ['k1'], match: ['*muse*card*'] },
]

/** What a model or a word is compared as: its letters and digits, lower case. `k1-x MUSE-Card` → `k1xmusecard`. */
const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')
/** One pattern over normalized text: `*` matches anything, the rest is literal. */
const glob = (text: string) => new RegExp(`^${text.split('*').map(normalize).join('.*')}$`)

/**
 * The SoC a model belongs to, as `k1`, `k3`…: the board's reported SoC when it has one (boardd reads it from the board),
 * else the model's own leading word (`k1x…`, `k3_…`) — `k1x` is `k1`'s family.
 */
function familyOf(model: string, reported?: string | null): string | null {
  const word = /^(k\d)/.exec(normalize(reported ?? '')) ?? /^(k\d)/.exec(model)
  return word ? word[1]! : null
}

const rules = ART.map(({ name, soc, match, not }) => ({
  art: { large: `assets/${name}.png`, icon: `assets/${name}-icon.png` } as BoardArt,
  soc: (soc ?? []).map(normalize),
  match: match.map(glob), not: (not ?? []).map(glob),
}))

/**
 * The art for a board's model, if this frontend has one; null when it does not (the page shows the generic glyph).
 * `soc` is the board's reported SoC when it has one: a drawing that names a SoC takes only that SoC's boards.
 */
export function boardArt(product: string | null | undefined, soc?: string | null): BoardArt | null {
  if (!product) return null
  const model = normalize(product)
  const family = familyOf(model, soc)
  for (const rule of rules) {
    if (rule.soc.length && !(family && rule.soc.includes(family))) continue
    if (rule.match.some(re => re.test(model)) && !rule.not.some(re => re.test(model))) return rule.art
  }
  return null
}
