import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { createServer as createHttpServer } from 'node:http'
import { connect as netConnect, type Socket as NetSocket } from 'node:net'
import type { LabConfig } from 'boardlab-core/core/backend.ts'
import { fireflyAbmc } from '../src/modules/firefly/driver.ts'
import { on, shell } from './jump-host.fakes.ts'

describe('Firefly aBMC', () => {
  const config = (url: string, password = 'lab-password'): LabConfig => ({ url, username: 'admin', password, jump: 'bmc@abmc.test:2222' })
  /** Server side of a WebSocket: unmask client frames and send plain text ones. */
  const frames = (socket: NetSocket, onText: (text: string) => void) => {
    let buffer = Buffer.alloc(0)
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk])
      while (buffer.length >= 6) {
        let length = buffer[1]! & 0x7f, offset = 2
        if (length === 126) { length = buffer.readUInt16BE(2); offset = 4 }
        if (buffer.length < offset + 4 + length) return
        const mask = buffer.subarray(offset, offset + 4)
        const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length)).map((byte, i) => byte ^ mask[i % 4]!)
        const opcode = buffer[0]! & 0x0f
        buffer = buffer.subarray(offset + 4 + length)
        if (opcode === 0x1) onText(Buffer.from(payload).toString('utf8'))
        if (opcode === 0x8) socket.end()
      }
    })
    // The client may hang up while the fake still has frames to send.
    socket.on('error', () => {})
    return (text: string) => {
      if (socket.destroyed || socket.writableEnded) return
      const body = Buffer.from(text)
      socket.write(Buffer.concat([body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 0xff]), body]))
    }
  }
  /** The few aBMC endpoints boardd uses, a jump host whose USB changes when a node enters its loader, and webtty consoles. */
  async function fakeAbmc() {
    const resets: string[] = []
    const inputs: string[] = []
    let token = 'token-1', logins = 0
    /** Another port that comes up in download mode together with the node asked for. */
    let alongside: string | null = null
    const usb = new Map([['8-1.1', '361c:0008 5'], ['8-1.2', '361c:0008 6'], ['1-1', '1d6b:0002 1']])
    const nodes: Record<string, any> = {
      sub01: { PowerState: 'On', Status: { State: '' }, ProcessorSummary: { Model: 'Spacemit(R) X100' } },
      sub02: { PowerState: 'Off', Status: { State: '' }, ProcessorSummary: { Model: 'Spacemit(R) X100' } },
      sub04: { PowerState: 'On', Status: { State: 'Absent' }, ProcessorSummary: {} },
    }
    const server = createHttpServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      const reply = (status: number, data: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)) }
      const path = req.url!
      if (req.method === 'POST' && path === '/redfish/v1/SessionService/Sessions') {
        const { username, password } = JSON.parse(body)
        if (username !== 'admin' || password !== 'lab-password') return reply(401, { error: { message: 'unauthorized' } })
        logins++
        return reply(200, { Oem: { Firefly: { 'X-Xsrf-Token': token, UserAccount: 'admin' } } })
      }
      if (req.headers['x-xsrf-token'] !== token) return reply(401, { code: 401, msg: 'unauthorized' })
      if (path === '/redfish/v1/Systems') return reply(200, { Members: ['bmc', 'sub01', 'sub02', 'sub04'].map(id => ({ '@odata.id': `/redfish/v1/Systems/${id}` })) })
      if (path === '/redfish/v1/Chassis/bmc/Oem/Firefly/Board') return reply(200, { info: { ProductName: 'CSB1-N10-K3' } })
      if (path === '/redfish/v1/Oem/PrometheusServices/NodeConfig') return reply(200, { sub01: { SerialCollectStatus: 'enabled/running' }, sub02: { SerialCollectStatus: 'disabled' } })
      const node = path.match(/^\/redfish\/v1\/Systems\/(sub\d+)$/)?.[1]
      if (node && nodes[node]) return reply(200, { Id: node, ...nodes[node] })
      const action = path.match(/^\/redfish\/v1\/Systems\/(sub\d+)\/Actions\/ComputerSystem\.Reset$/)?.[1]
      if (action) {
        const type = JSON.parse(body).ResetType
        resets.push(`${action} ${type}`)
        if (type === 'LoaderByHardware') { usb.set('8-1.1', '361c:1001 9'); if (alongside) usb.set(alongside, '361c:1001 11') }
        return reply(200, {})
      }
      reply(404, { error: { message: 'not found' } })
    })
    server.on('upgrade', (req, socket: NetSocket) => {
      const board = req.url!.match(/^\/redfish\/v1\/Managers\/(sub\d+)\/Oem\/Firefly\/Terminal\/Webtty$/)?.[1]
      if (!board || req.headers['sec-websocket-protocol'] !== 'webtty') return socket.end('HTTP/1.1 404 Not Found\r\n\r\n')
      const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: webtty\r\n\r\n`)
      let type = ''
      const send = frames(socket, text => {
        if (!type) {
          type = JSON.parse(text).Type
          send(`3${board} ${type}`)
          send('61024')
          if (type === 'SerialHistoryLog') {
            for (const line of ['U-Boot 2022.10', 'k3 login: root (automatic login)', 'root@k3:~# ']) send(`1${Buffer.from(`Nov 03 19:45:08 bmc abmc-serial[1873]: ${line}\r\n`).toString('base64')}`)
            socket.end()
          }
          return
        }
        if (text[0] === '1') {
          const input = Buffer.from(text.slice(1), 'base64').toString('utf8')
          inputs.push(input)
          send(`1${Buffer.from(`${input}root@k3:~# `).toString('base64')}`)
        }
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    return {
      url: `https://abmc.test/#/login`, port, resets, inputs, usb, logins: () => logins, alongside: (path: string) => { alongside = path },
      expire: () => { token = `token-${Math.random()}` },
      close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) }),
    }
  }
  const driverFor = (abmc: Awaited<ReturnType<typeof fakeAbmc>>, extra: Record<string, { code: number, output: string }> = {}) => {
    const jump = shell(extra)
    const run = jump.run
    jump.run = async (target, command, timeoutMs) => command.startsWith('for d in /sys/bus/usb/devices')
      ? (jump.runs.push('usb'), { code: 0, output: [...abmc.usb].map(([path, state]) => `${path} ${state}`).join('\n') })
      : run(target, command, timeoutMs)
    return { jump, driver: fireflyAbmc(jump, { sleep: async () => {}, connect: () => netConnect(abmc.port, '127.0.0.1') }) }
  }

  it('logs in once and again when the session expires, lists present nodes, and refuses a wrong password', async () => {
    const abmc = await fakeAbmc()
    try {
      const { driver } = driverFor(abmc, { 'f=': { code: 0, output: '.cache/boardlab/bin/fastboot' } })
      expect(driver.defaultJump!(new URL('https://192.0.2.46/'))).toBe('bmc@192.0.2.46:2222')
      expect(await driver.inventory!.verify(config(abmc.url))).toBe('aBMC 登录正常，CSB1-N10-K3，3 个节点；跳板机 bmc@abmc.test:2222 可登录，fastboot 在 .cache/boardlab/bin/fastboot')
      expect(await driver.inventory!.devices(config(abmc.url))).toEqual([
        { name: 'sub01', model: 'k3', online: true, serialPort: '/dev/ttydebug_sub01', serialConnected: true, downloadUsbPath: null, ip: null },
        { name: 'sub02', model: 'k3', online: false, serialPort: '/dev/ttydebug_sub02', serialConnected: false, downloadUsbPath: null, ip: null },
      ])
      expect(abmc.logins()).toBe(1)
      abmc.expire()
      await driver.relay.reset(config(abmc.url), on('sub01'))
      expect(abmc.logins()).toBe(2)
      expect(abmc.resets).toEqual(['sub01 PowerCycle'])
      // Checking the access logs in afresh, so a changed password shows at once.
      await expect(driver.inventory!.verify(config(abmc.url, 'wrong'))).rejects.toThrow('aBMC 拒绝了账号或密码（401）')
    } finally { await abmc.close() }
  })

  it('learns the download port that appears when a node enters its loader', async () => {
    const abmc = await fakeAbmc()
    try {
      const { driver } = driverFor(abmc)
      expect(await driver.relay.enterDownload(config(abmc.url), on('sub01'))).toBe('8-1.1')
      expect(abmc.resets).toEqual(['sub01 LoaderByHardware'])
      expect((await driver.inventory!.devices(config(abmc.url)))[0]!.downloadUsbPath).toBe('8-1.1')
      // A port that was already in download mode and did not re-enumerate is not taken for this node.
      await expect(driver.relay.enterDownload(config(abmc.url), on('sub02'))).rejects.toThrow(/30 秒内跳板机上没有出现新的下载口/)
      // Two ports appearing at once could be either node.
      abmc.usb.set('8-1.1', '361c:0008 10')
      abmc.alongside('8-1.2')
      await expect(driver.relay.enterDownload(config(abmc.url), on('sub01'))).rejects.toThrow(/同时出现了几个下载口（8-1.1, 8-1.2），认不出哪个是 sub01/)
    } finally { await abmc.close() }
  })

  it('reads a console over webtty: the collected log first, then live output, with input in base64 frames', async () => {
    const abmc = await fakeAbmc()
    try {
      const { driver } = driverFor(abmc)
      const session = await driver.serial.open(config(abmc.url), on('sub01'))
      expect(session.history).toEqual(['U-Boot 2022.10', 'k3 login: root (automatic login)', 'root@k3:~# ', ''])
      const output: string[] = []
      session.onOutput(data => output.push(data.toString()))
      session.send('uname -a\n')
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(abmc.inputs).toEqual(['uname -a\n'])
      expect(output.join('')).toBe('uname -a\nroot@k3:~# ')
      session.close()
      const quick = await driver.serial.open(config(abmc.url), on('sub01'), { history: false })
      expect(quick.history).toEqual([])
      quick.close()
    } finally { await abmc.close() }
  })
})
