#!/usr/bin/env node
/**
 * `assembly.json` is what this distribution is: the module markets it ships with, and the modules it enables by
 * default. The installer builds a machine's first `boardd.json` and `markets.json` from it, so a module that moved, was
 * renamed or left a market must fail here — at check and release time — rather than on a machine that starts boardd and
 * finds a module nobody offers.
 *
 *   node scripts/check-assembly.mjs
 *
 * For each module it names: the module is in `src/modules`, or a checked-out market's `market.json` offers it. For each
 * `src/modules/<id>`: the assembly names it. A market's copy is found through `BOARDLAB_PUB_MARKET` (the test suite's
 * variable, beside this checkout by default) or the sibling directories of this repository. When no market is checked
 * out here — a release is made from a clone — a module that is not in `src/modules` is taken as the market's, and said
 * so: a checkout beside the others (`pnpm check`) verifies it, a bare clone cannot.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const fail = message => { console.error(`!! ${message}`); process.exit(1) }
const read = file => JSON.parse(readFileSync(file, 'utf8'))

const assembly = read(join(root, 'assembly.json'))
if (!Array.isArray(assembly.modules) || !assembly.modules.length) fail('assembly.json names no modules')
if (!Array.isArray(assembly.markets) || !assembly.markets.length) fail('assembly.json names no market')
for (const market of assembly.markets) {
  if (!market || typeof market.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(market.id)) fail('assembly.json: a market needs an id')
  if (typeof market.url !== 'string' || !/^(https?:\/\/|git@|ssh:\/\/)\S+$/.test(market.url)) fail(`assembly.json: market ${market.id} needs a url`)
}
const ids = assembly.modules
if (new Set(ids).size !== ids.length) fail('assembly.json lists a module twice')

/** A market's copy here: `BOARDLAB_PUB_MARKET`, or a sibling directory named after the market. */
function marketCopy(market) {
  const named = market.id === 'pub' ? process.env.BOARDLAB_PUB_MARKET : undefined
  const candidates = [named, join(root, '..', `boardlab-modules-${market.id}`)]
  return candidates.find(path => path && existsSync(join(path, 'market.json'))) ?? null
}
const offered = new Map()   // id -> where the manifest offering it is
const unverified = []       // markets that are not checked out here
let checked = 0             // markets whose manifest was read
for (const market of assembly.markets) {
  const copy = marketCopy(market)
  if (!copy) { unverified.push(market.id); continue }
  checked++
  let manifest
  try { manifest = read(join(copy, 'market.json')) } catch (error) { fail(`market ${market.id}: ${copy}/market.json is not valid JSON (${(error).message})`) }
  for (const item of manifest.modules ?? []) if (typeof item?.id === 'string') offered.set(item.id, copy)
}

const present = readdirSync(join(root, 'src/modules')).filter(name => statSync(join(root, 'src', 'modules', name)).isDirectory())
const problems = []
for (const id of ids) {
  if (present.includes(id)) continue
  if (offered.has(id)) continue
  // No market checked out at all and none checked out here: a bare clone cannot see the manifest. A checkout with a
  // market beside it that does not offer the module is a real problem.
  if (!checked) continue
  problems.push(`assembly.json names ${id}, but no market here offers it (looked in ${[...unverified, ...assembly.markets.map(m => m.id)].join(', ')})`)
}
for (const id of present) if (!ids.includes(id)) problems.push(`src/modules/${id} is in this distribution but assembly.json does not enable it`)
if (problems.length) { for (const problem of problems) console.error(`!! ${problem}`); process.exit(1) }

const fromMarkets = ids.filter(id => !present.includes(id))
const seen = [...new Set(fromMarkets.map(id => offered.get(id)).filter(Boolean).map(path => path.split('/').pop()))]
console.log(`assembly: ${ids.length} modules (${present.length} here, ${fromMarkets.length} from ${seen.join(', ') || 'a market not checked out here'})${unverified.length ? `; not checked out here: ${unverified.join(', ')}` : ''}`)
