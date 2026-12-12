/**
 * The "you are behind" reply, and the client that reads it: a CLI sends the release it is with every request, and a
 * boardd answers — on the same reply, no extra request — which of the two is older. This is how a client that has fallen
 * behind learns it from ordinary work, with no poll of its own and nothing to allow; the sentence is true whatever the
 * boardd's own update source says, because it compares the two releases, not some newer one elsewhere.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startBoardd } from 'boardlab-core/server/main.ts'
import { BoardsClient } from 'boardlab-core/shared/client.ts'
import { clientRelease, parseClientRelease, releaseRelation, sameRelease } from 'boardlab-core/shared/release.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

const release = (revision: string) => ({ version: '1.0.0', revision })
const full = 'a'.repeat(40)

describe('release comparison', () => {
  it('treats a short and a full revision of the same commit as the same build, and otherwise orders by version', () => {
    expect(sameRelease({ version: '1.0.0', revision: full.slice(0, 7) }, { version: '1.0.0', revision: full })).toBe(true)
    expect(releaseRelation({ version: '0.9.0', revision: full }, { version: '1.0.0', revision: 'b'.repeat(40) })).toBe('client')
    expect(releaseRelation({ version: '1.1.0', revision: full }, { version: '1.0.0', revision: 'b'.repeat(40) })).toBe('boardd')
    expect(releaseRelation({ version: '1.0.0', revision: full.slice(0, 7) }, { version: '1.0.0', revision: full })).toBeNull()
    // No release sent (a page, an older CLI): nothing to say.
    expect(releaseRelation(null, release(full))).toBeNull()
  })

  it('sends and parses `<version> <revision>` without spaces a proxy would split on', () => {
    expect(clientRelease({ version: '1.0.0', revision: full })).toBe(`1.0.0 ${full}`)
    expect(parseClientRelease(`1.0.0 ${full}`)).toEqual({ version: '1.0.0', revision: full })
    expect(parseClientRelease('')).toBeNull()
  })
})

describe('on a request', () => {
  async function boardd(version: string, revision: string) {
    const stateDir = mkdtempSync(join(tmpdir(), 'boardlab-release-')); dirs.push(stateDir)
    return { b: await startBoardd({ stateDir, catalog: [], modules: [], port: 0, uiDir: null, version, revision }), socket: join(stateDir, 'boardd.sock') }
  }

  it('answers which side is behind on any call the client already makes, and the client notes it', async () => {
    const { b, socket } = await boardd('1.0.0', full)
    try {
      const behind = new BoardsClient(socket)
      behind.release = { version: '0.9.0', revision: 'b'.repeat(40) }
      await behind.call('GET', '/api/version')
      expect(behind.behind).toBe('client')

      const ahead = new BoardsClient(socket)
      ahead.release = { version: '1.1.0', revision: 'c'.repeat(40) }
      await ahead.call('GET', '/api/version')
      expect(ahead.behind).toBe('boardd')

      const same = new BoardsClient(socket)
      same.release = { version: '1.0.0', revision: full.slice(0, 7) }
      await same.call('GET', '/api/version')
      expect(same.behind).toBeNull()
    } finally { await b.close() }
  })
})
