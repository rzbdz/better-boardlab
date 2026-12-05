/**
 * `scripts/check-assembly.mjs` from both kinds of checkout: one with a market beside it, where every module it names is
 * checked against that market's manifest, and one without (`git clone` alone, which is what a release is built from)
 * — the bare clone has no market to read, so it says which modules it could not verify rather than failing. Its first
 * version crashed there (`offered.get(id)` is undefined with no market checked out).
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/** A distribution tree the checker can run in: `check-assembly.mjs`, the `src/modules` it has, and `assembly.json`. */
function tree({ modules, markets = [], manifest }: { modules: string[], markets?: string[], manifest?: string[] }): string {
  const dir = mkdtempSync(join(tmpdir(), 'assembly-'))
  mkdirSync(join(dir, 'scripts')); mkdirSync(join(dir, 'src/modules'), { recursive: true })
  execFileSync('cp', [join(import.meta.dirname, '..', 'scripts', 'check-assembly.mjs'), join(dir, 'scripts')])
  for (const id of modules) mkdirSync(join(dir, 'src/modules', id))
  writeFileSync(join(dir, 'assembly.json'), JSON.stringify({
    markets: [{ id: 'pub', url: 'https://github.com/rzbdz/boardlab-modules-pub.git' }],
    modules: [...modules, ...(manifest ?? [])],
  }))
  return dir
}

/** A market's copy beside the tree, as `BOARDLAB_PUB_MARKET` names it. */
function marketBespoke(parent: string, offered: string[]): string {
  const dir = join(parent, 'boardlab-modules-pub')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'market.json'), JSON.stringify({ modules: offered.map(id => ({ id })) }))
  return dir
}

describe('the assembly check', () => {
  it('reads a market beside the tree and holds every module it ships against it', () => {
    const parent = mkdtempSync(join(tmpdir(), 'assembly-'))
    const dir = tree({ modules: ['system'], manifest: ['boardctrl', 'local'] })
    renameSync(dir, join(parent, 'better-boardlab'))
    const where = join(parent, 'better-boardlab')
    marketBespoke(parent, ['boardctrl', 'local'])
    const out = execFileSync(process.execPath, [join(where, 'scripts/check-assembly.mjs')], { encoding: 'utf8', env: { ...process.env, BOARDLAB_PUB_MARKET: join(parent, 'boardlab-modules-pub') } })
    expect(out).toMatch(/assembly: 3 modules \(1 here, 2 from boardlab-modules-pub\)/)
  })

  it('says a module no checked-out market offers, instead of a count it cannot make', () => {
    const parent = mkdtempSync(join(tmpdir(), 'assembly-'))
    const dir = tree({ modules: ['system'], manifest: ['boardctrl'] })
    renameSync(dir, join(parent, 'better-boardlab'))
    const where = join(parent, 'better-boardlab')
    marketBespoke(parent, ['local'])
    expect(() => execFileSync(process.execPath, [join(where, 'scripts/check-assembly.mjs')], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, BOARDLAB_PUB_MARKET: join(parent, 'boardlab-modules-pub') } }))
      .toThrow(/no market here offers it/)
  })

  it('runs in a bare clone with no market to read: the modules it cannot verify are named, not a crash', () => {
    const parent = mkdtempSync(join(tmpdir(), 'assembly-'))
    const dir = tree({ modules: ['system'], manifest: ['boardctrl', 'local'] })
    renameSync(dir, join(parent, 'better-boardlab'))
    const where = join(parent, 'better-boardlab')
    const out = execFileSync(process.execPath, [join(where, 'scripts/check-assembly.mjs')], { encoding: 'utf8', env: { ...process.env, BOARDLAB_PUB_MARKET: '', PATH: process.env.PATH } })
    expect(out).toMatch(/assembly: 3 modules \(1 here, 2 from a market not checked out here\)/)
    expect(out).toMatch(/not checked out here: pub/)
  })

  it('refuses a module directory the assembly does not enable', () => {
    const parent = mkdtempSync(join(tmpdir(), 'assembly-'))
    const dir = tree({ modules: ['system', 'stray'] })
    renameSync(dir, join(parent, 'better-boardlab'))
    marketBespoke(parent, [])
    // `stray` is in src/modules but the tree lists it below; rewrite the manifest without it.
    writeFileSync(join(parent, 'better-boardlab', 'assembly.json'), JSON.stringify({ markets: [{ id: 'pub', url: 'https://github.com/rzbdz/boardlab-modules-pub.git' }], modules: ['system'] }))
    expect(() => execFileSync(process.execPath, [join(parent, 'better-boardlab', 'scripts/check-assembly.mjs')], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, BOARDLAB_PUB_MARKET: join(parent, 'boardlab-modules-pub') } }))
      .toThrow(/src\/modules\/stray is in this distribution but assembly.json does not enable it/)
  })
})
