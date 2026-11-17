/**
 * A board's console when it is not serial-mux: the provider serves plain bytes on its own socket (a trace channel
 * over a debug adapter, a network console), and `boardctrl dut pipe` carries them here. serial-mux consoles keep
 * their protocol session (`muxSession`); this one has no handshake and no backlog — what it prints is what comes.
 */
import type { Duplex } from 'node:stream'
import type { ConsoleSession } from 'boardlab-core/core/console.ts'

/** A console of raw bytes over `boardctrl dut pipe`, from the moment the pipe is open. */
export function rawSession(stream: Duplex, options: { alias: string, transport: string }): ConsoleSession {
  const outputs = new Set<(data: Buffer) => void>()
  const closes: Array<(reason: string) => void> = []
  let closed = false
  const end = (reason: string) => { if (closed) return; closed = true; closes.forEach(fn => fn(reason)) }
  stream.on('data', (chunk: Buffer) => outputs.forEach(fn => fn(chunk)))
  stream.on('error', error => end(error.message))
  stream.on('close', () => end('closed'))
  stream.on('end', () => end('closed'))
  return {
    hello: { alias: options.alias, device: null, baud: 0, transport: options.transport },
    history: [],
    send: data => { stream.write(Buffer.from(data)) },
    onOutput: listener => { outputs.add(listener); return () => outputs.delete(listener) },
    onClose: listener => { closes.push(listener) },
    close: () => { stream.end(); stream.destroy() },
  }
}
