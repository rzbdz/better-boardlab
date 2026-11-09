/**
 * Reaching boards through a jump host next to them: ssh and scp with boardd's own keys, and loading files with the
 * fastboot on the jump host. The BMC labs use it; their power, serial ports and download ports never show up on this
 * machine.
 */
import { execFile, spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Duplex } from 'node:stream'
import { JUMP } from 'boardlab-core/core/backend.ts'
import type { LabFields } from 'boardlab-core/shared/types.ts'

const USB_PATH = /^\d+-[\d.]+$/
const SHA256 = /^[0-9a-f]{64}$/
/** boardd's directory on a jump host. */
const CACHE = '.cache/boardlab'
/** Files staged through a jump host, by sha256; ones unused for a few days go, and nothing else there is touched. */
const FILES = `${CACHE}/files`
/** A jump host without fastboot installed can keep one under boardd's directory instead. */
export const FASTBOOT = `"$(command -v fastboot || echo ${CACHE}/bin/fastboot)"`

export interface ShellResult { code: number | null, output: string }
/** Commands, copies and TCP connections through a jump host. */
export interface Shell {
  run(jump: string, command: string, timeoutMs?: number): Promise<ShellResult>
  copy(jump: string, local: string, remote: string, timeoutMs?: number): Promise<ShellResult>
  /** A TCP connection to `host:port` made from the jump host. */
  connect(jump: string, host: string, port: number): Duplex
}

/**
 * ssh and scp as boardd's user, with its own keys and no prompts. Connections are shared for a while, so polling a
 * download port or staging several files does not log in each time.
 */
const shells = new Map<string, Shell>()

/** One ssh shell per state directory, shared by the modules that reach labs through jump hosts (its control sockets in <state>/ssh). */
export function sharedShell(stateDir: string): Shell {
  const controlDir = join(stateDir, 'ssh')
  let shell = shells.get(controlDir)
  if (!shell) {
    mkdirSync(controlDir, { recursive: true, mode: 0o700 })
    shells.set(controlDir, shell = sshShell(controlDir))
  }
  return shell
}

export function sshShell(controlDir: string): Shell {
  const options = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ControlMaster=auto', '-o', `ControlPath=${controlDir}/%C`, '-o', 'ControlPersist=120']
  const split = (jump: string) => {
    if (!JUMP.test(jump)) throw new Error(`跳板机格式不对：${jump}（要写成 user@host 或 user@host:port）`)
    const [target, port] = jump.split(':')
    return { target: target!, port }
  }
  const exec = (command: string, args: string[], timeoutMs: number) => new Promise<ShellResult>(resolve => {
    execFile(command, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      const output = `${stdout}${stderr}`.trim()
      if (!error) return resolve({ code: 0, output })
      const code = typeof error.code === 'number' ? error.code : null
      resolve({ code, output: output || (error.killed ? `超过 ${timeoutMs / 1000} 秒没有结束` : error.message) })
    })
  })
  return {
    run: (jump, command, timeoutMs = 30_000) => {
      const { target, port } = split(jump)
      return exec('ssh', [...options, ...(port ? ['-p', port] : []), target, command], timeoutMs)
    },
    copy: (jump, local, remote, timeoutMs = 300_000) => {
      const { target, port } = split(jump)
      return exec('scp', ['-q', ...options, ...(port ? ['-P', port] : []), local, `${target}:${remote}`], timeoutMs)
    },
    connect: (jump, host, port) => {
      const { target, port: sshPort } = split(jump)
      const child = spawn('ssh', [...options, ...(sshPort ? ['-p', sshPort] : []), '-W', `${host}:${port}`, target], { stdio: ['pipe', 'pipe', 'pipe'] })
      let stderr = ''
      child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-500) })
      const stream = Duplex.from({ readable: child.stdout, writable: child.stdin })
      child.on('error', error => stream.destroy(error))
      child.on('exit', code => { if (code) stream.destroy(new Error(`连不上跳板机 ${jump}：${stderr.trim() || `ssh 退出码 ${code}`}`)) })
      stream.on('close', () => child.kill())
      return stream
    },
  }
}

const tail = (text: string) => text.split('\n').slice(-6).join('\n').slice(-600)

/**
 * Stage a file through fastboot on the jump host. The file is copied once, checked against its sha256 and kept by it,
 * so booting the same kernel again copies nothing.
 */
export async function jumpStage(shell: Shell, jump: string, usbPath: string, file: { path: string, sha256: string }, timeoutMs = 30_000): Promise<string> {
  if (!USB_PATH.test(usbPath)) throw new Error(`下载口路径不对：${usbPath}`)
  if (!SHA256.test(file.sha256)) throw new Error(`sha256 不对：${file.sha256}`)
  const remote = `${FILES}/${file.sha256}`
  const cached = await shell.run(jump, `test -s ${remote} && touch ${remote}`)
  if (cached.code !== 0) {
    const prepared = await shell.run(jump, `mkdir -p ${FILES} && find ${FILES} -type f -mtime +3 -delete`)
    if (prepared.code !== 0) throw new Error(`跳板机 ${jump} 上准备目录失败：${tail(prepared.output)}`)
    const copied = await shell.copy(jump, file.path, `${remote}.part`)
    if (copied.code !== 0) throw new Error(`传到跳板机 ${jump} 失败：${tail(copied.output)}`)
    const checked = await shell.run(jump, `echo '${file.sha256}  ${remote}.part' | sha256sum -c --quiet && mv ${remote}.part ${remote}`)
    if (checked.code !== 0) throw new Error(`传到跳板机的文件 sha256 不对：${tail(checked.output)}`)
  }
  const selector = `usb:${usbPath}`
  const result = await shell.run(jump, `f=${FASTBOOT}; "$f" -s ${selector} stage ${remote} && "$f" -s ${selector} continue`, timeoutMs + 30_000)
  if (result.code === 0) return result.output
  if (/no permissions/.test(result.output)) {
    throw new Error(`跳板机 ${jump} 的账号打不开下载口 ${usbPath}（没有 USB 权限）。要在跳板机上加一条 udev 规则，例如 SUBSYSTEM=="usb", ATTR{idVendor}=="361c", MODE="0660", GROUP="plugdev"，账号要在 plugdev 组里`)
  }
  throw new Error(`跳板机上 fastboot 失败：${tail(result.output)}`)
}

export async function jumpPresent(shell: Shell, jump: string, usbPath: string): Promise<boolean> {
  if (!USB_PATH.test(usbPath)) throw new Error(`下载口路径不对：${usbPath}`)
  const result = await shell.run(jump, `test -e /sys/bus/usb/devices/${usbPath}/idVendor`, 15_000)
  if (result.code === 0) return true
  if (result.code === 1) return false
  throw new Error(`连不上跳板机 ${jump}：${tail(result.output)}`)
}


/** The settings a lab reached through its web API and a jump host takes: the address, an account, and the jump host. */
export const JUMP_LAB_FIELDS: LabFields = {
  url: { label: '后台地址', placeholder: 'http://bmc.example:8080', required: true },
  username: { label: '账号', placeholder: null, required: true },
  password: { label: '密码', placeholder: '后台密码', required: true },
  jump: { label: '跳板机', placeholder: 'user@host', required: false },
}

export const JUMP_LAB_ABOUT = '开启后 boardd 从实验室后台列出板子，每分钟刷新一次。复位、fastboot 和串口走后台接口，boot、stage 在跳板机上跑 fastboot，命令和本地板子一样。'
