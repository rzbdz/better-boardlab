/**
 * The internal CA (dc.com) this distribution carries. Board hosts have to trust it to download packages from the
 * internal image servers, so boardd hands it to bspd's installer, which installs it next to the system's own CAs
 * before anything is downloaded there. It is here as data: nothing else in boardlab depends on it.
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { Module } from 'boardlab-core/core/module.ts'

export interface CaApi {
  /** The certificate file board hosts are given at install; null when this distribution carries none. */
  cert: string | null
  /** What the certificate is, as openssl reads it (subject and end date), or why it could not be read. */
  about(): Promise<{ subject: string | null, notAfter: string | null, error: string | null }>
}

export function ca(options: { cert: string | null }): Module<CaApi> {
  const cert = options.cert && existsSync(options.cert) ? options.cert : null
  return {
    id: 'spacemit-dc-ca',
    title: '内部证书',
    setup(lab) {
      const about = () => new Promise<{ subject: string | null, notAfter: string | null, error: string | null }>(resolve => {
        if (!cert) return resolve({ subject: null, notAfter: null, error: '这个发行版没有带证书' })
        execFile('openssl', ['x509', '-in', cert, '-noout', '-subject', '-enddate'], { timeout: 10_000 }, (error, stdout) => {
          if (error) return resolve({ subject: null, notAfter: null, error: error.message })
          resolve({ subject: /subject=(.*)/.exec(stdout)?.[1]?.trim() ?? null, notAfter: /notAfter=(.*)/.exec(stdout)?.[1]?.trim() ?? null, error: null })
        })
      })
      // Board hosts get it when they are installed (the boardctrl module asks for it here).
      if (cert) lab.kernel.setSetting('ca.cert', cert)
      lab.api.add('spacemit-dc-ca', [
        { method: 'GET', path: '/api/ca', about: '这个发行版带的内部证书（板卡主机装 bspd 时装上它）', handle: async () => ({ cert: !!cert, ...(await about()) }) },
      ])
      return { cert, about }
    },
  }
}
