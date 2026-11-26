/** Offers the alerts module to boardd: the notification bus and the channels it sends to (a Feishu group, the page). */
import type { CatalogEntry } from 'boardlab-core/server/catalog.ts'
import { alerts } from './index.ts'

export const entry: CatalogEntry = {
  id: 'alerts', about: '通知：失败、等人、老化匹配记下来，按渠道规则推到飞书群或页面（boardlab alerts）',
  create: () => alerts(),
}
