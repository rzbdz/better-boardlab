/**
 * Liquid-modern's look: the wallpaper, the glass settings, and what "liquid glass" means here.
 *
 * The look is a whole page (`frontends/liquid-modern`), not the standard one repainted: Modern's surfaces are flat, and
 * this page draws every surface as a pane of liquid glass over a wallpaper. Two ideas carry it, chosen for what a
 * browser does well rather than what one screenshot looks like:
 *
 * 1. **Blur comes from the wallpaper, not from `backdrop-filter` everywhere.** `backdrop-filter` re-reads and re-blurs
 *    what is beneath a surface on every frame that surface or its backdrop changes — Modern already avoids it on the
 *    header for exactly this reason (it sits over a console that writes constantly). A page of blurred panes would
 *    re-blur the wallpaper under every card on every scroll, hover and console line. So the blur is put on the wallpaper
 *    itself: one static layer, painted once and cached by the compositor, and every pane above it is a translucent film
 *    — paint, not a per-frame filter. `backdrop-filter` is kept only for the top bar, where the glass must show the
 *    page scrolling beneath it, and its radius is capped by the same strength (0 at strength 0, so it can be turned
 *    off entirely).
 * 2. **Glass is shape, light and colour — the licks that read as glass, not a filter.** A pane is a translucent film
 *    with a wide, soft light along its top edge (the rim catching the sky), a hairline, a small specular sheen, and a
 *    low shadow. `theme.css` draws them with CSS custom properties the engine sets on the root, so one number — the
 *    strength — moves the film, the rim, the sheen, the blur and the roundness together.
 *
 * A picture a person brings is downscaled and kept in this browser (see settings.ts); it is blurred by the same single
 * layer, so a phone photo costs nothing to look at. The shipped photograph is credited in credits.ts (CC BY-SA), as its
 * licence asks.
 */
import type { LiquidSettings } from './settings.ts'

/** A picture the page ships: its URL beside the page (`assets/`), so a build's hashed script never names a stale file. */
const asset = (name: string): string => new URL(`assets/${name}`, document.baseURI).href
/** The wallpaper the theme ships: Mount Everest from a Drukair flight (CC BY-SA 2.0, see credits.ts). */
export const EVEREST = asset('everest.webp')
/** A small, already-blurred copy of it: painted at once, so a slow link never shows a bare ground before the picture. */
export const EVEREST_SOFT = asset('everest-blur.webp')

/**
 * The glass's strength 0..100, as the numbers a pane is drawn with. Strength moves all of them together: at 0 there is
 * no film, no rim, no blur (Modern's flat page); at 100 the strongest the theme offers. Tuning the look is tuning this.
 */
export interface Glass {
  /** The film's opacity over the wallpaper (0..1). */
  film: number
  /** The rim's brightness and the hairline's opacity (0..1). */
  rim: number
  /** The specular sheen's opacity (0..1). */
  sheen: number
  /** The wallpaper's blur radius in px, and the cap of the top bar's live blur. */
  blur: number
  /** The page's own ground under the film (0..1): enough that text over a busy picture stays readable. */
  ground: number
  /** The pane's corner radius in px, grown a little with strength (a fuller pane reads rounder). */
  radius: number
}
export function glassOf(strength: number): Glass {
  const s = Math.max(0, Math.min(100, strength)) / 100
  // A gentle curve: the low half is where the difference between "off" and "a hint" is felt, the top is the full pane.
  const c = s ** 0.85
  return {
    film: 0.10 + c * 0.42,
    rim: 0.10 + c * 0.55,
    sheen: 0.04 + c * 0.16,
    blur: Math.round(c * 26),
    ground: 0.80 - c * 0.28,
    radius: 12 + c * 12,
  }
}

/** How strong the top bar's live backdrop blur may be: small, capped by the strength, so the console under it is cheap. */
export const barBlur = (strength: number): number => Math.round(Math.min(9, glassOf(strength).blur * 0.42))

/** Draw the strength as the CSS custom properties `theme.css` reads; a strength of 0 removes the look's traces. */
export function applyGlass(root: HTMLElement, strength: number): void {
  const g = glassOf(strength)
  const set = (name: string, value: string) => root.style.setProperty(name, value)
  set('--lg-strength', String(Math.round(strength)))
  set('--lg-film', g.film.toFixed(3))
  set('--lg-rim', g.rim.toFixed(3))
  set('--lg-sheen', g.sheen.toFixed(3))
  set('--lg-blur', `${g.blur}px`)
  set('--lg-ground', g.ground.toFixed(3))
  set('--lg-radius', `${g.radius}px`)
  set('--lg-bar-blur', `${barBlur(strength)}px`)
}

/**
 * The page-wide wallpaper: one fixed, full-window layer behind everything. It carries the picture and the blur (a
 * static layer, so the blur is painted once); a small soft copy is its own background, which shows until the picture
 * has decoded. Created once and kept.
 */
let wall: HTMLDivElement | null = null
function wallpaper(): HTMLDivElement {
  if (wall) return wall
  const el = document.createElement('div')
  el.className = 'lg-wall'
  el.setAttribute('aria-hidden', 'true')
  const picture = document.createElement('div')
  picture.className = 'lg-wall-img'
  el.append(picture)
  // Behind the page's ground (body paints none), which theme.css makes translucent so the picture shows through panes.
  Object.assign(el.style, { position: 'fixed', inset: '0', zIndex: '-1', pointerEvents: 'none', overflow: 'hidden' })
  document.body.prepend(el)
  wall = el
  return el
}

const cssUrl = (url: string) => `url("${url.replace(/["\\]/g, '\\$&')}")`

/** Set the picture (a URL or a data URL); `soft` is a small, blurred copy painted while it loads. Null turns it off. */
export function setWallpaper(source: string | null, soft?: string | null): void {
  const el = wallpaper()
  if (!source) { el.style.display = 'none'; return }
  el.style.display = 'block'
  el.style.backgroundImage = soft ? `${cssUrl(soft)}` : ''
  el.style.backgroundSize = soft ? 'cover' : ''
  el.style.backgroundPosition = soft ? 'center' : ''
  const picture = el.firstElementChild as HTMLDivElement
  if (picture.style.backgroundImage !== cssUrl(source)) picture.style.backgroundImage = cssUrl(source)
}

/** The picture a settings object calls for, as a URL (a person's picture is its own data URL). */
export function wallpaperFor(settings: LiquidSettings): string | null {
  if (settings.wall === 'none') return null
  if (settings.wall === 'custom') return settings.custom
  return EVEREST
}

/** The soft copy to paint first, when the picture is the shipped one; null for a person's own picture. */
export const softFor = (settings: LiquidSettings): string | null => settings.wall === 'everest' ? EVEREST_SOFT : null
