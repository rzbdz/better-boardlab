# Writing a lab backend

A "lab" in boardlab is any backend that can list boards and drive them. boardctrl board hosts, a Home Assistant
controller and a local bench are all labs; each is one **module** that registers a `Backend` on the boardd it runs in.
boardd, the CLI and the page know nothing of the backend itself: they call the `Backend` interface, and everything a
person reads (board names, ports, console) comes from that backend's answer.

This directory describes how to write one.

- [A serial-console lab](console/README.md) — the smallest complete backend: boards that have only a serial console,
  reached over a small HTTP service on the machine the boards are plugged into. It is written as a stand-alone module a
  machine installs from its own module market, so it can be removed without touching boardlab.

That first guide is deliberately narrow: no reset, no download mode, no flashing. It exists so a lab whose boards are
driven only through their console — a rack of systems under test, a Windows bench with USB serial adapters — can be
integrated with nothing but a console service and one module file.
