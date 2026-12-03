# 设计哲学

这份文档是 boardlab 的宪法：它说清楚每一层能知道什么、必须由谁来说、以及一次改动该落在哪里。代码可以改，这条边界不能绕。
评审一个改动时，先问这里的问题；答案对不上，就是设计错了，而不是"先这样，以后再拆"。

## 一句话

**core 只管框架，发行版只管组装，后端只管自己的能力。**

- **core**（`core/`，boardlab-core）：定义板子、槽位、锁、租约、串口、下载、启动、发现这些概念**共同的形状**，以及让它们跑起来的机制。它不认识任何一家厂商、任何一台主机、任何一条命令。
- **发行版**（本仓库的模块与前端）：把具体后端接进来，把 core 的形状翻译成某个后端能做的事，并给这一版 boardlab 装上具体的界面。
- **后端**（boardctrl、Home Assistant、另一台 boardd、本机硬件……）：自己最清楚自己能做什么、怎么做、文案该怎么说。它以**能力 + 描述符**的形式上报，core 和前端只搬运、渲染、执行。

依赖方向永远是一条线：

```
frontends ──► src/ui（契约与客户端）──► core（shape）
    │                                        ▲
    └──────────────► 模块 ui.ts ─────────────┘
src/modules/<id> ──► core（实现 Backend / 注册视图/命令）
externals/<id>   ◄── src/modules/<id>（只能经它的 CLI 或 API 驱动）
```

前端不认识模块内部，模块不认识前端；core 不认识发行版里任何一个模块。

## 三种知识，三种归属

1. **形状（shape）归 core。**
   "一块板子有名字、槽位、芯片、锁""发现方法有 id、标题、说明、字段""一个字段可以是文本或选择"——这些是所有后端共有、前端和 API 都必须理解的，归 core。
2. **内容（content）归后端。**
   方法叫"自动刷机"还是"人工配对"、说明怎么写、有哪些字段、字段的可选项是什么、运行起来调什么命令、进度行怎么打——这些只有后端知道，由后端在运行时上报。core 不写这些字符串，前端不预设这些模式。
3. **装配（wiring）归发行版。**
   哪个后端接进来、模块提供哪些视图和命令、这一版页面长什么样、站点和固件放在哪——归发行版，不进 core。

**判据**：换成另一个后端（比如 Home Assistant 有了自己的发现方式），core 要不要改？通用前端要不要改？两个答案都必须是"不要"。需要改的只有那个后端自己的适配模块。

## 描述符优先，而不是枚举模式

反例（已经修掉的）：

```ts
// core 里的发现接口带着 human / prefer / slots：core 知道 boardctrl 的两种玩法
discover(config, { human?: boolean, prefer?: number[], slots?: string[] }, ...)
```

```tsx
// 前端硬编码后端的方法与文案
<button>自动刷机</button><button>人工刷机</button>
```

正例：

```ts
// core：只有形状
interface DiscoveryMethod { id: string, title: string, about: string, fields?: DiscoveryField[] }
interface DiscoveryCapability {
  methods(config, context: DiscoveryContext): Promise<DiscoveryMethod[]>
  run(config, method, values, context, progress, registered?, signal?): Promise<{ message, found }>
}
```

```tsx
// 前端：拿到什么渲染什么，选择用后端给的字段，提交方法 id + 字段值
methods.map(method => <button onClick={() => choose(method)}>{method.title}<span>{method.about}</span></button>)
fields.map(field => render(field)) // text / choice，选项来自 field.options
```

描述符必须**自足**：标题、说明、字段、可选项、初值、必填、提示都在上报里，前端不需要知道任何后端名词就能画出可用的表单。

同类模式在本项目里的其他落点：

- **模块视图**：`src/ui/contract.ts` 的 `Element`（`form`、`select-many`、`table`、`job`…）。模块描述界面，前端渲染元素；新增一个模块的视图不需要改前端。
- **实验室状态**：`LabSettings` 报告 `canDiscover`、`canBind`、`hosts`、`fields` 等能力，而不是让前端猜“这是 boardctrl 所以有主机”。
- **板子状态**：`LabDevice` 报告 `empty`、`slotGone`、`mediaBoot`、`attention`、`sdks`；页面按这些状态渲染，而不是按后端名字分支。
- **认证与访问**：`LabFields` 让后端声明自己用哪些设置项；设置页不写死“URL / token”。

## 模块市场：代码也可以不必在本仓库

