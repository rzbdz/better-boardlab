/** boardlab CLI. Talks to boardd over its Unix socket; `boardlab serve` runs boardd itself. */
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { BoardsApiError, BoardsClient, DEFAULT_PORT, defaultStateDir, defaultTransport, remoteConfigPath, socketPathFor, transportFor, unixTransport, type RemoteConfig } from '../shared/client.ts'
import type { Board, Scan, State } from '../shared/types.ts'

const USAGE = `用法：boardlab <命令> [参数] [--json] [--as <持有人>]（boards 是它的别名）

  list                                 板子、芯片、槽位和锁
  show <board>                         详情、最近的操作和锁记录
  lock <board> --for <用途> [--wait]    锁没有时间限制；--wait 排队直到拿到
  queue <board> --for <用途>            加入排队，先到先得；轮到你时自动拿到锁
  unqueue <board> | unlock <board>
  steal <board> --reason <原因>         仅限人
  reset <board> | fastboot <board>     需要持有锁
  confirm <board> [<备注>]             由人复位的板子：照提示按了 RESET 之后告诉实验室（不需要锁）
  console <board>[.<die>] [--human]    串口终端：拿着锁时可以直接输入（Ctrl-C 也发给板子），Ctrl-A Ctrl-X 退出（同 picocom）；
                                       --human：人在键盘前，不查锁直接输入（agent 不要用）
  console -i                           用方向键选串口，再确认是不是人
  send <board>[.<die>] <text> [--wait <正则>] [--timeout 10s] [--raw]
  log <board>[.<die>] [--lines 200]
  stage <board>[.<die>] <固件名>       往内存加载 boardd 自带的固件，例如 minor-board-info
  boot <board> --sdk <SDK> [--method load|download] [--variant V] | flash <board> --sdk <SDK>
                                       实验室的板子用 SDK 的产物内存启动或刷机，板子所在主机自己去构建服务器取产物
  boot <board>[.<die>] <固件名|文件>... 按顺序把 FSBL、U-Boot/OpenSBI、内核加载到内存启动，不写板子；
                                       只改内核时：boot <board> fsbl u-boot-opensbi <Image.itb>
  scan [--boards a,b] [--slots 0,1] [--yes]
  proposals [apply|reject] [<id>...|--all] [--name <板名>]   只能复位的槽位上的新板子要用 --name 起名
  ha set <url> [--token-stdin] | ha test | ha on | ha off   验证通过后自动从 HA 同步槽位；off 不再用 HA 控制器、隐藏它的槽位
  slot set <n> --reset-script <文件|-> [--fastboot-script <文件>] [--label <名称>]
                                       自定义槽位；没有 fastboot 脚本就只能复位
  slot remove <n>
  firmware                             列出 boardd 自带的固件（仓库的 firmware/）
  lab discover <实验室> [--yes] [--human [--host <主机>]]
                                       让实验室找新板子（bsp probe，会复位板子），找到的列成改动建议，用 proposals apply
                                       登记（--name 改名）；--human：没接复位线的板子，由人按提示逐块进下载模式
  sdk <操作> …                         SDK：在构建服务器上租源码树、编译、读写文件、跑命令（boardd 那边的 bsp sdk 执行，见 boardlab sdk help）
  bsp <bsp 命令> …                     任何 bsp 命令，在 boardd 那边执行（本机不用装 bsp），例如 boardlab bsp hosts
  registry sdk <操作> … | registry hosts  SDK 目录（SDK、启动和刷机流程、构建服务器）：看、改、回滚，改动推到各板卡主机（见 boardlab registry help）
  slots <实验室>                        实验室里还没有板子用的串口和下载口（新接上的线），按主机列出
  bind <实验室> --host <主机> --console <串口> --usb <下载口> [--name <板名>]
                                       用空闲的串口和下载口登记一块由人复位的板子，临时调试用；默认名 tmp-<主机>-<串口>
  remove <board> | export              实验室的板子在实验室里登记的，remove 会让实验室忘掉它
  serve [--port ${DEFAULT_PORT}] [--host <额外监听地址,…>] [--origin <反向代理的网页地址,…>] [--state-dir <dir>]
        [--config <boardd.json>] [--modules <模块,…>] [--ui <网页目录> | --no-ui]
                                       运行 boardd：装哪些模块和设置见 --config（默认 <state-dir>/boardd.json，没有就全装）；
                                       --ui 换一个网页，--no-ui 只提供 /api

  install [--dir <目录>] | install -g  把随 boardlab 安装的 skill 写到当前目录（SKILL.md 和它用到的文件），给在这里工作的 agent 用；
                                       -g 装进这台机器上每个装了的 agent 的 skill 目录（Claude Code、codex、opencode、hermes），覆盖旧版本
  remote set <ssh://user@host | https://host/boardlab/> [--user <名字>] [--password-stdin] | remote show | remote clear
                                       用别的机器上的 boardd（只通 ssh 的网络用 ssh://）；也可以设 BOARDS_REMOTE

持有人默认是 user:$USER；agent 用 --as claude:<会话> 或环境变量 BOARDS_HOLDER。`

interface Args { positional: string[], flags: Map<string, string | true> }

export function parseArgs(argv: string[]): Args {
  const positional: string[] = []
  const flags = new Map<string, string | true>()
  const booleans = new Set(['json', 'wait', 'yes', 'raw', 'all', 'confirm', 'token-stdin', 'password-stdin', 'help', 'human', 'agents', 'interactive', 'global', 'no-ui'])
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '-i') { flags.set('interactive', true); continue }
    if (arg === '-g') { flags.set('global', true); continue }
    if (!arg.startsWith('--')) { positional.push(arg); continue }
    const [name, inline] = arg.slice(2).split(/=(.*)/s, 2) as [string, string | undefined]
    // `lock --wait` is a switch; `send --wait <pattern>` takes the pattern.
    const isSwitch = booleans.has(name) && !(name === 'wait' && positional[0] === 'send')
    if (inline !== undefined) flags.set(name, inline)
    else if (isSwitch || i + 1 >= argv.length) flags.set(name, true)
    else flags.set(name, argv[++i]!)
  }
  return { positional, flags }
}

