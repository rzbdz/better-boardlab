# 安全边界


- 网页默认只监听 `127.0.0.1`。`serve --host <地址>` 可以额外监听别的地址，例如 Tailscale 地址。能访问这些地址的人都以运行 boardd 的本机用户身份操作，所以只应开放给自己可信的网络。不在监听列表里的 Host 头、以及跨站的写请求，一律拒绝。
- Home Assistant 的服务调用每次都新建连接。只有在连接都没建立、请求肯定没到达时才重试；连接建立后从不重发，避免一次操作按下两次。
- CLI 通过状态目录里的 Unix socket（权限 600）访问 boardd。
- Home Assistant 令牌和实验室密码只能写入：它们不出现在接口返回、网页、日志或操作记录里。
<!-- dist:internal -->
- 去实验室跳板机的 ssh 用 boardd 所在用户的密钥（`BatchMode`，连接复用的 socket 在状态目录的 `ssh/` 下）。boardd 只在跳板机上跑固定的命令：检查和传文件、`fastboot -s usb:<路径> stage|continue`、读 sysfs 里的 USB 设备；Firefly aBMC 还经 `ssh -W` 连 aBMC 自己的 web 端口，连接已经由 ssh 认证到了跳板机，所以不校验 aBMC 自签名的证书。
<!-- /dist:internal -->
- 自定义槽位的脚本以 boardd 的用户身份执行，能访问网页的人都能修改它们。
- 锁和串口闸门用来防止误操作，不是安全边界：同一个系统用户总能绕过 boardd 停掉守护进程、直接打开设备。闸门 token 和锁一起存在数据库里，只在拿锁的结果里返回给持有人。

