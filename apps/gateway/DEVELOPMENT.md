# 网关开发说明

独立安装、无终端运行和网页桌面里的用法见 [Gateway 安装包](README.md)。网关给桌面提供四项能力：[共享文件夹](#共享文件夹)、[远程窗口](#远程窗口)、[远程终端](#远程终端)和暂停中的 Claude 编码。

## 恢复 Claude 编码

[D-37](../../requirements/decisions.md#d-37远程文件夹与远程应用是核心功能) 暂停了编码（cladue）和未提交变更回显，代码、测试和已有数据都保留（[ADESK-US-226](../../requirements/stories/application/ADESK-US-226-park-claude-coding.md)）。默认构建里没有入口。桌面和 Mica 各有一个构建开关，互不影响，要一起用就都打开：

| 部分             | 开关            | 做法                                                                                               |
| ---------------- | --------------- | -------------------------------------------------------------------------------------------------- |
| 桌面，开发服务器 | `coding` 配置   | `pnpm nx run aiao-desktop-web:serve:coding`，打开 `http://localhost:4410`                          |
| 桌面，正式构建   | `coding` 配置   | `pnpm nx run aiao-desktop-web:build-coding`，产物在 `dist/apps/web-coding/browser`，不影响默认产物 |
| Mica             | `AIAO_CODING=1` | `AIAO_CODING=1 pnpm nx run aiao-desktop-gateway:native-pack`，`native-smoke` 也要带上它            |

Mica 的界面有中英文，但编码页只有中文，恢复时要在 [en.js](native/ui/en.js) 里补上英文。

命令行版和 `operator-cli.mjs` 不受开关影响：操作者配置了模型凭据就提供编码能力，默认构建的桌面不使用它。

要正式恢复，把 [features.ts](../web/src/app/features.ts) 和 [features.mts](src/features.mts) 的默认值改成打开，再按故事里的清单改回说明。

编码的回归一直在带编码的构建上跑，CI 也跑，免得代码在暂停期间坏掉：

```bash
pnpm nx run aiao-desktop-e2e:e2e-coding                    # 冒烟里的编码组，含「暂停再恢复」
pnpm nx run aiao-desktop:gateway-coding-browser-test       # scripts/gateway-browser/coding/
pnpm nx run aiao-desktop:gateway-coding-overlay-host-test  # 回显进 Aiao Code，要 AIAO_VSCODE_DIST
pnpm nx run aiao-desktop:gateway-overlay-recovery-test     # 回显的断点与恢复
```

`aiao-desktop-gateway:browser-test` 每次都另外构建一份带编码的 Mica 界面，跑它的编码用例。

## Claude 编码

这一节只在按[上面的办法](#恢复-claude-编码)打开开关后有用。

从桌面「cladue」窗口连接本机网关。浏览器只接触配对码和限时会话凭据，不接触模型 API key。发送消息或回答后，网关会向已配置的模型发出请求，可能产生费用。连接任务工作树后，后续消息会继续当前会话。取消或失败后，已保存的会话可继续对话。只有回放记录的会话可查看消息，从「新建」开始另一段对话。本机临时模式可通过「继续这段对话」显式续聊。当前网关支持本机文本、提问和经确认的新建文件和 JavaScript 语法检查。标题栏的「对话视图」可切换普通、思考和详细模式，也可按 `Ctrl+O` 循环切换。普通模式折叠活动细节，思考模式展开模型提供的公开思考摘要，详细模式再展开工具输入和结果。会话历史支持相同的切换。

对照 Claude Desktop 的 **Code** 界面，右侧「会话详情」可分别展开 **Environment** 和 **Context**。Environment 区分所选项目与 Agent 的实际工作目录，不会把隔离目录当作另一份项目。Context 展示该回合完成时的 SDK 估算快照，包括用量、上限和分类，不是底部累计输入／输出 token。请求进行中等待明细，旧网关没有快照时不补造数字。工具集合、系统提示以及 SDK 给出的上限可能与原生 Desktop 不同；这不改变原有的网关授权范围。[本机 DeepSeek 对照](../../requirements/plans/ADESK-US-213-evidence.md#claude-desktop-code-交互对照)

### 本机试用

1. 在仓库根运行 `pnpm nx run aiao-desktop-web:serve:coding`，浏览器打开 `http://localhost:4410`。`localhost` 和 `127.0.0.1` 是不同来源。
2. 在另一个交互终端中配置模型凭据与[固定配对码](#使用固定配对码)，运行 `node apps/gateway/operator-cli.mjs`。直接启动操作者进程，不通过任务运行器或日志重定向。启动网关前把 `AIAO_DESKTOP_ORIGIN` 设为 `http://localhost:4410`；不设时只允许 `http://127.0.0.1:4411`。
3. 在启动台打开「cladue」，输入终端显示的回环端口和配置中的固定配对码。连接后发送消息，按提示作答或拒绝，可取消正在执行的请求。提问等待 60 秒后会自动拒绝。工具卡显示原问题和交给模型的结果摘要。
4. 在操作者终端输入 `revoke` 断开已有会话并停用配对。按回车重新启用同一个码。输入 `quit` 停止网关。关闭窗口不会中断当前任务，重开可返回对话、待处理授权和输入草稿。刷新页面会清空内存中的界面状态，cladue 用已记住的本机配对码自动获取新会话凭据，之后可从网关历史打开旧对话。点击「断开连接」会忘记该本机目标的配对码。仅临时模式的目录和历史随网关正常退出清理。

连接意外中断时，可点击「重新连接」复用有效的配对凭据。重连后会自动打开原对话的网关历史，已送达的部分回复会标为中断。会话凭据失效后，用同一个固定码重新配对。操作者执行 `revoke` 后需先按回车启用配对。

各会话的草稿和新会话草稿分别保存在当前桌面页面。切换回来可继续编辑。网关确认开始处理消息后，cladue 才清空该草稿。发送失败或网关拒收时，草稿可用于重试。

点击已保存会话的标题即可重命名。按 Enter 保存，按 Esc 退出编辑。新标题会显示在标题栏、会话列表和搜索结果中，随该会话保存在网关。按 `⌘K` 或 `Ctrl+K` 可按标题搜索网关里的全部会话。搜索结果分批显示。打开或重连到已有会话时，cladue 先定位到最近 20 条消息。「加载较早的消息」会把旧消息插入上方，并保留当前阅读位置。

#### 使用固定配对码

启动编码网关时必须配置 `AIAO_GATEWAY_PAIRING_CODE`。可以通过启动环境传入，也可以放在 `AIAO_CODING_MODEL_ENV` 指定的私有 `.env` 中。固定码使用 16–64 位字母、数字、下划线和连字符，且至少包含 8 个不同字符，过短或重复字符的码会让网关拒绝启动；可用 `openssl rand -hex 16` 生成。固定码不过期，失败尝试只按每分钟 8 次限速，开放到局域网时它是唯一的认证屏障。网关重启后继续使用同一个值。每次配对签发独立的限时会话凭据，替换该网关上的旧会话。cladue 只记住本机回环目标的配对码（直接填端口或在设置中登记），退出后重新打开时自动连接最近一次使用的本机目标。在「设置 → 工作区」可直接切换其他已保存端口。开发网关启动时可通过 `AIAO_GATEWAY_LOOPBACK_PORT` 固定端口。

#### 使用自定义模型 Base URL

在 macOS 的 zsh 终端中，从仓库根运行下面的命令。输入供应商给出的 Anthropic Base URL、API Key 和你为网关设置的固定配对码。Base URL 保留供应商指定的路径前缀，网关会将它交给 Claude Code，由 SDK 发起 `/v1/messages` 流式请求。远程地址使用 HTTPS，本机回环地址可用 HTTP。

```zsh
(
  unset ANTHROPIC_AUTH_TOKEN
  read -r 'ANTHROPIC_BASE_URL?Anthropic Base URL: ' &&
    read -rs 'ANTHROPIC_API_KEY?API Key: ' &&
    printf '\n' &&
    read -rs 'AIAO_GATEWAY_PAIRING_CODE?Fixed pairing code: ' &&
    printf '\n' &&
    export ANTHROPIC_BASE_URL ANTHROPIC_API_KEY AIAO_GATEWAY_PAIRING_CODE &&
    node apps/gateway/operator-cli.mjs
)
```

按供应商要求选择鉴权方式。`ANTHROPIC_API_KEY` 对应 `x-api-key`，`ANTHROPIC_AUTH_TOKEN` 对应 `Authorization: Bearer`，每次启动设置其中一个。上游须支持 Anthropic Messages 流式协议及 SDK 请求的模型。留空 Base URL 时使用 SDK 默认端点。配对后发送一条短消息，看到流式回复和 token 用量即可确认实际模型链路。

#### 选择模型与思考强度

cladue 连上网关后，在聊天输入框右下角选择模型与思考强度（Effort）。「设置 → 模型」里的控件与输入框同步。配置了 Git 项目目录时，选工作文件夹前即可读取和选择模型；首个文件夹沿用这次选择，发送消息仍须选好文件夹。使用旧版 Mica 0.4.0 时请先选文件夹。切换模型从下一条消息生效，也可以在原会话里继续。已读取的接口目录默认选择第一项，下拉框和发往服务的请求都使用同一模型 ID。断开或切换项目后回到默认。

网关用生成请求的同一份凭据读取供应商的 `GET /v1/models`（本机 Console 模式使用 SDK 目录），最多显示 100 个模型。可在输入框旁或设置里刷新列表。接口返回错误时「设置 → 模型」显示 HTTP 状态码，不传递响应正文。供应商返回模型的 Effort 能力时，界面只提供该模型支持且操作者允许的档位。未报告能力时沿用操作者开放的档位，默认开放 `low`、`medium`、`high`、`xhigh`、`max`。

操作者可用 `AIAO_CODING_MODELS` 筛选接口目录（最多 20 个模型编号），用 `AIAO_CODING_EFFORTS` 限制可选档位。两项以逗号分隔。本机 Console 模式的目录随网关自带的 SDK 更新，升级网关后旧编号可能不在其中；筛选结果为空时网关拒绝发送，不会换用未列出的模型，把编号改成目录里的即可。

```zsh
AIAO_CODING_MODELS="claude-opus-5-6,claude-haiku-5-5" \
AIAO_CODING_EFFORTS="low,medium,high" \
node apps/gateway/operator-cli.mjs
```

任务工作树由操作者通过 `AIAO_CODING_WORKTREE` 选定。

文件确认卡显示文件名与完整内容。可修改后允许创建，也可填写原因并拒绝。网关只在自身 `workspace/` 子目录新建单层文件，单文件上限 8192 字节，已存在的文件保留原样。「记住」仅对当前连接、当前对话和该文件名生效。断开后需要重新批准。临时网关正常退出时一并清理文件。检查脚本时可修改目标文件名，网关通过 `node --check` 对私有目录里的 `.js`、`.mjs` 或 `.cjs` 文件做语法检查。创建和检查各自记忆许可。

会话默认保存在运行网关的系统账户下：原生 Claude Code JSONL 转录写入 `~/.claude/projects/aiao-coding-<标识>/`，其他网关状态保存在 `~/.aiao-gateway/history/`。cladue 只读取自己范围内的转录，不读取其他 Claude Code 项目或复用其设置、登录信息。相同桌面来源和项目在网关重启后仍可回放和续聊。单项目网关启动时打印实际位置，同一范围同时只允许一个网关使用。

完成配对后，新会话输入区的「工作文件夹」列出网关已授权的仓库。最近打开的文件夹按网关记忆，重新配对后仅在该文件夹仍可选时自动恢复。侧栏历史与 `⌘/Ctrl+K` 搜索都以当前文件夹为准，不需要手动刷新才能看到新完成的会话。

`AIAO_CODING_HISTORY_ROOT` 可指定独立的私有绝对目录，沿用该目录下的转录和状态布局。设置 `AIAO_CODING_TEMPORARY_HISTORY=1` 可让记录随网关正常退出而删除。

### 在任务分支上编码并通过 GitHub 交接

1. 在网关所在机器准备一个独立的 Git 工作树。检查 `origin` 是协作用的 GitHub 仓库，检出任务分支。用绝对路径指定工作树。
2. 从仓库根启动网关。可通过 `AIAO_CODING_MODEL_ENV` 读取只供操作者使用的 `.env`，其中 `BASE_URL` 和 `KEY` 分别作为 Anthropic Base URL 与 API Key，`AIAO_GATEWAY_PAIRING_CODE` 用于桌面配对。

   ```zsh
   AIAO_CODING_WORKTREE=/absolute/path/to/task-worktree \
     AIAO_CODING_MODEL_ENV="$PWD/.env" \
     node apps/gateway/operator-cli.mjs
   ```

3. 在 cladue 配对并核对右侧工作区的 GitHub 仓库、任务分支和当前提交。发出任务后，在确认卡核对文件路径和逐行增删。可以修改拟写入的内容，差异会随编辑更新。首版支持在已有目录读取和写入 8 KiB 以内的 UTF‑8 文件。网关在展示提案和写入前都会核对模型读取时的文件版本。
4. 在 cladue 顶部打开「文件」，按路径搜索任务工作树的 Git 索引文件，可只读预览 8 KiB 以内的 UTF-8 文本。在输入框键入 `@` 可搜索工作树路径。用方向键选择并按 Enter 插入引用，或点击候选文件。预览里的 `@` 按钮也可将相对路径追加到草稿。发送后，模型可通过工作树工具读取文件。打开「更改」可逐个核对远程工作树相对当前提交的增删。选中文件可预览两侧各 8 KiB 以内的 UTF‑8 文本。远端操作者审阅后提交并推送任务分支。刷新「更改」可核对剩余的未提交内容。
5. 在 cladue 的工作区面板打开已匹配的本地工作树或克隆同一个分支。在桌面的 GitHub Desktop 获取和拉取更新。cladue 的工作区面板会显示本地 HEAD、已整合的上游提交和版本核对结果。核对后，从「文件」或「更改」打开同一文件。入口只在仓库与分支唯一匹配本地工作树时显示。Aiao Code 会读取本地工作树的最新版本，并保留已打开的编辑草稿。

### 用线上桌面连接本机

线上桌面是默认构建，没有编码，这里只能连文件夹和终端。如果浏览器也运行在网关所在的机器上，可以直接打开 `https://desktop.aiao.io/`，无需启动本地页面。在启动网关前设置 `AIAO_DESKTOP_ORIGIN=https://desktop.aiao.io`，其余按本机试用步骤操作。在「cladue」填写终端显示的端口与配置中的固定配对码；保持默认回环监听，不设置 `AIAO_GATEWAY_BIND`，不做端口转发。

[本机 Chrome 实测](../../requirements/evidence/2026-12-05/production-web-loopback.json)在默认权限下完成配对、收发和撤销，无需手动授权。这不代表其他浏览器或局域网目标不需要浏览器授权。

在 cladue 的「工作区」可选择已登记的网页 Git 目录或切换到另一个已登记的真机项目。两向交接以相同 GitHub 仓库和分支为准。网页项目在 GitHub Desktop 提交并推送后，点「同步网页项目已推送的提交到真机」。真机通过 HTTPS 读取已配置的 GitHub 远端，工作树干净且可快进时更新。真机提交推送后，点「把真机提交拉取到此网页项目」。尚无网页副本时从该面板打开克隆窗口。

### 命令行版的模型与 Git 项目

在服务环境配置 `ANTHROPIC_API_KEY` 或 `ANTHROPIC_AUTH_TOKEN`，可选 `ANTHROPIC_BASE_URL`。也可通过 `AIAO_CODING_MODEL_ENV` 使用已有的私有模型凭据文件。`aiao-gateway doctor` 会检查模型凭据是否已提供。登记目标时勾选编码。

本机 cladue 需要自动恢复连接时，可在服务环境或私有模型凭据文件配置 `AIAO_GATEWAY_PAIRING_CODE`。保持同一个回环地址，用固定配对码成功连接一次即可；直接填写本机端口和从「远程目标」登记的回环网关都支持。一次性配对码和异机网关仍需手动配对。

在管理页的「Git 项目根目录」填入绝对路径，例如 `/srv/projects`，清空「单个 Git 工作树」，保存并重启。也可以在首次启动时设置 `AIAO_CODING_PROJECTS_ROOT`。更新到支持项目选择的桌面版本后，在 cladue 配对并从窗口顶部选择项目。新增克隆后点「刷新 Git 项目」。

网关递归扫描目录，跳过符号链接和 `node_modules`。普通克隆、本地仓库与 Git worktree 都可使用，仓库需要至少一个提交。每个项目都有独立的会话历史，默认保存到服务账户的 `~/.claude/projects/aiao-coding-<标识>/` 并在重启后保留。管理页可指定独立的历史目录；仅临时运行可设置 `AIAO_CODING_TEMPORARY_HISTORY=1`。切换项目时带回该项目在当前桌面连接中的草稿。GitHub 回显和同步需要符合条件的 GitHub 来源。

### Mica 里的编码

以下用于 0.4.2，以及打开开关后打的包。

#### 怎样启用 Claude 编码？

在 Mica 的「Claude 编码」页点「开始设置」。不用编码时不必打开这一页。

1. 选择认证方式：「本机 Console」使用这台 Mac 上的 Claude Console 开发者登录；「API Key」要确认 Base URL 并填写密钥。按需选择允许访问的 Git 项目目录。
2. 点「启用 Claude 编码」。服务会重启，桌面自动重新连接，正在开启的远程窗口会关闭。模型请求可能产生费用。
3. 历史默认保留，与 CLI 共用，不能同时占用同一工作区。

#### 如何在 Mica 里检查模型？

在「Claude 编码」页的「模型检查」。0.4.0 不含此功能，请先更新到 0.4.2。

1. 选择本机 Console，或填写可信的 Base URL 和 API Key。无需启动服务、配对桌面或选择项目。服务运行时也可以检查，此时使用已启动的配置。
2. 点「读取模型列表」查看模型 ID、数量和耗时。此操作不发送推理消息。API Key 模式读取 `GET /v1/models`，最多显示 100 个模型；Console 模式显示 SDK 的目录。读取成功并不代表账户有权调用所有模型。
3. 选中一个模型，点「测试模型」并核对名称。点「确认发送」才会发出简短的测试消息，**可能产生 API 费用**。Esc 或「取消」不发送。测试不发送项目和历史对话，不会更改桌面当前选择的模型。

检查失败时，先看卡片上的说明。目录返回 HTTP 401 或 403 时核对凭据和权限；404 时检查 Base URL 是否多写了 `/v1`，以及服务是否提供模型目录；429 时检查限流和额度。更换凭据或地址后需重新读取。

#### 已配对，在哪里看模型？

在 cladue 消息框右下角或「设置 → 模型」查看。使用旧版 **0.4.0** 且在 Mica 指定了 Git 项目目录时，先在消息框下方选择工作文件夹，网关才会读取模型。若显示「无法读取模型列表」，请检查 Mica 的登录状态或 API Key 和 Base URL，再点「刷新模型列表」。Base URL 不需要附加 `/v1/models`。

#### 已登录 Claude，为什么还要密钥？

- 本机模式使用通过校验的 Claude Code 的 `auth status --json` 检测默认位置 `~/.config/anthropic` 的 Console 档案。已安装 Claude Code 的用户可运行 `claude auth login --console`；已安装 Anthropic CLI 也可用 `ant auth login` 创建开发者档案。完成后在「Claude 编码」页点「重新检测」。检测只表明本机有登录记录，不验证网络、额度或模型权限。Console 按 API 用量计费。[官方认证说明](https://code.claude.com/docs/en/authentication)
- Claude.ai 订阅与 Console 开发者登录不同。只检测到普通 Claude Code 登录时，网关会提示切换，不会提取订阅凭据。官方 CLI 与 SDK 负责认证，网关只接收状态、保留隔离工作区，模型列表由 SDK 提供；本机模式不允许自定义模型地址。[Claude Code 凭据使用限制](https://code.claude.com/docs/en/legal-and-compliance)
- API Key 模式在密钥上方预填官方 Base URL `https://api.anthropic.com`，无需加 `/v1`。只填写可信的 HTTPS 地址或本机 HTTP 地址，不得包含账号、密码、查询参数或片段。点「恢复官方地址」即可还原。**密钥会发给该地址**，改地址会清空密钥。密钥仅在 Mica 内输入，不写入网关配置。运行中登录失效不会自动换用其他凭据。

#### 在桌面配置 Base URL

安装 Mica 后，在本机配对页或「设置 → 工作区」展开「配置 API 地址」，只填公开地址，再点「在 Mica 中确认」。浏览器询问时允许打开 Mica。如果浏览器未打开应用，可在 Mica「Claude 编码」页的「API Key」里手动填写。

`aiao-mica://configure` 链接只传递 `base`，不传密钥或配对信息。任何来源都可能打开此类链接，请在 Mica 核对完整地址再点「使用此地址」或「忽略」。服务运行时需先停止；确认后仍需重新输入密钥再启用。

### 已授权局域网目标

在目标机器的交互终端设置下列环境变量，再运行 `node apps/gateway/operator-cli.mjs`。默认启动方式仍使用回环 HTTP。

| 环境变量                    | 内容                                                                     |
| --------------------------- | ------------------------------------------------------------------------ |
| `AIAO_DESKTOP_ORIGIN`       | 打开桌面的精确 HTTPS 来源                                                |
| `AIAO_GATEWAY_PAIRING_CODE` | 编码网关的固定配对码，也可通过私有 `.env` 配置                           |
| `AIAO_GATEWAY_BIND`         | 目标网卡上的私有 IPv4 地址                                               |
| `AIAO_GATEWAY_PORT`         | 目标监听端口，默认 `8443`                                                |
| `AIAO_GATEWAY_CERT`         | PEM 证书链文件路径。叶证书的 IP SAN 包含所选地址，桌面浏览器信任签发机构 |
| `AIAO_GATEWAY_KEY`          | 对应的 PEM 私钥文件路径                                                  |

启动后，在 cladue 点「管理远程目标」，进入「设置 → 远程目标」，登记终端显示的 HTTPS 地址并授权编码能力。回到 cladue 选择目标并输入配对码。已连接时，可从输入区下方的环境名称打开「切换运行环境」。所选网关认证并报告就绪后，cladue 才切换并开始新任务。配对被拒或取消时，可回到原会话继续编辑草稿。切换成功时，原编码连接的回显票据和宿主页连接会终止。输入 `revoke` 可撤销当前连接。需要恢复历史时，按上节配置目标机器的历史目录。

### 远程终端

有两种，共用 `/chat` 上的 `shell_*` 消息和桌面的「终端」。两种都同时只开一个，断线 30 秒内能接回。

| 谁提供                  | 终端是什么           | 隔离                                        | `ready` 里的标记      |
| ----------------------- | -------------------- | ------------------------------------------- | --------------------- |
| 图形版 Mica             | 那台 Mac 自己的终端  | 本人选：共享的文件夹用 macOS 沙盒，或不隔离 | `hostShell: true`     |
| 命令行版，配置了 Docker | Linux 容器里的 shell | Docker，禁止外网和宿主挂载                  | `isolatedShell: true` |

#### Mica 的终端

[ADESK-US-229](../../requirements/stories/application/ADESK-US-229-mica-terminal.md) 的网关侧（[D-40](../../requirements/decisions.md#d-40mica-的远程终端就是那台-mac-的终端)）。

- **终端程序**：`native/shell/main.c` 编成 `Mica.app/Contents/MacOS/mica-shell`，由 `MICA_SHELL_PATH` 告诉网关。没有这个变量时，网关不声明能力。用法是 `mica-shell 行 列 程序 [参数…]`：标准输入输出是终端的原始字节，描述符 3 收 `行 列\n` 改大小，它一关，终端里的所有进程先收到 HUP 再收到 KILL。网关崩溃时管道也会关。另有 `mount 映像 文件夹` 和 `unmount 文件夹`，用来建立和丢掉临时主目录的卷。
- **授权**：`src/core/shell-share.mjs` 是唯一的授权点。开关和范围存在 `mica.json`，只有 Mica 与服务之间的 `terminal_change` 能改，配对连接上没有对应的命令。文件夹用 `src/folders.mts` 核对过的整份名单，打开终端前再核对一次真实位置。对不上的带 `unusable`：不放行，但原来的位置仍然不能写。不能把它从名单里去掉，否则里层只读的就只剩外层的可读写；只改大小写也会对不上。
- **收窄**：沙盒启动后改不了，所以新的授权在任何一个位置给得比旧的少时就结束终端，`shell_closed` 带 `stopped: true`。放宽不影响正在用的。收回权限的改动先生效再写设置（`native.mts` 的 `revoke`），写不下来也已经收回；放开权限的写下来了才生效。服务没有启动时没有什么要收回，一律写下来才算。
- **没有开启时**：仍然声明 `hostShell`，打开时回 `disabled`，桌面才能告诉用户去 Mica 里开启。`shell_started` 带 `scope`，桌面照它写能用到什么范围。
- **沙盒**：`src/core/shell-sandbox.mjs` 生成规则，默认拒绝。系统服务是逐个放行的名单：多放一个就可能让沙盒外面的程序代为执行，增加前先在下面的验收脚本里补一条该拦住的。密钥文件的名单与共享文件夹同一份，在 `shared-names.mjs`。要拒绝的名字用 `regex()`，按磁盘认名字的规则核对；例外用 `exactly()`，一字不差才放行。沙盒的正则和 JavaScript 的不完全一样，写明操作的规则又总是先于带 `*` 的，单测过了不等于拦得住，改完要跑下面的真机验收。外接磁盘认名字的规则和内置磁盘不同，别只按 APFS 推断。
- **Git 的规则**：移动整个文件夹时，沙盒只看它自己的名字，所以凡是里面有 `HEAD` 的文件夹都不能移走，子模块和工作树的位置也不能有文件夹移进来；克隆整个文件夹一律不行，`cp -c` 会改为逐个文件克隆。临时主目录也套用这些规则，因为共享文件夹里的链接能把本人带过去。改这些规则时，先在验收脚本里补一条该拦住的，再确认提交、变基、整理、子模块和工作树照常。
- **临时主目录单独占一个卷**：移动整个文件夹时，沙盒只看最上面一层的名字，看不到里面的 `.git` 或 `.env`。跨卷不能这样移动，只能逐个复制，每个文件就都要过规则。卷用 `hdiutil` 建，关闭终端时整卷丢掉，里面有只读或锁住的文件也清得掉。网关被强行结束时会留下，下次启动按名字里的进程号清掉，只清本人的真实文件夹，里面还要只有卷和映像。映像只涨不缩，删掉的文件要到关闭终端才还空间。macOS 27.2 已提示 `hdiutil` 不推荐，改用 `diskutil image`；Mica 支持的最低版本 13.5 上有没有这个命令还没有核对，所以先不换。
- **临时主目录的位置**：宿主不把 `TMPDIR` 传给服务，临时主目录在 `/tmp` 下面。本人的临时目录路径长，再加上主目录就接近套接字路径 104 字节的上限，命令在里面建不了套接字。
- **结束脱离终端的进程**：只限共享的文件夹时，每次打开的沙盒都放行一个只用这一次的服务名，`mica-shell` 用 `sandbox_check` 找出能用它的进程。沙盒跟着进程走，`setsid` 也脱不掉。整台 Mac 没有沙盒，只能结束会话里的。
- **开发工具**：`/usr/bin/git` 和 `cc` 是转接程序，要往系统临时目录写缓存，在沙盒里会卡住，所以 `PATH` 直接用它们转接到的目录。
- **旧版桌面**：只认 `isolatedShell`，连上新版 Mica 会说没有终端。先发布网页桌面，再发布 Mica。

```bash
pnpm nx run aiao-desktop:gateway-mac-terminal-sandbox-verify # 真的沙盒和伪终端：该能用的和该拦住的逐条试，再在四种格式的临时磁盘映像上试一遍，约一分钟
pnpm nx run aiao-desktop:gateway-mac-terminal-verify         # 正式桌面 + 真的 Mica 服务和终端程序，走完两种范围
```

两项都只在 macOS 上跑，不进 CI。单测用 `test/support/shell-helper.mjs` 代替终端程序，证明不了沙盒拦得住；改了沙盒规则或终端程序，要重跑这两项。

#### 命令行版的 Docker 终端

在目标机器设置 `AIAO_SHELL_DOCKER_SOCKET` 为本机 Docker Unix 套接字的绝对路径，并将 `AIAO_SHELL_IMAGE_ID` 设为已安装的 Linux 镜像完整 `sha256:` ID。镜像需要提供 `/bin/sh`，且不能声明数据卷。只使用远程终端时可以省略模型凭据。需要编码与终端共用网关时，同时配置模型凭据和固定配对码。

在「设置 → 远程目标」登记网关来源并授权终端能力。本机回环来源为 `http://127.0.0.1:<终端显示的网关端口>`，局域网使用目标机器显示的 HTTPS 地址。打开桌面 Terminal 的「远程 Shell…」，选择目标并输入配对码。仅启用终端且未配置固定码时，使用网关显示的一次性配对码。同一桌面已配对到该网关时，可直接开启相应通道。

终端运行在隔离 Linux 容器的临时 `/work` 中。Docker 禁止外网、宿主挂载和根卷写入，并限制内存和进程数量。显式关闭、撤销或网关进程退出时，独立进程回收本次创建的容器。同一次配对意外断线后，可在 30 秒内用「重连」补收最多 64 KiB、128 帧的输出。网关重启后重新配对即可开启会话。

运行 `pnpm nx run aiao-desktop:gateway-shell-browser-test` 验证正式构建。提供上述 Docker 变量后，该命令同时检验真实 PTY、尺寸、中断和本机时延，并通过 `docker` CLI 核对旧容器在网关重启时已经回收。`pnpm nx run aiao-desktop:gateway-shell-verify` 可直接检验网关与 Docker。

### 远程窗口

[ADESK-US-220](../../requirements/stories/application/ADESK-US-220-remote-window.md) 阶段 A、B 的网关侧（[D-36](../../requirements/decisions.md)）。只有图形版 Mica 提供，命令行版不开这项能力。

- **采集程序**：`native/screen/*.swift` 编成 `Mica.app/Contents/MacOS/mica-screen`，由 `MICA_SCREEN_PATH` 告诉网关。没有这个变量时，网关不声明能力。它用 ScreenCaptureKit 采单个窗口，窗口弹出菜单时另起一路把两者一起采下来；同时看几个窗口时每个窗口一路。VideoToolbox 编 H.264，经标准输入输出与 `src/core/screen-host.mjs` 往来。
- **配对码与设置**：Mica 用固定配对码（[D-38](../../requirements/decisions.md#d-38mica-的配对码长期有效桌面记住本机配对)），和应用名单、界面语言等一起由 `src/settings.mts` 存在 `~/.aiao-gateway/mica.json`。测试直接运行 `native.mjs` 时可用 `AIAO_GATEWAY_STATE_DIR` 换目录，安装版不读这个变量。`/pair` 的响应带 `reusable: true` 时桌面才记住配对码；桌面每 8 秒的 `GET /session` 顺带续期。
- **应用列表**：`native/screen/Apps.swift` 找已安装的应用、取图标、启动应用。配对连接上只有 `screen_icon` 和 `screen_launch` 两个请求，都只认名单里的应用；启动还要求开启为可操作。
- **不出现在程序坞**：采集程序在 Mica.app 里，系统会把它当成 Mica 的第二个进程。`main.swift` 一启动就把激活方式设为 `.prohibited`，不能去掉。
- **授权**：`src/core/screen-share.mjs` 是唯一的授权点，开启状态只在内存里。开启、选应用和关闭只走 Mica 与网关之间的管道，配对连接上没有对应的命令。开启后没有时限（2026-12-31 起），撤销配对或停止服务会关闭。0.7.0 及更早的 Mica 有时限，状态里带 `expiresAt`；桌面两种都认得。旧版桌面收到不带 `expiresAt` 的状态会断开，所以不要先于网页桌面发布没有时限的 Mica。
- **屏幕录制授权**：采集进程一直沿用启动那一刻的授权结果，所以每次检查都另起一个进程，授权变化后下一次请求会换一个采集进程。检查只有退出码 1 算没有授权，其他失败都报「不可用」。
- **旧版留下的授权**：系统按签名记授权，临时签名每次打包都变。更新后旧记录还在，设置里的开关也开着，但对不上新版，关掉再打开也不会改（系统日志里是 `Failed to match existing code requirement`）。所以 `request` 和 `request-input` 在没有授权时先用 `tccutil reset` 清掉 Mica 自己的那一条，再请系统授权。不在应用包里运行时没有应用标识，不清，免得动到终端的授权。
- **协议**：`src/core/screen-socket.mjs`。配对连接 `/chat` 上只能看状态、列窗口、换一次性票据；画面走独立的 `/screen`，除「已画完」「需要关键帧」和可操作时的输入和改窗口大小、最小化、还原、关闭外，任何消息都会断开。只看时发来操作同样断开。窗口的样子、取景、输入光标和新开的窗口，只发给接入时带 `shapes: true` 的桌面，旧版桌面收到不认识的消息会断开。
- **输入**：`src/core/screen-input.mjs` 核对每一条，并把浏览器的键位和鼠标键换成 macOS 的编号；`native/screen/Input.swift` 用 `CGEvent.postToPid` 只投递给目标应用，不移动指针，不切换前台应用。应用在后台时会丢掉第一次点击，也不认菜单快捷键，所以动手前先发「应用已激活」事件，停止后还原。点击带着画面的帧号，按那一帧的取景换算位置。改这一段要重跑下面的 `gateway-window-control-verify`，替身测不出来。
- **窗口本身**：`native/screen/Control.swift` 用公开的辅助功能接口改大小、最小化、还原和关闭，并读窗口按钮的位置。改大小期间，采集缓冲区先放大到整块屏幕，窗口每变一次不必重建采集，约两三帧就能看到；停下一秒后再收回来。桌面同一时间只有一次改大小在路上，以远程窗口实际用的大小为准。
- **新开的窗口**：正在操作目标窗口时，同一应用冒出来的窗口有关闭按钮才算独立的窗口，告诉桌面另开一个；没有的算附着的面板，并进画面。macOS 27 会替后台应用单独画一个 66×20 的窗口按钮小窗，要排除。
- **菜单的形状**：菜单窗口四周常有一圈透明的边（macOS 27 约 75 点）。打开时取一张带透明通道的图，量出看得见的部分和圆角，桌面只画这一块。
- **输入光标**：`native/screen/Caret.swift` 比较相邻两份画面，只有一条细竖线在变时就是光标。微信没有辅助功能树，只能这样认。
- **辅助功能授权**：没有它，系统会丢掉全部输入。和屏幕录制一样另起进程检查，授权后换一个采集进程。
- **积压**：采集端最多允许 6 帧没画完，超过就在编码之前跳过旧画面。桌面要求重来时，等已送出的画面全部离开本机才执行，期间重复的要求只算一次。
- **编码失败**：丢掉的一帧每 0.1 秒重试，窗口静止时也一样。半秒编不出画面就换一个编码器，3 秒仍编不出就结束并说明原因。
- **补清晰**：画面停下 0.12 秒后重编最后一份，补两次；两次都被码控丢掉时，在 0.6 秒和 1.8 秒再各试一次，之后不再试。码控丢过补清晰的帧以后，会接着丢掉约一半的画面，直到下一个关键帧，所以丢了就让下一帧从关键帧开始。
- **签名**：安装包现在用临时签名，更新后要重新授权屏幕录制和辅助功能。测试阶段就用临时签名发布，Apple 开发者证书签名与公证等正式产品 1.0 再定（[D-36](../../requirements/decisions.md#d-36远程窗口的范围与授权边界)）。

```bash
pnpm nx run aiao-desktop:gateway-window-browser-test  # 正式桌面构建 + 替身采集端，gateway-browser-test 已包含
pnpm nx run aiao-desktop:gateway-window-webkit-test   # 同一份用例换成 WebKit（Mac 安装版同类的引擎），不进 CI
pnpm nx run aiao-desktop:gateway-window-verify        # 真机验收：真实采集、测试窗口与本机 Chrome，不进 CI
pnpm nx run aiao-desktop:gateway-window-control-verify # 真机验收：真实鼠标、键盘、菜单与断开，不进 CI
pnpm nx run aiao-desktop:gateway-window-faults-verify # 真机验收：编码器丢帧或出错、反复翻页再停下，不进 CI
```

三项真机验收都要求运行它的终端有 macOS「屏幕录制」授权，`control` 还要「辅助功能」授权。终端没有授权时，`control` 可以用 `MICA_SCREEN_PATH` 指向已获授权的采集程序。过程中会弹出测试窗口，第一项还会打开一个 Chrome 窗口；另两项的 Chrome 不显示界面。截图与数字写到命令行给出的目录，默认是系统临时目录下的 `aiao-remote-window`（`control` 是 `aiao-remote-window-control`）。`faults` 把 `native/screen/verify/Faults.swift` 编译进采集程序的临时副本，安装包里没有它。副本会滤掉系统重送的相同画面，否则它们一直在替编码器补救，看不出画面有没有变糊。

### 共享文件夹

[ADESK-US-223](../../requirements/stories/application/ADESK-US-223-remote-folder-sharing-and-sync.md) 的网关侧（[D-37](../../requirements/decisions.md#d-37远程文件夹与远程应用是核心功能)）。启动方式、接口和错误见[接口说明](SHARED-FOLDERS.md)。桌面一侧在 Finder「网络」里（[ADESK-US-219](../../requirements/stories/application/ADESK-US-219-remote-files.md)），浏览器用例用 `pnpm nx run aiao-desktop:gateway-folders-browser-test` 单独跑。

- Mica 的共享页由 `src/folders.mts` 管：每次启动、窗口回到前面和有问题时重新核对每个文件夹，能用的才交给网关。清单存在 `mica.json`，只有本机界面能改。macOS 询问授权没有时限，所以核对最多等 5 秒，先显示「正在检查」，有结果再更新。
- `shared-folders.mjs` 管共享清单，`shared-files.mjs` 核对范围、权限和版本并读写磁盘，`shared-http.mjs` 只管请求格式，`shared-watch.mjs` 发变化通知。
- `shared-dav.mjs` 是给访达用的 WebDAV 入口（[ADESK-US-228](../../requirements/stories/application/ADESK-US-228-webdav-mount.md)），只翻译协议，范围和权限仍由前两个文件核对。收发文件内容的部分在 `shared-transfer.mjs`，两个入口共用。它要求没有网页来源，并拒绝浏览器发出的请求，所以测试要用 `http.request`，不能用 `fetch`。
- 原来的「远程文件」协议（`files_` 开头的帧和 `AIAO_FILES_ROOTS`）已移除。
- 共享清单只能由本机的人改，网络侧没有对应的接口。移除或改成只读时，`set()` 会让正在进行的读写立刻中止。
- **共享套着共享**：能不能改以最里面的为准，只由 `shared-folders.mjs` 的 `permissions()` 判断，HTTP、WebDAV 和 Git 都用它。新加会写磁盘的操作，动手前要过 `shared-files.mjs` 的 `assertChange()`，传内容这类耗时的，换上去之前再过一次。比较的是真实路径：已有的部分由系统还原成磁盘上的写法，不要自己转；现在不存在的部分没有写法可还原，由 `placeOf()` 不分大小写和 Unicode 写法地比较。区分大小写的磁盘上，只读的文件夹不在原处时，只差大小写的另一个名字也会被拦。`folders.mts` 把现在用不了的文件夹放在 `set()` 的第二个参数里：不给桌面看，但原来的位置仍按它自己的权限。
- **比较名字**：凭据文件、临时文件和不在原处的文件夹，都用 `shared-names.mjs` 的 `folded()` 按磁盘认名字的规则比较，不要直接比字符串或只转小写。规则合并了 macOS 能用的几种磁盘，宁可多认；外接磁盘认名字的规则和内置磁盘不同，改规则要在几种格式的临时磁盘映像上核对。`.env.example` 这类例外只认原名，不按放宽后的结果放行。清理残件例外，要和完整的名字一字不差才删。
- Git 自己改文件，所以先算出它会动到哪些位置（`shared-git.mjs` 的 `assertOutside()`）。除了有差别的文件，还要算上四种：文件夹空了会被一层层删掉，缺的上级文件夹会一起建出来，子模块会建出空文件夹，被文件占位的文件夹会整个换掉。检出范围改过还没套用时，没有差别的文件也会增删，算不出来，所以直接拒绝。
- 认的是位置，不是文件本身：本人事先给里层只读的文件做了硬链接、放在外层时，内容不会经外层被改，权限位可能会。
- 网关被强行结束时可能留下 `.aiao-part-` 开头的临时文件。接口里看不到它们，之后列出同一个文件夹时，超过 2 分钟没动过的会被清掉。

```bash
pnpm nx run aiao-desktop:gateway-folders-browser-test       # 正式桌面构建 + 真实网关，gateway-browser-test 已包含
node scripts/gateway-browser/shared-folders.verify.mjs          # 接口：1 GiB 传输、100,000 个文件的目录，不进 CI
node scripts/gateway-browser/shared-folders.verify.mjs finder   # Finder 里打开同一棵目录树，不进 CI
node scripts/gateway-browser/shared-folders.verify.mjs browser  # 浏览器上传、下载 1 GiB 并量内存，约需 5 GB 磁盘，不进 CI
```

后两项先构建 web。

### Mica 的语言与版本号

界面文字的中文原文写在 `native/ui/` 里，英文在 `en.js`，`test/text.spec.mjs` 核对有没有漏。本人选的语言是 `mica.json` 里的 `language`（`system`、`zh`、`en`），由服务写入。界面在运行环境备好之前就要用它，那时服务还没起来，所以宿主的 `about` 动作自己读这一项，连同 `Cargo.toml` 里的版本号一起给界面。菜单栏的语言跟着界面：界面在 `prepare` 和 `language` 请求里带上 `english`。

### Mica 的局域网服务

`src/lan.mts` 列出这台 Mac 的私有地址，并在开启前逐项核对来源、地址、端口、证书和私钥。界面先发 `lan_check`，通过了才重启服务，填错时不打断正在用的连接。监听本身与命令行版共用 `core/tls-listener.mjs`。测试只用 `127.0.0.1`（服务接受它，界面的列表里没有），不会真的开到局域网上。

### Mica 的界面语言

界面文字直接写中文，`native/ui/text.js` 按系统语言换成 `en.js` 里对应的英文，网关和原生宿主返回的说明也在那里。带变量的句子用 `{0}` 占位。新增或改了中文却没有对应的英文时，`test/text.spec.mjs` 会失败。应用名和授权说明在 `native/src-tauri/lproj/`。

### 局域网延迟测量

在采样窗口前后各请求八次已授权的 `GET /session`。浏览器记录发出和收到响应的 Unix 毫秒值，从响应头 `Aiao-Gateway-Time` 读取网关时间。用「网关时间减浏览器收到时间」与「网关时间减浏览器发出时间」作为偏差区间，每侧再留 1 ms 取整量，分别取前、后各八次的区间交集。前后区间不相交时，这轮样本需要重采。取前后两个上界中较大的值，修正网关事件到浏览器显示的时延，连续采集 30 次，按第 29 个排序值核对 P95 门槛。保留每次校时与事件时间戳，由同一浏览器采集终点。

当前工作树浏览器用例包含这一流程。[本机样本](../../requirements/evidence/2026-12-02/overlay-clock-calibration.json)

### 离线回归

`pnpm nx run aiao-desktop:gateway-browser-test` 对默认的正式桌面构建运行 Chromium 回归，涵盖远程文件夹、Git、远程窗口和远程终端。编码的用例在 `gateway-coding-browser-test` 里，跑[带编码的构建](#恢复-claude-编码)，只使用回环模型夹具，不能替代真实模型与异机验收。

在仓库根运行 `pnpm nx run aiao-desktop:gateway-test`。该目标通过固定版本的 SDK 启动其自带的 Claude Code 子进程，不需要安装全局 `claude`。测试使用临时工作目录、独立配置、合成凭据和仅监听回环地址的模型夹具。它检查 SDK 发给模型的请求内容，而不只是对事件映射函数喂假数据。

### 驱动约定

- 工作目录和进程环境由网关操作者选定，不能接受浏览器传入的 `cwd`、环境变量或 SDK 选项。
- `text` 是增量；`complete.text` 是最终快照，不应再次追加。`complete.usage` 是本轮输入与输出 token 数，不是账单。
- 默认无工具。提供提问处理器时，声明 `AskUserQuestion`、`mcp__workspace__create_file` 和 `mcp__workspace__check_script`。每条 `tool_result` 对应一个 `tool_use` ID。提问处理器返回回答映射或 `null`；连接中断、异常、超时都不授权。
- 取消会终止本轮 SDK 进程。启用历史留存后，重启并重新配对可以继续已完成的会话。回复中途网关退出时，回放把已送达的部分文字标为中断；它不代表原模型进程仍在执行。跨机恢复仍待双机验收。

### 检查工作树配对

启动网关前，可将 `AIAO_OVERLAY_WORKTREE` 设为操作者选定的 Git 工作树绝对路径。在桌面的网络设置中登记网关，同时授权编码与工作树回显能力。连接后，在 cladue 窗口点击「检查仓库配对」，可查看 GitHub origin、检出分支、当前提交和匹配的本地工作树。切换分支后再次点击即可重新读取。

启用工作树后，配对连接也可以读取该仓库的未提交文件。`overlay_pull` 按 GitHub origin 与分支请求快照，`overlay_ack` 确认已保存的游标，下次 pull 携带已确认游标即可取得变动。`overlay_read` 携带路径、版本、偏移和长度，单次最多 64 KiB。读取时网关重新校验版本，文件已变会返回 `stale_version`。Git 状态读取恰逢提交时，网关丢弃跨版本的采样并重读一次；宿主页遇到 `stale_version` 时，从最后交付的游标重新拉取整批，不发布部分字节。如果下一次读取仍因文件变化而失效，等下次轮询，不把版本变化当成断线。工作树路径始终由操作者配置。当前捕获沿用网关的文件名允许规则，按路径段检查，跳过符号链接与硬链接。

匹配本地工作树后，可在 cladue 窗口手动刷新或勾选「实时更新」。窗口显示已入库的变更类型和 Git 哈希，支持预览 512 KiB 以内的文本。远端提交后，等待本地分支核对的行会显示提示。切换分支后重新检查配对。
