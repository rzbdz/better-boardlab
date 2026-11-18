/**
 * End to end: a board whose debug path comes from a **site plugin**, through boardd to the page's API.
 *
 * This is the shape the EC port relies on: a site's `modules/<name>/module.py` registers a `debug` provider, a DUT
 * record binds it, and boardlab then asks the host what that path offers and drives it — without boardlab or core
 * knowing the plugin's name, its protocol, or that a plugin exists at all.
 *
 * Everything is the real thing: a real `boardctrld` with a plugin, the host's real session service (a fake
 * `systemd-run`/`systemctl` pair on PATH, as a session is a transient unit), the real boardd, and the built CLI. The
 * plugin is deliberately a plain fake with made-up names (`fake-sd`, `regs`, `halt`): if the chain only worked for a
 * provider called `ec-swd`, that would be a leak, and this test is what shows it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(__dirname, '..')
const BSP = join(ROOT, 'externals/bsp')
const CLI = join(ROOT, 'dist/cli.js')
const PYTHON = process.env.BOARDLAB_E2E_PYTHON ?? '/root/workspace/bspvenv/bin/python'
/** One holder throughout the test: the CLI takes the lock, and a request to boardd acts as the same holder. */
const HOLDER = 'agent:e2e-plugin'
const BOARD = 'plug-host-plug-board'

function usable(): string | null {
  if (!existsSync(CLI)) return `the CLI is not built (${CLI}): run pnpm run build`
  if (!existsSync(join(BSP, 'src/bsp/server/__main__.py'))) return `bsp's sources are not here (${BSP})`
  if (!existsSync(PYTHON)) return `no python for bsp's server (${PYTHON}); set BOARDLAB_E2E_PYTHON`
  const probe = spawnSync(PYTHON, ['-c', 'import fastapi, uvicorn, yaml'], { encoding: 'utf8' })
  if (probe.status !== 0) return `${PYTHON} has no fastapi/uvicorn: ${(probe.stderr || '').trim().split('\n').pop()}`
  return null
}

const why = usable()
if (why) console.warn(`e2e (plugin) skipped: ${why}`)

/**
 * A site plugin doing what EC's does: it registers a `debug` provider, serves the session through the host's session
 * service, and answers the actions it declares. Its names are its own, and so is the state it reports.
 */
const PLUGIN = `
from bsp.dut.debug import DebugProvider

class FakeSd(DebugProvider):
    provider_name = "fake-sd"
    kinds = ("halt", "run", "regs")

    def __init__(self, spec, config, services=None):
        super().__init__(spec, config, services)
        self.spec, self.config = spec, config
        self.halted = False

    def start(self, lease=None):
        self.sessions.start(self.spec.id, "debug", self.provider_name, ["fake-sd-server"], lease=lease,
                            endpoint="127.0.0.1:3999")
        return {"dut": self.spec.id, "endpoint": "127.0.0.1:3999"}

    def stop(self):
        return self.sessions.stop(self.spec.id, "debug")

    def action(self, name, args=None):
        # The names a page renders come from here, not from boardlab: nothing further up knows them.
        self.halted = name in ("halt", "step")
        return {"halted": self.halted, "idcode": "0x12345678"}

    def shelf(self):
        return {"provider": self.provider_name, "kinds": list(self.kinds)}

    def info(self):
        return {"provider": self.provider_name, "kinds": list(self.kinds), "available": True}

    def state(self):
        s = self.sessions.get(self.spec.id, "debug")
        return {"halted": self.halted, **({"endpoint": s.endpoint} if s else {})}

def setup(ctx, api, config):
    api.provider("debug", "fake-sd", lambda c, s, sv: FakeSd(s, config, sv),
                 title="Fake serial debug", about="a debug path a site brought, not boardlab")
`

