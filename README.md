<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/wordmark-dark.svg">
    <img src="docs/images/wordmark-light.svg" alt="boardlab" width="360">
  </picture>
</p>

<p align="center">
  <b>A new interface for embedded BSP development.</b><br>
  One control plane for every board in the lab — locks, consoles, boot, flash and SDK builds —<br>
  shared by people and agents with no collisions and no guesswork.
</p>

<p align="center">
  <a href="https://github.com/rzbdz/better-boardlab/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/rzbdz/better-boardlab?style=flat-square&color=3e6ae1"></a>
  <img alt="Node.js 24+" src="https://img.shields.io/badge/node-%E2%89%A524-339933?style=flat-square&logo=node.js&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-black?style=flat-square">
  <img alt="Interfaces: CLI · Web · HTTP API" src="https://img.shields.io/badge/interfaces-CLI%20%C2%B7%20Web%20%C2%B7%20HTTP%20API-171a20?style=flat-square">
</p>

<p align="center">
  <a href="#quickstart">Quickstart</a> ·
  <a href="#why-boardlab">Why boardlab</a> ·
  <a href="#what-it-does">What it does</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="#development">Development</a>
</p>

---

<p align="center">
  <img src="docs/images/boards.png" alt="The boards page: every board by host, with locks, consoles and drawings" width="100%">
</p>

Embedded BSP work still runs on a bench full of boards, someone's serial terminal, and a README nobody updates. When
agents join the bench, "is anyone using board 3?" becomes the first question of every task. **boardlab makes the lab
itself addressable.** Boards are objects with a lock, a console, a boot history and a flash job; the CLI, the web page
and the HTTP API are three views of the same state, and an agent is just another first-class client.

## Why boardlab

- **No more bench collisions.** Persistent locks with a waiting queue: a person and an agent can share one board lab
  and one set of boards without ever resetting a board under someone else's console.
- **One model, every interface.** The same board, lock and job is a `boardlab` command, a card on the page and a
  resource in the OpenAPI document. Script it, watch it, or ask an agent to drive it.
- **Hardware work as a workflow.** Reset, download mode, RAM boot, flash, SDK build, serial log — typed operations with
  progress, not undocumented shell incantations.
- **Labs that scale out.** Boards can sit on this machine, behind Home Assistant switches, on a script-driven socket or
  on a remote board host reached over SSH. Every backend reports its own capabilities; the core knows none of them.
- **Replaceable frontends.** The bundled page is one frontend among many. Modules describe views, frontends render
  them, and neither knows the other's internals.
- **Built for agents.** A `boardlab install` adds a Claude skill that teaches the CLI; the client library and HTTP API
  are the same surface a person uses.

## What it does

| | |
| --- | --- |
| **Boards and slots** | Physical slots addressed independently of the board inside them, with scans, models and per-board notes. |
| **Locks and queues** | First-come locks, a visible holder, waiting list and an activity history for every board. |
| **Consoles and logs** | A serial console in the browser or the terminal, plus searchable serial history that survives reboots. |
| **Boot and flash** | Load FSBL, bootloaders and kernels into RAM, or flash an SDK build or an image package to persistent storage. |
| **SDK builds** | Build in SDK source trees on configured build servers, then boot or flash the result without leaving boardlab. |
| **Human requests** | Ask a person to plug a cable or press a button; the request waits, they answer, the caller continues. |
| **Image markets** | Discover images from configured markets and flash one by link, file or name. |

<p align="center">
  <img src="docs/images/board.png" alt="A board's page: controls beside its live serial console" width="49%">
  <img src="docs/images/discover.png" alt="The discover page: labs, hosts and slots" width="49%">
</p>

## Quickstart

On the machine that will run the lab:

```sh
curl -fsSL https://github.com/rzbdz/better-boardlab/releases/latest/download/install.sh | sh
```

The installer places boardlab in `/opt/boardlab`, keeps state in `/var/lib/boardlab`, starts the `boardd` service and
prints its address. It installs Node.js 24 when needed. Run `install.sh --help` for service, CLI-only, offline and
reverse-proxy options. Board hosts, SDK sites and image markets are configured on the web settings page.

Then, from any machine with the CLI:

```sh
boardlab remote set ssh://<user>@<boardd-host>
boardlab list
boardlab lock board1 --for "debug U-Boot"
boardlab reset board1
boardlab console board1
boardlab unlock board1
```

