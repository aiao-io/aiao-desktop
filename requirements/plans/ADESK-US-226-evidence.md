---
title: ADESK-US-226 验收台账
date: 2026-12-30
status: Done
related: [ADESK-US-226]
---

# ADESK-US-226 验收台账

[用户故事](../stories/application/ADESK-US-226-park-claude-coding.md)

## 2026-12-30 本机验收

结论：AC#1～AC#8 全部通过。

环境：Apple M1 Max，macOS 27.3，Node 26.13.1，Playwright 1.66.0，Chromium 160。

| AC  | 状态 | 证据                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | ✅   | 在本机打的 Mica 0.7.0 安装包（没有发布）：`native-smoke` 只读挂载后，用空的主目录和只含系统程序的 `PATH` 启动服务，不带 Claude Code 也能共享文件夹，凭配对码读到内容。界面只有远程文件夹、远程窗口、配对、设置和帮助，不检测登录、不准备 Claude Code（[browser.spec.mjs](../../apps/gateway/test/browser.spec.mjs)「默认构建里没有 Claude 编码」）                   |
| 2   | ✅   | 旧设置文件里有编码的认证方式、模型地址和项目目录：能正常启动，三项原样留着，不显示、不使用（[native.spec.mjs](../../apps/gateway/test/native.spec.mjs)「Claude 编码暂停」）。桌面来源沿用同一个设置项                                                                                                                                                                |
| 3   | ✅   | 冒烟 [`codingPaused.noEntries`](../../apps/e2e/src/groups/coding-paused.mjs)：程序坞、启动台、聚焦搜索、顶栏「网关」、桌面帮助和「外部内容」里都没有 cladue 和 Claude。远程窗口、远程终端、远程文件夹的浏览器用例（`gateway-browser-test`）在默认构建上通过                                                                                                          |
| 4   | ✅   | `codingPaused.windowAndDockGone`、`noNotice`、`dataKept`：先在带编码的构建里把 cladue 固定到程序坞并开着窗口，再在同一个来源换成默认构建。图标和窗口都不出现，没有提示和报错，登记和配对码还在                                                                                                                                                                       |
| 5   | ✅   | `codingPaused.addCapabilitiesByKeyboard`：只授权过编码和回显的目标说明编码已暂停，可以用「添加能力…」补上「文件管理」和「远程窗口」，也可以删除。[remote-window.spec.mjs](../../scripts/gateway-browser/remote-window.spec.mjs) 验证补上后不用重新配对就能打开窗口                                                                                                   |
| 6   | ✅   | 同一条 `native.spec.mjs`：直接发登录检测、读模型、测试模型和启动编码的请求都被拒绝；配对后的连接不声明编码、项目和回显，发对话请求得到错误或被断开                                                                                                                                                                                                                   |
| 7   | ✅   | `codingPaused.restored`：换回带编码的构建，入口恢复，旧目标直接可选。编码的回归在带编码的构建上全部通过，见下表                                                                                                                                                                                                                                                      |
| 8   | ✅   | AC#5 全程只用键盘，中文和英文文案都有，Axe 检查没有问题；Mica 的共享流程只用键盘完成，见 [US-223](ADESK-US-223-evidence.md#2026-12-30-mica-里的共享入口ac1318)。Mica 随系统语言显示中文或英文：[text.spec.mjs](../../apps/gateway/test/text.spec.mjs) 核对每句中文都有英文，`browser.spec.mjs`「不是中文的系统上全部显示英文」逐页检查没有漏掉的中文，窄窗口也放得下 |

带编码的构建上跑的回归，现在都有单独的命令并进 CI：

| 命令                                            | 内容                                                   | 结果 |
| ----------------------------------------------- | ------------------------------------------------------ | ---- |
| `aiao-desktop-e2e:e2e-coding`                   | 冒烟的 5 个编码组                                      | 通过 |
| `aiao-desktop:gateway-coding-browser-test`      | 9 个文件：对话、项目、重启、权限、模型、目标登记、回显 | 通过 |
| `aiao-desktop:gateway-overlay-recovery-test`    | 回显的断点与恢复，4 个文件                             | 通过 |
| `aiao-desktop:gateway-coding-overlay-host-test` | 回显进 Aiao Code，4 个文件                             | 通过 |
| `aiao-desktop-gateway:browser-test`             | Mica 的编码页                                          | 通过 |

说明：

- 默认构建上的全部 82 个冒烟组也通过（真游戏用替身），说明去掉入口没有影响其他应用。
- 上面按文件分开跑，不是一条命令从头跑到尾。`overlay-repository` 里的延迟用例和别的用例同时跑时超过 500 毫秒的门槛（P95 618 毫秒），单独跑是 232 毫秒。
- 对话记录一直存在网关那台电脑的 `~/.claude/projects/`，桌面本来就不保存，所以升级不涉及它。
- 2026-12-30 发布的 Mica 0.7.0 不带编码入口。已经装好的 0.4.2 仍带编码，更新后才会变。
- Apple 芯片的安装包是 9.98 MiB，包里仍带着编码用的 SDK 脚本。负责人 2026-12-30 决定把上限从 10 MiB 调到 30 MiB，1.x 以后再考虑减小体积。
