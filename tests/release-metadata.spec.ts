import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dir, useTempDir } from './helpers.ts'
import { githubReleaseArgs, releaseMetadata, releaseVersion, tagRelease, tagTarget, uncommittedInputs, verifyBranchTargetTag, verifyPublishedTag, verifyStagedRelease, verifyStablePublication } from '../scripts/release-metadata.mjs'
import { distributionIdentity } from '../src/release.ts'

useTempDir()
const revision = 'a'.repeat(40)
const coreRevision = 'b'.repeat(40)
const sha256 = 'c'.repeat(64)
const core = { version: '0.2.0', revision: coreRevision, tag: 'v0.2.0' }

describe('publishing on GitHub', () => {
  const revision = 'd'.repeat(40)
  const args = (supportsVerifyTag: boolean) => githubReleaseArgs({ tag: 'v0.5.3', files: ['a.tar.gz', 'release.json', 'install.sh'], where: 'own/repo', version: '0.5.3', notesFile: 'CHANGELOG.md', target: revision, supportsVerifyTag })
  it('asks for --verify-tag only where the installed gh knows it (gh 2.4 has none, and exits on it)', () => {
    expect(args(true)).toContain('--verify-tag')
    expect(args(false)).not.toContain('--verify-tag')
    // The rest of the command is the same either way: the release, its files, the title, the notes and the target.
    const withoutFlag = args(false)
    expect(withoutFlag.slice(0, 5)).toEqual(['release', 'create', 'v0.5.3', 'a.tar.gz', 'release.json'])
    expect(withoutFlag).toContain('--repo'); expect(withoutFlag).toContain('own/repo')
    expect(withoutFlag).toContain('boardlab 0.5.3')
    expect(withoutFlag).toContain('--notes-file'); expect(withoutFlag).toContain('CHANGELOG.md')
    // The target is the release's own revision, never a branch: gh would create a missing tag there, and a branch's tip
    // is a lightweight, unsigned tag at whatever it happens to be, not the revision the release was cut from.
    expect(withoutFlag.slice(-2)).toEqual(['--target', revision])
  })
})

describe("a stable release's tag", () => {
  const revision = 'e'.repeat(40)
  it('is where the tag belongs, and a tag standing elsewhere is never moved', () => {
    expect(tagTarget({ version: '0.6.0', revision, git: () => { throw new Error('no such tag') } })).toEqual({ tag: 'v0.6.0', revision, exists: false })
    expect(tagTarget({ version: '0.6.0', revision, git: () => revision })).toEqual({ tag: 'v0.6.0', revision, exists: true })
    expect(() => tagTarget({ version: '0.6.0', revision, git: () => 'f'.repeat(40) })).toThrow(/never move a release tag/)
    expect(() => tagTarget({ version: '0.6.0rc2', revision, git: () => '' })).toThrow(/stable/)
  })

  it('signs the second phase only on the verified revision, and checks the result', () => {
    const calls: string[][] = []
    const git = (...args: string[]) => { calls.push(args); if (args[0] === 'rev-parse') throw new Error('absent'); return '' }
    expect(tagRelease({ version: '0.6.0', revision, git })).toEqual({ tag: 'v0.6.0', created: true })
    expect(calls).toContainEqual(['tag', '-s', 'v0.6.0', '-m', 'boardlab 0.6.0', revision])
    expect(calls).toContainEqual(['verify-tag', 'v0.6.0'])
    const signed = (...args: string[]) => (args[0] === 'rev-parse' ? revision : '')
    expect(tagRelease({ version: '0.6.0', revision, git: signed })).toEqual({ tag: 'v0.6.0', created: false })
  })

  it('verifies the tag as the publishing repository has it: signed, and naming the released revision', () => {
    // `gh api <path>`: the args are what an execFileSync('gh', …) would receive, exactly as publish.mjs passes them.
    const answer = (ref: unknown, object: unknown) => (...args: string[]) =>
      JSON.stringify(args.at(-1)!.startsWith('repos/own/repo/git/ref/') ? ref : object)
    const good = { tag: 'v0.6.0', object: { type: 'tag', sha: 't1' } }
    const object = { tag: 'v0.6.0', object: { type: 'commit', sha: revision }, verification: { verified: true, reason: 'valid', signature: '-----BEGIN PGP SIGNATURE-----', payload: `object ${revision}\ntype commit` } }
    expect(verifyPublishedTag({ tag: 'v0.6.0', where: 'own/repo', release: { revision }, gh: answer(good, object) })).toEqual({ tag: 'v0.6.0', revision })
    expect(() => verifyPublishedTag({ tag: 'v0.6.0', where: 'own/repo', release: { revision }, gh: answer({ object: { type: 'commit', sha: revision } }, object) })).toThrow(/lightweight/)
    expect(() => verifyPublishedTag({ tag: 'v0.6.0', where: 'own/repo', release: { revision }, gh: answer(good, { ...object, verification: { verified: false, reason: 'unsigned' } }) })).toThrow(/not signed/)
    expect(() => verifyPublishedTag({ tag: 'v0.6.0', where: 'own/repo', release: { revision }, gh: answer(good, { ...object, object: { type: 'commit', sha: 'f'.repeat(40) } }) })).toThrow(/not the released revision/)
    const missing = () => { throw Object.assign(new Error('404'), { stderr: 'gh: Not Found (HTTP 404)' }) }
    expect(() => verifyPublishedTag({ tag: 'v0.6.0', where: 'own/repo', release: { revision }, gh: missing })).toThrow(/not found/)
  })
})

