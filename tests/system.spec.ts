/**
 * The system module: an installed boardlab knows its version and where its releases come from, asks there at most
 * every few hours (or when asked), and says when a newer one is out; one run from source has nothing to check.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { dirname, join } from 'node:path'
import { openDatabase } from 'boardlab-core/core/db.ts'
import { BoardLab } from 'boardlab-core/core/lab.ts'
import { compareVersions, newerRelease, readUrl, sourcePattern, system } from '../src/modules/system/index.ts'
import { commands } from '../src/modules/system/cli.ts'
import type { CommandContext } from 'boardlab-core/cli/command.ts'
import { dir, useTempDir } from './helpers.ts'

useTempDir()
afterEach(() => { vi.restoreAllMocks(); process.exitCode = undefined })

/** An endpoint called in the process, as the HTTP gateway would (the query in the path). */
async function call(lab: BoardLab, method: 'GET' | 'POST', path: string, body: Record<string, unknown> = {}) {
  const url = new URL(path, 'http://boardd')
  const found = lab.api.match(method, url.pathname)
  if (!found) throw new Error(`no ${method} ${url.pathname}`)
  return found.endpoint.handle({ query: url.searchParams, params: found.params, body, caller: { holder: 'user:alice', local: true } } as never)
}

function installed(version: string, revision: string, source: string) {
  const prefix = join(dir, 'opt/boardlab'), root = join(prefix, 'releases', `${version}-${revision}`)
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'VERSION'), version); writeFileSync(join(root, 'REVISION'), revision)
  writeFileSync(join(prefix, 'release-source'), source); writeFileSync(join(prefix, 'install.sh'), '#!/bin/sh\n')
  return root
}

describe('the update command', () => {
  async function check(version: { version: string, revision: string, source: string, latest: { version: string, revision: string } | null, checkedAt: string, error: string | null, newer: boolean }, json = false) {
    const values: unknown[] = []
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await commands.commands.find(command => command.name === 'update')!.run({
      flags: new Map([['check', true]]), flag: () => undefined, json,
      out: (value: unknown, text: () => void) => json ? values.push(value) : text(),
      client: { call: async (method: string, path: string) => {
        expect(method).toBe('GET')
        expect(path).toBe('/api/system/version?check=1')
        return version
      } },
    } as unknown as CommandContext)
    return { values, text: vi.mocked(console.log).mock.calls.map(call => call.join(' ')).join('\n') }
  }

  it('reports a failed release lookup with a useful status, never as already latest', async () => {
    const failed = { version: '0.2.0', revision: 'aaa1111', source: 'https://example.test/boardlab/', latest: null, checkedAt: '2026-11-11T00:00:00Z', error: 'connection failed', newer: false }
    const result = await check(failed)
    expect(result.text).toContain('查新版失败：connection failed')
    expect(result.text).toContain('无法确定是否有新版')
    expect(result.text).not.toContain('已经是最新')
    expect(process.exitCode).toBe(1)
    expect((await check(failed, true)).values).toEqual([failed])
    expect(process.exitCode).toBe(1)
  })

  it('keeps the successful up-to-date and newer-release check output', async () => {
    const current = { version: '0.2.0', revision: 'aaa1111', source: 'https://example.test/boardlab/', latest: { version: '0.2.0', revision: 'aaa1111' }, checkedAt: '2026-11-11T00:00:00Z', error: null, newer: false }
    expect((await check(current)).text).toContain('已经是最新')
    expect(process.exitCode).toBeUndefined()
    expect((await check({ ...current, latest: { version: '0.3.0', revision: 'bbb2222' }, newer: true })).text).toContain('有新版，boardlab update 升级')
    expect(process.exitCode).toBeUndefined()
  })
})

