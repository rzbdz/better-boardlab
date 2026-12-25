/**
 * `boardlab docs`: the help pages boardd serves — the release's own, those a market module brings, and those modules
 * report at runtime (`ctx.doc`). A module's page explains how a mechanism works and where its debug hooks are (a flash
 * tool's stages, a board host's flasher chain, the logs and their times), named `<module>/<page>`.
 */
import type { DocInfo } from '../../shared/types.ts'
import type { Command, CommandGroup } from '../command.ts'

/** The module a page belongs to: the part before the first `/`, or null for the release's own pages. */
export const docModule = (name: string) => { const at = name.indexOf('/'); return at < 0 ? null : name.slice(0, at) }

const commands: Command[] = [
  {
    name: 'docs', noBoard: true,
    usage: [
      'docs [<模块>] [--module <模块>] [--json]\t帮助页和模块上报的机制/开洞说明：列名字和标题；写模块名或 --module 只看一个模块的',
      'docs <名字> [--module <模块>] [--json]\t读一页（Markdown）：刷机/启动机制、可插手的点、日志位置和调试示例；<模块>/<页> 或 --module <模块> <页>',
    ],
    async run({ client, args, flag, out }) {
      const module = flag('module')
      const want = args[0]
      const all = await client.docs()
      const listed = (docs: DocInfo[], only: string | null) => out({ docs }, () => {
        if (!all.length) return console.log('还没有帮助页')
        if (!docs.length) return console.log(`${only ? `模块 ${only} ` : ''}没有帮助页（boardlab docs 列出全部）`)
        const groups = new Map<string, DocInfo[]>()
        for (const doc of docs) {
          const key = docModule(doc.name) ?? 'boardlab'
          groups.set(key, [...(groups.get(key) ?? []), doc])
        }
        const width = Math.min(36, Math.max(...docs.map(doc => doc.name.length)) + 2)
        console.log('帮助页（boardlab docs <名字> 读一页）：')
        for (const [key, pages] of groups) {
          console.log(key === 'boardlab' ? '通用：' : `${key}：`)
          for (const doc of pages) console.log(`  ${doc.name.padEnd(width)}${doc.title}${doc.about ? `：${doc.about}` : ''}`)
        }
      })
      if (want) {
        // `docs <模块>` lists that module's pages; anything else names one page (`<模块>/<页>`, or <页> with --module).
        if (!want.includes('/') && all.some(doc => docModule(doc.name) === want) && !module) return listed(await client.docs(want), want)
        const name = module && !want.includes('/') ? `${module}/${want}` : want
        const page = await client.doc(name)
        return out(page, () => console.log(page.text.trimEnd()))
      }
      return listed(module ? await client.docs(module) : all, module ?? null)
    },
  },
]

export const docCommands: CommandGroup = {
  id: 'docs', title: '帮助页与机制说明', summary: '帮助页和模块上报的机制/开洞说明（刷机、启动怎么做，在哪插手、日志在哪）',
  commands,
}