/** `systemd-run` and `systemctl` enough for the session service: a unit is up while a sentinel file is there. */
function fakeSystemd(dir: string): string {
  const bin = join(dir, 'bin')
  const units = join(dir, 'units')
  mkdirSync(bin, { recursive: true })
  mkdirSync(units, { recursive: true })
  writeFileSync(join(bin, 'systemd-run'), `#!/bin/sh
for arg in "$@"; do case "$arg" in --unit=*) unit=\${arg#--unit=} ;; esac; done
[ -n "$unit" ] || exit 1
mkdir -p "${units}"
: > "${units}/$unit"
exit 0
`)
  writeFileSync(join(bin, 'systemctl'), `#!/bin/sh
cmd=$1
unit=""
for arg in "$@"; do case "$arg" in boardctrl-session-*|boardctrl-console-*) unit=$arg ;; esac; done
[ -n "$unit" ] || unit=$2
case "$cmd" in
  stop) rm -f "${units}/$unit"; exit 0 ;;
  is-active) [ -f "${units}/$unit" ] && { echo active; exit 0; }; echo inactive; exit 3 ;;
esac
exit 0
`)
  chmodSync(join(bin, 'systemd-run'), 0o755)
  chmodSync(join(bin, 'systemctl'), 0o755)
  return bin
}

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as { port: number }
  await new Promise<void>(done => server.close(() => done()))
  return port
}

