# 局域网验收套件（ADESK-US-210 / 213 / 214 / 215 / 219 跨机档）

本套件用于在两台真实设备上完成远程目标的局域网验收。A 机跑 Aiao Desktop（本仓库检出的构建），B 机是已授权的远程目标（跑网关）。所有延迟口径按各故事 AC 的「连续采样 30 次取 P95」执行，起算点与终点的定义以故事原文为准。

## 前置

- A、B 两机同一局域网，互通（`ping` 可达），B 机 IP 记为 `LAN_IP`。
- 两机都装 Node 26+ 与 git；B 机另装 Docker（US-215 终端验收需要，见 [网关配置](../../apps/gateway/DEVELOPMENT.md#远程终端)）。
- A 机检出本仓库并完成 `pnpm install`；B 机需要 `apps/gateway/`、`scripts/gateway-browser/` 和根 `package.json` 声明的依赖，保留仓库相对目录结构。

## 第 1 步：B 机启动网关

在 B 机检出目录的交互终端里运行一条命令。终端段另需先设置 `AIAO_SHELL_DOCKER_SOCKET` 和 `AIAO_SHELL_IMAGE_ID`。

```bash
LAN_IP=<B 机局域网 IPv4> node scripts/gateway-browser/lan-target.mjs
```

它依次准备好全新的合成 Git 工作树、含 IP SAN 的一次性自签证书（一天有效）和只监听 B 机回环的模型替身，再以 TLS 启动插桩网关，桌面来源固定为 `https://desktop.aiao.io`（A 机脚本让该来源返回本地构建）。不需要也不要提供真实模型凭据。终端里可用的操作：

| 输入     | 作用                                                                                         |
| -------- | -------------------------------------------------------------------------------------------- |
| 回车     | 签发一个配对码，只显示在这个终端                                                             |
| `stop`   | 只杀网关进程，与网关崩溃相同：它起的模型子进程留着，会把没说完的回复写完；会话历史保留       |
| `start`  | 在原地址、原证书、原历史目录上重启网关                                                       |
| `forget` | 网关停着时清空会话历史，重启后之前的会话都不能恢复；只在第 3 步的脚本提示时用                |
| `quit`   | 结束它起过的全部进程，包括崩溃后留下的模型子进程，再删除临时目录，连同私钥、工作树和合成历史 |

默认模式与 `--recovery` 只差模型替身；两种模式的会话历史都放在这个临时目录里，重启后仍在，`quit` 时删除。启动失败、关掉终端窗口与 `quit` 走同一套收尾。

端口默认 4499（网关）和 4601（时间戳），可用 `LAN_GATEWAY_PORT`、`LAN_TS_PORT` 改。把打印路径指向的公开证书复制到 A 机，在 A 机设置 `LAN_CERT` 为副本的绝对路径；私钥只留在 B 机。

配对码每次签发后 60 秒有效，只能用一次；第 2 步用过的码不能给第 4 步。仅在隔离验收网段临时开放 4499 和 4601 给 A 机，完成后关闭插桩。时间戳服务随网关绑定指定接口，`/edit` 只用于合成 Git 工作树，不得把插桩服务用于生产。终端验收须同时提供 Docker 套接字与已安装镜像的完整 ID。

## 第 2 步：A 机登记目标并配对

1. 打开受验的 HTTPS 桌面，进入 Settings → Remote targets → Add target。地址栏的来源必须是第 1 步固定的 `https://desktop.aiao.io`，`pnpm nx serve` 默认的本地 HTTP 来源不是可用替代。只使用按本套件限制作用域的可信测试证书，不关闭系统证书验证。
2. 名称任意、系统环境选 B 机系统、网关地址填 `https://LAN_IP:4499`，按本次范围勾选 Coding、工作区回显、Terminal 和 Files。
3. 勾选授权声明后点击 Register target。授权 Coding 的目标在该行点 Pair…，输入一次性配对码并点 Connect，确认行显示 Connected 和会话 ID。只授权 Files 或 Terminal 时，在 Remote Files 或 Terminal 内选择该目标并配对。

## 第 3 步：US-210 AC#3 / AC#4（连接、断开、重连、未授权）

连接、断开、重连与会话恢复由同一个脚本逐步验收。B 机改用恢复模式启动第 1 步的命令（`lan-target.mjs --recovery`），A 机完成正式构建后，在交互终端里运行：

```bash
LAN_GATEWAY_URL="https://$LAN_IP:4499" LAN_CERT="$LAN_CERT" \
  node scripts/gateway-browser/lan-recovery.mjs --receipt=<回执文件.json>
```

脚本在 A 机操作桌面，需要 B 机动作时提示操作者去 B 机终端回车取码、输入 `stop`、`start` 或 `forget`；配对码由人抄写，不经网络取。脚本自己登记、授权和删除目标，不用先做第 2 步。它依次核对：

| 步骤           | 通过条件                                                                     |
| -------------- | ---------------------------------------------------------------------------- |
| 没有登记目标   | 会话里没有可选的远程目标，也没有发送入口                                     |
| 没勾授权声明   | 不能登记                                                                     |
| 只授权了 Files | 目标行没有配对入口，会话里也选不到它；到这一步为止桌面没有向网关发过任何请求 |
| 错误配对码     | 显示配对被拒绝，目标行没有连接 ID                                            |
| 新配对码       | 连接成功，会话标出登记目标的名字与地址                                       |
| 主动断开       | 目标行与会话都变为未连接；用新码可以再连上                                   |
| 网关停掉       | 会话与目标行都变为未连接；重连显示明确的失败原因                             |
| 网关重启       | 旧配对码被拒绝，新码可以恢复，目标身份不变                                   |
| 删除目标       | 在恢复步骤之后做：删除已连接的目标后连接断开，会话里不再有它，也没有发送入口 |

### 在途编码会话恢复（US-213 AC#11 / #12）

同一次运行里，脚本在断线前发送两条固定提示：第一条取得完整回复，点「Continue this conversation」后在同一会话发送第二条，模型替身送达正文但不结束。不点继续就是另开会话。延迟采样里的 `Connected` 或自动重试不能当作会话恢复的证据。

| 步骤                             | 通过条件                                                              |
| -------------------------------- | --------------------------------------------------------------------- |
| 一轮完成、同一会话另一轮停在半路 | 两轮正文都可见，第二轮仍在进行中                                      |
| 会话回放                         | 两轮各出现一次、保留原文，分别标为 `Completed` 与 `Reply interrupted` |
| 继续同一会话                     | 取得完整回复；重新打开后三轮都在同一会话里，没有多余的回复            |
| 断线后才说完的一轮               | 网关停掉后模型才送完后一半；重连后全文只出现一次，标为 `Completed`    |
| 会话记录已经没了                 | 网关停着时 `forget`；重连后写明找不到中断的会话，能发起并完成新会话   |

回执记录每一步的结果、时间与 A 机环境，旁边留断线前、断线中、重连、续聊、补齐、不可恢复六张截图。判定方法：

- `scope` 由网关地址判定：地址属于本机时是 `same-machine`，`accepts` 为空，不能用来关闭故事；只有 `two-devices` 且全部步骤通过才列出验收条款。
- `criteria` 按条款写出哪些步骤测到了、哪些没有。
- `failure` 写出失败的步骤与原因；失败发生在步骤之外（如登记目标、重启网关）时 `step` 为空，`after` 是它前面通过的那一步。只要页面已经打开就另留一张 `failed` 截图。用过的配对码不写进回执。
- `limits` 是脚本测不到的情形：断线都由结束网关进程造成，网关仍在运行、只有网络中断的情形没有测；真实浏览器的本地网络授权提示也没有测。关闭故事前由人判断要不要另外取证。

B 机的设备型号、系统版本与检出提交由操作者补进归档。

改脚本后先在本机演练，全程自动：

```bash
node scripts/gateway-browser/lan-recovery.mjs --loopback
```

2026-12-25 在同一台 Mac 的回环上演练，14 步全部通过，[回执](../evidence/2026-12-25/lan-recovery-loopback.json)的 `scope` 为 `same-machine`。US-210、US-213 的跨机条款仍待两台设备。

脚本的浏览器只钉住 B 机这张证书并关闭了本地网络访问检查，证明不了真实浏览器的一次性授权提示；这一项仍按第 2 步人工确认。

## 第 4 步：延迟采样（US-213 AC#14/16、US-215 AC#7、US-214 AC#12、US-219 AC#14 局域网档）

延迟口径的起算点都在 B 机（网关进程内的时间戳），第 1 步启动的插桩网关已带时间戳 SSE 端点与编辑驱动，沿用即可。text 和 permission 段需要确定的响应内容和样本数，由第 1 步的模型替身提供，不使用真实模型凭据。若 B 机还在恢复模式，先 `quit`，再不带 `--recovery` 重新启动。

在 A 机设置 `LAN_IP` 和 `LAN_CERT` 并完成正式构建。再在 B 机按回车签发新码，在 A 机终端输入后立即开始采样。

```bash
pnpm nx run aiao-desktop-web:build
(
  read -rs PAIR_CODE
  LAN_GATEWAY_URL="https://$LAN_IP:4499" LAN_TS_URL="http://$LAN_IP:4601" \
    LAN_PAIR_CODE="$PAIR_CODE" LAN_CERT="$LAN_CERT" \
    pnpm nx run aiao-desktop:gateway-lan-latency --excludeTaskDependencies
)
```

脚本分五段采样，全部满足才算通过（`--skip` 可跳过已另行取证的段）：

| 段         | 覆盖         | 口径                                                                       | 阈值           |
| ---------- | ------------ | -------------------------------------------------------------------------- | -------------- |
| text       | US-213 AC#14 | 网关收到 SDK 增量（B 机通道时间戳，经 `/session` 校时折算）→ A 机 DOM 更新 | P95 ≤ 300ms    |
| permission | US-213 AC#16 | 网关 `canUseTool` 触发 → 确认卡可见                                        | P95 ≤ 300ms    |
| terminal   | US-215 AC#7  | 网关收到按键/命令输出 → xterm `Terminal.onRender`；按键与输出分别判定      | 各 P95 ≤ 300ms |
| overlay    | US-214 AC#12 | 远程端捕获（B 机心跳轮询）→ A 机 RxDB 行可见                               | P95 ≤ 1s       |
| files      | US-219 AC#14 | 网关发出远程文件确认卡 → 卡上「Allow」完全可见（拒绝，不在 B 机留副本）    | P95 ≤ 300ms    |

脚本打印每段完整样本、P95、跳过的段、前后校时原始值和采用的偏差上界；把输出整段贴回 [ADESK-US-2xx-evidence.md](./) 对应位置。P95 用未四舍五入的值判定，每项必须正好 30 个有效样本；终端与 overlay 还核对两端探针标识。一旦中断、无法配对样本或前后校时区间没有交集，本轮不算通过；把异常记录单列，再重新采集完整样本。

2026-12-04 本机冒烟：overlay 段按生产拓扑（桌面顶替 desktop.aiao.io、TLS 网关回环、SPKI 钉扎）跑通，30 次样本 P95 74.48 ms（阈值 1 s）。期间修掉两个脚本缺陷：`--skip` 只认等号形式导致跳过失效（现同时支持空格形式）；时间戳 SSE 订阅流从不关闭导致脚本无论成败都不退出（现于 finally 销毁流）。text/permission/terminal 三段的模型替身与 Docker PTY 依赖留待异机实测。

2026-12-05 已用同一台 Mac、回环 HTTPS、模型替身和真实 Docker PTY 执行四段全量演练。文本、文件许可、终端按键、终端输出、工作区行各有 30 个样本，P95 分别为 4.99、21.25、34.33、21.02、64.83 ms，均未超过对应阈值。终端等到实际 shell 提示符再开始，并等待阶段就绪标记；探针以当前面板的 xterm 渲染回调为准，不用 DOM 变化或下一帧代替。给终端输出起算点单独注入 400 ms 的偏移后，完整样本的输出 P95 为 419.88 ms，命令按预期退出 1。[前后校时、样本及正反例](../evidence/2026-12-05/lan-latency-loopback-onrender.json)。这是本机演练，**不是异机局域网验收**。

files 段的授权目录默认就是第 1 步的回显工作树（`edit.txt` 所在目录），也可在 B 机加 `AIAO_FILES_ROOTS` 另指；登记目标时脚本会勾选 Files。2026-12-14 本机回环演练（TLS 回环、无模型凭据与 Docker，B 机只开远程文件）取满 30 个样本，P95 30.74 ms，校时偏差上界 2 ms；同次修正了脚本的目标登记流程——它还按旧版设置面板找表单，在现行面板（远程目标独立分节、先点 Add target、目标行先点 Pair…）上 30 秒超时，四个旧分段共用这段流程，异机实测前已一并修好。[演练记录](../evidence/2026-12-14/remote-files-lan-loopback-rehearsal.json)。这同样**不是异机局域网验收**。

## 第 5 步：US-214 AC#9 / AC#10 跨机回显

跨机回显要求工作台（https 公共页）嵌入网关宿主页，浏览器有两道拦截（均已实测复现）：

1. **本地网络访问（LNA）**：Chrome 阻止公共站点访问本地/局域网地址，无头或拒绝授权时报 `ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS`。真实用户会看到一次性授权提示（「允许 vscode.aiao.io 访问本地网络设备」），点允许即放行；自动化等价于 Playwright 的 `context.grantPermissions(['local-network-access'], { origin: 'https://vscode.aiao.io' })`。
2. **混合内容 + COEP**：https 页面不能嵌非回环的 http iframe（混合内容，`ERR_BLOCKED_BY_RESPONSE`），且工作台带 `COEP: require-corp`，宿主页响应必须同时带 `Cross-Origin-Resource-Policy: cross-origin` 与 `Cross-Origin-Embedder-Policy: credentialless`（网关已内置这两个头）。

因此跨机验收时网关必须走 TLS（第 1 步已在 B 机生成含 `subjectAltName=IP:$LAN_IP` 的证书并以 TLS 启动），A 机对网关证书做一次性钉扎：

1. 沿用第 1 步的公钥证书副本及 `LAN_CERT`。
2. 在 A 机仓库根目录执行以下命令。脚本从证书计算 SPKI 指纹，以 `--ignore-certificate-errors-spki-list` 只钉住 B 机证书，不修改系统信任；测试浏览器单独关闭 LNA 检查，不能证明真实浏览器的一次性授权流程。工作台默认使用发布页 `https://vscode.aiao.io`；未发布所需代码时，先在 aiao-io/aiao-vscode 的检出里运行 `pnpm nx run aiao-vscode:build:production`，再加 `LAN_VSCODE_DIST="<aiao-vscode 检出的绝对路径>/apps/aiao-vscode/dist/browser"` 用本地构建替换该来源。先执行 `pnpm nx run aiao-desktop-web:build:production` 并准备上述工作台构建，再向 B 机获取有 60 秒时限的新配对码，避免构建期间过期。

   ```bash
   (
     read -rs PAIR_CODE
     LAN_GATEWAY_URL="https://$LAN_IP:4499" LAN_TS_URL="http://$LAN_IP:4601" \
       LAN_PAIR_CODE="$PAIR_CODE" LAN_CERT="$LAN_CERT" \
       pnpm nx run aiao-desktop:gateway-lan-echo --excludeTaskDependencies
   )
   ```

3. 判定：远程 `edit.txt` 的未提交改动出现在 Aiao Code 文件树与编辑器；超 512KiB 的文件不静默截断，在桌面行与工作台问题面板提示原因。

**生产待办**：正式版桌面（https 或 Tauri 自定义协议）访问局域网网关的宿主页受 LNA 授权与混合内容双重限制：需要网关 TLS + 桌面侧证书钉扎（或桌面代理转发）+ 用户一次性 LNA 授权。Tauri WebView 对 LNA 授权的默认行为需在实机确认。本套件只验收可行性，上线方案另立需求拍板。

## 单独取证：US-413 编辑器局域网延迟

第 4 步的 overlay 段止于桌面 RxDB 行可见，第 5 步的默认回显测试只验证文件树回显、编辑器内容与超限提示。两者都没有记录网关推送到编辑器内容一致的端到端耗时。不得把这些结果标为 US-413 局域网档通过。

US-413 需要在已经打开同一文件的情况下，逐次写入 30 个可唯一关联的版本，记录 B 机网关向宿主页发送该版本变更的时间戳、A 机编辑器显示该版本正文的时间戳，以及运行前后的校时样本。不能用写入时间、捕获时间、文件树断言或 Playwright 轮询返回时间代替。按故事保留全样本与中断记录，P95 不超过 500 ms 才通过。用第 5 步同一命令、同一套已构建产物，加 `-- --measure-editor` 执行，另取新配对码。输出 `lan-workbench-editor` JSON，必须有恰好 30 次对应的发送与实际正文变化；丢失、重复、校时异常或超标应保留失败记录，不能剔除后重新计算。此段仍需真实两机结果。

2026-12-05 的[隔离原型回环分段](../evidence/2026-12-05/aiao-code-lan-editor-phase-trace.json)已按上述端点收齐 30 个样本，两轮 P95 分别为 1125.28 ms、915.98 ms，均未通过。网关取按版本内容的 P95 为 194 ms；浏览器收到回执到编辑器显示的 P95 为 807.43 ms，还需排查工作区处理。另复现旧工作台在一次性票据续发时重建已认证连接（签发数从 1 变 2、宿主认证次数也从 1 变 2），使某次编辑只经全量快照到达、无法算增量样本。隔离修复通过定向单测、构建及新旧双产物正反例：同样续发一次，修复版仍是原连接，且编辑器可读回续发后写入的正文；修复后的独立回环收齐 30 次，P95 为 882.55 ms，仍高于 500 ms。探针和协议修复同步到实际工作树后，以两份正式产物再取满 30 次，P95 为 899.73 ms，门禁退出 1；宿主页及恢复检查、Aiao Code 真实构建文件往返通过。产物和协议源摘要前后一致。Web Git 读取合批后，以 `main-5RXSB3KH.js` 和同一 Aiao Code 产物再次取满 30 次，P95 为 522.52 ms，门禁仍退出 1。以上均为本机回环，不计两机结果。

2026-12-06 用相同桌面与网关，对工作台 HEAD 历史复用前后做 [A/B/B/A 各 30 次本机回环](../evidence/2026-12-06/aiao-code-editor-head-history-qualification.json)：旧版 P95 545.25 / 559.27 ms，候选 443.36 / 440.31 ms。候选仅在已显示的历史与同项目完整 HEAD 匹配时复用。两次候选过了 500 ms 本机门槛，真实两机仍按上文取证。

## 2026-12-20 本机复验

在同一台 Mac 的回环上用 `874b406` 正式网页 `main-FJUJDUWJ.js` 和本次修订的脚本执行步骤 4。五段均完成，终端按键、输出分开计算，六项各 30 次，校时偏差上界 5 ms。[前后校时和全样本](../evidence/2026-12-20/lan-latency-loopback.json)。回环无法证明异机网络、设备授权与断线恢复。

## 第 6 步：证据回填

把每步的输出（终端截图 + 脚本输出）放到 `requirements/evidence/<date>/`，在对应故事的验收标准行把 ⚠️ 改 ✅，并在 [verification-report.md](../verification-report.md) 记录设备信息（系统、架构、IP 段、版本 SHA）。
