/**
 * The example module: a lab of boards that have only a serial console, reached through a small HTTP service on the bench
 * machine (see `../README.md` for that service's API and the contract this module implements).
 *
 * It is a console-only lab: boards are bound to a port by name in the lab's settings, listed as devices, and their
 * console is opened through the service. Reset, download mode and flashing are refused in words, and nothing else of
 * `Backend` is implemented, so boardlab offers no button for it.
 *
 * Copy this directory into your own module market, change the id and the words, and build the real service.
 */
import { BoardError, type Backend, type ConsoleSession, type LabConfig, type LabDevice, type Module, type PluginContext } from 'boardlab'
import { openConsole, service, type Service } from './service.ts'

/** A port as the service lists it (`GET /v1/ports`). */
interface ServicePort { id: string, device: string, baud: number, state: 'open' | 'closed' | 'error', usb?: string | null, note?: string | null }
/** One binding a person saved: this board's console is on this port. */
interface Binding { name: string, port: string, model?: string | null, soc?: string | null }

/** The service a lab is reached through: the address and token a person saved in its settings. */
const serviceOf = (config: LabConfig): Service => {
  if (!config.url) throw new BoardError('invalid', '没有填串口服务地址：在设置里填上')
  return { url: config.url.replace(/\/$/, ''), token: config.password?.trim() || null }
}

/**
 * The board bindings a person saved in the lab's own `devices` setting: a JSON array of `{ name, port }`. A lab with
 * none lists its ports as empty slots (nothing is a board until someone says which port is whose).
 */
const bindingsOf = (config: LabConfig): Binding[] => {
  const raw = config.fields?.devices?.trim()
  if (!raw) return []
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch (error) { throw new BoardError('invalid', `设置里的 devices 不是 JSON：${(error as Error).message}`) }
  if (!Array.isArray(parsed)) throw new BoardError('invalid', '设置里的 devices 要是一个数组：[{"name":"bench-a","port":"COM3"}]')
  return parsed.map((item: unknown, at: number) => {
    const entry = item as Partial<Binding> | null
    if (!entry || typeof entry.name !== 'string' || !entry.name || typeof entry.port !== 'string' || !entry.port) {
      throw new BoardError('invalid', `devices 的第 ${at + 1} 项要有 name 和 port`)
    }
    return { name: entry.name, port: entry.port, model: entry.model ?? null, soc: entry.soc ?? null }
  })
}

/** The `Backend` for one lab of this kind: it reads the service and the bindings from every call's `config`. */
function consoleBackend(log: (line: string) => void): Backend {
  return {
    kind: 'Windows 串口实验台',
    about: '一台接串口的机器：板子只有串口，读和打字；没有复位、下载模式或刷机。',
    fields: {
      url: { label: '串口服务地址', placeholder: 'http://winbench.local:8765', required: true },
      password: { label: '服务 token', placeholder: '服务不要 token 时留空', required: false },
      devices: {
        label: '哪块板子接在哪个串口', custom: true, required: false,
        placeholder: '[{"name":"bench-a","port":"COM3"}]',
      },
    },

    inventory: {
      async verify(config) {
        const answer = await service(serviceOf(config)).health()
        if (!answer.ok) throw new BoardError('hardware', answer.detail || '串口服务说不健康')
        return `串口服务正常：${answer.hosts} 台主机，${answer.ports} 个串口`
      },
      async devices(config): Promise<LabDevice[]> {
        const api = service(serviceOf(config))
        const [ports, bindings] = [await api.ports(), bindingsOf(config)]
        const byPort = new Map(ports.map(port => [port.id, port]))
        const bound = new Set(bindings.map(binding => binding.port))
        const listed: LabDevice[] = []
        for (const binding of bindings) {
          const port = byPort.get(binding.port)
          if (!port) { log(`${binding.name} 的串口 ${binding.port} 不在服务里（拔掉了？）`); continue }
          listed.push({
            name: binding.name,
            model: binding.model ?? null,
            soc: binding.soc ?? null,
            host: null,
            serialPort: port.id,
            serialConnected: port.state === 'open',
            online: false,
            downloadUsbPath: null,
            ip: null,
            // Nothing resets or downloads to a console-only board: the page hides the buttons, and the stubs below
            // refuse if one is pressed anyway.
            can: { reset: false, download: false },
            heldBy: null,
            attention: null,
            attentionRequest: null,
          })
        }
        // A port nobody bound is still watchable: an empty slot, so a person can open its console and then bind it.
        for (const port of ports) {
          if (bound.has(port.id)) continue
          listed.push({
            name: port.id, address: port.id, slot: `bench/${port.id}`, empty: true,
            model: null, soc: null, host: null,
            serialPort: port.id, serialConnected: port.state === 'open',
            online: false, downloadUsbPath: null, ip: null,
            can: { reset: false, download: false }, heldBy: null, attention: null, attentionRequest: null,
          })
        }
        return listed
      },
    },

    // Console-only: the two capabilities the core declares for every board refuse, in words a person understands.
    relay: {
      async reset() { throw new BoardError('invalid', '这块板子只接了串口，没有复位：在它的电源上手动重启') },
      async enterDownload() { throw new BoardError('invalid', '这块板子只接了串口，不能进下载模式') },
    },
    download: {
      async stage() { throw new BoardError('invalid', '这块板子只接了串口，不能从下载口加载') },
      async present() { return false },
    },

    serial: {
      // A board's console: the stream of §3.3, opened for the port its device names. `history: false` is a typing
      // session (no backlog); everything else is the same call.
      async open(config, target, options): Promise<ConsoleSession> {
        const service = serviceOf(config)
        const binding = bindingsOf(config).find(item => item.name === target.device)
        const port = binding?.port ?? target.port ?? (target.device.startsWith('COM') || target.device.startsWith('/') ? target.device : null)
        if (!port) throw new BoardError('invalid', `${target.board} 没有说它的串口：在设置的 devices 里给它一个 port`)
        return openConsole(service, port, target.device, options?.history !== false)
      },
    },
  }
}

const module: Module = {
  id: 'winconsole',
  title: 'Windows 串口实验台',
  about: '一台接串口的 Windows 机器：板子只有串口（读和打字），没有复位、下载模式或刷机',
  tags: ['backend', 'console', 'serial'],
  setup(lab, ctx: PluginContext) {
    const backend = consoleBackend(line => ctx.log(line))
    // One shared lab of this kind for a machine that configures it here, and a kind anyone can add on the page.
    lab.backends.register(ctx.id, backend, { configurable: true })
    lab.backends.offer({
      kind: 'winconsole',
      title: 'Windows 串口实验台',
      about: '在设置里填这台机器的串口服务地址，再写哪块板子接在哪个串口；板子按串口登记',
      create: () => consoleBackend(line => ctx.log(line)),
    })
  },
}

export default module