describe.skipIf(why)('end to end: a site plugin\'s debug path, through boardd to the page\'s API', () => {
  let dir: string
  let host: { url: string, token: string, process: ChildProcess } | null = null
  let boardd: { url: string, process: ChildProcess } | null = null

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'boardlab-plugin-'))
    const bin = fakeSystemd(dir)
    const site = join(dir, 'site')
    mkdirSync(join(site, 'hosts'), { recursive: true })
    mkdirSync(join(site, 'duts'), { recursive: true })
    mkdirSync(join(site, 'modules', 'fake'), { recursive: true })
    spawnSync('cp', ['-a', join(BSP, 'examples/site/boards'), join(BSP, 'examples/site/socs'), site])
    writeFileSync(join(site, 'bsp.yaml'), 'packs: []\n')
    writeFileSync(join(site, 'modules', 'fake', 'module.py'), PLUGIN)

    const port = await freePort()
    const token = 'plugin-token'
    host = { url: `http://127.0.0.1:${port}`, token, process: null as unknown as ChildProcess }
    writeFileSync(join(site, 'hosts', 'plug.yaml'), [
      'host:', '  id: plug-host', '  description: plugin host (end to end)',
      'server:', `  bind: 127.0.0.1`, `  port: ${port}`, `  state_dir: ${join(dir, 'var')}`, `  auth_token: ${token}`,
      'modules:', '  gpio:', '    board: example-40pin', '    backend: mock', '    pinmux: false',
      '  sdk: {}', '  dut: {}',
      'plugins: [fake]', '',
    ].join('\n'))
    // The board, bound to the plugin's provider — the same way the EC's record binds `ec-swd`.
    writeFileSync(join(site, 'duts', 'plug-board.yaml'), [
      'id: plug-board', 'host: plug-host', 'board: board-x', 'soc: soc-b',
      'description: a board debugged by a site plugin',
      'console: {alias: plug-board}',
      'services:', '  debug: {provider: fake-sd}',
      'control:', '  backend: human', '  fdl: {strategy: strapped}',
      'sdks: []', '',
    ].join('\n'))
    const child = spawn(PYTHON, ['-m', 'bsp.server', '-c', join(site, 'hosts', 'plug.yaml')], {
      cwd: BSP, env: { ...process.env, BSP_SITE: site, PYTHONPATH: join(BSP, 'src'), PATH: `${bin}:${process.env.PATH}` },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    host.process = child
    let seen = ''
    const read = (chunk: Buffer) => { seen += chunk.toString() }
    child.stdout!.on('data', read)
    child.stderr!.on('data', read)
    for (let at = 0; ; at++) {
      try { if ((await fetch(`${host.url}/api/v1/status`)).ok) break } catch {}
      if (at > 120) throw new Error(`the plugin host did not start: ${seen.slice(-800)}`)
      await new Promise(done => setTimeout(done, 250))
    }
    // A plugin that failed to load is reported, never silently missing: this is the check the EC port depends on.
    const status = await (await fetch(`${host.url}/api/v1/status`, { headers: { 'x-bsp-token': token } })).json() as {
      result?: { plugins?: { loaded?: Record<string, unknown>, errors?: Record<string, string> }, providers?: Record<string, { names?: string[] }> }
    }
    const plugins = status.result?.plugins
    expect(plugins?.errors ?? {}).toEqual({})
    expect(Object.keys(plugins?.loaded ?? {})).toContain('fake')
    expect(status.result?.providers?.debug?.names ?? []).toContain('fake-sd')

    // boardd knows this one lab, added and set up through its API, as the page's settings do.
    const boarddPort = await freePort()
    const stateDir = join(dir, 'boardd')
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(join(stateDir, 'boardd.json'), JSON.stringify({ modules: { bsp: {} } }, null, 2))
    const boarddChild = spawn(process.execPath, ['--no-warnings', CLI, 'serve', '--port', String(boarddPort), '--state-dir', stateDir, '--no-ui'], {
      cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    })
    const served = { url: `http://127.0.0.1:${boarddPort}`, process: boarddChild }
    boardd = served
    let boarddSeen = ''
    boarddChild.stdout!.on('data', (chunk: Buffer) => { boarddSeen += chunk.toString() })
    boarddChild.stderr!.on('data', (chunk: Buffer) => { boarddSeen += chunk.toString() })
    for (let at = 0; ; at++) {
      try { if ((await fetch(`${served.url}/api/version`)).ok) break } catch {}
      if (at > 120) throw new Error(`boardd did not start: ${boarddSeen.slice(-600)}`)
      await new Promise(done => setTimeout(done, 250))
    }
    const call = async (path: string, body: Record<string, unknown>) => {
      const response = await fetch(`${served.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const text = await response.text()
      if (!response.ok) throw new Error(`${path} answered ${response.status}: ${text.slice(0, 300)}`)
      return JSON.parse(text) as Record<string, unknown>
    }
    await call('/api/labs/add', { id: 'plug-host', kind: 'bsp' })
    await call('/api/labs', { id: 'plug-host', enabled: true, url: `bspd+${host.url}`, password: token })
    const tested = await call('/api/labs/test', { id: 'plug-host' }) as { verifyOk?: boolean, verifyMessage?: string }
    expect(tested.verifyOk, tested.verifyMessage).toBe(true)
  }, 240_000)

  afterAll(async () => {
    boardd?.process.kill('SIGTERM')
    host?.process.kill('SIGTERM')
    await new Promise(done => setTimeout(done, 500))
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  /**
   * A request to boardd as `holder`. A CLI sends its holder and proves a lock with the token it kept; an HTTP caller
   * does the same with `x-boards-holder` and the lock's token, so the two can be the same holder throughout.
   */
  const request = async (path: string, body: Record<string, unknown>, holder = HOLDER, token?: string) => {
    const response = await fetch(`${boardd!.url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-boards-holder': holder },
      body: JSON.stringify(token ? { ...body, token } : body),
    })
    return { response, text: await response.text() }
  }
  const post = async (body: Record<string, unknown>, token?: string) => {
    const { response, text } = await request('/api/debug', body, HOLDER, token)
    expect(response.ok, text).toBe(true)
    return (JSON.parse(text) as { debug: unknown }).debug as Record<string, unknown>
  }

  /** The built CLI, acting as the same holder the page's requests do. */
  const cli = (args: string[]) => spawnSync(process.execPath, ['--no-warnings', CLI, ...args], {
    cwd: ROOT, encoding: 'utf8', timeout: 120_000,
    env: { ...process.env, BOARDS_REMOTE: boardd!.url, BOARDS_HOLDER: HOLDER, CLAUDECODE: '', AI_AGENT: '', NODE_NO_WARNINGS: '1' },
  })

  /** Take the board's lock as the CLI does and hand back the token it keeps, which the requests above then prove. */
  const lock = (): string => {
    const taken = cli(['lock', BOARD, '--for', 'end to end', '--json'])
    expect(taken.status, taken.stderr).toBe(0)
    return (JSON.parse(taken.stdout) as { token: string }).token
  }

  it('reports the plugin\'s path with the words the plugin chose, and drives it under the lock', async () => {
    // The path is read before any lock: knowing what a board offers changes nothing on it.
    const path = await post({ board: BOARD, action: 'path' })
    expect(path.provider).toBe('fake-sd')
    // Boardlab shows the provider's own words, never its registered name: this is what a page renders.
    expect(path.title).toBe('Fake serial debug')
    expect(path.about).toBe('a debug path a site brought, not boardlab')
    expect(path.kinds).toEqual(['halt', 'run', 'regs'])
    expect(path.running).toBe(false)

    const token = lock()
    const started = await post({ board: BOARD, action: 'start' }, token)
    expect(started.running).toBe(true)
    expect(started.endpoint).toBe('127.0.0.1:3999')

    // An action's data is what the provider returned; boardlab adds a sentence, not a vocabulary.
    const ran = await post({ board: BOARD, action: 'halt' }, token) as { data?: Array<{ label: string, value: string }> }
    expect(ran.data).toContainEqual({ label: 'halted', value: 'true' })

    const stopped = await post({ board: BOARD, action: 'stop' }, token) as { message?: string }
    expect(String(stopped.message)).toMatch(/停止/)
    expect((await post({ board: BOARD, action: 'path' })).running).toBe(false)
    expect(cli(['unlock', BOARD]).status).toBe(0)
  })

  it('says so plainly for an action the path does not offer', async () => {
    const token = lock()
    const { response, text } = await request('/api/debug', { board: BOARD, action: 'flash' }, HOLDER, token)
    expect(response.ok).toBe(false)
    // The provider's own list of what it has, not a list boardlab keeps.
    expect(text).toMatch(/halt, run, regs/)
    expect(cli(['unlock', BOARD]).status).toBe(0)
  })

  it('registers a board a scan cannot see, by hand, and drives its debug path', async () => {
    // The board the EC is: no USB, no cabled console, only a debug path on header pins. This is the form's request.
    const made = await (async () => {
      const methods = await (await fetch(`${boardd!.url}/api/labs/discover/methods?id=plug-host`, { headers: { 'x-boards-holder': HOLDER } })).json() as
        Array<{ id: string, compose?: boolean, fields: Array<{ id: string }> }>
      const manual = methods.find(method => method.compose)
      expect(manual, JSON.stringify(methods)).toBeTruthy()
      // It asks what the person knows and bsp needs: the host, a name, the roles, and optionally SoC/model/console/USB/reset.
      expect(manual!.fields.map(field => field.id)).toEqual(['host', 'name', 'services', 'soc', 'board', 'console_alias', 'usb', 'reset_pin'])
      const { response, text } = await request('/api/labs/compose', { id: 'plug-host', method: manual!.id,
        values: { host: 'plug-host', name: 'by-hand', services: JSON.stringify({ debug: { provider: 'fake-sd' }, console: { provider: 'none' }, download: { provider: 'none' } }) } }, HOLDER)
      expect(response.ok, text).toBe(true)
      return JSON.parse(text) as { name: string, message: string }
    })()
    expect(made.name).toBe('by-hand')
    // It is a board like any other now: listed, and its debug path is the plugin provider's own.
    const listed = cli(['list'])
    expect(listed.status, listed.stderr).toBe(0)
    expect(listed.stdout).toContain('plug-host-by-hand')
    const path = cli(['debug', 'plug-host-by-hand'])
    expect(path.status, path.stderr).toBe(0)
    expect(path.stdout).toContain('Fake serial debug')
    expect(path.stdout).toContain('halt, run, regs')
  })

  it('drives the whole chain from the CLI: the board is listed and its debug path is the plugin\'s', () => {
    const list = cli(['list'])
    expect(list.status, list.stderr).toBe(0)
    expect(list.stdout).toContain(BOARD)
    const path = cli(['debug', BOARD])
    expect(path.status, path.stderr).toBe(0)
    expect(path.stdout).toContain('Fake serial debug')
    expect(path.stdout).toContain('halt, run, regs')
    expect(path.stdout).toContain('未启动')
  })
})
