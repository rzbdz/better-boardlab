/**
 * `boardlab docs`: lists and reads the help pages boardd serves — the release's own, those market modules bring, and
 * those modules reported through `ctx.doc` — by module or by name, and as data with `--json`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCli } from '../src/cli/main.ts'
import { main } from '../bare/boardlab.ts'
import { openDatabase } from '../src/core/db.ts'
import { BoardLab } from '../src/core/lab.ts'
import type { Module } from '../src/core/module.ts'
import { serve } from '../src/server/http.ts'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'boardlab-docs-cli-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const labOf = (modules: Module[], name = 'docs.sqlite') => new BoardLab({ db: openDatabase(join(dir, name)), modules })

describe('boardlab docs', () => {
  it('lists and reads pages with `boardlab docs`, by module or by name, and as data with --json', async () => {
    const lab = labOf([
      { id: 'one', title: '一', setup: (_l, ctx) => { ctx.doc({ name: 'boot', about: '启动', text: '# Booting\n\nHow it boots.\n' }); return {} } },
      { id: 'two', title: '二', setup: (_l, ctx) => { ctx.doc({ name: 'flash', text: '# Flashing\n\nHow it flashes.\n' }); return {} } },
    ])
    const running = await serve(lab, { port: 0, socketPath: join(dir, 'boardd.sock'), uiDir: null })
    const printed: string[] = []
    const log = console.log
    console.log = (text: string) => printed.push(text)
    try {
      const cli = createCli({ groups: [], catalog: [] })
      expect(cli.usage('docs')).toMatch(/docs \[<模块>\] \[--module <模块>\]/)
      expect(cli.usage('docs')).toMatch(/docs <名字>/)
      expect(cli.usage('--all')).toMatch(/^\s+docs\s+/m)
      const cliRun = (...argv: string[]) => main([...argv, '--state-dir', dir, '--as', 'claude:s1'])
      printed.length = 0
      await cliRun('docs')
      expect(printed.join('\n')).toMatch(/^帮助页（boardlab docs <名字> 读一页）：/m)
      expect(printed.join('\n')).toMatch(/^one：\n\s+one\/boot\s+Booting：启动$/m)
      expect(printed.join('\n')).toMatch(/^two：\n\s+two\/flash\s+Flashing$/m)
      // One module's pages only.
      printed.length = 0
      await cliRun('docs', '--module', 'two')
      expect(printed.join('\n')).toMatch(/two\/flash/)
      expect(printed.join('\n')).not.toMatch(/one\/boot/)
      // `docs <module>` lists that module's pages too.
      printed.length = 0
      await cliRun('docs', 'one')
      expect(printed.join('\n')).toMatch(/one\/boot/)
      expect(printed.join('\n')).not.toMatch(/two\/flash/)
      // Read one page by `<module>/<page>`, or by --module and the page name; the body is Markdown.
      printed.length = 0
      await cliRun('docs', 'one/boot')
      expect(printed.join('\n')).toBe('# Booting\n\nHow it boots.')
      printed.length = 0
      await cliRun('docs', 'boot', '--module', 'one')
      expect(printed.join('\n')).toBe('# Booting\n\nHow it boots.')
      // The same as data.
      printed.length = 0
      await cliRun('docs', 'one/boot', '--json')
      expect(JSON.parse(printed.join(''))).toEqual({ name: 'one/boot', title: 'Booting', about: '启动', text: '# Booting\n\nHow it boots.\n' })
      printed.length = 0
      await cliRun('docs', '--module', 'two', '--json')
      expect(JSON.parse(printed.join(''))).toEqual({ docs: [{ name: 'two/flash', title: 'Flashing' }] })
      await expect(cliRun('docs', 'one/missing')).rejects.toThrow(/没有帮助页/)
    } finally { console.log = log; await running.close(); lab.kernel.db.close() }
  })
})
