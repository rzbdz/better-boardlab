/** Offers the internal CA module to boardd: the certificate this distribution carries, for board hosts to trust. */
import type { CatalogEntry } from 'boardlab-core/server/catalog.ts'
import { ca } from './index.ts'

export const entry: CatalogEntry = {
  id: 'spacemit-dc-ca', about: '内部证书：板卡主机装好后就信任它，能从内部镜像服务器下载刷机包',
  create: (_settings, context) => ca({ cert: context.shipped('ca/dc.com-CA-Root-Base64.crt') }),
}
