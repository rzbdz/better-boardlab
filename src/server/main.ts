/** How often boardd lists its labs' boards again, which also refreshes whether their consoles are up. */
const LAB_SYNC_MS = 60_000

/** `boardlab serve`: wire the real Home Assistant, serial-mux, USB adapters and remote labs into a BoardLab. */
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_PORT, socketPathFor } from '../shared/client.ts'
import { openDatabase } from '../core/db.ts'
import { BoardLab } from '../core/lab.ts'
import { bmc } from '../modules/bmc/index.ts'
import { bsp } from '../modules/bsp/index.ts'
import { firefly } from '../modules/firefly/index.ts'
import { homeAssistant as haClient } from '../modules/home-assistant/client.ts'
import { homeAssistant } from '../modules/home-assistant/index.ts'
import { sshShell } from '../modules/jump-host/shell.ts'
import { fastbootTool, listSerialAdapters, listUsb, scriptRunner } from '../modules/local/hardware.ts'
import { local } from '../modules/local/index.ts'
import { scriptSlots } from '../modules/script-slots/index.ts'
import { SerialMux, startAlias, stopAlias, stopAll } from '../modules/serial-mux/client.ts'
import { serve } from './http.ts'

export async function startBoardd(options: { stateDir: string, port?: number, hosts?: string[], origins?: string[], uiDir?: string | null, firmwareDir?: string, bspBin?: string, cli?: string }) {
  const db = openDatabase(join(options.stateDir, 'boards.sqlite'))
  const mux = new SerialMux()
  const sshDir = join(options.stateDir, 'ssh')
  mkdirSync(sshDir, { recursive: true, mode: 0o700 })
  const shell = sshShell(sshDir)
  const lab = new BoardLab({
    db, firmwareDir: options.firmwareDir, filesDir: join(options.stateDir, 'files'),
    modules: [
      local({
        mux: { open: (alias, token) => mux.open(alias, { token }), gate: (alias, gate) => mux.gate(alias, gate), online: alias => mux.daemons().some(daemon => daemon.alias === alias && !!daemon.device), stopAll: () => stopAll(mux), start: (adapter, alias) => startAlias(mux, adapter, alias), stop: alias => stopAlias(mux, alias) },
        hardware: { usb: () => listUsb(), serialAdapters: () => listSerialAdapters(), fastboot: fastbootTool },
      }),
      homeAssistant({ client: haClient }),
      scriptSlots({ runner: scriptRunner }),
      bmc({ shell, instances: ['bs01dcma'] }),
      firefly({ shell, instances: ['tq'] }),
      bsp({ bin: options.bspBin, stateDir: options.stateDir }),
    ],
  })
  lab.start({ syncMs: LAB_SYNC_MS })
  const port = options.port ?? DEFAULT_PORT
  const uiDir = options.uiDir === undefined ? null : options.uiDir
  const server = await serve(lab, { port, hosts: options.hosts, origins: options.origins, cli: options.cli, stateDir: options.stateDir, socketPath: socketPathFor(options.stateDir), uiDir: uiDir && existsSync(uiDir) ? uiDir : null })
  return {
    lab, port, hosts: ['127.0.0.1', ...(options.hosts ?? [])],
    async close() { lab.stop(); await server.close(); db.close() },
  }
}
