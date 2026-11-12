/**
 * The internal CA module: the certificate this distribution carries is offered to board hosts (the bsp module asks
 * for its path when it installs one), and is shown with what it is.
 */
import { describe, expect, it } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { openDatabase } from 'boardlab-core/core/db.ts'
import { BoardLab } from 'boardlab-core/core/lab.ts'
import { ca } from '../src/modules/spacemit-dc-ca/index.ts'
import { dir, useTempDir } from './fakes.ts'

useTempDir()

function certificate(): string {
  const path = join(dir, 'ca.crt')
  mkdirSync(dir, { recursive: true })
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=test-ca', '-keyout', join(dir, 'k.pem'), '-out', path], { stdio: 'ignore' })
  return path
}

describe('the internal CA module', () => {
  it('hands board hosts the certificate it carries, and says what it is', async () => {
    const cert = certificate()
    const lab = new BoardLab({ db: openDatabase(join(dir, 'b.sqlite')), modules: [ca({ cert })] })
    expect(lab.kernel.setting('ca.cert')).toBe(cert)
    const found = lab.api.match('GET', '/api/ca')
    const about = await found!.endpoint.handle({ query: new URLSearchParams(), params: found!.params, body: {}, caller: { holder: 'user:alice', local: true } } as never) as { cert: boolean, subject: string, notAfter: string }
    expect(about).toMatchObject({ cert: true, subject: expect.stringMatching(/CN\s*=\s*test-ca/) })
    expect(about.notAfter).toBeTruthy()
  })

  it('has none when the distribution carries no certificate', async () => {
    const lab = new BoardLab({ db: openDatabase(join(dir, 'b.sqlite')), modules: [ca({ cert: join(dir, 'none.crt') })] })
    expect(lab.kernel.setting('ca.cert')).toBeNull()
    const found = lab.api.match('GET', '/api/ca')
    expect(await found!.endpoint.handle({ query: new URLSearchParams(), params: found!.params, body: {}, caller: { holder: 'user:alice', local: true } } as never)).toMatchObject({ cert: false })
  })
})
