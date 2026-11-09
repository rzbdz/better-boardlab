import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { jumpStage } from '../src/modules/jump-host/shell.ts'
import { dir, sha, useTempDir } from './fakes.ts'
import { shell } from './jump-host.fakes.ts'

useTempDir()

const STAGE = (remote: string) => `f="$(command -v fastboot || echo .cache/boardlab/bin/fastboot)"; "$f" -s usb:1-2.1 stage ${remote} && "$f" -s usb:1-2.1 continue`

describe('jump host', () => {
  it('copies a file to the jump host once, checked by its sha256, and stages it with fastboot there', async () => {
    const file = { path: join(dir, 'FSBL.bin'), sha256: sha('fsbl') }
    const remote = `.cache/boardlab/files/${file.sha256}`
    const missing = shell({ 'test -s': { code: 1, output: '' }, 'f=': { code: 0, output: 'Sending OKAY\nResuming boot OKAY' } })
    expect(await jumpStage(missing, 'ubuntu@bmc.test', '1-2.1', file)).toBe('Sending OKAY\nResuming boot OKAY')
    expect(missing.runs).toEqual([
      `test -s ${remote} && touch ${remote}`,
      'mkdir -p .cache/boardlab/files && find .cache/boardlab/files -type f -mtime +3 -delete',
      `copy ${file.path} ${remote}.part`,
      `echo '${file.sha256}  ${remote}.part' | sha256sum -c --quiet && mv ${remote}.part ${remote}`,
      STAGE(remote),
    ])
    const cached = shell()
    await jumpStage(cached, 'ubuntu@bmc.test', '1-2.1', file)
    expect(cached.runs).toEqual([`test -s ${remote} && touch ${remote}`, STAGE(remote)])
    const denied = shell({ 'f=': { code: 1, output: '< waiting for usb:1-2.1>\nno permissions (missing udev rules? user is in the plugdev group)' } })
    await expect(jumpStage(denied, 'ubuntu@bmc.test', '1-2.1', file)).rejects.toThrow(/打不开下载口 1-2.1（没有 USB 权限）.*udev 规则/)
    await expect(jumpStage(cached, 'ubuntu@bmc.test', '1-2.1; reboot', file)).rejects.toThrow(/下载口路径不对/)
  })
})
