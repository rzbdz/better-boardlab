/**
 * The `modern` module: the look's settings, for the page of the same name (frontends/modern).
 *
 * A theme is a whole page of its own (frontends/<name>), the way a frontend is: choosing it in a page's 外观 swaps
 * what every browser is served. This module carries that page's own controls — the glass strength and the wallpaper —
 * as a view, so the page reads their defaults from the module rather than hard-coding them, and a boardd that has the
 * module offers it in 外观 (a boardd without the page would still say what it is for).
 *
 * The module has no server behaviour of its own: what a person picks is kept in this browser (as the page's own theme
 * and console scheme are). The view is a `custom` element (`modern.appearance`) carrying the defaults; the
 * modern page knows that type and draws its controls, and every other frontend renders the fallback it carries,
 * so the module never breaks a page that is not its own.
 */
import { custom, text } from '../../ui/contract.ts'
import type { ModuleUi, View } from '../../ui/contract.ts'

/** The theme's settings, as the page keeps them in this browser. */
export interface LiquidSettings {
  /** How strong the liquid glass is: 0 (flat) to 100 (the strongest the theme offers). */
  glass: number
  /** The wallpaper: the shipped Everest photograph, a picture the person brings, or none. */
  wall: 'everest' | 'custom' | 'none'
  /** The picture a person brought, as a data URL, or null. */
  custom: string | null
  /** The console's own transparency (0..100), or null to follow the glass strength. */
  console?: number | null
}

export const DEFAULTS: LiquidSettings = { glass: 62, wall: 'everest', custom: null, console: null }

export const ui: ModuleUi = {
  module: 'modern',
  views(): View[] {
    return [{
      id: 'appearance', slot: 'settings', title: 'Liquid 玻璃',
      summary: '玻璃的强度和壁纸：这个主题的样子。',
      body: [custom('modern.appearance', { defaults: DEFAULTS }, [
        text('这个页面的玻璃强度和壁纸，在 modern 页面的「外观」里调；换成那个页面就能看到。', 'neutral'),
      ])],
    }]
  },
}
