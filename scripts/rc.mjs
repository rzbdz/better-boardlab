#!/usr/bin/env node
/**
 * Cut a release candidate: build and verify its tarball (`scripts/release.mjs`), commit its artifacts on the orphan
 * branch `rc/<version>-release`, and optionally push that branch and the source branch `rc/<version>` to a remote.
 * The source checkout must be on a clean commit whose package.json version is `<major>.<minor>.<patch>rc<N>`.
 *
 *   node scripts/rc.mjs [--out release] [--since <ref>] [--push <remote>]
 *
 * An RC is never tagged and never published as a GitHub release: it is built, installed on the test deployment and
 * tested there. The artifact branch carries README.md, CHANGELOG.md, the tarball, install.sh and release.json, one
 * signed commit named `boardlab <version> release candidate artifacts`.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const option = (name, fallback) => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : fallback }
const out = resolve(option('out', join(root, 'release')))
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()
const push = option('push', null)
// `--push` names a remote of this checkout (`origin`) or a git URL. The orphan branch is committed in a scratch
// repository of its own, which has no remotes, so the name is resolved to its URL once and that URL is pushed to.
const remoteUrl = target => { try { return git(root, 'remote', 'get-url', target) } catch { return target } }
const pushUrl = push ? remoteUrl(push) : null
const sourceUrl = pushUrl ? (pushUrl.endsWith('.git') ? pushUrl : `${pushUrl}/better-boardlab.git`) : '<remote>/better-boardlab.git'
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
if (!/^\d+\.\d+\.\d+rc[1-9]\d*$/.test(version)) throw new Error(`rc.mjs cuts a release candidate; package.json is ${version}`)
const own = name => { try { return git(root, 'config', name) } catch { return '' } }
const branch = `rc/${version}`
const current = git(root, 'rev-parse', '--abbrev-ref', 'HEAD')
if (current !== branch) throw new Error(`cut an RC from its own branch ${branch} (this checkout is on ${current})`)
if (git(root, 'status', '--porcelain')) throw new Error('the checkout has uncommitted changes: an RC is cut from a commit')

const releaseArgs = [join(root, 'scripts/release.mjs'), '--out', out]
if (option('since')) releaseArgs.push('--since', option('since'))
execFileSync(process.execPath, releaseArgs, { cwd: root, stdio: 'inherit' })

const release = JSON.parse(readFileSync(join(out, 'release.json'), 'utf8'))
if (release.version !== version) throw new Error(`release.json says ${release.version}, package.json says ${version}`)
const files = ['install.sh', 'release.json', release.file, 'CHANGELOG.md'].map(file => join(out, file))
for (const file of files) if (!existsSync(file)) throw new Error(`${file} is missing: the release did not build`)

const work = mkdtempSync(join(tmpdir(), 'boardlab-rc-'))
try {
  git(work, 'init', '-q'); git(work, 'checkout', '-q', '--orphan', branch + '-release')
  for (const file of files) copyFileSync(file, join(work, file.split('/').at(-1)))
  writeFileSync(join(work, 'README.md'), `# boardlab ${version}

This is a release candidate of boardlab, installed and tested before a stable release. On the machine that will run
boardlab, as root:

    git clone -q --depth 1 -b ${branch}-release ${sourceUrl} /tmp/boardlab-rc && sh /tmp/boardlab-rc/install.sh; rm -rf /tmp/boardlab-rc

\`release.json\` names the tarball and its sha256; \`CHANGELOG.md\` says what changed since the previous release. An RC
carries no tag and is not a published stable release.
`)
  git(work, 'add', '-A')
  const identity = ['user.name', 'user.email', 'user.signingkey', 'gpg.format', 'gpg.program', 'gpg.ssh.program'].flatMap(name => own(name) ? ['-c', `${name}=${own(name)}`] : [])
  const sign = own('user.signingkey') ? ['-S'] : []
  const signoff = own('user.name') && own('user.email') ? ['-m', `Signed-off-by: ${own('user.name')} <${own('user.email')}>`] : []
  git(work, ...identity, 'commit', '-q', ...sign, '-m', `boardlab ${version} release candidate artifacts`, ...signoff)
  if (pushUrl) {
    git(work, 'push', '-q', '-f', pushUrl, `${branch}-release:${branch}-release`)
    git(root, 'push', '-q', pushUrl, `${branch}:${branch}`)
    console.log(`pushed ${branch} and ${branch}-release to ${push}`)
  } else {
    console.log(`built ${branch}-release locally (commit ${git(work, 'rev-parse', 'HEAD')}); push it with --push <remote>`)
  }
} finally { rmSync(work, { recursive: true, force: true }) }
