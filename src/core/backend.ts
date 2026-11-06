/**
 * The contract between boardlab and a flasher host backend. boardlab is the registry, gateway and user interface of a
 * set of flasher hosts; a backend is one kind of them: this machine, a BMC rack, the bsp board hosts. What every backend
 * offers is the same three things, a relay to reset boards, a USB download path and a serial port; the rest is optional
 * and the core offers it only for backends that have it.
 */
import type { LabFields } from '../shared/types.ts'
import type { MuxSession } from './serial-mux.ts'

/** What reaching a backend takes, as entered in its settings. */
export interface LabConfig { url: string, username: string, password: string, jump: string }

/** One board as its backend lists it. */
export interface LabDevice {
  name: string
  model: string | null
  /** The machine in the backend the board is attached to, for backends of several hosts. */
  host?: string | null
  /** The SDKs the backend can boot the board with (see `builds`). */
  sdks?: string[]
  /** The SoC, for a backend that knows it; otherwise boardd guesses it from `model`. */
  soc?: string | null
  /** The backend sees the board's own system running. */
  online: boolean
  serialPort: string | null
  /** The backend's serial reader has the port open; consoles need it. */
  serialConnected: boolean
  /** Its download port, in the `3-2.3` form `fastboot -s usb:` takes. */
  downloadUsbPath: string | null
  ip: string | null
  /** Who holds the board in the backend itself, when that is not boardd (someone using it directly). */
  heldBy?: string | null
  /** What a person is asked to do on the board right now (press RESET, …), for boards reset by hand. */
  attention?: string | null
}

/** A board as a backend addresses it. */
export interface BoardTarget {
  board: string
  /** The backend's own name for it. */
  device: string
  /** Its lease in the backend, for backends that keep their own (see `lease`). */
  lease: string | null
  /** Its download port, where known. */
  usbPath: string | null
}

/** A file on this machine to load into a board. */
export interface BootFile { path: string, sha256: string }
/** How long a RAM boot waits for the download port between files. */
export interface PortTiming { firstMs: number, laterMs: number, waitMs: number }

/** What a backend tells boardd as it happens. */
export type LabNews =
  | { kind: 'ports', host: string, added: string[], removed: string[] }
  | { kind: 'hosts', host: string }

/**
 * How a backend looks for boards: by itself (pulsing reset lines), or with a person resetting each unregistered board
 * into download mode on one `host` while the backend pairs consoles with download ports.
 */
export interface LabDiscovery { human?: boolean, host?: string | null }
/** A board a scan found: what it suggests calling it, a line for people, and what registering it takes. */
export interface LabFinding { host: string | null, name: string, summary: string, warnings: string[], detail: unknown }
/** One host's ports no board uses: what a new cable shows up as before it is a board. */
export interface LabSlots { host: string, consoles: Array<{ id: string, label: string }>, usb: Array<{ id: string, label: string }> }
/** A board's lease in the backend, held for whoever holds its lock in boardd. */
export interface LabHolder { holder: string, purpose: string, token: string | null }

/** `notice` gets what a person is asked to do while a board reset by hand waits for them, and null once it is done. */
export type Notice = (message: string | null) => void

/** The relay: restarting boards. */
export interface RelayCapability {
  reset(config: LabConfig, target: BoardTarget, notice?: Notice): Promise<string | void>
  /**
   * Restart the board into its boot ROM's download mode. A backend that only learns which download port is the board's
   * by watching it appear returns that port.
   */
  enterDownload(config: LabConfig, target: BoardTarget, notice?: Notice): Promise<string | void>
  /** Tell the backend that the person did what a waiting reset asked of them. */
  confirm?(config: LabConfig, target: BoardTarget, note: string): Promise<string>
}

/** The serial port. */
export interface SerialCapability {
  /** `history: false` skips the backlog when only new output matters, as for input. */
  open(config: LabConfig, target: BoardTarget, options?: { history?: boolean }): Promise<MuxSession>
}

/** The USB download path. Loading runs from RAM and never flashes. */
export interface DownloadCapability {
  /** Load a file into RAM through the download port and let it run. */
  stage(config: LabConfig, target: BoardTarget, file: BootFile, timeoutMs?: number): Promise<string>
  /** Whether the download port is enumerated. */
  present(config: LabConfig, target: BoardTarget): Promise<boolean>
  /**
   * For a backend that can run a whole RAM boot itself: load the files in order, waiting for the download port between
   * them as `timing` says, in one call. Without it boardd stages file by file.
   */
  boot?(config: LabConfig, target: BoardTarget, files: BootFile[], timing: PortTiming): Promise<string>
}