一个模块是什么形状，与它放在哪里无关。本仓库的模块、公共市场的模块、vendor 市场的模块，都是同一个 `Module`：在 `setup(lab, ctx)` 里往 core 的扩展点上注册，声明 `inject`/`provide`，随 boardd 启动装上、按需卸下。不同的是**装配**：

- 随本仓库发的模块，是这一版发行版的装配，构建进 `dist/cli.js`。
- 市场里的模块，是**部署者**的选择：`boardlab market add` 一个 git 仓库，再把模块名写进 `boardd.json`。boardd 按配置文件 URL `import()`，所以机器上不需要 `node_modules`、也不需要重发一版 boardlab。

判断一个新模块放哪：**每一个 boardlab 用户都可能要用吗？** 是，进本仓库；不是（某个厂商的机柜控制器、一张内网证书、某个部门的配方），进对应的市场。市场里的模块 `import 'boardlab'` 拿到的就是 boardd 自己那套类和类型，所以它和本仓库的模块写起来、检查起来一样。

市场的清单（`market.json`）是断言，不是信任边界：它说这个模块要什么、给什么、页面在哪；真正的 `inject`/`provide` 以模块自己为准。装不装由人定，更新在下次启动生效。

**市场的改动留在市场。** 市场的命令、固件、页面、板子清单和它自己的发行说明，都是那个市场仓库的变更，不是这个发行版的变更：本仓库的 skill、README、发行说明、提交信息和 changelog 不写它们的名字、不讲它们做了什么。通用层只说**怎么找到**模块带来的东西——`boardlab help <分组>`（分组就是模块 id），以及 `module`/`market` 两条命令——不说某一模块有什么。

## 谁跑，谁负责

- **后端跑后端的事**：core 不拼 boardctrl 命令、不解析 GPIO、不判断 fastboot 语义。模块把 core 的调用翻译成后端命令，命令失败原因由后端给出，模块只负责搬运和统一错误形状。
- **core 跑流程**：确认、互斥、进度、取消、操作记录、锁与租约的同步由 core 负责，后端不会重复实现这些。
- **前端跑展示**：前端不推断能力，不拼业务文案；一句文案要么来自 core 的状态 shape，要么来自模块/后端的上报。

## 新增一个东西时放在哪

| 你要加的东西 | 放在 |
| --- | --- |
| 所有后端共有的一种状态 / 能力 / 事件 | core 的 `shared/types.ts`、`core/backend.ts`，并提供通用 UI |
| 某个后端能做的一件事、它的文案和参数 | 该后端模块的 `driver.ts`（能力实现）和 `ui.ts`（设置/操作视图） |
| 前端的一种新排版、快捷方式、样式 | 该前端自己的文件，或 `ui` 的 `custom` / `extra`；不能要求 core 改 shape |
| 某一版发行版的装配、默认值、站点 | 本仓库的模块目录、`frontends/`、`scripts/` |
| 只对某个后端有意义的字符串 / 命令 / 引脚 / 主机名 | 该后端模块或它的站点仓库；**不进 core、不进通用前端、不进公开文档** |
| 只有一家、一个部门或一个客户用得上的模块 | 一个**模块市场**（`boardlab-modules-*`），不是本仓库 |

## 发现功能：一个完整例子

1. boardctrl 模块在 `methods()` 里上报两种方法（自动复位线探测、人工下载模式登记），连同标题、说明、字段和可选项（主机、空闲下载口、串口、SoC、SDK）。
2. core 的 `/api/labs/discover/methods` 原样返回；`/api/labs/discover` 只校验“方法存在、必填字段有值、选择在给过的选项里”，然后调用后端的 `run()`。
3. CLI `lab methods` / `lab discover --method --set` 同样只认方法和字段。
4. 两个前端把方法渲染成选项、把字段渲染成表单，提交方法 id 和字段值；取消、进度、超时仍由 core 统一处理。

在这条链上，core 不知道“人工/自动”，CLI 不知道 SoC，前端不知道 boardctrl。新增第三种发现方式时，只改 boardctrl 模块的 `methods()` / `run()`，其他层零改动。

## 偏离开销的判断

出现下面任一情况，先停下来重新设计：

- core 里出现某个后端的专有名词（boardctrl、fastboot、GPIO 编号、HA、厂商名、具体命令）。
- 通用前端里出现某个后端的模式名或流程名（自动/人工、配对、刷机包格式）。
- 为了一个新后端，要改 core 的公共类型或通用前端。
- 模块的 `ui.ts` 里出现“如果是现代前端就……”；前端里出现“如果是 boardctrl 就……”。
- 后端把文案、字段留给前端猜；前端把业务判断（能不能做、要不要确认）留给用户猜。
- 一个概念在 CLI、API、前端各有一份不同的说法，且没有一层是权威。

