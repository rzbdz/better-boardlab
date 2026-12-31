/**
 * `boardlab … | head -2` closes the pipe before the command's output ends. Node turns the next write into an EPIPE
 * error event on the stream; with no listener the CLI crashes with a stack trace and a failure code. A CLI whose
 * output is no longer read stops quietly with 0, as every Unix filter does.
 */
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const fixture = resolve(import.meta.dirname, 'fixtures/pipe.ts')

/** Run the fixture's flood until the reader closes `which`, and say how the CLI ended and what it wrote to stderr. */
function runWithClosedPipe(which: 'stdout' | 'stderr', args: string[]): Promise<{ code: number | null, signal: NodeJS.Signals | null, stderr: string, stdout: string }> {
  return new Promise(done => {
    const child = spawn(process.execPath, ['--experimental-transform-types', '--disable-warning=ExperimentalWarning', fixture, 'flood', ...args],
      { stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = '', stdout = ''
    let closed = false
    const close = () => {
      if (closed) return
      closed = true
      // Closing our end of the pipe is what `head -2` does: the writer's next write fails with EPIPE.
      child[which].destroy()
    }
    child.stdout.on('data', chunk => { if (which === 'stdout') close(); else stdout += chunk })
    child.stderr.on('data', chunk => { if (which === 'stderr') close(); else stderr += chunk })
    child.on('close', (code, signal) => done({ code, signal, stderr, stdout }))
  })
}

describe('a CLI whose output pipe is closed early', () => {
  it('stops quietly with exit 0 when stdout is closed, with no EPIPE stack', async () => {
    const result = await runWithClosedPipe('stdout', [])
    expect(result.stderr).not.toMatch(/EPIPE|Unhandled|throw er/)
    expect(result.code).toBe(0)
  }, 20_000)

  it('stops quietly with exit 0 when stderr is closed too', async () => {
    const result = await runWithClosedPipe('stderr', ['--to', 'stderr'])
    expect(result.stderr).not.toMatch(/EPIPE|Unhandled|throw er/)
    expect(result.code).toBe(0)
  }, 20_000)
})
