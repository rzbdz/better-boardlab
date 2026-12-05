#!/usr/bin/env node
/**
 * Publish a release made by scripts/release.mjs, where install.sh and boardd's update checks fetch it from:
 *
 *   node scripts/publish.mjs git <repository> [--branch release] [--out release]
 *       the release as the only commit of a branch (replaced each time), with its CHANGELOG.md. The signed
 *       v<version> tag must already be in this checkout AND in <repository>, identifying release.json's full revision;
 *       publication never creates or moves it:
 *       for a server reached over ssh (`--source <repository>#release`) or through a git server's project API
 *       (`--source <api>/projects/<id>#release`)
 *   node scripts/publish.mjs github <owner/repo> [--out release] [--keep 3]
 *       a GitHub release v<version> with the tarball, release.json, install.sh and the changelog as its notes, marked
 *       latest, and deletes release assets beyond the newest `keep` (3) without deleting their immutable source tags
 *
 * The commit is signed when git is set up to sign (user.signingkey), with this repository's identity and signing
 * settings (gpg.format, gpg.program, gpg.ssh.program).
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { changelog, subjectsSince } from './changelog.mjs'
import { githubReleaseArgs, verifyBranchTargetTag, verifyPublishedTag, verifyStablePublication } from './release-metadata.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const [how, where, ...rest] = process.argv.slice(2)
const option = (name, fallback) => { const at = rest.indexOf(`--${name}`); return at >= 0 ? rest[at + 1] : fallback }
const out = resolve(option('out', join(root, 'release')))
if (!how || !where || !['git', 'github'].includes(how)) {
  console.error('usage: publish.mjs git <repository> [--branch release] | publish.mjs github <owner/repo>')
  process.exit(2)
}
const release = JSON.parse(readFileSync(join(out, 'release.json'), 'utf8'))
verifyStablePublication({ root, release })
const files = ['install.sh', 'release.json', release.file].map(file => join(out, file))
for (const file of files) if (!existsSync(file)) throw new Error(`${file} is missing: run scripts/release.mjs first`)
// The tarball is what gets installed: published only if it is the file release.json names. A copy that ended early
// or was edited after the release would otherwise be published as a release every install then refuses.
const digest = createHash('sha256').update(readFileSync(join(out, release.file))).digest('hex')
if (digest !== release.sha256) throw new Error(`${release.file} is not the file release.json names (sha256 ${digest}, expected ${release.sha256}): make the release again`)
// What release.mjs wrote beside the tarball. A release made before changelog.mjs existed has none: it gets one from
// the target's previous GitHub release below, and a header-only line if even that cannot be read.
const notesFile = join(out, 'CHANGELOG.md')
const notes = existsSync(notesFile) && readFileSync(notesFile, 'utf8').trim() ? readFileSync(notesFile, 'utf8') : null
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()
/** Whether the installed gh's `--help` for a command names a flag: gh 2.4 has no `release create --verify-tag`. */
function ghKnows(args, flag) {
  try { return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).includes(flag) }
  catch (error) { return String(error.stdout ?? '').includes(flag) }
}
const own = name => { try { return git(root, 'config', name) } catch { return '' } }

