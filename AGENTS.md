# aiao-desktop 产品约定

遵循 [aiao-io/aiao 的 AGENTS.md](https://github.com/aiao-io/aiao/blob/fcdf6ee033cdcac0062c91829dc30669dbb0e14c/AGENTS.md)（平台仓库根；本仓库 2026-12-14 从它的前身 aiao-io/rxdb 拆出）的角色、代码哲学与铁律；本文件只补充本产品的目录边界与依赖规则。治理依据是[应用级需求与项目治理办法](requirements/application-governance.md)。

## 产品组成

本仓库的 Nx 项目共用需求前缀 `ADESK` 与 [requirements/](requirements/README.md)（产品级需求唯一真相源）。

| 目录           | Nx 项目                | tags                                                     | 说明                                                                 |
| -------------- | ---------------------- | -------------------------------------------------------- | -------------------------------------------------------------------- |
| `.`            | `aiao-desktop`         | `scope:aiao-desktop`                                     | 本地开发入口 `dev` 与开发导航、需求门禁、密钥扫描、聚合验证 `verify` |
| `apps/web`     | `aiao-desktop-web`     | `scope:aiao-desktop` `type:app` `layer:ui` `angular-app` | Angular 桌面（浏览器）                                               |
| `apps/e2e`     | `aiao-desktop-e2e`     | `scope:aiao-desktop` `type:e2e`                          | 对 web 正式构建跑的 Chromium 冒烟                                    |
| `apps/gateway` | `aiao-desktop-gateway` | `scope:aiao-desktop` `type:app` `layer:server`           | Node 网关运行时、CLI、回环管理页与 Tauri 网关安装包                  |
| `apps/tauri`   | `aiao-desktop-tauri`   | `scope:aiao-desktop` `type:app` `layer:ui`               | [Tauri 候选宿主与打包](apps/tauri/README.md)                         |
| `apps/site`    | `aiao-desktop-site`    | `scope:aiao-desktop` `type:app` `layer:ui`               | 桌面之前的介绍页，纯静态，单独部署                                   |

`apps/gateway` 是远程文件夹、远程窗口和远程终端用的 Node 网关。安装版 CLI 和[本机试用入口](apps/gateway/DEVELOPMENT.md#本机试用)共用 `src/core/`，后者直接从交互终端运行，不进安装包。仓库根 `package.json` 里固定版本的 `@anthropic-ai/claude-agent-sdk` 与 `ws` 只为网关而装；web、e2e 和浏览器构建不得导入网关模块或打入 SDK 可执行文件。

`apps/gateway/native` 是独立的 Tauri 网关 Mica，不是 `apps/tauri` 桌面宿主。通过独立 Node 进程复用 `src/core/`。Node 和 Claude Code 不打入 DMG，原生宿主优先复用兼容且签名可信的本机程序，缺失时按包内清单下载和校验。仅 `native-publish` 向 R2 上传校验过的网关安装包与摘要，web 提供下载链接，也可通过 `aiao-mica://configure` 提议公开的模型地址。地址需在 Mica 中确认，密钥不得进入桌面或链接。

Claude 编码（cladue）和未提交变更回显按 [D-37](requirements/decisions.md#d-37远程文件夹与远程应用是核心功能) 暂停：默认构建不带入口，代码、测试和数据保留。桌面用 `coding` 构建配置恢复，Mica 用 `AIAO_CODING=1`，见[恢复 Claude 编码](apps/gateway/DEVELOPMENT.md#恢复-claude-编码)。新的界面和说明不要再提它；非提不可的地方用 `apps/web/src/app/features.ts` 或 `apps/gateway/src/features.mts` 的 `CODING` 判断。

产品根 `gateway-test` 验证运行时，`gateway-browser-test` 在默认构建上跑 `scripts/gateway-browser/` 下的跨应用回归。编码的用例放在 `scripts/gateway-browser/coding/` 和 `overlay-host/coding/`，由 `gateway-coding-browser-test`、`gateway-coding-overlay-host-test` 在带编码的构建上跑，冒烟里的编码组由 `e2e-coding` 跑，都进 CI。管理页通过回环管理 API 配置本机服务。桌面继续通过独立的配对和会话协议连接网关。

## 依赖方向

```text
apps/e2e ──（只读构建产物 dist/apps/web）──> apps/web
apps/e2e ──（native-csp 只读取内容安全策略）──> apps/tauri
apps/web ──> 平台包（@aiao/rx、@aiao/rx-angular、@aiao/rx-adapter-sqlite-wasm（浏览器）、@aiao/rx-adapter-tauri（安装版）、@aiao/rx-plugin-tree、@aiao/rx-plugin-storage、@aiao/utils、@aiao/orbit）
apps/web ──（用户加载模型时）──> WebLLM 模型与编译程序下载源
apps/web ──（运行时，经 Orbit 的 iframe）──> 集成应用的线上地址（https://vscode.aiao.io）
apps/e2e ──（只读已安装 npm 包 @aiao/orbit 的 dist，拼替身应用）──> @aiao/orbit（源码在 aiao-io/aiao）
apps/e2e、scripts/gateway-browser/overlay-host ──（只读 AIAO_VSCODE_DIST 指向的正式产物）──> Aiao Code（在 aiao-io/aiao-vscode 仓库）
apps/web ──> 第三方库（@angular/*、rxjs、comlink、@xterm/*、@vivari/core、@mlc-ai/web-llm、@ui-sdk/angular、@ui-sdk/core、marked）
apps/gateway/native/ui ──（native-ui 本地打包）──> @ui-sdk/web、@ui-sdk/core
apps/tauri ──（打包时嵌入正式网页产物）──> apps/web
apps/tauri/engine-check ──（仅自检：起一个本机网关给安装包连）──> apps/gateway/src/core 与它的测试替身
apps/tauri ──（原生 SQLite 与文件体）──> aiao-rx-tauri crate（aiao-io/aiao 的 v0.1.0-rc.1 tag，Cargo git 依赖）
scripts/dev ──（本机开发导航）──> apps/gateway/src/core、apps/gateway/native/release.mjs（安装包的版本与路径）
scripts/gateway-browser ──（仅测试）──> apps/gateway、apps/e2e 的测试工具
apps/site ──（只有「进入桌面」的链接）──> 线上桌面 https://desktop.aiao.io
产品根 ──（implicitDependencies）──> apps/web、apps/e2e、apps/tauri、apps/gateway、apps/site
```

- e2e 不 import web 的源码，只对 web 的正式构建跑冒烟：`e2e` 目标依赖 `aiao-desktop-web:build`。改 web 时 `nx affected` 会带上 e2e 与产品根（需求文档链接到 web 的源码，产品根的需求门禁也要跑）。
- 系统数据存在本地 SQLite（[D-07](requirements/decisions.md#d-07系统数据存在本地-sqlite)）：web 从 npm 安装的平台包取用，类型检查读包里的 `dist/*.d.ts`（`tsconfig.base.json` 不设 paths 或 customConditions），`nx sync` 维护 tsconfig 的项目引用。实体只能经 RxDB 写入；新增实体登记在 `src/app/data/entities.ts`，初始数据登记在 `src/app/data/seeds.ts`。
- 目前没有产品私有包。出现跨应用共用的代码时，建 `packages/<name>`（`@aiao-desktop/<name>`，`private: true`），`pnpm-workspace.yaml` 与 `package.json` 的 `workspaces` 已含 `packages/*`，按治理办法在 `eslint.config.mjs` 补 `layer:domain` 的依赖约束。
- 集成应用（[D-10](requirements/decisions.md#d-10应用分三类登记在同一张表里)～[D-13](requirements/decisions.md#d-13aiao-code-用线上发布版本)）只经 Orbit 协议与桌面往来，web 不 import 集成应用的源码；入口登记在 `src/app/apps/registry.ts`，Orbit 的允许来源从登记表推导，不另写。冒烟不访问外网，集成应用用替身页面验证；`verify-aiao-code` 与 `verify-domains` 在 PR 的 CI 里跑本地模式，对线上站点的验收由每天一次的 `live-check.yml` 巡检。
- 网页构建包含 Maps 的 CARTO 底图 key，敏感密钥不得进入构建产物（[D-03](requirements/decisions.md#d-03只有前端敏感密钥不进产物)）。`aiao-desktop:audit-secrets` 扫描 web 的构建产物，CI 的 main job 会跑它。
- 终端依赖跨源隔离：托管 web 产物时必须返回 COOP `same-origin` 与 COEP `require-corp`（[D-05](requirements/decisions.md#d-05终端依赖跨源隔离)）；同时返回 `X-Frame-Options: SAMEORIGIN`，禁止其他站点把桌面嵌进 iframe（[D-16](requirements/decisions.md#d-16发布到-cloudflare-pages一键发布命令)）。集成应用的夹具服务器只带跨源隔离，不带防嵌入：桌面要嵌入它们。
- 本地开发的端口固定，统一登记在 [scripts/dev/services.mjs](scripts/dev/services.mjs)（[D-06](requirements/decisions.md#d-06本地开发用固定端口与开发导航)）。改端口时同步改 web 的 `serve`、`serve-static` 与产品根的 `dev`、`dev-dashboard`，`dev-test` 会校验它们一致。web 的 `serve` 先跑产品根的 `dev-ports`，这是唯一一条从子项目指向产品根的任务依赖，只用于开发时的端口检查。
- 开发导航（`scripts/dev/dashboard.mjs`）只在本地开发时运行、只监听 `127.0.0.1`，不进入 web 的构建产物，页面里不放任何密钥。
- 发布（[D-16](requirements/decisions.md#d-16发布到-cloudflare-pages一键发布命令)）：`scripts/deploy/` 只读 web 的构建产物，经 wrangler 发布到 Cloudflare Pages 项目 `aiao-desktop`；推送 `v*` tag 时由 [release.yml](.github/workflows/release.yml) 运行同一条命令，只发网页版。凭据只在发布者本机（wrangler 登录）和 GitHub 的 `production` 环境，不进仓库与产物，也不放仓库级 secrets。托管配置 `_headers`、`_redirects` 放在 `apps/web/public/` 随构建发布，响应头要与 `scripts/deploy/config.mjs` 的 `requiredHeaders` 一致（`deploy-test` 校验）：`_headers` 的 `/*`、`serve-static` 与冒烟的桌面静态服务器（`desktopHeaders`）三处同步改，web 的 `serve` 开发配置只带跨源隔离那两项（IDE 内置预览用 iframe 打开它）。全站规则里不放别的规则也会写的响应头（如 `Content-Security-Policy`）：Pages 会把同名响应头拼起来。发布脚本里的域名、时限与别名传播等待都登记在 `config.mjs`。新增要被 iframe 直接加载的 `.html` 时，在 `_redirects` 补一条 200 改写，否则 Pages 会把它 308 到无扩展名地址。
- 介绍页（[D-42](requirements/decisions.md#d-42介绍页与桌面分开部署桌面留在原地址)）：`apps/site/public` 不经构建直接部署，不写脚本、内联样式和外部资源（`_headers` 的内容安全策略会拦下）。它不能占用桌面的域名，那样用户会看不到自己的文件。改了登录、备份、退出登录或连接 Mac 的做法，同步改介绍页，只写已经发布的功能。

## 前端约定（可访问性）

规则来自 [ADESK-US-108](requirements/stories/desktop/ADESK-US-108-accessibility.md)；新代码照着写，否则会写回「看得见点不到」的老样子。

- **可聚焦**：可点击的元素必须能用 Tab 键到、用 Enter / 空格触发。优先用原生 `<button>`；自绘元素写 `role` 加 `tabindex="0"`，并同时处理 Enter 与空格，两者都要 `preventDefault()`：处理时焦点若移到别的按钮上，同一次按键会接着把那颗按钮按下去。**显式写出 `tabindex="0"`**：WebKit（Safari）在 macOS 默认设置下，Tab 只会停在带显式 tabindex 的元素和输入框上，没写 tabindex 的原生按钮也会被跳过。
- **不要再写 `tabindex="-1"` 来绕 lint。** `interactive-supports-focus` 只检查「有没有 tabindex」，写 `-1` 能过 lint，元素却不在 Tab 顺序里，键盘用户到不了它。`-1` 只有三种正当用途，用的地方要在旁边写明：脚本聚焦的容器（窗口、浮层容器）；roving tabindex 的非停靠项（整组只有一个 `tabindex="0"`，方向键移动选择，如 Finder 的条目）；由 `aria-activedescendant` 管理的选项与弹出菜单里的项（聚焦搜索的结果、`MenuList`）。
- **焦点环**用 `:focus-visible`：只在键盘操作时出现，鼠标点击不出现。全局默认样式在 `styles.scss` 的「键盘焦点环」一节（优先级为 0，组件自己写的焦点样式直接覆盖它）；不要用 `:focus` 画环，也不要写 `outline: none` 去掉它而不补替代样式。
- **名称与角色**：图标按钮必须有 `aria-label`；装饰性 SVG 必须 `aria-hidden="true"`（`appIcon` 指令已自带）；自绘部件按 WAI-ARIA 给角色与状态（菜单 `menu` / `menuitem`、开关 `switch` + `aria-checked`、列表 `listbox` / `option`、滑块 `slider`）。窗口是 `role="dialog"`、名称是窗口标题，后台窗口 `aria-hidden`（不用 `inert`：它会让鼠标点后台窗口无法把它调到前台）。
- **浮层**（启动台、聚焦搜索、通知中心、阻断界面）打开时焦点进入浮层、Tab 不漏到下面的桌面、关闭时焦点回到打开它的元素：加 `FocusTrap` 指令（`src/app/shared/focus-trap.ts`）。弹出菜单与面板走 `PopoverService`：键盘打开的传 `focus: true`，`onClose` 带着关闭原因（Esc、Tab、执行命令、点外面……）决定焦点去哪里。盖住整个桌面的东西（锁屏、开机画面、阻断界面）出现时，桌面层整体 `inert`。
- 新增交互界面时，在冒烟的 `a11y` 检查组里补无障碍树（role / name）与纯键盘路径的检查项；真实 VoiceOver 的走查清单、判定口径与结论见 [apps/e2e/VOICEOVER.md](apps/e2e/VOICEOVER.md)；改了焦点管理或外壳组件后，手动触发 [aiao-desktop-voiceover 工作流](.github/workflows/aiao-desktop-voiceover.yml)。
- **读屏的时序**：移焦点到窗口之前，先同步去掉窗口的 `aria-hidden`（`WindowFrame.syncAriaHidden`），读屏对隐藏节点上的焦点事件不出声。焦点只移一次、直接到最终位置，到达时内容已经渲染好：紧挨着的两次移动，或到达后内容整体换掉，都会打断正在念的标题。`role="status"` 只给用户需要立刻知道的结果；随数据自己变化的文字（条数、剩余空间）不做实时区域，会盖掉正在念的内容。

## 需求

- 故事编号 `ADESK-US-XXX`、史诗 `ADESK-EPIC-XXX`，约定见 [requirements/CONVENTIONS.md](requirements/CONVENTIONS.md)。
- 改动可见行为时同步改冒烟（[apps/e2e/src/smoke.mjs](apps/e2e/src/smoke.mjs)），并在故事的验收证据里指向对应检查项。
- 平台能力用 `capabilities: [rx:US-XXX]` 引用，不复制根故事。

## 常用命令

在仓库根执行，先切 Node 26。CI（[.github/workflows/ci.yml](.github/workflows/ci.yml)）跑各项目的 `format` / `lint` / `typecheck` / `test` / `build`、默认的 Chromium 冒烟 `e2e` 与 fixtures 组、初始工作区校验、网关浏览器用例与 Docker 终端实测、Aiao Code 组和 Tauri 的 Rust 单测；要真机、GPU、真人操作或凭据的验收脚本，以及 Firefox / WebKit 冒烟，按需在本机跑，不进 CI，逐项原因见 ci.yml 头注释（浏览器范围的决定见 [D-19](requirements/decisions.md#d-19只验收桌面-chrome)）：

```bash
pnpm dev                                    # 本地开发（即 pnpm nx dev aiao-desktop）：开发服务器 http://localhost:4410 + 开发导航 http://127.0.0.1:4412/
pnpm nx run aiao-desktop:verify             # 全部门禁：需求、门禁与开发脚本测试、lint、typecheck、build、冒烟、密钥扫描
pnpm nx serve aiao-desktop-web              # 只起开发服务器 http://localhost:4410（带跨源隔离响应头）
pnpm nx run aiao-desktop-web:serve-static   # 正式构建后在 http://127.0.0.1:4411 预览
pnpm nx run aiao-desktop-e2e:e2e            # 正式构建上的 Chromium 冒烟（按检查组拆分，只跑一组：`node src/smoke.mjs --group=<组名>`，列出组名：`--list`）
pnpm nx run aiao-desktop-e2e:e2e-firefox    # Firefox / WebKit 上的冒烟：D-19 之下保留的可选诊断，不进 CI、不是支持承诺；确实不能通过的项登记在 apps/e2e/src/baseline/limitations-<引擎>.json（写明档位与原因，通过了的限制算过期）
pnpm nx run aiao-desktop-e2e:e2e-webkit     # 同上
pnpm nx run aiao-desktop-e2e:verify-saltline   # 本机 Chrome（有 GPU）里的游戏实测，不进 CI
pnpm nx run aiao-desktop-e2e:verify-keyboard   # 本机真实键盘实测（要有人按键），不进 CI
pnpm nx run aiao-desktop-e2e:verify-voiceover  # 真实 VoiceOver 走查：会接管前台并要求自动化授权，只在 aiao-desktop-voiceover 工作流的 runner 上跑，不在自己的机器上跑
pnpm nx run aiao-desktop-e2e:verify-aiao-code  # 线上验收（要外网，--desktop-url 验已发布的桌面），不进 CI；应用有控制台错误即判失败
pnpm nx run aiao-desktop:deploy             # 一键发布到 Cloudflare Pages（--dry-run 只检查，--preview 发到 Preview 分支）
pnpm nx serve aiao-desktop-site             # 介绍页 http://127.0.0.1:4415；检查用 test 与 browser-test，部署用 deploy
pnpm nx run aiao-desktop-tauri:tauri-candidate # 本机原生候选包，安装与真实设备验收另跑
```
