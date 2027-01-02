# ADESK-US-231 验收台账

故事见 [ADESK-US-231](../stories/application/ADESK-US-231-coherence-mode.md)。这里不写真实的机器名、域名和账号。

## 2027-01-02 阶段 0：安装版连接 Mica

环境：Apple M1 Max，macOS 27.3.1，Node 26.13.1，Tauri 2.12.5。代码是 `4cb4923` 加上阶段 0 的改动，当时还没有提交。安装版是隔离标识的调试候选 `0.1.0`，用 ad-hoc 签名。

**打包的安装版连真的网关服务**。`engine-check run` 在本机起一个网关，配对、换票据和画面通道都是产品代码，只有画面来自一张固定的 H.264 图片。

| 候选                            | `network.remoteWindow` 的结果                                                                      | 回执                                                                |
| ------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 网关已经改好，安装版策略没有改  | 不支持：停在配对，被安装版自己的 `connect-src` 拦下                                                | [改之前](../evidence/2027-01-02/coherence-engine-check-before.json) |
| 放开 `127.0.0.1` 的明文连接之后 | 支持：配对、换票据、收到画面并解码，左右两块颜色正确，没有策略拦截。从配对到画面 60 ms，只跑了一次 | [改之后](../evidence/2027-01-02/coherence-engine-check.json)        |

两份回执各 44 项，其余各项只有「无激活读剪贴板」不同，它在同一台机器上本来就有两种结果（[US-010 台账](ADESK-US-010-evidence.md)）。应用包不需要另外的系统网络例外。

**网关的规则**（AC#1）：没有批准的网站、错误的配对码和已撤销的凭据仍被拒绝；Mac 安装版不用写进「允许配对的桌面」。用例先失败，改动后通过。

| 命令                                                                                   | 结果                             |
| -------------------------------------------------------------------------------------- | -------------------------------- |
| `node --test apps/gateway/src/core/*.spec.mjs scripts/gateway-browser/unit/*.spec.mjs` | 363 项通过                       |
| `pnpm nx run aiao-desktop-gateway:browser-test`                                        | 通过，含 Mica 界面里的安装版名称 |
| `pnpm nx run aiao-desktop-gateway:native-test`                                         | 12 项通过，1 项按设定跳过        |
| `node --test apps/tauri/*.spec.mjs`；`cargo test --locked --bin aiao-desktop`          | 154 项；53 项通过                |
| `node src/smoke.mjs --group=native-csp`（在 `apps/e2e`）                               | 通过                             |

**远程窗口的界面在 WebKit 上**。安装版用的是系统 WKWebView，所以把远程窗口的跨应用用例也放到 Playwright 的 WebKit 上跑：`pnpm nx run aiao-desktop:gateway-window-webkit-test`，14 条全过，其中「仿真像素密度」和「输入法组字」两步要用 Chrome 的调试接口，在 WebKit 上跳过。Chromium 上 14 条全过，没有跳过。

## 尚未证明

- **AC#2**：上面用的是网关服务本身，不是安装好的 Mica，画面也不是真实窗口。
- **AC#3**：界面和菜单栏的文字有自动化用例，没有在安装好的 Mica 里看过。
- **AC#4**：真实的远程微信、真实键盘和中文输入法。WebKit 上屏时的事件顺序与 Chrome 不同，要用真的输入法试。
- **AC#5、AC#6**：两台 Mac 之间的授权询问和操作延迟。
- AC#7 以后都没有开始。

## 阶段 0 的人工验收步骤

要用带本次改动的 Mica；0.9.0 不接受安装版。

1. 在同一台 Mac 上安装这一版 Mica 和安装版桌面，保持「允许配对的桌面」默认不变。在安装版里登记 `http://127.0.0.1:4414` 并配对（AC#2）。
2. 看 Mica 的「远程窗口」页、「远程终端」页和菜单栏，应写着「Aiao Desktop 安装版」（AC#3）。
3. 在 Mica 里勾选微信，开启「查看和操作」。在安装版里打开远程微信，用 30 分钟：收发消息、滚动、中文输入（组字中按回车、空格选字、切换中英文）、右键菜单、双击会话开新窗口、复制粘贴（只在微信内部）。与 Chrome 里不一样的逐条记下（AC#4）。
4. 换成另一台 Mac 做被控端，在 Mica 里开启局域网服务。第一次连接时分别允许和拒绝「本地网络」（AC#5）。
5. 按 [LAN 验收套件](lan-acceptance-kit.md)的口径测操作延迟，局域网和 Tailscale 直连各 30 次（AC#6）。Tailscale 那一组同时记下 `tailscale status` 显示的是直连还是中继。
