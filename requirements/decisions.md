# Aiao Desktop 决策

## D-01：产品需求独立管理

Aiao Desktop 使用 `ADESK-US-*` / `ADESK-EPIC-*` 编号，在本目录独立统计和验收（前缀由用户于 2026-11-12 拍板）。`DESKTOP` 前缀属于另一个产品 Web Desktop，两者不共用。平台能力留在根 requirements，用 `capabilities` 引用；平台故事完成不代表本产品已接线或验收。结构门禁的校验逻辑在仓库共用的 `scripts/audit/app-requirements.mjs`，本产品只绑定自己的前缀。

## D-02：产品根目录与应用拆分

按[应用级需求与项目治理办法](application-governance.md)，Aiao Desktop 是多个 Nx 应用组成的一个产品，产品根放在仓库根的 `aiao-desktop/`，与 `aiao-model-design/` 同一布局。拆成两个应用：`apps/web`（Angular 桌面）与 `apps/e2e`（对正式构建跑的浏览器冒烟），两者共用前缀 `ADESK` 与本目录。组成由用户于 2026-11-12 拍板，三个选项是「web + e2e」「再并入 Web Desktop」「只放 web」。旧版 Web Desktop 当时作为独立产品保留，现已退役。[历史规格](../specs/001-web-desktop-product/spec.md)

2026-12-14 本产品从 aiao-io/rxdb 拆为独立仓库，产品根即仓库根，`aiao-desktop/` 这一层不再存在，其余约定不变。

产品根保留 `aiao-desktop` 这个 Nx 项目名，承载需求门禁、安全门禁与聚合验证 `verify`；子项目名加后缀（`aiao-desktop-web`、`aiao-desktop-e2e`）。e2e 只通过 web 的构建产物验证行为，不 import web 的源码。眼下没有跨应用共用的代码，不建产品私有包；出现真实的共用需要时，按治理办法建 `@aiao-desktop/*` 私有包。