export function parseDuration(text: string): number {
  const match = text.match(/^(\d+)(s|m|h)?$/)
  if (!match) throw new Error(`时长格式不对：${text}（例如 30m、2h、90s）`)
  return Number(match[1]) * { s: 1000, m: 60_000, h: 3_600_000 }[(match[2] ?? 'm') as 's' | 'm' | 'h']
}

const splitTarget = (target: string) => { const [board, die] = target.split('.', 2) as [string, string | undefined]; return { board, die } }

/** Lease tokens this user's CLI obtained, so later commands of the same holder can prove the lease. */
class TokenStore {
  constructor(private readonly file: string) {}
  private read(): Record<string, string> { try { return JSON.parse(readFileSync(this.file, 'utf8')) } catch { return {} } }
  private write(data: Record<string, string>) {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    writeFileSync(this.file, JSON.stringify(data, null, 2), { mode: 0o600 })
    chmodSync(this.file, 0o600)
  }
  get(holder: string, board: string) { return this.read()[`${holder} ${board}`] ?? null }
  set(holder: string, board: string, token: string | null) {
    const data = this.read()
    if (token) data[`${holder} ${board}`] = token; else delete data[`${holder} ${board}`]
    this.write(data)
  }
}

/** While the lock is held only this token gets input past the board's serial-mux gate. */
function gateHint(gateToken: string | null) {
  if (gateToken) console.log(`直接用 smtty 输入时带上 --token ${gateToken}（或设 SERIAL_MUX_TOKEN）；不带的只能看输出`)
}

function leaseText(board: Board) {
  const queue = board.waiters.length ? `；排队：${board.waiters.map((waiter, index) => `${index + 1}. ${waiter.holder}`).join(' ')}` : ''
  return board.lease ? `${board.lease.holder} 使用中（${board.lease.purpose}）${queue}` : `空闲${queue}`
}

function printState(state: State) {
  for (const board of state.boards) {
    const place = board.lab ? `[实验室 ${board.lab.id} ${board.lab.device}]` : board.slot === null ? '  -' : `[${board.slot}]`
    console.log(`${place} ${board.name}  ${board.product ?? '型号未知'}  ${leaseText(board)}`)
    for (const chip of board.chips) {
      if (board.lab) { console.log(`      ${chip.die}: 串口 ${chip.serialPath ?? '-'}（实验室那边${chip.online ? '在线' : '没有连上'}）  下载口 ${chip.downloadUsbPath ?? '-'}`); continue }
      console.log(`      ${chip.die}: 串口 ${chip.serialPath ?? '-'}${chip.alias ? `（serial-mux ${chip.alias}${chip.online ? '' : '，未绑定设备'}）` : ''}  下载口 ${chip.downloadUsbPath ?? '-'}${chip.usbId ? ` (${chip.usbId})` : ''}`)
    }
  }
  const empty = (state.slots ?? []).filter(slot => !state.boards.some(board => board.slot === slot.slot))
  for (const slot of empty) console.log(`[${slot.slot}] （空槽位）`)
  if (state.proposals.length) console.log(`\n${state.proposals.length} 条扫描改动建议待确认：boardlab proposals`)
}

function printScan(scan: Scan) {
  console.log(`扫描 ${scan.id.slice(0, 8)}：${scan.status}${scan.message ? `（${scan.message}）` : ''}`)
  for (const row of scan.result) {
    console.log(`  槽位 ${row.slot} ${row.board ?? '（未登记）'}`)
    for (const chip of row.chips) console.log(`    ${chip.die}${chip.pending ? '（待人确认）' : ''}: 串口 ${chip.serialPath ?? '-'}  下载口 ${chip.downloadUsbPath ?? '-'}  型号 ${chip.product ?? '未知'}`)
    for (const flag of row.flags) console.log(`    ! ${flag}`)
  }
}

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await rl.question(`${question} [y/N] `)
  rl.close()
  return /^y(es)?$/i.test(answer.trim())
}

/**
 * `boardlab console -i`: choose a console with the arrow keys (or j/k, or its number), Enter to open, q to cancel;
 * then say whether a person is typing (a person types without the lock).
 */
async function pickConsole(client: BoardsClient, holder: string): Promise<{ target: { board: string, die: string | undefined }, human: boolean } | null> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('console -i 要在终端里用；不在终端时写 boardlab console <板子>')
  const state = await client.state()
  const items = state.boards.flatMap(board => board.chips.map(chip => ({
    target: { board: board.name, die: board.chips.length > 1 ? chip.die : undefined } as { board: string, die: string | undefined },
    label: `${board.name}${board.chips.length > 1 ? `.${chip.die}` : ''}`,
    where: board.lab ? `${chip.serialPath ?? board.lab.device}` : (chip.serialPath ?? '-'),
    who: board.lease ? `${board.lease.holder} 在用（${board.lease.purpose}）` : board.lab?.heldBy ? `实验室里 ${board.lab.heldBy} 在用` : '空闲',
    online: chip.online || !!board.lab,
  })))
  if (!items.length) throw new Error('没有板子')
  const width = Math.max(...items.map(item => item.label.length))
  let at = 0
  const out = process.stdout
  const draw = (first = false) => {
    if (!first) out.write(`\x1b[${items.length + 2}A`)
    out.write('\x1b[2K选串口（↑↓ 或 j/k 移动，回车打开，q 取消）\r\n')
    items.forEach((item, index) => out.write(`\x1b[2K${index === at ? '\x1b[7m❯' : ' '} ${String(index + 1).padStart(2)}. ${item.label.padEnd(width)}  ${item.where}  ${item.who}${item.online ? '' : '  （串口不在线）'}\x1b[0m\r\n`))
    out.write('\x1b[2K\r\n')
  }
  const key = () => new Promise<string>(resolve => process.stdin.once('data', data => resolve(data.toString('utf8'))))
  process.stdin.setRawMode(true)
  process.stdin.resume()
  try {
    draw(true)
    let typed = ''
    for (;;) {
      const k = await key()
      if (k === 'q' || k === '\x03' || k === '\x1b') return null
      if (k === '\x1b[A' || k === 'k') { at = (at + items.length - 1) % items.length; typed = '' }
      else if (k === '\x1b[B' || k === 'j') { at = (at + 1) % items.length; typed = '' }
      else if (/^\d$/.test(k)) { typed += k; const n = Number(typed); if (n >= 1 && n <= items.length) at = n - 1; else typed = k }
      else if (k === '\r' || k === '\n') break
      draw()
    }
    const chosen = items[at]!
    const lease = (await client.board(chosen.target.board)).board.lease
    if (lease?.holder === holder) return { target: chosen.target, human: false }
    if (!holder.startsWith('user:')) return { target: chosen.target, human: false }
    out.write(`${chosen.label}：${lease ? `锁在 ${lease.holder} 手里，` : ''}你是人在键盘前操作吗？是的话不查锁、直接输入 [y/N] `)
    const answer = await key()
    out.write(`${answer.trim() || 'N'}\r\n`)
    return { target: chosen.target, human: /^y/i.test(answer) }
  } finally {
    process.stdin.setRawMode(false)
    process.stdin.pause()
  }
}

