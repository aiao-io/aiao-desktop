# aiao-desktop

浏览器里的 macOS 风格桌面，用 Angular 实现：开机与锁屏、菜单栏、Dock、窗口管理、启动台、聚焦搜索、通知中心，以及启动台里的内置应用，其中「几猫3A大作」是随桌面发布的单文件 3D 游戏。独立部署的 B/S 应用以微前端方式接入，经 `@aiao/orbit` 运行在桌面的窗口里，第一个是 Aiao Code（<https://vscode.aiao.io>）。终端用 [Vivari](https://vivari.run) 在页面里运行 Node、npm、Bun 与 Python。桌面本身不依赖服务端：系统数据（磁盘目录树、系统设置与各内置应用的数据）存在浏览器本地的 SQLite 里（`@aiao/rx`），文件体由 storage 插件放在 OPFS，刷新后都还在，磁盘工具的「抹掉」把磁盘卷恢复成初始内容。数据只在当前浏览器的这个站点（Origin）下：清除站点数据、换浏览器或换域名都看不到原来的数据；要保留或带走，先在磁盘工具里导出备份（最大 256 MiB，不含远程应用数据、游戏存档、终端运行时映像与账户凭证），再到同版本的桌面恢复（[ADESK-US-111](requirements/stories/desktop/ADESK-US-111-backup-and-storage-health.md)）。终端打开时把磁盘复制进 Vivari，Finder 与终端看到并修改的是同一块磁盘。界面语言跟随系统，中英双语、英文回退，可在「系统设置 → 语言与地区」即时切换（[ADESK-US-132](requirements/stories/desktop/ADESK-US-132-desktop-i18n.md)）。

本仓库的 Nx 项目共同组成一个产品，按[应用级需求与项目治理办法](requirements/application-governance.md)管理。产品需求、决策与验收台账见 [requirements](requirements/README.md)，目录边界与依赖规则见 [AGENTS.md](AGENTS.md)。

## 从终端打开 Aiao Code

在 Aiao Desktop 的终端进入用户主目录下的项目文件夹，运行 `code .`。打开的是当前目录，不是 Aiao Code 记住的项目。保存直接写回桌面原文件，不复制项目或自动执行 `git init`。在已有 Git 仓库里保存后，终端的 `git diff` 能读到改动。

## 结构

