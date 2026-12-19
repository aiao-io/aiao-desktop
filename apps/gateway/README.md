# Aiao Gateway

## 在 Mac 上安装图形版

在 Aiao Desktop 的 **cladue → 本机配对** 或 **设置 → 工作区** 下载。也可直接下载 0.2.0 测试版：[Apple 芯片](https://pub-f153483b54324e1690d86beab82831e2.r2.dev/v0.2.0/Aiao-Gateway-0.2.0-macos-arm64.dmg) · [Intel](https://pub-f153483b54324e1690d86beab82831e2.r2.dev/v0.2.0/Aiao-Gateway-0.2.0-macos-x64.dmg) · [SHA-256 校验表](https://pub-f153483b54324e1690d86beab82831e2.r2.dev/v0.2.0/SHA256SUMS)。需要 macOS 13.5 或更高版本。仅有 ad-hoc 签名，未经 Apple 公证，系统可能阻止打开。正式分发前仍需 Developer ID 签名、公证和两种架构的安装实测。

1. 在「关于本机」确认芯片类型。打开对应 DMG，将 **Aiao Gateway** 拖入「应用程序」，再从那里启动。内含 Node 与 Claude Agent SDK，不需要安装 CLI。
2. 「自动」优先检测本机的 Claude Console 开发者登录。没有可用登录就填写模型 API Key。可手动选择「仅用本机 Console 登录」或「使用 API Key」。按需选择允许访问的 Git 项目目录。
3. 点击「启动服务」，在同一台 Mac 的浏览器打开 `https://desktop.aiao.io`，进入 cladue。填写端口（默认 `4414`），在 60 秒内粘贴一次性配对码并连接。模型请求可能产生费用。使用开发桌面时先把「允许配对的桌面来源」改为实际来源，如 `http://localhost:4410`。
4. 保持网关窗口开启。配对码失效后点「重新生成」；要立即断开现有连接，点「撤销配对」。切换认证方式请先停止服务，再启动并重新配对。API Key 模式每次启动都需重新输入。历史默认保留，与 CLI 共用，不能同时占用同一工作区。更多排查步骤见窗口右侧「使用帮助」。

### 已登录 Claude，为什么还要密钥？

- 本机模式使用内置 Claude Code 的 `auth status --json` 检测默认位置 `~/.config/anthropic` 的 Console 档案。已安装 Claude Code 的用户可运行 `claude auth login --console`；已安装 Anthropic CLI 也可用 `ant auth login` 创建开发者档案。完成后在网关点击「重新检测」。检测只表明本机有登录记录，不验证网络、额度或模型权限。Console 按 API 用量计费。[官方认证说明](https://code.claude.com/docs/en/authentication)
- Claude.ai 订阅与 Console 开发者登录不同。只检测到普通 Claude Code 登录时，网关会提示切换，不会提取订阅凭据。官方 CLI 与 SDK 负责认证，网关只接收状态、保留隔离工作区，模型列表由 SDK 提供；本机模式不允许自定义模型地址。[Claude Code 凭据使用限制](https://code.claude.com/docs/en/legal-and-compliance)
- API Key 模式默认连接 Anthropic；如要更换，在「高级设置」核对模型地址，**密钥会发给该地址**。不要将密钥填进桌面的配对框。网关不保存输入的密钥。运行中登录失效不会自动改用另一种凭据。

图形版只监听 `127.0.0.1`，不运行 CLI 的 HTTP 管理页。Tauri 仅允许包内主窗口通过专用命令启动、管理与停止网关、选择目录。需要常驻运行、固定配对码或局域网 HTTPS 的机器使用下方 CLI。

## 构建与发布 Mac 测试版

在 macOS 安装 Xcode 命令行工具、仓库指定的 Rust 和 Node，准备好 pnpm 依赖及 `aarch64-apple-darwin`、`x86_64-apple-darwin` 两个 Rust target。在仓库根运行：

```bash
pnpm nx run aiao-desktop-gateway:native-test
pnpm nx run aiao-desktop-gateway:native-pack
pnpm nx run aiao-desktop-gateway:native-publish --dry-run
pnpm nx run aiao-desktop-gateway:native-publish
```

`native-pack` 从官方源获取校验值固定的 Node 及锁文件指定的 SDK 平台包，在 `dist/apps/gateway-native/` 生成两份 DMG 和 `SHA256SUMS`。不要分发 Cargo 目录下尚未装入运行时的中间产物。发布前 `native-smoke` 只读挂载当前架构的 DMG，用真实 SDK 对接本机模型替身。`--dry-run` 不写远端。实际发布使用发布者本机的 Wrangler 登录，只向专用公开 R2 桶 `aiao-gateway-downloads` 的版本目录上传这三个文件，逐个从公开地址下载复核。已发布的版本不可用不同内容覆盖；更新时改 `native/src-tauri/Cargo.toml` 版本，先发布并验证，再同步桌面下载链接、冒烟和本文档。`r2.dev` 地址用于测试分发，桌面网页发布是独立步骤。

## CLI 安装包

Node 26+ 安装包，服务在无交互终端时也能运行。默认管理页为 `http://127.0.0.1:4413/`，桌面连接地址为 `http://127.0.0.1:4414`。

### 打包与运行

在仓库里构建 tarball 后，把它复制到目标机器。在目标机器执行安装和启动。

```bash
pnpm nx run aiao-desktop-gateway:pack
npm install --global ./aiao-desktop-gateway-0.2.0.tgz
aiao-gateway serve
```

tarball 生成在 `dist/apps/`。`serve` 在前台运行，接收 `SIGTERM` 或 `SIGINT` 后关闭服务。

1. 打开启动日志里的管理页，从同一日志所指路径读取 `admin-token` 并登录。默认状态目录为 `~/.aiao-gateway`，也可用 `AIAO_GATEWAY_STATE_DIR` 指定绝对路径。
2. 设置桌面来源、可选的 Git 工作树和历史目录。桌面来源默认是 `https://desktop.aiao.io`。本地静态桌面可将来源改为 `http://127.0.0.1:4411`。保存后重启生效。
3. 在服务环境配置 `ANTHROPIC_API_KEY` 或 `ANTHROPIC_AUTH_TOKEN`。可选 `ANTHROPIC_BASE_URL`。也可通过 `AIAO_CODING_MODEL_ENV` 使用已有的私有模型凭据文件。用 `aiao-gateway doctor` 检查配置格式和模型凭据是否已提供。
4. 重启后在桌面「设置 → 远程目标」登记网关地址并勾选编码，然后配对。未配置固定码时，在管理页生成一次性配对码。新配对会替换旧连接。

本机 cladue 需要自动恢复连接时，可在服务环境或私有模型凭据文件配置 `AIAO_GATEWAY_PAIRING_CODE`。保持同一个回环地址，用固定配对码成功连接一次即可；直接填写本机端口和从「远程目标」登记的回环网关都支持。一次性配对码和异机网关仍需手动配对。

可用 `AIAO_GATEWAY_ADMIN_PORT` 和 `AIAO_GATEWAY_LOOPBACK_PORT` 设置端口。Git 工作树功能需要 `git`，并沿用现有网关对工作树的校验。

## 一个网关连接多个 Git 项目

在管理页的「Git 项目根目录」填入绝对路径，例如 `/srv/projects`，清空「单个 Git 工作树」，保存并重启。也可以在首次启动时设置 `AIAO_CODING_PROJECTS_ROOT`。更新到支持项目选择的桌面版本后，在 cladue 配对并从窗口顶部选择项目。新增克隆后点「刷新 Git 项目」。

网关递归扫描目录，跳过符号链接和 `node_modules`。普通克隆、本地仓库与 Git worktree 都可使用，仓库需要至少一个提交。每个项目都有独立的会话历史，默认保存到服务账户的 `~/.claude/projects/aiao-coding-<标识>/` 并在重启后保留。管理页可指定独立的历史目录；仅临时运行可设置 `AIAO_CODING_TEMPORARY_HISTORY=1`。切换项目时带回该项目在当前桌面连接中的草稿。GitHub 回显和同步需要符合条件的 GitHub 来源。

## Linux 常驻与局域网接入

包中有 `deploy/aiao-gateway.service`。创建 `aiao-gateway` 专用系统用户，按实际安装位置调整 `ExecStart`。把环境变量写到 `/etc/aiao-gateway/environment` 并设为 `0600`，然后安装服务单元并运行 `systemctl enable --now aiao-gateway`。

管理页始终绑定目标机器的回环地址。可用 SSH 转发管理端口，例如 `ssh -L 4413:127.0.0.1:4413 operator@gateway-host`，然后访问本机的 `127.0.0.1:4413`。令牌文件由服务用户持有，通过目标机器上的受权账户读取。

异机桌面使用 HTTPS 连接。设置 `AIAO_GATEWAY_BIND` 为选定的私有 IPv4 地址，设置 `AIAO_GATEWAY_CERT`、`AIAO_GATEWAY_KEY` 为 PEM 文件路径。证书须包含目标 IP 且被客户端浏览器信任。数据端口由 `AIAO_GATEWAY_PORT` 指定，默认 `8443`。桌面来源须是精确的 HTTPS Origin。
