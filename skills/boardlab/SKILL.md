---
name: boardlab
description: 通过 boardlab CLI 使用实验室开发板和 SDK：先拿锁，再复位、进下载模式、看串口、发命令；在构建服务器上租 SDK 源码树、编译、改代码（boardlab sdk）；用 SDK 的产物或本机文件内存启动、刷机，或用镜像市场里的镜像、刷机包（链接或文件）刷机，可以只刷几个分区；用完放锁。要操作开发板、编译并在板子上验证内核或固件、看板子串口输出、找新接上的板子时使用。
---

# 开发板（boardlab）

所有开发板由中心的 boardd 统一管理（`boardlab remote show` 看连的是哪台）。拿锁后正常步骤就是：

```sh
boardlab lock <板子> --for "调试 U-Boot 网络"   # 被占用时退出码 3
boardlab reset <板子>                          # 或 download / boot --sdk / flash
boardlab log <板子> --lines 200                # 串口；send 可以发命令并等结果
boardlab unlock <板子>                         # 锁没有时间限制，用完一定放
```

**板子是一次性的。** 板子是共享、临时、用完就交还的，上面跑的系统只是 agent 临时起的调试系统，没有长期运行的需求，板子内部的
状态通常一点都不重要。不需要保留数据或收集产物时，**复位就是 `reset`**：留下的进程、临时脚本、测试循环（比如正在跑的
suspend aging）在 `reset` 之后全都没了，不用去查进程树、自启脚本或逐项清理。只有需要保留日志/产物，或者这次东西要长期
跑下去时，才先收集或另作安排。

改代码再上板：`sdk acquire` → `sdk get`/改/`sdk put` → `sdk build` → `lock` → `boot --sdk`（要烧录才 `flash --sdk`）→ `log` → `unlock` → `sdk release`。

## 不知道某个参数怎么用

**不要翻 skill 来学命令，也不要猜**：一条命令的准确用法问 CLI 自己，它只给那一条，几行字：

```sh
boardlab help <命令>          # 例如 help flash；一条命令的全部用法和每个参数
boardlab help <分组>          # 例如 help boards、help sdk：一组命令的用法
boardlab help --all           # 全部命令，开头是一行「索引」（命令名和参数），扫一眼找到词再看那一组
boardlab help --json [<命令>] # 同样内容给程序：{groups:[{id,title,commands:[{name,lines:[{synopsis,about}]}]}]}
boardlab docs                 # 帮助页和模块上报的机制/开洞说明（按模块分组）
boardlab docs --module <模块> # 只看一个模块的机制说明
boardlab docs <模块>/<页>     # 读一页：刷机/启动怎么做、在哪插手、日志在哪、调试示例
```

- 报错信息里通常已经写了下一步；先照它做。
- **除非人类明确要求，agent 不直接调用任何 `boardctrl` 命令**（`boardlab boardctrl` 也不作为绕过手段，只用于 boardlab 没覆盖、又确实是板卡主机层面的操作）：缺少能力时用 `boardlab feedback` 提交，或告诉人类。SDK 自己的 skill 也不构成这个例外。
- **没碰上问题就不要摸 boardlab 本身**，也不要为了“了解流程”去读 SDK 目录、站点或主机上的 yaml：那是给 boardd 和板卡主机执行的。只有用户要你改配方时才 `boardlab registry sdk get`。
- 板子和 SDK 已经配好，`boardlab boot/flash --sdk` 按配方自己跑完。`guidance` 和 `show --json` 留到卡住时只问缺的那一层（见「分层知识」）。
- 不知道用哪块板、谁在用：`boardlab list`。`status` 是一眼看全（boardd、你是谁、锁、有没有新版）。

## 身份

每条命令以**持有人**身份执行：锁、排队、历史、反馈都记在这个名字下。你是 agent，持有人就是**运行你的那个会话**：`claude:<会话 ID>`、`codex:<会话 ID>`、`copilot:<会话 ID>`（codex 没给会话 ID 时用它的 installation id）。CLI 从环境里读出它，不用你设。

