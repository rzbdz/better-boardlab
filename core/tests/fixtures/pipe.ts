/**
 * A tiny CLI for the broken-pipe test: one command that writes until the reader of its output goes away (`| head -3`).
 * The process must end on its own, like any CLI whose pipe was closed, with no Node error and exit 0.
 */
import { createCli, runIfMain } from '../../src/cli/main.ts'

const cli = createCli({
  groups: [{
    id: 'pipe', title: 'pipe',
    commands: [{
      name: 'flood', usage: ['flood [--to stderr]'],
      async run({ flags }) {
        const stream = flags.has('to') ? process.stderr : process.stdout
        let n = 0
        for (;;) {
          for (let i = 0; i < 100; i++) stream.write(`line ${n++} ${'x'.repeat(200)}\n`)
          await new Promise(resolve => setImmediate(resolve))
        }
      },
    }],
  }],
  catalog: [],
})
export const main = cli.main
runIfMain(cli, import.meta.url)