> **Security:** boardd has no built-in user authentication and can control boards and execute configured slot scripts
> as its operating-system user. Keep it on a trusted network; use an authenticating reverse proxy when exposing it more
> broadly. Locks coordinate work but are not a security boundary. Read the [threat model](docs/security.md) before
> changing the listen address or granting access.

**RAM boot vs flash:** `boardlab boot` loads images into memory and does not by itself write storage; `boardlab flash`
is the operation that changes persistent storage. See the [guide](docs/guide.md) and the
[skill boot notes](skills/boardlab/boot.md).

## Command line

`boardlab` (alias `boards`) is the whole product in one binary — the same client the page uses.

```sh
boardlab status                   # boardd, you, boards and locks, labs, updates
boardlab list                     # boards, slots and locks
boardlab show board1              # one board in detail
boardlab boot board1 --sdk main   # RAM boot an SDK build
boardlab flash board1 --image …   # write an image to storage
boardlab log board1               # searchable serial history
boardlab help                     # every command, by group
```

`boardlab help <command>` gives one command's usage, `boardlab help --all` adds a word index of every command and
flag, and `boardlab help --json` renders the same as data. Use `boardlab remote show` to inspect the active endpoint.
`boardlab install` installs the optional agent skill in the current working directory.

## Architecture

```mermaid
flowchart LR
  clients["CLI · web frontends · API clients · agents"] --> boardd["boardd<br/>locks · queues · jobs · API"]
  boardd --> local["Local slots and controllers<br/>Home Assistant · scripts · serial-mux"]
  boardd --> hosts["Remote board hosts<br/>GPIO · serial · download"]
  local --> localBoards["Development boards"]
  hosts --> remoteBoards["Development boards"]
  hosts -. "optional rendezvous and catalog" .-> registry["registry"]
```

boardd is the sole control plane. Clients connect over HTTP(S) directly or through SSH forwarding. Controller modules
and remote backends provide board access behind the same commands, so the core and the generic frontends never learn a
backend's names, modes or text — a second backend is addable without touching them. The optional registry provides
host rendezvous and SDK/catalog distribution; it does not own boards, locks, queues or web sessions. See
[Board hosts](docs/help/board-hosts.md) and [Clients](docs/help/clients.md) for the transport boundaries.

## Documentation

- [Guide](docs/guide.md): slots, locks, scans, remote labs, SDK workflows and reverse proxies.
- [Design philosophy](docs/philosophy.md): what the core, a distribution and each backend own, and the review checklist.
- [Clients](docs/help/clients.md) and [board hosts](docs/help/board-hosts.md): client and host configuration.
- [Human requests](docs/help/human.md) and [SDK instances](docs/help/sdk-instances.md): assisted bench work and SDKs.
- [Security](docs/security.md): deployment boundaries and credential handling.
- [Releases](docs/releases.md): versioning, build artifacts, publishing and retention.
- [Contributing](CONTRIBUTING.md) and [vulnerability reporting](SECURITY.md).
- Running boardd: `GET /api/openapi.json` is its HTTP interface; `boardlab help` is its command line.

## Development

Requirements: Node.js 24 or newer and pnpm (the version in `package.json`).

```sh
git clone --recurse-submodules https://github.com/rzbdz/better-boardlab.git
cd better-boardlab
pnpm install
pnpm run build
node dist/cli.js serve     # http://127.0.0.1:38127/
```

Validate changes with:

```sh
pnpm run typecheck
pnpm check
pnpm run build
pnpm test
```

A module in `src/modules/<id>/` has a server entry (`index.ts`/`catalog.ts`), optional CLI commands (`cli.ts`) and
optional frontend-neutral views (`ui.ts`). Run `pnpm modules` after adding or removing a module to regenerate the
registries. Frontends in `frontends/<name>/` render those views without importing module internals. `architecture.json`
defines and enforces the boundaries.

The kernel, backend contract, gateway, CLI framework and client library belong to
[boardlab-core](https://github.com/rzbdz/boardlab-core); the board-host tools belong to
[boardctrl](https://github.com/rzbdz/boardctrl). Both are submodules: change them in their own repositories, then move
the gitlinks.

## Origin and license

boardlab began as a project by [Troy Mitchell](https://github.com/TroyMitchell911). better-boardlab is a substantial
rework built around a product-independent core, replaceable distributions, remote labs and board-host integration.

Released under the [MIT License](LICENSE); the original copyright notice is retained.

<p align="center">— built for labs where people and machines share the same bench —</p>
