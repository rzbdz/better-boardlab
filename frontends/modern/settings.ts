/**
 * The modern page's own settings, kept in this browser the way the page's theme and console scheme are.
 *
 * A theme is a look, not a setting of boardd: which glass strength and which wallpaper a person wants is theirs, on
 * their machine, and changing it must not ask boardd anything or touch anyone else's page. The `modern` module
 * offers a view carrying the defaults (a `modern.appearance` element with `{ defaults }`); this page reads them
 * from that element and keeps what the person picks here. The shape below is what the page understands of that element's
 * payload — the page knows this one element type the way it knows `terminal.page`, and no module's code.
 */
export interface LiquidSettings {
  /** How strong the liquid glass is: 0 (flat) to 100 (the strongest the theme offers). */
  glass: number
  /** The wallpaper: the shipped Everest photograph, a picture the person brings, or none. */
  wall: 'everest' | 'custom' | 'none'
  /** The picture a person brought, as a data URL, or null. */
  custom: string | null
  /** The console's own transparency, 0..100 (how much wallpaper shows through), or null to follow the glass strength. */
  console: number | null
}

const KEY = 'boardlab.modern.look'
/** The most a picture a person brings may be, in characters of its data URL; larger is refused, not stored. */
export const CUSTOM_LIMIT = 3_000_000

/** What the theme shows before a person chooses, and the last resort should the module offer no defaults at all. */
export const FALLBACK: LiquidSettings = { glass: 62, wall: 'everest', custom: null, console: null }

/** Keep a settings object, reading it back forgivingly: a value from an older page or a hand-edited store is repaired. */
export function normalize(raw: unknown, defaults: LiquidSettings = FALLBACK): LiquidSettings {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<LiquidSettings>
  const glass = typeof value.glass === 'number' && Number.isFinite(value.glass) ? Math.round(Math.max(0, Math.min(100, value.glass))) : defaults.glass
  const wall = value.wall === 'everest' || value.wall === 'custom' || value.wall === 'none' ? value.wall : defaults.wall
  const custom = typeof value.custom === 'string' && value.custom ? value.custom : null
  // A console transparency is a person's own choice; anything else (absent, out of range) follows the glass strength.
  const console_ = typeof value.console === 'number' && Number.isFinite(value.console) ? Math.round(Math.max(0, Math.min(100, value.console))) : defaults.console
  // A custom wallpaper with no picture is the shipped one: the choice says "my picture" and there is none to show.
  return { glass, wall: wall === 'custom' && !custom ? 'everest' : wall, custom, console: console_ }
}

/** The defaults a module's `modern.appearance` element carries, if the element is shaped as this page expects. */
export function defaultsOf(data: unknown): LiquidSettings {
  const carried = (data as { defaults?: unknown } | null)?.defaults
  return normalize({ ...FALLBACK, ...(carried && typeof carried === 'object' ? carried : {}) }, FALLBACK)
}

export function read(defaults: LiquidSettings = FALLBACK): LiquidSettings {
  try { return normalize(JSON.parse(localStorage.getItem(KEY) ?? 'null'), defaults) } catch { return normalize(null, defaults) }
}

export function save(settings: LiquidSettings): void {
  try { localStorage.setItem(KEY, JSON.stringify(settings)) } catch { /* a private window, or a picture too large to keep */ }
}

/** Different tabs of this page share the look: a change in one is told to the others. */
export function watch(onChange: (settings: LiquidSettings) => void): () => void {
  const listener = (event: StorageEvent) => { if (event.key === KEY) onChange(read()) }
  window.addEventListener('storage', listener)
  return () => window.removeEventListener('storage', listener)
}

/**
 * Downscale a picture a person picked so it can be kept in this browser and blurred cheaply: at most 2560 px on its
 * long edge, JPEG, then refused only if it is still too large to keep. A phone photo carries several megabytes of
 * detail a blurred wallpaper cannot show anyway.
 */
export async function prepare(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('这不是一张图片')
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('这张图片浏览器读不了') })
  const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height))
  const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width; canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('这个浏览器画不了壁纸')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, 0, 0, width, height)
  bitmap.close?.()
  const url = canvas.toDataURL('image/jpeg', 0.86)
  if (url.length > CUSTOM_LIMIT) throw new Error('这张图片太大，换一张小一点的')
  return url
}