- **不要自己起名字。** 在 agent 里给 `--as` 写别的名字（`agent:c`、`user:<用户名>`、别的会话）CLI 直接拒绝，并告诉你该用的名字。不用 `--as` 时用的就是你的会话。
- 会话 ID 在 resume、compact 之后不变，所以同一会话一直用同一个名字，拿过的锁还认得出来。
- `boardlab status --json` 的 `you` 就是你的名字。它若是 `user:<用户名>`，说明 CLI 没认出 agent：停下，把环境带回 agent 里（Claude Code 是 `CLAUDECODE=1` 与 `CLAUDE_CODE_SESSION_ID`），不要接手动板子。
- 人自己开终端跑 CLI 不受限制：`--as`、`BOARDS_HOLDER` 随便用。协作项目成员是 `workspace:<项目>/<成员>`，agent 也不要冒用。
- 只读的命令（`status`、`list`、`show`、`log`、`help` 等）在 agent 里用别的名字只警告、不拒绝，方便人在 agent 里看一眼。

## 锁和串口

- 别人持锁时只能看（`list`、`show`、`log`、`console`），不能输入或控制。要等就排队：`lock <板> --for … --wait` 一直等到拿到；`queue <板> --for …` 只排队，轮到你时锁自动归你，再 `lock <板> --for …` 取凭证。拿锁时板子正被人用，会等最多 60 秒、页面问那个人让不让；被拒就是没拿到，别抢，等他放锁或换板。
- 持锁期间串口有 serial-mux 输入闸门：`boardlab send` 自动通过；直接用 `smtty` 时要带 `lock` 打印的 `--token`，否则输入被丢弃。同一块板上的操作都走 boardlab，不要再用 `boardctrl dut acquire/reset/boot` 直接动它。
- 抢锁只有人能做，agent 只能请用户处理。
- `<板>.<die>` 指定多芯片板的芯片（`send evb.die1 …`）。所有命令都支持 `--json`，解析结果用它。脚本要把 stderr 上的提示（版本落后的提示、`已发送（行尾 …）` 这类进度行）全静音：每条命令加 `--quiet`，或整组命令前设 `BOARDS_QUIET=1`；报错照样走 stderr。
- 槽位（`list` 里的「槽位 host1/s3」）可以当板名用：`lock host1/s3`、`console host1/s3`。槽位里换了板子：拿锁后 `refresh <槽位> [--name <新名字>|--rename]`，不要 remove 再发现，锁跟着槽位走。
- 几个槽位放同一类板子时，用备注区分它们现在在做什么：`note <板> <一句话>`（如「对照用的板子」，最多 500 字），`note <板>` 看现在的，`note <板> --clear` 清掉。备注只给人看，不改名字；`list` 和网页上都会显示。
- 「空槽位」是还没登记板子的串口：`lab methods boardctrl --slot <主机>/s4` 看发现方式，`lab discover boardctrl --method <方式> --slot <主机>/s4 --yes` 在上面找板（会复位没登记的线）。
- 板子识别不出来（`show <板> --json` 里 `soc` 为空、没有下载口、`lab.sdks` 为空）：拿锁后 `set <板> --soc <soc> --usb usb:<x-y> --fdl button` 补齐（也能改 `--model`、`--sdks`、`--reset-pin`、`--fdl-pin`）。boardd 用你锁上的租约去改。
- `reset` 只是**尽力**让板子启动它自己的系统，不保证：有能启动的系统就进去，没有就停在 boot ROM，系统坏了可能中途失败。`list` 的「复位：」只说明这块板复位后会去哪（尽力启动板载系统，或停在下载模式），不代表一定进得去。要**一定停在下载/刷机模式**，用 `download`（旧名 `fastboot`），不要拿 `reset` 代替；`reset` 之后自己看串口确认有没有进系统，不要直接等 fastboot 设备。`boot`、`flash` 默认也会先复位进下载模式。后端具体用什么办法（例如 `show <板> --json` 里的 `lab.mediaBoot.method`）是实现细节，不是保证。自定义槽位没有下载模式脚本的板子只能复位（`download` 报「只能复位」），不要改槽位脚本。
- `lab.attention` 不为空：板子在等人按 RESET 之类的操作。复位、boot 放后台，把提示原样告诉用户，用户说做完了再 `confirm <board> --request <lab.attentionRequest>`。`lab.heldBy` 不为空：有人直接在 boardctrl 里租着，拿锁会失败，要等就 `queue`。
- 后端能单独控制继电器时（`relay <board>` 会说不说）：`relay <board>` 列出通道，`relay <board> power pulse --ms 3000` 断电重启。复位和下载模式仍用 `reset`、`download`；只在用户要求或它们做不到时才动线，并说明动了哪根。
- 认板子只看 `list` 和扫描结果，不要猜 `/dev/ttyUSBn`。板子在哪台主机、怎么连，只有 boardd 知道，不要绕过它直接配置（boardlab 没覆盖的底层操作才用 `boardlab boardctrl …`，见下）。

