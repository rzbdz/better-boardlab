/** The internal CA module's part of the page: in settings, the certificate board hosts are given, and what it is. */
import { call } from '../../ui/api.ts'
import { text, type ModuleUi, type View } from '../../ui/contract.ts'

interface About { cert: boolean, subject: string | null, notAfter: string | null, error: string | null }
let about: About | null = null
const load = async () => { about = await call<About>('GET', 'api/ca').catch(() => null); return about }
void load()

export const ui: ModuleUi = {
  module: 'spacemit-dc-ca',
  views(): View[] {
    const a = about
    return [{
      id: 'internal-ca', slot: 'settings', title: '内部证书',
      status: a?.cert ? { tone: 'ok', text: '有' } : undefined,
      body: [text(a
        ? a.cert ? `板卡主机装 bspd 时装上它：${a.subject ?? '?'}，到 ${a.notAfter ?? '?'} 有效。之后主机能从内部镜像服务器下载刷机包。`
          : `这个发行版没有带内部证书（${a.error ?? '找不到文件'}）。`
        : '读取中…')],
    }]
  },
}