describe('versions', () => {
  it('orders a prerelease before its final release, and a later version above an older one', () => {
    expect(compareVersions('0.4.0rc1', '0.3.29')).toBeGreaterThan(0)
    expect(compareVersions('0.4.0rc2', '0.4.0rc1')).toBeGreaterThan(0)
    expect(compareVersions('0.4.0', '0.4.0rc1')).toBeGreaterThan(0)
    expect(compareVersions('0.4.0rc1', '0.4.0')).toBeLessThan(0)
    expect(compareVersions('0.4.0-rc1', '0.4.0rc1')).toBe(0)
    expect(compareVersions('0.3.10', '0.3.9')).toBeGreaterThan(0)
    // The source still on the last formal release never looks newer than a newer RC.
    expect(newerRelease({ version: '0.3.29', revision: 'aaa1111' }, { version: '0.4.0rc1', revision: 'bbb2222' })).toBe(false)
    // The same version rebuilt is new.
    expect(newerRelease({ version: '0.4.0rc1', revision: 'bbb2222' }, { version: '0.4.0rc1', revision: 'aaa1111' })).toBe(true)
    // The same commit is not: a source that publishes a short revision, and a client install that writes one, agree.
    expect(newerRelease({ version: '1.0.0rc37', revision: '79f612d' }, { version: '1.0.0rc37', revision: '79f612de0aa893fa3fa1e1cb7509772885f481c7' })).toBe(false)
    // An RC and the stable cut from the same commit: the stable is the newer release, never the other way round.
    expect(newerRelease({ version: '1.0.2', revision: 'c1' }, { version: '1.0.2rc5', revision: 'c1' })).toBe(true)
    expect(newerRelease({ version: '1.0.2rc5', revision: 'c1' }, { version: '1.0.2', revision: 'c1' })).toBe(false)
    // The next RC after the stable is newer, and rc10 after rc9 too.
    expect(newerRelease({ version: '1.0.3rc1', revision: 'c2' }, { version: '1.0.2', revision: 'c1' })).toBe(true)
    expect(newerRelease({ version: '1.0.2rc10', revision: 'c1' }, { version: '1.0.2rc9', revision: 'c0' })).toBe(true)
    // A source that writes the tag's `v` is still the same release.
    expect(newerRelease({ version: 'v1.0.2', revision: 'c1' }, { version: '1.0.2', revision: 'c1' })).toBe(false)
  })
})

describe('a git source branch', () => {
  const commit = (repo: string, ...args: string[]) => execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@e.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@e.test' },
  }).trim()
  it('compares its commit: a branch ahead is an update, the same commit or a branch behind is not', async () => {
    const repo = join(dir, 'src.git')
    mkdirSync(repo, { recursive: true })
    execFileSync('git', ['init', '-q', '-b', 'main', repo])
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'boardlab', version: '1.0.3rc1' }))
    commit(repo, 'add', 'package.json'); commit(repo, 'commit', '-q', '-m', 'one')
    const first = commit(repo, 'rev-parse', 'HEAD')
    writeFileSync(join(repo, 'change.txt'), 'x'); commit(repo, 'add', 'change.txt'); commit(repo, 'commit', '-q', '-m', 'two')
    const second = commit(repo, 'rev-parse', 'HEAD')
    const source = `file://${repo}#main`
    // Installed before the branch's newest commit: the branch is ahead, and the latest names its commit.
    const lab1 = new BoardLab({ db: openDatabase(join(dir, 'g1.sqlite')), modules: [system({ root: installed('1.0.3rc1', first, source) })] })
    expect(await call(lab1, 'GET', '/api/system/version?check=1')).toMatchObject({ newer: true, latest: { version: '1.0.3rc1', revision: second }, error: null })
    // Installed at the branch head: not newer.
    const lab2 = new BoardLab({ db: openDatabase(join(dir, 'g2.sqlite')), modules: [system({ root: installed('1.0.3rc1', second, source) })] })
    expect(await call(lab2, 'GET', '/api/system/version?check=1')).toMatchObject({ newer: false, latest: { revision: second }, error: null })
    // A branch rolled back to an earlier commit (what is installed is not on it): never offered as an update.
    commit(repo, 'branch', 'old', first)
    const lab3 = new BoardLab({ db: openDatabase(join(dir, 'g3.sqlite')), modules: [system({ root: installed('1.0.3rc1', second, `file://${repo}#old`) })] })
    expect(await call(lab3, 'GET', '/api/system/version?check=1')).toMatchObject({ newer: false, latest: { revision: first }, error: null })
  })
})

