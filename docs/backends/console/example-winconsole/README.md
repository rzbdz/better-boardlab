# The example module

A console-only lab, as described in [the parent guide](../README.md). Copy `winconsole/` into your own module market,
change the ids and the words, and build the real console service against its API.

## What it expects

The lab's settings (the page's 设置 on the lab's row, or `POST /api/labs`):

| setting | meaning | example |
| ------- | ------- | ------- |
| 串口服务地址 (`url`) | the console service's base URL | `http://winbench.local:8765` |
| 服务 token (`password`) | the `X-Console-Token` the service wants, or empty | |
| 哪块板子接在哪个串口 (`fields.devices`) | a JSON array of `{ "name", "port" }` | `[{"name":"bench-a","port":"COM3"},{"name":"bench-b","port":"COM4"}]` |

`name` is the board's own name (boardlab shows it as `<lab>-<name>`); `port` is the port id the service lists. A port
that is not named here is listed as an empty slot, watchable but not a board.

Optional per binding: `"model"` and `"soc"`, shown on the board's card.

## Files

- `winconsole/index.ts` — the module: `inventory.devices` (bindings → boards), `serial.open` (a port's console),
  `inventory.verify`, and the refusing `relay`/`download` stubs.
- `winconsole/service.ts` — the console service's client: `GET /v1/health`, `GET /v1/ports`, the console stream
  (`GET /v1/ports/<port>/console`), and input (`POST /v1/ports/<port>/input`). No dependency but Node's own `fetch`.
- `service-skeleton.py` — a minimal service implementing the same API, to run on the bench and test the module against
  before your production service exists.

## Trying it without your own service

Run the skeleton on the bench machine (Python 3 and `pyserial`):

```sh
python service-skeleton.py --port 8765 --token secret
```

It lists the machine's serial ports as `COM3`, `COM4`, … (or the `--ports` you name), streams each one, and accepts
input. Point a lab at `http://<bench>:8765` with token `secret`, bind a board to a port, and `boardlab console
<lab>-<board>` reads it.
