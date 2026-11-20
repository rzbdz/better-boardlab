/**
 * Following a board host's job again after boardd lost the command that started it (boardd restarted mid-flash): a
 * run reports the job its progress names as its handle, and `followJob` reads that job on its host until it ends.
 */
import { CancelledError } from 'boardlab-core/core/errors.ts'
import type { RunReport } from 'boardlab-core/core/backend.ts'
import { jobIn } from './process.ts'

/** A job on a host, as a run's handle: opaque to boardd, read back only here. */
interface JobHandle { job: string, host: string | null }

/** How long one `job get` waits for news on the host. */
const WAIT_S = 30

/** Progress lines that also report the first host job they name as the run's handle. */
export function reportingJob(progress: (line: string) => void, report?: RunReport): (line: string) => void {
  let reported = false
  return line => {
    const job = reported ? null : jobIn(line)
    if (job) { reported = true; report?.handle(JSON.stringify({ job: job.id, host: job.host } satisfies JobHandle)) }
    progress(line)
  }
}

/** A host job's state as `job get` reports it. */
interface JobView { status: 'running' | 'succeeded' | 'failed' | 'cancelled', lines?: string[], next?: number, error?: { message?: string } | null }

/**
 * Follow the job `handle` names to its end: its lines go to `progress`, and it ends as the job did (its lines when
 * it succeeded, an error when it failed, a CancelledError when it was cancelled). `get` runs `job get` on the job's host.
 */
export async function followJob(handle: string, progress: (line: string) => void,
  get: (args: string[], timeoutMs: number, host: string | undefined) => Promise<JobView>): Promise<string> {
  let parsed: JobHandle
  try { parsed = JSON.parse(handle) } catch { throw new Error(`认不出这个主机任务：${handle}`) }
  if (!parsed?.job) throw new Error(`认不出这个主机任务：${handle}`)
  const lines: string[] = []
  for (let since = 0; ;) {
    const view = await get(['job', 'get', parsed.job, '--since', String(since), '--wait', String(WAIT_S)], (WAIT_S + 60) * 1000, parsed.host ?? undefined)
    for (const line of view.lines ?? []) { lines.push(line); progress(line) }
    since = view.next ?? since + (view.lines?.length ?? 0)
    if (view.status === 'running') continue
    if (view.status === 'succeeded') return lines.join('\n')
    if (view.status === 'cancelled') throw new CancelledError(`已取消：主机上的任务 ${parsed.job} 被取消了`)
    throw new Error(`主机上的任务 ${parsed.job} 失败了：${view.error?.message ?? view.status}`)
  }
}
