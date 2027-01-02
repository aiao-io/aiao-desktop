---
id: ADESK-US-230
title: 从外网连接 Mica：用自己的 Tailscale 或 Cloudflare
status: In Progress
priority: High
epic: ADESK-EPIC-006
created: 2027-01-02
updated: 2027-01-02
tags: [application, remote, gateway, network, tailscale, cloudflare, security, macos]
dependsOn: [ADESK-US-210]
capabilities: []
---

# 用户故事：从外网连接 Mica

## 作为/我想要/以便

**作为** 两台电脑不在同一个网络里的人
**我想要** 用自己的 Tailscale 或 Cloudflare 账号连上那台 Mac，照着 Mica 里的步骤设置，并当场检查通不通
**以便** 在外面也能用它的文件夹、窗口和终端，连不上时知道是哪一步出了问题

现状：两种方式的代码都已完成，还没有随 Mica 发布，也没有在两台电脑之间测过。Tailscale 在同一台 Mac 上用真实账号走通；Cloudflare 的 Mica 界面、检查和桌面连接用替身测过，隧道本身的行为用临时隧道实测过，还没有用本人的域名连过带这个功能的 Mica。0.9.0 及更早的版本只能从本机或局域网连接（[US-210](ADESK-US-210-remote-app-simulation-and-scheduling.md)）。

