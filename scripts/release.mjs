#!/usr/bin/env node
/**
 * Make a release of this distribution: one tarball with everything boardd and the CLI need and nothing they don't (the
 * built CLI and pages need only Node itself), plus the boardctrl tree boardd installs on board hosts, install.sh (the bootstrap
 * that fetches a release) and setup.sh (this release's installer, which install.sh runs).
 *
 *   node scripts/release.mjs [--out release] [--version 0.2.0] [--source <where it is published>] [--since <ref>] [--tag]
 *
 * A stable release is cut in two phases: this script builds the tarball from an untagged commit and verifies it, and
 * only with `--tag` — after that verification passed — does it put the signed `v<version>` tag on that same revision;
 * `scripts/publish.mjs` then publishes a tag that already names its revision. A release tag is never moved.
 *
 * Writes <out>/boardlab-<version>.tar.gz, <out>/install.sh, <out>/CHANGELOG.md (what changed since the previous release,
 * which publish.mjs puts on the release) and <out>/release.json ({version, revision, file, sha256, core}), which
 * install.sh and `boardlab update` read; scripts/publish.mjs puts it where they fetch it from.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { changelog, previousRelease, subjectsSince } from './changelog.mjs'
import { checkCoreVersion } from './check-core-version.mjs'
import { releaseMetadata, releaseVersion, tagRelease, tagTarget, uncommittedInputs, verifyStagedRelease } from './release-metadata.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const option = name => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : undefined }
const out = resolve(option('out') ?? join(root, 'release'))
const packageVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
const version = releaseVersion(packageVersion, option('version'))
// Where this release will be published: install.sh fetches from there when not told otherwise, and boardd looks there
// for newer releases (a release URL directory, or `git@host:group/repo.git#release`).
const source = option('source') ?? ''
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim()
const revision = git('rev-parse', 'HEAD')
// A stable release is two phases: build and verify what the revision makes first (`--tag` after it, once the tarball
// is known good), then the signed tag on that same revision, then publish. A tag already standing elsewhere is never
// moved (`tagTarget` says so before anything is built).
const stable = !version.includes('rc')
if (stable) tagTarget({ root, version, revision })
else if (args.includes('--tag')) throw new Error('--tag is for a stable release: an RC is built, installed and tested, never tagged')
const core = checkCoreVersion({ root })
// Always from a fresh build of this very tree: a release must never carry an older dist/, and nothing verifies a dist/
// it did not build (the staged CLI reads the VERSION/REVISION written beside it).
rmSync(join(root, 'dist'), { recursive: true, force: true })
execFileSync('pnpm', ['run', 'build'], { cwd: root, stdio: 'inherit' })
if (!existsSync(join(root, 'dist/cli.js')) || !existsSync(join(root, 'dist/ui/frontends.json'))) throw new Error('the build made no dist/')
// The built CLI must start: a bundling problem only shows when it runs.
try { execFileSync(process.execPath, [join(root, 'dist/cli.js'), 'help'], { stdio: 'pipe', env: { ...process.env, NODE_OPTIONS: '--disable-warning=ExperimentalWarning' } }) }
catch (error) { throw new Error(`the built CLI does not start: ${String(error.stderr ?? error.message).trim().split('\n').slice(0, 6).join('\n')}`) }
// Every input, not only what the tarball carries: a dirty manifest, lockfile or module list would otherwise build into
// a release that names HEAD's version.
const dirty = uncommittedInputs({ root })
if (dirty.length) throw new Error(`uncommitted changes: a release is made from a commit\n${dirty.slice(0, 20).join('\n')}`)

// What changed since the previous release, for the release itself to publish (publish.mjs puts it in its notes and the
// git release branch, and the tarball carries it for the page's "what's new"). The previous release is the newest
// version tag below this commit, or a release.json in `out` naming something later than it (for a stable release, the
// newest stable one of either); `--since` says otherwise, and then is what the header names too.
const previous = previousRelease(root, out, version)
const given = option('since')
const since = given ?? previous?.revision ?? ''
// The notes are written from the commits by a model (scripts/changelog-llm.mjs): a release's notes are for the people
// who install it, not a list of this line's commits. The endpoint is CHANGELOG_LLM_* when set, else this machine's own
// OpenAI-compatible one (OPENAI_BASE_URL and OPENAI_API_KEY, which an agent's environment already carries). Without
// either, or when the model fails or does not answer in time, the subjects themselves — a release is never blocked on
// the network — but the fallback is said on stderr every time, so nobody mistakes a commit list for written notes.
const llm = process.env.CHANGELOG_LLM_URL && process.env.CHANGELOG_LLM_MODEL
  ? { url: process.env.CHANGELOG_LLM_URL, model: process.env.CHANGELOG_LLM_MODEL, key: process.env.CHANGELOG_LLM_KEY }
  : process.env.OPENAI_BASE_URL && process.env.OPENAI_API_KEY
    ? { url: process.env.OPENAI_BASE_URL, model: process.env.CHANGELOG_LLM_MODEL ?? 'gpt-4.1', key: process.env.OPENAI_API_KEY }
    : null
let notes = null, noNotes = null
if (!llm) noNotes = 'no changelog endpoint is set (CHANGELOG_LLM_URL/CHANGELOG_LLM_MODEL or OPENAI_BASE_URL/OPENAI_API_KEY)'
else if (!since) noNotes = 'there is no previous release to count from'
else {
  try {
    notes = execFileSync(process.execPath, [join(root, 'scripts/changelog-llm.mjs'), since, 'HEAD'], {
      cwd: root, encoding: 'utf8', timeout: 180_000,
      env: { ...process.env, CHANGELOG_LLM_URL: llm.url, CHANGELOG_LLM_MODEL: llm.model, ...(llm.key ? { CHANGELOG_LLM_KEY: llm.key } : {}) },
    }).trim()
  } catch (error) {
    noNotes = `the model did not answer (${String(error.stderr ?? error.message).trim().split('\n').at(-1)})`
  }
}
// The warning and the fallback are one decision: an empty answer is no answer.
if (!notes && !noNotes) noNotes = 'the model returned nothing'
if (noNotes) console.error(`release notes: writing the commits' subjects instead — ${noNotes}`)
const whatChanged = notes
  ? `# boardlab ${version} (${revision})\n\n${new Date().toISOString().slice(0, 10)}\n\n${notes}\n`
  : changelog(version, revision, subjectsSince(since, 'HEAD', root), { since: given ?? previous?.version })

const stage = join(out, `boardlab-${version}`)
rmSync(stage, { recursive: true, force: true })
mkdirSync(stage, { recursive: true })
// The built client and pages (generated output, so not in git) beside the committed inputs, which are taken from the git
// index rather than the worktree: an ignored or untracked file under one of those directories — a key, a token, a log —
// is in the worktree but is not part of the release, and must never travel in it.
const dirs = ['skills', 'docs/help', 'firmware'].filter(path => existsSync(join(root, path)))
if (existsSync(join(root, 'host-tools'))) dirs.push('host-tools')      // tools board hosts get beside boardctrld
execFileSync('sh', ['-c', `tar -cf - dist | tar -xf - -C '${stage}'`], { cwd: root })
const tracked = dirs.concat('LICENSE', 'README.md')
execFileSync('sh', ['-c', `git ls-files -z -- ${tracked.join(' ')} | tar --null -cf - -T - | tar -xf - -C '${stage}'`], { cwd: root })
// The boardctrl tree board hosts are set up from: the files git tracks there, with serial-mux's.
const boardctrl = join(root, 'externals/boardctrl')
if (existsSync(join(boardctrl, 'deploy/install.sh'))) {
  mkdirSync(join(stage, 'externals/boardctrl'), { recursive: true })
  execFileSync('sh', ['-c', `git ls-files -z --recurse-submodules | tar --null -cf - -T - | tar -xf - -C '${join(stage, 'externals/boardctrl')}'`], { cwd: boardctrl })
  writeFileSync(join(stage, 'externals/boardctrl/REVISION'), execFileSync('git', ['rev-parse', 'HEAD'], { cwd: boardctrl, encoding: 'utf8' }))
}
writeFileSync(join(stage, 'VERSION'), `${version}\n`)
// Modules this distribution has on top of the shared ones (the internal one's CA module), for the installer to load.
if (existsSync(join(root, 'modules.offered'))) writeFileSync(join(stage, 'dist/modules.offered'), readFileSync(join(root, 'modules.offered')))
// install.sh is the thin bootstrap (fetch a release, run its setup.sh); setup.sh is this release's own installer. Both
// ship in the tarball: an installed machine keeps install.sh and every update runs the fetched release's setup.sh.
const installer = readFileSync(join(root, 'scripts/install.sh'), 'utf8').replace('@RELEASE_SOURCE@', source)
writeFileSync(join(stage, 'install.sh'), installer, { mode: 0o755 })
writeFileSync(join(stage, 'setup.sh'), readFileSync(join(root, 'scripts/setup.sh'), 'utf8'), { mode: 0o755 })
writeFileSync(join(stage, 'REVISION'), `${revision}\n`)
writeFileSync(join(stage, 'CORE_VERSION'), `${core.version}\n`)
writeFileSync(join(stage, 'CORE_REVISION'), `${core.revision}\n`)
writeFileSync(join(stage, 'package.json'), JSON.stringify({ name: 'boardlab', version, type: 'module', private: true }, null, 2))
// The notes travel in the tarball as well as beside it: an install keeps only what it unpacked, and the page's "what's
// new" reads the CHANGELOG.md the installer lays beside VERSION.
writeFileSync(join(stage, 'CHANGELOG.md'), whatChanged)
verifyStagedRelease({ stage, version, revision, core })
const file = `boardlab-${version}.tar.gz`
execFileSync('tar', ['-czf', join(out, file), '-C', out, `boardlab-${version}`])
rmSync(stage, { recursive: true, force: true })
const sha256 = createHash('sha256').update(readFileSync(join(out, file))).digest('hex')
writeFileSync(join(out, 'CHANGELOG.md'), whatChanged)
writeFileSync(join(out, 'release.json'), JSON.stringify(releaseMetadata({ version, revision, file, sha256, core }), null, 2) + '\n')
writeFileSync(join(out, 'install.sh'), installer, { mode: 0o755 })
const tagged = stable && args.includes('--tag') ? tagRelease({ root, version, revision }) : null
console.log(`release ${version} (${revision}): ${join(out, file)} sha256 ${sha256.slice(0, 16)}…`)
if (stable) {
  console.log(tagged ? `tagged ${tagged.tag}${tagged.created ? '' : ' (already there)'}: publish it with scripts/publish.mjs`
    : `built and verified; put the signed tag on it (scripts/release.mjs --tag) and publish it`)
}
