# Releases

This repository packages a boardlab distribution. Its release version is the `version` field in `package.json`. The core
is `core/` in this same repository, so it has no version or tag of its own here: a release is one commit of one project.
boardctrl, the board host tools, are a separate project (the `boardctrl` module fetches the pinned revision).

## Versions

- Stable versions use `<major>.<minor>.<patch>` (`0.x` until 1.0, `1.x` after).
- Release candidates use `<major>.<minor>.<patch>rc<N>`, such as `1.0.0rc1`.
- A release candidate is a validation build, not a stable GitHub release or a promise of a later stable release.

The distribution version and source revision are exposed together by `boardlab version`, `boardlab status`, and
`GET /api/version`. Build a release from the commit whose version and revision those interfaces should report.

## Building

From a clean checkout with dependencies installed:

```sh
pnpm install
pnpm run typecheck
pnpm check
pnpm run build
pnpm test
node scripts/release.mjs --source https://github.com/rzbdz/better-boardlab/releases/latest/download
```

`release.mjs` requires the version in `package.json` and always builds from a fresh `pnpm run build` of the checkout: a release never carries an older `dist/`. `--out` selects the output directory and `--since` sets the changelog base explicitly. The script checks that the resulting CLI starts and refuses uncommitted changes in release inputs.

A stable release is made in two phases. First `release.mjs` builds the tarball from the commit and verifies it (the staged CLI must report the release's version and revision); then, with `--tag`, it puts the signed `v<version>` tag on that same revision. The tag is never moved: if one of that name already stands somewhere else, the build stops before anything is made. An RC is built, installed on a test deployment and tested; it is never tagged.

```sh
node scripts/release.mjs --source https://github.com/rzbdz/better-boardlab/releases/latest/download   # build and verify
node scripts/release.mjs --source https://github.com/rzbdz/better-boardlab/releases/latest/download --tag   # then sign the tag
```

The output directory contains:

- `boardlab-<version>.tar.gz`, containing the built CLI and frontends, public help and skills, license, installer, and
  the boardctrl files needed on board hosts;
- `install.sh`, the bootstrap installer with the selected release source;
- `release.json`, recording the distribution version, full source revision, tarball filename and SHA-256 digest;
- `CHANGELOG.md`, the release notes: written by a model from the commits since the previous release (an OpenAI-compatible
  endpoint named by `CHANGELOG_LLM_URL`/`CHANGELOG_LLM_MODEL`/`CHANGELOG_LLM_KEY`, else `OPENAI_BASE_URL`/`OPENAI_API_KEY`),
  or the commit subjects when no endpoint is set or the model does not answer — which the build says on stderr. The notes
  are highlight prose, not a list: at most five short paragraphs (one sentence each), one per user-facing change, with a
  feature and all its follow-up fixes clustered into a single sentence, then one general line such as "Plus other fixes and
  improvements." for everything else. An RC counts from the previous RC; a stable release counts from the previous stable
  release.

The tarball also contains `VERSION`, `REVISION` and `CHANGELOG.md`, so an installed
machine's page can show what the release changed. Before archiving, the staged CLI must report the same distribution
version and full revision.

The build outputs are release artifacts, not files to commit to the source repository.

## Daily RC cycle

Work lands on `main`'s line one day at a time (`Asia/Shanghai`), and each day ends with a stable release:

1. **During the day** a fix or feature is committed on its branch, reviewed, validated (`pnpm run typecheck`,
   `pnpm check`, `pnpm run build`, `pnpm test`), merged into the day's release line, and cut as a release candidate:
   `package.json` and `assembly.json` move to `<major>.<minor>.<patch>rc<N>` (the pub market branch
   `release/<version>` must exist on the GitHub market), `scripts/release.mjs` builds and verifies the tarball, the
   artifacts are committed as the orphan branch `rc/<version>-release` (README.md, CHANGELOG.md, the tarball,
   install.sh, release.json — signed, `scripts/rc.mjs`), and both `rc/<version>` and `rc/<version>-release` are pushed
   to the GitLab origin (`git@gitlab.dc.com:panjunzhong/better-boardlab.git`). An RC is **not** tagged, not a GitHub
   release, and does not move `main`, `release` or the pub market's release branch. It is deployed to the test
   deployment (`sw1`, `/opt/boardlab`) with the old install.sh:
   `sh /opt/boardlab/install.sh --from git@gitlab.dc.com:panjunzhong/better-boardlab.git#rc/<version>-release --force`.
   `scripts/rc.mjs <version> --push origin` does the build, the artifact branch and the two pushes in one step.
2. **18:00–22:00 (Asia/Shanghai)**, once the day's feedback and features are done, the line is locked as a stable
   release: the stable version is the RC line's base version (`1.0.2rcN` → `1.0.2`), `package.json` moves to it and
   `assembly.json` to the pub market's stable branch `release/<version>` (created from the last RC's market branch and
   pushed to GitHub before building). Then the two-phase stable procedure above runs: `scripts/release.mjs` builds and
   verifies, `scripts/release.mjs --tag` puts the signed `v<version>` tag on that revision, the tag is pushed to
   `origin` (GitLab) and `github`, `scripts/publish.mjs git git@gitlab.dc.com:panjunzhong/better-boardlab.git` writes
   the `release` branch and `scripts/publish.mjs github rzbdz/better-boardlab` publishes the GitHub release. `main` is
   fast-forwarded to the release commit and pushed to both remotes, and the test deployment is updated from
   `...#release`. The next day opens with `<major>.<minor>.<patch+1>rc1`.