/** The commands this CLI implements itself; anything else goes to boardd when it is remote. */
const LOCAL_COMMANDS = new Set(['serve', 'install', 'remote', 'sdk', 'registry', 'bsp', 'list', 'show', 'lock', 'queue', 'unqueue',
  'unlock', 'steal', 'reset', 'fastboot', 'confirm', 'console', 'send', 'log', 'stage', 'flash', 'boot', 'scan', 'proposals', 'ha',
  'slot', 'firmware', 'lab', 'slots', 'bind', 'remove', 'export'])

/** picocom's escape: Ctrl-A, then a command key. */
const ESCAPE = 0x01
const ESCAPE_HELP = '\r\n*** boardlab console: Ctrl-A Ctrl-X（或 Ctrl-Q）退出，Ctrl-A Ctrl-A 发送 Ctrl-A，Ctrl-A Ctrl-H 显示这段帮助 ***\r\n'

/**
 * Keys typed into an interactive console, read the way picocom reads them: Ctrl-A starts a command — Ctrl-X or Ctrl-Q
 * leaves, Ctrl-A sends a Ctrl-A, Ctrl-H shows help — and everything else, Ctrl-C included, goes to the board.
 */
export function consoleKeys(): (chunk: Buffer) => { send: Buffer, quit: boolean, help: boolean } {
  let armed = false
  return chunk => {
    const send: number[] = []
    let quit = false, help = false
    for (const byte of chunk) {
      if (quit) break
      if (armed) {
        armed = false
        if (byte === 0x18 || byte === 0x11) quit = true
        else if (byte === ESCAPE) send.push(ESCAPE)
        else if (byte === 0x08 || byte === 0x7f || byte === 0x3f) help = true
        continue
      }
      if (byte === ESCAPE) armed = true
      else send.push(byte)
    }
    return { send: Buffer.from(send), quit, help }
  }
}

/**
 * `boardlab console`: the chip's serial console as a terminal. Output streams as the board writes it; on a terminal,
 * what you type goes to the board as you type it while you hold the lock (Ctrl-C too), and Ctrl-A Ctrl-X leaves, as in
 * picocom. Without a terminal it only prints the output, until interrupted.
 */
function streamConsole(client: BoardsClient, board: string, die: string | undefined, token: string | null, mine: boolean, human = false): Promise<void> {
  const canType = mine || human
  const tty = process.stdin.isTTY && process.stdout.isTTY
  const path = `/api/console?raw=1&board=${encodeURIComponent(board)}${die ? `&die=${encodeURIComponent(die)}` : ''}`
  return new Promise((resolve, reject) => {
    const req = client.open('GET', path)
    let done = false
    const finish = (error?: Error) => {
      if (done) return
      done = true
      if (tty) { process.stdin.setRawMode(false); process.stdin.pause() }
      req.destroy()
      if (error) reject(error); else resolve()
    }
    req.on('response', response => {
      if (response.statusCode !== 200) {
        let text = ''
        response.on('data', chunk => { text += chunk })
        response.on('end', () => { let message = text; try { message = JSON.parse(text).error ?? text } catch {} ; finish(new Error(message)) })
        return
      }
      const eol = tty ? '\r\n' : '\n'
      let buffer = ''
      response.setEncoding('utf8')
      response.on('data', chunk => {
        buffer += chunk
        let index
        while ((index = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, index); buffer = buffer.slice(index + 2)
          const event = block.match(/^event: (.*)$/m)?.[1]
          const data = block.match(/^data: (.*)$/m)?.[1]
          if (!data) continue
          const value = JSON.parse(data)
          if (event === 'history') {
            process.stdout.write((value as string[]).join(eol) + eol)
            if (tty) process.stdout.write(`\r\n*** ${board}${die ? `.${die}` : ''}：${mine ? '直接输入' : human ? '直接输入（人，不查锁）' : '只读（拿锁后才能输入，人可以加 --human）'}，Ctrl-A Ctrl-X 退出 ***\r\n`)
          } else if (event === 'output') process.stdout.write(value)
          else if (event === 'closed') process.stdout.write(`${eol}[串口关闭：${value}]${eol}`)
        }
      })
      response.on('end', () => finish())
    })
    req.on('error', error => finish(error))
    req.end()
    if (!tty) { process.once('SIGINT', () => finish()); return }
    // Raw mode: Ctrl-C is a key for the board, not a signal for us.
    process.stdin.setRawMode(true)
    process.stdin.resume()
    const keys = consoleKeys()
    let pending = Buffer.alloc(0), sending = false, warned = false
    const flush = async () => {
      if (sending || !pending.length) return
      sending = true
      const data = pending.toString('utf8')
      pending = Buffer.alloc(0)
      try { await client.input(board, { die, data, token, human: human && !mine }) }
      catch (error) {
        if (!warned) { process.stdout.write(`\r\n*** 输入没有送到：${(error as Error).message} ***\r\n`); warned = true }
      } finally { sending = false; void flush() }
    }
    process.stdin.on('data', (chunk: Buffer) => {
      const { send, quit, help } = keys(chunk)
      if (help) process.stdout.write(ESCAPE_HELP)
      if (send.length) {
        if (!canType) { if (!warned) { process.stdout.write('\r\n*** 只读：先 boardlab lock 这块板才能输入（人可以用 --human 直接输入）；Ctrl-A Ctrl-X 退出 ***\r\n'); warned = true } }
        else { pending = Buffer.concat([pending, send]); void flush() }
      }
      if (quit) { process.stdout.write('\r\n*** 已退出串口 ***\r\n'); finish() }
    })
  })
}

