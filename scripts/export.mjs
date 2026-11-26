/**
 * What a distribution of this repository ships, out of one tree: the files it keeps, each content transformed by the
 * distribution's rules, its registries and architecture rules regenerated for the modules it keeps, and every file
 * scanned for what must not leave. `distribution.mjs` writes it out of the index; `derive.mjs` replays a range of the
 * main branch through it. Internal, like `distribution.mjs`: neither is exported.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { registries } from './modules.mjs'

/** distributions/<name>.json's rules, and the paths no distribution exports. */
export function distributionRules(root, name) {
  const spec = JSON.parse(readFileSync(join(root, 'distributions', `${name}.json`), 'utf8'))
  const exclude = ['distributions', 'scripts/distribution.mjs', 'scripts/export.mjs', 'scripts/derive.mjs', 'scripts/check-derivable.mjs', 'internal', ...(spec.exclude ?? [])]
  return { spec, excluded: path => exclude.some(item => path === item || path.startsWith(`${item}/`)) }
}

/**
 * The exported tree. `entries` are `{ mode, object, path }` as `git ls-tree` or `git ls-files -s` gives them, and
 * `readBlob(object)` reads one. Returns the files to write, their modes, the submodule gitlinks, and the modules kept.
 * Throws when a file holds what must not leave, so nothing is ever half-exported.
 */
export function exportTree({ entries, readBlob, name, spec, excluded }) {
  const kept = entries.filter(entry => entry.mode !== '160000' && !excluded(entry.path))
  const files = kept.map(entry => entry.path)
  // Executables stay executable (install.sh, the CLI launchers).
  const executable = new Set(entries.filter(entry => entry.mode === '100755').map(entry => entry.path))
  const submodules = entries.filter(entry => entry.mode === '160000' && !excluded(entry.path)).map(entry => ({ path: entry.path, commit: entry.object }))

  const text = path => !/\.(bin|itb|png|jpe?g|gif|ico|woff2?)$/i.test(path)
  const contents = new Map()
  for (const entry of kept) {
    let content = readBlob(entry.object)
    if (text(entry.path)) {
      let body = content.toString('utf8')
      if (entry.path.endsWith('.md')) body = body.replace(/[ \t]*<!-- dist:internal -->[\s\S]*?<!-- \/dist:internal -->[ \t]*\n?/g, '').replace(/\n{3,}/g, '\n\n')
      for (const pattern of spec.dropLines?.[entry.path] ?? []) body = body.split('\n').filter(line => !new RegExp(pattern).test(line)).join('\n')
      content = Buffer.from(body)
    }
    contents.set(entry.path, content)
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
  for (const [path, body] of Object.entries(registries(modules, (id, file) => files.includes(`src/modules/${id}/${file}`), rules.modules.dependencies))) contents.set(path, Buffer.from(body))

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
  if (found.length) throw new Error(`${name}: ${found.length} forbidden matches; nothing exported:\n${found.join('\n')}`)

  return { contents, executable, submodules, modules }
}
