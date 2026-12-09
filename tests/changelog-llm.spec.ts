/**
 * `scripts/changelog-llm.mjs`: a release's notes written from its commits by a model. A release is never blocked on the
 * network — an endpoint that never answers must fail in time, so `release.mjs` can fall back to the subjects — and it
 * must say when it fails, so nobody mistakes a commit list for written notes.
 *
 * The endpoint is a real HTTP server in this process: the script is run as the release builder runs it.
 */
import { describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { join } from 'node:path'

const script = join(import.meta.dirname, '../scripts/changelog-llm.mjs')

/** Run the script against `url` (a fake endpoint), as release.mjs does. */
function run(url: string, env: Record<string, string> = {}) {
  return new Promise<{ code: number, out: string }>(resolve => execFile(process.execPath, [script, 'HEAD~1', 'HEAD'], {
    cwd: join(import.meta.dirname, '..'),
    env: { ...process.env, CHANGELOG_LLM_URL: url, CHANGELOG_LLM_MODEL: 'test-model', CHANGELOG_LLM_KEY: '', ...env },
    timeout: 30_000,
  }, (error, stdout, stderr) => resolve({ code: error ? Number((error as { code?: number }).code ?? 1) : 0, out: stdout + stderr })))
}

/** An endpoint answering `answer`; `never` holds every request without answering, as a stalled model would. */
async function endpoint(answer: (body: string) => { status?: number, content?: string } | 'never') {
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', chunk => { body += chunk }).on('end', () => {
      const told = answer(body)
      if (told === 'never') return
      response.statusCode = told.status ?? 200
      response.setHeader('content-type', 'application/json')
      response.end(told.content ?? JSON.stringify({ choices: [{ message: { content: '- a change' } }] }))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`
  return { url, close: () => { server.closeAllConnections(); server.close() } }
}

describe('release notes from the commits', () => {
  it('prints what the model wrote, without the code fences it may wrap it in', async () => {
    let asked: { model?: string, messages?: Array<{ role: string, content: string }> } = {}
    const api = await endpoint(body => {
      asked = JSON.parse(body)
      return { content: JSON.stringify({ choices: [{ message: { content: '```markdown\n- Wide fields fill their row again\n```' } }] }) }
    })
    try {
      const done = await run(api.url)
      expect(done.code).toBe(0)
      expect(done.out.trim()).toBe('- Wide fields fill their row again')
      // The commits themselves are what the model is given: not a summary of them.
      expect(asked.model).toBe('test-model')
      expect(asked.messages?.[1]?.content).toMatch(/^Commits HEAD~1\.\.HEAD, oldest first:/)
    } finally { api.close() }
  })

  it('asks for a few short highlights clustered by change, then one general closing line', async () => {
    let asked: { messages?: Array<{ role: string, content: string }> } = {}
    const api = await endpoint(body => {
      asked = JSON.parse(body)
      return {}
    })
    try {
      await run(api.url)
      const system = asked.messages?.[0]?.content ?? ''
      // The shape the owner asked for: a handful of one-change sentences, not a bullet per commit and not a wall.
      expect(system).toMatch(/at most five paragraphs/i)
      expect(system).toMatch(/exactly ONE short\s+sentence/i)
      // The leftover changes fold into one broad closing line, never an enumeration.
      expect(system).toMatch(/plus other fixes and improvements/i)
      expect(system).toMatch(/folds in every other\s+user-visible change without naming any of them/i)
      // A feature and its follow-up fixes are one paragraph: the timestamp cluster is the worked example.
      expect(system).toMatch(/ten commits about how a console line's time/)
      expect(system).toMatch(/Optimize the console timestamp display effect/)
      // No category tag in the output.
      expect(system).toMatch(/no bullet list/i)
      expect(system).toMatch(/Never lead with a label[^\n]*\n"Feature:", "Fix:", "UI:"/)
    } finally { api.close() }
  })

  it('fails in time on an endpoint that never answers, rather than hanging the release', async () => {
    const api = await endpoint(() => 'never')
    try {
      const started = Date.now()
      const done = await run(api.url, { CHANGELOG_LLM_TIMEOUT_MS: '400' })
      expect(done.code).toBe(1)
      expect(Date.now() - started).toBeLessThan(15_000)
      expect(done.out).toMatch(/chat\/completions: /)
    } finally { api.close() }
  })

  it('fails with the answer when the endpoint refuses, and with what it said when it returns nothing', async () => {
    const refused = await endpoint(() => ({ status: 502, content: 'bad gateway' }))
    try {
      const done = await run(refused.url)
      expect(done.code).toBe(1)
      expect(done.out).toContain('502')
      expect(done.out).toContain('bad gateway')
    } finally { refused.close() }
    const empty = await endpoint(() => ({ content: JSON.stringify({ choices: [{ message: { content: '  ' } }] }) }))
    try {
      const done = await run(empty.url)
      expect(done.code).toBe(1)
      expect(done.out).toContain('the model returned nothing')
    } finally { empty.close() }
  })
})
