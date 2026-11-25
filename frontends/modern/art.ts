/**
 * Board art: a board's model, matched against the drawings this frontend ships, so a card can wear the board itself
 * as a faded background and a row or a page title can lead with its small drawing. The models are the product names a
 * scan reads from a board (`k3_deb1`, `k3_com260`, …), which a person can also type in.
 *
 * Matching is exact on the whole model, ignoring case and `-`/`_`/spaces: two models that merely share a word are not
 * the same board (a K1 board is not the K3 deb1). A model with no drawing gets the generic board glyph, never another
 * board's picture.
 *
 * The drawings live in ./assets as the frontend's own files (built to dist/ui/modern/assets).
 */
export interface BoardArt {
  /** The drawing across a card's background (a product photo, cut out). */
  large: string
  /** The small drawing beside a name where there is no card (a list row, a page title). */
  icon: string
}

/** One shipped drawing and the models it is for: the file's base name is the first alias' name (`assets/<name>.png`). */
const ART: Array<{ name: string, models: string[] }> = [
  // The green pico/deb1 carrier (26-pin): the K3 deb1 and the pico-itx board, and nothing else.
  { name: 'pico-deb1', models: ['k3_deb1', 'pico'] },
  // The dark K3 Com260 carrier (40-pin).
  { name: 'com260', models: ['k3_com260', 'com260'] },
]

const normalize = (text: string) => text.toLowerCase().replace(/[\s_-]+/g, '')

const byModel = new Map<string, BoardArt>()
for (const { name, models } of ART) {
  const art = { large: `assets/${name}.png`, icon: `assets/${name}-icon.png` }
  for (const model of models) byModel.set(normalize(model), art)
}

/** The art for a board's model, if this frontend has one; null when it does not (the page shows the generic glyph). */
export function boardArt(product: string | null | undefined): BoardArt | null {
  return product ? byModel.get(normalize(product)) ?? null : null
}
