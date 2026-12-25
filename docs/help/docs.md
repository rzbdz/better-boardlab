# 帮助页与机制说明（docs）

`boardlab docs` 列出并读取 boardd 提供的帮助页：发行版自带的、模块市场模块带来的，以及模块在运行时自己上报的（`ctx.doc`）。
模块上报的页叫 `<模块>/<页>`，讲清一个机制怎么做、在哪能插手、日志和时间戳在哪、怎么调试。

```sh
boardlab docs                         # 全部帮助页，按模块分组
boardlab docs <模块>                  # 只看一个模块的（同 boardlab docs --module <模块>）
boardlab docs <模块>/<页>             # 读一页（Markdown）
boardlab docs <页> --module <模块>    # 同上，分开写模块和页名
boardlab docs <名字> --json           # 给程序：{name, title, about?, text}
```

## 模块怎么上报

模块在 `setup(lab, ctx)` 里用 `ctx.doc({ name, about?, title?, text })` 注册一页 Markdown：

```ts
export default {
  id: 'my-module', title: '我的模块',
  setup(lab, ctx) {
    ctx.doc({ name: 'flash', about: '刷机阶段和开洞', text: '# 刷机\n\n…' })
    return {}
  },
}
```

- `name` 只能用小写字母、数字和短横线（最多 40 个字符）；对外名字自动带模块前缀 `<模块>/<页>`。
- `title` 不给时取正文第一个 `# ` 标题，再没有就用完整名字。
- 模块被卸下时它的页一起消失（`ctx.doc` 和别的注册点一样可撤销）。
- 同一模块重复同一页名、页名为空或正文为空会在装模块时报错。

## 怎么拿到

- CLI：`boardlab docs`（本机或 `boardlab remote` 连的 boardd 都行）。
- HTTP：`GET /api/docs` 列出（`{ docs: [{ name, title, about? }] }`，`?module=<模块>` 只看一个模块的），`GET /api/docs/<name>`（`my-module%2Fflash` 或 `my-module/flash`）读一页。
- 网页：`View.help` 写的名字同样能打开这些页。

模块的调试入口和日志位置属于该模块自己的知识；boardlab 的命令帮助只讲通用参数（如 `--dry-run`、`--plan`、`history --verbose --timestamps`），具体机制看 `boardlab docs`。