describe('the system module', () => {
  it('serves the notes the installer put beside its release, and the tarball copy when that one is absent', async () => {
    // release.mjs writes CHANGELOG.md, the tarball carries it, setup.sh copies it beside VERSION, and the page reads it
    // here: one chain, and this is its last step. A source run with no installer has only the tarball's own copy.
    const root = installed('0.2.0', 'aaa1111', 'https://example.test/boardlab/')
    const prefix = dirname(dirname(root))
    writeFileSync(join(prefix, 'CHANGELOG.md'), '# boardlab 0.2.0\n\n- the notes the installer copied\n')
    const lab = new BoardLab({ db: openDatabase(join(dir, 'notes.sqlite')), modules: [system({ root })] })
    expect(await call(lab, 'GET', '/api/system/version')).toMatchObject({ notes: expect.stringContaining('the notes the installer copied') })
    // No installed copy: the release directory's own file is what the page shows, never an older release's.
    rmSync(join(prefix, 'CHANGELOG.md'))
    writeFileSync(join(root, 'CHANGELOG.md'), '# boardlab 0.2.0\n\n- the notes the tarball carried\n')
    const bare = new BoardLab({ db: openDatabase(join(dir, 'notes-bare.sqlite')), modules: [system({ root })] })
    expect(await call(bare, 'GET', '/api/system/version')).toMatchObject({ notes: expect.stringContaining('the notes the tarball carried') })
  })

  it('reports the handover that put this release in service, and nothing for a boardd with no supervisor', async () => {
    const root = installed('0.2.0', 'aaa1111', 'https://example.test/boardlab/')
    // The supervisor writes serving.json into boardd's state directory, not the install prefix: the test puts it where
    // the real handover does, so a module reading the wrong directory fails here (it did: the update never saw one).
    const state = join(dir, 'state'); mkdirSync(state, { recursive: true })
    const lab = () => new BoardLab({ db: openDatabase(join(dir, 'h.sqlite')), modules: [system({ root, stateDir: state })] })
    // No serving.json: a boardd started by hand has no supervisor and no handover to report.
    expect(await call(lab(), 'GET', '/api/system/version')).toMatchObject({ handover: { serving: null, handoff: null, stable: false } })
    // Another release's worker is still the one handed connections: not this one, so nothing is called complete.
    writeFileSync(join(state, 'serving.json'), JSON.stringify({ version: '0.1.0', revision: 'bbb2222', pid: 1, handoff: null }))
    expect(await call(lab(), 'GET', '/api/system/version')).toMatchObject({ handover: { serving: { revision: 'bbb2222' }, handoff: null, stable: false } })
    // This release serves and the handover marked the commit point: the moment a caller's next command reaches it.
    const handoff = '2026-11-11T00:00:00.000Z'
    writeFileSync(join(state, 'serving.json'), JSON.stringify({ version: '0.2.0', revision: 'aaa1111', pid: 2, handoff }))
    expect(await call(lab(), 'GET', '/api/system/version')).toMatchObject({ handover: { serving: { version: '0.2.0', revision: 'aaa1111' }, handoff, stable: true } })
    // And the prefix's own copy is not read: a stale one written beside an install (the old mistake) changes nothing.
    const prefix = dirname(dirname(root))
    writeFileSync(join(prefix, 'serving.json'), JSON.stringify({ version: '0.9.0', revision: 'ccc3333', pid: 3, handoff: null }))
    expect(await call(lab(), 'GET', '/api/system/version')).toMatchObject({ handover: { serving: { version: '0.2.0', revision: 'aaa1111' }, stable: true } })
  })

  it('says when a newer release is out, asking the release source at most once per ttl unless asked to check', async () => {
    let latest = { version: '0.2.0', revision: 'aaa1111' }, asked = 0
    const fetch = async (url: string) => { asked++; expect(url).toBe('https://example.test/boardlab/release.json'); return JSON.stringify(latest) }
    let now = Date.parse('2026-11-11T00:00:00Z')
    const lab = new BoardLab({ db: openDatabase(join(dir, 'b.sqlite')), now: () => now, modules: [system({ root: installed('0.2.0', 'aaa1111', 'https://example.test/boardlab/'), ttlMs: 3600_000, fetch })] })
    const api = (path: string) => call(lab, 'GET', path)
    expect(await api('/api/system/version')).toMatchObject({ version: '0.2.0', revision: 'aaa1111', newer: false, latest: { revision: 'aaa1111' } })
    latest = { version: '0.3.0', revision: 'bbb2222' }
    expect(await api('/api/system/version')).toMatchObject({ newer: false })            // cached
    expect(asked).toBe(1)
    expect(await api('/api/system/version?check=1')).toMatchObject({ newer: true, latest: { version: '0.3.0' } })
    now += 2 * 3600_000
    latest = { version: '0.3.1', revision: 'ccc3333' }
    expect(await api('/api/system/version')).toMatchObject({ newer: true, latest: { version: '0.3.1' } })   // the ttl ran out
    expect(asked).toBe(3)
  })

  it('says a source that is a path on this machine has no release to ask, instead of failing to parse its URL', async () => {
    // A boardlab installed from a directory here (`sh install.sh --from /tmp/rc29/...`) keeps that path as its source.
    // Asking it for `<path>/release.json` with `fetch` throws `Failed to parse URL`, which the page showed as the check
    // failing on every load. It is not a failure to retry: the source cannot answer, so it says so in words.
    const fetch = vi.fn(async () => { throw new Error('must not be asked') })
    const lab = new BoardLab({ db: openDatabase(join(dir, 'b2.sqlite')), modules: [system({ root: installed('0.2.0', 'aaa1111', '/tmp/rc29/boardlab-0.2.0.tar.gz'), fetch })] })
    const version = await call(lab, 'GET', '/api/system/version?check=1') as { latest: unknown, error: string, newer: boolean }
    expect(fetch).not.toHaveBeenCalled()
    expect(version.latest).toBeNull()
    expect(version.newer).toBe(false)
    expect(version.error).toMatch(/本机路径/)
    expect(version.error).toMatch(/设置 → 更新/)
    // Setting a source that is a path is refused in words, and the kept source is untouched.
    await expect(call(lab, 'POST', '/api/system/source', { source: 'https://x.test/a; rm -rf /' })).rejects.toThrow(/来源不认识/)
  })

  it('asks a project API for release.json on its branch, with the kept token', async () => {
    const asked: Array<[string, Record<string, string> | undefined]> = []
    const root = installed('0.2.0', 'aaa1111', 'https://git.example.test/api/v4/projects/7#release')
    writeFileSync(join(dir, 'opt/boardlab/release-token'), 'glpat-x\n')
    const fetch = async (url: string, headers?: Record<string, string>) => { asked.push([url, headers]); return JSON.stringify({ version: '0.3.0', revision: 'bbb2222' }) }
    const lab = new BoardLab({ db: openDatabase(join(dir, 'b.sqlite')), modules: [system({ root, fetch })] })
    expect(await call(lab, 'GET', '/api/system/version?check=1')).toMatchObject({ newer: true, latest: { version: '0.3.0' } })
    expect(asked).toEqual([['https://git.example.test/api/v4/projects/7/repository/files/release.json/raw?ref=release', { 'PRIVATE-TOKEN': 'glpat-x' }]])
  })

  it('switches the release source: checks it first, keeps it and its token readable only by the owner, masks the token', async () => {
    const asked: Array<[string, Record<string, string> | undefined]> = []
    const root = installed('0.2.0', 'aaa1111', 'https://example.test/boardlab/')
    const prefix = join(dir, 'opt/boardlab')
    const fetch = async (url: string, headers?: Record<string, string>) => {
      asked.push([url, headers])
      if (url.includes('missing')) throw new Error(`${url}：404`)
      return JSON.stringify({ version: '0.4.0', revision: 'ddd4444' })
    }
    const lab = new BoardLab({ db: openDatabase(join(dir, 'b.sqlite')), modules: [system({ root, fetch })] })
    expect(await call(lab, 'GET', '/api/system/source')).toEqual({ source: 'https://example.test/boardlab/', token: null })
    const api = 'https://git.example.test/api/v4/projects/9#stable'
    // check: only what is there, nothing kept.
    expect(await call(lab, 'POST', '/api/system/source', { source: api, token: 'glpat-secret1234', check: true })).toMatchObject({ version: '0.4.0', revision: 'ddd4444' })
    expect(asked.at(-1)).toEqual(['https://git.example.test/api/v4/projects/9/repository/files/release.json/raw?ref=stable', { 'PRIVATE-TOKEN': 'glpat-secret1234' }])
    expect(readFileSync(join(prefix, 'release-source'), 'utf8')).toBe('https://example.test/boardlab/')
    expect(existsSync(join(prefix, 'release-token'))).toBe(false)
    // save.
    expect(await call(lab, 'POST', '/api/system/source', { source: api, token: 'glpat-secret1234' })).toMatchObject({ source: api, version: '0.4.0' })
    expect(readFileSync(join(prefix, 'release-source'), 'utf8').trim()).toBe(api)
    expect(readFileSync(join(prefix, 'release-token'), 'utf8').trim()).toBe('glpat-secret1234')
    expect(statSync(join(prefix, 'release-token')).mode & 0o777).toBe(0o600)
    expect(statSync(join(prefix, 'release-source')).mode & 0o777).toBe(0o600)
    const shown = await call(lab, 'GET', '/api/system/source') as { source: string, token: string }
    expect(shown).toEqual({ source: api, token: '••••1234' })
    expect(await call(lab, 'GET', '/api/system/version')).toMatchObject({ source: api, newer: true, latest: { version: '0.4.0' } })
    // No token given: the kept one is used and kept; an empty one removes it.
    await call(lab, 'POST', '/api/system/source', { source: 'https://git.example.test/api/v4/projects/9#release' })
    expect(asked.at(-1)?.[1]).toEqual({ 'PRIVATE-TOKEN': 'glpat-secret1234' })
    await call(lab, 'POST', '/api/system/source', { source: 'git@git.example.test:lab/boardlab.git#release', token: '' })
    expect(existsSync(join(prefix, 'release-token'))).toBe(false)
    expect(asked.at(-1)?.[0]).toBe('git@git.example.test:lab/boardlab.git#release')
    // A source with nothing there, or not a source at all, changes nothing.
    await expect(call(lab, 'POST', '/api/system/source', { source: 'https://example.test/missing/' })).rejects.toThrow(/拿不到 release.json/)
    await expect(call(lab, 'POST', '/api/system/source', { source: 'https://x.test/a; rm -rf /' })).rejects.toThrow(/来源不认识/)
    expect(readFileSync(join(prefix, 'release-source'), 'utf8').trim()).toBe('git@git.example.test:lab/boardlab.git#release')
  })

  it('takes the source forms install.sh takes, and nothing a shell could read more into', () => {
    for (const good of ['https://example.test/boardlab/', 'http://10.0.0.5:8080/rel', 'git@git.example.test:lab/boardlab.git#release',
      'ssh://git@git.example.test:2222/lab/boardlab.git#v1', 'https://git.example.test/lab/boardlab.git#release',
      'https://git.example.test/api/v4/projects/42#release', 'https://git.example.test/api/v4/projects/lab%2Fboardlab#main'])
      expect(sourcePattern.test(good), good).toBe(true)
    for (const bad of ['', 'ftp://x.test/a', 'https://x.test/a b', 'https://x.test/$(id)', 'git@x.test:a.git#b;id', 'https://x.test/`id`', '-oProxyCommand=id', 'file:///etc', 'https://x.test/a\nb'])
      expect(sourcePattern.test(bad), bad).toBe(false)
  })

  it('has nothing to check when run from source, and says so when asked to update', async () => {
    const lab = new BoardLab({ db: openDatabase(join(dir, 'b.sqlite')), modules: [system({ root: null })] })
    expect(await call(lab, 'GET', '/api/system/version')).toMatchObject({ version: 'dev', source: null, newer: false })
    await expect(call(lab, 'POST', '/api/system/update', {})).rejects.toThrow(/不是用 install.sh 装的/)
    await expect(call(lab, 'POST', '/api/system/source', { source: 'https://example.test/boardlab/' })).rejects.toThrow(/不是用 install.sh 装的/)
  })
})

