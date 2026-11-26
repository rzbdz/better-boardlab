#!/usr/bin/env node
/**
 * Derives a distribution's branch from a range of this repository's commits, each commit becoming the exported tree of
 * that commit — the same rules `distribution.mjs` applies, so the result is exactly what an export of the tip would be.
 * Nothing is merged or patched in: the tree is computed from the whole commit, which is why a derivation has no
 * conflicts however far the two branches have drifted. Internal: never exported.
 *
 *   node scripts/derive.mjs <name> <out-dir> <base> <tip>
 *
 * `<out-dir>` is a git checkout of the distribution's branch, at the export of `<base>` (or earlier): each derived
 * commit is appended there, signed, with its author, date and message kept. A commit whose tree holds something that
 * must not leave has no public form and is not derived; the next one carries its public part in its own tree.
 * Prints what was derived and what was left out, and fails when the tip's tree does not come out as an export of it.
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { distributionRules, exportTree } from './export.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const [name, outArg, base, tip] = process.argv.slice(2)
if (!name || !outArg || !base || !tip) { console.error('usage: node scripts/derive.mjs <name> <out-dir> <base> <tip>'); process.exit(2) }
const { spec, excluded } = distributionRules(root, name)
const out = resolve(outArg)
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
const outGit = (...args) => execFileSync('git', args, { cwd: out, encoding: 'utf8' }).trim()

/** The export of one commit, or null when it holds something that must not leave. */
function exported(commit) {
  const entries = git('ls-tree', '-r', '-z', commit).split('\0').filter(Boolean).map(line => {
    const [meta, path] = line.split('\t')
    const [mode, , object] = meta.split(' ')
    return { mode, object, path }
  })
  return exportTree({ entries, readBlob: object => execFileSync('git', ['cat-file', 'blob', object], { cwd: root, maxBuffer: 1 << 28 }), name, spec, excluded })
}

/** Writes an export into the distribution checkout and stages it as that tree. */
function stage(exportedTree) {
  const { contents, executable, submodules } = exportedTree
  const wanted = new Set([...contents.keys(), ...submodules.map(item => item.path)])
  // A submodule the base had and this tree does not goes entirely: its checkout, its gitlink, its .gitmodules entry.
  for (const path of outGit('ls-files', '--stage').split('\n').filter(Boolean).map(line => line.split('\t')[1])) {
    if (!wanted.has(path)) {
      outGit('update-index', '--force-remove', path)
      rmSync(join(out, path), { recursive: true, force: true })
    }
  }
  // Beside a submodule the tree keeps, a checkout of one it does not is removed too (it is not a tracked path, so the
  // loop above does not see it, and `git add -A` would take it). A submodule at the top level has no such parent: `.`
  // is the checkout itself, and its siblings are not submodules.
  for (const parent of new Set(submodules.map(item => dirname(item.path)))) {
    if (parent === '.' || !existsSync(join(out, parent))) continue
    for (const child of readdirSync(join(out, parent))) {
      if (!wanted.has(`${parent}/${child}`)) rmSync(join(out, parent, child), { recursive: true, force: true })
    }
  }
  const kept = new Set(['.git', 'node_modules', 'dist', ...submodules.map(item => item.path.split('/')[0])])
  for (const entry of readdirSync(out)) if (!kept.has(entry)) rmSync(join(out, entry), { recursive: true, force: true })
  for (const [path, content] of contents) {
    mkdirSync(dirname(join(out, path)), { recursive: true }); writeFileSync(join(out, path), content)
    chmodSync(join(out, path), executable.has(path) ? 0o755 : 0o644)
  }
  outGit('add', '-A', '--', ...[...contents.keys()].map(path => path.split('/')[0]).filter((top, index, all) => all.indexOf(top) === index))
  outGit('add', '-u', '.')
  for (const item of submodules) outGit('update-index', '--add', '--cacheinfo', `160000,${item.commit},${item.path}`)
  return outGit('write-tree')
}

/** The commit's message with where it came from, before its trailers so it still ends with the owner's own. */
function provenance(message, commit) {
  const lines = message.trimEnd().split('\n')
  let at = lines.length
  while (at > 0 && /^[A-Za-z][A-Za-z-]*: /.test(lines[at - 1])) at--
  lines.splice(at, 0, `(cherry picked from commit ${commit})`)
  return `${lines.join('\n')}\n`
}

if (outGit('rev-parse', '--is-inside-work-tree') !== 'true') { console.error(`${out}: not a git checkout`); process.exit(2) }
// A checkout's own submodule revisions are not changes: its gitlinks are written from the index, per commit.
if (outGit('status', '--porcelain', '--ignore-submodules=all')) { console.error(`${out}: uncommitted changes; commit or discard them first`); process.exit(2) }

const commits = git('rev-list', '--reverse', '--no-merges', `${base}..${tip}`).trim().split('\n').filter(Boolean)
let derived = 0, skipped = 0, tree = ''
for (const commit of commits) {
  let exportedTree
  try { exportedTree = exported(commit) } catch (error) {
    skipped++
    console.log(`- ${commit.slice(0, 7)} ${git('log', '-1', '--format=%s', commit).trim()} (nothing public in its tree)`)
    continue
  }
  tree = stage(exportedTree)
  if (tree === outGit('rev-parse', 'HEAD^{tree}')) { console.log(`= ${commit.slice(0, 7)} ${git('log', '-1', '--format=%s', commit).trim()} (tree unchanged)`); continue }
  const message = provenance(git('log', '-1', '--format=%B', commit), commit)
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: git('log', '-1', '--format=%an', commit).trim(), GIT_AUTHOR_EMAIL: git('log', '-1', '--format=%ae', commit).trim(),
    GIT_AUTHOR_DATE: git('log', '-1', '--format=%aI', commit).trim(),
    GIT_COMMITTER_NAME: git('log', '-1', '--format=%cn', commit).trim(), GIT_COMMITTER_EMAIL: git('log', '-1', '--format=%ce', commit).trim(),
    GIT_COMMITTER_DATE: git('log', '-1', '--format=%cI', commit).trim(),
  }
  const made = execFileSync('git', ['commit-tree', tree, '-p', 'HEAD', '-S', '-F', '-'], { cwd: out, input: message, encoding: 'utf8', env }).trim()
  outGit('reset', '--hard', made)
  derived++
  console.log(`+ ${commit.slice(0, 7)} ${made.slice(0, 7)} ${git('log', '-1', '--format=%s', commit).trim()}`)
}

// The point of the exercise: the derived tip is exactly what an export of the tip is.
const expected = stage(exported(tip))
if (expected !== outGit('rev-parse', 'HEAD^{tree}')) { console.error(`${out}: derived tree is not an export of ${tip}`); process.exit(1) }
console.log(`${name}: ${derived} commits derived, ${skipped} left out; ${outGit('log', '-1', '--format=%h')} is an export of ${git('rev-parse', '--short', tip).trim()}`)
