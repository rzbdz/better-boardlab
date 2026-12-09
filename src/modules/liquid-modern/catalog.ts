/**
 * Offers the liquid-modern module to boardd. It has nothing to run: it carries the theme's view (the custom element
 * the liquid-modern page draws as its extra 外观 controls), so a boardd with it loaded has that part of the page. The
 * page a person sees is the frontend, not this module — a module that needs no server keeps `setup` to registering
 * its view, which boardd does for every module with a `ui`.
 */
import type { CatalogEntry } from 'boardlab-core/server/catalog.ts'
import { liquidModern } from './index.ts'

export const entry: CatalogEntry = {
  id: 'liquid-modern', about: 'liquid-modern 页面的外观设置：玻璃强度和壁纸',
  create: () => liquidModern(),
}
