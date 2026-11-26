/** Offers the console-watch module to boardd: patterns watched on many boards' consoles at once, alerting on a match. */
import type { CatalogEntry } from 'boardlab-core/server/catalog.ts'
import { consoleWatch } from './index.ts'

export const entry: CatalogEntry = {
  id: 'console-watch', about: '串口监控：老化/长跑时同时盯多块板的串口，命中或缺行就发到通知总线（boardlab watch console）',
  create: () => consoleWatch(),
}