/** The boards of a backend that lists them itself; the rest register boards through boardd. */
export interface InventoryCapability {
  verify(config: LabConfig): Promise<string>
  devices(config: LabConfig): Promise<LabDevice[]>
  /** For a backend that keeps a board registry: forget a board there. boardd only asks while nobody holds it. */
  remove?(config: LabConfig, device: string): Promise<void>
}

/** For a backend with leases of its own: a lease held for every lock on its boards. */
export interface LeaseCapability {
  /**
   * Take or renew the board's lease for the holder of its boardd lock, and return its token. Given the token of the
   * lease boardd already holds, the lease is kept and only renamed to the new holder. boardd calls it when a lock is
   * taken, handed over or stolen, and again at every sync to keep the lease alive.
   */
  take(config: LabConfig, device: string, holder: LabHolder): Promise<string>
  /** Give the lease back once the board has no holder in boardd. */
  give(config: LabConfig, device: string, token: string): Promise<void>
}

/** For a backend that can find boards itself. */
export interface DiscoveryCapability {
  /**
   * Look for new boards and report them without registering anything; a person reviews them as proposals, and applying
   * one calls `register`. It may reset boards, so boardd only runs it on a person's confirmation while none of the
   * backend's boards is held.
   */
  discover(config: LabConfig, options: LabDiscovery, progress: (line: string) => void): Promise<{ message: string, found: LabFinding[] }>
  /** Register a board a scan found, under `name` (the backend's own name for it). */
  register(config: LabConfig, finding: LabFinding, name: string): Promise<void>
}

/** For a backend that can tell: its free ports, and making boards of them. */
export interface PortsCapability {
  /** Each host's serial consoles and download ports no board uses yet. */
  list(config: LabConfig): Promise<LabSlots[]>
  /** Make a board of a free console and download port, reset by a person (for temporary debugging, say). */
  bind(config: LabConfig, host: string, ports: { console: string, usb: string }, name: string): Promise<void>
}

/** For a backend that knows named builds (SDKs): booting or flashing a board with one, fetching the build itself. */
export interface BuildsCapability {
  boot(config: LabConfig, target: BoardTarget, build: { sdk: string, method: 'load' | 'download', variant: string | null }, progress: (line: string) => void): Promise<string>
}

/** For a backend that can tell when things change. */
export interface NewsCapability {
  /** Follow the news until the returned stop is called; `ended` says it stopped by itself, and boardd follows again at its next sync. */
  watch(config: LabConfig, onNews: (news: LabNews) => void, ended: (reason: string) => void): () => void
}

export interface Backend {
  /** What kind of backend this is, shown on the page. */
  kind: string
  /** Which access settings it uses and what they mean to it; BMC_FIELDS when left out. */
  fields?: LabFields
  /** A line for the settings page on how its boards are reached; a BMC lab's when left out. */
  about?: string
  /** The jump host to use when none is set, from the backend's address. */
  defaultJump?(url: URL): string
  inventory?: InventoryCapability
  relay: RelayCapability
  serial: SerialCapability
  download: DownloadCapability
  lease?: LeaseCapability
  discovery?: DiscoveryCapability
  ports?: PortsCapability
  builds?: BuildsCapability
  news?: NewsCapability
}

/** `user@host` or `user@host:port`, the form of a backend's jump-host setting. */
export const JUMP = /^[A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+(:\d{1,5})?$/

/** The settings a BMC-style lab takes: its web address, an account, and the jump host next to the boards. */
export const BMC_FIELDS: LabFields = {
  url: { label: '后台地址', placeholder: 'http://bmc.example:8080', required: true },
  username: { label: '账号', placeholder: null, required: true },
  password: { label: '密码', placeholder: '后台密码', required: true },
  jump: { label: '跳板机', placeholder: 'user@host', required: false },
}

export const BMC_ABOUT = '开启后 boardd 从实验室后台列出板子，每分钟刷新一次。复位、fastboot 和串口走后台接口，boot、stage 在跳板机上跑 fastboot，命令和本地板子一样。'

/** A device range such as `sub0-* sub1-3`: names or `*` patterns separated by spaces or commas. Empty takes every board. */
export function deviceFilter(text: string | null): (name: string) => boolean {
  const patterns = (text ?? '').split(/[\s,]+/).filter(Boolean)
  if (!patterns.length) return () => true
  const tests = patterns.map(pattern => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\-]/g, '\\$&').replace(/\*/g, '.*')}$`))
  return name => tests.some(test => test.test(name))
}
export const DEVICE_PATTERN = /^[A-Za-z0-9_.*-]+$/
