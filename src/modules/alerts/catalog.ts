/** Offers the alerts module to boardd: the notification bus and the channels it sends to (a Feishu group, the page). */
import type { CatalogEntry } from 'boardlab-core/server/catalog.ts'
import { alerts } from './index.ts'

export const entry: CatalogEntry = {
  id: 'alerts', about: '通知：失败、等人、老化匹配记下来，按渠道规则推到飞书群或页面（boardlab alerts）',
  // The release goes into every card's footer: a group that collects several machines' alerts can tell them apart.
  create: (_settings, context) => alerts({ release: context.release }),
}
