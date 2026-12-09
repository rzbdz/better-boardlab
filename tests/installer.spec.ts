/**
 * scripts/install.sh (the bootstrap) and setup.sh (a release's installer), run for real as a CLI-only install into a
 * temporary home: from a git server's project API with a token (sent only there, kept for updates), a release directory
 * and a git branch; an install made by the installer from before setup.sh updated; refusing a tarball whose sha256 does
 * not match release.json; and the service install's boardd.json step on its own.
 */
import { describe, expect, it } from 'vitest'
import { execFile, execFileSync } from 'node:child_process'
/** A state directory a step reads: the test's own, made from the prefix's path. */
const state_for = (prefix: string) => join(prefix, 'state')
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { dir, useTempDir } from './helpers.ts'

useTempDir()

const installer = join(import.meta.dirname, '../scripts/install.sh')
const setup = join(import.meta.dirname, '../scripts/setup.sh')
/** The signed-tag test signs with gpg; without one there is nothing to check that a machine would not refuse. */
const gpgAvailable = (() => { try { execFileSync('gpg', ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()

/** A release tarball holding a CLI that prints its version, with both the bootstrap install.sh and its setup.sh. */
function release(version: string, revision = 'a'.repeat(40), metadata: { manifest?: boolean, legacyRevision?: boolean } = {}) {
  const stage = join(dir, 'stage', `boardlab-${version}`)
  mkdirSync(join(stage, 'dist'), { recursive: true })
  writeFileSync(join(stage, 'dist/cli.js'), `console.log('cli ${version}', process.argv.slice(2).join(' '))\n`)
  writeFileSync(join(stage, 'VERSION'), `${version}\n`); writeFileSync(join(stage, 'REVISION'), `${metadata.legacyRevision ? revision : revision.padEnd(40, '0').slice(0, 40)}\n`)
  if (metadata.manifest !== false) writeFileSync(join(stage, 'package.json'), JSON.stringify({ name: 'boardlab', version, private: true }))
  writeFileSync(join(stage, 'install.sh'), readFileSync(installer))
  writeFileSync(join(stage, 'setup.sh'), readFileSync(setup))
  const file = join(dir, `boardlab-${version}.tar.gz`)
  return new Promise<{ file: string, json: string }>((resolve, reject) => execFile('tar', ['-czf', file, '-C', join(dir, 'stage'), `boardlab-${version}`], error => {
    if (error) return reject(error)
    const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex')
    resolve({ file, json: JSON.stringify({ version, revision: metadata.legacyRevision ? revision : revision.padEnd(40, '0').slice(0, 40), file: `boardlab-${version}.tar.gz`, sha256 }) })
  }))
}

/** A release directory source: release.json and the tarball it names, in their own directory. */
async function releaseDir(version: string, revision = 'a'.repeat(40), metadata: { manifest?: boolean, legacyRevision?: boolean } = {}) {
  const { file, json } = await release(version, revision, metadata)
  const source = join(dir, `src-${version}`)
  mkdirSync(source, { recursive: true })
  writeFileSync(join(source, 'release.json'), json)
  writeFileSync(join(source, `boardlab-${version}.tar.gz`), readFileSync(file))
  return source
}

/** A project API serving a project's files from its release branch, to the right token only. */
async function projectApi(files: Record<string, Buffer | string>, token: string) {
  const asked: string[] = []
  const server = createServer((req, res) => {
    asked.push(`${req.url} token=${req.headers['private-token'] ?? ''}`)
    const match = /^\/api\/v4\/projects\/7\/repository\/files\/([^/]+)\/raw\?ref=release$/.exec(req.url ?? '')
    if (req.headers['private-token'] !== token) { res.statusCode = 404; return res.end('{"message":"404 Project Not Found"}') }
    const body = match ? files[decodeURIComponent(match[1]!)] : undefined
    if (body === undefined) { res.statusCode = 404; return res.end() }
    res.end(body)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v4/projects/7#release`, asked, close: () => server.close() }
}

const run = (args: string[], env: Record<string, string> = {}) => new Promise<{ code: number, out: string }>(resolve =>
  execFile('sh', [installer, '--cli', '--node', process.execPath, ...args], { env: { ...process.env, HOME: join(dir, 'home'), ...env }, timeout: 60_000 },
    (error, stdout, stderr) => resolve({ code: error ? Number((error as { code?: number }).code ?? 1) : 0, out: stdout + stderr })))

describe('install.sh', () => {
  it('installs from a private project API with a token, and keeps the token for updates', async () => {
    const { file, json } = await release('0.9.0')
    const api = await projectApi({ 'release.json': json, 'boardlab-0.9.0.tar.gz': readFileSync(file) }, 'glpat-test')
    try {
      const denied = await run(['--from', api.url])
      expect(denied.code).not.toBe(0)
      expect(denied.out).toMatch(/without a token \(a private project needs --token\)/)
      const done = await run(['--from', api.url], { BOARDLAB_TOKEN: 'glpat-test' })
      expect(done.out).toContain('boardlab 0.9.0 CLI is in')
      const prefix = join(dir, 'home/.local/share/boardlab')
      expect(readFileSync(join(prefix, 'release-source'), 'utf8').trim()).toBe(api.url)
      expect(readFileSync(join(prefix, 'release-token'), 'utf8').trim()).toBe('glpat-test')
      expect(statSync(join(prefix, 'release-token')).mode & 0o077).toBe(0)
      await new Promise<void>(resolve => execFile(join(dir, 'home/.local/bin/boardlab'), ['version'], (_e, stdout) => { expect(stdout).toContain('cli 0.9.0 version'); resolve() }))
      // Again without the token given: the kept one is used, and it finds this version already there.
      expect((await run(['--from', api.url])).out).toContain('already installed')
      expect(api.asked.every(line => line.startsWith('/api/v4/projects/7/'))).toBe(true)
    } finally { api.close() }
  })

  it('makes the first boardd.json and markets.json from the release\'s assembly, then only adds what is new', () => {
    // The service install's step, run on its own (a service install needs root and systemd): the assembly block, its
    // functions, and the offering itself. The release directory is a fixture with the assembly this distribution ships.
    const text = readFileSync(setup, 'utf8')
    const step = /^ASSEMBLY=.*\n[\s\S]*?^offer_modules\(\) \{\n[\s\S]*?^\}\n/m.exec(text)![0]
    const root = join(dir, 'release'), assembly = JSON.parse(readFileSync(join(import.meta.dirname, '../assembly.json'), 'utf8'))
    mkdirSync(join(root, 'releases'), { recursive: true })
    mkdirSync(join(root, 'releases', '0.9.0-abc'), { recursive: true })
    writeFileSync(join(root, 'releases', '0.9.0-abc', 'assembly.json'), JSON.stringify(assembly))
    const state = join(dir, 'state'), config = join(state, 'boardd.json')
    mkdirSync(state, { recursive: true })
    const offer = (offered: string) => execFileSync('sh', ['-c', `say() { echo "==> $*"; }\n${step}\noffer_modules; echo "OFFERED=$OFFERED"`],
      { env: { ...process.env, STATE: state, PREFIX: root, VERSION: '0.9.0', REV: 'abc', NODE: process.execPath, FLAGS: '', OFFERED: offered }, encoding: 'utf8' }).trim().split('\n').sort().join(' ')
    const all = assembly.modules as string[]
    // First install: the assembly's modules, in its order, and the market it ships with.
    expect(offer('')).toBe(`OFFERED=${all.join(' ')} added the module markets this release ships with: pub (boardd fetches them at its next start)`)
    expect(Object.keys(JSON.parse(readFileSync(config, 'utf8')).modules)).toEqual(all)
    // A machine with no market of its own gets the pub one recorded, so its modules have somewhere to come from.
    // The market's branch comes from the assembly: a fresh install must get the modules this release was verified
    // with, not the market's head (whose `login-disable` wants a module this line does not ship).
    expect(JSON.parse(readFileSync(join(state, 'markets.json'), 'utf8'))).toEqual({ markets: assembly.markets.map((m: { id: string, url: string, branch?: string }) => ({ id: m.id, url: m.url, branch: typeof m.branch === 'string' ? m.branch : null, commit: null })) })
    // An update from a release that had none of them, to a config with no modules at all.
    writeFileSync(config, '{ "modules": {}, "port": 1 }\n'); chmodSync(config, 0o600)
    // It has a market now (the pub one, from the first run): its owner's own markets are not touched again.
    expect(offer('')).toBe(`OFFERED=${all.join(' ')}`)
    expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual({ modules: Object.fromEntries(all.map(id => [id, {}])), port: 1 })
    expect(statSync(config).mode & 0o777).toBe(0o600)
    // Taken out afterwards: stays out.
    writeFileSync(config, '{ "modules": { "boardctrl": { "x": 1 } } }\n')
    expect(offer(all.join(' '))).toBe(`OFFERED=${all.join(' ')}`)
    expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual({ modules: { boardctrl: { x: 1 } } })
    // Offered before one of them existed: only the new one is added.
    // One of them already offered (the first), only what this release adds after it is added.
    expect(offer(all[0]!)).toBe(`OFFERED=${all.join(' ')}`)
    expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual({ modules: { boardctrl: { x: 1 }, ...Object.fromEntries(all.filter(id => id !== all[0] && id !== 'boardctrl').map(id => [id, {}])) } })
    // A config it cannot read is left alone, and offered again next time.
    writeFileSync(config, '{ modules: oops')
    expect(offer('')).toMatch(new RegExp(`could not add the ${all[0]} module[\\s\\S]*OFFERED=$`))
    expect(readFileSync(config, 'utf8')).toBe('{ modules: oops')
  })

  it('puts the notes of the release it installed beside its program, not one left next to the unpacked copy', () => {
    // The service install's step, run on its own. It runs after the unpacked directory has been moved into releases/,
    // so the notes are read there: the file beside `--unpacked` is where a *directory* release keeps its own, and a
    // stale one left in a shared /tmp must never be copied over a release's real notes.
    const step = /^  NOTES=.*\n.*\n/m.exec(readFileSync(setup, 'utf8'))![0]
    const prefix = join(dir, 'prefix'), unpacked = join(dir, 'tmp', 'boardlab-0.9.0'), release = join(prefix, 'releases', '0.9.0-abc')
    mkdirSync(release, { recursive: true }); mkdirSync(join(dir, 'tmp'), { recursive: true })
    writeFileSync(join(release, 'CHANGELOG.md'), '# boardlab 0.9.0\n\n- the real notes\n')
    // A stale file left where the release was unpacked must never be taken for the release's notes.
    writeFileSync(join(dir, 'tmp', 'CHANGELOG.md'), '# boardlab 0.1.0\n\n- stale\n')
    const run = () => execFileSync('sh', ['-c', step], { env: { ...process.env, PREFIX: prefix, VERSION: '0.9.0', REV: 'abc', UNPACKED: unpacked }, encoding: 'utf8' })
    run()
    expect(readFileSync(join(prefix, 'CHANGELOG.md'), 'utf8')).toContain('the real notes')
    // A release that carries none: nothing stale is kept from a release before it.
    rmSync(join(release, 'CHANGELOG.md'))
    run()
    expect(existsSync(join(prefix, 'CHANGELOG.md'))).toBe(false)
  })

  it('refreshes the market copies before the new worker reads them, and goes on when one cannot be fetched', () => {
    // A handover starts a worker that reads a market's copy as it is on disk: a copy still in an old layout makes every
    // market module fail to load (0.5.5rc7's deploy did). The refresh runs the installed CLI, so what it asks for is
    // that release's own command; a market that cannot be fetched is said and the copy it has is used.
    const step = /^  if \[ -f "\$PREFIX\/current\/dist\/cli\.js" \]; then\n[\s\S]*?^  fi\n/m.exec(readFileSync(setup, 'utf8'))![0]
    const prefix = join(dir, 'prefix'), state = join(dir, 'state')
    mkdirSync(join(prefix, 'current', 'dist'), { recursive: true }); mkdirSync(state, { recursive: true })
    const calls: string[] = []
    const cli = join(prefix, 'current', 'dist', 'cli.js')
    // A CLI that writes down what it was asked; failing when told to, as a fetch with no network does.
    writeFileSync(cli, `const fs = require('fs'); fs.appendFileSync(${JSON.stringify(join(dir, 'calls'))}, process.argv.slice(2).join(' ') + '\\n'); if (process.env.FAIL) process.exit(3)\n`)
    const run = (env: Record<string, string> = {}) => execFileSync('sh', ['-c', `say() { echo "==> $*"; }\n${step}`], { env: { ...process.env, PREFIX: prefix, STATE: state, NODE: process.execPath, FLAGS: '', ...env }, encoding: 'utf8' })
    expect(run()).toContain('refreshing the module markets')
    expect(readFileSync(join(dir, 'calls'), 'utf8').trim()).toBe(`market update --all --state-dir ${state}`)
    // The markets are refreshed before the handover asks for the new worker: the update block precedes the USR2.
    const text = readFileSync(setup, 'utf8')
    expect(text.indexOf('market update --all')).toBeLessThan(text.indexOf('kill -USR2'))
    expect(run({ FAIL: '1' })).toContain('a market could not be refreshed')
  })

  it('does not let a failed market refresh end the install before the handover (setup.sh runs with set -eu)', () => {
    // 1.0.0rc20 met this on sw1: the fetch failed under `set -e`, the bare assignment ended the script after `current`
    // was switched and before the handover, and the host kept serving the old release while the install said nothing.
    const step = /^  if \[ -f "\$PREFIX\/current\/dist\/cli\.js" \]; then\n[\s\S]*?^  fi\n/m.exec(readFileSync(setup, 'utf8'))![0]
    const prefix = join(dir, 'prefix'), state = join(dir, 'state')
    mkdirSync(join(prefix, 'current', 'dist'), { recursive: true }); mkdirSync(state, { recursive: true })
    writeFileSync(join(prefix, 'current', 'dist', 'cli.js'), 'process.exit(4)\n')
    // Run the step the way setup.sh runs it: with `set -e`. A failing refresh must be reported, not fatal.
    const out = execFileSync('sh', ['-c', `set -e\nsay() { echo "==> $*"; }\n${step}\necho reached-after`], { env: { ...process.env, PREFIX: prefix, STATE: state, NODE: process.execPath, FLAGS: '' }, encoding: 'utf8' })
    expect(out).toContain('a market could not be refreshed')
    expect(out).toContain('reached-after')
  })

  it('states the PATH boardd\'s service runs with, so a tool the machine has is found without a login shell', () => {
    // A service gets the service manager's compile-time PATH, not a login shell's: 1.0.0rc1 came up with every lab
    // failing `spawn boardctrl ENOENT` although the machine's boardctrl is in /usr/local/bin. The unit therefore states
    // the PATH itself, with the standard system directories (which hold /usr/local/bin) first. Run on its own, as the
    // service install's other steps are: a service install needs root and systemd.
    const text = readFileSync(setup, 'utf8')
    const step = /^  UNIT_PATH=.*\n[\s\S]*?^  }\n/m.exec(text)![0]
    const unit = execFileSync('sh', ['-c', `say() { echo "==> $*"; }\n${step}\nunit_text`], {
      env: { ...process.env, VERSION: '0.9.0', NODE: '/opt/node/bin/node', FLAGS: '', PREFIX: '/opt/boardlab', PORT: '38127', STATE: '/var/lib/boardlab', HOSTS: '', ORIGIN: '', CORE_UNIT: '' }, encoding: 'utf8',
    })
    const path = /^Environment=PATH=(.+)$/m.exec(unit)?.[1]
    expect(path).toBeDefined()
    const dirs = path!.split(':')
    // The standard system directories come first, and /usr/local/bin — where a machine's own boardctrl, node tools and
    // helper programs are installed — is among them.
    expect(dirs.slice(0, 6)).toEqual(['/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin'])
    expect(new Set(dirs).size).toBe(dirs.length)
    // The pieces the installer fills in are the ones it was given, so a change to the unit is a change here too.
    expect(unit).toMatch(/^ExecStart=\/opt\/node\/bin\/node +\/opt\/boardlab\/current\/dist\/cli\.js serve --supervisor/m)
    expect(unit).toContain('Description=boardd: the board lab (boardlab 0.9.0)')
  })

  it('says what the worker that now serves did not load, and does not fail the install for it', () => {
    // A module a person took out is legitimately not active; a market whose copy broke it is not — and either way the
    // log of the install must show it (0.5.5rc7 came up with every market module failing while setup.sh said success).
    // The whole block: the assignment spans several lines (the node script is one quoted argument), and it is closed by
    // the line that says what did not load.
    const text = readFileSync(setup, 'utf8')
    const from = text.indexOf('  not_loaded=')
    const step = text.slice(from, text.indexOf('\n', text.indexOf('[ -n "$not_loaded" ]')) + 1)
    const prefix = join(dir, 'prefix')
    mkdirSync(prefix, { recursive: true })
    const answer = (body: unknown) => writeFileSync(join(dir, 'answer.json'), JSON.stringify(body))
    // A CLI that prints one state: the endpoint is asked with curl, so the fake is a `curl` first on PATH.
    const bin = join(dir, 'bin'); mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'curl'), `#!/bin/sh\ncat '${join(dir, 'answer.json')}'\n`)
    chmodSync(join(bin, 'curl'), 0o755)
    // The last line says a warning only when there is one: an `&&` whose left side is false is the block's exit
    // status, so the script is run and its output read whatever that status is.
    const run = () => {
      try { return execFileSync('sh', ['-c', `say() { echo "==> $*"; }\n${step}`], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, PREFIX: prefix, STATE: state_for(prefix), NODE: process.execPath, FLAGS: '', PORT: '38127' }, encoding: 'utf8' }) }
      catch (error) { const failed = error as { stdout?: string }; if (typeof failed.stdout !== 'string') throw error; return failed.stdout }
    }
    answer({ plugins: [{ id: 'system', title: 's', status: 'active', why: null }, { id: 'boardctrl', title: 'b', status: 'failed', why: 'index.ts 没有默认导出一个模块' }, { id: 'claude', title: 'c', status: 'pending', why: '要 alerts' }] })
    const said = run()
    expect(said).toContain('did not load: boardctrl（index.ts 没有默认导出一个模块）、claude（要 alerts）')
    expect(said).not.toContain('system')
    // A module that failed to import never becomes a plugin at all (0.5.5rc7: every market module, for a stale copy):
    // the state's load problems are reported too, so nothing a person asked for passes unseen.
    answer({ plugins: [{ id: 'system', title: 's', status: 'active', why: null }], loadProblems: [{ id: 'jtag-debugger', market: 'pub', problem: 'pub/jtag-debugger: 没有默认导出一个模块' }] })
    expect(run()).toContain('did not load: pub/jtag-debugger: 没有默认导出一个模块')
    // Every module active and nothing failed to load: nothing said at all.
    answer({ plugins: [{ id: 'system', title: 's', status: 'active', why: null }] })
    expect(run()).not.toContain('did not load')
  })

  it('installs from a release directory, keeps itself as the installed install.sh, and updates from there', async () => {
    const prefix = join(dir, 'home/.local/share/boardlab')
    const first = await run(['--from', await releaseDir('0.9.0')])
    expect(first.out).toContain('boardlab 0.9.0 CLI is in')
    expect(first.out).toContain('cli 0.9.0 install -g')                     // the skill, for the AI tools this user has set up
    expect(readFileSync(join(prefix, 'release-source'), 'utf8').trim()).toBe(join(dir, 'src-0.9.0'))
    expect(readFileSync(join(prefix, 'install.sh'), 'utf8')).toBe(readFileSync(installer, 'utf8'))
    expect(existsSync(join(prefix, 'release-token'))).toBe(false)
    // An update: the installed install.sh, given the next release, runs that release's setup.sh.
    const next = await releaseDir('0.9.2', 'def5678')
    const update = await new Promise<string>(resolve => execFile('sh', [join(prefix, 'install.sh'), '--cli', '--from', next], { env: { ...process.env, HOME: join(dir, 'home') } }, (_e, o, e) => resolve(o + e)))
    expect(update).toContain('boardlab 0.9.2 CLI is in')
    expect(readFileSync(join(prefix, 'current/VERSION'), 'utf8').trim()).toBe('0.9.2')
  })

  it('installs the stable cut of an RC\'s own revision, instead of taking it for the RC already there', async () => {
    // A stable release is cut from the commit the last RC was: same revision, another version. "Already installed" on
    // the revision alone would leave `current` on the RC while update said the stable was in.
    const prefix = join(dir, 'home/.local/share/boardlab')
    expect((await run(['--from', await releaseDir('0.9.1rc2', 'c'.repeat(40))])).out).toContain('boardlab 0.9.1rc2 CLI is in')
    const stable = await run(['--from', await releaseDir('0.9.1', 'c'.repeat(40))])
    expect(stable.out).toContain('boardlab 0.9.1 CLI is in')
    expect(readFileSync(join(prefix, 'current/VERSION'), 'utf8').trim()).toBe('0.9.1')
    expect(readFileSync(join(prefix, 'current/REVISION'), 'utf8').trim()).toBe('c'.repeat(40))
    // The same release again is still "already installed".
    expect((await run(['--from', await releaseDir('0.9.1', 'c'.repeat(40))])).out).toContain('already installed')
  })

  it('installs from a branch of a git repository', async () => {
    const { file, json } = await release('0.9.0')
    const work = join(dir, 'work'), bare = join(dir, 'releases.git')
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
    mkdirSync(work, { recursive: true })
    git(work, 'init', '-q', '-b', 'release')
    writeFileSync(join(work, 'release.json'), json); writeFileSync(join(work, 'boardlab-0.9.0.tar.gz'), readFileSync(file))
    git(work, 'add', '.'); git(work, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'release')
    git(dir, 'clone', '-q', '--bare', work, bare)
    const source = `${bare}#release`
    const done = await run(['--from', source])
    expect(done.out).toContain('boardlab 0.9.0 CLI is in')
    expect(readFileSync(join(dir, 'home/.local/share/boardlab/release-source'), 'utf8').trim()).toBe(source)
    expect((await run(['--from', `${bare}#nothere`])).out).toContain('could not fetch branch nothere')
  })

  it.skipIf(!gpgAvailable)('holds a git source to the release tag it serves: signed, and naming the release\'s revision', async () => {
    // A git source can carry more than the tarball: a stable release's signed `v<version>` tag. The tarball from the
    // release branch names the revision the tag must stand at, so a release served by mistake (or a branch moved on)
    // is refused before anything is installed. Signed with a throw-away key in this test's own GnuPG home.
    const gnupg = join(dir, 'gnupg')
    mkdirSync(gnupg, { recursive: true, mode: 0o700 })
    const gpg = (...args: string[]) => execFileSync('gpg', ['--batch', '--quiet', '--pinentry-mode', 'loopback', '--passphrase', '', ...args], { env: { ...process.env, GNUPGHOME: gnupg }, encoding: 'utf8' })
    gpg('--quick-gen-key', 'boardlab test <test@boardlab.invalid>', 'ed25519', 'sign', 'never')
    const fpr = gpg('--with-colons', '--list-secret-keys').split('\n').find(line => line.startsWith('fpr:'))!.split(':')[9]!
    const env = { ...process.env, GNUPGHOME: gnupg, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
    /** A repository whose release branch serves this release, with the tag at `tagged` ('none': no tag). */
    const served = async (version: string, tagged: 'signed' | 'elsewhere' | 'unsigned' | 'none') => {
      const work = join(dir, `signed-${version}`)
      mkdirSync(work, { recursive: true }); git(work, 'init', '-q', '-b', 'release')
      writeFileSync(join(work, 'README'), 'the release branch\n'); git(work, 'add', '.'); git(work, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'base')
      const base = git(work, 'rev-parse', 'HEAD')                       // what the release says it is cut from
      const { file, json } = await release(version, base)               // REVISION is this commit
      writeFileSync(join(work, 'release.json'), json); writeFileSync(join(work, `boardlab-${version}.tar.gz`), readFileSync(file))
      git(work, 'add', '.'); git(work, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'release')
      const tag = `v${version}`
      if (tagged === 'signed') execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', `user.signingkey=${fpr}`, 'tag', '-s', tag, '-m', `boardlab ${version}`, base], { cwd: work, env })
      if (tagged === 'elsewhere') execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', `user.signingkey=${fpr}`, 'tag', '-s', tag, '-m', `boardlab ${version}`, 'HEAD'], { cwd: work, env })
      if (tagged === 'unsigned') git(work, 'tag', '-a', tag, '-m', `boardlab ${version}`, base)
      const bare = join(dir, `signed-${version}.git`); git(dir, 'clone', '-q', '--bare', work, bare)
      return { source: `${bare}#release`, tag, base }
    }
    const signEnv = { GNUPGHOME: gnupg }
    const signed = await served('0.9.30', 'signed')
    const done = await run(['--from', signed.source], signEnv)
    expect(done.code).toBe(0)
    expect(done.out).toContain('release tag v0.9.30 names this revision and verifies')
    expect(done.out).toContain('boardlab 0.9.30 CLI is in')
    // A source whose release carries no tag (an RC, or a release from before tags): what release.json's sha256 says.
    const untagged = await served('0.9.31', 'none')
    expect((await run(['--from', untagged.source], signEnv)).out).toContain('v0.9.31 is not in')
    expect(readFileSync(join(dir, 'home/.local/share/boardlab/current/VERSION'), 'utf8').trim()).toBe('0.9.31')
    // A tag of that name standing somewhere else: never this release's.
    const elsewhere = await served('0.9.32', 'elsewhere')
    const moved = await run(['--from', elsewhere.source], signEnv)
    expect(moved.code).not.toBe(0)
    expect(moved.out).toMatch(/names .*, not this release's revision/)
    // An unsigned tag: the revision is unverified, so the release does not get in.
    const unsigned = await served('0.9.33', 'unsigned')
    const refused = await run(['--from', unsigned.source], signEnv)
    expect(refused.code).not.toBe(0)
    expect(refused.out).toContain('does not verify')
    expect(readFileSync(join(dir, 'home/.local/share/boardlab/current/VERSION'), 'utf8').trim()).toBe('0.9.31')
  })

  it('updates an install made by an install.sh from before setup.sh, and from then on through the new one', async () => {
    // The whole installer as releases shipped it before setup.sh (kept in tests/fixtures): it installs a new release
    // with its own steps, and keeps the new release's install.sh (the bootstrap) for the next update.
    const old = join(import.meta.dirname, 'fixtures/install-before-setup.sh')
    const prefix = join(dir, 'home/.local/share/boardlab'), env = { ...process.env, HOME: join(dir, 'home') }
    const sh = (script: string, args: string[]) => new Promise<string>(resolve => execFile('sh', [script, '--cli', '--node', process.execPath, ...args], { env }, (_e, o, e) => resolve(o + e)))
    expect(await sh(old, ['--from', await releaseDir('0.9.0')])).toContain('installing boardlab 0.9.0')
    expect(readFileSync(join(prefix, 'install.sh'), 'utf8')).toBe(readFileSync(installer, 'utf8'))
    expect(await sh(join(prefix, 'install.sh'), ['--from', await releaseDir('0.9.2', 'def5678')])).toContain('boardlab 0.9.2 CLI is in')
    expect(readFileSync(join(prefix, 'current/VERSION'), 'utf8').trim()).toBe('0.9.2')
    // And back down to a release from before setup.sh: its own install.sh does it.
    const stage = join(dir, 'stage/boardlab-0.3.0')
    mkdirSync(join(stage, 'dist'), { recursive: true })
    writeFileSync(join(stage, 'dist/cli.js'), "console.log('cli 0.3.0')\n")
    writeFileSync(join(stage, 'VERSION'), '0.3.0\n'); writeFileSync(join(stage, 'REVISION'), '0ld0000\n'); writeFileSync(join(stage, 'install.sh'), readFileSync(old))
    const src = join(dir, 'src-0.3.0'); mkdirSync(src)
    execFileSync('tar', ['-czf', join(src, 'boardlab-0.3.0.tar.gz'), '-C', join(dir, 'stage'), 'boardlab-0.3.0'])
    const sha256 = createHash('sha256').update(readFileSync(join(src, 'boardlab-0.3.0.tar.gz'))).digest('hex')
    writeFileSync(join(src, 'release.json'), JSON.stringify({ version: '0.3.0', revision: '0ld0000', file: 'boardlab-0.3.0.tar.gz', sha256 }))
    expect(await sh(join(prefix, 'install.sh'), ['--from', src])).toContain('installing boardlab 0.3.0')
    expect(readFileSync(join(prefix, 'current/VERSION'), 'utf8').trim()).toBe('0.3.0')
  })

  it('refuses a tarball that does not match release.json', async () => {
    const { json } = await release('0.9.1')
    const api = await projectApi({ 'release.json': json, 'boardlab-0.9.1.tar.gz': 'not the tarball' }, 't')
    try {
      const done = await run(['--from', api.url, '--token', 't'])
      expect(done.code).not.toBe(0)
      expect(done.out).toContain('sha256 does not match')
      expect(existsSync(join(dir, 'home/.local/bin/boardlab'))).toBe(false)
    } finally { api.close() }
  })

  it('keeps historical release packages without new identity metadata installable', async () => {
    const done = await run(['--from', await releaseDir('0.9.4', 'abc1234', { manifest: false, legacyRevision: true })])
    expect(done.code).toBe(0)
    expect(done.out).toContain('boardlab 0.9.4 CLI is in')
  })

  it('refuses inconsistent identity in a new managed release', async () => {
    const cases = [
      ['VERSION', '0.9.6\n', /package\.json does not match VERSION|release\.json does not match|release directory does not match/],
      ['REVISION', 'short\n', /REVISION is missing or not a full source revision/],
      ['package.json', '{ invalid', /package\.json is not valid JSON/],
    ] as const
    for (const [index, [file, content, message]] of cases.entries()) {
      const src = await releaseDir(`0.9.${index + 10}`)
      const version = `0.9.${index + 10}`
      const stage = join(dir, `stage/boardlab-${version}`)
      writeFileSync(join(stage, file), content)
      execFileSync('tar', ['-czf', join(src, `boardlab-${version}.tar.gz`), '-C', join(dir, 'stage'), `boardlab-${version}`])
      const metadata = JSON.parse(readFileSync(join(src, 'release.json'), 'utf8'))
      metadata.sha256 = createHash('sha256').update(readFileSync(join(src, `boardlab-${version}.tar.gz`))).digest('hex')
      writeFileSync(join(src, 'release.json'), JSON.stringify(metadata))
      const done = await run(['--from', src])
      expect(done.code).not.toBe(0)
      expect(done.out).toMatch(message)
    }
    const src = await releaseDir('0.9.20')
    const metadata = JSON.parse(readFileSync(join(src, 'release.json'), 'utf8'))
    metadata.revision = 'f'.repeat(40)
    writeFileSync(join(src, 'release.json'), JSON.stringify(metadata))
    const done = await run(['--from', src])
    expect(done.code).not.toBe(0)
    expect(done.out).toContain('managed release.json does not match')
  })

  it('refuses ambiguous package directories in a tarball', async () => {
    const src = await releaseDir('0.9.6')
    const stage = join(dir, 'stage')
    cpSync(join(stage, 'boardlab-0.9.6'), join(stage, 'boardlab-copy'), { recursive: true })
    execFileSync('tar', ['-czf', join(src, 'boardlab-0.9.6.tar.gz'), '-C', stage, 'boardlab-0.9.6', 'boardlab-copy'])
    const metadata = JSON.parse(readFileSync(join(src, 'release.json'), 'utf8'))
    metadata.sha256 = createHash('sha256').update(readFileSync(join(src, 'boardlab-0.9.6.tar.gz'))).digest('hex')
    writeFileSync(join(src, 'release.json'), JSON.stringify(metadata))
    const done = await run(['--from', src])
    expect(done.code).not.toBe(0)
    expect(done.out).toContain('expected exactly one boardlab-<version> directory, found 2')
  })
})
