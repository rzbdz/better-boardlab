import { describe, expect, it } from 'vitest'
import { createServer as createHttpServer } from 'node:http'
import type { LabConfig } from 'boardlab-core/core/backend.ts'
import { spacemitBmc, usbPathOf } from '../src/modules/bmc/driver.ts'
import { on, shell } from './jump-host.fakes.ts'

describe('SpacemiT BMC', () => {
  const config = (url: string, password = 'lab-password'): LabConfig => ({ url, username: 'admin', password, jump: 'ubuntu@bmc.test' })
  /** The few BMC endpoints boardd uses, answering the way the real one does. */
  async function fakeBmc() {
    const seen: string[] = []
    let flashPolls = 0
    const devices = [
      { name: 'sub0-0', model: 'k3', status: 'online', serial_port: '/dev/ttyS_0', fastboot_port: '1-2-1', ip: '192.0.2.72' },
      { name: 'sub0-1', model: 'k3', status: 'offline', serial_port: '/dev/ttyS_1', fastboot_port: '1-2-2', ip: '' },
      { name: 'sub11-0', model: 'unknow', status: 'online', serial_port: '', fastboot_port: '', ip: '192.0.2.90' },
    ]
    const server = createHttpServer(async (req, res) => {
      const url = new URL(req.url!, 'http://bmc')
      let body = ''
      for await (const chunk of req) body += chunk
      seen.push(`${req.method} ${url.pathname}${url.search}${body ? ` ${body}` : ''}`)
      const reply = (status: number, data: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)) }
      if (req.headers.authorization !== `Basic ${Buffer.from('admin:lab-password').toString('base64')}`) return reply(401, { code: 2006, message: '用户令牌错误', data: {} })
      const ok = (data: unknown) => reply(200, { code: 0, message: 'success', data })
      if (url.pathname === '/api/v1/version') return ok({ version: '1.0.8' })
      if (url.pathname === '/api/v1/user/info') return ok({ username: 'admin' })
      // Two to a page, whatever page size is asked for.
      if (url.pathname === '/api/v1/devices') { const page = Number(url.searchParams.get('page')); return ok({ total: devices.length, page, list: devices.slice((page - 1) * 2, page * 2) }) }
      if (url.pathname === '/api/v1/serial') return reply(200, { serials: [{ connected: true, id: 0, port: '/dev/ttyS_0' }, { connected: false, id: 1, port: '/dev/ttyS_1' }] })
      if (url.pathname === '/api/v1/devices/flash-mode') return ok({ total: 1, results: [{ device_name: url.searchParams.get('device_names'), fastboot_port: '1-2-1', flash_mode: ++flashPolls >= 3 }] })
      if (url.pathname.endsWith('/reconnect')) return reply(200, { id: 0, message: 'reconnected successfully' })
      if (url.pathname.startsWith('/api/v1/openbmc/devices/')) return ok({})
      reply(404, { code: 404, message: 'not found', data: null })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/dashboard/modules`
    return { url, seen, close: () => new Promise<void>(resolve => server.close(() => resolve())) }
  }
  it('turns the BMC\'s download port names into USB paths', () => {
    expect(['1-2-1', '3-3-1-4', '1', '', null, 'usb:1-2.1'].map(usbPathOf)).toEqual(['1-2.1', '3-3.1.4', null, null, null, null])
  })

  it('lists devices page by page, resets and enters download mode, and reopens the serial reader after each', async () => {
    const bmc = await fakeBmc()
    try {
      const driver = spacemitBmc(shell({ 'f=': { code: 0, output: '/usr/local/bin/fastboot' } }), { sleep: async () => {} })
      expect(await driver.inventory!.verify(config(bmc.url))).toBe('BMC 1.0.8 登录正常，3 台设备；跳板机 ubuntu@bmc.test 可登录，fastboot 在 /usr/local/bin/fastboot')
      expect(await driver.inventory!.devices(config(bmc.url))).toEqual([
        { name: 'sub0-0', model: 'k3', online: true, serialPort: '/dev/ttyS_0', serialConnected: true, downloadUsbPath: '1-2.1', ip: '192.0.2.72' },
        { name: 'sub0-1', model: 'k3', online: false, serialPort: '/dev/ttyS_1', serialConnected: false, downloadUsbPath: '1-2.2', ip: null },
        { name: 'sub11-0', model: null, online: true, serialPort: null, serialConnected: false, downloadUsbPath: null, ip: '192.0.2.90' },
      ])
      bmc.seen.length = 0
      await driver.relay.reset(config(bmc.url), on('sub0-0'))
      await driver.relay.enterDownload(config(bmc.url), on('sub0-0'))
      expect(bmc.seen).toEqual([
        'POST /api/v1/openbmc/devices/sub0-0/reset {"reset_type":"ForceRestart"}', 'POST /api/v1/serial/sub0-0/reconnect',
        'POST /api/v1/openbmc/devices/sub0-0/firmware-update', 'POST /api/v1/serial/sub0-0/reconnect',
        ...Array(3).fill('GET /api/v1/devices/flash-mode?device_names=sub0-0'),
      ])
      await expect(driver.inventory!.devices(config(bmc.url, 'wrong'))).rejects.toThrow('BMC 拒绝了账号或密码（401）')
      const unreachable = spacemitBmc(shell({ 'f=': { code: 255, output: 'Permission denied (publickey)' } }))
      await expect(unreachable.inventory!.verify(config(bmc.url))).rejects.toThrow(/跳板机 ubuntu@bmc.test 登录不了.*Permission denied/)
    } finally { await bmc.close() }
  })

  it('reads a console over the BMC\'s WebSocket: history first, then output, with input sent as plain text', async () => {
    const sockets: Array<{ url: string, sent: unknown[], closed: boolean, onopen?: () => void, onmessage?: (event: { data: unknown }) => void, onclose?: (event: { code: number, reason: string }) => void }> = []
    const driver = spacemitBmc(shell(), {
      socket: url => { const socket = { url, sent: [] as unknown[], closed: false, binaryType: 'blob', send(data: unknown) { this.sent.push(data) }, close() { this.closed = true } }; sockets.push(socket as never); return socket as never },
    })
    const opening = driver.serial.open(config('https://bmc.test:8443/x'), on('sub0-0'))
    const socket = sockets[0]!
    expect(socket.url).toBe(`wss://bmc.test:8443/api/v1/serial/sub0-0/ws?auth=${encodeURIComponent(Buffer.from('admin:lab-password').toString('base64'))}`)
    socket.onopen!()
    socket.onmessage!({ data: JSON.stringify({ id: 0, type: 'history', data: 'U-Boot 2022.10\r\nk3 login: ' }) })
    const session = await opening
    expect(session.history).toEqual(['U-Boot 2022.10', 'k3 login: '])
    const output: string[] = []
    session.onOutput(data => output.push(data.toString()))
    const closed: string[] = []
    session.onClose(reason => closed.push(reason))
    socket.onmessage!({ data: JSON.stringify({ type: 'data', data: 'root\r\n' }) })
    socket.onmessage!({ data: new TextEncoder().encode('Password: ').buffer })
    socket.onmessage!({ data: JSON.stringify({ type: 'status', data: 'ignored' }) })
    session.send('root\n')
    expect(output).toEqual(['root\r\n', 'Password: '])
    expect(socket.sent).toEqual(['root\n'])
    socket.onclose!({ code: 1006, reason: '' })
    expect(closed).toEqual(['BMC 串口连接关闭（1006）'])
    // A refused connection fails the open.
    const refused = driver.serial.open(config('http://bmc.test:8080'), on('sub0-1'))
    expect(sockets[1]!.url.startsWith('ws://bmc.test:8080/')).toBe(true)
    sockets[1]!.onclose!({ code: 1006, reason: '' })
    await expect(refused).rejects.toThrow('sub0-1 的 BMC 串口连接失败（1006）')
  })
})
