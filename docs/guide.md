# boardlab guide

## 模型

- **槽位**：控制器上的一路，含一个复位实体（`switch.*`，`turn_on` 产生复位脉冲）和一个 fastboot 实体（`button.*`）。控制器以外的板子可以用自定义槽位，见下文。
- **板子**：占用一个槽位，可以有多颗芯片。锁加在整块板上，因为复位会影响整块板。板子是共享、临时、一次性的：板上跑的系统是临时起的调试系统，没有长期运行的需要，内部状态通常不重要；不需要保留数据或产物时，`reset` 就是复位，遗留的进程和临时文件都随之消失。
- **芯片**：每颗芯片有自己的串口，可能还有自己的下载口（USB 端口路径，例如 `3-2.3`）。串口按 `/dev/serial/by-path/...` 登记，并记下对应的 serial-mux 别名。不用 by-id，是因为没有序列号的转接头在 by-id 下会共用同一个名字。Espressif 的 USB 串口是复位控制器本身，打开它可能把控制器复位，所以扫描时会跳过。
- **数据库**：boardd 用自己的 SQLite 数据库（文件权限 600），需要时可以导出 TOML。板子只来自确认过的扫描结果或手工登记，不从任何旧文件导入。Home Assistant 的地址和令牌在网页「设置」里填写。槽位由 boardd 自己维护：HA 验证通过时、boardd 启动时和每次扫描前，都会从 HA 读出名字形如 `board_N_reset` 的开关和 `board_N_fastboot_mode` 的按钮，归到槽位 N，不需要人确认。HA 里不见了的槽位会被删掉，除非上面还登记着板子。

### 自定义槽位

Home Assistant 控制器管不到的板子（例如接在米家插座上、靠断电重启的板子），可以在网页「设置」里添加自定义槽位：填一个槽位号，贴上复位脚本，fastboot 脚本可选。CLI 用 `boardlab slot set <n> --reset-script <文件> [--fastboot-script <文件>] [--label <名称>]` 和 `boardlab slot remove <n>`。

- 没有 fastboot 脚本的槽位只能复位，`fastboot` 会被拒绝。
- 脚本在 boardd 所在机器上以 boardd 的用户身份运行：首行有 `#!` 就用指定的解释器，否则用 bash。环境变量 `BOARDS_SLOT`、`BOARDS_ACTION`（`reset` 或 `fastboot`）和 `BOARDS_BOARD` 告诉脚本是谁在调用。超过 2 分钟没结束会连同它启动的进程一起终止；退出码不是 0 算失败，输出的最后几行会记进操作记录。
- 控制器已经用了的槽位号不能再用；以后控制器报出同一个号，自定义槽位保持不变。槽位上还有板子时不能删除。
- 网页上任何人都能新建和修改脚本，等于能在这台机器上执行命令，所以网页只应开放给可信的网络（见[「安全边界」](security.md)）。
- **在线串口**：只有 serial-mux 守护进程确实绑着设备的串口，才能打开控制台或输入；没绑设备的串口会显示「未绑定设备」。

## 远程实验室

别人维护的板子集群，boardd 也能接进来，用法和本机的板子一样：同样拿锁，同样 `reset`、`fastboot`、`console`、`send`、`stage`、`boot`。boardd 看板子在哪个实验室，用那个实验室的驱动做这四件事：复位、进下载模式、串口、往下载口加载文件。

每个实验室是某个后端模块的一个实例，实例名写在 boardd 的配置里（见「模块和配置」），板子登记成 `<实例名>-<设备名>`。现在有的后端：