describe("a release branch's repository", () => {
  const revision = 'a1'.repeat(20)
  it('refuses to publish unless the signed tag is there and names the released revision', () => {
    const tag = 'v0.6.0'
    // An annotated tag lists twice: the tag object and its peeled commit. git prints them tab-separated.
    const annotated = ['11'.repeat(20) + '\trefs/tags/v0.6.0', revision + '\trefs/tags/v0.6.0^{}'].join('\n')
    const signed = () => null
    expect(verifyBranchTargetTag({ tag, where: 'git@host:lab/release.git', release: { revision }, lsRemote: () => annotated, verify: signed })).toEqual({ tag, revision })
    expect(() => verifyBranchTargetTag({ tag, where: 'here', release: { revision }, lsRemote: () => '' })).toThrow(/not found/)
    // A lightweight tag points straight at the commit: one line, no peeled entry.
    expect(() => verifyBranchTargetTag({ tag, where: 'here', release: { revision }, lsRemote: () => `${revision}\trefs/tags/v0.6.0` })).toThrow(/lightweight/)
    expect(() => verifyBranchTargetTag({ tag, where: 'here', release: { revision }, lsRemote: () => [`22`.repeat(20) + '\trefs/tags/v0.6.0', '33'.repeat(20) + '\trefs/tags/v0.6.0^{}'].join('\n'), verify: signed })).toThrow(/not the released revision/)
    expect(() => verifyBranchTargetTag({ tag, where: 'here', release: { revision }, lsRemote: () => { throw Object.assign(new Error('x'), { stderr: 'no route' }) } })).toThrow(/cannot be read/)
    // An annotated tag that peels to the right revision is still refused when nobody's key signed it: the branch an
    // installer fetches is only as good as the signed tag beside it.
    expect(() => verifyBranchTargetTag({ tag, where: 'here', release: { revision }, lsRemote: () => annotated, verify: () => 'gpg: no signature found' })).toThrow(/not signed with a key this machine trusts.*no signature/)
  })
})