## 测休眠和唤醒：用墙钟和状态，不用内核时间戳

串口和 dmesg 里那种 `[  126.534]` 是内核的**单调时间**，suspend 期间它**不前进**：醒来以后续写的行紧挨着拼在
睡前那行后面，所以 dmesg 相邻两行的差值不是真实经过的时间。看到下面这样，不要据此说「刚睡就被唤醒、没进 D2」——
它可能正常睡了十几秒：

```
[126.751925] CPU1: off
[126.753625] Enabling non-boot CPUs ...
```

- **睡了多久**用墙钟：板子系统里 `journalctl -b -o short-precise` 的 `PM: suspend entry` 与 `PM: suspend exit`
  两行的时间差；或用串口日志在**主机侧**收到这两行的时间差。`boardlab log <板> --timestamps`（或 `console <板> --timestamps`）
  在每行前面写 boardd 收到它的绝对时间（`--json` 每行带 `ts`，`--since <ISO 时间>` 只看这以后收到的行，见 `boardlab help log`）；
  `boardlab logs <板>` 的 `--since`/`--until` 按行自己的时间筛，见 `boardlab help logs`；只看最近一次启动到现在的日志用 `boardlab logs <板> --boot 1`。
- **有没有真的进 D2/D3** 看寄存器或状态，不看 dmesg 的打印间隔；具体读哪个、怎么读，问它那一层：
  `boardlab guidance --soc <soc>`、`boardlab guidance --sdk <sdk>`（有的 DUT 镜像没有 `devmem`/`busybox`，读 `/dev/mem`
  要按它笔记里的方式来）。

## 等结果，不要 sleep

能阻塞等就别盲等：`send --wait`、`console`、`boot`/`flash` 的任务都是阻塞的。但**一次 wait 不超过约 30 秒**：等不到就先 tail 一下串口看清卡在哪，再决定继续等、换方法还是停。

- 30 秒以内：`boardlab send <board> '<命令>' --wait '<正则>' --timeout 30s`，退出码说明等到没有。
- `send` 默认用 CR 结束一行（终端回车发的字节）：UEFI Shell 这类固件只认 CR，LF 不会被当成回车，命令会粘成一行不执行。要别的行尾用 `--eol cr|lf|crlf|none`；`--raw` 原样发送（`send <board> $'cmd\r' --raw` 是老写法，照样能用）。只发一个回车（敲一下 Enter）：`boardlab send <board> ''`。串口回显的输入行不算输出：`send` 的输出里没有回显的那一行，`--wait` 也从回显之后开始匹配（`send <board> 'echo READY' --wait READY` 等的是命令的结果，不是命令本身）。
- 会超过 30 秒的（开机、刷机、大文件）：「等 30 秒 → tail 看 → 再等」。一次看 `log <board> --lines 60`（要筛就 `--grep`），跟着看 `console <board>`。出现提示符/登录行就继续，看到 panic、卡死、重复重启就停下来报告。只看最近一次或最近 N 次启动：`boardlab logs <board> --boot 1`（日志首行从这次启动的开头算起，含 boot ROM/SPL/U-Boot/Linux 各阶段；`boardlab serial <board> --boot N` 同义，`boardlab console <board> --boot N` 只打印最近 N 次启动的历史后退出）。

  ```sh
  deadline=$((SECONDS + 300))
  for i in 1 2 3 4 5 6 7 8 9 10; do
    boardlab send "$B" ' ' --wait 'login:|~ # ' --timeout 30s && { echo booted; break; }
    boardlab log "$B" --lines 60 | grep -E 'Kernel panic|Please RESET|Synchronous External Abort' && { echo "启动失败"; exit 1; }
    boardlab log "$B" --lines 8 | tail -8
    [ $SECONDS -ge $deadline ] && { echo "超时"; exit 1; }
  done
  ```

