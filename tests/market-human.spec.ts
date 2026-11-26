/**
 * The first module moved out of this distribution into a market, loaded the way a machine loads it: cloned from a real
 * repository into a state directory, the manifest read, and the module imported by a Node process with `boardlab`
 * pointed at this build's SDK (as boardd does). If the SDK lacks one name the module uses, that import fails — which is
 * what moving the rest of the modules depends on.
 *
 * It runs in a child process because that is the only place Node's own resolver points `boardlab` at the SDK: a test
 * runner's bundler does not, and the point of this test is the boundary itself.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { marketsOf, syncMarket, writeRecords } from 'boardlab-core/server/markets.ts'

const market = process.env.BOARDLAB_PUB_MARKET ?? '/root/workspace/boardlab-modules-pub'
const sdk = join(process.cwd(), 'dist/sdk.js')
// Built by `pnpm run build`: a market module resolves `boardlab` to it, and moving the modules is what the build is for.
const usable = existsSync(sdk) && existsSync(join(market, 'market.json'))

/** A state directory with the public market cloned into it, as `boardlab market add` leaves one. */
async function stateWithMarket(): Promise<string> {
  const state = mkdtempSync(join(tmpdir(), 'boardlab-pub-'))
  const synced = await syncMarket(state, 'pub', { url: market })
  writeRecords(state, [{ id: 'pub', url: market, branch: null, commit: synced.commit }])
  return state
}

describe.skipIf(!usable)('a module from the public market', () => {
  it('imports as a module, sets itself up in a lab, and brings the commands its manifest names', async () => {
    const state = await stateWithMarket()
    const offered = marketsOf(state)[0]!.modules.find(item => item.id === 'human')!
    expect(offered).toMatchObject({ id: 'human', title: '人工请求', market: 'pub' })
    // What a boardd says it offers (`GET /api/cli/commands`), and that one of them runs here and talks to its lab.
    const script = join(state, 'run.mjs')
    writeFileSync(script, [
      "import { registerHooks } from 'node:module'",
      "import { pathToFileURL } from 'node:url'",
      'let sdk = null',
      "registerHooks({ resolve(specifier, context, next) { return specifier === 'boardlab' && sdk ? { url: sdk, shortCircuit: true, format: 'module' } : next(specifier, context) } })",
      'sdk = process.env.SDK',
      'const file = process.env.ENTRY',
      'const { loadCommands, describe } = await import(process.env.MARKET_CLI)',
      'const { group, problem } = await loadCommands(file, process.env.MODULE)',
      'if (problem) throw new Error(problem)',
      'const described = describe(group)',
      'const { human } = await import(process.env.MODULE_ENTRY)',
      'const { BoardLab } = await import(process.env.LAB)',
      'const { openDatabase } = await import(process.env.DB)',
      'const lab = new BoardLab({ db: openDatabase(process.env.DATABASE), modules: [human] })',
      'console.log(JSON.stringify({ id: human.id, open: lab.service("human").inbox().open, endpoints: lab.api.list().filter(item => item.path.startsWith("/api/human")).length, commands: described.map(item => item.name), heading: described[0].group.title }))',
    ].join('\n'))
    const root = process.cwd()
    const env = {
      ...process.env,
      SDK: pathToFileURL(sdk).href,
      ENTRY: offered.cli!,
      MODULE: 'human',
      MODULE_ENTRY: pathToFileURL(offered.entry).href,
      MARKET_CLI: pathToFileURL(join(root, 'core/src/cli/market-cli.ts')).href,
      LAB: pathToFileURL(join(root, 'core/src/core/lab.ts')).href,
      DB: pathToFileURL(join(root, 'core/src/core/db.ts')).href,
      DATABASE: join(state, 'boards.sqlite'),
    }
    // Node 24 runs the module's and the core's TypeScript as it is, as boardd does.
    const out = execFileSync(process.execPath, ['--experimental-transform-types', '--no-warnings', script], { env, encoding: 'utf8', cwd: state })
    expect(JSON.parse(out.trim().split('\n').at(-1)!)).toEqual({ id: 'human', open: 0, endpoints: 4, commands: ['ask'], heading: '人工请求' })
  }, 60_000)

  it('is gone from this distribution: one owner for one module', () => {
    // The move is the point: a module in a market moves, it is not copied, or two boardds could load two of it.
    expect(() => execFileSync('git', ['ls-files', '--error-unmatch', 'src/modules/human'], { cwd: process.cwd(), stdio: 'pipe' })).toThrow()
  })
})