/** Where each agent reads skills from, under the home directory; the agent counts as installed when its own directory exists. */
const AGENT_SKILLS: Array<{ agent: string, home: string, skills: string }> = [
  { agent: 'Claude Code', home: '.claude', skills: '.claude/skills' },
  { agent: 'codex', home: '.codex', skills: '.codex/skills' },
  { agent: 'opencode', home: '.config/opencode', skills: '.config/opencode/skill' },
  { agent: 'hermes', home: '.hermes', skills: '.hermes/skills/embedded' },
]

/**
 * `boardlab install [--dir DIR]`: write the boardlab skill that ships with this CLI into the current directory (or DIR),
 * as SKILL.md with the files it refers to, for agents working there. A SKILL.md that is not boardlab's is kept as
 * SKILL.md.bak. `-g` puts it into every installed agent's own skill directory instead (Claude Code, codex, opencode,
 * hermes), replacing an older copy.
 */
function installSkill(dir: string | undefined, agents: boolean, json: boolean) {
  const here = dirname(fileURLToPath(import.meta.url))
  // dist/cli.js and src/cli/main.ts both sit two levels below the checkout or install directory.
  const source = [join(here, '../skills/boardlab'), join(here, '../../skills/boardlab')].find(path => existsSync(join(path, 'SKILL.md')))
  if (!source) throw new Error(`找不到随 boardlab 一起安装的 skill（${join(here, '../skills/boardlab')}）；重新安装 boardlab`)
  const installed: string[] = []
  let backup: string | null = null
  const replaced: string[] = []
  if (agents) {
    const home = process.env.HOME ?? homedir()
    const found = AGENT_SKILLS.filter(item => existsSync(join(home, item.home)))
    if (!found.length) throw new Error(`这台机器上没找到 agent（${AGENT_SKILLS.map(item => `~/${item.home}`).join('、')} 都不存在）；装到当前目录用 boardlab install`)
    for (const item of found) {
      const target = join(home, item.skills)
      mkdirSync(target, { recursive: true })
      // An older copy is replaced, as is the skill's former name `boards`.
      if (existsSync(join(target, 'boardlab')) || existsSync(join(target, 'boards'))) replaced.push(item.agent)
      rmSync(join(target, 'boards'), { recursive: true, force: true })
      rmSync(join(target, 'boardlab'), { recursive: true, force: true })
      cpSync(source, join(target, 'boardlab'), { recursive: true })
      installed.push(`${item.agent}: ${join(target, 'boardlab')}`)
    }
  } else {
    const target = resolve(dir ?? '.')
    mkdirSync(target, { recursive: true })
    const skill = join(target, 'SKILL.md')
    if (existsSync(skill) && !/^name: boardlab$/m.test(readFileSync(skill, 'utf8'))) {
      backup = `${skill}.bak`
      cpSync(skill, backup)
    }
    cpSync(source, target, { recursive: true })
    installed.push(skill)
  }
  if (json) return console.log(JSON.stringify({ installed, replaced, backup }))
  for (const path of installed) console.log(`已安装 boardlab skill -> ${path}`)
  if (replaced.length) console.log(`覆盖了旧版本：${replaced.join('、')}`)
  if (backup) console.log(`原来的 SKILL.md 不是 boardlab 的，备份到 ${backup}`)
}

/** `boardlab remote set <url> [--user U] [--password-stdin]`, `boardlab remote show`, `boardlab remote clear`. */
async function remoteCommand(rest: string[], flags: Map<string, string | true>, json: boolean) {
  const file = remoteConfigPath()
  const sub = rest[0]
  if (sub === 'set') {
    const url = rest[1]
    if (!url) throw new Error('用法：boardlab remote set <ssh://user@host | https://host/boardlab/> [--user <名字>] [--password-stdin]')
    const user = typeof flags.get('user') === 'string' ? flags.get('user') as string : undefined
    const password = flags.has('password-stdin') ? readFileSync(0, 'utf8').trim() : undefined
    const config: RemoteConfig = { url, ...(user ? { user } : {}), ...(password ? { password } : {}) }
    transportFor(config)
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600 })
    chmodSync(file, 0o600)
    const state = await new BoardsClient(transportFor(config)).state()
    return json ? console.log(JSON.stringify({ url, user: user ?? null, boards: state.boards.length })) : console.log(`已连上 ${url}：${state.boards.length} 块板子，你是 ${state.you}`)
  }
  if (sub === 'clear') { if (existsSync(file)) writeFileSync(file, '{}', { mode: 0o600 }); return console.log('已改回本机的 boardd') }
  let config: RemoteConfig | null = null
  try { config = JSON.parse(readFileSync(file, 'utf8')) } catch {}
  const url = process.env.BOARDS_REMOTE ?? config?.url ?? null
  return json ? console.log(JSON.stringify({ url, user: config?.user ?? null })) : console.log(url ? `远程 boardd：${url}${config?.user ? `（${config.user}）` : ''}${process.env.BOARDS_REMOTE ? '（来自 BOARDS_REMOTE）' : ''}` : '用本机的 boardd')
}

