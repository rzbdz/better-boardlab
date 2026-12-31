/**
 * A CLI and a boardd that are not the same release (see `shared/release.ts`): the CLI says at the end of a command,
 * on stderr, which of the two is behind. A script calls many commands and wants a clean stderr: `--quiet` or
 * `BOARDS_QUIET` silences that note (and the other advisory notes), while errors are still printed.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { createCli } from '../src/cli/main.ts'
import { openDatabase } from '../src/core/db.ts'
import { BoardLab } from '../src/core/lab.ts'
import { serve } from '../src/server/http.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

describe('the behind-version note', () => {
  /** A boardd of release `server` behind a fake lab, and a CLI of release `client` talking to it over `BOARDS_REMOTE`. */
  async function setup(client: { version: string, revision: string }, server: { version: string, revision: string }, extra = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'boardlab-behind-')); dirs.push(dir)
    const lab = new BoardLab({ db: openDatabase(join(dir, 'b.sqlite')) })
    const running = await serve(lab, { port: 0, socketPath: join(dir, 'b.sock'), uiDir: null, version: server.version, revision: server.revision })
    const port = (running.http[0]!.address() as { port: number }).port
    const cli = createCli({ groups: [], catalog: [], identity: () => client })
    const errors: string[] = [], printed: string[] = []
    const log = console.log, error = console.error
    const remote = process.env.BOARDS_REMOTE, quiet = process.env.BOARDS_QUIET, state = process.env.BOARDS_STATE_DIR
    process.env.BOARDS_REMOTE = `http://127.0.0.1:${port}`
    process.env.BOARDS_STATE_DIR = dir
    delete process.env.BOARDS_QUIET
    console.log = (line: string) => printed.push(String(line))
    console.error = (line: string) => errors.push(String(line))
    const run = async (argv: string[]) => {
      try { await cli.main([...argv, '--as', `user:${userInfo().username}`]) }
      catch (failure) { errors.push((failure as Error).message) }
    }
    return {
      cli, run, errors, printed,
      restore: async () => {
        console.log = log; console.error = error
        if (remote === undefined) delete process.env.BOARDS_REMOTE; else process.env.BOARDS_REMOTE = remote
        if (state === undefined) delete process.env.BOARDS_STATE_DIR; else process.env.BOARDS_STATE_DIR = state
        if (quiet === undefined) delete process.env.BOARDS_QUIET; else process.env.BOARDS_QUIET = quiet
        await running.close(); lab.kernel.db.close()
      },
      ...extra,
    }
  }

  it('is printed by default, and left off with --quiet or BOARDS_QUIET, while errors still reach stderr', async () => {
    const mine = { version: '1.0.0', revision: 'a'.repeat(40) }
    const older = await setup(mine, { version: '1.0.1', revision: 'b'.repeat(40) })
    try {
      await older.run(['list'])
      expect(older.errors.join('\n')).toContain('这个命令行比 boardd 早')
      // `--quiet`: the note is gone; stdout is untouched.
      older.errors.length = 0
      await older.run(['list', '--quiet'])
      expect(older.errors).toEqual([])
      // `BOARDS_QUIET=1` does the same for every command a script runs.
      process.env.BOARDS_QUIET = '1'
      await older.run(['list'])
      expect(older.errors).toEqual([])
      // A failing command still says why, even quietly.
      delete process.env.BOARDS_QUIET
      await older.run(['show', 'no-such-board', '--quiet'])
      expect(older.errors.join('\n')).toMatch(/没有这块板|不存在/)
    } finally { await older.restore() }
  })

  it('says the boardd is the older one when the CLI is ahead, unless quiet', async () => {
    const mine = { version: '1.0.2', revision: 'a'.repeat(40) }
    const behind = await setup(mine, { version: '1.0.1', revision: 'b'.repeat(40) })
    try {
      await behind.run(['list'])
      expect(behind.errors.join('\n')).toContain('这台 boardd 比命令行早')
      behind.errors.length = 0
      await behind.run(['list', '--quiet'])
      expect(behind.errors).toEqual([])
    } finally { await behind.restore() }
  })
})