- 启动/刷机是后台任务：`boot …` 会跟着任务走，`--timeout` 给比预期略长；等太久 `cancel <board>`。boardd 中途重启时命令会说一次「连接断了」然后接着跟到结束，按真正结果退出（0 成功；失败、取消、被打断都不是 0）。被打断的不要直接重跑，先看板子现在什么样。
- `cancel` 让正在做的那一步停下（连同它起的进程），锁还在你手里；被取消的命令以**退出码 4** 结束（3 是被占用或连不上）。不要当成功，也不要自动重跑。
- 确实没有阻塞接口时才轮询，间隔从短到长并设总超时，拿到立即继续。

## 让人随时能插话：后台开着 `chat --poll`

人在页面上看着的时候，与其切到你的窗口再切回来，不如让他直接在 boardlab 的「对话」窗口里说。你在开始一段需要人
在场的工作前（或拿了锁之后），**在后台**起一个：

```sh
boardlab chat --poll --session <短名字> &
```

- 没有消息时它一直阻塞；人在页面上说一句，它就打印出来，然后接着等。**每一两步之间看一眼它的输出**（读后台日志），
  再继续。
- 回话用（很快，不阻塞）：`boardlab chat --reply "正在复位，大约 10 秒" --session <短名字>`。不写 `--session` 就用
  你自己的会话名。
- 页面上的「对话」窗口要能看到这次会话：让人在页面上开同名对话，或者你先 `--reply` 一句（会在页面上开出来）。
- 做完 `boardlab chat close --session <短名字>`，或直接停掉后台进程；窗口会显示“没有 agent 在听”。
- 对话**不保存**：boardd 重启、结束对话、换名字都是新的一次。只放能帮人**现在**决定的一句话（哪个针脚、哪行日志、
  要不要复位）；长日志留在板子的日志里，不贴进对话。
- 值得人反馈的，也可以 `boardlab ask`；`chat` 是随手一问一答，`ask` 是需要人**动手**做一件事并等你拿到结果。

## 请人帮忙（插拔、接线、按键）

板子外面的事你做不了。别猜、别假设已经插好，用 `ask` 请人并等结果：

```sh
boardlab ask "把这块板的 USB 线插到 2-1.1" --kind 插拔 \
  --body "插好后串口会打印 ROM: usb download handler；下载口应出现在 usb:2-1.1" --timeout 10m
```

- 标题一句话说清做什么；`--body` 写怎么做、做完是什么样（能验证的现象）。
- 阻塞等人：0 表示做好了（输出有人的说明），3 表示人明确说做不了，超时是错误并提示请求还在等。人忙时不要反复重发，用 `ask list` 看状态，要接着等就 `ask <同样标题> --key <同一个键>`；写脚本用 `--no-wait` 再轮询。
- 不要用它代替你能做的事（拿锁、复位、串口）。做完自己验证：看串口、看下载口、`list`。人说「线不够长」「没有这个口」时换办法或告诉用户。

## SDK：编译、改代码、启动

SDK 源码树在构建服务器上，通过 `boardlab sdk …` 用（由 boardd 那边的 boardctrl 执行，`boardlab sdk help` 列出全部）：

```sh
boardlab sdk list                                   # 有哪些 SDK、在哪台构建服务器
boardlab sdk acquire sdk-a --task fix-usb           # 租源码树：切到任务分支 boardctrl/fix-usb；用完 release
boardlab sdk exec sdk-a -- git -C linux-6.18 log --oneline -3
boardlab sdk get sdk-a linux-6.18/drivers/usb/x.c -o x.c
boardlab sdk put sdk-a linux-6.18/drivers/usb/x.c x.c
boardlab sdk build sdk-a kernel
boardlab sdk release sdk-a
```

