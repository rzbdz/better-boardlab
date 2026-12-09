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

const system = `You write boardlab's release changelog from its commit log. Output English prose only: no title,
no heading, no preamble, no code fences, no bullet list.

boardlab is a control plane for shared development-board labs: boards, slots, locks, consoles, boot, flash, SDKs,
markets, modules and web frontends. This repository is the generic distribution; a vendor or site module market is a
different repository, so its commands and firmware are not this release's changes even when a commit mentions them.

## Shape
A few short paragraphs separated by a blank line, most important first. Each paragraph is exactly ONE short
sentence — one user-facing change, named in the words a person would use. Start with a plain verb (Add, Improve,
Optimize, Fix, Remove) and name the thing, not the mechanism: "Optimize the console timestamp display effect." /
"Add bpi-f3 and Muse-Card board drawings." / "Clarify what a reset guarantees." About a dozen words; the reader
cares what changed for them, not which row, font or edge case was involved. Never lead with a label — no
"Feature:", "Fix:", "UI:" or any tag.

At most five paragraphs, then one closing line on its own: a single general sentence that folds in every other
user-visible change without naming any of them, such as "Plus other fixes and improvements." Write it whenever
anything visible is left out — which is most releases — and omit it only when the paragraphs already say
everything.

Aim low. Most releases are ONE short sentence and the closing line. A second sentence is only for a second,
unrelated change of the same weight — never for a small fix that merely happens to be in the same range. A long
range (a stable release covers a whole line) does not earn a longer list. A tweak to how something already works —
loading, a veil, alignment, scroll, spacing, a corner of a panel, a fix to a fix — never gets its own sentence; it
goes in the closing line. When unsure a change is a highlight, it is not.

## Cluster, do not enumerate
A sentence is one change, not one commit. Group the commits by the surface a person meets them on — the console,
the log panel, the board page, the flash plan, a command, a setting — and give each group one short name. A feature
and every commit that fixes, tunes or re-defaults it are that one group: ten commits about how a console line's time
is drawn are the one sentence "Optimize the console timestamp display effect.", not ten. If two sentences would be
about the same surface, they are one sentence. Never let one change expand into several sentences, and never write
the same sentence twice.

## Choosing
- Keep what a person using boardlab can see or feel: a page, a command, a behaviour, a default.
- Mind a change's kind — feature, fix, performance, UI — only to judge whether it is worth naming; never write the
  kind as a label.
- Leave out commit mechanics (tests, typos, refactors, dependency bumps, doc-only edits, bare "core: <version>"
  bumps), release marker commits, and anything the commits do not say. Do not invent.
- Leave out work a module market owns: a command, firmware, page or board list in a vendor's or site's market
  module is not a change to this distribution.
- Do not name internal hosts, addresses, credentials, machines or teams.

If nothing user-visible changed, output nothing.`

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
    body: JSON.stringify({ model, temperature: 0.2, max_tokens: 8000,
      messages: [{ role: 'system', content: system }, { role: 'user', content: `Commits ${since}..${to}, oldest first:\n\n${log}` }] }) })
} catch (error) { console.error(`${base}/chat/completions: ${error.message}`); process.exit(1) }
if (!response.ok) { console.error(`${base}/chat/completions: ${response.status} ${await response.text()}`); process.exit(1) }
const notes = (await response.json()).choices?.[0]?.message?.content?.trim().replace(/^```(?:markdown)?\n|\n```$/g, '')
if (!notes) { console.error('the model returned nothing'); process.exit(1) }
process.stdout.write(`${notes}\n`)