if (how === 'git') {
  const branch = option('branch', 'release')
  // The release branch has nothing but these files: a release made without notes gets the header line, and never a
  // list of commit subjects built behind the model's back (the GitHub path below can ask that target's history).
  if (!notes) writeFileSync(notesFile, `# boardlab ${release.version}\n\n${release.revision}\n`)
  // The tag is what an installer checks a release against; publishing a branch without it beside the release would
  // hand out a release no tag identifies. It is never created here: it must already be in the repository.
  verifyBranchTargetTag({ tag: `v${release.version}`, where, release })
  const work = mkdtempSync(join(tmpdir(), 'boardlab-publish-'))
  try {
    git(work, 'init', '-q'); git(work, 'checkout', '-q', '--orphan', branch)
    for (const file of files) copyFileSync(file, join(work, file.split('/').at(-1)))
    writeFileSync(join(work, 'CHANGELOG.md'), readFileSync(notesFile, 'utf8'))
    // Never write a credentialed URL (CI's job token) into the published README; the push above still uses it.
    const shown = where.replace(/(^|\/\/)[^/@\s]+@/, '$1')
    writeFileSync(join(work, 'README.md'), `# boardlab ${release.version}

The release boardlab installs and updates from. On the machine that will run boardlab, as root:

    git clone -q --depth 1 -b ${branch} ${shown} /tmp/boardlab-release && sh /tmp/boardlab-release/install.sh; rm -rf /tmp/boardlab-release

\`release.json\` names the tarball and its sha256. [CHANGELOG.md](CHANGELOG.md) says what changed since the previous
release; the signed \`v${release.version}\` source tag identifies the revision it was built from. Each release replaces this branch's one commit.
`)
    git(work, 'add', '-A')
    // The key and how to sign with it (an ssh key, a gpg program of its own), as this repository has them.
    const identity = ['user.name', 'user.email', 'user.signingkey', 'gpg.format', 'gpg.program', 'gpg.ssh.program'].flatMap(name => own(name) ? ['-c', `${name}=${own(name)}`] : [])
    const sign = own('user.signingkey') ? ['-S'] : []
    const signoff = own('user.name') && own('user.email') ? ['-m', `Signed-off-by: ${own('user.name')} <${own('user.email')}>`] : []
    git(work, ...identity, 'commit', '-q', ...sign, '-m', `release ${release.version} (${release.revision})`, ...signoff)
    git(work, 'push', '-q', '-f', where, `${branch}:${branch}`)
    console.log(`published ${release.version} (${release.revision}) as ${where} ${branch}`)
  } finally { rmSync(work, { recursive: true, force: true }) }
} else {
  const tag = `v${release.version}`
  // Only a release without notes gets this: the notes release.mjs wrote are what a person reads (written by the model
  // from the commits), and a list of commit subjects must never replace them. A release made before changelog.mjs
  // existed has none, so its notes come from the target's previous release and the commits since it.
  if (!notes) {
    try {
      const previousTag = execFileSync('gh', ['api', `repos/${where}/releases/latest`, '--jq', '.tag_name'], { encoding: 'utf8' }).trim()
      if (previousTag) {
        const commit = execFileSync('gh', ['api', `repos/${where}/commits/${previousTag}`, '--jq', '.sha'], { encoding: 'utf8' }).trim()
        writeFileSync(notesFile, changelog(release.version, release.revision, subjectsSince(commit, 'HEAD', root), { since: previousTag.replace(/^v/, '') }))
        console.log(`this release has no notes of its own; wrote the commits since ${previousTag} into ${notesFile}`)
      }
    } catch (error) {
      console.log(`could not build the changelog from the previous GitHub release (${String(error.stderr ?? error.message).trim().split('\n')[0]}); using the one release.mjs wrote`)
    }
  }
  if (!existsSync(notesFile)) writeFileSync(notesFile, `# boardlab ${release.version}\n\n${release.revision}\n`)
  // The tag in the repository the release goes to, not only in this checkout: it must name the released revision and
  // be signed (`gh api` answers both), or this is not the release that tag marks. Then `--verify-tag` is asked for only
  // where the gh in use knows it: gh 2.4 (the Ubuntu package) exits `unknown flag` afterwards, with nothing published.
  verifyPublishedTag({ tag, where, release, gh: (...a) => execFileSync('gh', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) })
  execFileSync('gh', githubReleaseArgs({
    tag, files, where, version: release.version, notesFile, target: option('target', release.revision),
    supportsVerifyTag: ghKnows(['release', 'create', '--help'], '--verify-tag'),
  }), { stdio: 'inherit' })
  console.log(`published ${tag} on ${where}`)
  // Storage is not free: retain the newest release assets, but never delete source version tags.
  const keep = Math.max(1, Number(option('keep', '3')) || 3)
  const listed = JSON.parse(execFileSync('gh', ['api', `repos/${where}/releases?per_page=100`], { encoding: 'utf8' }))
  const old = listed.filter(item => !item.draft).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(keep)
  for (const item of old) {
    // Delete the release through the API: gh 2.4 has no --cleanup-tag, and no version deletes the source tag with
    // this call.
    execFileSync('gh', ['api', '-X', 'DELETE', `repos/${where}/releases/${item.id}`], { stdio: 'inherit' })
  }
  if (old.length) console.log(`kept the newest ${keep} releases; deleted ${old.map(item => item.tag_name).join(', ')}`)
}
