# Repository Guidelines

## What this is

boardlab is the development board lab: the boardd service, the `boardlab` CLI (alias `boards`) and its web page, and the Claude skill that teaches the CLI.

- `src/core`: the core every boardd has: the kernel (database, events, action log, settings) and its subsystems (locks, boards, backends, relay, consoles, download, files, proposals, the API registry). It knows backends only through the `Backend` contract and names no product.
- `src/modules/<id>`: everything else, as modules: `local` (boards on this machine: slots, serial-mux, fastboot, scans), `home-assistant` and `script-slots` (slot drivers), `bmc`, `firefly` and `bsp` (remote backends; `bsp` also the SDK and registry commands), and the libraries `serial-mux` and `jump-host`. A module's `index.ts` sets it up on the core, its `cli.ts` adds CLI commands, its `ui.tsx` its part of the default page.
- `src/server`: boardd: the module catalog, `boardd.json` configuration, and the HTTP gateway serving the API. Local hardware is reached only through Home Assistant, serial-mux and fastboot; boards in a remote lab only through that lab's own interface and its jump host.
- `src/cli`: the `boardlab` CLI and its command registry; `boardlab serve` runs boardd.
- `src/shared`: the client library and the types the CLI, the web page and other programs share.
- `src/ui`: the default web page, one UI on boardd's API (`serve --ui` replaces it, `--no-ui` drops it).
- `externals/<module>`: the external systems a module wraps, as git submodules named after that module: `externals/bsp` is bsp-dev-loop, the bsp CLI and board-host daemon the `bsp` module drives. Change them in their own repositories, then move the submodule.
- `architecture.json`: the layering, checked by `scripts/check-architecture.mjs` (`pnpm check`, the build and the tests). Change the rules there, not around them.
- `firmware/`: the firmware boardd loads, registered in `firmware.json` with each file's sha256.
- `skills/boardlab`: the Claude skill for the `boardlab` CLI.

boardlab is standalone. It must not depend on any agent framework, chat host or backend that uses it; those reach boards only through the `boardlab` CLI, the skill, or the client library.

## Public Code and Internal Materials

- `internal/` holds local, private materials such as plans, development notes, acceptance reports, screenshots and raw serial logs.
- **Never commit, publish, or include any part of `internal/` in release artifacts.** Keep the `/internal/` rule in `.gitignore`. Do not bypass it with `git add -f` or any other mechanism.
- Preserve internal materials locally; do not delete them when organizing the repository. Their absence in a fresh clone must not prevent building or running the project.
- `README.md` and the files under `skills/` are public. Do not copy internal plans or acceptance records into them, and keep out personal information, private addresses, credentials, Home Assistant tokens and local logs.
- Do not commit state databases, CLI tokens, dependencies or build output. Before committing, inspect `git diff --cached --name-only` and the staged content.

## Branches and Merging

- Develop every change on a dedicated branch, never directly on `main`.
- Before merging into `main`, rewrite the branch into clean commits organized by functional module, each complete and working on its own. Fold fixes for code introduced on the same branch into the commit they belong to.
- A `fix:` commit on `main` is only for a defect in code already on `main`.

## Commits

- Use a concise subject and a short body describing the final change and its purpose. Do not include a development diary.
- End every commit message with the repository owner's own `Signed-off-by` trailer only. Never add AI attribution trailers such as `Co-Authored-By`.
- When amending, review the complete resulting diff and rewrite the message if the scope changed.
- Every commit must carry an OpenPGP signature made with the configured signing key, including amended or rewritten commits. Verify with `git verify-commit`. If signing fails, report it instead of committing unsigned.
- Keep this file in English.

## Hardware Safety

- People and Claude share one set of board locks. Take the lock before resetting, entering fastboot, booting or typing on a console, and release it afterwards. Tests must use fake hardware, never the real lab.
- A scan resets every slot it touches; run one on the real lab only when the owner asks for it.

## Validation

```sh
pnpm install
pnpm run typecheck
pnpm check
pnpm run build
pnpm test
```

boardd runs from this checkout's `dist/`, so a build changes what the next boardd start runs. Restart the service only when no board is locked.
