/** Release identity checks shared by the release builder and its tests. */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const VERSION_PATTERN = /^(0|[1-9]\d*)\.\d+\.\d+(?:rc[1-9]\d*)?$/
export const CORE_VERSION_PATTERN = /^\d+\.\d+\.\d+$/
export const REVISION_PATTERN = /^[0-9a-f]{40}$/

export function releaseVersion(packageVersion, requested = packageVersion) {
  if (requested !== packageVersion) {
    throw new Error(`--version ${requested} does not match package.json ${packageVersion}; update package.json first`)
  }
  if (!VERSION_PATTERN.test(requested)) {
    throw new Error(`unsupported release version ${requested}; use <major>.<minor>.<patch> or <major>.<minor>.<patch>rc<N>`)
  }
  return requested
}

export function releaseMetadata({ version, revision, file, sha256, core }) {
  if (!VERSION_PATTERN.test(version) || !REVISION_PATTERN.test(revision)) {
    throw new Error('release metadata needs a supported version and a full source revision')
  }
  if (file !== `boardlab-${version}.tar.gz` || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error('release metadata has an invalid artifact name or sha256')
  }
  if (!core || !CORE_VERSION_PATTERN.test(core.version) || !REVISION_PATTERN.test(core.revision) || core.tag !== `v${core.version}`) {
    throw new Error('release metadata needs the tagged core version and full revision')
  }
  return { version, revision, file, sha256, core: { version: core.version, revision: core.revision, tag: core.tag } }
}

/** What a release ships from the worktree as it is (an untracked file there would travel beside HEAD's version). */
export const SHIPPED = ['src', 'core', 'frontends', 'scripts', 'assembly.json', 'package.json', 'skills', 'docs/help', 'ca', 'README.md', 'LICENSE']

/**
 * What stops a release being made from HEAD: any tracked file changed or staged, anywhere but `internal/` and the
 * release output, since every input counts (the module list, the lockfile, the layering rules, the compiler settings,
 * not only the shipped directories); and any untracked file under what ships. One line of `git status` each; none
 * when the tree is clean.
 */
