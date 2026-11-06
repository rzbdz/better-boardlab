/** `boardlab serve`: build a BoardLab from boardd's configuration and serve it. */
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_PORT, socketPathFor } from '../shared/client.ts'
import { openDatabase } from '../core/db.ts'
import { BoardLab } from '../core/lab.ts'
import { sshShell, type Shell } from '../modules/jump-host/shell.ts'
import type { Mux } from '../modules/local/index.ts'
import { SerialMux, startAlias, stopAlias, stopAll } from '../modules/serial-mux/client.ts'
import { loadConfig } from './config.ts'
import { serve } from './http.ts'
import { createModules } from './modules.ts'

export interface BoarddOptions {
  stateDir: string
  port?: number
  hosts?: string[]
  origins?: string[]
  /** The UI to serve; null for none (an API-only boardd). */
  uiDir?: string | null
  firmwareDir?: string
  bspBin?: string
  cli?: string
  /** boardd's configuration file (see config.ts). */
  config?: string
  /** Load these modules (with their settings from the configuration) instead of the configuration's list. */
  modules?: string[]
}

/** serial-mux on this machine, as the local module uses it. */
function serialMux(): Mux {
  const mux = new SerialMux()
  return {
    open: (alias, token) => mux.open(alias, { token }), gate: (alias, gate) => mux.gate(alias, gate),
    online: alias => mux.daemons().some(daemon => daemon.alias === alias && !!daemon.device),
    stopAll: () => stopAll(mux), start: (adapter, alias) => startAlias(mux, adapter, alias), stop: alias => stopAlias(mux, alias),
  }
}

export async function startBoardd(options: BoarddOptions) {
  const config = loadConfig(options.stateDir, options.config)
  const selection = options.modules ? Object.fromEntries(options.modules.map(id => [id, config.modules[id] ?? {}])) : config.modules
  let shell: Shell | null = null
  const modules = createModules(selection, {
    stateDir: options.stateDir, bspBin: options.bspBin, scanTiming: config.timing.scan, mux: serialMux,
    shell: () => {
      const sshDir = join(options.stateDir, 'ssh')
      mkdirSync(sshDir, { recursive: true, mode: 0o700 })
      return shell ??= sshShell(sshDir)
    },
  })
  const db = openDatabase(join(options.stateDir, 'boards.sqlite'))
  const lab = new BoardLab({
    db, firmwareDir: options.firmwareDir, filesDir: join(options.stateDir, 'files'),
    bootTiming: config.timing.boot, consoleTiming: config.timing.console, modules,
  })
  lab.start({ syncMs: config.timing.syncMs, reapMs: config.timing.reapMs })
  const port = options.port ?? DEFAULT_PORT
  const uiDir = options.uiDir && existsSync(join(options.uiDir, 'index.html')) ? options.uiDir : null
  const server = await serve(lab, { port, hosts: options.hosts, origins: options.origins, cli: options.cli, stateDir: options.stateDir, socketPath: socketPathFor(options.stateDir), uiDir })
  return {
    lab, port, uiDir, config, hosts: ['127.0.0.1', ...(options.hosts ?? [])],
    async close() { lab.stop(); await server.close(); db.close() },
  }
}
