/**
 * The page's look, as one store: the strength, the wallpaper, and the side effects that draw them.
 *
 * The shell reads it once at start; the 外观 controls write it. Writing applies at once — the glass properties on
 * <html>, the wallpaper behind the page — so a slider drag and a picture pick are felt before anything is saved, and
 * another tab's change (settings.watch) arrives the same way. Keeping it outside React means the settings page, the
 * page shell and the module's element need not thread props to each other.
 */
import { applyGlass, setWallpaper, softFor, wallpaperFor } from './liquid.ts'
import { read, save, watch, type LiquidSettings } from './settings.ts'

let current: LiquidSettings = read()
let kept = hasKept()
const listeners = new Set<(value: LiquidSettings) => void>()
/** Whether this browser has a look of its own; before that, the module's defaults are the look. */
function hasKept(): boolean { try { return localStorage.getItem('boardlab.modern.look') !== null } catch { return true } }

/** Draw a look: the properties every pane reads, and the wallpaper behind them. */
function draw(value: LiquidSettings): void {
  applyGlass(document.documentElement, value.glass, value.console)
  setWallpaper(wallpaperFor(value), softFor(value))
}

/** The look now, having drawn it at least once. */
export function look(): LiquidSettings { return current }
export function setLook(next: LiquidSettings): void {
  kept = true
  current = next
  draw(next)
  save(next)
  for (const listener of listeners) listener(next)
}
/**
 * Take the module's defaults as the look if this browser has never chosen one: a module upgrade may move the default
 * strength without resetting a person's own choice.
 */
export function adoptDefaults(defaults: LiquidSettings): void {
  if (kept) return
  if (defaults.glass === current.glass && defaults.wall === current.wall && defaults.custom === current.custom) return
  current = defaults
  draw(defaults)
  for (const listener of listeners) listener(defaults)
}
export function subscribeLook(listener: (value: LiquidSettings) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

let started = false
/** Start the look in this page: read this browser's choice, draw it, and follow another tab's changes. */
export function startLook(): void {
  if (started) return
  started = true
  current = read()
  kept = hasKept()
  draw(current)
  watch(next => { current = next; kept = true; draw(next); for (const listener of listeners) listener(next) })
}