describe('a release branch on a real repository', () => {
  it('asks the repository itself: no tag, a tag on another revision, an unsigned one and a lightweight one are all refused', () => {
    const repo = join(dir, 'src')
    const origin = join(dir, 'origin.git')
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim()
    // A key of its own for this test's signed tag, so the check does not depend on the machine's signing setup.
    const home = join(dir, 'gpg-home')
    mkdirSync(home, { recursive: true, mode: 0o700 })
    const gpg = (...args: string[]) => execFileSync('gpg', ['--homedir', home, '--batch', '--pinentry-mode', 'loopback', '--passphrase', '', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    let fingerprint = ''
    try {
      gpg('--quick-gen-key', 'release check <check@example.test>', 'ed25519', 'sign', 'never')
      fingerprint = gpg('--with-colons', '--list-keys').split('\n').find(line => line.startsWith('fpr:'))!.split(':')[9]!
    } catch { /* gpg has no ed25519: the signed case is skipped, the rest still runs */ }
    const signedGit = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', '-c', 'gpg.program=gpg', ...args], { cwd, encoding: 'utf8', env: { ...process.env, GNUPGHOME: home }, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    git(dir, 'init', '-q', '--bare', 'origin.git')
    git(dir, 'init', '-q', 'src')
    writeFileSync(join(repo, 'one'), 'one\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'one')
    const revision = git(repo, 'rev-parse', 'HEAD')
    git(repo, 'remote', 'add', 'origin', origin)
    // Nothing there yet.
    expect(() => verifyBranchTargetTag({ tag: 'v0.6.0', where: origin, release: { revision } })).toThrow(/not found/)
    // An annotated tag nobody signed is refused: a stranger could push one, and the release branch has nothing else
    // that says which revision built it.
    git(repo, 'tag', '-a', '-m', 'release', 'v0.6.0', revision)
    git(repo, 'push', '-q', 'origin', 'v0.6.0')
    expect(() => verifyBranchTargetTag({ tag: 'v0.6.0', where: origin, release: { revision } })).toThrow(/not signed with a key this machine trusts/)
    // A signed annotated tag pushed from the source passes, and is checked where it is published.
    if (fingerprint) {
      signedGit(repo, '-c', `user.signingkey=${fingerprint}`, 'tag', '-s', '-m', 'release', 'v0.9.0', revision)
      git(repo, 'push', '-q', 'origin', 'v0.9.0')
      // The check verifies in a scratch repository with this machine's keyring: the test's key is in its own home.
      const before = process.env.GNUPGHOME
      process.env.GNUPGHOME = home
      try { expect(verifyBranchTargetTag({ tag: 'v0.9.0', where: origin, release: { revision } })).toEqual({ tag: 'v0.9.0', revision }) }
      finally { if (before === undefined) delete process.env.GNUPGHOME; else process.env.GNUPGHOME = before }
    }
    writeFileSync(join(repo, 'two'), 'two\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'two')
    const other = git(repo, 'rev-parse', 'HEAD')
    if (fingerprint) {
      signedGit(repo, '-c', `user.signingkey=${fingerprint}`, 'tag', '-s', '-m', 'release', 'v0.7.0', other)
      git(repo, 'push', '-q', 'origin', 'v0.7.0')
      expect(() => verifyBranchTargetTag({ tag: 'v0.7.0', where: origin, release: { revision } })).toThrow(/not the released revision/)
    }
    // A lightweight tag points straight at the commit: it identifies a revision but carries no signature.
    git(repo, 'tag', 'v0.8.0', revision)
    git(repo, 'push', '-q', 'origin', 'v0.8.0')
    expect(() => verifyBranchTargetTag({ tag: 'v0.8.0', where: origin, release: { revision } })).toThrow(/lightweight/)
  })
})

describe('release metadata', () => {
  it('uses the distribution manifest as the only requested version source', () => {
    expect(releaseVersion('0.4.6rc1')).toBe('0.4.6rc1')
    // Any major line is a release; the minor and patch are plain numbers, and an RC is rc<1…>.
    expect(releaseVersion('1.0.0')).toBe('1.0.0')
    expect(() => releaseVersion('0.4.6rc1', '0.4.5')).toThrow(/does not match/)
    for (const version of ['0.4.6rc0', '01.0.0', '1.0.0-rc1', '0.4.6-beta', 'v0.4.6']) {
      expect(() => releaseVersion(version)).toThrow(/unsupported release version/)
    }
  })

  it('records full distribution and tagged core provenance', () => {
    expect(releaseMetadata({ version: '0.4.6rc1', revision, file: 'boardlab-0.4.6rc1.tar.gz', sha256, core })).toEqual({
      version: '0.4.6rc1', revision, file: 'boardlab-0.4.6rc1.tar.gz', sha256, core,
    })
    expect(() => releaseMetadata({ version: '0.4.6rc1', revision: 'abc1234', file: 'boardlab-0.4.6rc1.tar.gz', sha256, core })).toThrow(/full source revision/)
    expect(() => releaseMetadata({ version: '0.4.6rc1', revision, file: 'other.tar.gz', sha256, core })).toThrow(/artifact name/)
    expect(() => releaseMetadata({ version: '0.4.6rc1', revision, file: 'boardlab-0.4.6rc1.tar.gz', sha256, core: { ...core, tag: 'v0.1.0' } })).toThrow(/tagged core/)
  })

  it('finds installed distribution identity without confusing it with core', () => {
    const installed = join(dir, 'releases/0.4.6rc1')
    mkdirSync(join(installed, 'dist'), { recursive: true })
    writeFileSync(join(installed, 'VERSION'), '0.4.6rc1\n')
    writeFileSync(join(installed, 'REVISION'), `${revision}\n`)
    writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: 'boardlab', version: 'wrong' }))
    expect(distributionIdentity(join(installed, 'dist'))).toEqual({ version: '0.4.6rc1', revision })
    const source = join(dir, 'source/core')
    mkdirSync(source, { recursive: true })
    writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'boardlab-core', version: '0.2.0' }))
    expect(distributionIdentity(source)).toEqual({ version: 'dev', revision: 'dev' })
    writeFileSync(join(dir, 'source/package.json'), JSON.stringify({ name: 'boardlab', version: '0.4.6rc1' }))
    expect(distributionIdentity(source)).toEqual({ version: 'dev', revision: 'dev' })
    mkdirSync(join(dir, 'source/.git'))
    expect(distributionIdentity(source)).toEqual({ version: '0.4.6rc1', revision: 'dev' })
  })

  it('sees a stray file inside a shipping submodule, which the superproject alone would miss', () => {
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd: dir, encoding: 'utf8' })
    git('init', '-q', 'sub'); writeFileSync(join(dir, 'sub/a'), 'a\n'); git('-C', 'sub', 'add', '-A'); git('-C', 'sub', 'commit', '-qm', 'a')
    git('init', '-q', 'super')
    const root = join(dir, 'super')
    const inRoot = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd: root, encoding: 'utf8' })
    inRoot('submodule', 'add', '-q', join(dir, 'sub'), 'core')
    inRoot('add', '-A'); inRoot('commit', '-qm', 'with the submodule')
    expect(uncommittedInputs({ root })).toEqual([])
    // A key or a log left in the submodule's worktree is invisible to the superproject's `git status`.
    writeFileSync(join(root, 'core/stray.log'), 'left here\n')
    expect(uncommittedInputs({ root })).toEqual(['core: ?? stray.log'])
  })

  it('requires an existing signed stable tag at the released revision', () => {
    const calls: string[][] = []
    const git = (...args: string[]) => {
      calls.push(args)
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') return revision
      if (args[0] === 'rev-parse') return revision
      return ''
    }
    expect(verifyStablePublication({ release: { version: '0.4.6', revision }, git })).toBe('v0.4.6')
    expect(calls).toContainEqual(['verify-tag', 'v0.4.6'])
    expect(() => verifyStablePublication({ release: { version: '0.4.6rc1', revision }, git })).toThrow(/stable/)
    expect(() => verifyStablePublication({ release: { version: '0.4.6', revision: 'b'.repeat(40) }, git })).toThrow(/source checkout/)
  })

  it('runs the staged CLI in an isolated home and requires matching identity', () => {
    const stage = join(dir, 'staged')
    mkdirSync(join(stage, 'dist'), { recursive: true })
    writeFileSync(join(stage, 'VERSION'), '0.4.6rc1\n')
    writeFileSync(join(stage, 'REVISION'), `${revision}\n`)
    writeFileSync(join(stage, 'CORE_VERSION'), '0.2.0\n')
    writeFileSync(join(stage, 'CORE_REVISION'), `${coreRevision}\n`)
    writeFileSync(join(stage, 'package.json'), JSON.stringify({ name: 'boardlab', version: '0.4.6rc1' }))
    writeFileSync(join(stage, 'dist/cli.js'), 'console.log(JSON.stringify({cli:{version:"0.4.6rc1",revision:"' + revision + '"}}))')
    const run = (_command: string, args: string[], options: import('node:child_process').ExecFileSyncOptionsWithStringEncoding) => {
      expect(args).toEqual([join(stage, 'dist/cli.js'), 'version', '--json'])
      expect(options.env?.BOARDS_REMOTE).toBeUndefined()
      return JSON.stringify({ cli: { version: '0.4.6rc1', revision } })
    }
    expect(verifyStagedRelease({ stage, version: '0.4.6rc1', revision, core, run })).toEqual({ version: '0.4.6rc1', revision })
    expect(() => verifyStagedRelease({ stage, version: '0.4.6rc1', revision, core, run: () => JSON.stringify({ cli: { version: '0.4.6rc1', revision: 'dev' } }) })).toThrow(/packaged CLI reports/)
    writeFileSync(join(stage, 'CORE_VERSION'), '0.1.0\n')
    expect(() => verifyStagedRelease({ stage, version: '0.4.6rc1', revision, core, run })).toThrow(/core provenance/)
  })
})

