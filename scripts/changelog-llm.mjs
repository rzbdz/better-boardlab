#!/usr/bin/env node
/**
 * Release notes from the commits, for the changelog a release publishes.
 *
 *   node scripts/changelog-llm.mjs <since> [to]        markdown to stdout
 *
 * The endpoint is any OpenAI-compatible API, named by the environment:
 *   CHANGELOG_LLM_URL    base URL, e.g. http://127.0.0.1:8899/v1
 *   CHANGELOG_LLM_MODEL  model name
 *   CHANGELOG_LLM_KEY    bearer token, if the endpoint needs one
 */
import { execFileSync } from 'node:child_process'

const [since, to = 'HEAD'] = process.argv.slice(2)
if (!since) { console.error('usage: changelog-llm.mjs <since> [to]'); process.exit(2) }
const log = execFileSync('git', ['log', '--no-merges', '--reverse', '--pretty=format:%h %s%n%b', `${since}..${to}`], { encoding: 'utf8', maxBuffer: 1 << 28 }).trim()

const system = `You write boardlab's release changelog from its commit log. Output English markdown only: no title,
no heading of your own, no preamble, no closing line, no code fences.

boardlab is a control plane for shared development-board labs: boards, slots, locks, consoles, boot, flash, SDKs,
markets, modules and web frontends. This repository is the generic distribution; a vendor or site module market is a
different repository, so its commands and firmware are not this release's changes even when a commit mentions them.

## Shape
A flat list of "- " bullets, each one line, most important first. No sections, no paragraphs. A release with three
changes is three lines. Say the change first, in the words a user of boardlab would use ("Remove the Modules tab, which
the market page duplicates", "Add bpi-f3 and Muse-Card board drawings", "Rewrite the README as a product page"), then
the reason after "because" or a dash only if it is not obvious.

## Choosing
- One bullet per change a person using boardlab can see or feel: a page, a command, a behaviour, a default.
- Merge the commits that are one change: a feature and its fixes, a rename and its call sites, a picture and its rule.
- Leave out commit mechanics (tests, typos, refactors, dependency bumps, doc-only edits), release marker commits,
  and anything the commits do not say. Do not invent.
- Leave out work a module market owns: a command, firmware, page or board list that lives in a vendor's or a site's
  market module is not a change to this distribution.
- Do not name internal hosts, addresses, credentials, machines or teams.
- Every change appears exactly once: never write the same bullet twice, and never let one change expand into several
  bullets that say the same thing.

A long range (a stable release covers a whole line) still gets one line per change: at most 20 bullets, prefer the
most important changes and leave the small ones out, rather than making the list long.

Do not write an introduction. If nothing user-visible changed, output nothing.`

const base = (process.env.CHANGELOG_LLM_URL ?? '').replace(/\/$/, '')
const model = process.env.CHANGELOG_LLM_MODEL
if (!base || !model) { console.error('set CHANGELOG_LLM_URL and CHANGELOG_LLM_MODEL'); process.exit(2) }
// A build asks for the notes and must not wait on an endpoint that never answers: a timeout is a failure, and
// release.mjs falls back to the subjects. CHANGELOG_LLM_TIMEOUT_MS is for the test that pins that.
const timeoutMs = Number(process.env.CHANGELOG_LLM_TIMEOUT_MS ?? 150_000)
const headers = { 'Content-Type': 'application/json' }
if (process.env.CHANGELOG_LLM_KEY) headers.Authorization = `Bearer ${process.env.CHANGELOG_LLM_KEY}`
let response
try {
  response = await fetch(`${base}/chat/completions`, { method: 'POST', headers, signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({ model, temperature: 0.2, max_tokens: 2000,
      messages: [{ role: 'system', content: system }, { role: 'user', content: `Commits ${since}..${to}, oldest first:\n\n${log}` }] }) })
} catch (error) { console.error(`${base}/chat/completions: ${error.message}`); process.exit(1) }
if (!response.ok) { console.error(`${base}/chat/completions: ${response.status} ${await response.text()}`); process.exit(1) }
const notes = (await response.json()).choices?.[0]?.message?.content?.trim().replace(/^```(?:markdown)?\n|\n```$/g, '')
if (!notes) { console.error('the model returned nothing'); process.exit(1) }
process.stdout.write(`${notes}\n`)
