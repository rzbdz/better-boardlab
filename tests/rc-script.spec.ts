/**
 * `scripts/rc.mjs` with `--push`: the artifact branch is committed in a scratch repository that has no remotes, so a
 * remote name (`origin`) must be resolved to its URL before pushing and writing the README. A URL passed directly is
 * used as it is.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const made: string[] = []
afterEach(() => { for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true }) })

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

/** A checkout on `rc/1.0.0rc1` with a stub release.mjs (the real build is not what this tests) and a bare remote. */
function checkout() {
  const parent = mkdtempSync(join(tmpdir(), 'rc-script-'))
  made.push(parent)
  const root = join(parent, 'better-boardlab')
  const remote = join(parent, 'remote.git')
  mkdirSync(join(root, 'scripts'), { recursive: true })
  execFileSync('git', ['init', '-q', '--bare', remote])
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'boardlab', version: '1.0.0rc1' }))
  // What a cut RC leaves in --out: the manifest, the tarball (named by the manifest), install.sh and the notes.
  writeFileSync(join(root, 'scripts/release.mjs'), `import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const out = process.argv[process.argv.indexOf('--out') + 1]
const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const file = \`boardlab-\${version}.tar.gz\`
mkdirSync(out, { recursive: true })
writeFileSync(join(out, file), 'tarball')
writeFileSync(join(out, 'install.sh'), '#!/bin/sh\\n')
writeFileSync(join(out, 'CHANGELOG.md'), '# notes\\n')
writeFileSync(join(out, 'release.json'), JSON.stringify({ version, revision: 'f'.repeat(40), file, sha256: '0'.repeat(64) }))
`)
  execFileSync('cp', [join(import.meta.dirname, '..', 'scripts', 'rc.mjs'), join(root, 'scripts')])
  git(root, 'init', '-q', '-b', 'rc/1.0.0rc1')
  git(root, 'config', 'user.name', 'Test User')
  git(root, 'config', 'user.email', 'test@example.test')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'tree')
  git(root, 'remote', 'add', 'origin', remote)
  return { root, remote }
}

/** A git config of its own for the child so a developer's signing key does not enter the scratch repository. */
const env = () => ({ ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' })

describe('scripts/rc.mjs --push', () => {
  it('resolves a remote name to its URL for the scratch repository push and the README', () => {
    const { root, remote } = checkout()
    const out = execFileSync(process.execPath, [join(root, 'scripts/rc.mjs'), '--out', join(root, 'release'), '--push', 'origin'], { cwd: root, encoding: 'utf8', env: env() })
    expect(out).toContain('pushed rc/1.0.0rc1 and rc/1.0.0rc1-release to origin')
    const refs = git(remote, 'for-each-ref', '--format=%(refname)')
    expect(refs).toContain('refs/heads/rc/1.0.0rc1\n')
    expect(refs).toContain('refs/heads/rc/1.0.0rc1-release')
    // The README names the resolved URL, not the remote name the scratch repository does not have.
    const readme = git(remote, 'show', 'rc/1.0.0rc1-release:README.md')
    expect(readme).toContain(`-b rc/1.0.0rc1-release ${remote}`)
    expect(readme).not.toContain('origin/better-boardlab.git')
  })

  it('takes a URL as it is', () => {
    const { root, remote } = checkout()
    const out = execFileSync(process.execPath, [join(root, 'scripts/rc.mjs'), '--out', join(root, 'release'), '--push', remote], { cwd: root, encoding: 'utf8', env: env() })
    expect(out).toContain(`pushed rc/1.0.0rc1 and rc/1.0.0rc1-release to ${remote}`)
    expect(git(remote, 'show', 'rc/1.0.0rc1-release:README.md')).toContain(`-b rc/1.0.0rc1-release ${remote}`)
  })
})