## 每次开发结束的自检（扪心自问）

在结束一次开发前，逐条回答，并把答案写进提交说明或评审记录：

1. 这次改动的**概念**是什么？它归 core、发行版、后端，还是某个模块市场？
2. 我有没有把某个后端的名字、命令、文案、模式写进 core 或通用前端？
3. 如果明天接入第二个后端（例如一个只有人工发现方式的 HA），这条链需要改哪些文件？列表里有没有 core 或前端？
4. 新增的能力是否**自描述**：标题、说明、字段、选项、初值、必填、提示是否都由拥有它的那一层给出？
5. CLI、HTTP API、两个前端看到的说法是否一致？有没有一层在“猜”？
6. 失败、取消、超时、权限、锁的语义是否仍然由 core 统一负责？
7. 测试里是否覆盖了“换一个后端/换一种方法即可工作”的路径，而不只是当前这一种？
8. 有没有为了过检查而加的例外（架构白名单、`@ts-ignore`、if-else 特判）？能不能改成正确的归属？

## 每个版本发布前的架构扫描与 LLM 评审

发布（RC 与稳定版都包括）之前必须完成：

1. **架构扫描**：`pnpm check`（含 `core/scripts/check-architecture.mjs`、模块注册表、core 版本与 tag 校验）必须通过；扫描规则本身也要评审，防止规则被绕过。
2. **全链路架构评审**：按概念分派 LLM 评审（发现、登记/端口、启动/刷机/SDK、锁/租约/槽位、模块与 UI 契约、发布身份、串口……），每个概念从后端契约一路查到 API、CLI、两个前端和测试，回答上面的自检问题。
3. **记录**：评审发现按“违反哲学 / 边界风险 / 文案不一致”分级，能在这个版本修的在版本内修掉；不能修的写进发行说明的“已知边界”，并给出下一版的归属方案。不得用临时例外换发布。
4. **关闭反馈**：核对 `boardlab feedback list --all` 中与本次改动相关的条目，能关的关闭并注明版本。

## 已知边界（2026-11）

下面这些还没有按上面的原则收干净。它们是下一版的归属方案，不是永久例外；新增功能不要照着它们的样子写。

