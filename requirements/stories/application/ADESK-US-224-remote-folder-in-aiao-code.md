---
id: ADESK-US-224
title: 用 Aiao Code 打开远程文件夹开发
status: In Progress
priority: High
epic: ADESK-EPIC-006
created: 2026-12-30
updated: 2026-12-30
tags: [application, remote, files, aiao-code, orbit, git]
dependsOn: [ADESK-US-203, ADESK-US-219, ADESK-US-225]
capabilities: []
---

# 用户故事：用 Aiao Code 打开远程文件夹开发

## 作为/我想要/以便

**作为** 代码放在另一台电脑上的开发者
**我想要** 从 Finder 用 Aiao Code 打开那台电脑上的项目文件夹，直接编辑和提交
**以便** 不用把项目克隆到本地，也不用登录那台电脑

现状：阶段 A 的本机档已完成。在 Finder 里对远程文件夹选「用 Aiao Code 打开」，就能编辑、保存、看改动和提交。Python、Go、Shell 等任意文本文件也能编辑。有一处保留：不能在里面删除文件夹。[记录](../../plans/ADESK-US-224-evidence.md)

## 范围边界

### In Scope

- **打开**：Finder 里对远程文件夹选「用 Aiao Code 打开」，窗口标明电脑名和文件夹名。
- **编辑**：打开、保存、新建、改名、移动和删除都直接作用于远程文件。
- **源代码管理**：查看改动、暂存、提交和历史，由 [ADESK-US-225](ADESK-US-225-remote-folder-git.md) 的接口执行。
- **大项目**（阶段 B）：按需载入文件，远程改动自动出现，能编辑更多类型的文本文件，并支持初始化、分支、推送和拉取。

### Out of Scope

- 在 Aiao Code 自带的终端里运行远程命令。它的终端在浏览器里运行；远程命令用[远程终端](ADESK-US-215-remote-terminal.md)。
- 电脑上安装的 VS Code 连接网关。本故事的「VS Code」指产品里的 Aiao Code。
- 多人同时编辑、自动合并、远程调试和远程语言服务。

## 交付阶段

| 阶段 | 范围                                                            | 关闭判据                 | 依赖                                                                                 | 状态 |
| ---- | --------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------ | ---- |
| A    | 沿用现有的 Orbit 工作区协议，不改 Aiao Code；受现有大小上限约束 | AC#1～AC#10 通过         | US-219 与 US-225 的阶段 A                                                            | ⚠️   |
| B    | 按需载入、远程改动通知、更多文本类型和更多 Git 操作             | AC#11～AC#14、AC#16 通过 | 阶段 A；Aiao Code（aiao-io/aiao-vscode）立故事并发布。AC#16 只改它；其余还要改本仓库 | ⬜   |
| C    | 局域网档                                                        | AC#15 通过               | 阶段 A；US-210 阶段 B                                                                | ⬜   |

## 验收标准

| #   | 前置条件                                            | 操作                                             | 预期结果                                                                                                   | 状态 |
| --- | --------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | ---- |
| 1   | 远程文件夹已打开，大小在上限内                      | 在 Finder 里用 Aiao Code 打开                    | 显示远程文件夹的文件，标题有电脑名和文件夹名；Git 仓库里被忽略的文件不载入，界面说明这一点；凭据文件不载入 | ✅   |
| 2   | 已在 Aiao Code 打开                                 | 修改并连续保存                                   | 远程文件的字节与编辑内容一致，不弹确认卡，没改的文件不写                                                   | ✅   |
| 3   | 同上                                                | 新建、改名、移动、删除文件和文件夹               | 远程和 Finder 都随之变化；失败时 Aiao Code 恢复原状并说明原因                                              | ⚠️   |
| 4   | 文件打开后在远程被改过                              | 保存                                             | 不覆盖，说明冲突，编辑内容不丢，可以看两边差异后决定                                                       | ✅   |
| 5   | 共享为只读                                          | 打开并尝试保存                                   | 打开时标明只读，保存被拒绝并说明原因，编辑内容可以另存到别处                                               | ✅   |
| 6   | 文件数量、单个文件或总大小超过现有上限              | 打开                                             | 说明超过哪一项和实际大小，建议改为打开子文件夹；不打开残缺的项目                                           | ✅   |
| 7   | 远程文件夹是 Git 仓库                               | 查看改动，暂存、取消暂存、放弃改动、提交、看历史 | 结果与在远程电脑上运行 `git status`、`git log` 一致；提交界面说明不运行提交钩子                            | ✅   |
| 8   | 有未保存的编辑                                      | 断线、重连、刷新桌面                             | 编辑内容不丢；断线时标明离线，重连后核对版本再保存                                                         | ✅   |
| 9   | Aiao Code 已打开远程文件夹                          | 检查它收到的全部消息和它自己的本地存储           | 没有网关地址、会话凭据、远程绝对路径                                                                       | ✅   |
| 10  | 使用键盘或读屏，或打开 Aiao Code 自带的终端         | 完成打开、保存、处理冲突和提交                   | 每一步都能只用键盘完成，文案中英双语；终端说明它不在远程电脑上运行，已授权远程终端时给出打开入口           | ✅   |
| 11  | 阶段 B；含 10,000 个受跟踪文件的仓库                | 打开项目，展开几个文件夹，打开几个文件           | 能打开，只获取展开的文件夹和打开的文件；全项目搜索在远程电脑上执行，结果与 `git grep` 一致                 | ⬜   |
| 12  | 阶段 B；两个文件打开着，一个改过没保存              | 在远程修改这两个文件                             | 没改过的自动更新；改过的提示冲突，编辑内容不变                                                             | ⬜   |
| 13  | 阶段 B；远程文件夹不是 Git 仓库                     | 在 Aiao Code 里初始化仓库，新建并切换分支        | 远程出现仓库和分支，源代码管理随即可用                                                                     | ⬜   |
| 14  | 阶段 B；仓库已配置远端                              | 推送和拉取                                       | 用远程电脑上的凭据完成；失败原因可见，不要求在 Aiao Code 里输入密码                                        | ⬜   |
| 15  | 两台真实电脑在同一局域网                            | 重复 AC#1、AC#2、AC#4、AC#7、AC#8                | 结果与本机档相同，机型、系统、浏览器与网络记入证据                                                         | ⬜   |
| 16  | 阶段 B；有 Python、Go、Shell 和没有扩展名的文本文件 | 打开、编辑并保存                                 | 都能编辑，保存后的字节与编辑内容一致                                                                       | ✅   |

