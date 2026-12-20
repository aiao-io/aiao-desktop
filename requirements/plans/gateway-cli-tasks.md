# Gateway CLI 与 Web 配置

归属 [ADESK-US-213](../stories/application/ADESK-US-213-remote-coding-client.md)。浏览器里的 cladue 连接用户自己管理的常驻 Gateway。目标机器的安装入口和操作者配置都在 `apps/gateway`。

## 验收

- [x] Node 26 从 tarball 安装 `aiao-gateway`，在无交互终端下启动服务，收到 `SIGTERM` 后退出。
- [x] 回环配置页可在首次启动时打开。使用独立管理凭据保存桌面来源、工作树和历史目录。重启恢复配置，API 不返回模型密钥。
- [x] 管理页能签发一次性配对码和撤销当前连接。桌面沿用网关配对协议。异源请求、无凭据请求和桌面会话凭据无法使用管理接口。
- [x] Linux 服务随系统启动。
- [ ] 另一台机器的 cladue 经受信任的局域网 HTTPS 连接并完成流式回复。

## 2026-12-20 Linux 开机启动

`874b406` 的 `pnpm nx run aiao-desktop-gateway:build` 产物在 Debian 12 arm64 用 `npm pack` 打包，以 Node 26.12.0 全局安装。按[常驻配置](../../apps/gateway/README.md#linux-常驻与局域网接入)设置专用用户、权限为 0600 的环境文件和随包服务单元。在离线系统盘上执行 `systemctl --root="$base" enable aiao-gateway.service`。观察单元只排在网关之后，不启动网关。

同一张 QEMU 磁盘冷启动两次，Linux 6.1.0-59 的 PID 1 均为 systemd 252。两次网关都处于 enabled、active 状态，自动重启次数为 0，进程用户为 `aiao-gateway`。状态目录权限 0700，管理令牌文件权限 0600。回环管理页返回 HTTP 200，数据端口 4414 可连接。虚拟机无网卡，使用虚构模型配置，未验证跨机对话。[命令、包摘要和串口记录](../evidence/2026-12-20/gateway-systemd.json)

## 2026-12-08 验收记录

- `aiao-desktop-gateway:test` 6 项通过。编译后的服务端代码行覆盖率 99.37%，分支覆盖率 87.23%，函数覆盖率 93.10%。Chromium `browser-test` 通过登录、保存、配对码和撤销流程。
- Linux arm64（Debian Bookworm、Node 26.12.0）用专用普通用户从 tarball 全局安装。无交互终端启动，管理 API 签发配对码，WebSocket 通过随包安装的真实 Agent SDK 收到本地模型夹具的流式回复。`SIGTERM` 退出码为 0。
- 既有 `aiao-desktop:gateway-test` 124 项通过。真实双机 HTTPS、cladue 与 systemd 开机启动仍待验收。

## 多项目目录

- 配置根目录后，cladue 可刷新并选择已提交的仓库。支持子目录和 Git worktree。
- 当前项目的文件和历史通过项目 ID 隔离。切换项目保留各自的本次桌面草稿。
- `aiao-desktop:gateway-test` 125 项通过，覆盖递归发现、关联工作树、流式回复、历史隔离和目录链接拒绝。`aiao-desktop:gateway-projects-browser-test` 在正式 Web 构建上通过配对、仓库切换与草稿恢复。