1. ~~**启动/刷机/SDK 的描述符还在 core 和通用前端里。**~~ 已修：`BuildsCapability` 的后端自己报它怎么启动一块板子——`methods(config, sdk)` 给出 `BuildMethod[]`（每个 `{ id, title, about?, ready, why?, writes? }`：方式的名字由后端用自己那套话起，能不能用、不能用为什么、会不会写存储），`breaks(config, sdk, method?)`、`variants(config, sdk, method?)` 按选中的方式给停点和变体，`flashers(config, target)` 给这块板子上能写刷机包的工具。core 只搬运：`/api/boot/methods`、`/api/boot/options`、`/api/flash/tools`，`/api/boot/sdk` 收 `method`、按方式的标题命名这次运行、由 `writes` 决定它是刷机还是启动，CLI 的 `boot --sdk`（`--method`、`--brk`、`--variant`）按报上来的方式校验并说明不可用的原因，不再自己假定 `load`/`download`。modern 的启动对话框只画后端报的方式（只把 `writes` 的方式留给刷机对话框），变体和停点读 `/api/boot/options`，刷机工具读 `/api/flash/tools`（后端报得出来时是选择，报不出来还是自由填写）；troy 已冻结，读 `/api/boot/methods`、没有时退回原来的两种，表单照旧能用。没有 `methods` 的后端（老模块、市场里的模块）core 照旧按 `load`/`download` 两件事物搬运，所以第二后端不必实现它也不必改 core 和前端。归属：core builds/boot 端点与 CLI + `src/ui/api.ts` + 两个前端 + `boardctrl` 模块（`boardlab-modules-pub` 与站点市场都报自己的方式、停点、变体和刷机工具）。
2. ~~**页面状态里还有模块私有字段。**~~ 已修：boardd 把每个模块加进状态的部分收在它自己的 id 下（`{ local: { slots, scan }, 'home-assistant': { … } }`，core `Lab.state`），`PageState` 只剩 core 的 `State`；模块的页面部分通过 `ModuleUi.own(state)` 读自己那份，视图从 `context.own` 拿到，一个模块看不到另一个的字段。空槽位和“这个槽位能不能复位/进下载模式”由板子自己带（`Board.slotActions`，实验室报 `BoardInLab.can`），troy 的板子卡片直接读它，不再读槽位表。动作文案由记录它的一方给（`Action.title`），前端只显示记录里的标题，不再有跨层的文案表。等人操作的提示早已是 `State.attention`；`p/<id>` 是由模块视图的 id 生成的页路由，前端不认识具体模块。`src/shared` 里模块私有的客户端和 `serial-mux/client.ts` 已删除，契约测试读市场自己的客户端。归属：ui 契约 + 两个前端 + 市场模块（`boardlab-modules-pub` 与站点市场已同步改）。
3. ~~**架构检查对通用层的覆盖仍不完整。**~~ 已修：顶层 `architecture.json` 的 `core` 规则块把 `ui-contract`、`frontends`、`module-sdk`、`page-registry`、`distribution-shared` 列为通用层，禁止厂商与传输自己的名字（`bsp`、`spacemit`、`firefly`、`gpio`、`jtag`、`openocd`、`gdb`、`swd`、`rtt`、`redfish`、`smtty`、`boardctrl`、`home.?assistant`、`serial.?mux`、`fastboot`、`ha`）和模块私有字段出现在这些层的代码里；`core/architecture.json` 也补上了 `gpio`。剩下的 `k1`/`k3` 只出现在现代页的板子配图数据里（`frontends/modern/art.ts` 的型号匹配，发布随身带的图），不是后端名字，是板子型号，有意保留。归属：distribution scripts。
4. ~~**实验室访问设置还是固定四个键。**~~ 已修：`LabFields` 是任意键（`url`/`username`/`password`/`jump` 仍是传输自己的四个），后端把多出来的键标成 `custom`，值在校验、列出板子之前经 `LabConfig.fields` 交给它；`/api/labs` 按声明存取（没声明的键拒绝，不会存一个没人读的值），必填的 `custom` 字段和其余的一样检查，`LabSettings.values` 把已存的值读回给设置页（`secret` 的只写：页面只说设没设），modern 的设置面板把 `custom` 字段和四个并排画出来、一并保存。troy 已冻结，只画四个：一个声明了 `custom` 的实验室在 troy 上填不了这项。
5. ~~**板子租约在改名/释放失败时的处理仍偏 boardctrl。**~~ 已修：改名不再清空 token（保留租约的 backend 继续续期，丢了的由下一次同步重新拿），释放失败保留 token、报出来、并在每次同步重试（`boardlab unlock` 也当场说还不了的原因）；板子被删、实验室被删或关掉时先把租约还回去再删记录，不会丢一个 backend 还拿着的租约。
6. ~~**安装器的本地 dist 身份校验、GitHub 发布目标仓库的 tag 校验仍不完整。**~~ 已修：稳定发布分两阶段——`release.mjs` 先构建并校验 staged CLI 的身份（version/revision）与 `release.json`，再加 `--tag` 才把签名的 `v<version>` 打在同一个 revision 上（`tagTarget` 发现同名 tag 已在别处就拒绝，发布 tag 永不移动；RC 永不打 tag）。`publish.mjs` 在创建 GitHub release 前用 `gh api` 读目标仓库的 tag：必须是签名的 annotated tag object、正好指向 `release.json` 的 revision，轻量/未签名/指向别处的 tag 一律拒绝，什么都不发布。`setup.sh` 从 git 源安装时也读那个源的 `v<version>` tag，验证签名并比对 revision，以免装上一个被换过的 tarball。还留着的是：release 目录、project API 和裸 tarball 没有 tag 可查，只能靠 `release.json` 的 sha256（这是它们唯一能提供的身份）。归属：distribution scripts。
7. ~~**下载模式在 core 里还叫 `fastboot`。**~~ 已修：形状按它做的事命名——`BoardMode 'download'`、`Relay.download`、`POST /api/download`、`BoardsClient.download`、`boardlab download`、运行种类与记账里的 `download`、`Backend.cancels` 的 `'download'`，两个前端的模式与动作表也是 `download`（「下载模式」「进入下载模式」）。旧拼写全部保留为别名并记成同一个操作：`Relay.fastboot`、`/api/fastboot`、`BoardsClient.fastboot`、`boardlab fastboot`（不在帮助里露面）、`api.fastboot` 与前端的 `fastboot` 动作；板子行里写的 `fastboot` 读回来是 `download`。后端契约原本就叫 `RelayCapability.enterDownload`/`DownloadCapability`，未改。归属：core + 各后端模块。
8. ~~**core 在解析后端的进度文字。**~~ 已修：进度函数是 `Progress`（`noticing` 建出来），后端用 `progress.notice({ message, request })` 报告“我在等人做什么”，做完再报 `null`；reset、refresh、boot、flash、plan、follow 和发现/重建都走同一个形状，core 只把它转给 relay 和页面，发现里的请求仍以 `lab:<id>` 为板弹出，搜索无论怎么结束都收掉它。`relay.ts` 里不再有 `ACTION NEEDED`、`(request …)`、`(confirmed by a person|detected )`，SDK 给后端的是 `noticing`/`Progress`/`Ask`；boardctrl 模块在自己的输出里读这些话（`driver.ts` 的 `asking`），第二个后端用别的说法也只改它自己。归属：core + 各后端模块。
9. ~~**调试的描述符到页面上不再自足。**~~ 已修：调试块是板子自己的 `Board.debug`（实验室的列表仍旧填 `BoardInLab.debug`，给老页面）；不自己列板子的 backend 用 `Backend.debugPath(name)` 报一块手工登记的板子的调试口（记着的答案，不在读取时调后端，且只问它自己的板子，`lockTarget`）；`DebugCapability.start/action` 接 run 的 `signal`，`/api/debug` 以 `doing(..., { cancellable: true })` 跑，取消就是契约里的 stop（锁结束时停会话走的是同一条），并且 core 在拿锁前就拒绝路径没提供的动作。`boardctrl` 模块的页面按 `path.kinds` 逐个给按钮，没有标签的 kind 用后端自己的名字。
10. ~~**有些页面作业停不下来。**~~ 已修：装 boardctrl 主机（`/api/boardctrl/install`）、同步站点（`/api/boardctrl/site/sync`）和给机器装命令行（`/api/clients/install`）都读请求的 `signal`，在步骤之间停下（页面离开就停，或按「取消」），并标成 `cancellable`。`installHost`/`syncHost`/`installCli` 把 signal 交给 ssh 和 scp；同步在换站点前停就什么都不改（暂存的站点副本会清掉），安装则在动主机之前停都一样；只是 boardctrld 的安装器本身（几分钟建 venv）和 cmdline 的安装器不会被切在半途——停了就回不到完整状态，所以在那之前停。
11. ~~**完成状态靠推断。**~~ 已修：`View.done` 由模块自己给，首步页按它打勾；troy 前端仍不按 `order`/`summary` 排序、不渲染 `help`/`hint` 与 `board` slot（troy 已冻结）。
12. ~~**版本一致性只报一半。**~~ 已修（core `boardlab version`（含没有 system 模块时用 `/api/version` 的兜底）与 modern 页面的重载都同时比 `version`+`revision`；troy 已冻结、从不按 release 重载，只剩它能从命令行发现）。
13. ~~**租约过期没人知道。**~~ 已修：续期就是把 boardd 手上的 token 交给 `LeaseCapability.take`，backend 交出它保留的租约的 token；换了一个就不是 boardd 手上那个，即租约在 boardd 不在时过期了。core 不需要知道 backend 的 TTL：`Leases.follow` 看到 token 变了就把这次记成 `lab_lapsed_at`（随行保存，重启也在），写入历史，`BoardInLab.leaseLapsedAt` 让页面（modern、troy）和 `boardlab list` 在持锁人面前说清楚「中途可能有别人用过这块板」，放锁时清掉；改名会让 host 丢掉按名字的租约，那条路径记为 boardd 自己的动作，不算过期。剩下的：续期仍是每 60 秒一次同步（加上拿锁、交接、放锁时的 settle），TTL 比这更短的 backend 得自己把 TTL 设得比同步长；按 TTL/3 续期需要 core 知道 TTL，按哲学归 backend。
14. ~~**放锁时“会话已随板子停下”这件事到不了人。**~~ 已修：`LeaseCapability.give` 可以返回它停掉的会话；core 在锁结束时以 `sessions-stopped` 事件报出来，`/api/unlock` 的答案也带 `sessions`（一次放锁自己的租约在 settle 里才还，事件那时才产生），所以 CLI、hub 转发和页面（事件或答案）都说得出来。
15. ~~**串口重连靠比对文字补上断开期间的输出。**~~ 已修：core 的看串口会话按字节记着自己给了多少输出（`ByteRing`，同时留着给日志读的行），事件流每个连接都报一个 `place`（epoch + 字节偏移）；页面把它记下来，断线后用 `since=<epoch>:<偏移>` 重连，core 只回断开期间的那一段字节（成行），没有就什么也不回——同一行打过两次、或者最后一行已经滚出 backlog，都不会再重复或漏掉。补不上时（串口打印得比留着的多，或 boardd 换了、看串口的会话是新开的）从它留着的第一字节给起，并在 `lost` 里说大约丢了多少行，页面把它画出来。首次连接没有 `place`，照旧给最近的输出。`LOG_STAMP` 移出了通用层：后端在 hello 里报自己的行首时间戳格式（serial-mux 的客户端报 `[YYYY-MM-DD HH:MM:SS]`），页面只读这个格式、剥离它、把第 1 组画在行首，不知道是哪一家的串口。归属：core consoles + 各后端（报自己的格式）。
16. ~~**主机的 GPIO 服务不认租约。**~~ 已修：主机认得出每根线归哪块板子（`<dut>/reset`、`<dut>/fdl`，以及站点给板子绑的带 `dut,<id>,…` 标签的线），写、脉冲、改模式、放线、绑/删别名都检查调用者有没有那块板子的租约——主机 token 谁都有，说不清是哪块板；板子自己那一侧的动作（`dut reset`、`dut boot`、板子的登记和改名）已经查过租约，直接放行。客户端用它持有的租约表明身份（`X-Boardctrl-Lease`；CLI 把它记着的租约都带上，无状态的带 `BOARDCTRL_LEASE`），没人租的板子线照常可改（新板子登记前就是这么试线），别的板子和电源、普通 GPIO 都不受影响。boardd 的页面改传持锁人真正持有的那几块板子的租约，不再一刀切 403。还留着的形状：租约按板子 id 记，一块板改名的一瞬间它的老线要等登记把它搬过去，这一步由板子自己的登记路径（已经放行）来做，别的调用者在这中间碰这几根线会被拒绝，是收紧而不是放开。归属：boardctrl。
17. ~~**页面不按运行 id 跟进。**~~ 已修：运行编号不会被重用，连剪掉的记录里的也不会——`RunStore.start` 是 `INSERT OR IGNORE`，写不进去就是 `conflict`，两个请求同时报同一个编号时第二个得到的是说明，不再是 500；boardd 重启时被打断的运行在 CLI 上与普通失败分开，`exitCode()` 给它 5（失败 1、被占用 3、被取消 4），别处可以只认这一个编号。页面这边：每个页面作业和每个会被记为运行的写（启动、刷机、复位、进下载模式、重建实验室、`/api/labs/discover` 的开始）都由页面自己选一个运行编号（`x-boards-run`）带上去；连接在答复之前断了（boardd 换 worker、代理放弃）就按编号 `GET /api/run` 跟到它结束，把结果显示出来，绝不重发那次写；已经说了结果（`exit`，包括失败）、页面自己取消的、以及 boardd 根本没接下的请求都不跟进，按原来的错误报。端点如果没把它记为运行（没走 `Kernel.doing`，或 boardd 太旧没有 `GET /api/run`），没有可跟的运行，仍按连接断了报错。归属：core runs + 页面层（`src/ui/api.ts` 的 `call`/`stream`）。
18. ~~**升级前的进程里不能取消的运行，新进程停不了。**~~ 已修：换进程时旧 worker 还在跑一个运行，新 worker 不再只能等它——`POST /api/cancel` 先按运行的 pid 交给主管进程，主管进程把 `cancel-at` 发给那个还在跑它的 worker，那个进程按自己的 signal 停下并跟到结束；这之前还得先确认这块板是取消的人能取消的（板子被锁着时只有持锁人；没有锁的运行任何人都能取消），被拒绝的取消不会因为转发而变成允许。主管进程和 worker 之间新加了一条消息对（`cancel-elsewhere` / `cancel-elsewhere-done`，以及主管发出的 `cancel-at`）；旧版主管不认这条消息，新 worker 等 2 秒没有答复就退回旧行为（只在后台能取消的运行由后端去停，或者等旧进程做完）。剩下的：旧 worker 里没有后端 `cancel` 的、没有锁的运行（一步步自己做的启动、刷机）仍然只能等它在旧进程里做完，或者等旧进程退出；旧进程最多等它的运行 6 小时，再长的会被打断。