**先对齐上游，除非用户明确说就在本地分支上做。** `acquire` 从源码树当前检出的提交切出任务分支，可能落后远端。改代码前对每个开发仓库（`sdk show` 列出）fetch 再比较：

```sh
boardlab sdk exec sdk-a -- git -C linux-6.18 fetch origin
boardlab sdk exec sdk-a -- git -C linux-6.18 status -sb                 # 是否 behind
boardlab sdk exec sdk-a -- git -C linux-6.18 log --oneline HEAD..@{u}   # 远端有、本地没有
boardlab sdk exec sdk-a -- git -C linux-6.18 log --oneline @{u}..HEAD   # 本地有、远端没有
```

- 已最新：继续。只落后、无本地独有提交：告诉用户落后多少，**问**要不要基于最新远端开发；同意后在刚切出的 `boardctrl/<task>` 上 `git merge --ff-only @{u}`（提交任何东西之前）。
- 有本地独有提交、已分叉或没设上游：不要自己 rebase/reset，说清看到了什么，问用户用哪个基线。fetch 失败：说出来，问用户是否就用本地状态。永远不动所有者自己的分支。
- `show <board> --json` 里 `lab.sdks` 是这块板能跑的 SDK，不在里面的不要硬启动。

编好以后在板子上验证，不用拷产物：

```sh
boardlab boot boardctrl-board-1 --sdk sdk-a        # 纯内存启动：板卡主机自己去构建服务器取
boardlab flash boardctrl-board-1 --sdk sdk-a       # 要烧录时才用；先说明原因
boardlab log boardctrl-board-1 --lines 300
```

- **`boot --sdk` 是纯内存启动**：各阶段用 `fastboot stage` 送进 RAM 再 `continue`，NOR/UFS 上的固件一个都不读。改了其中任何组件，重新构建后同样的命令再 RAM 启动就能验证，**不需要先烧 NOR**；只有 `flash --sdk` 才写存储。
- 但“改了源码”和“RAM 启动的是改后的东西”之间隔着**打包**：配方 stage 的是某个产物文件，它可能把别的组件嵌在里面。改了源码只重跑它自己的构建目标、没重打包那个产物，启动的仍是旧代码。每个 SDK 哪个阶段由哪个产物重新打包写在它的 skill 里（`guidance --sdk <sdk>`），改 U-Boot/OpenSBI/ESOS/FSBL 之前先看一眼。
- 停下来调：`boot <board> --sdk <sdk> --break <名字>` 停在 recipe 的 `breaker:` 那一步（常见 `uboot`、`edk2`；页面启动对话框的「停在哪」列出可用名字，没列的不要猜）。
- SDK 配方拿不到的本机自定义文件才用 scp：`boot <board> fsbl u-boot-opensbi ./Image.itb`。URL 或板端已有路径用 `boot <board> https://…/Image.itb`、`boot <board> host:/绝对路径`，由板端自己取并算 sha256，不上传。
- 详情、打包和 FIT 见 [boot.md](boot.md)。

## 刷机

现成的刷机包（链接或本机文件）用 `flash <board> <链接|文件> [--flasher <工具>]`；镜像市场里的用名字，不用拼链接：

```sh
boardlab images                                    # 有哪些市场
boardlab images <市场>:<目录> --soc <soc>           # 一层目录，新的在前
boardlab images <市场> --find <文字> [--soc <soc>]  # 读整个市场，只列名字里有这几个字的
boardlab images <市场>:<镜像> --targets             # 这个镜像能刷到哪些板
boardlab flash <board> --image <市场>:<镜像> --plan  # 只看会写哪些分区，不碰板子（要拿锁）
boardlab flash <board> --image <市场>:<镜像> [--partitions a,b] [--reset]
```

