/**
 * Help pages modules report at runtime: a module registers Markdown through `ctx.doc` (or `lab.docs.add`), boardd
 * serves it beside the release's own pages and those a market brings (`GET /api/docs`), and `boardlab docs` lists and
 * reads them. Taking the module down takes its pages away; a page named `<module>/<page>` must be a valid name.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCli } from '../src/cli/main.ts'
import { main } from '../bare/boardlab.ts'
import { openDatabase } from '../src/core/db.ts'
import { BoardLab } from '../src/core/lab.ts'
import type { Module } from '../src/core/module.ts'
import { serve } from '../src/server/http.ts'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'boardlab-docs-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const labOf = (modules: Module[] = [], name = 'docs.sqlite') => new BoardLab({ db: openDatabase(join(dir, name)), modules })

describe('module-reported help pages', () => {
  it('registers a page as <module>/<page>, titled by its heading or the title given, and serves it beside the release\'s own', async () => {
    const lab = labOf([{
      id: 'probe', title: '探针',
      setup: (_lab, ctx) => {
        ctx.doc({ name: 'flash', about: '刷机机制和开洞', text: '# How a flash runs\n\nStages and hooks.\n' })
        ctx.doc({ name: 'notes', title: 'Notes', text: 'no heading\n' })
        return {}
      },
    }])
    expect(lab.docs.list()).toEqual([
      { name: 'probe/flash', title: 'How a flash runs', about: '刷机机制和开洞' },
      { name: 'probe/notes', title: 'Notes' },
    ])
    expect(lab.docs.get('probe/flash')).toEqual({ name: 'probe/flash', title: 'How a flash runs', about: '刷机机制和开洞', text: '# How a flash runs\n\nStages and hooks.\n' })
    const running = await serve(lab, { port: 0, socketPath: join(dir, 'b.sock'), uiDir: null })
    try {
      const base = `http://127.0.0.1:${(running.http[0]!.address() as { port: number }).port}`
      expect(await (await fetch(`${base}/api/docs`)).json()).toEqual({ docs: [{ name: 'probe/flash', title: 'How a flash runs', about: '刷机机制和开洞' }, { name: 'probe/notes', title: 'Notes' }] })
      expect(await (await fetch(`${base}/api/docs?module=probe`)).json()).toEqual({ docs: [{ name: 'probe/flash', title: 'How a flash runs', about: '刷机机制和开洞' }, { name: 'probe/notes', title: 'Notes' }] })
      expect(await (await fetch(`${base}/api/docs?module=other`)).json()).toEqual({ docs: [] })
      const page = { name: 'probe/flash', title: 'How a flash runs', about: '刷机机制和开洞', text: '# How a flash runs\n\nStages and hooks.\n' }
      // Encoded as one segment and with a literal slash (how the page's help links write it).
      expect(await (await fetch(`${base}/api/docs/probe%2Fflash`)).json()).toEqual(page)
      expect(await (await fetch(`${base}/api/docs/probe/flash`)).json()).toEqual(page)
      expect((await fetch(`${base}/api/docs/probe%2Fmissing`)).status).toBe(404)
      expect((await fetch(`${base}/api/docs/probe/missing`)).status).toBe(404)
    } finally { await running.close() }
    lab.kernel.db.close()
  })

  it('lists release pages, market pages and reported pages together, a reported page winning over the same name', async () => {
    const lab = labOf([{ id: 'probe', title: '探针', setup: (_l, ctx) => { ctx.doc({ name: 'usage', about: '上报的', text: '# Reported\n' }); return {} } }])
    const own = join(dir, 'help'); mkdirSync(own); writeFileSync(join(own, 'site.md'), '# The site\n')
    const marketFile = join(dir, 'market-usage.md'); writeFileSync(marketFile, '# Market\n')
    const running = await serve(lab, { port: 0, socketPath: join(dir, 'mixed.sock'), uiDir: null, docsDir: own,
      marketDocs: () => [{ name: 'probe/usage', title: 'Market', file: marketFile }, { name: 'other/page', title: 'Other', file: marketFile }] })
    try {
      const base = `http://127.0.0.1:${(running.http[0]!.address() as { port: number }).port}`
      expect(await (await fetch(`${base}/api/docs`)).json()).toEqual({ docs: [
        { name: 'site', title: 'The site' },
        { name: 'other/page', title: 'Other' },
        { name: 'probe/usage', title: 'Reported', about: '上报的' },
      ] })
      expect(await (await fetch(`${base}/api/docs/probe%2Fusage`)).json()).toMatchObject({ title: 'Reported', text: '# Reported\n' })
      expect(await (await fetch(`${base}/api/docs/other%2Fpage`)).json()).toMatchObject({ title: 'Market', text: '# Market\n' })
      expect(await (await fetch(`${base}/api/docs/site`)).json()).toEqual({ name: 'site', title: 'The site', text: '# The site\n' })
    } finally { await running.close(); lab.kernel.db.close() }
  })

  it('takes a module\'s pages away with the module, and refuses a bad name, an empty body or a duplicate', async () => {
    const bad: Array<{ doc: { name: string, text: string }, error: string }> = []
    const lab = labOf([
      {
        id: 'probe', title: '探针',
        setup: (_lab, ctx) => {
          ctx.doc({ name: 'usage', text: '# Use\n' })
          for (const doc of [{ name: 'Bad', text: 'x' }, { name: 'a/b', text: 'x' }, { name: '', text: 'x' }, { name: 'empty', text: '  ' }]) {
            try { ctx.doc(doc) } catch (error) { bad.push({ doc, error: (error as Error).message }) }
          }
          return {}
        },
      },
    ])
    expect(bad).toHaveLength(4)
    expect(bad.map(item => item.error).join('\n')).toMatch(/不合法/)
    expect(bad.map(item => item.error).join('\n')).toMatch(/没有内容/)
    expect(lab.docs.list().map(doc => doc.name)).toEqual(['probe/usage'])
    // A second page with the same name is refused, while the module is set up.
    expect(() => {
      const twice = labOf([{ id: 'twice', title: 't', setup: (_l, ctx) => { ctx.doc({ name: 'a', text: 'x' }); ctx.doc({ name: 'a', text: 'y' }); return {} } }], 'twice.sqlite')
      void twice
    }).toThrow(/重复/)
    await lab.loader.remove('probe')
    expect(lab.docs.list()).toEqual([])
    expect(lab.docs.get('probe/usage')).toBeNull()
    lab.kernel.db.close()
  })
})
