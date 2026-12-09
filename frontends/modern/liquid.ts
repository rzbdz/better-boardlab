/**
 * Liquid-modern's look: the wallpaper, the glass settings, and what "liquid glass" means here.
 *
 * The look is a page of its own (`frontends/modern`): the flat layout, drawn as glass over a wallpaper.
 * this page draws every surface as a pane of liquid glass over a wallpaper. Two ideas carry it, chosen for what a
 * browser does well rather than what one screenshot looks like:
 *
 * 1. **Blur comes from the wallpaper, not from `backdrop-filter` everywhere.** `backdrop-filter` re-reads and re-blurs
 *    what is beneath a surface on every frame that surface or its backdrop changes — this page already avoids it on the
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
 * The glass's strength 0..100, as what the page is drawn with.
 *
 * The numbers follow Apple's two layers (`materials.md`): the *content* layer (panels, cards, rows) is never glass — it
 * is a standard material, the page's own surface colour let down a little so the wallpaper breathes through it. The
 * *functional* layer (the top bar, dialogs, drawers, popovers) is the only place with real glass: a backdrop blur,
 * capped by the strength. Text keeps the contrast the page's own palette gives it, in light and dark alike, because a
 * content surface is `var(--tile)` — a light grey where text is dark, a near-black where text is light — not a fixed
 * white film, which is what made the first cut unreadable on a dark page.
 */
export interface Glass {
  /** The wallpaper's blur radius in px, and the functional layer's backdrop blur. */
  blur: number
  /** The rim's brightness and the hairline's opacity (0..1), on the functional layer only. */
  rim: number
  /** How much of the page's ground shows the wallpaper through it: 0 at strength 0 (a flat, opaque page), more as it rises. */
  ground: number
  /** How much of a content surface (a panel, a card) is the page's own tile colour: 100% at strength 0 (the flat page). */
  surface: number
  /**
   * How much of a console's surface is its scheme's own background. A person can set it apart from the glass strength
   * (设置 → 外观 → 控制台透明度): `consoleOpacity` overrides the strength's own curve when it is not null. The rest is
   * the wallpaper, blurred once behind everything; the scheme keeps a readable share of the surface, so its chosen
   * foreground still reads. Below ~55% a photo would fight the glyphs — the floor is a warning, not a hard block.
   */
  console: number
  /** The person's own console transparency (0..100, 0 = the wallpaper fully shows), or null to follow the strength. */
  consoleOpacity: number | null
  /** The pane's corner radius in px, grown a little with strength (a fuller pane reads rounder). */
  radius: number
  /** The strength 0..1, which `theme.css` reads where a rule wants it directly. */
  strength: number
}
export function glassOf(strength: number, consoleOpacity: number | null = null): Glass {
  const s = Math.max(0, Math.min(100, strength)) / 100
  // A gentle curve: the low half is where the difference between "off" and "a hint" is felt, the top is the full pane.
  const c = s ** 0.85
  // The console's own share of its scheme: the strength's curve (100% flat → ~80% at full strength) unless a person set
  // their own transparency. A transparency of `t` means the scheme's own background is `100 - t` percent of the box.
  const byStrength = Math.round(100 - c * 32)
  const console_ = consoleOpacity === null ? byStrength : Math.round(100 - Math.max(0, Math.min(100, consoleOpacity)))
  return {
    blur: Math.round(c * 24),
    rim: 0.12 + c * 0.55,
    // How much of the wallpaper the page's ground lets through: at 62 a fifth of the picture is felt at the edges; the
    // ground is what a sentence sits on, so it stays near-opaque (Apple: content is a standard material, not a window).
    ground: Math.round(c * 26),
    // A content surface is a standard material: it keeps the palette's own tile at 94% or more, so text contrast is the
    // palette's own at every strength. The glass the eye reads comes from the rim, the sheen and the shadow around it,
    // and from the wallpaper through the gaps between cards — never from words over a photograph.
    surface: Math.round(100 - c * 6),
    // The console keeps its scheme's colour, thinned so the wallpaper behind it is felt (feedback #88): 100% at strength
    // 0, ~80% at full strength, or exactly what a person set. It never takes a backdrop-filter; the wallpaper is already
    // blurred once behind it.
    console: console_,
    consoleOpacity: consoleOpacity === null ? null : Math.max(0, Math.min(100, consoleOpacity)),
    radius: 12 + c * 12,
    strength: s,
  }
}

/** How strong the functional layer's backdrop blur may be: capped by the strength, so strength 0 is a flat bar. */
export const barBlur = (strength: number): number => Math.round(Math.min(22, glassOf(strength).blur * 0.9))

/** Draw the strength as the CSS custom properties `theme.css` reads; a strength of 0 is the flat, opaque page. */
export function applyGlass(root: HTMLElement, strength: number, consoleOpacity: number | null = null): void {
  const g = glassOf(strength, consoleOpacity)
  const set = (name: string, value: string) => root.style.setProperty(name, value)
  set('--lg-strength', String(Math.round(strength)))
  set('--lg-s', g.strength.toFixed(3))
  set('--lg-rim', g.rim.toFixed(3))
  set('--lg-blur', `${g.blur}px`)
  set('--lg-bar-blur', `${barBlur(strength)}px`)
  // Percentages as `color-mix` weights: the ground under the page, a content surface, a console's surface.
  set('--lg-ground', `${100 - g.ground}%`)
  set('--lg-surface', `${g.surface}%`)
  set('--lg-console', `${g.console}%`)
  // The person's own console transparency, as the wallpaper's share: what the scheme's background lets through. A frontend
  // with a control can set it; 0 means the scheme's colour is fully opaque (the default, no override).
  set('--lg-console-clear', g.consoleOpacity === null ? '0%' : `${g.consoleOpacity}%`)
  set('--lg-radius', `${g.radius}px`)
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
