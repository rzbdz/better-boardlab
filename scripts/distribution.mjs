#!/usr/bin/env node
/**
 * Exports a distribution of this repository: the files it ships, with internal-only modules and files left out, docs
 * cut down to what it may say, its registries and architecture rules regenerated for the modules it keeps, and every
 * file scanned for what must not leave. Internal: neither this script nor distributions/ is ever exported.
 *
 *   node scripts/distribution.mjs <name> <out-dir>     e.g. github /tmp/export (out-dir is cleared first, keeping .git, submodules, node_modules, dist)
 *
 * Into a git checkout of the distribution's branch the export is staged, submodules at this tree's commits, ready to
 * review and commit; elsewhere the submodule commits are written to .distribution-submodules.json.
 *
 * distributions/<name>.json:
 *   exclude     paths (files or directories) left out; modules are directories under src/modules
 *   dropLines   {file: [regex, …]} lines removed from a file
 *   forbidden   [regex, …] (case-insensitive) that no exported file may contain
 *
 * In Markdown, `<!-- dist:internal -->` … `<!-- /dist:internal -->` blocks are removed (markers included).
 *
 * The rules themselves are scripts/export.mjs's: this writes them out of this tree, scripts/derive.mjs replays a range
 * of this branch through the same rules, so a released distribution can be derived commit by commit.
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { distributionRules, exportTree } from './export.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const [name, outArg] = process.argv.slice(2)
if (!name || !outArg) { console.error('usage: node scripts/distribution.mjs <name> <out-dir>'); process.exit(2) }
const { spec, excluded } = distributionRules(root, name)
const out = resolve(outArg)

// What git's index holds, so the export is exactly what is staged or committed, never stray files in the worktree.
// Submodules are gitlinks: recorded with their commit, and re-added by whoever commits the export.
const entries = execFileSync('git', ['ls-files', '-s', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean).map(line => {
  const [meta, path] = line.split('\t')
  const [mode, object] = meta.split(' ')
  return { mode, object, path }
})
let exported
try {
  exported = exportTree({ entries, readBlob: object => execFileSync('git', ['cat-file', 'blob', object], { cwd: root, maxBuffer: 1 << 28 }), name, spec, excluded })
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
const { contents, executable, submodules, modules } = exported

// The previous export goes; a checkout's own state stays: .git, submodule checkouts, dependencies and build output.
const kept = new Set(['.git', 'node_modules', 'dist', ...submodules.map(item => item.path.split('/')[0])])
if (existsSync(out)) for (const entry of readdirSync(out)) if (!kept.has(entry)) rmSync(join(out, entry), { recursive: true, force: true })
mkdirSync(out, { recursive: true })

for (const [path, content] of contents) {
  mkdirSync(dirname(join(out, path)), { recursive: true }); writeFileSync(join(out, path), content)
  chmodSync(join(out, path), executable.has(path) ? 0o755 : 0o644)
}
// Into a git checkout (the distribution's own branch): stage the export, its submodules at the commits this tree has.
if (existsSync(join(out, '.git'))) {
  const git = (...args) => execFileSync('git', args, { cwd: out, encoding: 'utf8' })
  git('add', '-A', '--', ...[...contents.keys()].map(path => path.split('/')[0]).filter((top, index, all) => all.indexOf(top) === index))
  git('add', '-u', '.')
  for (const item of submodules) git('update-index', '--add', '--cacheinfo', `160000,${item.commit},${item.path}`)
} else writeFileSync(join(out, '.distribution-submodules.json'), JSON.stringify(submodules, null, 2))
console.log(`${name}: ${contents.size} files, modules ${modules.sort().join(', ')}; submodules ${submodules.map(item => `${item.path}@${item.commit.slice(0, 7)}`).join(', ')}`)