| 目录                         | Nx 项目                | 运行时                        | 职责                                                                                                                 |
| ---------------------------- | ---------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| [apps/web](apps/web)         | `aiao-desktop-web`     | 浏览器（Angular）             | 桌面外壳、窗口管理与内置应用；构建输出到 `dist/apps/web`                                                             |
| [apps/e2e](apps/e2e)         | `aiao-desktop-e2e`     | Node + Chromium（Playwright） | 对 web 的正式构建跑冒烟，外网请求全部拦截                                                                            |
| [apps/gateway](apps/gateway) | `aiao-desktop-gateway` | Node / Tauri                  | 可选的本机或远程网关，提供[交互终端试用](apps/gateway/DEVELOPMENT.md#本机试用)与[独立安装包](apps/gateway/README.md) |
| [apps/tauri](apps/tauri)     | `aiao-desktop-tauri`   | Tauri                         | 候选原生宿主与打包                                                                                                   |
| [apps/site](apps/site)       | `aiao-desktop-site`    | 静态页面                      | 桌面之前的介绍页，说明怎么用，点「进入桌面」打开桌面；单独部署                                                       |
| 产品根（本目录）             | `aiao-desktop`         | —                             | 本地开发入口与开发导航、需求门禁、密钥扫描，以及一次跑完全部门禁的 `verify`                                          |

## 本地开发

在仓库根启动本地开发环境，先切 Node 26：

```bash
pnpm dev
```

它等同于 `pnpm nx dev aiao-desktop`：先检查固定端口，再启动支持热更新的开发服务器，就绪后自动打开[开发导航](http://127.0.0.1:4412/)。导航页集中展示服务入口与实时状态（是否运行、跨源隔离响应头是否齐全）、常用命令（一键复制）、在 VS Code 中打开的文档与源码，以及当前检出位和分支。

| 服务           | 地址                   | 说明                                                                                   |
| -------------- | ---------------------- | -------------------------------------------------------------------------------------- |
| 开发导航       | http://127.0.0.1:4412/ | 随 `nx dev` 启动                                                                       |
| Web 开发服务器 | http://localhost:4410  | 随 `nx dev` 启动，也可单独 `pnpm nx serve aiao-desktop-web`；`?boot=0` 跳过开机动画    |
| 正式构建预览   | http://127.0.0.1:4411  | 按需 `pnpm nx run aiao-desktop-web:serve-static`，先正式构建，不随代码热更新           |
| 开发网关       | http://127.0.0.1:4413  | 有模型配置和固定配对码时随开发导航启动，配对目标为 Web 开发服务器                      |
| 介绍页         | http://127.0.0.1:4415  | 按需 `pnpm nx serve aiao-desktop-site`，改文件后刷新即可；「进入桌面」打开的是线上桌面 |

开发服务器和开发导航的端口被占用时，启动阶段会报错。网关端口被占用时，导航页会显示网关状态，其他开发入口仍可用。固定端口统一登记在 [scripts/dev/services.mjs](scripts/dev/services.mjs)。

- 无需自动打开浏览器：`AIAO_DEV_OPEN=false pnpm dev`。
- 交互终端默认使用 Nx TUI，可切换查看各服务日志；`pnpm dev --tui=false` 输出普通日志。
- Ctrl-C 停止全部服务。
- 开发服务器里的「下载 Mica」给的是本机按当前源码版本打好的安装包，不是线上已发布的版本。先用 `pnpm nx run aiao-desktop-gateway:native-pack` 打包，改了 Mica 后要重新打。正式构建和正式构建预览仍下载线上版本。

开发服务器与正式构建预览都返回跨源隔离所需的 COOP / COEP（终端才能启动 Vivari）；正式构建预览还返回与生产一致的防嵌入 `X-Frame-Options: SAMEORIGIN`，开发服务器不带它（IDE 内置预览用 iframe 打开 localhost）；开发服务器的 production 配置两者都不带。开发导航只监听 `127.0.0.1`，仅接受本机 Host，独立于 Web 构建产物。

网关读取仓库根目录私有 `.env` 中的 `BASE_URL`、`KEY` 和 `AIAO_GATEWAY_PAIRING_CODE`，也支持 `AIAO_CODING_MODEL_ENV` 指定的配置文件或操作者终端中的模型环境变量。开发网关默认在 `~/Documents/GitHub` 中发现 Git 项目，目录不存在时会自动创建。需要连接单个工作树时，通过 `AIAO_CODING_WORKTREE` 指定绝对路径。配对码在开发导航中按需显示和复制。打开 Web 桌面的「设置 → 远程目标」，登记网关地址并勾选「文件管理」，再到顶栏「网关」输入配对码，之后刷新会自动连接。启动前用 `AIAO_SHARED_FOLDERS`（只读）或 `AIAO_SHARED_FOLDERS_WRITABLE`（可读写）指定要共享的文件夹，就能在 Finder「网络」里打开。Claude 编码暂停提供，要用它得换成带编码的构建，见[恢复 Claude 编码](apps/gateway/DEVELOPMENT.md#恢复-claude-编码)。

终端资源随构建发布：构建和启动开发服务器会先运行 `aiao-desktop-web:prepare-vendor`，准备 npm/npx、pnpm、Yarn、Corepack、TypeScript 7、Python 3.14 / pip、Ruff 与 SQLite。Python 常用库与传递依赖同源托管，首次命令或 import 时加载，不进入桌面首屏。首次准备需要 npm registry、Pyodide CDN、PyPI 文件服务网络和宿主 `tar`；后续校验并复用 `node_modules/.cache/aiao-desktop/vivari/vendor`。版本、资源格式与兼容边界见[终端资源说明](scripts/vivari/README.md)。Yarn 的 `--version` 存在 Vivari 上游退出日志问题，版本查询可用 `yarn versions --json`。

Bun 可在终端执行 `bun app.ts`、`bun run <script>`、`bun add <package>` 和 `bun repl`，`bunx` 复用 npm/npx。Python 可执行 `python app.py`、`python -c "..."`、`python3` 与交互式 `python`；`pip` 安装的包在同一项目目录的脚本和 REPL 中都可导入。REPL 退出后文件回写到共享磁盘，脚本里的 `input()` 等待完整一行。Bun 由 Vivari 提供兼容实现，Python 使用 CPython WASM，兼容范围见终端资源说明。

本地开发自动连接 `@aiao/rx-devtools`，安装平台仓库的 [AiaoRX DevTools 浏览器扩展](https://github.com/aiao-io/aiao/blob/fcdf6ee033cdcac0062c91829dc30669dbb0e14c/apps/rx-devtools-extension/README.md) 后即可检查桌面数据库与实体。仅 `development` 构建启用；正式构建与正式构建预览均不加载连接器，冒烟会检查生产 JavaScript 里没有 DevTools 代码、页面没有 DevTools 全局入口。

## 验证

```bash
pnpm nx run aiao-desktop:verify
```

它会跑需求门禁及其测试、密钥扫描及其测试、开发与发布脚本的测试、web 的 lint / typecheck / build / 逐文件覆盖率、e2e 的 lint / 脚本测试 / 夹具自检 / 初始工作区校验 / Chromium 冒烟，以及网关的 lint / typecheck / 测试 / 浏览器用例和 Tauri 的 lint / 脚本测试；完整清单见 [project.json](project.json) 的 `verify` 目标。单独跑冒烟用 `pnpm nx run aiao-desktop-e2e:e2e`。首次运行前用 `pnpm exec playwright install chromium` 安装完整浏览器和无头 Shell，不要只装 Shell。冒烟覆盖的行为见 [ADESK-US-101](requirements/stories/desktop/ADESK-US-101-desktop-shell-baseline.md)。

`verify` 里的 `aiao-desktop-e2e:e2e-aiao-code-files` 与 `aiao-desktop:gateway-overlay-host-test` 要 Aiao Code 的正式构建。Aiao Code 在独立仓库 [aiao-io/aiao-vscode](https://github.com/aiao-io/aiao-vscode)：在那边 `pnpm nx run aiao-vscode:build`，再用 `AIAO_VSCODE_DIST=<aiao-vscode 检出>/apps/aiao-vscode/dist/browser` 指过来；没设置时这两组直接报错，不跳过。CI 的 `e2e (aiao code)` job 按 [ci.yml](.github/workflows/ci.yml) 里钉住的提交现检出现构建。

默认自动门禁串行使用完整的无头 Chromium 和虚拟音频输出，仍跑全部默认检查组，包括播放进度、波形、录音编码和工作区读回。直接运行默认使用真实游戏；CI 仍通过 `E2E_GAME_STANDIN=1` 走原有的生命周期替身，不算真帧验收。虚拟音频输出不验证扬声器发声或物理麦克风。要用无头 Shell 对照，或打开本机 Chrome 检查真实设备，使用 `diagnostic` 配置：

```bash
pnpm nx run aiao-desktop-e2e:e2e -- --group=music-playback,media-shelves,voice-recording
pnpm nx run aiao-desktop-e2e:e2e:diagnostic -- --group=music-playback
pnpm nx run aiao-desktop-e2e:e2e:diagnostic -- --headed --channel=chrome --group=music-playback
```

已立项需求的验收结果见[状态总览](requirements/status-overview.md)和[验收台账](requirements/verification-report.md)；首批 22 条故事的[原始证据](requirements/evidence/2026-11-14/README.md)在 2026-11-14 目录，之后的证据按日期或故事编号归档，从台账进入。本轮按用户要求[只验收桌面 Chrome](requirements/decisions.md#d-19只验收桌面-chrome)；默认自动回归使用 Chromium，真实 Chrome 的高依赖能力记录单独归档。当前源码已包含应用目录与Dock管理、运行时懒加载、跨标签页同步、升级保护和布局恢复；真实物理键盘（[US-107](requirements/stories/desktop/ADESK-US-107-shell-interaction-coverage.md)）已于 2026-11-15 逐项记录，真实 VoiceOver 播报（[US-108](requirements/stories/desktop/ADESK-US-108-accessibility.md)，由工具在 macOS runner 上驱动）已于 2026-12-24 验收；两项历史基线流程例外已按 [D-20](requirements/decisions.md#d-20接受两项回溯基线例外并批准本次正式发布) 接受，正式发布已于 2026-11-14 上传并通过线上复验。仍在进行的是安装版（US-010～012）与远程部分：远程文件夹、远程窗口、终端和配对（US-210、215、219、220、223～227）；Claude 编码与回显（US-213、214）已暂停。Safari、Firefox与WebKit的已有结果保留为历史或可选诊断。

本机专项验收入口，按需在本机跑。其中只有 `verify-domains` 另在 GitHub Actions 上跑：PR 的 CI 跑本地模式（`--local`），[live-check.yml](.github/workflows/live-check.yml) 每天巡检线上域名；其余不进 CI：

```bash
pnpm nx run aiao-desktop-e2e:e2e-firefox      # 可选诊断（D-19），不是支持承诺
pnpm nx run aiao-desktop-e2e:e2e-webkit       # 可选诊断（D-19），不是支持承诺
pnpm nx run aiao-desktop-e2e:verify-saltline
pnpm nx run aiao-desktop-e2e:verify-keyboard
pnpm nx run aiao-desktop-e2e:verify-domains
pnpm nx run aiao-desktop:inspect-live
```

Firefox / WebKit 两条是[D-19](requirements/decisions.md#d-19只验收桌面-chrome)之下保留的可选诊断：本轮只验收桌面 Chrome，所以它们不进 CI，结果不改变支持范围；其中少数无法确定来源的控制台信息（应用自己捕获后打印的 `NetworkError…`、`Load failed`）仍按外网被拦截的噪音忽略，默认的 Chromium 冒烟则一律按来源判定。键盘脚本需要操作者用手按键；读屏按[VoiceOver清单](apps/e2e/VOICEOVER.md)保留真实播报。`inspect-live`只读核对项目的 pages.dev 地址和 [config.mjs](scripts/deploy/config.mjs) 登记的自定义域名。它比较普通请求与 Chromium 请求头下的入口原始字节，边缘改写会使检查失败；不替代真实 Chromium 验收或本次 `deploy` 对账。

## PWA 安装与离线使用

正式构建支持通过桌面 Chrome 的安装入口安装为 **Aiao Desktop** 独立窗口。本地验证先运行：

```bash
pnpm nx run aiao-desktop-web:serve-static
```

打开 `http://127.0.0.1:4411`。生产部署使用 HTTPS，并保留 `_headers` 中的 COOP / COEP 与 Service Worker 缓存规则。`pnpm nx serve aiao-desktop-web` 默认是开发构建，不注册 Service Worker。

首次联网打开后，Worker 在应用稳定时注册（最长等待 30 秒）。普通标签页只预缓存桌面骨架并暖入口 JS/CSS；尚未打开的应用不会后台全量下载。安装 PWA 或在独立窗口中联网打开时，桌面才在后台缓存内置应用代码、SQLite WASM 和图标，并补缓存接管前已经加载的壁纸，不批量下载其他壁纸。

离线前先给安装版留出联网下载时间：桌面资源缓存完成后，可以离线重开桌面、首次打开已缓存的内置应用并读取本地文件夹、备忘录和设置。外网内容及集成应用仍需要网络；终端 assets/vendor、媒体与同源游戏在使用时缓存，未下载过的资源不能离线首次使用。

打开或刷新页面时检查更新，在后台下载新版，当前窗口不会被强制刷新。Worker 准备好新版后，下一次刷新或重新打开才会切换；独立窗口在联网时补齐新版桌面资源，SQLite 与 OPFS 数据继续保留。PWA 与同源浏览器标签页共用站点数据；安装不会复制、迁移或备份数据。

正式构建回归：`pnpm nx run aiao-desktop-e2e:e2e --group=pwa`。图标源文件是 `apps/web/public/icons/desktop.svg`，修改后运行 `pnpm nx run aiao-desktop-web:pwa-icons`。验收边界见 [ADESK-US-009](requirements/stories/platform/ADESK-US-009-pwa.md)。

## 接入集成应用

桌面里的应用分三类：系统入口（启动台、废纸篓）、内置应用（本目录的 Angular 组件）与集成应用（独立部署的 B/S 应用），都登记在 [registry.ts](apps/web/src/app/apps/registry.ts) 里（[D-10](requirements/decisions.md#d-10应用分三类登记在同一张表里)）。集成应用经 [`@aiao/orbit`](https://github.com/aiao-io/aiao/blob/fcdf6ee033cdcac0062c91829dc30669dbb0e14c/packages/orbit/README.md) 在窗口的 iframe 里运行，每个窗口一个实例（[D-11](requirements/decisions.md#d-11集成应用经-orbit-隔离运行)）。

一个 B/S 应用要接入桌面，应用这一侧要做三件事（[D-12](requirements/decisions.md#d-12集成应用的接入契约)）：

1. **托管响应头**：入口是 HTTPS 地址；文档响应带 `Cross-Origin-Embedder-Policy: require-corp`（或 `credentialless`）与 `Cross-Origin-Resource-Policy: cross-origin`。桌面为了终端处于跨源隔离，缺了 CORP 的文档会被浏览器直接拦下。
2. **握手与就绪**：在路由与业务初始化之前连接桌面，真实渲染完成后报告就绪，启动失败时报告原因：

   ```ts
   import { connectOrbitClient } from '@aiao/orbit/client';

   const orbit = await connectOrbitClient(); // 不在桌面里时为 undefined，照常独立启动
   await startApp();
   orbit?.ready(); // 启动失败时改为 orbit?.fail(原因)
   ```

   握手令牌取自应用自己的地址参数，嵌入方自己就能指定，不是秘密：任何站点都能嵌入应用并扮演桌面。只接受特定桌面的应用在连接时传 `acceptHostOrigin`（按浏览器给出的来源判定，可以放行本机任意端口），不被接受的来源发来的握手一律忽略、最终超时失败；要信任宿主时以 `orbit.context.hostOrigin`（来自浏览器，不是宿主自报）为准。Aiao Code 两者都用：只接受登记的桌面来源，并据此决定是否让桌面代办 GitHub 授权。

3. **能力边界**：不做整页导航（Orbit 视为失败，要用 history 路由）；不依赖弹窗、`alert` / `confirm`（sandbox 不放行），也不依赖 `showOpenFilePicker()`、`showDirectoryPicker()` 这类文件句柄 API（跨源 iframe 里浏览器拒绝，抛 `SecurityError`）；数据留在应用自己的来源里。普通 `<input type="file">` 不在这条限制里：Aiao Code 的本机文件夹输入已在本地正式构建的桌面里验收（[ADESK-US-208](requirements/stories/application/ADESK-US-208-aiao-code-file-copy.md) #5），其他用法先在桌面里实测再依赖。

自带标题栏的应用可以用**透明窗口**（[D-14](requirements/decisions.md#d-14透明窗口与窗口接口参考-tauri)，参考 Tauri）：登记表写 `frame: 'transparent'`，应用自己画标题栏与红黄绿，用 `@aiao/orbit/window` 调用桌面的窗口操作：

```ts
import { getCurrentWindow } from '@aiao/orbit/window';

const appWindow = orbit && getCurrentWindow(orbit); // 不在桌面里或桌面没给窗口时为 undefined
if (appWindow?.state.frame === 'transparent') {
  // 标题栏元素加 data-orbit-drag-region（其中的按钮、输入框自动挖空），红黄绿调用 close / minimize / toggleMaximize
  appWindow.trackDragRegions(document);
  await appWindow.setDecorations(false); // 隐藏桌面的标题栏，就绪时生效
}
orbit?.ready();
```

桌面在加载中与失败时始终画自己的标题栏；应用不调用 `setDecorations(false)` 就保持标准窗口。窗口状态（是否在前台、是否缩放）经 `appWindow.state` 与 `onStateChange` 获得。

应用还可以经 `@aiao/orbit/desktop` 使用桌面的统一系统能力（窗口、菜单、打开应用、外观……，[ADESK-US-206](requirements/stories/application/ADESK-US-206-lazy-app-runtime-and-host-capabilities.md)）：`getDesktop(orbit)` 拿到能力，失败时抛带稳定错误码的 `DesktopError`；请求、错误码表、协议版本与限额见 [Orbit 的协议文档](https://github.com/aiao-io/aiao/blob/fcdf6ee033cdcac0062c91829dc30669dbb0e14c/packages/orbit/README.md#桌面能力)。能力**默认拒绝**，逐项在清单的 `capabilities` 里声明；应用声明的协议版本高于桌面支持的版本时，窗口显示不兼容的原因，应用也收到明确的错误。

桌面这一侧在登记表加一项 `kind: 'web'` 的应用：名称、图标、窗口尺寸，以及入口地址、版本标识、要授予的浏览器权限（例如 `cross-origin-isolated; clipboard-write`）、授予的系统能力 `capabilities` 与就绪时限。浏览器权限（`allow`）与系统能力（`capabilities`）是两层，对 clipboard 的声明必须一致（只授一层，桌面启动即失败）。Orbit 的允许来源从登记表推导；登记项不合规时桌面启动即报错。冒烟拦截全部外网请求，用替身应用验证桌面这一侧；集成应用本身用它自己的线上验收脚本，Aiao Code 的是 `pnpm nx run aiao-desktop-e2e:verify-aiao-code`（默认要外网；PR 的 CI 用钉住提交的 Aiao Code 构建跑本地模式 `--vscode-dist`，线上由 [live-check.yml](.github/workflows/live-check.yml) 每天巡检）。

## 内置游戏

「几猫3A大作」是一个单文件的 3D 射击游戏：[apps/web/public/saltline.html](apps/web/public/saltline.html) 打包了 three.js 与音效，随桌面构建原样发布到产物根目录。它登记为内置应用 `saltline`，窗口里的 iframe 用相对地址加载它，与桌面同源，不经 Orbit，所以游戏自己的指针锁定、全屏、手柄与设置照常可用（[D-15](requirements/decisions.md#d-15随桌面发布的单文件游戏在同源-iframe-里运行)）。

更新游戏只要替换这个文件，格式化工具不碰它。它不能引用外部资源，否则会被桌面的 COEP 拦下，单测会检查这一条。冒烟用的无头 Chromium 只有软件 WebGL，游戏每秒约 1 帧，整个页面跟着变慢，所以冒烟用替身页验证窗口行为，只单独启动一次真游戏（[ADESK-US-103](requirements/stories/desktop/ADESK-US-103-saltline-game.md)）。

## 托管要求

产物是纯静态文件。托管方必须对所有响应返回 `Cross-Origin-Opener-Policy: same-origin` 与 `Cross-Origin-Embedder-Policy: require-corp`，否则终端无法启动（[D-05](requirements/decisions.md#d-05终端依赖跨源隔离)）；还要返回 `X-Frame-Options: SAMEORIGIN`，其他站点不能把桌面嵌进 iframe（[D-16](requirements/decisions.md#d-16发布到-cloudflare-pages一键发布命令)）。壁纸、地图、天气等外网内容拿不到时应用照常可用（[D-04](requirements/decisions.md#d-04外网内容可缺失)）。线上部署在 Cloudflare Pages，见下一节。

## 发布

发布到 Cloudflare Pages 项目 `aiao-desktop`（[D-16](requirements/decisions.md#d-16发布到-cloudflare-pages一键发布命令)），生产地址 <https://aiao-desktop.pages.dev>。在仓库根执行，先切 Node 26：

```bash
pnpm nx run aiao-desktop:preflight-production # 只读核对 Pages 生产部署与项目域名
pnpm nx run aiao-desktop:deploy            # 发布到生产
pnpm nx run aiao-desktop:deploy --dry-run   # 只构建并检查产物，打印将执行的命令，不发布
pnpm nx run aiao-desktop:deploy --preview   # 发布到 Preview 分支（https://preview.aiao-desktop.pages.dev），不动生产
```

在本机发布，首次使用要登录 Cloudflare：`pnpm exec wrangler login`（账号需要 Pages 权限）。登录信息只在本机，不进仓库，也不进构建产物；项目还不存在时命令会自动新建。

登录了多个 Cloudflare 账号时，要先指定项目所在的账号，否则命令会停下。先列出账号编号，再逐个查，列得出 `aiao-desktop` 的就是：

```bash
pnpm exec wrangler whoami
CLOUDFLARE_ACCOUNT_ID=<账号编号> pnpm exec wrangler pages project list
```

然后在同一个终端里 `export CLOUDFLARE_ACCOUNT_ID=<账号编号>`，再跑发布命令。账号编号和账号名不要写进仓库。

### 打 tag 发布

main 上的提交通过 CI 后，打一个 `v*` tag 并推送，[release.yml](.github/workflows/release.yml) 就把网页版发布到生产：

```bash
git fetch origin
git tag -a v1.0.0 origin/main -m "v1.0.0"
git push origin v1.0.0
```

- 提交不在 main 上，或 CI 没有通过，都会拒绝发布。CI 还没跑完就打了 tag，等它通过后在那次运行里点 Re-run failed jobs，不用重新打 tag。
- `v1.0.0-rc.1` 这类写法同样会发到生产。要先看预览，在本机用 `--preview`。
- 给较早的提交打 tag 会把线上换回旧版本，先看下面的「回滚」。
- 发布任务失败时先看日志：出现「已上传」说明新版本已经在线，只是线上核对没过。查明原因前不要重跑，重跑会再发布一次。
- Mica 和 Tauri 安装包不随 tag 发布。

第一次使用前，仓库管理员在 GitHub 的 Settings → Environments 里新建 `production`：

1. Deployment branches and tags 选 Selected branches and tags，只加一条 tag 规则 `v*`。
2. 勾选 Required reviewers，填批准发布的人。批准之前不会构建和上传。
3. 在 Environment secrets 里加 `CLOUDFLARE_API_TOKEN` 和 `CLOUDFLARE_ACCOUNT_ID`。Token 在 Cloudflare 面板新建，权限只给 Account → Cloudflare Pages → Edit，并限定到项目所在的账号；账号编号的查法见上文。

### 发布介绍页

介绍页与桌面分开发布，不随 `v*` tag 走，也不会动到桌面（[D-42](requirements/decisions.md#d-42介绍页与桌面分开部署桌面留在原地址)）。在本机登录 Cloudflare 后运行：

```bash
pnpm nx run aiao-desktop-site:deploy
```

它先跑介绍页的检查，再部署 Worker `aiao-desktop-site`。线上地址是 https://desktop-site.aiao.io ，写在 [wrangler.jsonc](apps/site/wrangler.jsonc) 的 `routes` 里，不能改成 `desktop.aiao.io`。

### 发布命令做了什么

命令按顺序做这些事，任何一步失败就停下并以非零退出：

`preflight-production` 与上传前共用 Pages 核对流程。只读命令要求项目已有生产部署，并核对回滚点和域名绑定。`deploy` 和 `preflight-production` 都可附加 `--previous-index-sha256=<独立留存的旧版入口摘要>`，再核对旧版入口字节。

要发布已经通过门禁的候选，先从独立验收记录取得完整产物摘要，再对冻结候选执行：

```bash
pnpm nx run aiao-desktop:deploy --excludeTaskDependencies -- --dry-run "--expected-artifact-sha256=$VERIFIED_ARTIFACT_SHA256"
```

这一用法只适用于已完成正式构建、密钥扫描和产品门禁，且把原字节放在 `dist/apps/web/browser` 的隔离工作树。`--excludeTaskDependencies` 防止再次构建，即使仅 `ngsw.json` 时间戳变了也会被拒绝。不要从这次 dry-run 的输出反抄事前摘要。获得发布授权以后，保留摘要参数、移除 `--dry-run` 才会发布。

1. Nx 先完成 web 的正式构建与 `audit-secrets`。
2. 检查产物：有 `index.html`、`ngsw.json`、`ngsw-worker.js` 与 `_headers`。PWA 版本清单必须覆盖入口，每个缓存分组列出的相对站点路径都须存在于产物，缓存摘要与其实际字节一致。此检查不改写清单或时间戳。`_headers` 的 `/*` 规则里 COOP / COEP / X-Frame-Options 各恰好一次。完整产物 SHA-256 以相对路径排序的 `[{path,size,sha256}, …]` 的紧凑 JSON（UTF-8）计算；指定 `--expected-artifact-sha256` 时先比对，不符就不复制、不访问 Pages。实际发布还会把清单内文件复制到私有临时目录，核对全部字节数与 SHA-256，并重新扫描副本的密钥。逐文件指纹保存在内存中，用于上传后的线上对账。dry-run 到产物及摘要检查为止。
3. 首次生产发布可新建 Pages 项目。已有生产部署时，核对其编号、独立地址、所属项目、生产分支和自定义域名绑定，并记录回滚点。提供旧版入口摘要时，普通及 Chromium 请求头下的旧版入口都必须匹配该摘要，依此核对独立地址、生产别名和所有绑定域。Preview 独立发布。
4. `wrangler pages deploy` 只上传上述副本，结束后清理；结构化输出的部署 UUID 必须与独立地址对应，不能指回上一版回滚点。返回身份不符时先查 Pages 面板，不核对错误地址或直接重试。验证后日志打印本次上传的入口 SHA-256。分支显式给 `main`，在功能分支上执行也不会误发到 Preview。wrangler 子进程有时限（查询 5 分钟，上传 10 分钟），网络停滞时终止整个进程组并失败，信息提醒到 Pages 面板核对是否已产生部署。
5. 线上对账：部署地址的每个文件与实际上传副本的字节数、SHA-256 一致且都带上述响应头，要求立即一致；生产 Pages 别名、已绑定的自定义域名与 Preview 别名（仅在对应环境检查）核对入口 `index.html`、PWA 清单 `ngsw.json` 和 Service Worker `ngsw-worker.js`。三个文件必须在同一轮匹配上传指纹和响应头，入口用普通及 Chromium 导航请求头各核对一次；这不代替真实浏览器验收。单次请求超过 2 分钟没有收到新数据才放弃，下载慢不算失败。别名返回 200 但内容或响应头不符时，在 2 分钟的传播窗口内间隔 5 秒重查整组文件，请求另有超时；404、重定向及请求重试后仍失败不再等传播。新项目的子域名证书要几分钟才签发，命令会等它就绪。

`_headers`（全站 COOP / COEP / X-Frame-Options）与 `_redirects`（`/saltline.html` 与 `/github-oauth-return.html` 的 200 改写）放在 [apps/web/public](apps/web/public)，随构建发布。改了响应头要同步 [config.mjs](scripts/deploy/config.mjs) 的 `requiredHeaders`、[serve-static](apps/web/tools/serve-static.mjs) 与冒烟的桌面静态服务器；web 的 `serve` 开发配置只同步跨源隔离那两项。`deploy-test` 会校验它们一致。全站规则里不放 `Content-Security-Policy`：Pages 会把同名响应头拼起来，oauth 返回页自带的 CSP 会变成两条策略的拼接值。时限、传播等待与自定义域名都登记在 `config.mjs`。

首页的 `Cache-Control` 在保留立即重验证策略的同时设置 `no-transform`，让 Cloudflare 按上传字节交付 HTML，并阻止该首页自动注入 Web Analytics。发布后双域都核对 Chromium 实际收到的首页与本次上传摘要。[Cloudflare Web Analytics FAQ](https://developers.cloudflare.com/web-analytics/faq/)

历史部署如果已留存 `inventory.json` 和当时打印的摘要，仍可在该次**独立部署地址**上复验：

```bash
pnpm nx run aiao-desktop:verify-upload -- "$INVENTORY_FILE" "$INVENTORY_SHA256" "$DEPLOYMENT_URL"
```

命令不重建、不上传，只读取并校验指纹文件，随后用 HTTPS 逐文件核对；不会把生产别名、Preview 别名或自定义域名当成该次部署。不从现有 `dist` 或线上响应重建指纹，`ngsw.json` 只差时间戳也失败。默认只核对独立部署。若独立部署逐文件通过但别名仍不一致，在同一命令末尾加 `--aliases`，用同一份上传指纹只读复验入口与两个 PWA 文件。生产清单核对 Pages 生产别名和仓库登记的自定义域名，Preview 清单只核对 Preview 别名；该命令不轮询传播，也不代替真实浏览器验收。

发布后，在仓库根目录使用 deploy 日志的「上传入口 index.html SHA-256」；不要从可能已重建的 `dist` 取值。 `inspect-live -- --expected-index-sha256="$PREVIOUS_ENTRY_SHA256"` 仍可用于发布前诊断旧版生产入口，不用于替代发布后的 PWA 文件核对。先验两个生产域名的数据双向隔离，再验真实线上 Aiao Code：

```bash
ENTRY_SHA256=... # 填 deploy 日志中本次上传的 64 位十六进制摘要
pnpm nx run aiao-desktop-e2e:verify-domains -- --expected-index-sha256="$ENTRY_SHA256"
pnpm nx run aiao-desktop-e2e:verify-aiao-code --excludeTaskDependencies -- --desktop-url=https://aiao-desktop.pages.dev --expected-index-sha256="$ENTRY_SHA256"
pnpm nx run aiao-desktop-e2e:verify-aiao-code --excludeTaskDependencies -- --desktop-url=https://desktop.aiao.io --expected-index-sha256="$ENTRY_SHA256"
```

两个脚本使用全新浏览器上下文。双域名验收在两端分别新建测试文件夹、文稿、备忘录与外观设置，往返后检查互不泄露、各自保留。没有发布权限时，可用 `verify-domains -- --local --expected-index-sha256="$ENTRY_SHA256"` 在两个本机来源演练，但记录不是生产验收。摘要校验针对 Chromium 实际收到的 HTML；如果边缘服务向浏览器重写入口（例如自动注入 Analytics 脚本），即使普通 HTTP 检查通过也不能按本次产物验收。先核对并处理边缘改写，再重跑；不要从线上响应反取摘要替代本地候选摘要。

- **回滚**：在 Cloudflare 面板 Workers & Pages → aiao-desktop → Deployments 里选命令结尾打印的回滚点，Rollback to this deployment。回滚只换静态产物，不回滚浏览器里已升级的数据：数据升级过之后，先对照 [ADESK-US-106](requirements/stories/desktop/ADESK-US-106-database-upgrade-path.md) 的「回滚目标」表，早于降级保护的部署不能再作为回滚目标（[D-16](requirements/decisions.md#d-16发布到-cloudflare-pages一键发布命令)）。
- **自定义域名**：在同一个项目的 Custom domains 里添加（Pages 没有对应的 CLI），绑定后下一次发布会自动核对它的入口页（`inspect-live` 的只读核对读 [config.mjs](scripts/deploy/config.mjs) 的 `customDomains`，绑了新域名要同步登记）。`desktop.aiao.io` 已绑定；2026-11-14在真实Chrome配置中核对了同站项目与已有GitHub登录状态，记录见验收台账。换域名也换了桌面自己的 Origin：本地库、文件体与设置不会自动出现在新地址，旧地址上的数据原样留在旧地址（[ADESK-US-004](requirements/stories/platform/ADESK-US-004-custom-domain.md)）。
- **发布前**：命令不重跑浏览器冒烟，完整门禁用 `pnpm nx run aiao-desktop:verify`。 用 `pnpm nx run aiao-desktop-e2e:measure-launch-latency --parallel=1 -- --brotli --enforce-budget` 单独检查同一候选的 30 次冷启动；P95 高于 3000 ms 时保留原始样本并退出非零。冷启动与 `e2e -- --report=…` 均在隔离产物副本上运行；核对报告的 `artifact.inventorySha256` 和文件数，完整摘要须与发布前 `--expected-artifact-sha256` 的值一致，首页相同不代表是同一份 PWA。

线上现状：`desktop.aiao.io` 与 `aiao-desktop.pages.dev` 都是 2027-01-02 发布的 `v0.0.5`（`a4c81d4`，部署 `9b60c8cb`），见[发布记录](requirements/verification-report.md#2027-01-02-网页版发布-v005)。2026-11-14 的生产部署 `b093f8b2` 原始发布下载超时，后续 95 个文件完整核对通过，见[发布收尾记录](requirements/evidence/2026-11-14/release-closeout.json)。故事进度见[状态总览](requirements/status-overview.md)（由故事 YAML 派生）：2026-12-25 为 66 条中 58 条 Done、8 条 In Progress；物理键盘（US-107）与由工具驱动的真实 VoiceOver 走查（US-108）均已通过验收。

## 拆分说明

本仓库是 pnpm + [Nx](https://nx.dev) 单仓，2026-12-14 从 [aiao-io/rxdb](https://github.com/aiao-io/rxdb) 拆出（rxdb main `2d0224ad2` 加当时未合并的 #273 #275 #285 #286 #287 #288）。原来的产品根 `aiao-desktop/` 已提升为仓库根：应用在 `apps/`，需求在 `requirements/`。

```bash
nvm use            # Node 26（.nvmrc）
pnpm install
pnpm nx graph
pnpm nx run-many -t lint test build
```

### 拆分后的已知问题（English）

The product was split out of aiao-io/rxdb on 2026-12-14; the platform has since moved to aiao-io/aiao and renamed its packages from `@aiao/rxdb*` to `@aiao/rx*` (0.0.30). Current status, after the upgrade to `@aiao/*` 0.1.0-rc.1:

- Dependencies: all `@aiao/*` packages (including `@aiao/orbit`, `@aiao/rx-i18n`, `@aiao/rx-i18n-angular`) come from npm at `0.1.0-rc.1`. `package.json` declares the toolchain that rxdb's root used to provide, every non-optional peer of a direct dependency, and the packages scripts read directly (`sharp` for the PWA icons, `wrangler` for deploys, `@plait/angular-text` and `@subframe7536/sqlite-wasm` read by path in `project.json`). Packages nothing imports were removed, and `pnpm-workspace.yaml` only keeps overrides for packages in this lockfile (none of them pins a direct dependency except `typescript`, which is patched).
- Type checking reads the published `dist/*.d.ts` of the `@aiao/*` packages: `tsconfig.base.json` no longer sets the `@aiao/source` custom condition or `paths` into rxdb's `packages/`.
- The e2e stand-in and `benchmark-smoke.mjs` read the Orbit client from the installed `@aiao/orbit` package. `apps/tauri/src-tauri/Cargo.toml` takes `aiao-rx-tauri` from `https://github.com/aiao-io/aiao` at tag `v0.1.0-rc.1`; bump the tag (and the `source` line in `Cargo.lock`) together with `@aiao/rx-adapter-tauri`.
- `@tauri-apps/api` (`~2.12.5`) and `@tauri-apps/cli` (`~2.12.6`) stay on the `tauri` crate's minor version, which `drag 2.1.1` holds at `=2.12.5`: the CLI refuses to bundle when `@tauri-apps/api` differs, and from CLI 2.13 the NSIS template includes installer hooks before it defines `CheckIfAppIsRunning`, which `windows/setup.nsh` replaces. `apps/tauri/tauri-versions.spec.mjs` checks both; Dependabot ignores their minor updates.
- Requirements gate: `capabilities: [rx:US-XXX]` is checked against a mirrored index of the platform stories in aiao-io/aiao. Links from `requirements/` and `specs/` to platform files must point at aiao-io/aiao commit `fcdf6ee` (the 0.0.33 release) with a path registered in `requirements/external/aiao-linked-paths.json`; links to products split out of rxdb must point at aiao-io/rxdb commit `3e75ddd35` (the 0.0.29 release, which still contains every product) with a path registered in `requirements/external/rxdb-linked-paths.json` (see [requirements/external](requirements/external/README.md)). Historical `DESKTOP-*` story links in `specs/001-web-desktop-product/spec.md` pointed at files that no longer existed before the split; they are kept as plain text.
- Aiao Code (`aiao-io/aiao-vscode`) is a separate repository. The `aiao-code-files` e2e group, `scripts/gateway-browser/overlay-host` and `verify-aiao-code --vscode-dist` need its production build through `AIAO_VSCODE_DIST` and fail at the start without it. CI checks out and builds aiao-vscode at the commit pinned in `.github/workflows/ci.yml` (`AIAO_VSCODE_SHA`), currently the squash commit of aiao-io/aiao-vscode#30 on aiao-vscode `main` (`67c02aa`), which is also what vscode.aiao.io serves since 2026-12-31.
- CI coverage and the targets that do not run on CI, with the reason for each, are listed in the header of `.github/workflows/ci.yml`. Firefox / WebKit smoke stays out of CI by product decision D-19 (only desktop Chrome is accepted). The live sites are checked daily by `.github/workflows/live-check.yml`.
- Intermittent `multi-tab` page error, not reproduced since: `Failed to execute 'createSyncAccessHandle' on 'FileSystemFileHandle': Access Handles cannot be created if there is another open Access Handle or Writable stream associated with the same file.` It showed up once on CI after smoke retries were turned off (CI run 49386958743: every `multi-tab` check passed, only this uncaught page error failed the group; rxdb recorded the same signature in `aiao-desktop/requirements/evidence/2026-12-02/full-gates-followup.txt`). Attempts to reproduce it all passed: 6 more desktop smoke runs on CI, 24 `multi-tab`-only and 6 full smoke runs on a diagnostic CI branch, and 25 local `multi-tab` runs. Races fixed in the meantime (focus lost during browser session restore, the gateway files index reusing a scan already in flight, …) may have been the trigger, but nothing shows that, so it is not considered fixed. The smoke report now keeps the full stack of every uncaught page error (`pageErrorStacks` in `test-output/smoke-chromium.json`), so the next occurrence names the throwing file and line. A desktop-initiated call that does not go through `retryOnLockContention` (`apps/web/src/app/data/lock-retry.ts`) gets wired into it; an unhandled rejection inside `@aiao/rx-adapter-sqlite-wasm` or `@subframe7536/sqlite-wasm` goes to aiao-io/aiao. A lead from reading the published code: `@aiao/rx-adapter-sqlite-wasm@0.0.31` (like 0.0.30 and `@aiao/rxdb-adapter-sqlite-wasm@0.0.29` before it) pins `@subframe7536/sqlite-wasm@1.3.1`, whose `OPFSCoopSyncVFS` does not retry a sync access handle still held after the previous holder released its Web Lock (wa-sqlite #381, shipped in `@subframe7536/sqlite-wasm@1.4.1`; rxdb's PR #274 went back to 1.3.1).
- Intermittent `applications-upgrade` failure inside `@vivari/core`, cause still unknown: once (CI run 49468883096, first attempt) the terminal command in `packageReturnsOnceTheNameIsFree` never returned, with the page error `RangeError: Offset is outside the bounds of the DataView`. The recorded stack is entirely in the third-party file-system worker (`self.onmessage` → `handle` → `FsServer.service` → `decodeRequest`, `@vivari/core/dist/assets/fs-worker-BjcAtdl6.js`), a path only the kernel's own synchronous file-system client uses: the request frame announced more fields than it held, and because it was decoded outside the `try`, the kernel never got a reply and the whole terminal stopped. The repository's `@vivari/core` patch now answers such a request with an `EPROTO` error and still raises the error, with client, opcode, state, field count, offset and frame length (`scripts/vivari/fs-worker.spec.mjs`). This only prevents the hang and records what is needed to diagnose the next occurrence; what produced the bad frame has not been found, so the smoke can still fail on it. It has not been reported upstream.
- Browser desktop: which database is active is recorded in `localStorage`, which Chromium writes to disk late (a few seconds after the first write, then up to about a minute). Since 2026-12-25 it is also recorded in the OPFS file `aiao-desktop-location.json`, written first, and the next start corrects a stale pointer from it. A browser process killed after a first install, after restoring a backup, or during or after Sign Out therefore keeps the newer data (`aiao-desktop-e2e:verify-initial-workspace`). Not verified: power loss and operating system crashes, because the file is closed but not explicitly flushed to disk. A build older than this one ignores the file; if the browser crashed before `localStorage` was written and an older build was used next, work done in that older build is not shown afterwards; if the crash happened in the middle of an erase, that work is deleted, because this build finishes the erase the user confirmed. If the file cannot be read at start, the desktop opens the database `localStorage` names and deletes nothing.
- macOS app: quitting from the Dock icon menu, logging out or shutting down used to skip the unsaved-changes prompt, because those paths go through AppKit `terminate`; an unsaved document was lost (confirmed for the Dock on a GitHub macOS runner, 2026-12-25). The app now answers `applicationShouldTerminate:` itself (`apps/tauri/src-tauri/src/exit.rs`), asks first and brings a hidden or minimised window forward for the prompt. If the page does not confirm the request within 10 seconds, macOS is told not to quit and the request stays pending. Not tested: a real logout or shutdown. Limits: if the page hangs while the prompt is open, macOS keeps waiting and only Force Quit helps; when the app refuses at once (locked desktop with unsaved content, unfinished mail draft and similar), the reason is shown only inside the window, which is not brought forward.
- Upgrades held back on 2026-12-24, when the pending minor and patch upgrades were merged by hand (current → target, reason):
  - `vitest` and `@vitest/coverage-v8` 4.1.11 → 5.1.2: major version, not reviewed yet.
  - `marked` 16.4.2 → 18.4.1: two major versions, not reviewed yet.
  - `slate` 0.117.2 → 0.147.11, `slate-dom` 0.116.0 → 0.147.10, `slate-history` 0.115.0 → 0.147.11: `slate-angular` 22.0.5 and `@plait/angular-text` 0.94.3 still require `^0.117.2` / `^0.116.0` / `^0.115.0`.
  - `@subframe7536/sqlite-wasm` 1.3.1 → 1.4.1: must equal the exact version `@aiao/rx-adapter-sqlite-wasm` depends on; upgrade it in aiao-io/aiao first.
  - Rust `base64` 0.22 → 0.23, `sha2` 0.10 → 0.11, `rfd` 0.16.0 → 0.18.0, `windows-sys` 0.61 → 0.101: breaking for 0.x crates, not reviewed yet.
- No installer release workflow was migrated: rxdb's `release-desktop.yml` only packaged rxdb's own `dev-rxdb-tauri` / `dev-rxdb-electron` demos and desktop adapters, never Aiao Desktop. Signed packaging (`aiao-desktop-tauri:tauri-package`) and the distribution checks stay manual on macOS / Windows machines with signing credentials. `aiao-desktop-engine-check.yml` builds an unsigned isolated candidate on Windows and macOS for every change that can affect it and on every push to `main`.
- Scripts that came from rxdb's root: `scripts/audit/requirements-consistency.mjs` is unchanged; `scripts/audit/app-requirements.mjs` now validates platform stories against the mirrored index, checks `specs/` links and rejects unpinned or unregistered `aiao-io/*` links.
