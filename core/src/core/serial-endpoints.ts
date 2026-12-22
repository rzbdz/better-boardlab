/**
 * The serial configuration endpoints: reading a chip's current line speed and switching it once under the board's
 * lock. The backend reports what it supports; a backend without the capability answers as unsupported without
 * affecting its console or log.
 */
import { required, type Endpoint } from './api.ts'
import type { BoardLab } from './lab.ts'

export function serialEndpoints(lab: BoardLab): Endpoint[] {
  const token = (body: any) => typeof body?.token === 'string' ? body.token : null
  return [
    {
      method: 'GET', path: '/api/serial/config',
      about: '一块板子的串口配置：当前波特率、能不能切换、常用值（只读；不支持的板子返回 supported=false 和原因）',
      handle: async ({ query }) => ({ serial: await lab.serial.config(required(query.get('board'), 'board'), query.get('die') ?? undefined) }),
    },
    {
      method: 'POST', path: '/api/serial/config',
      about: '切换一块板子某个串口芯片的波特率（一次切换；要拿板子的锁；后端配置并验证新速率，失败回滚旧速率；串口日志保持不断）',
      handle: async ({ body, caller, signal }) => {
        const board = required(body.board, 'board')
        const result = await lab.serial.setBaud(board, { holder: caller.holder, token: token(body) }, { baud: body.baud, die: body.die, signal })
        return { serial: result }
      },
    },
  ]
}