- `boardctrl` 模块：boardctrl 管理的板卡主机（[boardctrl](https://github.com/rzbdz/boardctrl)；boardd 在第一次安装主机时从 boardctrl 市场取它固定的版本，发行版本身不带这份源码）。boardd 只通过 boardctrl 命令行（`--json --stateless`）操作它们：列表、租约、复位、进下载模式、`stage`、`boot` 都是 `boardctrl dut …` 命令，串口走 `boardctrl dut pipe`（在板卡主机上把 serial-mux 的协议原样转过来，boardd 用自己的 serial-mux 客户端读写）。一个实验室可以直接填 `boardctrld+http://<主机>:8765`，让 boardctrl 走主机的 HTTP API；网络只通 SSH 时填 `boardctrld+ssh://<用户>@<主机>:8765`。也可以经 boardctrl registry 的 rendezvous 找到主机，但 registry 不参与每次登记表读取。拿锁时 boardd 同时持有这块板的 boardctrl 租约（持有人 `boardlab:<你>`），每分钟续一次，锁转给别人时改名，放锁后归还；有人直接在 boardctrl 里租着板子时，卡片上显示「实验室占用」，拿锁会排队，等对方释放后自动交给排第一的人。`boot` 整个交给 `boardctrl dut boot --files`，由 boardctrl 的忙碌保护和日志覆盖整个过程。

在网页「设置」里开启实验室，填后台地址、账号和密码（`boardctrl` 实验室这三项都可以留空）；「只用这些板子」填设备名或带 `*` 的模式（例如 `sub0-* sub1-*`），留空列出全部。

- 开启时先验证后台，再列出板子；之后每分钟刷新一次，boardd 启动时也会刷新。每块板登记成 `<实验室>-<设备名>`（例如 `boardctrl-k3-a`），芯片的串口和下载口是实验室那边的。
- 板卡主机接上或拔掉串口线、USB 线时，会马上告诉 boardctrl registry；boardd 一直跟着 registry 的消息（`boardctrl watch --registry`），收到后马上重新问空闲端口、刷新板子，网页弹出提示（「lab-1 新接上 /dev/ttyUSB3」）。这条消息流断了，下一次每分钟的刷新会重新接上。
- 实验室的板子不占用本机的数字槽位，不参加扫描，不导出 TOML，也不能手工删除：改范围或关掉实验室，它们就从清单里去掉。有人拿着锁的板子先留着，放锁后下次刷新再去掉；有锁时不能关实验室。
- 串口「在线」指实验室那边的串口读取正常，来自最近一次刷新；打开控制台和输入时不看它，直接问实验室。有的实验室在板子断电重启后会读不到串口，boardd 每次复位和进下载模式后都会让它重新打开串口。
- 实验室的串口没有 boardd 的输入闸门：能登录实验室后台的人都能输入，锁只约束经过 boardd 的操作。
- **远程槽位**：boardctrl 主机上每个串口（插在某个物理 USB 口上的 USB 转串口）就是一个远程槽位，名字为 `<主机>/s<N>`，与本机的数字槽位无关。主机一看到串口就给它起一个 serial-mux 串口。复位线、下载口和板子都是后来挂到远程槽位上的。还没有板子的远程槽位在 boardlab 里是一张「空槽位」卡片：可以拿锁、打开串口看和输入，点「发现这块板」选一种实验室上报的方式（CLI 先 `boardlab lab methods boardctrl --slot <主机>/s4` 看方式，再 `boardlab lab discover boardctrl --method <方式> --slot <主机>/s4`）就在这个槽位上找板子，找到一块马上登记一块。每块板都有远程槽位名（卡片上的「槽位 host1/s3」），所有命令都能用它代替板名：`boardlab console host1/s4`、`boardlab lock host1/s3 --for …`。槽位里换了一块板子时不用删了重加：`boardlab refresh host1/s3 [--name <新名字> | --rename]`（卡片上的「重新读取」）重新读型号、SoC 和下载口；换了名字的板子还是这个槽位的记录，锁、排队和历史都跟着槽位走。重新理线以后，boardctrl 先试槽位以前用过的复位线。
- **`reset` 是尽力而为**：没有能启动的系统、下载模式是短接死的、系统本身坏了，它都可能停在 boot ROM 或中途失败；要一定停在下载模式用 `download`。复位总是停在下载模式的板子，后端有办法让它从板载介质启动时，`boardlab reset` 会去启动板载系统；卡片和 `boardlab list` 的「复位：」只说复位后会去哪（启动板载系统、停在下载模式），后端怎么做到的记在 `show --json` 的 `lab.mediaBoot` 里。
- 后端的继电器控制器能单独控制板子的每根线时（boardctrl 主机的 gpio_relay），拿着锁可以直接断电重启、按住 BOOT：`boardlab relay <板子>` 列出这块板的继电器和按钮，`boardlab relay <板子> power pulse --ms 3000` 控制其中一个，网页卡片上是「继电器」。boardctrl 里别名在 `<板子>/` 下的线（`<板子>/reset`、`<板子>/power`……）都算这块板的。

## 锁

| 操作 | 是否要锁 |
| --- | --- |
| 查看状态、读串口输出、看日志和历史 | 不要 |
| 串口输入、复位、fastboot、往内存加载固件 | 要 |

- 持有人格式：`user:<名字>`、`claude:<会话 ID>`、`codex:<会话 ID>`、`copilot:<会话 ID>`、`dsh:<对话>`、`workspace:<项目>/<成员>`。agent 的持有人就是它自己的会话：CLI 从环境读出（Claude Code 的 `CLAUDECODE=1` 和 `CLAUDE_CODE_SESSION_ID`、codex 的 `CODEX_SESSION_ID` 或 installation id、copilot 的 `COPILOT_SESSION_ID`），会话 resume 或 compact 后也不变。在 agent 里用 `--as` 写别的名字会被拒绝，并提示该用的名字；人自己的终端里 `--as`、`BOARDS_HOLDER` 不受限制。只读的命令只警告。
- 锁没有时间限制，持有到本人放锁或被人抢走为止。
- 拿锁时返回一个凭证，凭证只以哈希形式保存。agent 操作时要带凭证；人凭自己的持有人名操作，不必携带。持有人再次拿锁会换发新凭证，旧的随即失效。
- 被占用时可以排队，按先来后到。放锁时，锁自动交给排在第一位的人，并通知他。
  - 网页上点「排队」，或用 `boardlab queue`，会一直排着，直到本人退出排队（`boardlab unqueue`）。
  - `boardlab lock --wait` 会一直等到拿到锁；中途退出时，也会退出排队。
- 网页上，每个人在右上角填自己的名字，排队和锁就按名字区分。不填时，使用 boardd 所在机器的用户名。网页上的单次动作（卡片和板子页的复位、下载模式、启动、刷机、重新读取型号、改名、继电器等）在板子空闲时会自动拿一次锁（用途写「用户前端单次动作接管」），动作做完自动放锁；锁在别人手里时按钮不可用。想长时间拿着锁仍然在板子页点「拿锁」。
- 抢锁只允许人操作，必须写明原因。抢锁会被记录，原持有人会收到通知，排队顺序不变。
- 锁和排队都存在数据库里，boardd 重启后都不丢。

### 串口闸门

拿锁时，boardd 会给这块板每颗芯片的串口打开 serial-mux 输入闸门，放锁时关掉；锁交给排队的下一个人或被抢走时，闸门换成新持有人的 token。闸门开着时：

- 所有人照常能看串口输出和历史；
- 通过 boardd 输入（网页控制台、`boardlab send`）由 boardd 自动带上 token；
- 直接用 `smtty` 输入要带 `--token`（或 `SERIAL_MUX_TOKEN`）。`boardlab lock` 会打印这个 token；不带的 `smtty` 会被提示「已锁定」以及谁在用，输入被丢弃。

没人拿锁时串口是放开的，直接用 `smtty` 也能输入。闸门需要支持 `input-gate` 的 serial-mux；遇到旧版，拿锁照样成功，但板子卡片上会显示「闸门未生效」，并记进操作记录，不会悄悄放过。serial-mux 守护进程重启后闸门会丢，boardd 在恢复串口、应用扫描结果和自身启动时会按锁重新设置。

默认页面上的串口打开时停在最新输出，离开这块板子再回来还是停在最新输出：正在读旧输出时不会被新输出拽走，往上翻会出现「滚到最新输出」按钮（可拖动，位置会记住）。每一行左侧的边距里标着这行被读到的时刻（`HH:MM:SS`，不带日期，画在边距里、不写进板子的输出）：串口缓冲里的旧输出用它自己的时间（后端日志带的时间戳，或主机收到它的时间），新到的输出用读到它的时间（后端读到的时刻，没有时用主机收到它的时刻）；还没结束的那一行显示这行第一次被读到的时间，重绘不会把它改成后来刷新的时刻，关掉时间再打开也还是原来的时间。日志页第一次打开时盖着一层「正在读日志…」，等 boardd 说是多少行、最后几行是什么才摘掉：在那之前空着的列表分不清是空日志还是卡住。

## 内存启动

`boardlab boot <板子>[.<die>] <文件>...` 通过这颗芯片的下载口按顺序加载启动文件，通常是 FSBL、U-Boot/OpenSBI、内核 FIT：每个文件 `stage` 后 `continue`，再等下载口重新出现才加载下一个（第一个之后先等 8 秒，之后 3 秒，最多再等 20 秒；没回来就停下并报出是第几个文件）。每个参数是绝对路径，或 boardd 自带固件的名字（见下一节）；boardd 加载前算 sha256，每一步连同文件路径记进操作记录。只改内核时：`boardlab boot <板子> fsbl u-boot-opensbi /path/Image.itb`。要持锁，先用 `boardlab fastboot` 让板子进下载模式。加载命令不主动刷写镜像、`saveenv` 或改启动脚本；但 FSBL 的 DDR training 可能写 SPI NOR，启动后的系统也可能写存储，因此整个过程不保证没有持久影响。

文件从哪来、只改内核和改了固件时分别用哪套、TFTP 怎么做，写在给 Claude 的 [`skills/boardlab/boot.md`](../skills/boardlab/boot.md) 里。

## 一键扫描

扫描只认 K3 boot ROM（USB `361c:1001`），其他下载口标成「型号未知」。扫描前必须确认。只要有任何一块板被拿着锁（包括发起扫描的人自己拿着的），就不开始；开始时一次拿到范围内所有板子的锁。

对每个槽位：

1. 按两次 fastboot。进入 boot ROM 下载模式的板子只打印一次横幅，之后保持安静，所以已经扫过的板子不会干扰后面的槽位。
2. 两次都有响应的串口，归入这个槽位。
3. 第一次按下后新出现的 USB 设备，就是这个槽位的下载口。
4. 对每个 K3 下载口，用 `fastboot stage` + `continue` 把自带的 minor-board-info 固件加载到内存，再从这颗芯片的串口读出型号。

只能复位的自定义槽位改按两次复位：两次都打印启动日志的串口归入这个槽位（每次复位前会等所有串口安静下来，最长 60 秒）。这种槽位没有下载口，读不到型号，所以它的新板子建议要由应用的人填板名；它的板子已经在正常启动，扫描结束时不会再复位一次。

扫描开始前会停掉所有 serial-mux 守护进程，再给每个串口起一个新的临时守护进程（`port-<USB 口>`），不沿用扫描前的任何名字或绑定。应用扫描结果时，每个认出来的串口的守护进程会以板名重新启动（多芯片板为 `<板名>-<die>`）。

所有动过的槽位最后都会复位，恢复正常启动。扫描结果先作为改动建议列出（新板、换板、串口或下载口变了），用户确认后才写入清单。原始串口片段和 USB 变化会作为证据保存。

扫描从不烧录、擦除或改写板上的持久配置。

## 模块和配置

boardd 能做什么由它加载的模块决定：

| 模块 | 带来什么 | 需要 |
| --- | --- | --- |
| `local` | 本机的板子：槽位、serial-mux 串口和输入闸门、本机 fastboot、一键扫描 | — |
| `home-assistant` | Home Assistant 控制器上的槽位 | `local` |
| `script-slots` | 脚本驱动的自定义槽位 | `local` |
| `boardctrl` | boardctrl 板卡主机、`boardlab sdk`、`boardlab registry`、`boardlab boardctrl`（`instances`、`bin`） | — |

配置文件是状态目录里的 `boardd.json`（或 `--config`、`BOARDLAB_CONFIG`）。没有配置文件时装全部模块；`--modules a,b` 只装这几个。例如一台只接远程 boardctrl 主机的服务器：

```json
{
  "modules": { "boardctrl": { "instances": ["boardctrl"] } },
  "timing": { "boot": { "firstMs": 8000, "laterMs": 3000, "waitMs": 20000 }, "console": { "watchIdleMs": 30000 }, "syncMs": 60000 }
}
```

没装的模块，它的接口、命令和网页上的部分都不存在。`GET /api` 列出所有接口和带来它的模块，别的程序和别的网页都用这套接口；`serve --ui <目录>` 换一个网页，`--no-ui` 只提供 `/api`。

模块可以在 `setup(lab, ctx)` 里用 `ctx.doc({ name, about?, title?, text })` 上报自己的机制/开洞说明（Markdown），boardd 以 `<模块>/<页>` 提供（`GET /api/docs`、`GET /api/docs/<名字>`），用 `boardlab docs` 按模块列出和阅读；模块卸下时它的页一起消失。详见 [help/docs.md](help/docs.md)。

### 从模块市场装模块

随 boardlab 发的模块之外，还可以从**模块市场**装：一个市场是一个 git 仓库，根上的 `market.json` 列出它提供哪些模块，每个模块是一个目录，入口是它唯一的 `<模块>/index.ts`（默认导出模块对象）。模块市场里的模块是普通的模块：同样在 boardd 配置里写它的名字，同样声明 `inject`/`provide`，同样随 boardd 启动装上。

```sh
boardlab market add pub git@github.com:rzbdz/boardlab-modules-pub.git
boardlab market                          # 有哪些市场，各自提供什么
boardlab market show pub                 # 一个市场的模块：id、说明、标签、要什么、给什么
boardlab module search nexus             # 装了的和市场上有的，一起找
boardlab module install nexus-images     # 装一个市场模块（写进 boardd 的 modules；重启 boardd 生效）
boardlab module uninstall nexus-images   # 拿掉它（设置一起删掉，代码还在市场里）
boardlab market update --all             # 拉新版本，列出哪个模块的代码变了
```

市场克隆在 boardd 的状态目录里（`markets/<市场>`），boardd 启动时只 `import()` 配置选中的那几个，所以没有 `node_modules` 也能装。所以市场是 **boardd 那台机器**的：连的是别的机器上的 boardd 时，`boardlab market` 在那里跑，列出、拉取和删除的都是那边的市场；那边的 boardd 太旧、不能代跑时，命令会明说要在那台机器上运行，而不是把你本机的状态当成它的。装什么由 `boardd.json` 说：

```json
{ "modules": { "boardctrl": {}, "nexus-images": { "url": "https://nexus.example.org", "repository": "images" } } }
```

一个市场模块 `import 'boardlab'` 拿到的是 boardd 自己的那套（`BoardError`、`TextReply` 这些），所以它抛的错误和返回的回复，和随 boardlab 发的模块是同一套类。市场更新在**下次启动**生效：boardd 不会在运行中换掉已经装上的代码。两个市场提供同一个 id，或者市场提供了随 boardlab 发的 id，启动会拒绝并说出是哪个。

boardd 和随它跑的模块是服务端代码，访问别的服务用 `node:http`/`node:https`（或那个后端自己的命令行），不用内置的 `fetch`：X60 上 riscv64 的 Node 构建里，`fetch` 对带着普通 `Date` 头的正常应答就报 `Response does not match the HTTP/1.1 protocol`，而 `node:http` 读得下来。网页里的请求是浏览器自己的 `fetch`，不受影响。

## 用 SDK 启动和刷机

实验室的板子可以直接用 SDK 编好的产物启动：`boardlab boot <板子> --sdk <SDK> [--method load|download] [--variant V]`，刷机是 `boardlab flash <板子> --sdk <SDK>`；网页卡片和板子页上点「启动」（或「刷机」）即可，空闲时页面会自动取放锁。这是远程下载口这条路：板子所在的主机自己去构建服务器取产物、按 SDK 的启动流程加载或烧录（boardctrl 是 `boardctrl dut boot --sdk`），文件不经过 boardd，进度显示在卡片上。本机的板子走本机下载口，用 `boardlab boot <板子> <文件>…`。

## 镜像市场

镜像市场是放刷机包的地方：一个 Nexus raw 仓库，或构建服务器上的几个输出目录。boardd 列出它们的目录，新的在前，可以按 SoC 筛；挑一个镜像就能刷到板子上，不用自己拼链接。

市场在 boardctrl 站点的 `markets/` 里配，一个 yaml 文件一个市场，站点同步或编辑后 boardd 会重新读：

```yaml
# markets/images.yaml：Nexus 的 raw 仓库（nexus-images 模块）
kind: nexus
title: 发布镜像
config:
  url: https://nexus.example.org
  repository: images
  socs: { "soc-a/": soc-a, "soc-b/": soc-b }   # 哪个目录属于哪个 SoC
  exclude: ["*/tmp/*"]
```

```yaml
# markets/builds.yaml：构建服务器上的目录，经 ssh 读（sftp-images 模块）
kind: sftp
title: 每日构建
config:
  roots:
    - { name: soc-a-daily, host: builder@build.example.org, dir: /srv/out/soc-a, glob: "*.zip", soc: soc-a }
```

服务器地址、仓库、目录这些只在站点里，模块本身是通用的。boardd 要加载提供这种市场的模块（`sftp-images` 随 boardlab 发；`nexus-images` 在公共模块市场 `boardlab-modules-pub` 里，`boardlab market add pub git@github.com:rzbdz/boardlab-modules-pub.git`）。

- **网页**：顶栏的「镜像」列出市场和它的目录树。选一个镜像看大小、时间、sha256，点「刷机…」：boardd 列出后端收这种包、SoC 对得上的板子，你拿着的在前，空闲的也能选；点开始刷机时页面自动拿锁，刷完自动放锁。板子页的「刷机」（W）也能从市场里挑。
- **找镜像**：网页上「镜像」页和刷机对话框的搜索框一输入就会读整个市场，只留下名字对得上的镜像和通往它们的目录，整棵树展开；没有对得上的目录就不显示。命令行是 `boardlab images <市场> --find <文字> [--soc S]`。没找完时（市场太大、太慢，或有目录读不了）会说明可能有遗漏。
- **命令行**：`boardlab images`、`boardlab images <市场>:<目录> [--soc S] [--refresh]`、`boardlab images <市场>:<镜像> --targets`；刷机用 `boardlab flash <板子> --image <市场>:<镜像>`。
- **高级配置**：网页上选好镜像或传好文件后，「高级配置」里是刷机包会写的分区，按介质画成分区表（每个分区都标了名字，启动链自己的那几个标「系统」），不碰板子；命令行是 `flash … --plan`。写哪几个介质由刷机工具照板子自己决定（它从板子读回的介质尺寸自己挑布局），人挑的是分区：`--partitions a,b`（网页上「指定分区」，一个分区一块）只刷这几个，同一个名字在哪个介质上都写，`--reset` 刷完复位。
- **上传**：网页的「上传文件」把本机的刷机包按 8 MiB 一片传给 boardd，断了从收到的地方接着传，传完由 boardd 自己算 sha256；同一个文件不会存两份。CLI 照旧用 scp。
- **清理**：boardd 的文件仓库里不用的文件留三天，总量超过 `files.maxBytes`（默认 20 GiB）时最久没用的先删；设置 → 文件仓库和 `boardlab files` 显示用了多少、磁盘还剩多少。每次启动、刷机的完整操作日志（板子主机上报的命令序列和输出）从结束起留七天，一次最多 4 MiB，全部超过 `logs.maxBytes`（默认 64 MiB）时最久的那次先删；操作历史和板子页的记录旁「详情」能看运行中的实时日志和结束后的完整日志（每行带时间和工具名），命令行是 `boardlab history <板子> --verbose`（加 `--timestamps` 每行带毫秒时间，和 `boardlab log <板子> --timestamps` 的串口时间对齐）。板卡主机自己的下载缓存也有时间和大小上限，在主机的状态里能看到。

## SDK：在构建服务器上开发

`boardlab sdk <操作> …` 由 boardd 那边的 boardctrl 执行（`boardctrl sdk …`，用 boardd 所在机器的 boardctrl site 和它到构建服务器的 ssh），开发机上不用装 boardctrl、不用配 site：租源码树（`acquire --task`、`release`）、编译（`build`，输出实时传回）、跑命令（`exec -- …`）、读写文件（`get … -o 本机文件`、`put … 本机文件`，文件经 boardd 中转）。每个持有人在 boardd 上有自己的 boardctrl 配置目录，SDK 租约凭证互不相混。boardd 所在用户要能免密 ssh 到 site 里写的构建服务器账号。

## 在别的机器上用 boardlab

boardd 跑在一台机器上（例如一台内网服务器），别的机器（构建服务器、笔记本）上的 `boardlab` 命令行可以远程用它，命令和本机完全一样：

```sh
boardlab remote set ssh://boardlab@boardd.example     # 网络只通 ssh 时：每个连接是 ssh -W 到 boardd 的回环端口
boardlab remote set https://example.org/boardlab/ --user <名字> --password-stdin   # 能直接访问网页时，走代理和它的登录
boardlab list
```

装到一台机器上用 `scripts/install-client.sh`（在这个仓库里、构建过以后运行）：它装 `boardlab`（目标机的 Node 低于 24 时带一份过去，目标机不用联网）、连上 boardd。skill 由 agent 工作的目录自己装：在那个目录里运行 `boardlab install`，写出 `SKILL.md`（和 boardctrl install 一样；原来的 SKILL.md 不是 boardlab 的会备份成 SKILL.md.bak）。开发机上不装 boardctrl：板子和 SDK 都经 boardlab，boardctrl 命令行只在 boardd 所在机器上。只通 ssh 的网络里，`--grant <管理员>@<boardd 主机>` 把目标机的 ssh 公钥加给 boardd 主机上的隧道账号（默认 `boardlab`），这把钥匙只能转发到 boardd 的端口，不能登录：

```sh
scripts/install-client.sh me@build-server --remote ssh://boardlab@boardd-host --grant root@boardd-host
```

用 install.sh 装的 boardd 也可以在网页上做这件事：设置 →「客户端配置」→「添加机器」，填机器地址、那边的普通用户（不能是 root）和这台 boardd 的地址，密码可选、只用一次（之后用 boardd 自己的密钥）。boardd 把自己运行的版本传过去，以那个用户装在 `~/.local` 下（那边的 Node 低于 24、架构又相同时，带上 boardd 自己的 Node），让那台机器的 ssh 密钥只能经隧道用户转发到 boardd 的端口，再 `boardlab remote set`、`boardlab status` 检查。boardd 以 root 运行时隧道用户默认是 `boardlab`（没有就建一个不能登录的），否则是 boardd 自己的用户；boardd 改不了那个用户的 `authorized_keys` 时，会给出要在它的机器上运行的命令。列表里每台机器显示装的版本、连不连得上（每半小时看一次，也可以点「检查」）；「更新」用这台 boardd 的版本重装，「删除」让那边不再连过来、收回隧道授权，可以连命令行一起卸掉。boardd 的机器要允许隧道用户 ssh 登录和 TCP 转发（`AllowTcpForwarding`）。

设置存在 `~/.config/boardlab/remote.json`（权限 600；老版本写在 `~/.config/boards/` 的照样读），也可以用环境变量 `BOARDS_REMOTE`（加 `BOARDS_USER`、`BOARDS_PASSWORD`）临时指定；`boardlab remote show` 看当前用的是哪个，`boardlab remote clear` 改回本机。远程时你在 boardd 那边是 `user:<登录名>`（ssh 方式是 `--user` 或本机的 `$USER`）；agent 用自己会话的名字，和本机一样由 CLI 从环境读出。远程拿到的锁凭证存在同一目录的 `tokens.json`。`boardlab boot` 给的本机文件会由 CLI 直接 `scp` 到 boardd 所在机器的一个临时上传路径（`POST /api/files/ticket`），boardd 只收一个很小的 adopt 请求并核对 sha256，同一个文件只传一次，3 天没用的删掉；本机 boardd 用硬链接或复制，同样不经过 HTTP 请求体。网页的「上传文件」走 boardd 自己的分片上传（见[「镜像市场」](#镜像市场)），每片最多 8 MiB，边收边写盘。所以在构建服务器上编完直接 `boardlab boot <板子> fsbl u-boot-opensbi ./Image.itb` 就行。

CLI 的版本和 boardd 不是同一版时，每条命令结束会在 stderr 上说一句是命令行旧还是 boardd 旧；`send`、`lock --wait`、`flash`、`boot` 等命令的进度也写在 stderr。脚本要干净的 stderr，给命令加 `--quiet`（或整个脚本前设 `BOARDS_QUIET=1`）：这些提示都不打，报错和结果照常。串口会回显输入的命令：`boardlab send` 的输出和 `--wait` 都不算回显的那一行，`--wait` 从回显之后开始找；只按一下回车用 `boardlab send <板子> ''`。输出接到提前关闭管道的命令（如 `boardlab help --all | head -2`）时，命令行在下一次写入发现管道已关，直接以 0 退出，不是报错（`serve` 守护进程除外，它不因输出管道关闭而退出）。

## 放在反向代理后面

网页的请求都用相对路径，可以挂在别的网站的子路径下（例如 `https://example.org/boardlab/`）。代理把请求转给 boardd 的回环地址，`Host` 写成 boardd 自己的地址，用 `serve --origin https://example.org`（或 `BOARDS_ORIGINS`）让 boardd 接受从这个地址来的写请求。代理做了登录时，可以用 `X-Boards-User` 头把登录名交给 boardd，排队和锁就按这个名字区分。nginx 的例子：

```nginx
location = /boardlab { return 301 /boardlab/; }
location /boardlab/ {
    auth_basic "boardlab";
    auth_basic_user_file /etc/nginx/boardlab.htpasswd;
    proxy_pass http://127.0.0.1:38127/;
    proxy_set_header Host 127.0.0.1:38127;
    proxy_set_header X-Boards-User $remote_user;
    proxy_http_version 1.1;
    proxy_buffering off;              # 事件流和串口输出要实时
    proxy_read_timeout 1h;
}
```

