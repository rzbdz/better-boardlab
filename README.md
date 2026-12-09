<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/wordmark-dark.svg">
    <img src="docs/images/wordmark-light.svg" alt="boardlab" width="360">
  </picture>
</p>

<p align="center">
  <b>The control plane for a shared hardware lab.</b><br>
  Every board, console, boot, flash and build behind one state, one API and one command line —<br>
  for the people who use the boards and the agents that increasingly work beside them.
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

A hardware lab is a small distributed system that nobody designed. Boards sit on benches, docks and remote hosts;
consoles are somebody's terminal; what runs where lives in a chat thread and a person's memory. Ask two engineers to
work on it at once and the first question is always "who is using that board?" Ask an agent to work on it and there is
no answer at all.

boardlab turns the lab into **state**. A board is a record with a slot, a console, a lock, a history and the things it
can do; a reset, a boot or a flash is a job with progress and a result. That state is served once and read everywhere:
the same board answers `boardlab list`, draws a card on the page and appears in the OpenAPI document, so a person, a
script and an agent share one picture of the lab instead of three partial ones.

## Why boardlab

- **It is built around the bench, not around a backend.** The kernel knows about boards, locks, queues and jobs. How
  those boards are actually reached — a local USB port, a relay on Home Assistant, a smart plug, another Linux machine
  over SSH — is a module's business. Add a new backend and the core, the CLI and the page do not change. The same is
  true of the *shape* of a lab: one boardd, boardd per host, or a boardd that holds other boardds as backends, all
  address the same objects the same way.
- **People and agents share one set of rules.** A lock has a holder, a purpose and a queue; releasing a board is an
  event somebody can see. A person can hand a physical action to whoever is at the bench ("plug this cable, then say
  done") and the caller waits for the answer. Agents are first-class clients, not a scripting afterthought: a single
  `boardlab install` places a Claude skill that teaches the CLI, and the CLI is the same surface a person uses.
- **Open at every seam.** A distribution is a core plus modules; a module is a directory with a server entry, optional
  commands and optional views; a market is a git repository of modules; a frontend is a whole page that renders views
  and knows no module's internals. Nothing here needs a fork to grow — a site can add its own backend, its own page or
  its own market, and the public parts stay public.
- **The lab carries the local knowledge.** Serial adapters are bound by their physical USB path, not a serial number
  that cheap adapters share; a console reconnects by itself after a cable, a reboot or a network hiccup, or when the
  board's page is opened again; a scan proposes what changed for a person to confirm instead of silently rewriting the
  inventory. The details that used to live in one person's head live in the lab's state.

<p align="center">
  <img src="docs/images/board.png" alt="A board's page: controls beside its live serial console" width="49%">
  <img src="docs/images/discover.png" alt="The discover page: labs, hosts and slots" width="49%">
</p>

## What it does

| | |
| --- | --- |
| **Boards and slots** | Physical slots addressed independently of the board inside them, with scans, models and notes. |
| **Locks and queues** | First-come locks with a visible holder, a waiting list, transfers between people, and an activity history. |
| **Consoles and logs** | A serial console in the browser or the terminal, plus searchable serial history that survives reboots. |
| **Boot and flash** | Load FSBL, bootloaders and kernels into RAM, or flash an SDK build or an image package to persistent storage. |
| **SDK builds** | Build in SDK source trees on configured build servers, then boot or flash the result without leaving boardlab. |
| **Human requests** | Ask a person to plug a cable, seat a board or press a button; the request waits, they answer, the caller continues. |
| **Image markets** | Discover images from configured markets and flash one by link, file or name. |
| **Replaceable pages** | The bundled page is one frontend; a deployment can choose another without touching a module. |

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

Locks, queues and history are kept under the holder's name. An agent's holder is its own session
(`claude:<session id>`, `codex:<session id>`, `copilot:<session id>`), read from its environment; inside an agent,
`--as` may not name another session — a human's own shell is unrestricted.

## Architecture

```mermaid
flowchart TB
  clients["CLI · web pages · API clients · agents"] --> hub["boardd<br/>boards · locks · queues · jobs · API"]
  hub --> local["Local slots<br/>serial-mux · fastboot · scans"]
  hub --> relays["Relays and scripts<br/>Home Assistant · smart plugs"]
  hub --> hosts["Board hosts<br/>another Linux machine, over SSH"]
  hub -. "one image, several hosts" .-> peer["another boardd<br/>held as a backend"]
  local --> boards["Development boards"]
  relays --> boards
  hosts --> boards
  peer --> boards
```

A lab can be one boardd on a workstation, a boardd per board host with a hub that federates them, or anything in
between: the topology is configuration, not an architecture change. Modules provide the backends; frontends render
what modules describe; core owns the shared shapes. The optional registry distributes host rendezvous and SDK
catalogs; it does not own boards, locks, queues or web sessions. The transport boundaries are each backend's own,
documented beside its module in the module market (`boardlab help boardctrl`, `boardlab help clients`); see
[Design philosophy](docs/philosophy.md) for where a new capability belongs.

## Documentation

- [Guide](docs/guide.md): slots, locks, scans, remote labs, SDK workflows and reverse proxies.
- [Writing a lab backend](docs/backends/README.md): how another control plane becomes a lab boardlab can list, read and
  type on, as a module it installs from its own market — starting with a serial-console-only lab.
- [Design philosophy](docs/philosophy.md): what the core, a distribution and each backend own, and the review checklist.
- Help pages of the modules this release enables: `boardlab help boardctrl`, `boardlab help clients` (they come from
  the module market, beside the modules they describe).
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
the gitlinks. Modules that are not generic live in a module market — a git repository boardd imports by URL — so a
vendor's or a site's capabilities ship without forking this repository.

## Origin and license

boardlab began as a project by [Troy Mitchell](https://github.com/TroyMitchell911). better-boardlab is a substantial
rework built around a product-independent core, replaceable distributions, remote labs and board-host integration.

Released under the [MIT License](LICENSE); the original copyright notice is retained.

<p align="center">— the bench is shared; the state should be too —</p>
