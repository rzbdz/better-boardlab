/**
 * Help pages modules report at runtime: how a mechanism works and where its debug hooks are (a flash tool's stages, a
 * board host's flasher chain, a backend's logs). A page is named `<module>/<name>`; the gateway serves it beside the
 * release's own pages and those a market brings (`GET /api/docs`), and `boardlab docs` lists and reads them. A module
 * registers a page with `ctx.doc` (or `lab.docs.add`), so taking the module down takes its pages away again.
 */
import type { DocInfo, DocPage, ModuleDoc } from '../shared/types.ts'
import type { BoardLab } from './lab.ts'
import type { Dispose } from './plugin.ts'

/** A page name: lower-case letters, digits and hyphens, at most 40. */
const PAGE = /^[a-z0-9][a-z0-9-]{0,39}$/
/** A module id: as module ids elsewhere in the lab. */
const MODULE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/** A page's title: what it gave, else its first `# ` heading, else its name. */
function titleOf(doc: ModuleDoc, module: string, page: string): string {
  if (typeof doc.title === 'string' && doc.title.trim()) return doc.title.trim()
  return /^#\s+(.+)$/m.exec(doc.text)?.[1]?.trim() ?? `${module}/${page}`
}

interface Entry { name: string, module: string, page: string, title: string, about: string | null, text: string }

export class Docs {
  private readonly entries: Entry[] = []

  constructor(private readonly lab: BoardLab) {}

  /** Add a page under `module`'s id; returns the way to take it back (a module's setup has it tracked). */
  add(module: string, doc: ModuleDoc): Dispose {
    if (!MODULE.test(module)) throw new Error(`帮助页的模块名 ${module} 不合法`)
    if (!doc || typeof doc !== 'object') throw new Error(`模块 ${module} 上报的帮助页要是一个对象`)
    if (typeof doc.name !== 'string' || !PAGE.test(doc.name)) throw new Error(`帮助页的名字 ${String(doc.name)} 不合法：只能用 a-z、0-9 和短横线（最多 40 个字符）`)
    if (typeof doc.text !== 'string' || !doc.text.trim()) throw new Error(`帮助页 ${module}/${doc.name} 没有内容`)
    const name = `${module}/${doc.name}`
    if (this.entries.some(entry => entry.name === name)) throw new Error(`帮助页 ${name} 被重复上报`)
    const entry: Entry = {
      name, module, page: doc.name, title: titleOf(doc, module, doc.name),
      about: typeof doc.about === 'string' && doc.about.trim() ? doc.about.trim() : null, text: doc.text,
    }
    this.entries.push(entry)
    let done = false
    const drop: Dispose = () => {
      if (done) return
      done = true
      const at = this.entries.indexOf(entry)
      if (at >= 0) this.entries.splice(at, 1)
    }
    this.lab.track(drop)
    return drop
  }

  /** Take a page away by its module and page name. */
  remove(module: string, page: string): void {
    const at = this.entries.findIndex(entry => entry.module === module && entry.page === page)
    if (at >= 0) this.entries.splice(at, 1)
  }

  /** The pages modules reported now, in the order they registered. */
  list(): DocInfo[] {
    return this.entries.map(entry => ({ name: entry.name, title: entry.title, ...(entry.about ? { about: entry.about } : {}) }))
  }

  /** One reported page by its full name (`<module>/<page>`), or null. */
  get(name: string): DocPage | null {
    const entry = this.entries.find(item => item.name === name)
    return entry ? { name: entry.name, title: entry.title, ...(entry.about ? { about: entry.about } : {}), text: entry.text } : null
  }
}