export function uncommittedInputs({ root, run }) {
  // `git -C <root> ...`: some calls below run in a submodule of the root, which `run` (fixed to one directory) cannot.
  const exec = run ?? ((...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
  const git = (...args) => exec('-C', root, ...args)
  const tracked = git('status', '--porcelain', '--untracked-files=no', '--', '.', ':(exclude)internal', ':(exclude)release')
  const untracked = git('status', '--porcelain', '--untracked-files=all', '--', ...SHIPPED).split('\n').filter(line => line.startsWith('??'))
  // A submodule's worktree is its own repository: `git status` in this one reports it modified only when a tracked file
  // changed there, and says nothing about a file beside them (a key, a log). Ask each submodule that ships too, so
  // anything not committed in it is not passed off as reviewed.
  let modules = ''
  try {
    modules = execFileSync('git', ['-C', root, 'config', '--file', '.gitmodules', '--get-regexp', '^submodule\\.(.*)\\.path$'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch { modules = '' }                // no .gitmodules: nothing to ask
  const submodules = modules.split('\n').map(line => line.trim().split(/\s+/).at(-1)).filter(Boolean)
    .filter(path => SHIPPED.includes(path.split('/')[0]))
  const inside = submodules.flatMap(path => git('-C', path, 'status', '--porcelain', '--untracked-files=all').split('\n')
    .map(line => line.trimEnd()).filter(Boolean).map(line => `${path}: ${line}`))
  return [...new Set([...tracked.split('\n'), ...untracked, ...inside].map(line => line.trimEnd()).filter(Boolean))]
}

/** Stable publication never creates, replaces or deletes a source version tag. */
/**
 * A stable release is made in two phases: the tarball is built from an untagged commit and verified, then a signed
 * `v<version>` tag goes on that revision, and only then is it published. This is the first phase's answer: where the
 * tag belongs, now, and whether one of that name already stands somewhere else (never move a release tag).
 */
export function tagTarget({ root, version, revision, git }) {
  if (!VERSION_PATTERN.test(version) || version.includes('rc')) throw new Error('only a stable <major>.<minor>.<patch> release is tagged')
  const run = git ?? ((...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim())
  const tag = `v${version}`
  let existing = ''
  try { existing = run('rev-parse', `refs/tags/${tag}^{commit}`) } catch { existing = '' }
  if (existing && !REVISION_PATTERN.test(existing)) throw new Error(`tag ${tag} exists but does not peel to a commit (${existing})`)
  if (existing && existing !== revision) throw new Error(`tag ${tag} already stands at ${existing}, not at the released revision ${revision}: never move a release tag`)
  return { tag, revision, exists: existing === revision }
}

/**
 * The second phase: the tarball made for `version` was verified from `revision`, and a signed tag of that name may now
 * go on that revision. The installer checks that tag before it installs a release it fetched by version, so a tarball
 * that is not the one the tag names never takes a machine.
 */
export function tagRelease({ root, version, revision, git }) {
  const raw = git ?? ((...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
  const { tag, exists } = tagTarget({ root, version, revision, git: (...a) => String(raw(...a) ?? '').trim() })
  if (!exists) {
    try { raw('tag', '-s', tag, '-m', `boardlab ${version}`, revision) }
    catch (error) { throw new Error(`could not sign tag ${tag}: ${String(error.stderr ?? error.message).trim()}`) }
  }
  raw('verify-tag', tag)
  return { tag, created: !exists }
}

/**
 * The gh flags a release is published with: `--verify-tag` only where the installed gh knows it. gh 2.4 (the Ubuntu
 * package) has no such flag and exits `unknown flag` after creating nothing, so a release that asked for it never
 * went out. The tag is verified either way, before gh runs: `verifyStablePublication` checks it against the released
 * revision and its signature.
 */
export function githubReleaseArgs({ tag, files, where, version, notesFile, target, supportsVerifyTag }) {
  return ['release', 'create', tag, ...files, '--repo', where, '--title', `boardlab ${version}`,
    '--notes-file', notesFile, ...(supportsVerifyTag ? ['--verify-tag'] : []), '--target', target]
}

/**
 * The release branch has no tag of its own: each release replaces one commit, and nothing in it says which source
 * revision built it once the branch moves. Before publishing, ask the repository the release goes to for the tag: it
 * must already be there, peel to the released revision, and carry a signature — an annotated tag a stranger can push
 * is not the signed one this release's installers check. `ls-remote` says the first two; a signature is only checkable
 * on a tag object, so it is fetched into a scratch repository and `git verify-tag` reads it there (a key this machine
 * does not trust is a refusal, exactly as an installer on another machine would refuse it).
 */
export function verifyBranchTargetTag({ tag, where, release, lsRemote, verify }) {
  const run = lsRemote ?? ((...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim())
  let lines = []
  try { lines = run('ls-remote', '--tags', where, tag, `${tag}^{}`).split('\n').filter(Boolean) }
  catch (error) { throw new Error(`repository ${where}: cannot be read (${String(error.stderr ?? error.message).trim().split('\n')[0] || 'no answer'})`) }
  const ref = name => lines.find(line => line.split('\t')[1] === `refs/tags/${name}`)?.split('\t')[0]
  const peeled = ref(`${tag}^{}`)
  const object = ref(tag)
  const fail = message => { throw new Error(`tag ${tag} in ${where}: ${message}`) }
  if (!object && !peeled) fail(`not found; put the signed tag there first (git push ${where} ${tag})`)
  if (!peeled) fail(`is a lightweight tag at ${object}: a release tag is a signed annotated one`)
  const check = verify ?? ((repository, name) => {
    const work = mkdtempSync(join(tmpdir(), 'boardlab-tag-check-'))
    try {
      // The tag object itself, by its own ref: a shallow fetch of the branch would not bring it.
      execFileSync('git', ['init', '-q', work])
      execFileSync('git', ['-C', work, 'fetch', '-q', repository, `refs/tags/${name}:refs/tags/${name}`], { stdio: ['ignore', 'pipe', 'pipe'] })
      execFileSync('git', ['-C', work, 'verify-tag', name], { stdio: ['ignore', 'pipe', 'pipe'] })
      return null
    } catch (error) {
      return String(error.stderr ?? error.message).trim().split('\n').filter(Boolean).at(-1) ?? 'no answer'
    } finally { rmSync(work, { recursive: true, force: true }) }
  })
  // Which revision first: a tag on another commit is the plainer mistake, and its message says so.
  if (peeled !== release.revision) fail(`names ${peeled ?? object ?? '?'}, not the released revision ${release.revision}`)
  const unsigned = check(where, tag)
  if (unsigned) fail(`is not signed with a key this machine trusts (${unsigned})`)
  return { tag, revision: release.revision }
}

export function verifyStablePublication({ root, release, git }) {
  if (!VERSION_PATTERN.test(release.version) || release.version.includes('rc')) {
    throw new Error('publish.mjs publishes stable <major>.<minor>.<patch> releases only')
  }
  const run = git ?? ((...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim())
  if (run('rev-parse', 'HEAD') !== release.revision) {
    throw new Error('release.json revision does not match the source checkout')
  }
  const tag = `v${release.version}`
  if (run('rev-parse', `${tag}^{commit}`) !== release.revision) {
    throw new Error(`${tag} must already identify the released source revision`)
  }
  run('verify-tag', tag)
  return tag
}

/**
 * The release tag as the repository the release goes to has it: it names the released revision and its signature is
 * valid there. `gh api repos/<where>/git/ref/tags/<tag>` says where a lightweight or annotated tag points, and
 * `.../git/tags/<sha>` a tag object's signature; an unsigned or misplaced tag is refused before anything is created.
 */
export function verifyPublishedTag({ tag, where, release, gh }) {
  const fail = message => { throw new Error(`tag ${tag} in ${where}: ${message}`) }
  const api = path => gh('api', path)
  let ref
  try { ref = JSON.parse(api(`repos/${where}/git/ref/tags/${tag}`)) } catch (error) {
    fail(`not found (${String(error.stderr ?? error.message).trim().split('\n')[0] || 'no answer'}); put the signed tag there first (git push <remote> ${tag})`)
  }
  if (ref?.object?.type === 'commit') fail(`is a lightweight tag at ${ref.object.sha}: a release tag is a signed annotated one`)
  if (ref?.object?.type !== 'tag') fail(`is not a tag object (${ref?.object?.type ?? 'none'})`)
  let object
  try { object = JSON.parse(api(`repos/${where}/git/tags/${ref.object.sha}`)) } catch (error) {
    fail(`cannot be read as a tag object (${String(error.stderr ?? error.message).trim().split('\n')[0] || 'no answer'})`)
  }
  if (object?.tag !== tag) fail(`is a tag object named ${object?.tag ?? '?'}`)
  if (object?.object?.type !== 'commit' || object?.object?.sha !== release.revision) {
    fail(`names ${object?.object?.type ?? '?'} ${object?.object?.sha ?? '?'}, not the released revision ${release.revision}`)
  }
  if (!String(object?.verification?.verified).startsWith('true') || !object?.verification?.signature) {
    fail('is not signed with a key the repository knows (its verification says ' + (object?.verification?.reason ?? 'nothing') + ')')
  }
  if (object?.verification?.payload && !String(object.verification.payload).includes(`object ${release.revision}`)) {
    fail('signed a payload that does not name the released revision')
  }
  return { tag, revision: release.revision }
}

/** Run the packaged CLI without consulting a user's configured boardd. */
export function verifyStagedRelease({ stage, version, revision, core, run = execFileSync }) {
  const read = file => readFileSync(join(stage, file), 'utf8').trim()
  const manifest = JSON.parse(read('package.json'))
  if (read('VERSION') !== version || read('REVISION') !== revision || manifest.name !== 'boardlab' || manifest.version !== version) {
    throw new Error('staged VERSION, REVISION and package.json do not agree')
  }
  if (core && (read('CORE_VERSION') !== core.version || read('CORE_REVISION') !== core.revision)) {
    throw new Error('staged core provenance does not match the verified submodule')
  }
  const temporary = mkdtempSync(join(tmpdir(), 'boardlab-release-check-'))
  try {
    const env = { ...process.env, HOME: temporary, BOARDS_STATE_DIR: join(temporary, 'state'), NODE_OPTIONS: '--disable-warning=ExperimentalWarning' }
    delete env.BOARDS_REMOTE
    delete env.BOARDS_HOLDER
    const output = run(process.execPath, [join(stage, 'dist/cli.js'), 'version', '--json'], { encoding: 'utf8', env, timeout: 30_000 })
    const identity = JSON.parse(output).cli
    if (identity?.version !== version || identity?.revision !== revision) {
      throw new Error(`packaged CLI reports ${identity?.version ?? 'missing'} (${identity?.revision ?? 'missing'}), expected ${version} (${revision})`)
    }
    return identity
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}