- `--plan` 列出每个介质上的分区、包里对应的文件、能不能单独刷（`·` 标记的），最后一行是 `--partitions` 能用的分区名。`--partitions a,b` 只刷这几个：
  一个名字在哪个介质上都写（比如 `env` 在 NOR 和介质上各有一份，两边都写），写哪几个介质由刷机工具照板子自己定，人挑的是分区。
  末尾标「系统」的是启动链自己的分区（例如 `fsbl`、`u-boot`），和别的分区一样可以单独刷；
  只换内核/rootfs 时别带上它们。**不要**为了“只刷 bootloader”去重刷整包。
- 用户说“刷最新的”时，先 `images` 或 `--find` 找到这块板 SoC 的最新那个，说清是哪个再刷。
- http(s) 链接由板子所在主机自己下载，主机可能留一段时间，同一链接再刷不再下载；内容换过了加 `--refresh`。本机文件先由 CLI 传到 boardd 再到板卡主机。都要拿锁，会改写存储，先说明原因；`lab.canFlashPackage` 为 false 的板子不支持。
- `--flasher` 不填时主机按板子、SoC、主机的顺序选第一个能用的刷机工具，下载前就检查好；指定一个但主机上没有或用不了会报错并列出可用的。

**调试一次启动/刷机（命令顺序、耗时）**：`boot`/`flash` 的完整步骤由后端（SDK 配方或站点让刷机工具执行的步骤）跑，boardlab 把后端报上来的每条命令和输出按运行编号存起来，每行带时间和工具名，和串口时间用同一套时钟：

```sh
boardlab history <board> --kind flash --verbose --timestamps   # 抓刷机调用了哪些命令、哪个工具、每行什么时间（毫秒）
boardlab history <board> --kind boot --verbose --timestamps    # 同样看一次启动/内存启动的每一步
boardlab log <board> --timestamps                              # 串口每行被主机读到的时刻，和上面按时间对齐
boardlab boot <board> --sdk <sdk> --dry-run                    # 动手前先看配方要执行的命令
boardlab flash <board> --sdk <sdk> --dry-run                   # 刷机也一样
```

- 指定自己编的 FSBL/U-Boot/内核内存启动：`boardlab boot <board> <本机文件>...`（见 [boot.md](boot.md)）。板卡主机上选哪个刷机客户端/设备节点、刷机工具怎么被执行，由后端的 SDK 配方和站点决定，不在 boardlab 里；它们执行了哪些命令看 `history … --verbose --timestamps`，具体机制问 `boardlab guidance --soc <soc>`、`boardlab guidance --sdk <sdk>` 或 `boardlab guidance --dut <board>`。
- 想停在一个阶段后自己手动操作串口/主机：`boot <board> --sdk <sdk> --break <名字>`；不 reset 直接接着用板子已有的等待态：`boot <board> --no-reset …`。板卡主机上还有哪些命令用 `boardlab help` / `boardlab help <分组>` 看。
- 单分区、单工具、看会写哪些分区：`flash <board> <包> --plan`、`--partitions a,b`、`--flasher <工具>`；网页上运行日志的「详情」同样带每行时间和工具名。
- 刷机工具、板卡主机、SDK 配方各自的机制和调试钩子（flasher 选择、阶段、设备节点、日志位置、示例）由它们的模块上报，用 `boardlab docs` 按模块看、`boardlab docs <模块>/<页>` 读。

## 救砖：板载系统起不来时，从内存起一个 SDK 系统去改它

改了板载 `/boot` 里的内核（比如换掉 `vmlinuz`）后板子启动就 panic、挂不上 rootfs，而板载存储本身没坏——这时不要
烧整包，也别在 UEFI Shell 里改（EDK2 的 bootfs 常是只读 Ext4，`mv`/`cp` 报 `Write protected`，GRUB 命令行又难敲）。
拿锁，用一份**干净的** SDK 从 RAM 起一个自己的系统，在它里面挂载板载分区、把文件改回去：

```sh
boardlab lock <板> --for "救砖：改板载 /boot"
boardlab download <板>              # 复位进下载模式
boardlab boot <板> --sdk <sdk>      # 纯内存启动，不读板载存储
boardlab log <板> --lines 200       # 等 SDK 系统自己的 shell
```

