# A lab with only serial consoles

This is a complete, self-contained guide to adding a **console-only lab** to boardlab. A lab like this has boards that a
person reaches only through a serial console: no relay resets them, nothing puts them in a download mode, they are never
flashed from boardlab. Systems under test behind a serial multiplexer, or a bench of boards on a Windows machine with
USB serial adapters, are the shape it is for.

It is written so that the reader has **nothing but this directory**: the two APIs below are the whole contract, and
[the example module](example-winconsole/) beside these pages is complete and runnable.

---

## 1. What you are building, and what you are not

boardlab is a control plane in front of labs. It keeps boards, locks, history and queues, serves the CLI (`boardlab`),
the page and `GET /api/openapi.json`, and calls a **backend** to actually do something to a board. A backend is one
module that boardd loads. The module registers itself with boardd and answers a TypeScript interface, `Backend`
(defined in boardlab's core, `core/src/core/backend.ts`). boardd, the CLI and the page never learn your backend's name,
its protocol or its words: they call `Backend`.

For a console-only lab you implement **only the console half** of `Backend`. The parts you leave out — reset, download
mode, flashing, leases, discovery — are simply absent, and boardd offers no buttons for them. That is the whole point of
this guide: a small lab is a small interface.

You are building two things:

1. A **console service** — a small HTTP server you run next to the boards (on the Windows bench, say). It lists the
   serial ports and the boards sat on them, and it streams a console's bytes in and out. Its API is fixed by this guide
   (§3); it is your code, but its shape is not yours to choose, because the module beside boardlab talks to it.
2. A **module** — one directory of TypeScript that boardd loads. It implements `Backend`'s console half by calling your
   console service, and tells boardd which boards exist (§4). It ships from **your own module market** (a git repository
   of modules), so it installs and uninstalls like any other and nothing in boardlab's source changes.

Nothing here requires forking boardlab or changing its code.

---

## 2. The relationship, in one picture

```
   person / agent                     boardlab (boardd)                        your bench
  ┌─────────────┐   boardlab CLI   ┌──────────────────────┐   Backend       ┌──────────────────┐
  │  terminal   │ ───────────────► │  locks, history,     │  interface      │  your module     │
  │  or page    │ ◄─────────────── │  state, API, CLI     │ ◄─────────────► │  (index.ts)      │
  └─────────────┘                  └──────────────────────┘                 └────────┬─────────┘
                                           │  HTTP (your console service's API)       │ fetch
                                           └──────────────────────────────────────────┘
                                                                              ┌────────▼─────────┐
                                                                              │  console service │
                                                                              │  (your code)     │
                                                                              └────────┬─────────┘
                                                                                       │ COM3, COM4, …
                                                                              ┌────────▼─────────┐
                                                                              │  boards' consoles│
                                                                              └──────────────────┘
```

boardd holds the lock and the queue; a lock reaches your module as a lease token (§4.7) only if you implement leases,
which a console-only lab does not need to. The console is read by anyone (no lock); typing needs the lock, and boardd
enforces that **before** it calls your module.

---

## 3. The console service API (fixed)

Your console service is an HTTP/1.1 server. Everything below is required for a working console; a service that
implements all of it is complete. All bodies are JSON unless said otherwise. Every request carries the header
`X-Console-Token: <token>` when the service was started with a token; a service with no token configured ignores it.
Any failure answers a non-2xx status with `{"error": "<one line for a person>"}` — the module puts that line on the
console, so write it for the person debugging the bench.

The service is responsible for the serial hardware. It opens each port at the right baud and holds it open; it is the
one process that owns the COM ports. Run it as a Windows service (or `sc.exe`/`nssm`, or a scheduled task) so it is
there before boardd and stays up.

### 3.1 `GET /v1/hosts`

What this service manages. One service may front several machines; give each a short id. A single-machine bench returns
one host.

```json
{ "hosts": [ { "id": "bench", "title": "Windows bench" } ] }
```

`id` is `[A-Za-z0-9_.-]{1,63}`. It appears in board names and slots, so keep it short and stable. Changing a host id
after boards are registered makes them look like new boards; pick it once.

### 3.2 `GET /v1/ports`

Every serial port the service can open. This is the list a board is bound to, and what an empty slot is made from.

```json
{ "ports": [
    { "id": "COM3", "device": "COM3", "baud": 115200, "state": "open", "usb": "usb:1-2.3", "note": null }
] }
```

| field    | meaning |
| -------- | ------- |
| `id`     | The port's identifier on this host, unique and stable (`COM3`, `/dev/ttyUSB0`). |
| `device` | The OS device, for display (`COM3`). May equal `id`. |
| `baud`   | The rate the port is opened at. `0` if the service does not know. |
| `state`  | `open` if the service holds it open, `closed` if not, `error` if it could not open (then `note` says why). |
| `usb`    | Optional: the USB path the adapter is on (`usb:1-2.3`), when the service knows it. Used to tell two identical adapters apart. May be `null`. |
| `note`   | Optional one line for a person (an error, which adapter). |

### 3.3 `GET /v1/ports/<port>/console`

A **stream** of one port's output. The response is **newline-delimited JSON**, one object per line:

```json
{"t":"o","d":"<base64 of output bytes>"}
{"t":"o","d":"..."}
```

Whether the port printed bytes or a whole line, base64 them as they arrive: boardlab splits lines, strips colours and
times them. Do not hold output to batch it; a prompt with no newline must arrive as it is typed.

The first frame the server sends, before any output, is **one** hello line:

```json
{"t":"hello","port":"COM3","device":"COM3","baud":115200,"stamp":"^\\[(\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d)\\] ?"}
```

| field   | meaning |
| ------- | ------- |
| `port`  | The port id (matches the URL). |
| `device`| The OS device for display. |
| `baud`  | The rate. |
| `stamp` | Optional. If the service prefixes each output line with the time it read it, give the regex source whose first group is that time, and prefix each line with exactly that. boardlab uses it to show and filter by the time without knowing your format. Omit it if you do not stamp lines. |

This response is **read-only**: a console stream carries output down and nothing up. Input is a separate request, §3.4.

After the hello, the server may send a backlog (below), then live output as it happens, until the client closes the
connection or the port goes away. When the port goes away, send one last line and close:

```json
{"t":"lost","reason":"the adapter was unplugged"}
```

The module turns that into the reason a person sees on the console ("串口断开：…"). If the port could not be opened at
all, answer with a non-2xx status and a JSON `error` instead of a stream; the module shows that error.

**Backlog.** `GET /v1/ports/<port>/console?history=1` asks for recent output first, so a console opens with what was
already there. Send, right after the hello and before live output, one frame:

```json
{"t":"history","lines":["line one","line two"]}
```

Each line without its trailing newline. Without `history=1` do not send it. A service that keeps no backlog ignores `history=1` and sends no history
frame — that is allowed.

**More than one reader per port.** The service must hold several console streams of one port at once: a person
watching the page and an agent's `boardlab console` are two streams of the same port, and so is the same person with
two tabs open. Duplicate each byte the port reads to every open stream of it (fan-out; §7's skeleton does this in a
few lines). A service that refuses the second stream makes the second person's console fail to open; it does not get a
retry.

### 3.4 `POST /v1/ports/<port>/input`

Type bytes on a port. The body is **newline-delimited JSON**, one or more frames:

```json
{"t":"i","d":"<base64 of bytes to type>"}
```

Write each decoded `d` to the port exactly as it is. Do not add a newline: the module sends the line ending the caller
chose (boardlab's `send` appends CR by default, §4.5). Answer `204` (or any 2xx) with no body. A port that cannot be
opened answers non-2xx with `{"error": "..."}`, as in §3.3.

Input is a request of its own because a console stream is a `GET`, whose body cannot be written after it opens. The
module types through this endpoint while a console stream for the same port is open; the service writes both through the
same open handle, so the keystroke lands in the console that is watching.

### 3.5 `GET /v1/health`

A cheap liveness answer, used when boardlab checks the lab in its settings:

```json
{ "ok": true, "hosts": 1, "ports": 4, "detail": "" }
```

---

## 4. The module

A module is one directory with an entry file `index.ts` (Node 24 runs TypeScript directly) that **default-exports** a
module object: `{ id, title, setup(lab, ctx) }`. boardd imports it, runs `setup`, and takes it down again with
everything `setup` registered when the module leaves or fails.

It reaches boardlab through the bare name `import { … } from 'boardlab'`, which boardd resolves to its own SDK (types
included). Node's own modules (`node:http`, `node:fs`, …) are there too, and so is `fetch`. For anything else a market
declares a `package.json` at its root, and boardd installs those dependencies into the market's copy before importing
the module; a module that needs nothing should declare nothing.

### 4.1 Registering the backend

```ts
import { BoardError, type Backend, type ConsoleSession, type LabConfig, type LabDevice, type Module, type PluginContext } from 'boardlab'

// One backend object per lab. It holds nothing about a particular lab: every call gets that lab's `config`, which is
// where its service address, token and board bindings live (§4.2, §4.4).
function consoleBackend(log: (line: string) => void): Backend {
  return { kind: 'Windows 串口实验台', /* … §4.3 … */ serial: { /* … §4.5 … */ }, … } as Backend
}

const module: Module = {
  id: 'winconsole',
  title: 'Windows 串口实验台',
  about: '一台接串口的 Windows 机器：板子只有串口，没有复位或下载',
  tags: ['backend', 'console', 'serial'],
  setup(lab, ctx: PluginContext) {
    // The machine that configures this module in boardd gets this lab under the module's id.
    lab.backends.register(ctx.id, consoleBackend(line => ctx.log(line)), { configurable: true })
    // And anyone can add another lab of this kind at runtime (page 设置, `boardlab lab add`).
    lab.backends.offer({
      kind: 'winconsole',
      title: 'Windows 串口实验台',
      about: '在设置里填这台机器的串口服务地址；板子按串口登记',
      create: () => consoleBackend(line => ctx.log(line)),
    })
  },
}
export default module
```

The example passes no `id` to `create`: each added lab gets the same stateless `Backend`, because every call carries
its own lab's `config`. A backend that must hold per-lab state takes the id `create(id)` is called with and keeps its
state in a map keyed by it, dropping an entry when that lab is removed.

An id is `[A-Za-z0-9][A-Za-z0-9_-]{0,31}`.

### 4.2 Access settings

A configurable lab is set up on the page from **fields** the backend declares:

```ts
fields: {
  url:      { label: '串口服务地址', placeholder: 'http://winbench.local:8765', required: true },
  password: { label: '服务 token',   placeholder: '留空表示服务不要 token',      required: false },
  devices:  { label: '哪块板子接在哪个串口', custom: true, required: false,
              placeholder: '[{"name":"bench-a","port":"COM3"}]' },
}
```

`url`, `username`, `password` and `jump` are the transport's own four keys; anything else must be declared `custom: true`
and its value arrives in `LabConfig.fields` — which is where `devices` goes (a `custom` field, read as the string a
person typed and parsed as JSON by the module, §4.4). `required: true` blocks enabling the lab until filled. A saved
`secret` value is never read back to a page. The values are handed to **every** backend call as `config`:

```ts
interface LabConfig { url: string, username: string, password: string, jump: string, fields?: Record<string, string> }
```

So `config.url` is the service address a person typed, `config.password` its token, and
`JSON.parse(config.fields?.devices ?? '[]')` the board bindings. A backend reads them per call; it never caches them,
because a person may change them and check again.

`inventory.verify(config)` is what "重新验证" runs. A console-only lab implements it by calling `GET /v1/health` and
returning a sentence for the person:

```ts
inventory: {
  async verify(config) {
    const answer = await service(serviceOf(config)).health()
    if (!answer.ok) throw new BoardError('hardware', answer.detail || '服务说不健康')
    return `串口服务正常：${answer.hosts} 台主机，${answer.ports} 个串口`
  },
  async devices(config) { /* §4.4 */ },
}
```

### 4.3 The `Backend` you implement

`Backend` has some required and some optional capabilities. For a console-only lab you implement exactly this:

| capability | required? | console-only lab |
| ---------- | --------- | ---------------- |
| `kind`     | yes       | `'Windows 串口实验台'` — shown on the page. |
| `about`    | no        | one line for the settings page. |
| `fields`   | no        | your settings (§4.2). |
| `inventory`| no        | **yes here**: `devices()` lists boards, `verify()` checks the service. |
| `relay`    | **yes**   | **stub it** — see below. Nothing resets a console-only board. |
| `serial`   | **yes**   | **the real work**: `open()` returns a `ConsoleSession`. |
| `download` | **yes**   | **stub it** — throw a `BoardError` saying the board is not loaded or flashed from here. |
| everything else (`channels`, `lease`, `discovery`, `ports`, `builds`, `news`, `debug`, `rename`, `cancel`, `follow`) | optional | leave **absent**. boardd then offers no button for them. |

`relay` and `download` are declared required by the core — a board is a board, and boardlab models every one as
resettable — so a console-only lab provides them and refuses:

```ts
relay: {
  async reset() { throw new BoardError('invalid', '这块板子只接了串口，没有复位：在它的电源上手动重启') },
  async enterDownload() { throw new BoardError('invalid', '这块板子只接了串口，不能进下载模式') },
},
download: {
  async stage() { throw new BoardError('invalid', '这块板子只接了串口，不能从下载口加载') },
  async present() { return false },
},
```

A person who presses 复位 gets that sentence, recorded in the board's history. Nothing hangs and nothing pretends. The
board's listing can also say so in advance with `can: { reset: false, download: false }` (§4.4), which a page may use
to hide the buttons; the refusal is what guarantees it.

### 4.4 `inventory.devices` — which boards exist

This is the one function that makes boards appear. boardd calls it at every sync (each minute, at start, and when a
person presses 重新验证), and turns each returned device into a board named `<lab id>-<device name>` (a person may rename it
afterwards; the slot and the device name keep it identified). A board that disappears from the list disappears from
boardlab — unless someone holds it, then it is kept until they let go.

```ts
interface LabDevice {
  name: string                 // the backend's own name for the board, e.g. "bench-a"
  serialPort: string | null    // the port id this board's console is on, e.g. "COM3"
  serialConnected: boolean     // your service currently holds that port open
  model: string | null         // a model name, if you know it (shown; not required)
  soc: string | null           // the SoC, if you know it (helps `boardlab guidance`; optional)
  online: boolean              // whether the board's own system is seen running; false if unknown
  downloadUsbPath: string | null  // null: nothing downloads to it
  ip: string | null            // null unless you know it
  host?: string | null         // the host it is on, when the lab has several (§3.1)
  slot?: string | null         // a slot name `<host>/<slot>`; optional, see below
  empty?: boolean              // true for a port with no board (an empty slot)
  can?: { reset: boolean, download: boolean }   // say false, false for a console-only board
  heldBy?: string | null       // someone using the port directly, outside boardlab; null
  attention?: string | null    // "press RESET" style; null for a console-only board
  attentionRequest?: string | null
}
```

What the example does, and what you should do:

1. `GET /v1/hosts` and `GET /v1/ports`.
2. Decide which port is a board. A console-only lab has no USB download path to correlate, so **binding is explicit**:
   the lab's configuration names each board and its port. The example reads a `devices` list from the **lab's own
   settings** — a `fields.devices` value the backend declares (§4.2), for example
   `[{ "name": "bench-a", "port": "COM3" }]` — and reports one
   `LabDevice` per entry whose port is present. A port with no binding entry is reported as an **empty slot**
   (`empty: true`, `name: "COM3"`, `slot: "bench/COM3"`, `serialPort: "COM3"`) so a person can watch it and bind it
   later. A binding whose port is gone is not reported (the board vanishes) but is logged in `ctx.log`.
3. `serialConnected` is `port.state === 'open'` from `GET /v1/ports`. boardd uses it to colour the console (a port your
   service could not open shows "串口离线"); it does **not** gate opening — the `serial.open` call (§4.5) is the truth.

`name` and `slot` are boardlab's for the record: `name` becomes part of the board's default name, `slot` lets boards
survive a swap (a new board in the same slot keeps the slot's lock and history). For a fixed bench, naming devices after
the board and setting no slot is simplest and is what the example does. Do not change a device's `name` for an existing
board: boardlab treats a renamed device as a new board unless it is found by its slot.

Boards are matched across syncs **by the device `name`, or by `slot` when given**, so an address (`name`) that changes
each poll makes boards churn. Keep them stable; if the underlying thing genuinely changes, use a slot.

### 4.5 `serial.open` — the console session

boardd calls `serial.open(config, target, { history })` when it needs the console: once per watching, and once more for
typing (with `history: false`). `target` gives you the board:

```ts
interface BoardTarget {
  board: string   // boardlab's name for the board ("winconsole-bench-a")
  device: string  // your LabDevice.name ("bench-a")
  lease: string | null
  die: string     // "die0" for a single-console device
  usbPath: string | null
  port: string | null
  gate: string | null
}
```

Use `target.device` to find which port it is (§4.4 said which). Return a `ConsoleSession`:

```ts
interface ConsoleSession {
  hello: { alias: string, device: string | null, baud: number, transport: string, stamp?: string }
  history: string[]                       // recent lines, oldest first (empty when history was not asked)
  send(data: string | Uint8Array): void   // type bytes on the console
  onOutput(listener: (data: Buffer) => void): () => void   // live bytes; returns unsubscribe
  onClose(listener: (reason: string) => void): void
  close(): void
}
```

The example implements it over §3.3:

- Open `GET /v1/ports/<port>/console[?history=1]` and read the newline-delimited JSON off the response body.
- `hello` comes from the stream's hello frame: `{ alias: device, device: device, baud, transport: 'winconsole', stamp }`.
- Rows with `t:"history"` fill `history`; `t:"o"` frames are decoded from base64 and handed
  to every `onOutput` listener; `t:"lost"`, an `error` frame, or the connection closing ends the session — every
  `onClose` listener is called once with a reason in words a person reads.
- `send(data)` posts `{"t":"i","d":base64(data)}` to `POST /v1/ports/<port>/input` (§3.4).
- `close()` aborts the stream; the service stops streaming for it.

`history: false` (typing) means: open the stream without `?history=1`, so no backlog is sent. It is the same session
code with the flag off.

If the port cannot be opened, **throw a `BoardError('hardware', '<one line>')`** (or `'invalid'` for a misconfiguration,
like a device that names no port). boardd shows that line on the console and retries with a backoff; do not return a
session that will never deliver. A thrown error at open is an honest failure.

### 4.6 Configuration the module itself gets

`ctx.config` is the JSON object in boardd's configuration under the module's id (what follows `"winconsole":` in
`boardd.json`). The example reads **nothing** from it: the console service's address, its token and the board bindings
are all fields of each lab's own settings (§4.2), so a person edits them on the page and several labs of this kind can
point at different benches. Keep it that way whenever there may be more than one lab of this kind. `ctx.config` is
right only for a bench with exactly one service and a board list that never changes, where the whole thing is fixed in
`boardd.json` at install time.

`ctx.log(line)` writes a line to boardd's log prefixed with the module id; use it for a binding whose port is gone, a
service that answered oddly, and nothing else. `ctx.stateDir` is boardd's state directory (do not write into it unless
you keep something that must outlive a restart — a console-only lab keeps nothing).

### 4.7 What a console-only lab does not implement

Absent means the capability does not exist, and boardd offers no button for it:

- **No `lease`.** Your service has no leases of its own; boardd's lock is the only one, enforced before it calls you.
  (If the bench uses boardlab to coordinate multiple people, that is enough. If something outside boardlab can also
  type on the ports, implement `heldBy` in `devices` to say so; a console-only lab usually cannot tell.)
- **No `discovery`, `ports`.** There is nothing to scan; boards are bound by name to a port (§4.4).
- **No `rename`.** Without it, renaming a board in boardlab is boardlab's own and your service keeps its names. (With it,
  a rename also reaches your service; a console-only lab does not need it.)
- **No `builds`, `debug`, `news`, `channels`.** Nothing builds, debugs or relays here.
- **No `cancel`, `follow`.** Nothing long runs.

---

## 5. Packaging: a module market

The module ships from **your own module market** — a git repository of modules. It is not part of boardlab's source, so it
installs and uninstalls on a machine without rebuilding boardlab, and boardlab's own code never mentions it.

Layout:

```
winconsole-market/                 (a git repository)
  market.json
  winconsole/
    index.ts                       (the module; §4)
```

`market.json`:

```json
{ "modules": [
  { "id": "winconsole", "title": "Windows 串口实验台",
    "about": "一台接串口的 Windows 机器：板子只有串口",
    "tags": ["backend", "console", "serial"],
    "entry": "winconsole/index.ts",
    "inject": [], "provide": [] }
] }
```

`entry` defaults to `<id>/index.ts`, so it may be omitted. A module that also has a page part (`ui`), its own
`boardlab` commands (`cli`) or help pages (`docs`) names them; a console-only lab needs none of these. `about` may be
one line; `tags` are free-form.

A market is [read and trusted](../../philosophy.md) as code: boardlab says so and installs only markets the machine's
owner added. Nothing here runs at manifest-read time; the module is imported only when the configuration selects it.

### Installing on a machine

On the machine boardd runs on:

```sh
boardlab market add mine git@example:lab/winconsole-market.git     # clone it to boardd's state dir
# select the module: add "winconsole": {} to boardd's configuration (modules), then restart boardd
boardlab lab kinds                                                  # winconsole is listed now
boardlab lab add bench --kind winconsole                            # one lab of this kind (or add it on the page)
# on the page, in settings: the section named after this kind holds bench as a row - 设置, fill in the
# service URL/token, save; boards appear
boardlab list                                                       # bench-bench-a, with its console
boardlab console bench-bench-a                                      # the console, live
```

`boardlab market add` writes the market to boardd's state directory and boardd loads the module at its next start.
Removing it is the reverse: drop the entry from the configuration, restart, `boardlab market remove mine`. The lab and
its boards vanish from boardlab; your console service is untouched.

---

## 6. Accepting it

This is the checklist a lab like this passes, all of it reachable through `boardlab` and the page with no changes to
either:

1. **It lists.** With the service up and the lab enabled, `boardlab list` shows each bound board (`<lab>-<name>`), each
   with a console port; an unbound port shows as an empty slot.
2. **The console is live.** `boardlab console <board>` prints the backlog then the board's output as it happens; typing
   in the page's terminal reaches the board; a person and an agent can both watch and one can type.
3. **Input needs the lock.** Typing without the lock is refused by boardd (not your service); with it, it works. Text
   ends with a line ending that the board's shell accepts (CR by default, §4.5; declare `serial.ending` for a console
   that is a running system's).
4. **It refuses honestly.** `boardlab reset <board>` and `boardlab download <board>` fail with your sentence and record
   it; nothing hangs.
5. **A gone port is said.** Unplug an adapter: within a sync the board shows 串口离线 (or disappears if you drop it from
   the listing), and opening its console says why in words. Plug it back: it returns.
6. **A restart is clean.** Restart the service, then boardd: boards reappear, consoles reconnect, no duplicate boards.
7. **Removal is whole.** Remove the module (or the lab): the boards and the lab are gone from boardlab, the service and
   its ports are untouched, and nothing in boardlab's own files changed.

---

## 7. The example

[`example-winconsole/`](example-winconsole/) is the module described above, complete:

- `example-winconsole/winconsole/index.ts` — the module: `devices`, `serial.open`, stub `relay`/`download`, settings.
- `example-winconsole/winconsole/service.ts` — the console-service client: the HTTP calls of §3, the newline-delimited
  JSON stream, base64, and the `ConsoleSession`.
- `example-winconsole/README.md` — the settings it expects and how to point it at a service.
- `example-winconsole/service-skeleton.py` — a minimal console service in Python (Windows-compatible) that implements
  §3 against `pyserial`, to start from and test the module against before your own service exists.

Copy the directory into your market, rename the ids, build the real service, and follow §6.
