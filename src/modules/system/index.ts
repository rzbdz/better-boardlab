/**
 * The `system` module: this boardlab's version, whether a newer release is out, and installing it. An installed
 * boardlab (scripts/install.sh) remembers where its release came from; boardd asks there for `release.json` at most
 * every few hours (or when asked to), and an update runs the installer, which hands over to the new release without
 * stopping boardd (see server/supervisor.ts). The page reloads itself when it sees a new version.
 */
import { execFile, spawn } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { get as httpGet } from 'node:http'
import { get as httpsGet } from 'node:https'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { BoardError } from 'boardlab-core/core/errors.ts'
import type { Module } from 'boardlab-core/core/module.ts'
import { compareReleases, sameRelease } from 'boardlab-core/shared/release.ts'

/**
 * Where releases come from, as install.sh takes it: a directory over http(s), a git repository and its branch
 * (`git@host:group/repo.git#release`, `ssh://host/group/repo.git#release`, `https://host/group/repo.git#release`) or a
 * git server's project API (`https://host/api/v4/projects/<id>#release`). Nothing else, so no shell ever sees more.
 */
export const sourcePattern = /^(https?:\/\/[\w.:@-]+(\/[\w.~%+-]*)*|git@[\w.-]+:[\w.~\/-]+\.git|ssh:\/\/[\w.@:-]+(\/[\w.~-]+)+\.git)(#[\w.\/-]+)?$/

/** Whether `latest` is newer than `mine`: a later version, or the same version from another commit. A revision one of
 *  them writes short is the same commit when it is a prefix of the other — the same rule the gateway's "you are behind"
 *  reply and `boardlab version` use, so a source publishing a short revision does not look newer forever. */
export function newerRelease(latest: { version: string, revision: string }, mine: { version: string, revision: string }): boolean {
  const order = compareVersions(latest.version, mine.version)
  return order > 0 || (order === 0 && !sameRelease({ version: latest.version, revision: latest.revision }, { version: mine.version, revision: mine.revision }))
}

/**
 * `0.4.0rc2` against `0.3.29`: the numbers decide, and a pre-release (`rc1`, `rc2`, `beta`) comes before the final
 * release of the same version. A version that cannot be read compares as text, so nothing is offered as newer by
 * accident. The ordering lives in the core's release helpers, shared with the gateway's "you are behind" reply.
 */
export const compareVersions = compareReleases

/** A token shown without giving it away. */
const mask = (token: string) => token.length > 8 ? `••••${token.slice(-4)}` : '••••'

/**
 * A URL's text over `node:http`/`node:https`, not the built-in `fetch`: on the riscv64 Node of the X60 (`feedback`
 * #102) undici's response parser refuses an answer the plain client reads — `Response does not match the HTTP/1.1
 * protocol` on an ordinary `Date` header — so every check of the release source failed there, silently. A server-side
 * read of another service goes through this (a module market's own host reads go through `node:http` too). A redirect
 * is followed (a release directory answers `…/boardlab` with `…/boardlab/`), and the caller's headers go with it, as
 * they did with `fetch`.
 */
export function readUrl(url: string, headers: Record<string, string> = {}, timeoutMs = 15_000, redirects = 5): Promise<string> {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const send = target.protocol === 'https:' ? httpsGet : httpGet
    const request = send(target, { headers }, answer => {
      const status = answer.statusCode ?? 0
      const location = answer.headers.location
      if (status >= 300 && status < 400 && location) {
        answer.resume()
        if (redirects <= 0) return reject(new Error(`${url}：重定向太多`))
        const next = new URL(location, target)
        if (next.protocol !== 'http:' && next.protocol !== 'https:') return reject(new Error(`${url}：重定向到 ${next.href}`))
        resolve(readUrl(next.href, headers, timeoutMs, redirects - 1))
        return
      }
      if (status < 200 || status >= 300) { answer.resume(); reject(new Error(`${url}：${status}`)); return }
      const chunks: Buffer[] = []
      answer.on('data', (chunk: Buffer) => chunks.push(chunk))
      answer.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      answer.on('error', reject)
    })
    request.setTimeout(timeoutMs, () => request.destroy(new Error(`${url}：超时`)))
    request.on('error', reject)
  })
}

