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
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registries } from './modules.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const [name, outArg] = process.argv.slice(2)
if (!name || !outArg) { console.error('usage: node scripts/distribution.mjs <name> <out-dir>'); process.exit(2) }
const spec = JSON.parse(readFileSync(join(root, 'distributions', `${name}.json`), 'utf8'))
const out = resolve(outArg)
const exclude = ['distributions', 'scripts/distribution.mjs', 'internal', ...(spec.exclude ?? [])]
const excluded = path => exclude.some(item => path === item || path.startsWith(`${item}/`))

// What git's index holds, so the export is exactly what is staged or committed, never stray files in the worktree.
// Submodules are gitlinks: recorded with their commit, and re-added by whoever commits the export.
const tracked = execFileSync('git', ['ls-files', '-s', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean).map(line => {
  const [meta, path] = line.split('\t')
  const [mode, object] = meta.split(' ')
  return { mode, object, path }
})
const blobs = new Map(tracked.filter(item => item.mode !== '160000' && !excluded(item.path)).map(item => [item.path, item.object]))
const files = [...blobs.keys()]
// Executables stay executable (install.sh, the CLI launchers).
const executable = new Set(tracked.filter(item => item.mode === '100755').map(item => item.path))
const submodules = tracked.filter(item => item.mode === '160000' && !excluded(item.path)).map(item => ({ path: item.path, commit: item.object }))

// The previous export goes; a checkout's own state stays: .git, submodule checkouts, dependencies and build output.
const kept = new Set(['.git', 'node_modules', 'dist', ...submodules.map(item => item.path.split('/')[0])])
const clear = () => { if (existsSync(out)) for (const entry of readdirSync(out)) if (!kept.has(entry)) rmSync(join(out, entry), { recursive: true, force: true }) }
clear()
mkdirSync(out, { recursive: true })

const text = path => !/\.(bin|itb|png|jpe?g|gif|ico|woff2?)$/i.test(path)
const writeOut = (path, content) => {
  mkdirSync(dirname(join(out, path)), { recursive: true }); writeFileSync(join(out, path), content)
  chmodSync(join(out, path), executable.has(path) ? 0o755 : 0o644)
}
const contents = new Map()
for (const path of files) {
  let content = execFileSync('git', ['cat-file', 'blob', blobs.get(path)], { cwd: root, maxBuffer: 1 << 28 })
  if (text(path)) {
    let body = content.toString('utf8')
    if (path.endsWith('.md')) body = body.replace(/[ \t]*<!-- dist:internal -->[\s\S]*?<!-- \/dist:internal -->[ \t]*\n?/g, '').replace(/\n{3,}/g, '\n\n')
    for (const pattern of spec.dropLines?.[path] ?? []) body = body.split('\n').filter(line => !new RegExp(pattern).test(line)).join('\n')
    content = Buffer.from(body)
  }
  contents.set(path, content)
}

// The architecture rules and registries for the modules this distribution keeps.
const modules = [...new Set(files.filter(path => path.startsWith('src/modules/')).map(path => path.split('/')[2]))]
const rules = JSON.parse(contents.get('architecture.json').toString('utf8'))
rules.modules.dependencies = Object.fromEntries(Object.entries(rules.modules.dependencies).filter(([id]) => modules.includes(id)))
rules.modules.libraries = Object.fromEntries(Object.entries(rules.modules.libraries ?? {}).filter(([id]) => modules.includes(id)))
for (const [id, deps] of Object.entries(rules.modules.dependencies)) {
  const missing = deps.filter(dep => !modules.includes(dep))
  if (missing.length) throw new Error(`module ${id} needs ${missing.join(', ')}, which ${name} leaves out`)
}
contents.set('architecture.json', Buffer.from(`${JSON.stringify(rules, null, 2)}\n`))
const generated = registries(modules, (id, file) => files.includes(`src/modules/${id}/${file}`), rules.modules.dependencies)
for (const [path, body] of Object.entries(generated)) contents.set(path, Buffer.from(body))

// Nothing that must not leave.
const found = []
for (const [path, content] of contents) {
  const lines = content.toString('utf8').split('\n')
  for (const pattern of spec.forbidden ?? []) {
    const regex = new RegExp(pattern, 'i')
    if (regex.test(path)) found.push(`${path}: path matches a forbidden pattern`)
    if (!text(path)) continue
    lines.forEach((line, index) => { if (regex.test(line)) found.push(`${path}:${index + 1}: ${line.trim().slice(0, 120)}`) })
  }
}
const gitmodules = contents.get('.gitmodules')?.toString('utf8') ?? ''
for (const url of gitmodules.matchAll(/url\s*=\s*(\S+)/g)) if (!url[1].startsWith('https://github.com/')) found.push(`.gitmodules: submodule ${url[1]} is not public`)
if (found.length) {
  console.error(`${name}: ${found.length} forbidden matches; nothing exported:\n${found.join('\n')}`)
  clear()
  process.exit(1)
}

for (const [path, content] of contents) writeOut(path, content)
// Into a git checkout (the distribution's own branch): stage the export, its submodules at the commits this tree has.
if (existsSync(join(out, '.git'))) {
  const git = (...args) => execFileSync('git', args, { cwd: out, encoding: 'utf8' })
  git('add', '-A', '--', ...[...contents.keys()].map(path => path.split('/')[0]).filter((top, index, all) => all.indexOf(top) === index))
  git('add', '-u', '.')
  for (const item of submodules) git('update-index', '--add', '--cacheinfo', `160000,${item.commit},${item.path}`)
} else writeFileSync(join(out, '.distribution-submodules.json'), JSON.stringify(submodules, null, 2))
console.log(`${name}: ${contents.size} files, modules ${modules.sort().join(', ')}; submodules ${submodules.map(item => `${item.path}@${item.commit.slice(0, 7)}`).join(', ')}`)