describe('reading the release source', () => {
  // The check reads a release source with `node:http`, not the built-in `fetch`: on the riscv64 Node of the X60 every
  // `fetch` of the source failed as `Response does not match the HTTP/1.1 protocol (Invalid header value char)` on an
  // ordinary answer (feedback #102), while the plain client read the same bytes. Whether this machine's `fetch` refuses
  // the same answer depends on its build, so the defect is put where it was: `fetch` fails as it does there, and the
  // update check still reads the source. (A check gone back to `fetch` reports that failure as the version's `error`.)
  const answer = '{"version":"1.0.0","revision":"abc1234"}\n'
  const broken = Object.assign(new TypeError('fetch failed'), { cause: new Error('Response does not match the HTTP/1.1 protocol (Invalid header value char)') })

  it('checks a source through node:http even when the built-in fetch fails on the answer, with the headers it is given', async () => {
    let seen = ''
    const server = createHttpServer((request, reply) => {
      seen = `${request.method} ${request.url} ${String(request.headers['private-token'] ?? '')}`
      reply.end(answer)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    vi.stubGlobal('fetch', vi.fn(async () => { throw broken }))
    try {
      const port = (server.address() as { port: number }).port
      // The source a project API is read from, with its token: the very path the check asks for.
      expect(JSON.parse(await readUrl(`http://127.0.0.1:${port}/api/v4/projects/7/repository/files/release.json/raw?ref=release`, { 'PRIVATE-TOKEN': 'glpat-x' }))).toEqual({ version: '1.0.0', revision: 'abc1234' })
      expect(seen).toBe('GET /api/v4/projects/7/repository/files/release.json/raw?ref=release glpat-x')
      // And through the module: a directory source answering with a newer release is seen as one, not as an error.
      const root = installed('0.9.0', 'old1234', `http://127.0.0.1:${port}/boardlab/`)
      const lab = new BoardLab({ db: openDatabase(join(dir, 'fresh.sqlite')), modules: [system({ root })] })
      expect(await call(lab, 'GET', '/api/system/version?check=1')).toMatchObject({ newer: true, latest: { version: '1.0.0', revision: 'abc1234' }, error: null })
      expect(seen).toBe('GET /boardlab/release.json ')
    } finally {
      vi.unstubAllGlobals()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('says the status of an answer that is not the file, follows a redirect, and gives up on one that never comes', async () => {
    const missing = createHttpServer((request, answer) => { answer.statusCode = 404; answer.end() })
    await new Promise<void>(resolve => missing.listen(0, '127.0.0.1', resolve))
    try {
      const url = `http://127.0.0.1:${(missing.address() as { port: number }).port}/release.json`
      await expect(readUrl(url)).rejects.toThrow(/404/)
    } finally { await new Promise<void>(resolve => missing.close(() => resolve())) }
    // A release directory answers `…/boardlab` with `…/boardlab/`, as it did through `fetch`.
    const redirects = createHttpServer((request, reply) => {
      if (request.url === '/boardlab/release.json') return void reply.end(answer)
      reply.writeHead(301, { Location: '/boardlab/' }); reply.end()
    })
    await new Promise<void>(resolve => redirects.listen(0, '127.0.0.1', resolve))
    try {
      const url = `http://127.0.0.1:${(redirects.address() as { port: number }).port}/boardlab`
      expect(JSON.parse(await readUrl(`${url}/release.json`))).toEqual({ version: '1.0.0', revision: 'abc1234' })
    } finally { await new Promise<void>(resolve => redirects.close(() => resolve())) }
    const silent = createHttpServer(() => {})   // accepts, answers nothing
    await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve))
    try {
      const url = `http://127.0.0.1:${(silent.address() as { port: number }).port}/release.json`
      await expect(readUrl(url, {}, 100)).rejects.toThrow(/超时/)
    } finally { silent.closeAllConnections(); await new Promise<void>(resolve => silent.close(() => resolve())) }
  })
})