在 SDK 系统的 shell 里（盘名用 `lsblk`/`blkid` 看，不要猜）：

```sh
mount <板载 rootfs 分区> /mnt
mv /mnt/boot/vmlinuz-<版本>.orig /mnt/boot/vmlinuz-<版本>    # 换回备份
sync; umount /mnt
```

改完 `boardlab reset <板>` 让它从板载存储启动，`boardlab log` 确认起来了再 `boardlab unlock <板>`。

- **必须用干净的 SDK**：不能用你正在改的那棵源码树起的 SDK——它和坏掉的内核用同一个 output，RAM 起的系统同样挂不上
  rootfs。干净的那份由站点提供，`show <板> --json` 的 `lab.sdks` 里能看到；分不清哪份干净就问 `boardlab guidance`。
- SDK 系统跑在 initramfs 里，不依赖板载 rootfs 起来；它自己手动 `mount` 真实分区，所以**能写**。
- **换内核前先把原文件备份成 `.orig`**，坏的那次就靠它退回。
- 挂上去先确认是**这块板的**盘（`lsblk` 里的容量/型号对得上）再改；同一台主机上可能接着别的板的存储。

## 分层知识：先问平台，再问 SDK，不要问用户

这份 skill 只讲开发板和 boardlab 的规矩。**这块硬件的知识**（这颗 SoC 的坑、这个 SDK 的用法、接线约定）由配置层分级提供，随站点变化，用命令问：

```sh
boardlab guidance --list            # 这一层有哪些可问
boardlab guidance                   # 第一层：站点和 platform 的通用提示
boardlab guidance --soc <soc>       # 第二层：这颗 SoC 的笔记 + 资料在哪
boardlab guidance --sdk <sdk>       # 第三层：这个 SDK 的 SKILL.md
boardlab guidance --dut <board>     # 一次问全：它的 SoC + 它列出的每个 SDK 的各层
```

- **碰上问题才问，不是每个任务开头都问**。`--dut` 的答案里板子列出的**每个** SDK 的 skill 都在；内容相同的只出现一次，标题写着是哪几个共用的。
- 每一层只回答自己那层：通用提示给一屋子板子，SoC 笔记是复位方式、串口电平、boot ROM 行为，SDK skill 是怎么编译、启动、有哪些变形。上层不重复下层。
- `--list` 里没有你要的 SoC/SDK：说明缺什么，`boardlab feedback --kind design` 报一条，不要反复问用户，也不要自己去主机上找文件。
- 需要更多（某块板的接线、实验室的特殊步骤）：看板子页的 `help`；没有就说明缺什么再报 feedback。

## 给 SDK 加启动或刷机方法

SDK 定义（构建服务器、路径、组件、产物、load/download 两套步骤）在中心的 SDK 目录里，改了马上推到每台板卡主机。**不要改任何机器上的 yaml**（主机的 site、本机的 `~/.config/boardctrl`）：副本不会生效，下次部署被覆盖。

```sh
boardlab registry sdk get sdk-a -o sdk-a.yaml       # 第一行记着版本号，别删
# 编辑 sdk-a.yaml
boardlab registry sdk put sdk-a -f sdk-a.yaml --check   # 只校验：整个目录带着改动加载、所有流程排一遍
boardlab registry sdk put sdk-a -f sdk-a.yaml -m "…"
boardlab registry sdk recipe sdk-a download -f steps.yaml -m "…"
boardlab registry sdk history sdk-a                 # rollback sdk-a <版本> 回到旧版
boardlab registry hosts                             # 每台主机拿到的目录版本
```

- put 会逐台列出 `delivered rev N, verified, in effect` 或 `NOT DELIVERED`（原因和 `next:`）。怀疑主机拿的不是最新版就 `registry refresh`；一台都没拿到时会报错。没送到的主机不要自己去改它的文件：告诉用户并报 feedback。
- 别人在你之后改过同一个文档，put 报冲突：重新 get、在新版本上改再 put，不要 `--force`。
- 校验不过什么都不会写。新流程没在硬件上验证过，`-m` 里写明；第一次用它刷机前告诉用户。

