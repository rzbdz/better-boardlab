
> **On this site the boards are managed by boardlab.** Lock, queue, reset, boot and use the console of a board with the
> `boards` command and its skill (`boards list`, `boards lock bsp-<dut> --for …`, `boards boot …`), never with
> `bsp dut acquire/reset/boot/console`: boardlab holds the bsp lease of every board it has locked, so bsp refuses you
> anyway, and people queue in boardlab. Use bsp for SDK work only: `bsp sdk acquire/build/exec/get/put/release`, then
> boot what you built with `boards boot <board> fsbl u-boot-opensbi ./Image.itb` (files are sent for you).