2026-12-24 注：Tauri 候选宿主与打包在 `apps/tauri`，背景见 [D-27](#d-27原生安装版使用-tauri)。

US-213 的 Node 网关归 `apps/gateway`，交互终端入口与安装版 CLI 共用 `apps/gateway/src/core/`。产品根的私有 manifest 声明 Node 专用依赖。跨应用浏览器回归放在 `scripts/gateway-browser/`，由产品根 Nx 目标验收；web、e2e 不导入网关模块。

## D-03：只有前端，敏感密钥不进产物

Maps 的内置 CARTO Basemaps key 随网页产物一起发布，用于浏览器直接请求底图。服务端密钥与发布凭据等敏感密钥不能进入前端产物。`aiao-desktop:audit-secrets` 扫描 web 的构建产物，命中敏感密钥形状时只报文件与类型，并使门禁失败。以后接入需要服务端密钥的服务，先立故事加服务端应用，密钥只放服务端。

## D-04：外网内容可缺失

Photos 的内置样片由桌面以同源 WebP 按需提供。Photos 的在线搜索结果和从维基共享资源添加的照片、地图瓦片与地名搜索、天气、Safari 的原站网页、网站图标、视频嵌入与维基百科内容、网页字体，都来自外网。Maps 打开时，浏览器使用随应用发布的 Basemaps key 直接向 CARTO 请求瓦片。它们加载失败时应用照常打开，页面不出现错误；冒烟拦截全部外网请求来守住这一点，只放过**外部来源**的资源加载失败的控制台信息：来源按消息的 `location` 或文字里的地址判定，桌面自己来源的加载失败（图标、字体、wasm、chunk 的 404）照常算页面错误；测试主动让某个同源资源失败时要先登记它的地址。Firefox 与 WebKit 里少数完全无法归属来源的消息（应用自己捕获后打印的 `NetworkError…`、`Load failed`）在 D-19 之下只是可选诊断，保留忽略；Chromium 里这类文字一律算错误。外网内容本身的显示效果不在当前验收范围内。

这些请求会让第三方看到用户的 IP；Safari 直接向目标网站请求网页，地名搜索会把搜索词发给对应的第三方。每个外网主机的用途、会发送的数据和触发方式（打开应用就请求，还是用户操作后才请求）登记在代码里的清单 [external-content.ts](../apps/web/src/app/shared/external-content.ts)，主机以它为准，这里不再另列一份。「桌面帮助」中的「外部内容」页由它渲染，web 单测会对账源码里出现的每个外网主机，新增主机必须先登记（[ADESK-US-007](stories/platform/ADESK-US-007-external-content-disclosure.md)）。清单里还登记了集成应用 Aiao Code 的线上页面（[D-10](#d-10应用分三类登记在同一张表里)），它加载失败时由自己的窗口显示原因与重试。

2026-11-16 按用户要求移除 Safari 阅读模式与 `r.jina.ai` 依赖。普通网址直接由 `credentialless iframe` 加载，使用独立临时会话。网页占满 Safari 内容区。桌面保留 COOP/COEP。站点自己的 X-Frame-Options / CSP 限制仍然有效，不从白名单或 iframe 的 load 事件推断是否加载成功。

2026-12-01 拍板移除 Google Fonts（首屏优化 P1-2 选项 A）：index.html 不再加载 fonts.googleapis.com / fonts.gstatic.com 的 preconnect 与样式表，字体栈落到系统字体；网页字体不再属于外网内容，[external-content.ts](../apps/web/src/app/shared/external-content.ts) 清单同步删去两条字体主机。

## D-05：终端依赖跨源隔离

终端用 `@vivari/core` 在页面里运行 Node、npm 与 Python，要求页面处于 `crossOriginIsolated`：托管 web 产物的服务必须返回 `Cross-Origin-Opener-Policy: same-origin` 与 `Cross-Origin-Embedder-Policy: require-corp`。开发服务器的 development 配置、`serve-static` 与冒烟里的静态服务器都带这两个响应头；production 配置的开发服务器不带。Vivari 的 worker 与运行时资源由构建从 `node_modules/@vivari/core/dist/assets` 复制到产物的 `assets/`。 npm/npx、pnpm、Yarn 与 Corepack 的延迟加载还依赖同源 `/vendor/*-pack.bin`；`aiao-desktop-web:prepare-vendor` 按 [固定清单](../scripts/vivari/tools.json)校验源发布包的 SHA-512 并生成资源，是构建与开发的前置任务。发布前校验资源版本与完整性，不能把 SPA 回退的 HTML 当作工具资源。 Python / pip、Ruff 与 `node:sqlite` / `bun:sqlite` 的资源按[运行时清单](../scripts/vivari/runtimes.json)同源托管，输出逐文件校验 SHA-256；TypeScript 7 使用固定 tsgo-wasm 发布包，按上游规则提取 Go 引擎。Python 锁文件保留完整 Pyodide 索引，常用库与传递依赖同源提供，其余索引包需要网络。所有资源按首次命令或 import 加载。Web 服务的预览路由尚未接入，资源齐全不等于全部 SDK 界面能力可用。同一份托管响应头还包含防嵌入的 `X-Frame-Options: SAMEORIGIN`（[D-16](#d-16发布到-cloudflare-pages一键发布命令)）：`serve-static`、冒烟里托管桌面的服务器与生产的 `_headers` 一致；开发服务器只带跨源隔离，因为 IDE 内置预览要用 iframe 打开 localhost；托管集成应用的夹具服务器也只带跨源隔离，因为桌面要嵌入它们。

## D-06：本地开发用固定端口与开发导航

本地开发统一用 `pnpm nx dev aiao-desktop` 启动，做法参考 aiao-media 的开发入口（2026-11-12 用户要求）。端口固定：Web 开发服务器 4410、正式构建预览 4411、开发导航 4412（2026-12-24 注：后来加入的 cladue 网关固定用 4413，登记在同一文件；它的端口被占用时只在导航页显示状态，其他开发入口仍可用），统一登记在 `scripts/dev/services.mjs`，与仓库里多数 Angular 应用的 4200、Web Desktop 与 aiao-media 的 4300 段、aiao-model-design 的 4400 段错开。端口被占用时直接失败，不自动换号，因为导航页上的链接依赖固定地址。

产品没有服务端（2026-12-24 注：这里指网页版；后来加入的 Node 网关见 [D-02](#d-02产品根目录与应用拆分)），开发导航由产品根的本地 Node 服务提供：只监听 `127.0.0.1`，只接受指向本机的 Host，不进入 web 的构建产物，页面里也不放任何密钥（[D-03](#d-03只有前端敏感密钥不进产物)）。正式构建预览不随代码热更新，不随 `nx dev` 启动，需要时单独运行。

## D-07：系统数据存在本地 SQLite

系统数据都存在浏览器本地的一个 RxDB 库里：磁盘的目录树与元数据、系统设置、桌面图标位置、最近使用，以及各内置应用的数据。技术栈是 `@aiao/rx` 加 `@aiao/rx-adapter-sqlite-wasm`，接法与 dev-rxdb-angular 相同：OPFS 可用时，库文件在专用 Worker 里以 OPFSCoopSyncVFS 落在 OPFS，否则用 IndexedDB——这只是库文件的后备：文件体（[D-08](#d-08文件体由-storage-插件放在-opfs)）与 Vivari 镜像（[D-09](#d-09终端按需复制磁盘)）仍放在 OPFS，没有 OPFS 的浏览器上整块磁盘是否可用没有验收（见[验收台账](verification-report.md#尚未证明)）。用户于 2026-11-12 拍板：用仓库自己的 RxDB 与现成插件管理全部数据，不另造存储；适配器在 sqlite-wasm 与 wa-sqlite 之间选了前者，因为它带 FTS5。

首次打开时写入内置内容，之后保留所有改动，这取代了 [ADESK-US-101](stories/desktop/ADESK-US-101-desktop-shell-baseline.md) 范围里的「不保存状态」。初始数据按数据域各写一次：每个域在一个事务里写入数据和 `seed:<domain>` 标记，要么完整写入，要么什么都没写。改了内置内容只影响新库与抹掉后的磁盘，已有的库不会被覆盖；`/Applications` 下的 `.app` 包元数据是例外，它由应用清单投影，清单升级时补齐，见 [D-17](#d-17应用清单是唯一真相源applications-是系统投影)。外网内容（地图、天气、网页）不进库（[D-04](#d-04外网内容可缺失)）。

正式网页从同源内置工作区包准备空的 OPFS 卷。包包含系统目录、各格式一份可打开的示例、应用清单投影和首屏使用的日历、股票与天气示例。跨标签页启动锁保护新代际的写入与提交。首次挂载记录实际复制时间。已有卷直接打开。包校验或写入失败时，空卷走按域初始化流程。安装版使用原生工作区。

首帧显示 HTML 内联苹果标志，Angular 启动壳随后显示登录页。桌面脚本、桌面样式、磁盘卷与 SQLite 在登录期间后台准备。用户发起登录后，启动壳显示准备状态，磁盘挂载结束后交接给桌面。首次工作区验收会同时延迟桌面样式、磁盘卷和 WASM。见[首次工作区验收](../apps/e2e/src/verify-initial-workspace.mjs)。

更新内置磁盘、首屏种子或 SQLite 结构后，运行 `pnpm nx run aiao-desktop-e2e:generate-initial-workspace`。该命令从正式构建的独立 Chromium 会话重新生成内容哈希包，检查文件体引用与 SQLite 完整性，并剔除会话、语言及生成过程的变更记录。

## D-08：文件体由 storage 插件放在 OPFS

磁盘的目录树是 `@aiao/rx-plugin-tree` 的邻接表实体 `DesktopFile`，记录父子关系、名字、种类、大小、MIME 与修改时间。文件体交给 `@aiao/rx-plugin-storage`，按随机名平铺在 OPFS 的 `aiao-desktop-files/blobs/` 下，所以改名与移动只改目录树，不搬文件体。用户于 2026-11-12 在「内容也存 SQLite」和「交给 storage 插件」之间选了后者。

内置二进制样例包括程序生成的 PNG 和 PDF、合成音频 MP3，以及可在 Preview 播放的 H.264 MP4 和 MOV。Finder 与终端显示的大小取自文件实际内容，初始日期是首次复制进卷的时间。磁盘工具的「抹掉」会清除文件行与文件体，再写入内置内容。

## D-09：终端按需复制磁盘

终端打开时才把磁盘复制进 Vivari（Vivari 自己的文件系统镜像也在 OPFS）。所有终端窗口与终端标签共用一台虚拟机（每个浏览器标签页各有自己的一台，见 [ADESK-US-105](stories/desktop/ADESK-US-105-multi-tab-sync.md)），最后一个终端标签关掉时先把改动写回库，再拆掉虚拟机。磁盘挂在虚拟机的根目录下，主目录是 `/Users/stevejobs`，与 Vivari 自己的 `/bin`、`/tmp` 等并列。

Vivari 1.3.0 的 fs-change 事件不报虚拟机里进程自己的写入，所以终端这边的改动靠扫描发现：终端输出停下 0.3 秒后扫描一次，另外每 3 秒扫描一次，发现的改动写回库。桌面这边的改动按路径推进虚拟机，并刷新扫描基线，不会被当成终端的改动再写回来。`node_modules` 不同步，与 Vivari 自己的持久化规则一致（用户于 2026-11-12 拍板）。

自带的 `sh` 打了最小补丁：展开 `~` 与 `$NAME`，`cd` 不带参数时回主目录，在主目录时提示符显示 `~`。另外补了 `touch`、`mv`、`cp`、`open` 四个命令，`open` 把文件交给桌面上对应的应用打开。补丁对不上新版 `@vivari/core` 时直接报错，单测对仓库里安装的版本做断言。

## D-10：应用分三类，登记在同一张表里

桌面里的应用分三类，登记在同一张登记表 `apps/registry.ts` 里（用户于 2026-11-13 提出：桌面除了自带的应用，还要以微前端方式集成其他 B/S 应用）：

| 类别     | `kind`    | 是什么                                    | 怎么运行                                                       |
| -------- | --------- | ----------------------------------------- | -------------------------------------------------------------- |
| 系统入口 | `system`  | 启动台、废纸篓                            | 不开窗口，由桌面直接处理                                       |
| 内置应用 | `builtin` | 随桌面构建的 Angular 组件                 | 在窗口里直接渲染，可以用桌面的服务与本地库（D-07）             |
| 集成应用 | `web`     | 独立开发、独立部署的 Web 应用（B/S 应用） | 经 Orbit 在窗口里的 iframe 中运行（D-11），只经 Orbit 协议往来 |

三类共用 id、名称、图标、窗口尺寸与单 / 多窗口这些字段，启动台、聚焦搜索、Dock 与菜单栏对它们一视同仁。登记表随桌面构建发布，是运营方批准的清单：集成应用只能指向登记过的入口，不能在运行时添加任意网址；2026-11-17 增加运营批准目录的安装、卸载、更新与回退，范围与完整性约束见 [D-22](#d-22运营批准目录与版本切换)。任意网址安装仍不支持。登记表在桌面页启动时校验，不合规直接报错，不跳过也不降级。

运行来源（`builtin-component` / `bundled-html` / `remote-web`）与安装来源（`preinstalled` 等）是另外两个维度，由 [D-17](#d-17应用清单是唯一真相源applications-是系统投影) 补充；本条的分类、登记表规则与校验仍然有效，对应关系见[术语表](README.md#术语)。

## D-11：集成应用经 Orbit 隔离运行

集成应用用仓库自己维护的 `@aiao/orbit`（2026-12-24 注：拆仓后源码在平台仓库 `aiao-io/aiao`，本仓库从 npm 安装）运行（第一版 Web Desktop 也用它，但两个产品各自接线）：预装应用共用桌面页的运行内核，允许来源从登记表推导；批准目录应用每个窗口独立创建运行内核，只放行该已安装版本的精确 HTTPS 来源；每个窗口一个实例，应用在独立的 iframe 文档里运行，桌面不代理也不改写应用的 DOM 与样式。

窗口与实例一一对应：打开即装载，应用显式报告就绪后才算打开成功；最小化动画结束后通知应用隐藏，还原前通知显示，iframe 始终不移动、不重载；关闭即销毁。失败（加载失败、超时、应用自报失败、整页导航）只影响所在窗口，窗口给出原因与重试，重试新建实例。父页面无法感知焦点在两个跨源 iframe 之间移动，所以后台的集成应用窗口盖激活层，点一下只激活窗口，再把键盘焦点交给应用。

隔离边界沿用 Orbit 的说明：sandbox 放行脚本、同源存储、表单与下载，不放行弹窗、模态框与顶层导航；它隔离文档与样式，不是防恶意代码的安全边界，所以只接运营方批准的应用。浏览器权限按登记表逐项授予，跨源隔离经 `cross-origin-isolated` 委派。

Orbit 是两个产品共用的包：Aiao Desktop 与 Web Desktop 各自接线、各自验收。本产品为它新增的公开接口（`@aiao/orbit/window`、实例的 `focus()`、文档加载后未握手即失败）保持向后兼容；确需破坏性变更时，先评估 Web Desktop 的接线。验收证据（`packages/orbit` 的单测与浏览器测试）随 Orbit 的测试一起跑，不在本产品里重复。

## D-12：集成应用的接入契约

桌面为了终端处于跨源隔离（D-05），带 COEP 的页面只能嵌入明确允许被跨源嵌入的文档。一个 B/S 应用要接入桌面，必须满足：

1. 入口是 HTTPS 地址，文档响应带 `Cross-Origin-Embedder-Policy: require-corp`（或 `credentialless`）与 `Cross-Origin-Resource-Policy: cross-origin`。缺了 CORP，浏览器直接拦下 iframe（`ERR_BLOCKED_BY_RESPONSE`）。
2. 接入 `@aiao/orbit/client`：在路由与业务初始化之前调用 `connectOrbitClient()`；真实渲染完成后调用 `ready()`；启动失败调用 `fail(原因)`。独立打开（不在桌面里）时 `connectOrbitClient()` 返回空，应用照常启动。握手令牌由嵌入方随地址传入，不是秘密；只接受特定桌面的应用在连接时传 `acceptHostOrigin`，信任宿主时以浏览器给出的 `orbit.context.hostOrigin` 为准，不信宿主自报的属性（2026-11-24 分支评审补充）。
3. 不做整页导航（Orbit 视为失败）；不依赖弹窗与模态框；不依赖 `showOpenFilePicker()`、`showDirectoryPicker()` 这类文件句柄 API——它们在跨源 iframe 里被浏览器拒绝并抛 `SecurityError`（Aiao Code 的 `showDirectoryPicker` 已实测）；数据留在应用自己的来源里。

普通 `<input type="file">` 不在第 3 条的限制里：HTML 标准给 `showPicker()` 保留了对 file / color 类型的跨源例外。它在 Orbit 的 sandbox 与桌面界面里能否使用没有验收，应用要依赖它之前先在桌面里实测（2026-12-24 注：Aiao Code 的本机文件夹输入已由 [US-208](stories/application/ADESK-US-208-aiao-code-file-copy.md) #5 在本地正式构建上验收，其他用法仍要先实测）；桌面不替应用代办浏览器的文件选择。

接入说明写在[产品 README](../README.md#接入集成应用)。契约以后要放宽（例如放行弹窗、由桌面代办文件选择）时，先改 Orbit 与本条，再立故事。

## D-13：Aiao Code 用线上发布版本

第一个集成应用是 Aiao Code（仓库里的 `apps/aiao-vscode`；2026-12-24 注：拆仓后在独立仓库 `aiao-io/aiao-vscode`），桌面登记的入口是它的线上地址 `https://vscode.aiao.io/`（用户于 2026-11-13 指定），不打包进桌面，也不固定版本：Aiao Code 发布即生效，Orbit 的版本标识只是身份元数据。代价是 Aiao Code 的发布可能弄坏桌面里的接入，所以 Aiao Code 的发布流程在发布后要跑桌面的线上验收（`aiao-desktop-e2e:verify-aiao-code`）；冒烟拦截全部外网请求，用替身应用验证桌面这一侧，不依赖线上。

Aiao Code 为接入补了 `Cross-Origin-Resource-Policy: cross-origin`，带 COEP 的任意站点都能嵌入它；嵌入范围本来就不受限（没有 `frame-ancestors`），这次没有收紧，避免打断第一版 Web Desktop 对它的嵌入。

## D-14：透明窗口与窗口接口（参考 Tauri）

用户于 2026-11-13 提出：Aiao Code 外面多套了一层桌面画的标题栏，应用应该支持「透明窗口」，调用桌面的关闭、最小化、缩放，设计参考 Tauri。于是集成应用的窗口分两种外观：

| 外观     | 登记表 `web.frame` | 桌面画什么                                             | 应用画什么                                     |
| -------- | ------------------ | ------------------------------------------------------ | ---------------------------------------------- |
| 标准窗口 | `standard`（默认） | 标题栏、红黄绿、窗口形状、阴影与缩放边                 | 标题栏以下的内容                               |
| 透明窗口 | `transparent`      | 只有窗口形状、阴影与缩放边；加载中与失败时临时画标题栏 | 标题栏、红黄绿与拖动区，按钮调用桌面的窗口接口 |

对应 Tauri 的三件东西：`decorations: false` 对应透明窗口，`getCurrentWindow()` 对应 `@aiao/orbit/window` 的同名函数（`minimize`、`toggleMaximize`、`close`、`setTitle`、`setDecorations`、状态与订阅），`data-tauri-drag-region` 对应 `data-orbit-drag-region`。接口放在 Orbit 而不是桌面私有包里，因为接入方（Aiao Code）是另一个应用；协议是 Orbit 的普通请求与事件，实例绑定保证应用只能操作自己的窗口。

两处与 Tauri 不同，都是 iframe 带来的：

1. 登记表只批准「可以透明」，应用在运行时调用 `setDecorations(false)` 才生效。Tauri 的配置和前端代码一起发布，不会不一致；集成应用独立发布，旧版本或还没接入的应用不调用，就保持标准窗口，不会出现没有按钮可点的窗口。加载中与失败时桌面也一直画标题栏。
2. 拖动区不转发指针：在跨源 iframe 里按下鼠标后，后续指针事件都归 iframe，父页面收不到。所以应用只上报拖动区的形状（矩形减去其中的按钮、输入框），桌面在 iframe 上方盖同形状的拖动层，自己处理拖动与双击缩放；拖动层里的空白收不到应用自己的鼠标事件，与 Electron 的 `app-region: drag` 一样。

平台目前只有 `macos`：应用按 macOS 的样子把红黄绿画在左侧。以后桌面有了 Windows 外观，平台值随之扩展，应用按平台决定按钮的样子和位置，与 Tauri 应用按 `platform()` 区分一样。

## D-15：随桌面发布的单文件游戏在同源 iframe 里运行

用户于 2026-11-13 把单文件 3D 游戏 `saltline.html`（「几猫3A大作」，three.js 与音效都打包在文件里）放进 `apps/web/public/`，要求做成桌面里的应用，并指出 `public/` 里的文件随桌面一起发布、与桌面同源。所以它登记为内置应用（D-10），窗口组件用相对地址的 iframe 加载这个文件（[ADESK-US-103](stories/desktop/ADESK-US-103-saltline-game.md)），不当作集成应用：

- 不经 Orbit：集成应用要 HTTPS 的独立入口、握手与 sandbox（D-11、D-12），sandbox 不放行指针锁定，而第一人称射击游戏离不开它；游戏是现成的打包产物，也没有 Orbit 客户端。最初按原样发布；2026-11-17 按 [D-23](#d-23受控游戏暂停与真实运行状态) 增加可读宿主生命周期桥接，游戏内容与独立运行入口保持。
- 同源即受信：iframe 不加 sandbox（同源文档即使拿到 `allow-scripts allow-same-origin` 也能自己摘掉 sandbox），游戏能访问桌面来源下的存储与父页面，所以只放运营方自己发布的文件。游戏的设置存在 localStorage 的 `saltline.settings.v1`，与桌面的数据（D-07）互不相干。
- 跨源隔离：带 COEP 的桌面只能嵌入同样带 COEP 的文档。托管方本来就要对所有响应返回 COOP 与 COEP（D-05），同源文档自然满足；游戏不能引用外部资源，否则会被 COEP 拦下，单测检查这一条。
- 代价：同源 iframe 与桌面共用渲染主线程，游戏卡顿会拖慢整个桌面。有 GPU 时游戏约每秒 60 帧，桌面照常响应；CI 的无头 Chromium 只有软件 WebGL（约每秒 1 帧），所以冒烟用替身页验证窗口这一侧，只单独启动一次真游戏。原版本最小化后循环仍运行；[US-112](stories/desktop/ADESK-US-112-runtime-activity.md) 已通过隐藏暂停与恢复的本地正式构建验收。GPU 整组与物理输入仍按独立证据记录。

运行来源在 [D-17](#d-17应用清单是唯一真相源applications-是系统投影) 里记为 `bundled-html`；登记表里它的 `kind` 仍是 `builtin`。

## D-16：发布到 Cloudflare Pages，一键发布命令

用户于 2026-11-13 要求把 Aiao Desktop 发布到 Cloudflare，并建立一键发布命令（[ADESK-US-003](stories/platform/ADESK-US-003-cloudflare-pages-deploy.md)）。这是产品第一次对外托管，边界随之改变：

- 托管：Cloudflare Pages 项目 `aiao-desktop`（经典 Pages，与 `aiao-vscode` 同一做法），生产分支 `main`，生产地址 `https://aiao-desktop.pages.dev`。产物是纯静态文件，没有 Functions，不带敏感密钥（[D-03](#d-03只有前端敏感密钥不进产物)）；发布凭据只在发布者本机（wrangler 的 OAuth 登录）和 GitHub 的 `production` 环境（见第 9 条），不进仓库、不进构建产物。
- 随构建发布的两个托管配置放在 `apps/web/public/`：`_headers` 对全站返回 COOP 与 COEP（[D-05](#d-05终端依赖跨源隔离)），以及 `X-Frame-Options: SAMEORIGIN`——任何其他站点都不能把整个桌面嵌进 iframe（否则「抹掉磁盘」「登录 GitHub」这类敏感操作可被点击劫持），同源嵌入的几猫3A大作不受影响。整站的 `Content-Security-Policy` 这次没有做：Pages 会把同名响应头拼起来，oauth 返回页自带的 CSP 会变成两条策略的拼接值，线上对账按响应头逐字比对也会失败；`saltline.html` 是内联脚本的单文件游戏、Vivari 需要 wasm，整站 `script-src` 的改动面与回归风险另行评估。`_redirects` 把 `/saltline.html` 200 改写成原样返回——Pages 默认把 `.html` 308 到无扩展名地址，而浏览器会长期缓存这条 308，游戏的 iframe 又直接加载 `saltline.html`（[D-15](#d-15随桌面发布的单文件游戏在同源-iframe-里运行)）。
- 一键命令是 `pnpm nx run aiao-desktop:deploy`：Nx 先完成正式构建与密钥扫描，`scripts/deploy/deploy.mjs` 再检查产物、首次发布时新建项目、上传，最后把线上文件与本地产物逐个对账。`--dry-run` 只检查不发布，`--preview` 发布到 Preview 分支而不动生产。

几个有意的选择：

1. **分支显式传 `--branch main`**：wrangler 省略它时取当前 Git 分支，只会更新 Preview，在功能分支上发布时尤其容易误以为发到了线上。
2. **wrangler 固定版本，是根 `package.json` 的开发依赖，经 `pnpm exec` 取用**：发布工具只在发布者本机和发布 workflow 里用，版本由锁文件钉住。原先经 `pnpm dlx` 取用、不进依赖，拆仓后改成现在的做法。新建项目的 `--force`、子进程的 DNS 顺序这类踩坑细节见 [ADESK-US-003](stories/platform/ADESK-US-003-cloudflare-pages-deploy.md) 的技术笔记。
3. **线上核对上传前锁定的文件指纹**：Pages 对不存在的路径回 `index.html` 且状态码 200，只看状态码会假绿。产物检查记录每个文件的字节数与 SHA-256，上传后只与这份清单比较，不重读可能被重新构建的目录。内容差异一律失败，包括 `ngsw.json` 仅时间戳不一致。预检还用同一批产物字节核对 `ngsw.json` 的缓存分组和其文件摘要：缓存入口必须存在，分组与摘要表一致，缺失资源或字节不符则拒绝上传，不改写原清单。Angular 缓存摘要用于验证离线资源自洽，不替代发布对账的 SHA-256。上传工具只读临时副本：逐文件与清单核对并重扫密钥，检查失败不得发起任何项目查询或上传。本次对账使用内存中的文件指纹。上传结束清理临时副本。历史部署已有指纹清单时，可用 `verify-upload`、原始清单摘要和该次独立部署地址逐文件复验。后续浏览器验收使用日志中的本次上传入口摘要。[对账基准回归](evidence/2026-12-06/web-release-pinned-dist-digests.json)和[本机上传输入复验](evidence/2026-12-06/web-release-upload-snapshot.json)不代表在线发布通过。本次部署独有的地址逐文件核对，要求每个响应都带 COOP、COEP 与 X-Frame-Options，并且立即一致；生产 Pages 别名、自定义域名或 Preview 别名必须在同一轮匹配入口 `index.html`、PWA 清单 `ngsw.json` 与 Service Worker `ngsw-worker.js` 的本次指纹及必需响应头；不从相同的首页推断离线版本相同，也不把不同轮通过的文件拼成一次通过。入口用普通和 Chromium 导航请求头各核对一次，不代替真实浏览器。别名返回 200 但内容或响应头不符时，在 2 分钟的传播窗口内间隔 5 秒重查整组；请求另有超时，404、重定向和请求重试后仍失败不再等传播。`verify-upload --aliases` 使用同一份上传指纹只读复验当前别名，不轮询传播；默认 `verify-upload` 仍只核对独立部署。
4. **先等地址连得上**：新建项目的 `*.<项目>.pages.dev` 证书要几分钟才签发，这段时间部署地址与分支别名都是 TLS 握手失败（首次发布实测），生产地址 `<项目>.pages.dev` 不受影响。命令会提示并等待，超时才算失败。
5. **不重复跑冒烟**：发布前的完整门禁是 `aiao-desktop:verify`（与 CI 同款），发布命令只守住托管相关的失败（响应头、文件内容、域名）。发布后用本次上传产物的 `index.html` SHA-256 约束 `aiao-desktop-e2e:verify-domains` 和 `aiao-desktop-e2e:verify-aiao-code --desktop-url=<线上地址>`，不把浏览器命中旧部署或边缘改写算作本次验收。验证双域名数据隔离，以及线上桌面加线上 Aiao Code 的真实组合；集成应用有页面错误或控制台错误即判失败。
6. **从 Pages 确定生产回滚点**：已有生产部署时，核对其编号、独立地址、项目域名、生产分支与自定义域名绑定。可选的 `--previous-index-sha256` 使用独立留存的旧入口摘要，追加旧版独立地址、生产 Pages 别名与全部绑定域名的普通及 Chromium 入口核对。`aiao-desktop:preflight-production` 可在上传前单独查询现有项目与生产部署。主页通过 `Cache-Control: no-transform` 保持上传后的入口字节，发布后仍按实际产物验收页面和离线版本。
7. **发布可绑定独立验收的完整产物**：`--expected-artifact-sha256` 使用事前留存的摘要，计算基准为按相对路径排序的 `{path,size,sha256}` 数组的紧凑 JSON（UTF-8），包含 Pages 配置与 PWA 文件。在复制上传副本或访问 Pages 前比较，不符立即拒绝；dry-run 可做同样的本机核对。它不等于旧版入口摘要，也不替代副本复核、密钥扫描、线上逐文件对账或浏览器验收。验收后应使用原产物，而非重新构建（哪怕首页相同且只变了 `ngsw.json` 时间戳）。见[冻结候选 dry-run 复验](evidence/2026-12-06/web-release-verified-artifact-dry-run.json)。
8. **wrangler 子进程有时限**：查询与新建项目 5 分钟（首次含 `pnpm dlx` 下载），上传 10 分钟（2026-12-24 注：wrangler 现在经 `pnpm exec` 取用，见第 2 点，发布时不再下载；时限不变，本条里的 `pnpm dlx` 是当时的做法），超时终止整个进程组（`pnpm dlx` 之下还有 node 与 wrangler，只结束最外层会留下继续上传的孤儿）并失败；上传超时的信息提醒到 Pages 面板核对是否已产生部署。时限、传播等待与自定义域名都登记在 `scripts/deploy/config.mjs`。
9. **推送 `v*` tag 自动发布网页版**（2026-12-31 负责人改定，原来只能在本机发布；[ADESK-US-015](stories/platform/ADESK-US-015-tag-release.md)，已用于真实发布，几种拒绝的情况还没有在 GitHub 上实测）：[release.yml](../.github/workflows/release.yml) 先确认 tag 的提交已在 main 上且 CI 已通过，再运行同一条发布命令。Cloudflare 凭据是只有 Pages 编辑权限的 API Token，放在 `production` 环境而不是仓库级 secrets；环境只允许 `v*` tag，并设人工批准。本机发布照旧可用。Mica 与 Tauri 安装包不在内，仍手动发布。

回滚：命令在发布前读出当前的生产部署并在结尾打印，在 Pages 面板的部署页回滚到它。回滚只换静态产物，浏览器里已升级的数据不会跟着回滚：回滚目标早于具备降级保护的构建时，旧构建会直接打开新结构的库，所以数据升级过之后，回滚目标要先对照 [ADESK-US-106](stories/desktop/ADESK-US-106-database-upgrade-path.md) 的「回滚目标」表。

Pages 没有绑定自定义域名的 CLI，域名由用户在面板 Custom domains 里绑定；绑定后下一次发布自动把它加入核对；发布时的域名是从 Pages 项目动态读取的。`inspect-live` 可只读诊断上一版生产入口；`verify-upload --aliases` 复验本次入口和 PWA 文件。两者读取 `scripts/deploy/config.mjs` 的 `customDomains`，绑了新域名要同步登记；旧版生产预检不会把登记域名已经解绑视为通过。建议绑定 aiao.io 下的域名（如 `desktop.aiao.io`）：与 `vscode.aiao.io` 同站，桌面里的 Aiao Code 不再按顶层站点分区存储（见[后续方向](future-requirements.md)）。换域名也换了桌面自己的 Origin：桌面的本地库、文件体与设置按来源隔离，不会自动出现在新地址，旧地址上的数据留在旧地址；在有导出 / 导入路径之前，旧地址不下线也不重定向到新地址（[ADESK-US-004](stories/platform/ADESK-US-004-custom-domain.md)）。

## D-17：应用清单是唯一真相源，Applications 是系统投影

**状态：已实现并验收，故事已关闭**（[ADESK-US-205](stories/application/ADESK-US-205-application-management.md)）。

应用的身份、来源、运行类型、展示位置、Dock 默认固定状态和是否可移除，都登记在应用清单中。`/Applications` 里的 `.app` 是清单的系统投影：首次建库或清单升级时幂等生成包元数据，不能再维护一份独立的应用名称数组。包通过稳定的 `appId` / `bundleId` 回到清单，显示名只用于界面，不参与启动匹配。

应用按运行来源分为 `builtin-component`、`bundled-html` 与 `remote-web`。`bundled-html` 用随构建发布的相对入口运行，例如 `apps/web/public/saltline.html`；它进入 Applications、Launchpad、Spotlight 与 Dock 的方式和 Angular 内置应用一致，但只有打开窗口时才创建同源 iframe。`remote-web` 也进入 Applications，表示由清单管理的 Web 应用包（安装来源仍是预装）；它仍只能加载清单里的精确 HTTPS 入口并经 Orbit 运行。Launchpad、Trash 等系统入口可以登记在同一清单里，但用展示策略明确不出现在 Applications。

与 [D-10](#d-10应用分三类登记在同一张表里) 的登记类别对应如下：

| 登记表 `kind` | 运行来源            | 例子                  | 安装来源       |
| ------------- | ------------------- | --------------------- | -------------- |
| `builtin`     | `builtin-component` | Finder、Calculator 等 | `preinstalled` |
| `builtin`     | `bundled-html`      | 几猫3A大作            | `preinstalled` |
| `web`         | `remote-web`        | Aiao Code             | `preinstalled` |
| `system`      | —（不开窗口）       | 启动台、废纸篓        | —              |

安装来源包括预装应用 `preinstalled` 与运营批准目录 `approved-catalog`（[D-22](#d-22运营批准目录与版本切换)）；用户输入网址安装仍不支持。预装应用的完整 `.app` 包路径由系统保护：Finder、终端同步、文件系统 API、移动、改名、覆盖、移入废纸篓和清空废纸篓都不能移除它；抹掉磁盘后由清单重新生成。保护判断由应用目录服务提供，所有入口共用，不能只在某个 UI 菜单里禁用。

已有的本地库里，`/Applications` 的 `.app` 包由旧的手写列表种子生成，没有稳定标识。清单升级与首次建库走同一条幂等路径：补齐缺的预装包、补上稳定标识，不覆盖用户自己的文件，同名的非包条目保留。这是 [D-07](#d-07系统数据存在本地-sqlite)「已有的库不会被覆盖」对 `.app` 包的例外。

清单的生命周期变化（改名、图标与元数据更新、运行类型变更、应用下线）只处理**系统拥有的投影**，即位于 `/Applications` 顶层、带清单标识（`appId` / `bundleId`）的 `.app` 包：显示名变了，同一 `appId` 的包随之改名；元数据或运行类型变了，就地更新 `Info.plist`；应用下线，只移除系统写入的投影文件（`Contents/Info.plist` 等）；包目录里还有用户放进去的文件时，目录保留为普通文件夹，不再是应用包，否则整个目录一并移除。Dock 与窗口恢复里指向它的引用不由投影清理去改，各层遇到清单里已没有的 `appId` 时按自己的规则丢弃。用户复制到别处的包、同名的非包条目、包里用户放进去的文件都是用户文件，不因清单变化被改名或删除；复制出来的包再被打开而清单里已没有它时，提示「应用已下线」，不去猜显示名。旧库里没有标识的包是唯一的例外：升级时按冻结的旧种子名单一次性认领并写入标识，之后一律按标识，不再按显示名匹配。因此 Applications 不保证清单里每个应用都有一个包——同名非包条目占着位置时，投影让位，对应应用仍可从启动台、聚焦搜索和 Dock 打开，Finder 要把这种情况说清楚。

备选（实现前评估）：把 Applications 做成不落库的只读虚拟挂载，由清单实时投影。它没有清单漂移、没有已有库迁移，也没有「绕过保护」的写路径；代价是终端复制进虚拟机的磁盘镜像要单独投影这棵子树，Finder 的包内容查看要单独支持。本条按落库方案写；改用虚拟挂载时，保护与升级的机制随之改写，结果不变。

Applications、Launchpad、Spotlight、Dock 和菜单栏都从同一个清单投影。这样新增应用只需要增加清单和对应运行 loader，不会因为忘记修改磁盘种子或 Dock 常量而出现“能搜索但不能打开”“能打开但 Applications 没有”的分叉状态。详细范围与验收见 [ADESK-US-205](stories/application/ADESK-US-205-application-management.md)。

## D-18：应用懒加载与宿主系统能力统一

**状态：已实现并验收，故事已关闭**（[ADESK-US-206](stories/application/ADESK-US-206-lazy-app-runtime-and-host-capabilities.md)）。

桌面启动优先保证 shell 轻量：菜单栏、窗口管理、Dock、清单元数据、应用目录和系统服务急切加载，Finder 也按壳层处理——桌面启动后会自动打开一个 Finder 窗口，其组件单独拆包，与连库并行预热，仍按壳层启动资源处理；其余任何应用实现、应用 seed、bundled HTML 入口和 remote-web iframe 都在真正打开时加载。预装描述的是安装与保护状态，不是加载策略。`registry.ts` 不再静态 import 所有内置组件，应用实现通过 dynamic import 拆成按应用加载的 chunk；应用数据初始化也按功能域延迟，触发点是该数据域第一次被读取，而不是第一次打开该应用：通知中心的小组件（日历、天气、股票、提醒事项）在壳层里读这些域，读取时触发对应域的种子。

组件、同源 HTML iframe 和 Orbit iframe 由同一个应用运行时管理生命周期：应用实例是 `registered → loading → ready → closing → closed`，失败走 `failed`；最小化、前台 / 后台、缩放是窗口的呈现状态，与实例生命周期正交，由 `WindowManager` 管。打开失败只影响当前窗口；重试创建新实例；关闭销毁组件、iframe、订阅和能力上下文。`WindowManager` 管窗口，运行适配器管具体应用载荷，不能让窗口管理器知道每种应用的内部实现。

应用通过绑定到 `appId` 与窗口实例的 `DesktopAppContext` 使用系统能力。第一批统一能力为 `window`、`menu`、`app`、`appearance`、`notification`、`clipboard` 与 `filesystem`。清单逐项声明权限，默认拒绝；内置应用通过 facade 接现有服务，remote-web 通过 Orbit RPC；bundled HTML 本阶段只统一生命周期、不提供能力 bridge——唯一的 bundled-html 应用 `saltline.html` 保留独立入口，只按 D-23 增加隐藏暂停桥接、不调用通用桌面能力（[D-15](#d-15随桌面发布的单文件游戏在同源-iframe-里运行)），出现第一个需要能力的 bundled-html 应用时再做。remote-web 永远拿不到父页面 DOM、RxDB repository、OPFS 原始句柄或未登记的任意 URL；调用失败返回稳定错误码，涵盖能力拒绝、参数错误、用户取消、浏览器权限拒绝、超时和窗口已关闭。`filesystem` 指桌面的虚拟磁盘，不是用户机器上的文件：打开 / 保存由桌面自己的面板提供，这是产品给出的文件授权与交互，不是浏览器的文件选择器，也不依赖它——`showOpenFilePicker()` 这类句柄 API 在跨源 sandbox iframe 里被浏览器拒绝，应用自己的 `<input type="file">` 不属于该能力（[D-12](#d-12集成应用的接入契约)）。应用只拿到用户选定的文件内容，以及只能写回该文件的实例绑定凭证；目录选择、多选与拖放数据通道不在第一批内。

权限分两层，各管各的：登记表的浏览器权限（iframe 的 `allow`）决定应用能否直接调用浏览器 API，清单的 `capabilities` 决定应用能否经 Orbit 请求宿主。宿主接口的默认拒绝只约束第二层，不是对浏览器所有访问路径的保证；`clipboard` 这类两层都存在的能力，两层声明必须一致。每项能力的请求、授权、取消与关闭后行为见 [ADESK-US-206 的能力契约](stories/application/ADESK-US-206-lazy-app-runtime-and-host-capabilities.md#能力契约)。

`bundled-html` 的同源 iframe 是受信构建资产，不是安全隔离边界；它可以继续满足 `saltline.html` 的 pointer lock 与 fullscreen 需求。它纳入统一运行时的目的是生命周期一致；以后若提供 bridge，也不能把它描述成能防御恶意同源代码的 sandbox。非受信任的远程内容必须使用 `remote-web` 和 Orbit。

运行时懒加载验收关闭 Service Worker，以正式构建为准（PWA 的后台缓存单独按 [D-21](#d-21pwa-安装与缓存边界) 验收）：启动桌面（含自动打开的 Finder 窗口）、打开 Launchpad 和 Spotlight 时不能请求 Finder 以外的应用实现 chunk、应用独有的 seed、`saltline.html` 或任何 remote-web URL；打开一个应用只加载它需要的载荷；打开应用 A 不执行应用 B 的构造函数、订阅或独有的数据种子；首屏 initial 体积不超过实现前的实测值。详细范围与验收见 [ADESK-US-206](stories/application/ADESK-US-206-lazy-app-runtime-and-host-capabilities.md)。

## D-19：只验收桌面 Chrome

**状态：已接受并应用（2026-11-14）**。用户明确要求：“只验收 chrome 就够了”。本轮浏览器验收范围收敛为桌面 Google Chrome；正式构建的自动回归继续使用受控 Chromium 引擎，真实 Chrome 的 GPU、游戏及集成应用记录单独归档，不把二者混称为同一次运行。

[ADESK-US-005](stories/platform/ADESK-US-005-cross-browser-smoke.md)据此保留 Chrome 核心流程、390×844 窄屏、触屏仿真和连续两轮冒烟，撤下 Safari、Firefox、WebKit 的必验条件与支持承诺。既有跨浏览器脚本、能力保护及成功或失败记录保留为可选诊断与历史证据，不将未完成的 Safari 验收改写为通过。以后扩大浏览器承诺时另行立项与验收。

本决策只调整浏览器范围。物理键盘、VoiceOver、历史基线流程、正式发布与数据升级保护继续按各自故事验收；故事的硬依赖关闭规则不变。

**2026-12-09 增补**：安装版另有引擎矩阵——Tauri 安装版在 macOS 用系统 WKWebView（WebKit）、Windows 用 WebView2（Chromium），不适用「只验收桌面 Chrome」；按 [ADESK-US-010](stories/platform/ADESK-US-010-tauri-install-and-launch.md) AC#8 在两端实机跑全套自检（Playwright WebKit 结果不能代替），最低系统版本与 WebView2 运行时要求随实现计划冻结。

## D-20：接受两项回溯基线例外并批准本次正式发布

**状态：已接受并应用（2026-11-14）**。在明确询问“是否接受清单中的两项回溯基线例外，并批准执行已通过演练的正式发布”，并说明数据库升级后不能回滚到缺少保护的旧生产版本后，用户回复“继续”。本决定据该上下文记录授权，原始问题、回复与范围见[授权记录](evidence/2026-11-14/closeout-approval.json)。

本次仅对 [US-008 #10](stories/platform/ADESK-US-008-smoke-suite.md) 与 [US-206 #7](stories/application/ADESK-US-206-lazy-app-runtime-and-host-capabilities.md) 接受“实现前未预先记录”的一次流程例外：允许使用固定历史提交重建的回溯对照，不放宽数值门槛、不修改全局测量约定，不声称记录发生在实现前。US-008 采用后续独占调度的 0.77004 倍对照；首次拆分的 1.10543 倍失败继续保留。US-206 采用阶段 A 前固定提交与当前正式构建的 initial 原始字节和 gzip 对照。

批准执行 `pnpm nx run aiao-desktop:deploy`，发布候选正式产物并完成部署地址逐文件核对、两个生产入口核对、双域名存储隔离与真实线上 Aiao Code 复验。授权不等于发布成功，US-004 #2 仅在取得本次线上结果后关闭。当前 schema 为 2026111301；B0（6859fe56）之前的旧生产版本没有降级保护，升级后不能作为数据回滚点。

浏览器范围继续按 [D-19](#d-19只验收桌面-chrome) 只验收桌面 Chrome。物理键盘与 VoiceOver 的实际验收条件保持，不在本次基线例外内。

## D-21：PWA 安装与缓存边界

根据 2026-11-16 的 PWA 支持需求，正式构建使用 Angular Service Worker 与浏览器原生安装入口（[ADESK-US-009](stories/platform/ADESK-US-009-pwa.md)）。开发构建不注册 Worker。

Worker 在桌面稳定后注册，最长等待 30 秒。普通标签页只预缓存桌面骨架（HTML、清单、站点图标和账户头像）；接管后暖当前文档的入口 JS/CSS，不按清单下载尚未打开的内置应用。Chrome 发出 `appinstalled` 或以 `display-mode: standalone` 启动时，才由应用按正式清单后台缓存 `desktop` 组（内置应用 JS/CSS、SQLite WASM 和图标）。等待该组缓存完成后，安装版可以离线重开并首次启动所需资源已缓存的内置应用。D-18 的动态 import、应用生命周期与按读取初始化种子不变；后台预取使用 fetch，不提前执行组件或种子。

安装暖缓存也补取在 Worker 接管前已经成功请求的同源壁纸；壁纸组仍按需缓存，不下载未用过的壁纸。

终端 assets/vendor、媒体与同源游戏仅按需缓存，更新也按需下载；不缓存外网内容、远程应用或业务 API，不把整个终端运行时加入预缓存。用户文件与数据继续由 SQLite / OPFS 管理，不放入 Service Worker 缓存。

更新采用 Angular 的版本一致性机制：当前页面继续运行原版，Worker 宣告新版就绪后，用户刷新或重新打开时切换；安装窗口联网打开时继续补齐新版桌面组。没有强制刷新或运行中激活新版。托管保留跨源隔离响应头，对 ngsw.json、ngsw-worker.js 和 manifest.webmanifest 设置 no-cache。

冒烟的普通行为组关闭 Service Worker，避免旧缓存影响构建切换、替身页面和运行时加载统计；独立 pwa 组启用真实 Worker：浏览器报告可安装，普通标签页没有预取计算器；注入安装事件后由产品完成后台缓存，断网后由 Worker 提供首次加载的计算器脚本。还检查用户数据、跨源隔离与版本切换。注入事件不是操作系统安装。浏览器范围沿用 D-19；操作系统原生安装交互、远程内容离线与生产发布不属于本次自动验收。

## D-22：运营批准目录与版本切换

2026-11-17，依据用户“完成所有不需要人工干预的任务”的授权，按 [US-207](stories/application/ADESK-US-207-approved-app-catalog.md) 实施。当时为未发布源码增量，交付状态以故事与证据为准。

- 目录与桌面同源，构建固定 SHA-256；缓存只有摘要在当前构建批准列表中且内容重新验真后才可授予能力。远程目录不能自行扩大来源、权限或版本。单项非法条目明确报告，重复版本和冲突身份一并拒绝。
- 安装集只保存应用 ID、当前版本和上一版本。可运行入口、包标识和两层权限始终来自批准目录；可选应用 ID 使用 `catalog:` 前缀，不能替代预装应用。正式目录初始为空，实际条目和不可变历史入口由运营及发布方提供；测试目录是明示的受控夹具。
- 远程入口必须是无凭据、query、hash 的 HTTPS URL，并含 `/releases/<version>/`。发布方需保持版本入口不可变；目录摘要不证明远程网站以后不会改动代码。安装只保存启动记录，不是离线下载整个远程应用。
- 更新、回退、卸载先显示版本和权限，再对每个已打开的可选应用窗口确认关闭。现有远程协议不能报告草稿，因此桌面不推断“已保存”：用户先在应用内保存；任一标签页选择 Keep Editing 就取消变更。运行窗口持有共享 Web Lock，所有窗口确认并释放后才取得独占锁提交；等待超时明确失败。无窗口的新安装不多问一次。
- 启动、文件操作与安装投影在磁盘锁内从数据库读取当前安装集；应用包变更先写日志，安装状态提交与否决定中断后的恢复方向。卸载只移除系统投影和授权，保留包内用户文件及远程 Origin 数据；同名用户文件占位时可选安装失败，不覆盖它。
- 卸载清除 Dock 的固定记录；更新保留同一应用的固定项。其他标签页随安装状态刷新并撤回过期内核。安装记录损坏时撤回可选授权、显示原因，预装应用和用户文件继续可用；只有用户确认重置才清空记录。
- schema 提升到 `2026111703`，旧构建必须停止写入，避免按旧静态清单删除可选应用投影；不能把缺少降级保护的旧版本当作回滚办法。

## D-23：受控游戏暂停与真实运行状态

状态：本地正式构建自动验收完成，当时未发布（ADESK-US-112）。2026-11-17 按用户自动完成授权实施，范围与验证见[计划](plans/2026-11-17-runtime-capabilities.md)。

- 只对自带游戏增加明确的生命周期桥接：停止 `setAnimationLoop` 与 AudioContext，恢复绘制前重设时钟；最小化、锁屏、睡眠、页面不可见均隐藏。可见但未获焦点的窗口仍可绘制。
- 暂停不卸载 iframe、不清空游戏状态；运行中的游戏进入自身暂停菜单，恢复窗口后由用户继续。音频仅恢复此前已允许播放的上下文，不绕过浏览器的用户手势要求。
- 活动监视器只显示当前页实际桌面窗口与运行状态；关闭使用已有未保存协商。浏览器不提供的逐应用 CPU/内存指标不填模拟数字，远程应用不宣称自动冻结。

## D-24：本地壁纸与外网响应的真实状态

2026-11-17，依据用户自动完成授权实施 [US-113](stories/desktop/ADESK-US-113-offline-resources.md)，本地正式构建自动验收完成，未发布。

2026-12-01（首屏优化 P0-1，用户拍板：离线不是关键功能、不主动预加载）：壁纸组改为 lazy 按需缓存并转为 WebP 分发（-50% 体积）；在线用过的壁纸离线可用（cache-first），「新装后立即离线」只保证当前壁纸。整组壁纸保持按需。安装 / Chrome「在应用中打开」后的选择性暖缓存与独立冒烟见 [D-21](#d-21pwa-安装与缓存边界)。

- 原有六张壁纸及缩略图在构建中本地分发；来源、取得时间、大小和 SHA-256 记录在 `apps/web/public/wallpapers/sources.json`。独立 lazy 缓存组按需覆盖这些资源，不扩大终端大资源的预加载范围。桌面不再运行时请求 Unsplash。
- 天气没有成功响应时不生成数字；只在会话内保存同城市成功响应。显示来源当地时间与取得时间，刷新失败保留真实旧值并标陈旧。HTTP 错误、坏数据、超时和无城市有明确状态；城市变化与销毁取消在途请求，迟到结果不能污染新城市。
- 地图瓦片与搜索仍需外网。失败不推断为断网，也不作为没有搜索结果；提供可聚焦的重试入口。响应校验与取消遵循当前请求身份。
- 模拟天气和地图响应只用于失败路径验收，不声称是实际天气或真实地图显示。壁纸离线能力以真实 Service Worker 的断网检查证明。

## D-25：Aiao Code 显式文件复制与嵌入边界

2026-11-17，按自动完成授权实施 [US-208](stories/application/ADESK-US-208-aiao-code-file-copy.md)，对应应用侧 US-412。本地实现与自动验收完成，证据已归档，未发布。

- 两个应用仍使用各自的存储。复用 Orbit 现有文件面板，每次选择单个文件或 ZIP 副本，单次 512 KiB；Aiao Code 清单增加 `filesystem:read` 和 `filesystem:write`，不扩大 sandbox 或通用协议。工作台普通保存不会修改桌面文件（前向说明：ADESK-US-211 之后，嵌入桌面的工作区绑定会话保存会写回桌面侧仓库工作树，见 [ADESK-US-211](stories/application/ADESK-US-211-git-terminal-workspace.md)；overlay 注入边界另见 [D-30](#d-30远程编码客户端的目标形态)）。
- 导入单文件拒绝重名及路径冲突，保留其他未保存草稿；导出每次不携带写回凭证，必须再次选择桌面目标。项目归档先校验 ZIP/路径/Git 元数据和受控模板，再建立新 ID，保留源码、二进制、暂存区和 Git 历史。
- 嵌入的本机文件夹导入使用文件输入，沿用 2000 文件、24 MiB 总量和 `.git`/`node_modules` 过滤规则；取消、关闭、读失败不会登记部分项目，不授予持续目录访问。
- 当轮嵌入登录对话框明确 OAuth 弹窗不可用并保留 PAT 路径；该限制已由 [ADESK-US-203 #7](stories/application/ADESK-US-203-aiao-code.md#验收标准) 的专用桌面回跳替代，iframe sandbox 保持不变。真实账号授权及跨站点登录共享不由自动夹具证明。
- 跨来源自动验收使用两个实际正式构建，浏览器只把既有应用来源的请求转送至本地产物服务器；不把本地通过当作线上已部署。

## D-26：浏览器关闭后只恢复最近活跃工作区

2026-11-20，新增 [ADESK-US-128 浏览器关闭后恢复工作区](stories/desktop/ADESK-US-128-browser-session-restore.md)，2026-11-21 已按 AC 关闭：桌面 Chrome 持久上下文验收通过（最近活跃标签页、恢复权竞争、持久快照、显式关闭、损坏快照与单窗口失败恢复），见[验收台账](verification-report.md)。2026-12-24 复查后因 AC#9 的保留重新列为进行中，见[复查记录](verification-report.md#2026-12-24-us-128-直接关掉浏览器后恢复)；2026-12-25 负责人接受下面的边界后关闭。

- 现有 `windows:layout:<tabId>` 继续负责单个标签页的刷新与浏览器保留标签页恢复。新增 `windows:resume` 作为最近一次可恢复工作区的独立快照，不改变新标签页从空桌面开始的约定。
- 当前有活跃 Aiao Desktop 标签页时，新标签页不领取最近工作区。浏览器重新打开且没有可用标签页布局时，只有一个新标签页能取得恢复权，避免同一组窗口复制到多个标签页。
- 最近活跃工作区只保存当前 Origin 的本地数据。清除站点数据、换浏览器、换设备和换 Origin 不共享恢复快照；窗口内部草稿和应用运行状态仍由各自故事负责。
- 快照写入使用现有偏好锁与版本校验，正常窗口变化先防抖提交，页面隐藏和 `pagehide` 补写。异常终止时只恢复最近一次完整提交的快照，不根据半条记录推断用户状态。
- 2026-12-25 负责人确认：移动窗口后不到 0.1 秒就关掉浏览器，这次移动的位置可以丢，不为此另写 localStorage（与 [D-07](#d-07系统数据存在本地-sqlite) 一致）。只影响窗口摆放，不影响文件和文稿。

## D-27：原生安装版使用 Tauri

状态：已接受。macOS 隔离候选已完成核心流程实测，正式发行与 Windows 实机尚未验收（[ADESK-EPIC-005](epics/ADESK-EPIC-005.md)）。

Aiao Desktop 的首个原生安装版使用 Tauri 2 作为桌面宿主，首版支持矩阵以 macOS 与 Windows 为准。前端继续复用 Aiao Desktop 的产品界面和桌面业务逻辑，宿主负责独立窗口、应用数据目录、最小权限、安装包和版本生命周期。

- PWA 与 Tauri 是两个独立运行时。浏览器 Origin 下的数据不会因为安装 Tauri 自动出现，迁移必须通过用户可见的导出与导入完成。
- Tauri 工作区使用应用管理的数据目录和 SQLite 宿主能力，文件体、数据库和设置的切换遵守临时工作区校验与原子切换规则。
- 首版不承诺 Linux、移动端、Electron、账号同步、实时数据合并、任意网址安装和完整操作系统原生集成。
- 安装包、真实设备启动、迁移、升级、卸载和恢复分别留下对应证据，浏览器构建与 e2e 只能证明共享前端行为。

## D-28：文件类型关联与打开方式

2026-11-24，新增 [ADESK-US-212 文件简介与打开方式](stories/desktop/ADESK-US-212-file-info-and-open-with.md)。

- 「打开方式」关联按扩展名存进 `SystemPreference` 键 `open-with:associations`（扩展名 → 应用 id），FileOpener 是唯一读取点：Finder 双击/回车、桌面图标、聚焦搜索与终端 `open` 共用一条契约。关联只在候选应用里生效，指向不支持该文件的应用时忽略，回到内置默认。
- html 的内置默认改为 Safari（与 macOS 一致），TextEdit 仍是候选；Safari 在沙盒框（`allow-scripts`、不带 `allow-same-origin`）里渲染本地 html——脚本可以运行，但与桌面隔离，碰不到桌面数据。
- Preview 用 pdf.js 按页渲染 PDF（随预览组件懒加载，worker 由构建配置发布到 `pdfjs/`），分享、打印与复制用从页面提取出的文本。
- 「显示简介」面板与 Open With 对话框的 Always Open With 落同一条关联；不提供按文件覆盖，语义与 macOS 的「全部更改」一致。
- Music 是 MP3、WAV 的默认应用。收到打开请求时从虚拟磁盘读取音频并开始播放，复用已打开的 Music 窗口。
- Preview 双击打开磁盘中的图片、PDF 和视频。`~/Movies` 内置 H.264 的 `interaction-study.mp4` 和 `capture-timelapse.mov`。浏览器解码失败或未识别到视频画面时显示错误。
- 卷挂载时会逐字节识别原路径下的出厂静音 `lofi-loop.mp3` 和三份视频占位样例，匹配时换成可播放的内容。
- 唤起系统 Safari/Preview 归 Tauri 版（D-27）。

## D-29：界面多语言中英双语与切换方式

2026-11-26 立项，2026-12-01 随 [ADESK-US-132](stories/desktop/ADESK-US-132-desktop-i18n.md) 交付并验收；方案见 [plans/2026-11-24-desktop-i18n.md](plans/2026-11-24-desktop-i18n.md)。

- 界面语言首批中英双语：目录注册 zh / zh-Hans / en 三份，zh 与 zh-Hans 是同一份中文消息的双注册（BCP 47 父链 zh-CN→zh 推不出 zh-Hans）；`defaultLocale:'en'`——中文系统自动中文，其他语言系统回退英文。
- 跟随系统用 macOS 传统语义：首次建行冻结 `deviceLocale`（navigator.language），系统语言变更重登录后生效；应用内「语言与地区」分区覆盖即时生效并持久化（`devicePreferredLocale`），跨标签页经 RxDBTabsGateway 跟随。
- i18n 初始化串行于桌面数据之后：`I18n.init()` 等 `DesktopData.ready`（其 connect 引导不持 STARTUP_LOCK，过早 init 会掩盖 schema 损坏探测并与其他标签页升级交错）。
- 实施三阶段分期：框架接线与外壳/设置面 → 内置应用与错误消息 → 收口验证；e2e 默认钉 `locale:'en-US'` 保护既有英文断言，语言矩阵由独立检查组覆盖（衔接 D-19 只验收桌面 Chrome）。
- Mica 的界面同样是中英双语，默认跟随系统；2026-12-31 负责人要求可以手动切换，见 [ADESK-US-227](stories/application/ADESK-US-227-pair-once-app-launcher.md)。它与网页桌面的语言各自设置。
- v1 不做：languagechange 热跟随、「跟随系统」重置、语言与区域独立设置、PWA 静态安装元数据、种子与样例数据本地化；品牌名 "Aiao Desktop" 不翻译。

## D-30：远程编码客户端的目标形态

2026-12-30 注：Claude 编码与未提交变更回显按 [D-37](#d-37远程文件夹与远程应用是核心功能) 暂停。以下内容保留为恢复时的依据。

状态：已接受；本机档已实现并通过验收，真实授权目标的跨机连接与局域网延迟待验，四个故事仍为进行中（[ADESK-US-210](stories/application/ADESK-US-210-remote-app-simulation-and-scheduling.md)、[ADESK-US-213](stories/application/ADESK-US-213-remote-coding-client.md)、[ADESK-US-214](stories/application/ADESK-US-214-working-tree-overlay-sync.md)、[ADESK-US-215](stories/application/ADESK-US-215-remote-terminal.md)）。2026-12-01 用户拍板：先做 US-213 阶段 A；US-214 v1 采用网关协议，不用 RxDB 变更日志复制，且仅远程到本地；US-210 收窄为远程目标登记与连接底座。其余已接受选项与依据见[可行性研究](plans/remote-coding-client-feasibility.md)「开放决策点」：

- 客户端形态：登记为桌面内置应用（builtin 组件），从 Dock 与启动台打开；agent 网关是独立可部署产物（远程目标上跑的 Node 进程），客户端本体不写死桌面耦合，后续可提取为独立 B/S 产品。
- overlay 协议与存储：US-214 v1 由远程网关通过应用层协议发送快照、带版本号的增量与回执；桌面以本地 RxDB 实体持久化，不把远端网关当作 RxDB replication backend。RxDB 网关远端角色另随平台 US-712 阶段 B 立项。文件字节不进入变更日志，按需走外置载荷通道（manifest + 字节区间拉取），以支持提交后清理。
- 同步方向：US-214 v1 只回显远程未提交变更到本地，提供冲突提示与裁决；本地变更回写远程工作树不在 v1，列为候选阶段，另行评审后才可实施。
- 引擎范围：一期只接 Claude Code（Agent SDK 驱动）；事件信封按引擎无关的超集 schema 设计，Codex 二期经 app-server 接入（[ADESK-US-213](stories/application/ADESK-US-213-remote-coding-client.md) 候选阶段 C）。
- 注入落点与存储域边界（2026-12-03 依 Q5 推荐项确认）：overlay 回显通道是对 [D-25](#d-25aiao-code-显式文件复制与嵌入边界)「显式复制、两个独立存储域」的扩展——v1 仅限 workbench 自有 OPFS git 项目与嵌入桌面的工作区绑定会话；工作区绑定会话的注入写入桌面侧仓库工作树（出现在 GitHub 工作台 SCM 与 git 面板、可被本地暂存与提交）；桌面文件夹绑定会话不接收注入（除非用户显式确认）；github: 虚拟仓库会话不支持。注入后的内容是工作树里普通的未提交改动，随会话的存储与备份语义处理；overlay 集合本身不进 Finder 虚拟磁盘投影与桌面备份。注入落点与资格以 [US-413](https://github.com/aiao-io/rxdb/blob/3e75ddd35af44a056dc4794555642fde17c15e35/apps/aiao-vscode/requirements/stories/US-413-remote-code-echo.md) 的落点 AC 为准。US-214 的「立项时二选一」三项（Q9）同日定案：无 GitHub 远端的远程仓库拒收并提示；单文件超过 512 KiB 拒收并提示原因；传输走网关 WebSocket（宿主页 + 一次性票据）。

## D-31：远程网关的授权边界

阶段 A 的编码网关只监听回环地址。每条连接都要核对精确的桌面来源与目标身份；来源校验不能代替用户配对。编码网关由操作者配置可重复使用的固定配对码。配对换取的会话凭据独立且限时，可立即撤销。固定码和会话凭据均不得进入 URL、日志或桌面备份。断线重连重新检查授权，未配对或已撤销时不得执行任何操作。

本机图形网关 Mica 可以留空「允许配对的桌面来源」。此时使用一次性配对码，从实际发起配对的 HTTP(S) 来源换取与该来源绑定的会话；另一来源须使用新码配对，编码工作区和历史仍按来源分开。CLI 与局域网继续配置精确来源。

连接成功不等于获得文件或命令权限。引擎运行在用户授权的隔离工作区中；没有可验证的 OS 隔离时不开放 shell。桌面不接收或中转 Claude.ai 登录凭据。阶段 B 的真实远程连接需额外验证传输加密、目标身份与权限撤销，不沿用本机 HTTP 的信任条件。

2026-12-24 注：以上边界不变，补记实现现状。网关默认仍只监听回环地址；用 CLI 运行时，操作者指定私有 IPv4 接口并提供证书后，可改用 HTTPS 监听，目前只在同一台机器上测试过（回环，以及同机 Docker 私网里的 Linux 网关），跨机验收待真实授权设备（[ADESK-US-213](stories/application/ADESK-US-213-remote-coding-client.md) 阶段 B）。除固定配对码外，Mica 和未配置固定码的 CLI 签发一次性配对码，60 秒内有效、只能用一次。

2026-12-26 注（[D-36](#d-36远程窗口的范围与授权边界)）：查看和操作应用窗口是单独的能力，不受「没有可验证的 OS 隔离时不开放 shell」保护，因此默认关闭，由被控端本人限时开启。编码、终端和文件的边界不变。

2026-12-30 注（[D-38](#d-38mica-的配对码长期有效桌面记住本机配对)）：Mica 改用长期有效的配对码，本人更换才失效。「留空来源时使用一次性配对码」不再适用于 Mica，留空后只凭这个长期码配对；命令行版没有配置固定码时仍签发一次性码。会话凭据仍然限时一小时，固定码配对的桌面连着时自动续期。固定码不进 URL、日志和备份的规则不变。

2026-12-30 注（[D-37](#d-37远程文件夹与远程应用是核心功能)）：远程文件夹交付后，文件读写权限由被控端本人在共享时给出，不随配对获得，也不再逐次确认。「没有可验证的 OS 隔离时不开放 shell」不变。

2027-01-01 注（[D-40](#d-40mica-的远程终端就是那台-mac-的终端)）：负责人改定，Mica 的远程终端就是那台 Mac 自己的终端。本人可以只开放共享的文件夹，这时仍由系统沙盒隔离；也可以开放整台 Mac，这时没有隔离。「没有可验证的 OS 隔离时不开放 shell」从此只约束命令行版的 Docker 终端和 Mica 的「仅限共享的文件夹」。

## D-32：cladue 设置弹窗与退出

2026-12-30 注：cladue 按 [D-37](#d-37远程文件夹与远程应用是核心功能) 暂停，默认构建里没有入口（[ADESK-US-226](stories/application/ADESK-US-226-park-claude-coding.md)）。以下是带编码的构建里的行为。

状态：已接受，已随 [ADESK-US-217](stories/application/ADESK-US-217-cladue-settings-and-quit.md) 交付并验收（2026-12-09，AC 全部关闭）。2026-12-08 用户拍板（三项全部采用推荐项，后改为弹出框并追加纯白背景）：

- 设置形态：cladue 侧栏左下角原「断开连接」图标换成设置齿轮，点击弹出**应用内模态弹窗**（遮罩 + 居中白色面板 + 右上角关闭按钮），样式对齐官方 Claude 桌面；Esc 关闭，关闭后焦点回到齿轮。
- 弹窗内容：「工作区」分区配置本地项目（本机网关：状态、端口、配对连接与断开）与远程项目（内嵌 `RemoteTargetPane`，与系统设置 remote-targets 分区读写同一份 `remote.targets.v1` 登记）；「退出」分区提供退出应用 = 断开网关连接并关闭窗口，会话元数据保留在本机库。
- 选择项目界面（未连接时的开始卡片）只保留项目选择与连接；内联的远程目标管理入口移除，底部环境信息里的管理入口改指设置弹窗。
- 系统设置里的 remote-targets 分区保留：远程目标是系统级能力登记（terminal / overlay 等其他应用共用），不迁入 cladue。
- 视觉一致性：cladue 浅色模式内容区背景为不透明纯白（`#ffffff`，原 `#faf9f5`）。

## D-33：cladue 记住本机配对码

2026-12-30 注：cladue 按 [D-37](#d-37远程文件夹与远程应用是核心功能) 暂停，默认构建里没有入口（[ADESK-US-226](stories/application/ADESK-US-226-park-claude-coding.md)）。以下是带编码的构建里的行为。

2026-12-30 注：远程窗口和顶栏「网关」的配对记忆另按 [D-38](#d-38mica-的配对码长期有效桌面记住本机配对)，存在单独的键里。区别是断开不等于忘记：远程窗口断开后仍记着配对码，要另外点「忘记配对码」。

状态：已实现并验收（[ADESK-US-218](stories/application/ADESK-US-218-cladue-remember-pairing.md)，2026-12-09 全部 AC 关闭；备份归档与变更日志双重排除的浏览器验收已补齐）。2026-12-08 用户拍板（四项全部采用推荐项）：

- 记住对象：只记住配对码，不持久化会话凭据。每次打开 cladue 用记住的码换新的限时会话凭据，[D-31](#d-31远程网关的授权边界) 的「会话凭据独立且限时、可立即撤销」不变。
- 记住范围：只记回环网关（直接输入本机端口或通过「远程目标」登记）。已登记的网关只在原登记 ID、来源和编码授权仍匹配时恢复；异机目标每次仍要输码。
- 断开即忘记：显式「断开连接」同时清除记住的配对码；配对被拒（401）自动清除并提示重新输入；网关未运行保留记录并提示重试。
- 打开行为：打开 cladue 窗口时自动连接最近成功配对的本机网关。关闭窗口或退出应用保留记录，设置页可以直接切换到其他已保存端口。只有固定配对码能重复使用。
- 存储与备份：配对码写入本地库 Preferences 键 `cladue.pairing.v1`（按本机端口或登记 ID 与来源保存），并排除出桌面备份归档，恢复备份时不还原（落实 [D-31](#d-31远程网关的授权边界) 的「固定码不得进入桌面备份」）。

## D-34：安装版的外部链接、下载与网页内嵌

状态：已接受并实现（2026-12-14 用户确认；随 [ADESK-US-010](stories/platform/ADESK-US-010-tauri-install-and-launch.md) AC#8 引擎矩阵自检补齐，按产品规则对齐 GitHub Desktop 与浏览器的默认行为）。

2026-12-14 在 macOS WKWebView 上的自检实测：宿主不处理时，可信点击后的 `window.open` 仍返回空，`<a download>` 被宿主取消，引擎不支持 `credentialless` 框。外部链接、「在浏览器中打开」、Finder「下载文件」、GitHub 下载 ZIP 与 Freeform 导出 PNG 因此都会静默失败，Safari 也无法内嵌普通网页。[修复前的自检报告](evidence/2026-12-14/macos-engine-check-before-host-fix.json) · [修复后的自检报告](evidence/2026-12-14/macos-engine-check.json)

- 外部链接：主窗口（含其中的集成应用）请求新窗口时，带主机名、不带凭据的 http(s) 地址交给系统默认浏览器，应用内不开新窗口；`about:`、`file:`、`javascript:`、自定义协议一律拒绝。这落实了 [D-28](#d-28文件类型关联与打开方式) 末条「唤起系统浏览器归 Tauri 版」中的外链部分；唤起系统 Preview 仍不承诺。
- 下载：网页发起的下载按引擎给出的建议名存进系统「下载」文件夹，重名时由引擎加序号、不覆盖，与 Chrome、WebView2 的默认行为一致；结束后桌面提示存下的文件名或下载失败。备份导出仍走系统保存面板（[ADESK-US-011](stories/platform/ADESK-US-011-tauri-local-workspace-migration.md)）。
- 网页内嵌：跨源隔离的桌面页面只有在引擎支持 `credentialless` 框时才内嵌普通网站；不支持时 Safari 说明原因并提供「在浏览器中打开」，不把被拦下的空白框当作已加载。
- GitHub 网页授权（OAuth）依赖应用内弹窗，安装版按上条不开应用内新窗口，因此不可用：安装版点「登录 GitHub.com」时直接说明原因，并提示改用「使用令牌」以个人访问令牌登录。

## D-35：远程文件管理的协议与授权边界

2026-12-30 注：以下说明已移除的「远程文件」应用，由 [D-37](#d-37远程文件夹与远程应用是核心功能) 取代。仍然有效的有两条：网关里不运行 RxDB、不用 RxDB 复制协议；越界由网关裁决，用户确认也不放行。

状态：已接受；阶段 A（本机档）已实现并通过验收，阶段 B 的功能已实现并通过本机档回归、局域网档待验（[ADESK-US-219](stories/application/ADESK-US-219-remote-files.md)）。2026-12-14 用户就[远程文件管理设计](plans/2026-12-09-remote-file-management.md)的 Q1～Q8 拍板，Q8 选了与 [ADESK-US-214](stories/application/ADESK-US-214-working-tree-overlay-sync.md) 回显一致的做法，其余为设计稿推荐项：

- 承载与形态：新建故事 ADESK-US-219，独立内置应用「远程文件」；[ADESK-US-210](stories/application/ADESK-US-210-remote-app-simulation-and-scheduling.md) 只补 `files` 能力声明与登记勾选；Finder 侧栏卷留作候选。
- 索引同步：网关维护索引快照与单调游标，桌面按游标增量拉取写进本地 RxDB，不在网关内运行 RxDB、不用 RxDB 复制协议；RxDB 网关同步仍随平台 US-712 阶段 B 另立。文件内容按需读取，不随索引同步。
- 授权目录：`AIAO_FILES_ROOTS` 显式授权，未设置时回退编码工作树、再回退回显工作树；都没有则不开 `files` 能力。越界、敏感名与链接由网关裁决，用户确认不放行越界。
- 确认：浏览、预览与复制到本地不经确认；远程写操作（新建、重命名、移动、删除、覆盖、上传、远程内复制）全部经网关确认卡，超时视为拒绝。
- 删除：直接删除，确认卡强调不可逆；不建网关回收站。
- 落点：远程 → 本地默认落进 Downloads，可改选任意 Finder 目录，走现有导入路径。实现补充：改选目录用桌面保存面板，用户在面板里确认覆盖同名文件时才覆盖（与 TextEdit 另存一致），其余重名一律按 Finder 规则改名。
- 去重：按 SHA-256 只查授权目录里的文件与本窗口经手过的内容，不建网关侧内容池，不做本地全盘扫描。
- 本地数据：远程文件索引、去重与任务集合存本地 RxDB，不进 Finder 投影与桌面备份；用户显式复制到本地的文件是普通 Finder 文件。

## D-36：远程窗口的范围与授权边界

状态：已接受，部分交付（[ADESK-US-220](stories/application/ADESK-US-220-remote-window.md)）。2026-12-26 用户拍板，下表四项全部采用推荐项。本机「只看」已随 Mica 0.4.2 测试版发布；本机鼠标键盘操作已随 Mica 0.7.0 测试版发布；局域网尚未实现。

2026-12-29 改定：测试阶段不需要 Apple 开发者证书，Mica 用临时签名发布，签名与公证等正式产品 1.0 再定。原来的约束是「提供给用户之前必须签名并公证」，由负责人取消。代价不变：系统会拦下首次打开，每次更新后可能要重新授予屏幕录制权限，安装说明里要写明。

远程窗口让用户在桌面里查看和操作另一台 Mac 上的应用窗口（[ADESK-US-220](stories/application/ADESK-US-220-remote-window.md)）。能操作鼠标和键盘，就拥有那台电脑当前登录用户的权限，系统无法把它限制在某个目录或某条命令里，所以它不能随配对自动获得，也不能套用远程文件的授权目录和确认卡。

| 问题             | 决定                                                                                       | 没有采用的做法与原因                                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| 控制到什么范围   | 首版只做单个应用窗口，整台桌面留作候选                                                     | 首版就做整台桌面：更像常见的远程控制软件，但通知、密码和其他应用都会被看到，应用名单也不再起作用                                       |
| 怎样允许连接     | 被控端本人开启，没有时间限制，直到本人停止；期间连接不再逐次确认（2026-12-31 改定）        | 每次连接都在被控端点确认：更稳妥，但人不在那台电脑旁就用不了。限时 1、4、8 小时（2026-12-26 的原决定）：忘了关也会自己停，但到时间就断 |
| 哪些应用可以用   | 本人逐个勾选，默认一个不选；系统设置、Mica 自己，以及已知的终端和密码管理软件不能选        | 允许选终端：更方便，但等于放弃 [D-31](#d-31远程网关的授权边界)「没有可验证的 OS 隔离时不开放 shell」                                   |
| 用什么签名和发布 | 采集和输入放在图形网关 Mica 里；测试阶段用临时签名发布，证书等 1.0 再定（2026-12-29 改定） | 先用 Apple 开发者证书签名并公证再提供（2026-12-26 的原决定）：不会被系统拦下，更新后保留授权，但测试阶段就要先备好证书                 |

其余约定：

- **由被控端决定**：开启、选应用、「只看」或「可操作」都只能在被控端的 Mica 里完成。桌面登记目标能力、配对成功都不会开启它，网关也不提供远程开启的接口。
- **名单不可能齐全**：不能选的终端和密码管理软件按应用标识逐个登记，没登记的仍会出现在列表里，由本人自己避开。Mica 的开启界面和说明书都写明这一点（2026-12-26 负责人确认，原来的说法是「终端、密码管理软件不能选」）。
- **与 D-31 的关系**：远程窗口是 D-31 之外的单独能力，不改变编码、终端和文件的边界。应用名单用来减少误操作，不是系统隔离：选了自带终端的编辑器，对方就能在里面执行命令。Mica 的开启界面要写明这一点。
  - 2027-01-01 注（[D-40](#d-40mica-的远程终端就是那台-mac-的终端)）：终端现在有自己的开关和范围。终端软件仍不能加进应用名单，要用终端就开「远程终端」，本人才能看到它开放到什么范围。
- **随时能停**：被控端始终显示正在被谁查看，并能一键停止；撤销配对、停止服务、退出 Mica 或重启后都关闭，不会自动恢复。同一时间只有一个桌面在看。
  - 2026-12-31 负责人要求取消时限：开启后不再自动到期。忘了关就会一直开着，靠菜单栏的常驻提示提醒；重新打开 Mica 后仍是关闭的，要本人再开启。
  - 2026-12-30 注（[D-38](#d-38mica-的配对码长期有效桌面记住本机配对)）：Mica 会记住应用名单和「只看 / 查看和操作」，下次不用重选，但开启仍要本人点一次。关掉 Mica 的窗口不等于退出，共享继续；⌘Q 才停止。
- **启动应用**（2026-12-30 负责人要求能看到并打开所有开放的应用）：开启为可操作时，桌面可以请被控端打开名单里没有在运行的应用。它和点击、按键同级，只看时由网关拒绝。
  - 2026-12-29 负责人要求改定：同一个桌面可以同时打开几个窗口，最多 8 个。原来是只能打开一个，微信双击消息开出来的窗口就看不到。每个窗口仍要在已勾选的应用里，逐个核对。
- **窗口本身也能操作**（2026-12-29 负责人要求）：开启为可操作后，桌面可以改远程窗口的大小、最小化、还原。关闭只用于远程应用自己新开出来的窗口；关掉主窗口的桌面窗口只是停止查看。这些都用系统公开的辅助功能接口，和点击、按键是同一项授权。
- **输入只给目标应用**：鼠标和键盘只投递给目标窗口所属的应用，不移动那台 Mac 的指针，不切换前台应用；挡在上面的其他应用和系统授权框收不到。目标应用自己弹出的菜单算目标窗口的一部分，既出现在画面里，也能操作。窗口最小化、不在屏幕上或锁屏时丢弃输入，断线期间的输入不补发。操作期间，目标应用会认为自己正在前台，停止后还原。
  - 2026-12-29 实现时改定，负责人当天确认：原来是「被其他窗口挡住时丢弃输入」，前提是输入按屏幕位置送达、会落到最上层的窗口。现在的送法到不了别的应用，丢弃反而让被盖住的窗口无法操作。
- **不留存**：画面、窗口标题和按键内容不进日志、本地库和桌面备份，不提供录屏。
- **连接**：沿用现有的来源校验、配对和 TLS，画面走独立的 WebSocket，用一次性票据接入。首版只支持本机和局域网，不经过任何第三方服务器。
  - 2027-01-02 改定（[D-41](#d-41从外网连接只用本人自己的-tailscale-或-cloudflare)）：本人可以另外开启外网访问，经自己的 Tailscale 或 Cloudflare 连接。没有开启时仍不经过第三方。
- **参考 OpenUU 的界限**：借鉴它的采集、编码、解码和键盘处理。不采用它的配对和授权：网页端把密码明文存在 localStorage，连过一次的浏览器默认长期免密；默认密码只有 6 位数字，寻址服务器拿到的校验值可以离线穷举；文件和终端默认全开。也不使用它的公共中继。
  - 2026-12-30 注（[D-38](#d-38mica-的配对码长期有效桌面记住本机配对)）：本机的配对现在也长期有效，但和这里不采用的做法不同：只限本机目标，配对码约 79 位随机量，配对成功也看不到任何窗口，远程窗口仍要本人开启。

## D-37：远程文件夹与远程应用是核心功能

状态：方向已接受（2026-12-29 负责人要求），远程文件夹的共享、浏览、同步、Git 和用 Aiao Code 打开已在本机实现，Claude 编码的入口已隐藏，其余见各故事（[ADESK-US-219](stories/application/ADESK-US-219-remote-files.md)、[ADESK-US-223](stories/application/ADESK-US-223-remote-folder-sharing-and-sync.md)～[ADESK-US-226](stories/application/ADESK-US-226-park-claude-coding.md)）。「设计选择」中有三项负责人已在 2026-12-30 确认，其余见表后说明。

负责人的要求：

- 原有的 Claude 控制代码暂时放弃，远程文件夹和远程应用成为核心功能。远程应用沿用[远程窗口](stories/application/ADESK-US-220-remote-window.md)，边界见 [D-36](#d-36远程窗口的范围与授权边界)。
- 远程文件夹要提供接口，像 macOS 那样放在「网络」里，网页里的 Finder 也能访问。
- 两边数据增量同步，可以利用 RxDB。
- VS Code 能打开远程文件夹开发，并能初始化 Git。

### 设计选择

| 问题                             | 选择                                                                                       | 没有采用的做法与原因                                                                                  |
| -------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| 「暂时放弃」做到哪一步（已确认） | 隐藏入口，停止验收，代码、测试和已有数据保留                                               | 删除代码：更干净，但以后要重做                                                                        |
| 怎样放进 macOS 式的网络          | 做在网页 Finder 里：「网络」列出电脑，打开后像一个磁盘                                     | 改用 WebDAV 作为唯一接口：Mac 自带的 Finder 也能挂载，但没有变化通知，做不了增量同步，也没有 Git 操作 |
| 谁允许写入（已确认）             | 被控端本人共享文件夹时选只读或可读写，默认只读；可读写的不再逐次确认                       | 沿用每次写入都弹确认卡：更稳妥，但编辑器会不停保存，没法用                                            |
| 怎样用 RxDB                      | 远程为准，RxDB 只做本地缓存，每次只取变化的条目；写入直接走接口                            | RxDB 双向复制：文件改一个字也要重传整份，断线时的删除重连后还会自动补做                               |
| 断线时能做什么                   | 看过的内容可以只读查看；保存的文件内容留在本地，重连后版本没变才上传；删除、改名、移动拒绝 | 全部排队补做：删错和改错名无法挽回                                                                    |
| 哪些文件不能碰                   | `.git` 内部和真正的凭据文件，在列表里标为已锁定                                            | 沿用按名字里的字样过滤：`token.ts` 这类源码会看不见                                                   |
| 「VS Code」指哪一个              | 产品里的 Aiao Code。先沿用现有协议支持小项目，再改 Aiao Code 和桌面支持大项目              | 电脑上安装的 VS Code：要另写扩展，它自己也已有远程开发功能                                            |
| Git 在哪里运行（已确认）         | 在远程电脑上，用它自己的身份和凭据；不运行提交钩子                                         | 运行提交钩子：和本机习惯一致，但能写文件的人就能借提交执行命令，绕过 [D-31](#d-31远程网关的授权边界)  |

- **已确认的三项**（2026-12-30）：Claude 编码隐藏入口、保留代码；可读写的文件夹不再逐次确认；远程提交不运行提交钩子。
- **WebDAV 已立项**（2026-12-30 负责人决定）：作为同一份共享的另一个入口，不代替「网络」，见 [D-39](#d-39webdav-入口的范围与授权边界)。
- **其余各项**：负责人没有提出异议，也没有逐项确认；原型不成立时可以改。

其余约定：

- **不能共享的位置**：磁盘根目录、用户主目录本身、资源库和系统目录。
- **可读写的含义要写明**：对方能改 `package.json` 这类文件里将来会运行的命令，文件权限消除不了这个风险。Mica 在本人开启可读写时说明。
- **桌面保管凭据**：Aiao Code 只和桌面往来，拿不到网关地址和会话凭据，沿用[集成应用的边界](#d-10应用分三类登记在同一张表里)。
- **范围**：首版只支持本机和局域网。从外网连接见 [D-41](#d-41从外网连接只用本人自己的-tailscale-或-cloudflare)。

设计细节、数据流和实施顺序见[远程文件夹设计](plans/2026-12-30-remote-folder-design.md)。

## D-38：Mica 的配对码长期有效，桌面记住本机配对

状态：已实现，还差几项真机验收（[ADESK-US-227](stories/application/ADESK-US-227-pair-once-app-launcher.md)）。2026-12-30 负责人要求：「配对一次以后就一直能连，除非客户自己改了配对码。」原来 Mica 每次启动都换一个 60 秒有效的一次性码。

| 问题                 | 决定                                                                                                                                                            | 没有采用的做法与原因                                                                           |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 配对码什么时候变     | 第一次打开 Mica 时随机生成并保存，只有本人更换才变；更换后旧码和旧连接立即失效                                                                                  | 保留一次性码，另外给桌面发长期凭据：桌面丢了凭据就要回 Mica 重新要码，也多一种要单独撤销的东西 |
| 桌面记住什么         | 只记配对码，不记会话凭据；只记登记过的目标，不进备份                                                                                                            | 记住会话凭据：重启 Mica 后就没用了，仍要重新配对                                               |
| 另一台电脑上的 Mica  | 局域网和外网的都和本机一样长期记住（2027-01-02 负责人改定，原来每次都要输码）。能用这个浏览器的人就能连上那台 Mac，所以另有「忘记配对码」，更换配对码也当场作废 | 只在断线时靠内存里的码接上，刷新后再输：更安全，但每次打开桌面都要去那台 Mac 上看配对码        |
| 多个标签页、多个桌面 | 网关仍然一次只接一个桌面。同一浏览器只有一个标签页自动连接；被别的桌面接手后，要本人点才接回                                                                    | 各自自动重连：两边会不停地互相顶替                                                             |
| 断开之后             | 断开只是这一次不连，配对码还记着；另有「忘记配对码」                                                                                                            | 沿用 cladue「断开即忘记」：每次断开都要重新抄码，和这次的要求相反                              |

其余约定：

- **配对不等于授权**：能连上只说明桌面知道配对码。远程窗口仍要本人在 Mica 里开启（[D-36](#d-36远程窗口的范围与授权边界)），登记目标时也仍要勾选能力。
- **谁能连上**：知道配对码、并且能在这台 Mac 上打开网页或运行程序的人。Mica 默认只允许 `https://desktop.aiao.io` 配对；本人把来源留空时，任何网页拿到配对码都能连接，设置里写明「只凭配对码」。
- **断网期间被别的桌面接手**：原来的桌面回来时，网关认得出它的凭据被顶替了，桌面说明已经被接手，不自动抢回去。同一个桌面换了一条连接回来，则直接接手，不等旧连接超时。
- **猜码限速**：同一来源每分钟最多错 8 次，各来源分开计数，别的网页乱试不会占掉真正桌面的次数。
- **存在哪里**：Mica 存在 `~/.aiao-gateway/mica.json`，只有本人能读；桌面存在本地库。同一个文件里还有应用名单和其他设置，不含模型 API Key。
- **应用列表由网关提供**：桌面只列本人开放的应用，不缓存到本地库，断开后就不再显示。
- **远程文件夹用同一个配对**：自动连上后，Finder「网络」里打开过的文件夹直接能用。能看哪些文件夹、能不能写，仍由本人在共享时决定（[D-37](#d-37远程文件夹与远程应用是核心功能)）。本人点「断开」后，文件夹也不会自己连回去。

## D-39：WebDAV 入口的范围与授权边界

状态：已接受，本机档已实现，真实访达里的验收和局域网档待做（[ADESK-US-228](stories/application/ADESK-US-228-webdav-mount.md)）。2026-12-30 负责人决定立项。下表是实现时采用的做法，负责人没有逐项确认，验收不成立时可以改。

它让另一台电脑的访达和本机软件，不开网页桌面也能用 Mica 共享的文件夹。这些软件不经过配对，也不带网页来源，所以登录和来源的规则要另定。

| 问题                 | 做法                                                                                   | 没有采用的做法与原因                                                   |
| -------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 默认开不开           | 默认关闭，由本人在 Mica 里单独开启                                                     | 跟着共享一起开：以前共享过文件夹的人会在不知情时多出一个只凭密码的入口 |
| 用什么登录           | Mica 随机生成的挂载密码，与配对码分开，可以单独更换                                    | 直接用配对码：访达会把它存进钥匙串，泄露后连远程窗口的配对也要一起换   |
| 能看到什么、能不能写 | 与「网络」用同一份清单和同一套核对，只读和可读写沿用本人在共享时的选择                 | 给 WebDAV 另设权限：两处不一致时，本人分不清到底开放了什么             |
| 怎样防止互相覆盖     | 文件和挂载端最后读到的不同，就拒绝保存、改名覆盖和删除；没有锁也没有版本的覆盖一律拒绝 | 按协议默认直接覆盖：本人刚改的内容会被挂载端的旧内容盖掉               |
| 浏览器能不能访问     | 不能。凡是浏览器发出的请求都拒绝，网页桌面走原来的接口                                 | 允许：浏览器会自动带上存过的密码，别的网站就能借它读写文件             |
| 用在哪里             | 本机走 HTTP，局域网只走 HTTPS，不跨公网。局域网用 US-210 阶段 B 的服务                 | 局域网也允许 HTTP：每个请求都带着密码，同一网络里的人能直接看到        |

## D-40：Mica 的远程终端就是那台 Mac 的终端

状态：已接受，本机档的代码已完成，安装后的验收和局域网档待做（[ADESK-US-229](stories/application/ADESK-US-229-mica-terminal.md)）。2027-01-01 负责人拍板前三项，同一天又确认「仅限共享的文件夹」时命令可以上网。其余几项是实现时采用的做法，负责人没有逐项确认。

[ADESK-US-215](stories/application/ADESK-US-215-remote-terminal.md) 的终端只能由命令行版网关提供，运行在 Docker 的 Linux 容器里，看不到那台 Mac 的文件，也没有接进 Mica。负责人要的是远程使用当前这台 Mac 的终端，能用全部内容，也能限制到选定的文件夹。

| 问题             | 决定                                                                             | 没有采用的做法与原因                                                                                                 |
| ---------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 终端是什么       | 那台 Mac 自己的终端，用那里装好的工具                                            | Docker 里的 Linux 容器：隔离更彻底，但看不到那台 Mac 的文件和工具，还要先装 Docker                                   |
| 能用到什么范围   | 本人在 Mica 里选：仅限共享的文件夹，或整台 Mac。每个文件夹只读还是可读写各自决定 | 固定成其中一种：只给文件夹，很多事做不了；只给整台 Mac，只想开放一个项目的人没有选择                                 |
| 怎样允许         | 默认关闭，由本人在 Mica 里开启一次。Mica 记住开关和范围，重新打开后不用再开      | 像远程窗口那样每次开启：更稳妥，但人不在那台电脑旁、Mica 又重启过时就用不了                                          |
| 文件夹清单从哪来 | 用「远程文件夹」的同一份清单和权限                                               | 给终端另设一份：两处不一致时，本人分不清到底开放了什么                                                               |
| 怎样限制         | 用 macOS 自带的沙盒，默认全部拒绝，只放行系统工具、临时主目录和共享的文件夹      | 检查命令文字：绕过的办法太多，拦不住                                                                                 |
| 默认选哪个范围   | 仅限共享的文件夹。改成整台 Mac 要再确认一次，写明对方能读到密码和密钥            | 默认整台 Mac：本人可能没看清就开放了全部内容                                                                         |
| 什么时候结束     | 关闭、收窄范围、移除正在用的文件夹或把它改成只读时，终端里的命令当场结束         | 等命令自己跑完：沙盒启动后不能改，已经运行的命令会一直用旧的权限。放宽范围不影响正在用的终端，下一次打开终端时才生效 |

其余约定：

- **由被控端决定**：开启、选范围只能在那台 Mac 的 Mica 里做。配对、登记目标能力都不会打开它，网关不提供远程开启的接口。
- **整台 Mac 没有隔离**：对方能做本人在终端里能做的一切，包括读取密码和密钥、删除文件、用 macOS 给过 Mica 的授权。只适合所有已配对的桌面都是自己的时候。对方用 `screen` 一类的办法转到后台的命令，关闭或收窄后不会结束，仍能用整台 Mac；Mica 和说明书都写明这个例外，是否接受待负责人确认。只限共享的文件夹时没有这个例外。
- **仅限共享的文件夹时还能做什么**：能上网，所以共享里的内容可以被发到别处。2027-01-01 负责人确认保持这样，没有采用「加一个联网开关」和「一律断网」：断网后 `npm install` 这类命令用不了。也能连那台 Mac 上正在监听的端口，本机没有密码的开发服务会被访问到。沙盒管的是文件和其他程序，不管网络。装好的软件和系统设置也能读，不含个人文件夹。
- **不给本人留后门**：共享文件夹里的密钥文件读不到；Git 的设置和钩子不能改，也不能新建仓库，包括没有 `.git` 的裸仓库，否则对方写进去的命令会在本人下次用 Git 时在沙盒外面执行。临时主目录里也不能新建和克隆仓库，因为共享文件夹里的链接能把本人带过去；代价是要从 Git 仓库下载的依赖装不了，从来没有提交过的仓库也不能在终端里做第一次提交。原来就在共享里、名字又不以 `.git` 结尾的裸仓库认不出来，它的设置挡不住。沙盒挡不住的是本人自己去运行对方改过的脚本，可读写只能给信任的桌面，与[远程文件夹](#d-37远程文件夹与远程应用是核心功能)相同。
- **Git 仓库里的内容读得到**：终端要用 Git，就得开放 `.git`，里面有以前提交过的文件和写在远程地址里的令牌。[远程文件夹](#d-37远程文件夹与远程应用是核心功能)不开放 `.git`，两处在这一点上不同。
- **收回不依赖保存**：设置写不下来时，关闭、收窄、移除和换配对码照样当场生效，并告诉本人没有记住。服务没有启动时没有什么要收回，写不下来就是没有改。
- **随时看得见、停得下**：有人使用期间，菜单栏一直显示是谁在用、能用到什么范围，可以从那里结束并关闭。只是开着、没有人用时不显示：开关会记住，一直显示等于没有提示。更换配对码、停止服务或退出 Mica 都会结束终端。
- **不留存**：命令和输出不写日志，不进桌面的本地库和备份。
- **命令行版不变**：仍只提供 Docker 里的隔离终端。
- **发布顺序**：先发布认识新终端的网页桌面，再发布 Mica。旧版桌面连接新版 Mica 时只会提示没有终端，不会误用。

## D-41：从外网连接只用本人自己的 Tailscale 或 Cloudflare

状态：已接受，代码已完成，用本人域名的实测和两台电脑之间的验收待做（[ADESK-US-230](stories/application/ADESK-US-230-mica-external-access.md)）。2027-01-02 负责人决定立项，要求 Tailscale 和 Cloudflare 都支持、用本人自己的账号、附教学并帮忙检查服务是否正常，开放文件夹、窗口和终端。

同一天负责人确认接受：用 Cloudflare 时，它能看到传输的全部内容，包括文件、窗口画面、键盘输入、终端输出和配对码。条件是默认推荐 Tailscale，并在开启 Cloudflare 前写明这一点。

它改变了 [D-36](#d-36远程窗口的范围与授权边界)「不经过任何第三方服务器」：本人另外开启外网访问后，数据可以经过他自己选的服务。

| 问题             | 决定                                                      | 没有采用的做法与原因                                               |
| ---------------- | --------------------------------------------------------- | ------------------------------------------------------------------ |
| 用谁的服务       | 本人自己的 Tailscale 或 Cloudflare 账号，域名也是自己的   | 由 Aiao 提供中继：要长期运营和付费，也多一个要信任的对象           |
| 推荐哪一种       | 先推荐 Tailscale：只有本人的设备能打开，中继解不开内容    | 两种并列：看不出安全上的差别                                       |
| Mica 管到哪里    | 给步骤、做检查，不安装、不登录、不启动，也不保管凭据      | 由 Mica 代办：更省事，但要拿到本人账号的权限，还要跟着两家软件更新 |
| 默认开不开       | 默认关闭，由本人在 Mica 里单独开启，记住选择              | 检测到 Tailscale 就自动开启：本人可能不知道已经能从外面连          |
| 网关多接受什么   | 只多接受本人填写的一个 `https://` 地址，必须指定桌面来源  | 接受任意主机名：别的网站能借浏览器访问这台 Mac 的网关              |
| 能用什么         | 远程文件夹、窗口和终端，各自的开关不变                    | 一起开放 WebDAV：它只凭密码，不用配对，放到外网上风险更大          |
| 怎样证明服务正常 | 从外网地址绕一圈回到 Mica，核对一次性随机数，逐项说明结果 | 只看转发程序是不是在运行：它在运行，也可能转到了别处               |

开启前要写明的代价：

- **Tailscale**：两台电脑无法直连时，加密数据会经它的中继，中继解不开内容。启用证书后，机器名和网络名会写进公开的证书日志，删不掉。
- **Cloudflare**：能看到传输的全部内容。这个地址互联网上任何人都能打开，只靠来源核对和配对码挡住。

其余约定：

- **在同一个 Tailscale 网络里不等于授权**：仍要配对，远程窗口和终端仍要本人开启。
- **不当成本机**：转发来的请求来自本机回环，但按外网处理。配对码和本机的一样由桌面长期记住（[D-38](#d-38mica-的配对码长期有效桌面记住本机配对)，2027-01-02 负责人改定，原来不记）。
- **随时能停**：关闭外网访问、更换配对码和停止服务都当场断开。Tailscale 或 Cloudflare 那边的转发由本人自己停，Mica 给出命令。
- **不留存**：检查结果、日志和证据里不写配对码，对外的文档里不写真实的机器名、域名和账号。

## D-42：介绍页与桌面分开部署，桌面留在原地址

2027-01-02 负责人要求先有一个介绍页，点按钮再进入桌面，两个应用分开（[ADESK-US-016](stories/platform/ADESK-US-016-intro-site.md)）。

- **两个应用**：介绍页是 `apps/site`，部署成 Cloudflare Worker `aiao-desktop-site`；桌面仍是 `apps/web`，部署到 Pages 项目 `aiao-desktop`（[D-16](#d-16发布到-cloudflare-pages一键发布命令)）。两边不共用代码，只有介绍页上的一个链接。
- **桌面不换地址**：用户的文件和设置按 `https://desktop.aiao.io` 这个来源存在浏览器里，换了地址就看不到；Mica 默认只允许这个地址配对，Aiao Code 也只接受登记的桌面地址。所以介绍页用另外的地址，`apps/site/wrangler.jsonc` 里不能写桌面的域名，由 `aiao-desktop-site:test` 检查。
- **没有采用**：把介绍页放在 `desktop.aiao.io`、桌面搬走。已有用户会看到一个空的桌面，Mica 也要逐台改设置。
- **介绍页的地址**：`https://desktop-site.aiao.io`（2027-01-02 负责人选定）。官网的 Aiao Desktop 卡片先到这里，再从这里进入桌面。

## D-43：融合模式只在安装版里做，先做 Mac

状态：已接受，尚未实现（[ADESK-US-231](stories/application/ADESK-US-231-coherence-mode.md)）。2027-01-02 负责人要求像 Parallels 一样有「视图 → 进入融合」和窗口两种模式，主要用于远程微信和其他远程应用，并同意按分阶段的建议做。下表其余各项是建议里写明的做法；阶段 0（安装版能连接 Mica）已经开始。

| 问题               | 决定                                                               | 没有采用的做法与原因                                                                                               |
| ------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| 在哪里做           | 只在安装版里做，先做 Mac                                           | 网页版也做：浏览器不让普通网页打开没有地址栏的独立窗口，只能弹出带边框的窗口，既不像本机应用，也收不到一部分快捷键 |
| 哪些窗口会出来     | 只有远程应用的窗口。Finder、备忘录等内置应用留在主窗口里           | 所有窗口都出来：内置应用共用一个页面和一份本地数据，拆开等于重写外壳，而这次要解决的是远程微信                     |
| 谁来连接网关       | 主窗口负责配对和连接，每个融合窗口凭一次性票据直接取画面           | 每个窗口各自配对：网关同一时间只接受一个桌面。由主窗口转发画面：多一道复制，主窗口一忙，全部窗口都会卡             |
| 安装版怎样获得允许 | Mac 安装版的来源 `tauri://localhost` 默认允许，配对码照常要输      | 要本人在「允许配对的桌面」里填：要填的是用户不认识的内部地址，也没有换来安全，因为浏览器里的网页得不到这个来源     |
| 剪贴板             | 放在阶段 2。Mica 里有单独的开关，默认关闭，由本人在被控端开启      | 开启远程窗口就带上剪贴板：剪贴板里常有密码和验证码，配对的桌面会在本人不知情时读到                                 |
| 远程弹出的新窗口   | 已勾选的应用自己弹出的窗口也要出现，例如来电。没有勾选的应用不出现 | 只显示点击带出来的窗口（现在的做法）：来电和提醒会看不到                                                           |

其余约定：

- **不扩大远程窗口的权限**：应用名单、只看或可操作、随时能停、不留存都按 [D-36](#d-36远程窗口的范围与授权边界)。融合模式只改变窗口摆在哪里。
- **来源不是身份**：本机的任何程序都能自称是安装版，这一点以前也一样，它们本来就能冒充正式桌面。挡住它们的是配对码，以及被控端本人另外开启的远程窗口和终端。
- **安装版能连哪里**：内容安全策略只多放开本机回环地址的明文连接。其他机器仍只能用 `https://` 和 `wss://`。
- **看得出是远程的**：融合窗口没有桌面的边框，所以菜单栏要一直能看到正在使用哪台电脑，并能从那里停止。断开后不能留下一张看着像在运行的画面。
- **声音不做**：包括接听微信的语音和视频。
- **自建 P2P 没有立项**：[D-41](#d-41从外网连接只用本人自己的-tailscale-或-cloudflare) 仍然有效。候选和解锁条件见[后续方向](future-requirements.md#候选方向)，比较见[评估](plans/2027-01-02-p2p-transport-research.md)。
