/** Fakes for the modules that reach boards through a jump host; removable together with them. */
import type { BoardTarget } from 'boardlab-core/core/backend.ts'
import type { Shell } from '../src/modules/jump-host/shell.ts'

/** A board as a backend's relay and serial port are told about it. */
export const on = (device: string): BoardTarget => ({ board: `lab1-${device}`, device, lease: null, die: 'die0', usbPath: null, port: null, gate: null })

/** A jump host that answers commands by their beginning and records them. */
export const shell = (answers: Record<string, { code: number, output: string }> = {}) => {
  const runs: string[] = []
  const fake: Shell & { runs: string[] } = {
    runs,
    run: async (_jump, command) => { runs.push(command); return Object.entries(answers).find(([key]) => command.startsWith(key))?.[1] ?? { code: 0, output: '' } },
    copy: async (_jump, local, remote) => { runs.push(`copy ${local} ${remote}`); return { code: 0, output: '' } },
    connect: () => { throw new Error('tests connect to their own servers') },
  }
  return fake
}
