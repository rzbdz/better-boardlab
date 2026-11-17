/**
 * SDK work through boardd: `boards sdk …` runs `bsp sdk …` here, where the bsp CLI and its site live, so the machines
 * people and agents work on need nothing but `boards`. bsp drives the build servers over ssh as the site says; boardd
 * only runs it and streams its output back. Each holder has their own bsp configuration directory, so the SDK lease
 * tokens bsp remembers are theirs alone.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type SdkStream = 'stdout' | 'stderr'
/** sdk and catalog run `bsp sdk|catalog …`; raw runs any `bsp …` command. */
export type SdkGroup = 'sdk' | 'catalog' | 'raw'
/**
 * Where a lab's board hosts are and how to reach them, for a bsp command that talks to them (`raw`). It is the same
 * reach `driver.ts` gives every other bsp call: a host registry and its token, or one bspd directly. `null` when no lab
 * was named: `sdk` and `catalog` work on build servers and the registry, and need none.
 */
export interface SdkReach {
  /** A bsp registry (`http://…`) or one bspd reached directly (`bspd+http://…`, only on a board host). */
  url: string
  /** The hosts' API token, when they ask for one. */
  token: string
}
export interface SdkRunner {
  /** Run `bsp [--json] <group> <args>` for `holder` (group sdk, or catalog for the registry's SDK catalog); resolves with its exit code. */
  run(args: string[], options: { holder: string, json: boolean, group?: SdkGroup, onOutput: (stream: SdkStream, text: string) => void, signal?: AbortSignal, reach?: SdkReach | null }): Promise<number>
}

/** The `bsp sdk` actions boardd runs; everything else bsp has stays on this machine. */
export const SDK_ACTIONS = new Set(['list', 'show', 'status', 'plan', 'acquire', 'release', 'build', 'jobs', 'job', 'exec', 'get', 'put'])
/** The `bsp catalog` actions boardd runs (`boardlab registry sdk`); export writes on this machine and is left out. */
/** What the raw passthrough refuses: commands that change boardd's own machine rather than the lab. */
export const RAW_REFUSED = new Set(['remote', 'install'])
export const CATALOG_ACTIONS = new Set(['list', 'get', 'put', 'recipe', 'rm', 'history', 'rollback', 'import', 'status', 'refresh'])

/** A file's text, or null when it is not there yet. */
function readFile(path: string): string | null {
  try { return readFileSync(path, 'utf8') } catch { return null }
}

/** The address a reach is: a bspd reached directly, or a registry (whose hosts bsp then asks for). */
function reachAddress(reach: SdkReach): string {
  return reach.url.startsWith('bspd+') ? reach.url.slice('bspd+'.length) : reach.url
}

/** Whether the command names its own host (`-r`, `--remote`, `--url`), which the reach must not override. */
function hasRouting(args: string[]): boolean {
  return args.some(arg => arg === '-r' || arg === '--url' || arg === '--remote'
    || arg.startsWith('--url=') || arg.startsWith('--remote=') || (arg.startsWith('-r') && arg.length > 2))
}

export function bspSdk(options: { bin?: string, stateDir: string }): SdkRunner {
  const bin = options.bin ?? process.env.BOARDS_BSP ?? 'boardctrl'
  const site = join(options.stateDir, 'bsp', 'site')
  return {
    run: (args, { holder, json, group = 'sdk', onOutput, signal, reach = null }) => new Promise(resolve => {
      const dir = join(options.stateDir, 'bsp-holders', createHash('sha256').update(holder).digest('hex').slice(0, 16))
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const config = join(dir, 'remotes.json')
      // A command that talks to board hosts reaches them the way boardd does: the lab's own `url` and token are what
      // `driver.ts` gives every bsp call, so a host-side command (`gpio list`, a site plugin's) answers instead of
      // refusing for want of a token. The token goes in the environment (`$BSP_TOKEN` is bsp's own spelling) and the
      // address as `--url`, which bsp's selection puts first; a command that names its own host (`-r`, `--url`) keeps
      // it. `sdk` and `catalog` work on build servers and the registry and are left as they are.
      const routed = reach && !hasRouting(args)
      // A registry is also what bsp reads for the hosts it lists; a lab reached directly needs no entry. Written only
      // when it changes: this is the holder's own directory, and it keeps its leases beside this file.
      const registry = reach && !reach.url.startsWith('bspd+') ? JSON.stringify({ registry: reach.url }) : null
      if (registry && readFile(config) !== registry) writeFileSync(config, registry, { mode: 0o600 })
      const child = spawn(bin, [...(json ? ['--json'] : []), ...(group === 'raw' ? [] : [group]), ...(routed ? ['--url', reachAddress(reach!)] : []), ...args], {
        // BSP_CONFIG names the holder's own configuration directory: bsp keeps lease tokens next to it. Leases taken
        // through the raw passthrough are `bsp:<holder>`, which boardd sees as someone using the board in bsp (its own
        // leases are boardlab:<holder>).
        // BSP_SITE: the site boardd keeps and ships to its board hosts (SDKs, build servers), so SDK commands see the same.
        env: { ...process.env, ...(existsSync(site) ? { BSP_SITE: site } : {}), BSP_CONFIG: config,
          ...(reach?.token ? { BSP_TOKEN: reach.token } : {}),
          BSP_HOLDER: `${group === 'raw' ? 'bsp' : 'boardlab'}:${holder}`, PYTHONUNBUFFERED: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const stop = () => child.kill('SIGTERM')
      signal?.addEventListener('abort', stop, { once: true })
      child.stdout.setEncoding('utf8').on('data', text => onOutput('stdout', text))
      child.stderr.setEncoding('utf8').on('data', text => onOutput('stderr', text))
      child.on('error', error => { onOutput('stderr', `bsp 没能运行：${error.message}\n`); resolve(127) })
      child.on('close', code => { signal?.removeEventListener('abort', stop); resolve(code ?? 1) })
    }),
  }
}