/**
 * `boardlab sdk <bsp sdk arguments>`: SDK work on the build servers, run by boardd's bsp. Local files given to `put` are
 * sent first, and `get -o FILE` comes back into FILE. Global options (--json, --as) go before `sdk`.
 */
async function sdkCommand(client: BoardsClient, raw: string[], json: boolean) {
  const args = [...raw]
  if (!args.length || args[0] === 'help' || args[0] === '--help') {
    console.log(`用法：boardlab sdk <操作> …，和 bsp sdk 一样（由 boardd 那边的 bsp 执行）：
  list | show <sdk> | status <sdk> | plan <sdk> [<组件>] [--boot load|download]
  acquire <sdk> --task <名字> | release <sdk> | build <sdk> <组件> [--clean] [--no-wait] | jobs <sdk> | job <sdk> <id> [--follow]
  exec <sdk> [--cwd DIR] -- <命令> | get <sdk> <路径> [-o 本机文件] | put <sdk> <路径> <本机文件>`)
    return
  }
  if (args[0] === 'put' && args[3] && args[3] !== '-') args[3] = `@${await client.sendFile(resolve(args[3]))}`
  const out = args.findIndex((arg, index) => index > 0 && ['-o', '--output'].includes(args[index - 1]!))
  const target = out >= 0 ? resolve(args[out]!) : null
  if (out >= 0) args[out] = '@download'
  const result = await client.sdk(args, json, (stream, text) => (stream === 'stdout' ? process.stdout : process.stderr).write(text))
  if (target && result.download) await client.fetchFile(result.download, target)
  process.exitCode = result.code
}

/**
 * `boardlab registry sdk <bsp catalog arguments>`: the SDK catalog the registry keeps and hands to every board host —
 * SDKs with their load and flash recipes, build servers, families. Run by boardd's bsp; `-f FILE` is sent from here,
 * `get -o FILE` comes back here. `boardlab registry hosts` shows the hosts and the catalog revision each has.
 */
async function registryCommand(client: BoardsClient, raw: string[], json: boolean) {
  const [what, ...rest] = raw.filter(arg => arg !== '--json')
  if (what === 'hosts') return runCatalog(client, ['status'], json)
  if (what === 'refresh') return runCatalog(client, ['refresh'], json)
  if (what !== 'sdk' || !rest.length || rest[0] === 'help' || rest[0] === '--help') {
    console.log(`用法：
  boardlab registry hosts                              板卡主机、各自拿到的 SDK 目录版本，以及被目录盖住、没有生效的本地改动
  boardlab registry refresh                            清掉所有缓存的目录副本（boardd 这边和每台主机），马上重新拿，列出每台主机的版本
  boardlab registry sdk list [--kind sdk|family|server|workspace]
  boardlab registry sdk get <sdk> [-o 文件]            文档（YAML）；-o 写到文件，第一行记着版本号，改完原样 put 回去
  boardlab registry sdk put <sdk> -f 文件 [--check] [-m 说明] [--force]
                                                       新增或修改；整个目录带着这个改动加载、所有 ready 的启动流程都排一遍，不通过就不写
  boardlab registry sdk recipe <sdk> load|download -f 文件 [--check] [-m 说明]
                                                       只改一个启动方式（load 内存启动 / download 刷机）：步骤列表，或 {status, steps, notes, variants}
  boardlab registry sdk rm <sdk> --base <版本> | history <sdk> | rollback <sdk> <版本> | import | status
  文档也可以是 family/<id>、server/<id>、workspace/<id>。改动立刻推到各板卡主机，不用重启；谁改的、为什么，都记在 history 里。`)
    return
  }
  return runCatalog(client, rest, json)
}

async function runCatalog(client: BoardsClient, raw: string[], json: boolean) {
  const args = [...raw]
  // A file given with -f is sent to boardd first (stdin is read here for -f -).
  const file = args.findIndex((arg, index) => index > 0 && ['-f', '--file'].includes(args[index - 1]!))
  if (file >= 0) {
    let path = resolve(args[file]!)
    if (args[file] === '-') {
      path = join(mkdtempSync(join(tmpdir(), 'boardlab-')), 'stdin.yaml')
      writeFileSync(path, readFileSync(0))
    }
    args[file] = `@${await client.sendFile(path)}`
  }
  const out = args.findIndex((arg, index) => index > 0 && ['-o', '--output'].includes(args[index - 1]!))
  const target = out >= 0 ? resolve(args[out]!) : null
  if (out >= 0) args[out] = '@download'
  const result = await client.sdk(args, json, (stream, text) => (stream === 'stdout' ? process.stdout : process.stderr).write(text), 'catalog')
  if (target && result.download) await client.fetchFile(result.download, target)
  process.exitCode = result.code
}

