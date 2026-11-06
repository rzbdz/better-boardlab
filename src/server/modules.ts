/**
 * The modules boardd can load, by id, in load order, and how each is made from its settings in boardd's configuration.
 * A module others need comes before them; a deployment picks what it has (a lab server with only remote board hosts
 * loads `bsp` alone, a bench with boards wired to it `local` and its slot drivers).
 */
import type { Module } from '../core/module.ts'
import { bmc } from '../modules/bmc/index.ts'
import { bsp } from '../modules/bsp/index.ts'
import { firefly } from '../modules/firefly/index.ts'
import { homeAssistant as haClient } from '../modules/home-assistant/client.ts'
import { homeAssistant } from '../modules/home-assistant/index.ts'
import type { Shell } from '../modules/jump-host/shell.ts'
import { fastbootTool, listSerialAdapters, listUsb, scriptRunner } from '../modules/local/hardware.ts'
import { local, type Mux } from '../modules/local/index.ts'
import { DEFAULT_TIMING, type ScanTiming } from '../modules/local/scan.ts'
import { scriptSlots } from '../modules/script-slots/index.ts'

/** What making a module may need from the machine boardd runs on. */
export interface ModuleContext {
  stateDir: string
  bspBin?: string
  shell(): Shell
  mux(): Mux
  scanTiming?: Partial<ScanTiming>
}

export type Settings = Record<string, unknown>

export interface CatalogEntry {
  id: string
  about: string
  create(settings: Settings, context: ModuleContext): Module
}

/** Backend instance ids from the settings (`instances`), each `<id>` naming boards `<id>-<device>`. */
function instances(settings: Settings, fallback: string): string[] {
  const value = settings.instances ?? [fallback]
  if (!Array.isArray(value) || !value.length || value.some(id => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(id))) {
    throw new Error(`instances 要是实例名的数组，例如 ["${fallback}"]`)
  }
  return value as string[]
}

function text(settings: Settings, key: string): string | undefined {
  const value = settings[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !value) throw new Error(`${key} 要是字符串`)
  return value
}

function number(settings: Settings, key: string): number | undefined {
  const value = settings[key]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`${key} 要是正数`)
  return value
}

export const CATALOG: CatalogEntry[] = [
  {
    id: 'local', about: '接在本机上的板子：槽位、serial-mux 串口、本机 fastboot、扫描',
    create: (_settings, context) => local({
      mux: context.mux(),
      hardware: { usb: () => listUsb(), serialAdapters: () => listSerialAdapters(), fastboot: fastbootTool },
      scanTiming: { ...DEFAULT_TIMING, ...context.scanTiming },
    }),
  },
  { id: 'home-assistant', about: 'Home Assistant 控制器上的槽位（需要 local）', create: () => homeAssistant({ client: haClient }) },
  { id: 'script-slots', about: '脚本驱动的槽位（需要 local）', create: settings => scriptSlots({ runner: scriptRunner, timeoutMs: number(settings, 'timeoutMs') }) },
  { id: 'bmc', about: 'SpacemiT BMC 集群（instances：每个集群一个实例名）', create: (settings, context) => bmc({ shell: context.shell(), instances: instances(settings, 'bmc') }) },
  { id: 'firefly', about: 'Firefly aBMC（instances：每个集群一个实例名）', create: (settings, context) => firefly({ shell: context.shell(), instances: instances(settings, 'firefly') }) },
  {
    id: 'bsp', about: 'bsp 板卡主机和 SDK（instances；bin：bsp 命令行）',
    create: (settings, context) => bsp({ bin: text(settings, 'bin') ?? context.bspBin, stateDir: context.stateDir, instances: instances(settings, 'bsp') }),
  },
]

/** The modules to load for a selection ({id: settings}), in catalog order. */
export function createModules(selection: Record<string, Settings>, context: ModuleContext): Module[] {
  const unknown = Object.keys(selection).filter(id => !CATALOG.some(entry => entry.id === id))
  if (unknown.length) throw new Error(`没有这些模块：${unknown.join(', ')}（有：${CATALOG.map(entry => entry.id).join(', ')}）`)
  return CATALOG.filter(entry => entry.id in selection).map(entry => {
    try { return entry.create(selection[entry.id] ?? {}, context) }
    catch (error) { throw new Error(`模块 ${entry.id} 的设置不对：${(error as Error).message}`) }
  })
}