状态符号：⬜ 未开始 / ⚠️ 进行中或有保留 / ✅ 通过

验收证据：[阶段 A 本机档](../../plans/ADESK-US-224-evidence.md)，7 个浏览器用例（含 AC#16），CI 的 `aiao-code` 组会运行。

- AC#3 的保留：Aiao Code 没有删除文件夹的命令，要在 Finder 里删除。
- AC#16：用线上的 Aiao Code 通过，见[记录](../../plans/ADESK-US-224-evidence.md#更多文本类型ac16)。阶段 B 的其余部分还没有开始。

## 技术笔记

- 桌面负责把 Orbit 的工作区请求转给网关，Aiao Code 不直接连网关，凭据留在桌面。
- 现有上限在 [git-protocol.ts](../../../apps/web/src/app/services/git/git-protocol.ts)：2,000 个文件、单个 2 MiB、合计 20 MiB。Aiao Code 打开时会把整个项目读进内存，所以阶段 B 要改成按需读取。
- 打开前先用网关的 `tree` 接口取得全部文件的大小和版本，超过上限就不启动编辑器。
- Aiao Code 每次保存都交回全部文件。桌面和上次交给它的内容比较，只写用户改过的，写入时带上读到的版本。
- 刷新桌面后，Aiao Code 会接着用自己存着的草稿。桌面在 `localStorage` 里记下它上次看到的每个文件是哪一份，只存散列，不存文件名和内容。期间远程变过的文件，保存前先问。
- 现有工作区请求没有「初始化」「推送」「分支」，桌面也还没有把远程改动通知给 Aiao Code。阶段 A 里这些操作在 Finder 完成。
- 2026-12-30 核对过：阶段 B 没有必须改 Orbit（aiao-io/aiao）的地方。它的请求名和事件可以由两边自己定义，GitHub 登录已经这样做；只有想把新操作并入它的 `workspace.call` 时，才要先发布新版 Orbit。
- 与[未提交变更回显](ADESK-US-214-working-tree-overlay-sync.md)的区别：那边是把远程改动复制到本地仓库，不写回；这里直接编辑远程文件。

## 实现文件

- [remote-workspace.ts](../../../apps/web/src/app/remote-folders/remote-workspace.ts) — 载入、保存、核对版本和处理冲突；[remote-workspace-git.ts](../../../apps/web/src/app/remote-folders/remote-workspace-git.ts) 换算源代码管理的请求
- [remote-workspaces.ts](../../../apps/web/src/app/remote-folders/remote-workspaces.ts) — Finder 的入口，每个窗口一份工作区
- [remote-workspace-bar.ts](../../../apps/web/src/app/apps/web-app/remote-workspace-bar.ts) — 窗口底部的说明和冲突弹窗
- [app-context.ts](../../../apps/web/src/app/services/app-context.ts) — 按打开的文件夹选择工作区实现
- [shared-git.mjs](../../../apps/gateway/src/core/shared-git.mjs)、[shared-files.mjs](../../../apps/gateway/src/core/shared-files.mjs) — 网关的 `tree` 接口，见[接口说明](../../../apps/gateway/SHARED-FOLDERS.md#6-全部接口)
- 阶段 B 另改 Aiao Code，在它的仓库立故事；AC#16 对应那边的 VSCODE-US-001（任意文本文件都能编辑）

## References

- [远程文件夹设计](../../plans/2026-12-30-remote-folder-design.md#6-用-aiao-code-打开)
- [ADESK-US-203 Aiao Code](ADESK-US-203-aiao-code.md)
- [ADESK-US-211 终端、GitHub Desktop 与 Aiao Code 共用仓库](ADESK-US-211-git-terminal-workspace.md)
- [ADESK-EPIC-006 远程文件夹与远程应用](../../epics/ADESK-EPIC-006.md)