Automation (outside the repository): `~/boardlab-feedback-monitor/watch.sh` (cron every 7 minutes) starts one
headless iteration on new open feedback, which finishes with a validated commit on its branch; `~/boardlab-rc-cycle/rc-cycle.sh`
(cron at 21:00 Asia/Shanghai) checks whether today's line has an RC or commits not yet in a stable release and starts
one headless iteration to run the stable lock above (build, tag, publish, push, deploy, then open the next RC). Both
leave a note under `internal/`. A person can run either step by hand following the same checklist.

## Architecture review

`scripts/release.mjs` builds through `pnpm run build`, which runs the architecture scan
(`core/scripts/check-architecture.mjs`) and the generated-registry check; a release cannot be built while any of them
fails. The scan is necessary but not sufficient: before cutting an RC or a stable release, run the
per-concept full-chain review described in [`docs/philosophy.md`](philosophy.md) — discovery, registration and ports,
boot/flash/SDK, locks/leases/slots, modules and the UI contract, release identity, consoles — from the backend contract
through the API, CLI, both frontends and tests. Record what it found in the release notes: what was fixed, and what
remains as a known boundary with an owner. A rule may not be loosened to let a release through.

## Publishing and provenance

`scripts/publish.mjs github <owner/repo>` creates a GitHub release named `v<version>` with the tarball, `release.json`,
and `install.sh`; the `CHANGELOG.md` `release.mjs` wrote becomes its release notes, and is never replaced by a list of
commit subjects. `scripts/publish.mjs git <repository>` writes the release branch instead. Only stable versions can be
published, and only when the tag is already there: both forms read the tag in the target repository (`gh api` for
GitHub, `git ls-remote` for a git repository) and refuse unless it is a signed annotated tag naming exactly the released
revision. Push it before publishing (`git push <remote> v<version>`).
Build and validate RCs on a test installation without publishing them as stable releases.

A machine that installs or updates from a git source (`git@host:group/repo.git#branch`, `ssh://…`, or a repository path)
reads that source's `v<version>` tag too: it must verify and must name the revision in `release.json`, or the install is
refused. A source with no such tag (an RC, or a release from before tags were made) is held to its tarball's SHA-256 only.
A release directory, a project API and a bare tarball keep no tags, so they too are held to the manifest and SHA-256.

## Retention

GitHub publishing keeps the newest three non-draft releases by creation time by default and deletes older releases
and their assets without deleting their source tags. `--keep <number>` changes that count for a publication run.

Service installation and updates retain the three newest directories under the installation's `releases/` directory,
selected by directory modification time. This local cache is independent of the GitHub release history; CLI-only setup
does not perform that service-installation pruning step.
