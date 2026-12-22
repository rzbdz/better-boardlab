/**
 * `boardlab serial`: a chip's serial line speed and the one-shot switch under the board's lock. The backend decides
 * which speeds it supports, configures and verifies them, and rolls back on failure; this command only shows what it
 * reports and passes a requested speed along.
 */
import type { Command, CommandGroup } from '../command.ts'

const commands: Command[] = [
  {
    name: 'serial',
    usage: [
      'serial <board>[.<die>]\t串口波特率：当前值、常用值和这个后端能不能切换（只读）',
      'serial <board>[.<die>] <波特率>\t切换串口波特率（一次切换；要拿锁；配置并验证新速率，失败会回滚到旧值，串口日志不截断）',
      'serial <board>[.<die>] --boot N\t看串口最近 N 次启动的日志（同 logs --boot N）',
    ],
    async run({ client, args, flag, flags, out, target, token }) {
      const { board, die } = target()
      if (flags.has('boot') && flag('boot') === undefined) throw new Error('--boot 要写正整数：缺少 N')
      const boot = flag('boot')
      if (boot !== undefined) {
        if (args[1] !== undefined) throw new Error('--boot 只看日志，和波特率参数不能一起用')
        if (!/^[1-9]\d*$/.test(boot)) throw new Error(`--boot 要写正整数：${boot}`)
        const result = await client.logs(board, { die, boot: Number(boot) })
        return out(result, () => { for (const line of result.lines) console.log(line) })
      }
      if (args[1] === undefined) {
        const { serial } = await client.serialConfig(board, die)
        return out(serial, () => {
          console.log(`${board}.${serial.die}：当前 ${serial.baud} baud${serial.supported ? '' : `（不能切换：${serial.reason ?? '这个后端不支持'}）`}`)
          if (serial.supported) console.log(`  常用：${serial.presets.join('、')}`)
        })
      }
      const baud = Number(args[1])
      if (!Number.isInteger(baud) || baud <= 0) throw new Error(`波特率要是正整数：${args[1]}`)
      const { serial } = await client.setSerialBaud(board, baud, die, token())
      out(serial, () => {
        if (serial.verified) { console.log(`${serial.board}.${serial.die}：已切换到 ${serial.baud} baud（${serial.previous} → ${serial.baud}）`); return }
        console.error(`${serial.board}.${serial.die}：${serial.message}${serial.rolledBack ? `；已回滚到 ${serial.previous} baud` : ''}`)
      })
      if (!serial.verified) process.exitCode = 1
    },
  },
]

export const serialCommands: CommandGroup = {
  id: 'serial', title: '串口配置', summary: '串口波特率：查看当前值、切换（验证、失败回滚）',
  commands,
}