export interface Version { version: string, revision: string, source: string | null, latest: { version: string, revision: string } | null, checkedAt: string | null, error: string | null, updating: boolean, newer: boolean }

/** `root`: the installed program (…/releases/<v>, `current` links it), found from the CLI's own place; `stateDir`:
 *  boardd's state directory, where the supervisor writes `serving.json` (not the install prefix, beside `install.sh`). */
export function system(options: { root: string | null, stateDir?: string, release?: { version: string, revision: string }, ttlMs?: number, fetch?: (url: string, headers?: Record<string, string>) => Promise<string> }): Module {
  const ttl = options.ttlMs ?? 6 * 3600_000
  const read = (file: string) => { try { return readFileSync(file, 'utf8').trim() } catch { return null } }
  const root = options.root
  // releases/<v>/ in an installed boardlab: its prefix holds release-source and install.sh.
  const prefix = root && existsSync(join(dirname(dirname(root)), 'release-source')) ? dirname(dirname(root)) : null
  // A source that is not one (a directory on this machine, an install made from a tarball's own path) answers no URL:
  // asking for `<path>/release.json` threw `Failed to parse URL`, which the page showed on every check for as long as
  // the source stayed that way. Such a source has no release to offer and says so in words instead.
  const usable = (from: string) => /^([a-z][a-z0-9+.-]*:\/\/|git@[\w.-]+:)/i.test(from) ? null : `这个版本的来源是本机路径（${from}），没有可查询的发布地址：在「设置 → 更新」里换成一个 https 目录或 git 仓库的地址`
  const token = () => prefix ? read(join(prefix, 'release-token')) : null
  // What a source answers: a release's own manifest, or for a git source branch without one its package.json version
  // and its commit, plus whether that commit is behind what is installed (a branch rolled back or diverged is not a
  // newer release).
  const get = options.fetch ?? (async (url: string, headers: Record<string, string> = {}, mine?: { version: string, revision: string }) => {
    // A git source (`git@host:group/repo.git#release`): its release branch, fetched shallow.
    const git = /^(git\+)?(git@|ssh:\/\/|.*\.git(#|\/release\.json$))/.test(url)
    if (git) {
      const repo = url.replace(/\/release\.json$/, '').replace(/^git\+/, '').split('#')[0]!, branch = url.replace(/\/release\.json$/, '').split('#')[1] ?? 'release'
      const dir = mkdtempSync(join(tmpdir(), 'boardlab-release-'))
      const run = (args: string[]) => new Promise<string>((resolve, reject) => execFile('git', ['-C', dir, ...args], { timeout: 60_000 }, (error, stdout) => error ? reject(error) : resolve(stdout)))
      try {
        await new Promise<void>((resolve, reject) => execFile('git', ['clone', '-q', '--depth', '1', '-b', branch, '--filter=blob:none', '--no-checkout', repo, dir], { timeout: 60_000 }, error => error ? reject(new Error(`${repo}：${error.message}`)) : resolve()))
        try { return await run(['show', 'HEAD:release.json']) } catch { /* a source branch: no release manifest on it */ }
        // A branch of the source itself: its package.json names its version, and the commit is what changed. Whether
        // the branch is ahead of the installed commit is asked of the history, so one that is behind (or diverged on
        // the same version) never looks newer.
        const pkg = JSON.parse(await run(['show', 'HEAD:package.json'])) as { name?: string, version?: string }
        const head = (await run(['rev-parse', 'HEAD'])).trim()
        if (!pkg.version || !/^\d+\.\d+\.\d+/.test(pkg.version)) throw new Error(`${repo}#${branch} 上没有 release.json，package.json 里也没有版本`)
        let behind = false
        if (mine?.revision && /^[0-9a-f]{7,40}$/i.test(mine.revision)) {
          try {
            await run(['fetch', '-q', '--filter=blob:none', '--unshallow', 'origin', branch])
            await run(['merge-base', '--is-ancestor', mine.revision, head])
          } catch { behind = true }
        }
        return JSON.stringify({ version: pkg.version, revision: head, behind })
      } finally { rmSync(dir, { recursive: true, force: true }) }
    }
    return readUrl(url, headers)
  })
  return {
    id: 'system',
    title: '系统',
    setup(lab) {
      const version = (root && read(join(root, 'VERSION'))) ?? options.release?.version ?? 'dev'
      const revision = (root && read(join(root, 'REVISION'))) ?? options.release?.revision ?? 'dev'
      let source = prefix ? read(join(prefix, 'release-source')) : null
      let latest: Version['latest'] = null, behind = false, checkedAt: string | null = null, error: string | null = null, updating = false
      const state = (): Version => ({ version, revision, source, latest, checkedAt, error, updating, newer: !!latest && !behind && newerRelease(latest, { version, revision }) })
      // release.json of a source, with the token a private project API takes.
      const fetchRelease = async (from: string, tok: string | null) => JSON.parse(await (/\/api\/v4\/projects\//.test(from)
        ? get(`${from.split('#')[0]}/repository/files/release.json/raw?ref=${encodeURIComponent(from.split('#')[1] ?? 'release')}`, tok ? { 'PRIVATE-TOKEN': tok } : {})
        : get(/^(git\+)?(git@|ssh:\/\/)|\.git(#|$)/.test(from) ? from : `${from.replace(/\/$/, '')}/release.json`, undefined, { version, revision }))) as { version: string, revision: string, behind?: boolean }
      // What changed, as the release says it: CHANGELOG.md is written next to the release (the tarball carries the
      // notes as its release notes, and the installer keeps them beside VERSION).
      const releaseNotes = () => (prefix ? read(join(prefix, 'CHANGELOG.md')) : null) ?? (root ? read(join(root, 'CHANGELOG.md')) : null)
      // How the handover that put this release in service stands, for an update or a page that wants to say it exactly
      // rather than "starting": `serving` is what the supervisor's `serving.json` says is handed connections, and
      // `handoff` the moment the worker it replaced stopped reading requests — the first moment a caller's next command
      // reaches this release. The supervisor writes it into boardd's state directory, not the install prefix. A boardd
      // with no supervisor has neither, and says so by leaving them null.
      const handover = () => {
        if (!prefix || !options.stateDir) return { serving: null, handoff: null, stable: false }
        try {
          const state = JSON.parse(readFileSync(join(options.stateDir, 'serving.json'), 'utf8')) as { version?: string, revision?: string, pid?: number, handoff?: string | null }
          const serving = state.version && state.revision ? { version: state.version, revision: state.revision } : null
          const stable = !!serving && serving.version === version && serving.revision === revision
          return { serving, handoff: state.handoff ?? null, stable }
        } catch { return { serving: null, handoff: null, stable: false } }
      }
      const check = async (force: boolean) => {
        if (!source) return state()
        if (!force && checkedAt && lab.kernel.now() - Date.parse(checkedAt) < ttl) return state()
        const bad = usable(source)
        if (bad) { latest = null; behind = false; error = bad } else try {
          const release = await fetchRelease(source, token())
          latest = { version: release.version, revision: release.revision }; behind = !!release.behind; error = null
        } catch (failure) { error = (failure as Error).message }
        checkedAt = lab.kernel.iso()
        lab.kernel.changed(null)
        return state()
      }
      // Checked a little after start, then every few hours.
      setTimeout(() => void check(false), 20_000).unref()
      setInterval(() => void check(false), ttl).unref()
      lab.api.add('system', [
        { method: 'GET', path: '/api/system/version', about: '这个 boardlab 的版本、有没有新版（缓存几个小时；check=1 现在就问；notes 是这一版的更新说明；handover 是让它接手的那次交接，到了没有）', handle: async ({ query }) => ({ ...(await check(query.get('check') === '1')), notes: releaseNotes(), handover: handover() }) },
        { method: 'GET', path: '/api/system/source', about: '新版从哪里来（令牌只显示末尾几位）', handle: () => { const tok = token(); return { source, token: tok ? mask(tok) : null } } },
        {
          method: 'POST', path: '/api/system/source', about: '换新版的来源：source（https 目录、git 仓库#分支或项目 API#分支）、token（私有项目；空则删掉）；check=true 只看那里的版本不保存', handle: async ({ body }) => {
            if (!prefix) throw new BoardError('invalid', '这个 boardlab 不是用 install.sh 装的（比如从源码跑的）：没有来源可换')
            const from = typeof body.source === 'string' ? body.source.trim() : ''
            if (!sourcePattern.test(from)) throw new BoardError('invalid', `来源不认识：${from || '（空）'}。要 https 目录、git@host:组/仓库.git#分支、ssh://…#分支、https://….git#分支 或 https://host/api/v4/projects/<id>#分支`)
            const given = typeof body.token === 'string' ? body.token.trim() : undefined
            if (given && !/^[\x21-\x7e]+$/.test(given)) throw new BoardError('invalid', '令牌里不能有空白或特殊字符')
            const bad = usable(from)
            if (bad) throw new BoardError('invalid', `这个来源不是可查询的地址：${from}。要 https 目录、git@host:组/仓库.git#分支、ssh://…#分支 或 https://….git#分支`)
            let release: { version: string, revision: string, behind?: boolean }
            try { release = await fetchRelease(from, given === undefined ? token() : given || null) } catch (failure) { throw new BoardError('invalid', `那里拿不到 release.json：${(failure as Error).message}`) }
            if (body.check === true) return { source: from, version: release.version, revision: release.revision, message: `${from} 上是 ${release.version}（${release.revision}）` }
            writeFileSync(join(prefix, 'release-source'), `${from}\n`, { mode: 0o600 }); chmodSync(join(prefix, 'release-source'), 0o600)
            if (given) { writeFileSync(join(prefix, 'release-token'), `${given}\n`, { mode: 0o600 }); chmodSync(join(prefix, 'release-token'), 0o600) }
            else if (given === '') rmSync(join(prefix, 'release-token'), { force: true })
            source = from
            latest = { version: release.version, revision: release.revision }; behind = !!release.behind; error = null; checkedAt = lab.kernel.iso()
            lab.kernel.changed(null)
            return { source: from, version: release.version, revision: release.revision, message: `来源换成 ${from}，那里是 ${release.version}（${release.revision}）` }
          },
        },
        {
          method: 'POST', path: '/api/system/update', about: '升级到新版：新版本接手新连接，旧版本把手上的串口和任务跑完（不停机，锁和排队都保留；force=true 也重装一次；只有不能接手的旧安装才等锁，那时它不等）', handle: async ({ body, caller }) => {
            if (!prefix || !source) throw new BoardError('invalid', '这个 boardlab 不是用 install.sh 装的（比如从源码跑的）：在源码里 git pull 再 build')
            if (updating) throw new BoardError('conflict', '已经在升级')
            const now = await check(true)
            if (!now.newer && body.force !== true) return { message: `已经是最新：${version}（${revision}）` }
            updating = true
            lab.kernel.record(caller.holder, null, 'update', `${version} → ${now.latest?.version ?? '?'}`, true, null)
            // Run apart from boardd (it restarts boardd): a transient unit when systemd is there, else detached.
            // A copy of the installer runs, so the update can replace the installed one under it.
            const script = join(tmpdir(), `boardlab-install-${Date.now()}.sh`)
            copyFileSync(join(prefix, 'install.sh'), script)
            const args = ['sh', script, '--from', source, ...(body.force === true ? ['--force'] : [])]
            const child = existsSync('/run/systemd/system')
              ? spawn('systemd-run', ['--unit', `boardlab-update-${Date.now()}`, '--collect', ...args], { stdio: 'ignore', detached: true })
              : spawn(args[0]!, args.slice(1), { stdio: 'ignore', detached: true })
            child.on('error', () => { updating = false })
            child.unref()
            return { message: `开始升级到 ${now.latest?.version}（${now.latest?.revision}）：新版接手新连接，正在用的板子跑完为止，页面会自己刷新` }
          },
        },
      ])
      return {}
    },
  }
}