## 新接上的板子

- 网页上每台主机/空槽位有「发现这块板」：选实验室上报的方式，按字段填。CLI：`lab methods <实验室> [--host] [--slot]` 看方式和字段，`lab discover <实验室> --method <方式> [--set 字段=值 …] [--host] [--slot] [--yes]` 运行。
- `slots boardctrl` 列出没有板子用的串口和下载口。已经没有按钮/复位线、人已按住 BOOT 的板子：`lab discover boardctrl --method bind --host <主机> --set usb=<下载口> --set console=<串口> --set soc=<SoC> [--set sdk] [--set board] [--set name] --yes`。
- 登记后 SDK 由 SoC 和 SDK 目录决定；改它用 `set <板> --soc <SoC> [--sdks a,b]`，`set --model <型号>` 记型号。
- 自动发现会逐个拉没人用的复位线、复位板子，只在用户要求时运行；找到的是建议，`proposals apply <id> [--name <板名>]` 才登记。知道接在哪些排针时给 `--set prefer=12,13` 先试。卡住或不想要了：`lab cancel <实验室>`。

## 模块和模块市场

boardd 能做什么由它装的模块决定。`boardlab module` 列出装了的（要什么 `inject`、给什么 `provide`、在不在跑，不在跑会说为什么）；`module search <文字>` 在装了的和市场里一起找。市场：`market` 列出加了哪些，`market show <市场>` 看提供什么，`market add <市场> <git 地址>` 加一个。装一个市场模块用 `module install <模块>`，拿掉用 `module uninstall <模块>`（它的设置一起删掉，代码还在市场里）；它们写 `boardd.json` 的 `modules`，**改完重启 boardd 才生效**，网页上的市场页会自己重载。手写设置用 `module change <市场> <模块> <设置文件|->`。

- 不要改 boardd 状态目录或市场复制品里的文件（那是 git 复制品，`market update` 会盖掉）：要改就去改市场仓库。
- 模块显示「等着」说明它 `inject` 的服务没人提供：看是哪个模块没装或起不来，别硬重启。`module --json` 先看再说。

## 全部接口

`GET /api/openapi.json`（和网页上的「API」页一致）列出 boardd 全部接口。CLI 没覆盖到的先在这里找，再用自己的命令或 HTTP 调（地址见 `remote show`）。

## boardlab 不够用时：一定提 feedback

**只要框架不合理或有漏洞，就提一条，哪怕你已经绕过、任务也做完了**——不提，下一个 agent 还会踩。这些情况都提：命令报成功却没生效；输出和事实对不上；你做了 skill 说不要做的事（改主机 yaml、直接调 boardctrl、ssh 到主机）；少了接口或字段只能猜；文档/帮助和行为不一致；报错没说清原因或提示的办法不管用。

`boardlab feedback "<哪里不对、现在只能怎么绕开、希望提供什么>" [--kind bug|api|design|feature|other] [--subject <标题>]`。先 `feedback list` 看有没有提过，不要重复。**一发现就提，不要等任务做完**；用户的任务照常往下做。最后汇报时一句话说明提了哪条（`#编号`）。不在 CLI 手边也可以走 HTTP（`GET /api/feedback?status=open`、`POST /api/feedback`）。

## 规则

- `lab discover` 会复位没人用的板子，只在用户要求时运行；先 `lab methods` 看方式。
- 扫描（`scan --yes`）会逐个切换槽位上的板子并重启所有串口守护进程；有任何一块板被拿着锁时 boardd 拒绝扫描。不要为扫描放别人的锁。
- 烧录、擦除、改板上持久配置（`saveenv`、写 EEPROM）可以持锁时做，结论里写明做了什么、用的什么镜像。
- `stage <board> <固件名>` 只往内存加载 boardd 自带的固件（`firmware` 列出，每条带来源和 sha256；固件由模块登记，发行版本身不带），不写板子；用之前说明目的。
- 结论要附 `log` 的相关输出或 `show <board>`，不要只凭记忆说“已经启动”。
