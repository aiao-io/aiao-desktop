---
id: ADESK-US-015
title: 打 tag 自动发布网页版
status: In Progress
priority: Medium
epic: ADESK-EPIC-001
created: 2026-12-31
updated: 2027-01-01
tags: [tooling, deploy, cloudflare, ci]
dependsOn: [ADESK-US-003]
capabilities: []
---

# 用户故事：打 tag 自动发布网页版

## 作为/我想要/以便

**作为** Aiao Desktop 的维护者
**我想要** 给 main 上的提交打一个 `v*` tag，就把网页版发布到生产
**以便** 不用在自己的电脑上登录 Cloudflare 和构建，每次发布对应哪个提交也有据可查。

## 范围边界

### In Scope

- 推送 `v*` tag 触发 [release.yml](../../../.github/workflows/release.yml)，发布到 Cloudflare Pages 的生产环境。
- 发布前的关卡：tag 指向的提交已在 main 上，并且 CI 已通过。
- 复用 [ADESK-US-003](ADESK-US-003-cloudflare-pages-deploy.md) 的发布命令，包括密钥扫描、线上对账和回滚点。
- 线上对账不再因为下载慢而误报失败。

### Out of Scope

- Mica 与 Tauri 安装包：要在 macOS 上构建，还要另外的凭据，仍在本机手动发布。
- 自动写版本号、更新日志或 GitHub Release。
- 发布后的浏览器验收：仍用 `verify-domains` 与 `verify-aiao-code`，或手动触发 [live-check.yml](../../../.github/workflows/live-check.yml)。
- 自动回滚：同 US-003，在 Pages 面板操作。

## 验收标准

| #   | 前置条件                                           | 操作             | 预期结果                                                                                   | 状态 |
| --- | -------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------ | ---- |
| 1   | 提交在 main 上，CI 已通过，`production` 环境已配好 | 推送 `v*` tag    | 发布到生产，部署地址逐文件一致，两个生产域名的入口与 PWA 文件一致；日志里有源提交和回滚点  | ✅   |
| 2   | tag 指向的提交不在 main 上                         | 推送 `v*` tag    | 关卡失败并说明原因，发布任务不启动，生产不变                                               | ⚠️   |
| 3   | 提交在 main 上，CI 失败、没跑完或没跑过            | 推送 `v*` tag    | 关卡失败并给出 CI 的状态；CI 通过后重跑这次运行即可发布，不用重新打 tag                    | ⚠️   |
| 4   | `production` 环境没有 Cloudflare 凭据              | 推送 `v*` tag    | 在构建之前失败，写明缺哪两项；没有上传                                                     | ⬜   |
| 5   | `production` 环境设了人工批准                      | 推送 `v*` tag    | 批准之前不构建、不上传；拒绝后生产不变                                                     | ⚠️   |
| 6   | 上传完成，网络慢，大文件下载时间超过单次请求的时限 | （对账自动执行） | 只要还在收到数据就继续等，下载完再比对；停住不动超过时限才放弃并重试，用尽后报出原因与文件 | ✅   |

状态符号：⬜ 未开始 / ⚠️ 进行中或有保留 / ✅ 通过

验收证据：#1 由 `v0.0.1`、`v0.0.2` 和 `v0.0.3` 三次真实发布取证，见[发布记录](../../verification-report.md#2027-01-01-网页版发布-v003)。#2、#3 的关卡脚本已在本机对真实仓库的提交运行，判断正确，GitHub 上只触发过放行的情况，见[验收台账](../../verification-report.md#2026-12-31-us-015-打-tag-发布的本机验证)。#6 是 [live-check.spec.mjs](../../../scripts/deploy/live-check.spec.mjs) 里两条连真实本机 HTTP 服务器的用例。#5 的三次发布都停在等待批准，批准后才开始构建；还没有试过拒绝。#4 还没有实测。

## 技术笔记

- **为什么单独设 `production` 环境**：仓库级 secrets 对任何分支上的 workflow 都可见。环境的 secrets 只给声明了这个环境、并且通过环境规则的任务。
- **关卡不是安全边界**：tag 触发时用的是那个提交里的 `release.yml`，能推 tag 的人可以改掉关卡。防误操作靠关卡，防越权靠环境规则：只允许 `v*` tag，并设人工批准。
- **构建与发布分两步**：构建会运行第三方工具，凭据只交给发布那一步。
- **构建缓存**：同一提交在 main 的 CI 里构建过，发布时通常直接取那份产物；取不到就重新构建。
- **对账时限**：原来单次请求连同下载限 120 秒。2026-12-30 发布时有 8 个 2.8～14 MB 的文件因此报错，内容其实一致。现在这 120 秒管的是多久没有收到新数据。

## 实现文件

- `.github/workflows/release.yml` — 触发条件、关卡与发布
- `scripts/deploy/live-check.mjs` — 线上对账的时限

## References

- [D-16 发布到 Cloudflare Pages](../../decisions.md#d-16发布到-cloudflare-pages一键发布命令)
- [README「打 tag 发布」](../../../README.md#打-tag-发布)
- [GitHub 环境的保护规则](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)