describe('a release\'s clean tree', () => {
  it('counts every tracked input, not only what ships, and leaves internal/ and the release output alone', () => {
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' })
    git('init', '-q', '-b', 'main')
    const inputs = ['modules.offered', 'pnpm-lock.yaml', 'architecture.json', 'tsconfig.json', 'src/a.ts', 'internal/notes.md']
    for (const file of inputs) { mkdirSync(join(dir, file, '..'), { recursive: true }); writeFileSync(join(dir, file), 'one\n') }
    git('add', '-A'); git('commit', '-qm', 'tree')
    expect(uncommittedInputs({ root: dir })).toEqual([])
    // Files outside the shipped directories still decide what is built: a change to any of them is a dirty tree.
    for (const file of ['modules.offered', 'pnpm-lock.yaml', 'architecture.json', 'tsconfig.json']) {
      writeFileSync(join(dir, file), 'two\n')
      expect(uncommittedInputs({ root: dir })).toEqual([` M ${file}`])
      git('checkout', '--', file)
    }
    // Staged counts too.
    writeFileSync(join(dir, 'tsconfig.json'), 'staged\n'); git('add', 'tsconfig.json')
    expect(uncommittedInputs({ root: dir })).toEqual(['M  tsconfig.json'])
    git('reset', '-q', '--hard')
    // Local notes and the release output are not inputs; an untracked file only where it would ship.
    writeFileSync(join(dir, 'internal/notes.md'), 'edited\n')
    mkdirSync(join(dir, 'release')); writeFileSync(join(dir, 'release/release.json'), '{}')
    writeFileSync(join(dir, 'scratch.txt'), 'untracked, not shipped')
    expect(uncommittedInputs({ root: dir })).toEqual([])
    writeFileSync(join(dir, 'src/key.pem.txt'), 'untracked, would ship')
    expect(uncommittedInputs({ root: dir })).toEqual(['?? src/key.pem.txt'])
  })
})
