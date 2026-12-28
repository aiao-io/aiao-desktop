# Mica

## 在 Mac 上安装图形版

在 Aiao Desktop 的 **cladue → 本机配对** 或 **设置 → 工作区** 下载。也可直接下载 0.4.2 轻量测试版：[Apple 芯片](https://pub-f153483b54324e1690d86beab82831e2.r2.dev/v0.4.2/Mica-0.4.2-macos-arm64.dmg) · [Intel](https://pub-f153483b54324e1690d86beab82831e2.r2.dev/v0.4.2/Mica-0.4.2-macos-x64.dmg) · [SHA-256 校验表](https://pub-f153483b54324e1690d86beab82831e2.r2.dev/v0.4.2/SHA256SUMS)。需要 macOS 13.5 或更高版本。测试版只有 ad-hoc 签名，未经 Apple 公证。系统阻止打开时，先核对校验表，再到「系统设置 → 隐私与安全性」点「仍要打开」。Developer ID 签名与公证等正式产品 1.0 再定（[D-36](../../requirements/decisions.md#d-36远程窗口的范围与授权边界)）。

1. 在「关于本机」确认芯片类型。打开对应 DMG，将 **Mica** 拖入「应用程序」，再从那里启动。无需手动安装 CLI。首次启动时，等待「准备运行环境」完成。
2. 「自动」优先检测本机的 Claude Console 开发者登录。没有可用登录时，确认 Base URL 并填写必需的模型 API Key。也可直接切换至「本机 Console」或「API Key」。按需选择允许访问的 Git 项目目录。
3. 默认只允许 `https://desktop.aiao.io` 配对。使用其他桌面时，在「高级设置 → 允许配对的桌面来源」填写浏览器的完整来源，例如 `http://127.0.0.1:4411`。清空这一项后，任何来源的网页拿到一次性配对码都能连接。改动来源须停止服务、重新启动并配对。
4. 点击「启动服务」，在同一台 Mac 上进入对应桌面的 cladue。填写网关端口（默认 `4414`），在 60 秒内粘贴新的一次性配对码并连接。模型请求可能产生费用。
5. 保持网关窗口开启。配对码失效后点「重新生成」；要立即断开现有连接，点「撤销配对」。切换认证方式请先停止服务，再启动并重新配对。API Key 模式每次启动都需重新输入。历史默认保留，与 CLI 共用，不能同时占用同一工作区。更多排查步骤见窗口右侧「使用帮助」。

### 如何在 Mica 里检查模型？

在窗口右侧的「模型检查」（窄窗口在服务卡片下方）。0.4.0 不含此功能，请先更新到 0.4.2。

1. 选择本机 Console，或填写可信的 Base URL 和 API Key。无需启动服务、配对桌面或选择项目。服务运行时也可以检查，此时使用已启动的配置。
2. 点「读取模型列表」查看模型 ID、数量和耗时。此操作不发送推理消息。API Key 模式读取 `GET /v1/models`，最多显示 100 个模型；Console 模式显示 SDK 的目录。读取成功并不代表账户有权调用所有模型。
3. 选中一个模型，点「测试模型」并核对名称。点「确认发送」才会发出简短的测试消息，**可能产生 API 费用**。Esc 或「取消」不发送。测试不发送项目和历史对话，不会更改桌面当前选择的模型。

检查失败时，先看卡片上的说明。目录返回 HTTP 401 或 403 时核对凭据和权限；404 时检查 Base URL 是否多写了 `/v1`，以及服务是否提供模型目录；429 时检查限流和额度。更换凭据或地址后需重新读取。

### 已配对，在哪里看模型？

在 cladue 消息框右下角或「设置 → 模型」查看。使用旧版 **0.4.0** 且在 Mica 指定了 Git 项目目录时，先在消息框下方选择工作文件夹，网关才会读取模型。若显示「无法读取模型列表」，请检查 Mica 的登录状态或 API Key 和 Base URL，再点「刷新模型列表」。Base URL 不需要附加 `/v1/models`。

### 如何让桌面查看这台 Mac 上的窗口？

需要 Mica 0.4.2 或更高版本。远程窗口目前只能看，不能操作。

1. 在 Mica 勾选「远程窗口」并启动服务，只看窗口时无需开启「Claude 编码」或填写模型密钥。在主界面的「远程窗口」里选择应用和时长（1、4 或 8 小时），再点「开启远程窗口」。如果应用没出现，先在 Mac 打开它再刷新。首次使用按提示在「系统设置 → 隐私与安全性 → 屏幕与系统音频录制」允许 Mica。
2. 在桌面「设置 → 网络」登记这个目标时勾选「远程窗口」，再打开「远程窗口」应用。登记时已勾选、并在其他应用里配对着的目标，不用再输配对码。以前登记过的目标不能补加这项能力：先删除，再重新登记并勾选。删除会断开它现有的连接，之后要用新的配对码；桌面上为它保存的文件传输记录、离线文件列表，以及 cladue 的检出和最近文件夹也不再显示。Mac 上的文件不受影响。
3. 开启期间，菜单栏一直显示提示，写明正在被谁查看，并可以随时停止。到期、撤销配对、停止服务、退出 Mica 或重启电脑后自动关闭，下次要重新选择。

要在 Web 桌面看微信，先在 Mac 上打开微信并在 Mica 里勾选它。Web 顶栏「网关」配对后列出所选应用，点微信可打开它的窗口列表。启动台的「远程微信」也可直接打开。

- **对方能看到所选应用的全部窗口**，包括里面的消息、文件和密码。应用名单用来减少误选，不是隔离：编辑器自带的终端也会被看到。
- 系统设置、Mica 自己，以及已知的终端和密码管理软件不会列出，也不能选。名单不可能齐全：列表里出现其他终端或密码管理软件时，不要选。
- 开启和选应用只能在这台 Mac 上做，桌面没有远程开启的入口。
- 一次配对最长 1 小时。到期后画面会断开，需要重新配对。
- 测试版使用临时签名，更新 Mica 后可能要重新授权屏幕录制。

### 首次启动需要联网吗？

DMG 约 9–10 MiB，包含界面、网关和 SDK 的 JavaScript 部分，不含 Node.js 和 Claude Code 二进制文件。Mica 分别检查这两个组件，优先使用签名、架构和版本符合要求的本机程序，其次使用已校验的缓存。两项都满足时，准备环境不需要联网。模型请求仍需能连接所配置的服务。

- 本机复用要求发行方签名及当前架构，Node.js 26.x，Claude Code 2.1.x 且不低于 2.1.346。检查 `~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin` 及 nvm 和 Volta 的默认 Node 版本目录。不加载 shell 配置，脚本包装器和未经发行方签名的版本不会被执行。
- 缺少兼容版本时，Mica 自动下载 Node.js（约 29–31 MiB）和 SDK 对应的 Claude Code（约 142–153 MiB）。两项都缺时合计不超过约 185 MiB。页面显示当前组件、下载源和进度；失败请检查网络与磁盘空间，点「重试」，已经装好的组件不用重下。
- 下载源按系统时区排先后，不查询 IP 归属地。每秒不到 256 KiB 持续 15 秒，或连接中断，就换下一个源并接着已下载的部分继续；全都慢时再来一轮，只要还在传就等它下完。

  | 系统时区 | Node.js                                     | Claude Code                                              |
  | -------- | ------------------------------------------- | -------------------------------------------------------- |
  | 中国大陆 | `cdn.npmmirror.com` → 华为云 → `nodejs.org` | `registry.npmmirror.com` → 华为云 → `registry.npmjs.org` |
  | 其他地区 | `nodejs.org` → `cdn.npmmirror.com` → 华为云 | `registry.npmjs.org` → `registry.npmmirror.com` → 华为云 |

- 下载归档及解压后的程序都要符合安装包内的 SHA-256。缓存位于 `~/Library/Application Support/io.aiao.gateway/runtime/`，不修改系统安装和 PATH。退出 Mica 后可以删除该目录回收空间；下次启动时会按需重新下载。

### 已登录 Claude，为什么还要密钥？

- 本机模式使用通过校验的 Claude Code 的 `auth status --json` 检测默认位置 `~/.config/anthropic` 的 Console 档案。已安装 Claude Code 的用户可运行 `claude auth login --console`；已安装 Anthropic CLI 也可用 `ant auth login` 创建开发者档案。完成后在网关点击「重新检测」。检测只表明本机有登录记录，不验证网络、额度或模型权限。Console 按 API 用量计费。[官方认证说明](https://code.claude.com/docs/en/authentication)
- Claude.ai 订阅与 Console 开发者登录不同。只检测到普通 Claude Code 登录时，网关会提示切换，不会提取订阅凭据。官方 CLI 与 SDK 负责认证，网关只接收状态、保留隔离工作区，模型列表由 SDK 提供；本机模式不允许自定义模型地址。[Claude Code 凭据使用限制](https://code.claude.com/docs/en/legal-and-compliance)
- API Key 模式在密钥上方预填官方 Base URL `https://api.anthropic.com`，无需加 `/v1`。只填写可信的 HTTPS 地址或本机 HTTP 地址，不得包含账号、密码、查询参数或片段。点「恢复官方地址」即可还原。**密钥会发给该地址**，改地址会清空密钥。密钥仅在 Mica 内输入，不写入网关配置。运行中登录失效不会自动换用其他凭据。

### 在桌面配置 Base URL

安装 Mica 后，在本机配对页或「设置 → 工作区」展开「配置 API 地址」，只填公开地址，再点「在 Mica 中确认」。浏览器询问时允许打开 Mica。如果浏览器未打开应用，可在 Mica 的「API Key」页手动填写。

`aiao-mica://configure` 链接只传递 `base`，不传密钥或配对信息。任何来源都可能打开此类链接，请在 Mica 核对完整地址再点「使用此地址」或「忽略」。服务运行时需先停止；确认后仍需重新输入密钥，手动启动、配对。

图形版只监听 `127.0.0.1`，不运行 CLI 的 HTTP 管理页。Tauri 仅允许包内主窗口通过专用命令启动、管理与停止网关、选择目录。需要常驻运行、固定配对码或局域网 HTTPS 的机器使用下方 CLI。

## 构建与发布 Mac 测试版

在 macOS 安装 Xcode 命令行工具、仓库指定的 Rust 和 Node，准备好 pnpm 依赖及 `aarch64-apple-darwin`、`x86_64-apple-darwin` 两个 Rust target。在仓库根运行：

```bash
pnpm nx run aiao-desktop-gateway:native-test
pnpm nx run aiao-desktop-gateway:native-pack
MICA_CHECK_DOWNLOADS=1 pnpm nx run aiao-desktop-gateway:native-smoke # 可选：从空缓存实测官方源和每个镜像
pnpm nx run aiao-desktop-gateway:native-publish --dry-run
pnpm nx run aiao-desktop-gateway:native-publish
```

`native-ui` 用 Vite 将 UI SDK 的 Web Components 与页面脚本打进 `dist/apps/gateway-ui/`，无需网络加载组件。`browser-test`、`native-test` 和 `native-pack` 都使用该产物。`native-pack` 从官方源获取校验值固定的 Node 及锁文件指定的 SDK 平台包，验证架构和签名，将版本、来源、大小、归档与程序摘要写入安装包的 `runtime.json`。原生程序留在构建缓存，不进 DMG；单个 DMG 超过 10 MiB 时构建失败。只分发 `dist/apps/gateway-native/` 的两份 DMG 和 `SHA256SUMS`，不分发 Cargo 中间产物。

发布前 `native-smoke` 只读挂载当前架构的 DMG，默认复用本机构建归档验证安装、缓存和本机优先级，用真实 SDK 对接本机模型替身。`--dry-run` 不写远端。实际发布使用发布者本机的 Wrangler 登录，只向专用公开 R2 桶 `aiao-gateway-downloads` 的版本目录上传这三个文件，逐个从公开地址下载复核。大文件按段回读，核对每段范围、总大小和按原顺序拼接的 SHA-256。已发布的版本不可用不同内容覆盖；更新时改 `native/src-tauri/Cargo.toml` 版本，先发布并验证，再同步桌面下载链接、冒烟和本文档。`r2.dev` 地址用于测试分发，桌面网页发布是独立步骤。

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
