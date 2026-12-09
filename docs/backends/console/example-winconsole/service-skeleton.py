#!/usr/bin/env python3
"""A minimal console service for a console-only boardlab lab, to test the example module against on a bench.

It implements the API in ../README.md §3: list hosts and ports, stream a port's console as newline-delimited JSON, and
take input either on the console stream or as a POST. It is a starting point and a test harness, not a product: a real
service runs as a Windows service, names real ports, keeps a backlog, and stamps lines. This one has none of that.

    python service-skeleton.py --port 8765 --token secret [--ports COM3,COM4]

Requires pyserial (`pip install pyserial`). Without a real port it lists whatever --ports names and fails to open them,
which still exercises the module's listing and error paths.
"""
from __future__ import annotations

import argparse
import base64
import json
import queue
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import urlparse

try:
    import serial  # type: ignore
except ImportError:  # listed ports still work; opening one says why
    serial = None


class Port:
    """One serial port, held open, with a fan-out of the bytes it reads to every open console."""

    def __init__(self, pid: str, device: str, baud: int) -> None:
        self.id, self.device, self.baud = pid, device, baud
        self.state, self.note = "closed", None
        self.serial = None
        self.readers: list[queue.Queue[bytes]] = []
        self.lock = threading.Lock()
        self.alive = False

    def open(self) -> str | None:
        """Open it; the failure's one line, or None."""
        if serial is None:
            self.state, self.note = "error", "pyserial is not installed on the service"
            return self.note
        try:
            self.serial = serial.Serial(self.device, self.baud, timeout=0.2)
        except Exception as error:  # noqa: BLE001 — the reason is for a person
            self.state, self.note = "error", str(error)
            return str(error)
        self.state, self.note, self.alive = "open", None, True
        threading.Thread(target=self._read, daemon=True).start()
        return None

    def _read(self) -> None:
        while self.alive and self.serial is not None:
            try:
                data = self.serial.read(4096)
            except Exception:  # noqa: BLE001 — the adapter went away
                break
            if not data:
                continue
            with self.lock:
                for reader in list(self.readers):
                    reader.put(data)
        self.state, self.note, self.alive = "closed", "the adapter went away", False
        with self.lock:
            for reader in list(self.readers):
                reader.put(b"")   # empty means "lost" to that console

    def write(self, data: bytes) -> None:
        if self.serial is not None and self.alive:
            self.serial.write(data)

    def attach(self) -> queue.Queue[bytes]:
        reader: queue.Queue[bytes] = queue.Queue()
        with self.lock:
            self.readers.append(reader)
        return reader

    def detach(self, reader: queue.Queue[bytes]) -> None:
        with self.lock:
            if reader in self.readers:
                self.readers.remove(reader)


class Handler(BaseHTTPRequestHandler):
    ports: dict[str, Port] = {}
    token: str | None = None

    def log_message(self, *_args: Any) -> None:  # quiet
        pass

    def _authed(self) -> bool:
        return self.token is None or self.headers.get("X-Console-Token") == self.token

    def _json(self, status: int, value: Any) -> None:
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _error(self, status: int, message: str) -> None:
        self._json(status, {"error": message})

    def do_GET(self) -> None:  # noqa: N802 — http.server's name
        if not self._authed():
            return self._error(401, "token 不对")
        path = urlparse(self.path).path.rstrip("/")
        if path == "/v1/health":
            return self._json(200, {"ok": True, "hosts": 1, "ports": len(self.ports), "detail": ""})
        if path == "/v1/hosts":
            return self._json(200, {"hosts": [{"id": "bench", "title": "bench"}]})
        if path == "/v1/ports":
            return self._json(200, {"ports": [
                {"id": port.id, "device": port.device, "baud": port.baud, "state": port.state, "usb": None, "note": port.note}
                for port in self.ports.values()
            ]})
        parts = path.split("/")
        if len(parts) == 5 and parts[:2] == ["", "v1"] and parts[2] == "ports" and parts[4] == "console":
            port = self.ports.get(parts[3])
            if port is None:
                return self._error(404, f"没有串口 {parts[3]}")
            history = "history=1" in (urlparse(self.path).query or "")
            return self._stream(port, history)
        return self._error(404, f"没有 {path}")

    def _stream(self, port: Port, history: bool) -> None:
        if port.state != "open":
            reason = port.open()
            if reason is not None:
                return self._error(503, reason)
        reader = port.attach()
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson")
        self.end_headers()
        hello = {"t": "hello", "port": port.id, "device": port.device, "baud": port.baud}
        try:
            self.wfile.write((json.dumps(hello) + "\n").encode())
            self.wfile.flush()
            while True:
                data = reader.get()
                if not data:
                    self.wfile.write((json.dumps({"t": "lost", "reason": port.note or "端口断了"}) + "\n").encode())
                    self.wfile.flush()
                    break
                line = {"t": "o", "d": base64.b64encode(data).decode()}
                self.wfile.write((json.dumps(line) + "\n").encode())
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            port.detach(reader)

    def do_POST(self) -> None:  # noqa: N802 — http.server's name
        if not self._authed():
            return self._error(401, "token 不对")
        path = urlparse(self.path).path.rstrip("/")
        parts = path.split("/")
        if not (len(parts) == 5 and parts[:2] == ["", "v1"] and parts[2] == "ports" and parts[4] == "input"
                and parts[3] in self.ports):
            return self._error(404, f"没有 {path}")
        port = self.ports[parts[3]]
        if port.state != "open":
            reason = port.open()
            if reason is not None:
                return self._error(503, reason)
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length).decode("utf-8", "replace") if length else ""
        for line in body.splitlines():
            if not line.strip():
                continue
            try:
                frame = json.loads(line)
            except json.JSONDecodeError:
                continue
            if frame.get("t") == "i" and isinstance(frame.get("d"), str):
                port.write(base64.b64decode(frame["d"]))
        self.send_response(204)
        self.end_headers()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--bind", default="0.0.0.0")
    parser.add_argument("--token", default=None)
    parser.add_argument("--ports", default="", help="comma-separated port ids; default: the machine's, via pyserial's list_ports")
    args = parser.parse_args()
    names = [name.strip() for name in args.ports.split(",") if name.strip()]
    if not names and serial is not None:
        names = [info.device for info in serial.tools.list_ports.comports()]
    Handler.token = args.token or None
    Handler.ports = {name: Port(name, name, 115200) for name in names}
    server = ThreadingHTTPServer((args.bind, args.port), Handler)
    print(f"console service on http://{args.bind}:{args.port} ({len(names)} ports: {', '.join(names) or 'none'})")
    server.serve_forever()


if __name__ == "__main__":
    main()