export async function main(argv: string[]) {
  const { positional, flags } = parseArgs(argv)
  const [command, ...rest] = positional
  const json = flags.has('json')
  const flag = (name: string) => { const value = flags.get(name); return typeof value === 'string' ? value : undefined }
  const out = (value: unknown, text: () => void) => json ? console.log(JSON.stringify(value, null, 2)) : text()
  if (!command) return console.log(USAGE)

  const stateDir = resolve(flag('state-dir') ?? defaultStateDir())
  if (command === 'install') return installSkill(flag('dir'), flags.has('global') || flags.has('agents'), json)
  if (command === 'serve') {
    const { startBoardd } = await import('../server/main.ts')
    const here = dirname(fileURLToPath(import.meta.url))
    // The default UI built with boardlab, another one given, or none (an API-only boardd).
    const uiDir = flags.has('no-ui') ? null : flag('ui') ? resolve(flag('ui')!) : [join(here, 'ui'), join(here, '../../dist/ui')].find(dir => existsSync(join(dir, 'index.html'))) ?? null
    // dist/ and src/cli/ both sit at the repository root.
    const firmwareDir = [join(here, '../firmware'), join(here, '../../firmware')].find(dir => existsSync(join(dir, 'firmware.json')))
    const hosts = (flag('host') ?? process.env.BOARDS_HOSTS)?.split(',').map(host => host.trim()).filter(Boolean)
    // The bsp client: $BOARDS_BSP, else the bsp submodule in this checkout, else `bsp` on PATH.
    const bspBin = process.env.BOARDS_BSP ?? [join(here, '../vendor/bsp-dev-loop/bin/bsp'), join(here, '../../vendor/bsp-dev-loop/bin/bsp')].find(file => existsSync(file))
    const origins = (flag('origin') ?? process.env.BOARDS_ORIGINS)?.split(',').map(origin => origin.trim()).filter(Boolean)
    // boardd runs this same CLI for older clients' unknown commands (POST /api/cli).
    const cli = process.argv[1] && existsSync(process.argv[1]) ? realpathSync(process.argv[1]) : undefined
    const modules = flag('modules')?.split(',').map(id => id.trim()).filter(Boolean)
    const boardd = await startBoardd({ stateDir, port: flag('port') ? Number(flag('port')) : undefined, hosts, origins, uiDir, firmwareDir, bspBin, cli, config: flag('config'), modules })
    console.log(`boardd 已启动：${boardd.hosts.map(host => `http://${host}:${boardd.port}/`).join('  ')}  socket ${socketPathFor(stateDir)}${boardd.uiDir ? '' : flags.has('no-ui') ? '（不带网页）' : '（网页未构建）'}`)
    console.log(`模块：${boardd.lab.modules().map(item => item.id).join(', ') || '（无）'}${boardd.config.source ? `（配置 ${boardd.config.source}）` : ''}`)
    const stop = async () => { await boardd.close(); process.exit(0) }
    process.on('SIGINT', stop); process.on('SIGTERM', stop)
    return
  }

  if (command === 'remote') return remoteCommand(rest, flags, json)
  // Run by boardd for a client (BOARDS_PROXIED): always against that boardd's own socket.
  const transport = flag('state-dir') || process.env.BOARDS_PROXIED ? unixTransport(socketPathFor(stateDir)) : defaultTransport(socketPathFor(stateDir))
  // Through a remote boardd you are the person it knows you as (your login there).
  const holder = flag('as') ?? process.env.BOARDS_HOLDER ?? `user:${transport.person ?? process.env.USER ?? 'unknown'}`
  const client = new BoardsClient(transport, holder)
  // A remote boardd's lease tokens are kept with this user's configuration, not in a state directory.
  const tokens = new TokenStore(client.transport.label.startsWith('/') ? join(stateDir, 'cli-tokens.json') : join(dirname(remoteConfigPath()), 'tokens.json'))
  const target = rest[0] ? splitTarget(rest[0]) : null
  const need = () => { if (!target) throw new Error('缺少板名'); return target }
  const token = () => tokens.get(holder, need().board)

  // A remote boardd may be newer than this CLI: its help, and any command this CLI does not know, come from it.
  const remote = !client.transport.label.startsWith('/')
  if (remote && !process.env.BOARDS_PROXIED && (command === 'help' || flags.has('help') || !LOCAL_COMMANDS.has(command))) {
    const args = argv.filter(arg => arg !== '--json' && !arg.startsWith('--as') && arg !== flag('as'))
    try {
      const result = await client.proxy(command === 'help' || flags.has('help') ? ['help'] : args, json, (stream, text) => (stream === 'stdout' ? process.stdout : process.stderr).write(text))
      process.exitCode = result.code
      return
    } catch (error) {
      // An older boardd does not run commands for clients: fall back to what this CLI knows.
      if (!(error instanceof BoardsApiError && (error.status === 404 || error.status === 501))) throw error
      if (command === 'help' || flags.has('help')) return console.log(USAGE)
    }
  }
  if (command === 'help' || flags.has('help')) return console.log(USAGE)
  if (command === 'sdk') return sdkCommand(client, argv.slice(argv.indexOf('sdk') + 1), json)
  if (command === 'registry') return registryCommand(client, argv.slice(argv.indexOf('registry') + 1), json)
  if (command === 'bsp') {
    // Any bsp command, run by boardd's bsp: the whole lab without installing or configuring bsp here.
    const args = argv.slice(argv.indexOf('bsp') + 1).filter(arg => arg !== '--json')
    if (!args.length) return console.log('用法：boardlab bsp <bsp 的命令和参数>，例如 boardlab bsp hosts、boardlab bsp dut status <dut>、boardlab bsp job get <id> -r <主机>\n经 boardd 那边的 bsp 执行；拿板子请用 boardlab lock（直接在 bsp 里租的板子在 boardlab 里显示为实验室占用）。')
    const result = await client.sdk(args, json, (stream, text) => (stream === 'stdout' ? process.stdout : process.stderr).write(text), 'raw')
    process.exitCode = result.code
    return
  }
  switch (command) {
    case 'list': { const state = await client.state(); return out(state, () => printState(state)) }
    case 'show': {
      const detail = await client.board(need().board)
      return out(detail, () => {
        printState({ boards: [detail.board], slots: [], proposals: [], now: new Date().toISOString() } as unknown as State)
        if (detail.board.notes) console.log(`\n备注：\n${detail.board.notes}`)
        console.log('\n最近操作：')
        for (const action of detail.actions.slice(0, 15)) console.log(`  ${action.at}  ${action.actor}  ${action.kind}${action.detail ? ` ${action.detail}` : ''}${action.ok ? '' : `  失败：${action.message}`}`)
      })
    }
    case 'lock': {
      const purpose = flag('for')
      if (!purpose) throw new Error('请用 --for 写明用途')
      if (flags.has('wait') && !json) console.error(`排队等待 ${need().board} …`)
      const abort = new AbortController()
      process.once('SIGINT', () => abort.abort())
      const result = await client.lock(need().board, purpose, flags.has('wait') ? 'wait' : 'none', abort.signal)
      tokens.set(holder, need().board, result.token)
      return out(result, () => { console.log(`已拿到 ${need().board} 的锁，用完请 boardlab unlock ${need().board}`); gateHint(result.gateToken) })
    }
    case 'queue': {
      const purpose = flag('for')
      if (!purpose) throw new Error('请用 --for 写明用途')
      const result = await client.lock(need().board, purpose, 'join')
      if (result.token) tokens.set(holder, need().board, result.token)
      return out(result, () => { console.log(result.lease ? `${need().board} 空闲，已直接拿到锁` : `已排队，第 ${result.queued!.position} 位；轮到你时自动拿到锁，再运行 boardlab lock 取凭证`); gateHint(result.gateToken) })
    }
    case 'unqueue': await client.unqueue(need().board); return out({ ok: true }, () => console.log(`已退出 ${need().board} 的排队`))
    case 'unlock': {
      await client.unlock(need().board, token())
      tokens.set(holder, need().board, null)
      return out({ ok: true }, () => console.log(`已释放 ${need().board}`))
    }
    case 'steal': {
      const reason = flag('reason')
      if (!reason) throw new Error('抢锁要用 --reason 写明原因')
      const result = await client.steal(need().board, reason)
      tokens.set(holder, need().board, result.token)
      return out(result, () => { console.log(`已抢到 ${need().board} 的锁`); gateHint(result.gateToken) })
    }
    case 'reset': await client.reset(need().board, token()); return out({ ok: true }, () => console.log(`${need().board} 已复位`))
    case 'fastboot': await client.fastboot(need().board, token()); return out({ ok: true }, () => console.log(`${need().board} 已进入 fastboot`))
    case 'confirm': { const result = await client.confirm(need().board, rest.slice(1).join(' ')); return out(result, () => console.log(result.message)) }
    case 'console': {
      let picked = target
      let human = flags.has('human')
      if (flags.has('interactive') || !target) {
        const choice = await pickConsole(client, holder)
        if (!choice) return
        picked = choice.target
        human = choice.human
      }
      if (human && !holder.startsWith('user:')) throw new Error(`--human 只给人用；现在的身份是 ${holder}（agent 要先 boardlab lock）`)
      // People who locked the board on the page hold it by name, without a token here.
      const lease = (await client.board(picked!.board)).board.lease
      return streamConsole(client, picked!.board, picked!.die, tokens.get(holder, picked!.board), lease?.holder === holder, human)
    }
    case 'send': {
      const text = rest[1]
      if (text === undefined) throw new Error('缺少要发送的内容')
      const result = await client.send(need().board, {
        die: need().die, text, newline: !flags.has('raw'), wait: flag('wait'), timeoutMs: flag('timeout') ? parseDuration(flag('timeout')!) : undefined, token: token(),
      })
      out(result, () => process.stdout.write(result.output + (result.output.endsWith('\n') ? '' : '\n')))
      if (flag('wait') && !result.matched) process.exitCode = 2
      return
    }
    case 'log': { const result = await client.log(need().board, need().die, Number(flag('lines') ?? 200)); return out(result, () => console.log(result.lines.join('\n'))) }
    case 'stage': {
      if (!rest[1]) throw new Error('缺少固件名，例如 minor-board-info')
      const result = await client.stage(need().board, rest[1], need().die, token())
      return out(result, () => console.log(result.output))
    }
    case 'flash':
    case 'boot': {
      // With --sdk the lab boots or flashes the board with an SDK's build, fetching it itself (remote download).
      if (flag('sdk') || command === 'flash') {
        if (!flag('sdk')) throw new Error('用法：boardlab flash <board> --sdk <SDK> [--variant V]')
        const method = command === 'flash' || flag('method') === 'download' ? 'download' : 'load'
        if (!json) console.error(`${need().board}：${method === 'download' ? '刷机' : '内存启动'} ${flag('sdk')}，板子所在主机自己从构建服务器取产物…`)
        const result = await client.bootSdk(need().board, { sdk: flag('sdk')!, method, variant: flag('variant') }, token())
        return out(result, () => console.log(result.output))
      }
      const files = rest.slice(1)
      if (!files.length) throw new Error('缺少启动文件，例如 boardlab boot com260 fsbl u-boot-opensbi Image.itb')
      // Bare names like fsbl are boardd's own firmware; anything with a dot or slash is a file here. A remote boardd
      // cannot read this machine's files, so they are sent to it first (once per content).
      const remote = !client.transport.label.startsWith('/')
      const args = await Promise.all(files.map(async file => {
        if (/^[a-z0-9][a-z0-9-]*$/.test(file)) return file
        if (!remote) return resolve(file)
        return client.sendFile(resolve(file), size => { if (!json) console.error(`已传 ${file}（${size} 字节）`) })
      }))
      const result = await client.boot(need().board, args, need().die, token())
      return out(result, () => console.log(result.output))
    }
    case 'scan': {
      const list = (name: string) => flag(name)?.split(',').map(item => item.trim()).filter(Boolean)
      const scope = { boards: list('boards'), slots: list('slots')?.map(Number) }
      if (!flags.has('yes') && !(await confirm(`扫描会逐个按 fastboot、往内存加载诊断镜像并复位${scope.boards ? ` ${scope.boards.join(', ')}` : scope.slots ? `槽位 ${scope.slots.join(', ')}` : '所有槽位'}。继续？`))) {
        throw new Error('扫描需要确认（交互确认或 --yes）')
      }
      let scan = await client.scan({ ...scope, confirmed: true })
      let shown = 0
      while (scan.status === 'running') {
        await new Promise(done => setTimeout(done, 1000))
        scan = await client.scanStatus(scan.id)
        if (!json) for (const step of scan.steps.slice(shown)) console.error(`  ${step.slot === null ? '' : `[${step.slot}] `}${step.summary}`)
        shown = scan.steps.length
      }
      out(scan, () => printScan(scan))
      if (scan.status !== 'done') process.exitCode = 1
      return
    }
    case 'proposals': {
      const state = await client.state()
      const decision = rest[0]
      if (decision !== 'apply' && decision !== 'reject') {
        return out(state.proposals, () => state.proposals.length
          ? state.proposals.forEach(item => console.log(`${item.id.slice(0, 8)}  ${item.change.lab ? `[实验室 ${String(item.change.lab)}] 建议名 ${String(item.change.name)}，` : `[${item.slot}] `}${item.summary}`))
          : console.log('没有待确认的改动建议'))
      }
      const ids = flags.has('all') ? state.proposals.map(item => item.id) : rest.slice(1).map(prefix => {
        const found = state.proposals.filter(item => item.id.startsWith(prefix))
        if (found.length !== 1) throw new Error(`找不到唯一的建议：${prefix}`)
        return found[0]!.id
      })
      const name = flag('name')
      if (name && ids.length !== 1) throw new Error('--name 只能配一条建议')
      await client.resolveProposals(ids, decision, name ? { [ids[0]!]: name } : undefined)
      return out({ ok: true }, () => console.log(`已${decision === 'apply' ? '应用' : '拒绝'} ${ids.length} 条建议`))
    }
    case 'ha': {
      const sub = rest[0]
      if (sub === 'set') {
        if (!rest[1]) throw new Error('缺少 Home Assistant 地址')
        const secret = flags.has('token-stdin') ? readFileSync(0, 'utf8').trim() : undefined
        const result = await client.configureHa(rest[1], secret)
        return out(result, () => console.log(result.verifyOk ? `已连接：${result.verifyMessage}` : `保存了，但验证失败：${result.verifyMessage}`))
      }
      if (sub === 'on' || sub === 'off') { const result = await client.setHaEnabled(sub === 'on'); return out(result, () => console.log(`Home Assistant 已${result.enabled ? '开启' : '关闭'}`)) }
      if (sub === 'test') { const result = await client.testHa(); return out(result, () => console.log(result.verifyOk ? `正常：${result.verifyMessage}` : `失败：${result.verifyMessage}`)) }
      throw new Error('ha 子命令：set、test、on、off')
    }
    case 'slot': {
      const sub = rest[0]
      const slot = Number(rest[1])
      if ((sub !== 'set' && sub !== 'remove') || !Number.isInteger(slot)) throw new Error('slot 子命令：set <n> --reset-script <文件>、remove <n>')
      if (sub === 'remove') { await client.removeScriptSlot(slot); return out({ ok: true }, () => console.log(`已删除槽位 ${slot}`)) }
      const script = (path: string | undefined) => path === undefined ? null : readFileSync(path === '-' ? 0 : path, 'utf8')
      const resetScript = script(flag('reset-script'))
      if (!resetScript) throw new Error('请用 --reset-script 给出复位脚本（- 表示从标准输入读）')
      const saved = await client.saveScriptSlot({ slot, label: flag('label') ?? null, resetScript, fastbootScript: script(flag('fastboot-script')) })
      return out(saved, () => console.log(`已保存槽位 ${slot}${saved.canFastboot ? '' : '（只能复位）'}`))
    }
    case 'firmware': {
      const { firmware } = await client.state()
      return out(firmware, () => console.log(firmware.map(item => `${item.soc}\t${item.purpose}\t${item.path}\t${item.sha256.slice(0, 16)}…${item.note ? `\t${item.note}` : ''}`).join('\n') || '没有自带固件'))
    }
    case 'lab': {
      if (rest[0] !== 'discover' || !rest[1]) throw new Error('lab 子命令：discover <实验室>')
      if (!flags.has('yes') && !(await confirm(`发现板子可能复位实验室 ${rest[1]} 里的板子。继续？`))) throw new Error('发现板子需要确认（交互确认或 --yes）')
      const result = await client.discoverLab(rest[1], { human: flags.has('human'), host: flag('host') })
      return out(result, () => console.log(`${result.message}${result.proposals ? '\n用 boardlab proposals 查看，boardlab proposals apply <id> [--name <板名>] 登记' : ''}`))
    }
    case 'slots': {
      if (!rest[0]) throw new Error('缺少实验室名，例如 boardlab slots bsp')
      const ports = await client.labSlots(rest[0])
      const slots = ports.hosts
      return out(ports, () => {
        if (ports.error) console.log(`问不到实验室：${ports.error}`)
        for (const host of slots) {
          console.log(`${host.host}：${host.consoles.length || host.usb.length ? '' : '没有空闲端口'}`)
          for (const con of host.consoles) console.log(`  串口 ${con.id}  ${con.label}`)
          for (const usb of host.usb) console.log(`  下载口 ${usb.id}  ${usb.label}`)
        }
        if (!slots.length) console.log('实验室没有报告主机')
      })
    }
    case 'bind': {
      if (!rest[0]) throw new Error('用法：boardlab bind <实验室> --host <主机> --console <串口> --usb <下载口> [--name <板名>]')
      const result = await client.bindLab(rest[0], { host: flag('host') ?? '', console: flag('console') ?? '', usb: flag('usb') ?? '', name: flag('name') })
      return out(result, () => console.log(`已登记 ${result.board}（由人复位：复位时按提示操作，再 boardlab confirm ${result.board}）`))
    }
    case 'remove': await client.removeBoard(need().board); return out({ ok: true }, () => console.log(`已移除 ${need().board}`))
    case 'export': return process.stdout.write(await client.exportToml())
    default: throw new Error(`未知命令：${command}\n\n${USAGE}`)
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof BoardsApiError || error instanceof Error ? error.message : String(error))
    process.exit(error instanceof BoardsApiError && error.status === 423 ? 3 : 1)
  })
}