2027-01-02 负责人决定立项：Tailscale 和 Cloudflare 都支持，用本人自己的账号，要有教学，并帮忙检查服务是否正常；开放文件夹、窗口和终端。见 [D-41](../../decisions.md#d-41从外网连接只用本人自己的-tailscale-或-cloudflare)。

## 范围边界

### In Scope

- **外网访问的开关**：在 Mica 里单独开启，默认关闭。本人填写自己的 `https://` 外网地址，网关只多接受这一个地址。
- **两种方式**：Tailscale Serve，以及用自己账号和域名的 Cloudflare Tunnel。
- **教学**：Mica 里按步骤说明怎样安装、登录、开始转发和停止转发，命令可以复制，端口已经填好。[Mica 说明](../../../apps/gateway/README.md)里有同样的内容。
- **检查**：点一下就从外网地址绕一圈回到这台 Mac，逐项写明哪里正常、哪里不通、下一步做什么。
- **能用什么**：远程文件夹、远程窗口和远程终端，各自仍要本人在 Mica 里开启，也仍要配对。
- **写明代价**：开启前说明数据经过谁、对方能不能看到内容、什么会公开。

### Out of Scope

- 由 Mica 安装、登录、启动或更新 Tailscale 和 `cloudflared`，以及保管它们的凭据。Mica 只给步骤和做检查。
- Aiao 自己提供中继、域名或账号。
- 经外网用 WebDAV 挂载：它只凭密码，不用配对（[D-39](../../decisions.md#d-39webdav-入口的范围与授权边界)）。
- Tailscale Funnel，以及 Cloudflare 不用账号的临时隧道。
- 在隧道前面再加 Cloudflare Access 登录：桌面的请求不带它的登录凭据，会被拦下。
- 其他反向代理和内网穿透工具，例如 nginx、frp。不特意阻止，但没有教学，也不验收。
- 命令行版网关。

## 交付阶段

| 阶段 | 范围                                               | 关闭判据          | 依赖                                                     | 状态 |
| ---- | -------------------------------------------------- | ----------------- | -------------------------------------------------------- | ---- |
| 原型 | 技术笔记里「原型要回答的问题」，用真实账号逐项验证 | 结论写回本故事    | 本人的 Tailscale 账号、Cloudflare 账号和托管在那里的域名 | ⚠️   |
| A    | 开关、教学、检查，以及 Tailscale                   | AC#1～AC#10 通过  | 原型；US-210 阶段 B；两台不在同一网络的电脑              | ⚠️   |
| B    | Cloudflare Tunnel                                  | AC#11～AC#14 通过 | 阶段 A；两台不在同一网络的电脑                           | ⚠️   |

## 验收标准

| #   | 前置条件                                                | 操作                                                                                                                      | 预期结果                                                                                                                                                                                           | 状态 |
| --- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| 1   | 新装的 Mica，Tailscale 已经在转发                       | 不开启外网访问，从外网地址请求；再开启，分别留空地址、填 `http://` 地址、留空「允许配对的桌面」                           | 开启前全部拒绝；缺一项时说明原因，不开启；开启后外网地址和本机地址都能用，重新打开 Mica 后开关和地址不变                                                                                           | ✅   |
| 2   | Mica 的外网访问设置                                     | 分别选 Tailscale 和 Cloudflare，先取消，再确认                                                                            | 确认前写明各自的代价，与 D-41 一致；取消后什么都不变                                                                                                                                               | ✅   |
| 3   | 没有用过 Tailscale 的人，一台没装过它的 Mac             | 只照 Mica 里的步骤做，不查其他资料                                                                                        | 能完成安装、登录、开始转发、填写地址和检查，并从另一台电脑连上；每一步写明怎样算做好；命令能复制，端口与 Mica 现在用的一致                                                                         | ⬜   |
| 4   | 转发正常                                                | 点「检查」                                                                                                                | 逐项显示：找得到地址、证书有效、到达的是这台 Mac、允许的桌面能连接、实时连接可用；写明检查时间，以及「从这台 Mac 检查通过，不代表另一台电脑的网络也通」                                            | ✅   |
| 5   | 分别制造一种故障                                        | 点「检查」：地址写错、证书无效、转发没有运行、转发到别的端口或别的程序、主机名被改写、前面有登录页、误开了 Funnel         | 每一种都指出是哪一步、下一步做什么，不只显示「连接失败」；结果和日志里没有配对码和会话凭据                                                                                                         | ✅   |
| 6   | 外网访问已开启                                          | 从外网地址：不配对就请求文件夹、窗口和终端；换一个来源；换一个主机名；把主机名伪造成本机地址；请求 WebDAV；经 Funnel 请求 | 全部拒绝；和这台 Mac 在同一个 Tailscale 网络里，也要输入配对码                                                                                                                                     | ✅   |
| 7   | 外网有人不停地用错误的配对码尝试                        | 本人同时从外网和本机各配对一次                                                                                            | 错误的尝试受到限制；本人用正确的码，1 分钟内能从两边配对成功；已经连上的桌面不断开                                                                                                                 | ✅   |
| 8   | 桌面正从外网连着，窗口和终端都在用                      | 分别关闭外网访问、更换配对码、停止服务                                                                                    | 从操作完成起 1 秒内断开，新请求被拒绝；只关闭外网访问时，本机仍能连接；Mica 说明 Tailscale 或 Cloudflare 那边的转发还开着，并给出停止的命令                                                        | ⚠️   |
| 9   | 两台真实电脑在不同网络，用 Tailscale                    | 登记、配对，打开文件夹、窗口和终端；断网 10 秒再恢复；拒绝浏览器的本地网络授权；直连和中继各测一次                        | 都能使用，恢复后不用重新输入配对码；授权被拒绝时，桌面说明到哪里打开；Mica 写明这次是从外网连接的；直连和中继的操作延迟记入证据                                                                    | ⬜   |
| 10  | 键盘或读屏，中文和英文各一次                            | 走完开启、每一步教学、复制命令、检查和关闭                                                                                | 都能只用键盘完成，读屏能念出步骤、检查结果和按钮；两种语言没有漏译                                                                                                                                 | ⚠️   |
| 11  | 有 Cloudflare 账号和域名，没有用过 Tunnel 的人          | 只照 Mica 里的步骤做，再重复 AC#4～AC#8                                                                                   | 能完成设置并从另一台电脑连上；检查能认出 Cloudflare 特有的故障：隧道没有运行、域名没有指向隧道、前面有 Access 登录页                                                                               | ⚠️   |
| 12  | 经 Cloudflare 连着，10 分钟没有操作                     | 继续使用文件夹、窗口和终端                                                                                                | 连接还在，或自动恢复；不用重新输入配对码，终端里的命令没有中断                                                                                                                                     | ⚠️   |
| 13  | 经 Cloudflare 连着                                      | 上传一个小于、一个大于所用套餐单次上限的文件；再下载一个大于上限的文件                                                    | 小的上传成功；大的说明是 Cloudflare 的上限和具体数值，那台 Mac 上不留半个文件；下载成功，SHA-256 一致                                                                                              | ⚠️   |
| 14  | 两台真实电脑在不同网络，用 Cloudflare                   | 重复 AC#9 里除本地网络授权和直连、中继以外的步骤                                                                          | 结果与 AC#9 相同，操作延迟记入证据                                                                                                                                                                 | ⬜   |
| 15  | 两台电脑经 Tailscale 连着，文件夹、远程窗口和终端都在用 | 分别在那台 Mac 和开着桌面的电脑上关掉 Tailscale，过一会儿再打开，期间不做别的                                             | 桌面说明断开了、正在重试，不要求输配对码；打开后 30 秒内自己接上，远程窗口回到原来看的那个；终端断开不到 30 秒的接着用，更久的说明要重新打开；刷新或重新打开桌面后也自动连接，直到更换或忘记配对码 | ⚠️   |

状态符号：⬜ 未开始 / ⚠️ 进行中或有保留 / ✅ 通过

验收证据见[台账](../../plans/ADESK-US-230-evidence.md)。拒绝规则和限次由 [external-access.spec.mjs](../../../apps/gateway/src/core/external-access.spec.mjs)、检查由 [external.spec.mjs](../../../apps/gateway/test/external.spec.mjs)、Mica 的界面由 `aiao-desktop-gateway:browser-test`、桌面从外网地址配对和断开由[跨应用用例](../../../scripts/gateway-browser/external-access.spec.mjs)验证。AC#15 由同一个跨应用用例在替身网络上验证：从任一边断开、短断和长断各一次。AC#3、AC#9、AC#11～AC#15 必须用真实账号和两台真实电脑取证，本机模拟的转发不能代替。证据里不写真实的机器名、域名和账号。

## 技术笔记

**两种方式的差别**（2027-01-02 查阅官方文档和源码；其中实测过的见「原型要回答的问题」）：

|                    | Tailscale Serve                            | Cloudflare Tunnel                                      |
| ------------------ | ------------------------------------------ | ------------------------------------------------------ |
| 谁能打开这个地址   | 只有本人 Tailscale 网络里的设备            | 互联网上任何人，只靠来源核对和配对码挡住               |
| 中间的人能看到内容 | 不能。无法直连时走中继，中继只转发加密数据 | 能。加密连接在 Cloudflare 那边解开，再经隧道转给 Mica  |
| 什么会公开         | 机器名和网络名，写进公开的证书日志         | 域名                                                   |
| 另一台电脑要装什么 | Tailscale                                  | 不用装                                                 |
| 已知限制           | 浏览器把它当成本地网络，第一次会询问       | 免费和 Pro 套餐单次上传 100 MB；长时间没有数据会被断开 |

所以教学里把 Tailscale 排在前面。

**已经确定的约束**：

- **主机名**：[loopback.mjs](../../../apps/gateway/src/core/loopback.mjs) 只接受与监听地址完全一致的主机名。改为多接受本人填写的那一个，仍要一字不差，不能放开成任意主机名。
- **只核对主机名不够**：Tailscale Serve 按加密握手里的名字找转发规则，再原样转发请求里写的主机名。2027-01-02 实测，对方把主机名写成 `127.0.0.1:4414`，Mica 0.9.0 就当成本机请求。现在已经拒绝。仍要配对码或 WebDAV 密码才能用，能这么做的也只有本人 Tailscale 网络里的设备。Cloudflare 会拒绝这种请求。
- **转发来的怎样认出来**：两种方式都会自己加上 `X-Forwarded-For` 这类标记，对方去不掉。带着标记的请求只能按外网处理：没有开启外网访问，或主机名不是本人填的那个，一律拒绝。
- **来源**：转发来的请求来自本机回环，不能因此当成本机。外网访问开启时必须指定 `https://` 桌面来源，与局域网服务的规则相同。
- **和局域网服务二选一**：转发的目标是 `http://127.0.0.1:4414`，局域网服务开启后不再监听它。两台电脑在同一网络里时，外网地址同样能用。
- **限次**：每分钟 8 次。本机按来源计数；外网的来源可以随便写，所以按访问者计数，认转发程序写的最后一个地址，也不占本机的次数。配对码约 79 位随机量，限次不是唯一的屏障。
- **检查怎样证明到的是这台 Mac**：Mica 生成一次性随机数，从外网地址取回来核对。只看返回成功不够，地址可能转发到了别的程序或别的机器。
- **桌面说不清原因**：浏览器不告诉网页是找不到地址、证书有问题还是被拒绝，所以逐项检查放在 Mica 里；桌面连不上时提示到 Mica 里检查。只有一种原因能认出来：本人拒绝过本地网络授权。
- **保持连接**：网关每 20 秒问一次桌面还在不在，浏览器会自动回答；下一次还没有回音就断开。这样不会被 Cloudflare 当成空闲，断网留下的旧连接也不会占住唯一的席位。
- **上传**：桌面把整个文件放在一个请求里上传，会碰到 Cloudflare 的单次上限。首版只说明原因，不改成分段上传。Cloudflare 拒绝时不带跨源响应头，浏览器只说网络错误，所以由网关告诉桌面这条路的上限，超过它又传失败时才这样说明；套餐的上限更高时照常能传。
- **连接名额**：外面的人不用配对就能先占住连接几秒。本机和外网分开算，外网每个访问者也有上限，占满了不影响本机。
- **Cloudflare 改写内容**：它会改写 HTML 页面。共享文件一律按二进制发送，实测原样不变。
- **配对码**：沿用 Mica 的长期配对码（[D-38](../../decisions.md#d-38mica-的配对码长期有效桌面记住本机配对)）。桌面和本机的一样长期记住它，不进备份，只在登记过的地址上用。因此不等 [US-221](ADESK-US-221-gateway-pairing-code.md) 的短码。

**原型要回答的问题**：

1. 从这台 Mac 访问它自己的 Tailscale 地址和 Cloudflare 地址，能不能走完整条路，还是会被系统绕开。走不通，AC#4 的检查就要换做法。
   - 2027-01-02 实测：都能到达 Mica。Cloudflare 走了完整的一圈，每次新建连接约 0.8 秒。Tailscale 经过 Serve 但不出这台 Mac，约 0.01 秒，所以只能证明转发设置对，不能证明别的设备连得上。
2. `cloudflared` 默认是否原样转发主机名。
   - 2027-01-02 实测：是。2026.12.2，HTTP Host Header 留空。
3. 经两种方式，`/chat`、远程窗口画面和终端的实时连接能不能建立、多久没有数据会被断开。
   - 2027-01-02 实测：`/chat` 经 Tailscale Serve 能建立。经 Cloudflare 临时隧道，没有数据的连接 126 秒后被断开；每 20 秒问一次的那条到 160 秒测试结束时还连着。画面和终端还没有测。
4. 中继和 Cloudflare 上远程窗口的延迟与流量，以及 Cloudflare 的服务条款是否允许长时间传画面。
5. 在本人常用的网络里，两种服务各自能不能稳定连上。
   - 2027-01-02 在一个网络里测过一次：都能连上。Tailscale 最近的中继约 40 毫秒；Cloudflare 接到了美国西部。长时间是否稳定、另一台电脑能不能连上，还没有测。
   - 开着代理软件时，经系统代理访问 `*.ts.net` 会失败，要让它不走代理。教学里要写明。
6. 从 App Store 和从官网安装的 Tailscale，开始转发的命令和步骤是否相同。

**没有采用的做法**：让网关直接监听 Tailscale 地址，用 `tailscale cert` 签的证书。证书 90 天到期，要本人自己续；用 Serve 时由 Tailscale 管理。

## 实现文件

- [external-access.mjs](../../../apps/gateway/src/core/external-access.mjs) — 认出转发来的请求，只多接受本人填的地址；检查用的一次性编号；连接名额
- [heartbeat.mjs](../../../apps/gateway/src/core/heartbeat.mjs) — 心跳
- [loopback.mjs](../../../apps/gateway/src/core/loopback.mjs)、[pairing.mjs](../../../apps/gateway/src/core/pairing.mjs) — 本机和外网的会话、次数分开
- [external.mts](../../../apps/gateway/src/external.mts) — 地址核对、五步检查，以及只读 Tailscale 的状态
- [native.mts](../../../apps/gateway/src/native.mts)、[settings.mts](../../../apps/gateway/src/settings.mts) — 开关与设置
- [native/ui/external.js](../../../apps/gateway/native/ui/external.js) — Mica 里的教学、确认和检查结果
- [gateway-connections.ts](../../../apps/web/src/app/services/gateway-connections.ts)、[local-network.ts](../../../apps/web/src/app/services/local-network.ts) — 桌面连不上时的说明
- [gateway-pairings.ts](../../../apps/web/src/app/services/gateway-pairings.ts) — 记住配对码，打开桌面时自动连接，断线后自己接上
- [remote-folder-client.ts](../../../apps/web/src/app/remote-folders/remote-folder-client.ts) — 文件超过上传上限时的说明

## References

- [D-41 从外网连接只用本人自己的 Tailscale 或 Cloudflare](../../decisions.md#d-41从外网连接只用本人自己的-tailscale-或-cloudflare)
- [ADESK-US-210 远程目标登记、能力声明与连接会话](ADESK-US-210-remote-app-simulation-and-scheduling.md)
- Tailscale：[Serve](https://tailscale.com/kb/1242/tailscale-serve)、[中继](https://tailscale.com/kb/1232/derp-servers)、[HTTPS 证书](https://tailscale.com/kb/1153/enabling-https)、[Serve 转发主机名的源码](https://github.com/tailscale/tailscale/blob/main/ipn/ipnlocal/serve.go)
- Cloudflare：[Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/)、[代理怎样处理加密连接](https://developers.cloudflare.com/fundamentals/concepts/how-cloudflare-works/)、[上传上限](https://developers.cloudflare.com/workers/platform/limits/)、[WebSocket](https://developers.cloudflare.com/network/websockets/)、[Access 与跨源请求](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/cors/)
- [浏览器的本地网络授权](https://wicg.github.io/local-network-access/)
