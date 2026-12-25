# 下一次网页版发布：准备

候选是本文件合入后的 `main`。上传由产品负责人决定，这里只做到上传之前。命令的完整说明见 [README「发布」](../../README.md#发布)。

## 现在的线上版本

| 项目     | 值                                                                                                                            |
| -------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 源提交   | `ed90a04`：Pages 部署记录与重新构建都指向它，重建的 `index.html` 和 `ngsw.json` 列出的 637 个文件与线上逐个相同（2026-12-25） |
| 入口     | `main-HRLVALZC.js`，`index.html` 的 SHA-256 `0941318702dc67b5c9d753bdab208bd3baad1d05f3a35b2b05348f50aca23aa1`                |
| 数据版本 | `2026120502`                                                                                                                  |
| 回滚点   | Pages 部署 `817db711-d74a-4631-aa62-7a5f9a482fda`（<https://817db711.aiao-desktop.pages.dev>）                                |

## 用户会看到的变化

- 关掉浏览器再打开，恢复原来的窗口。以前 30 秒内重开只有默认的 Finder。
- 点进嵌入的应用（例如 Aiao Code），它的窗口会成为当前窗口。
- 终端里的 Python 不再偶尔丢掉后半段输出还显示成功；终端的文件请求出错时会报错，不再整个卡死。
- 编码窗口连接后保留工作区面板。
- 修复 VoiceOver 走查发现的焦点、播报与快捷键问题。
- 首次安装、恢复备份或抹除之后浏览器崩溃，重开仍打开最新的数据。以前磁盘上的指针可能落后最多约一分钟，会打开旧数据。
- 远程编码的网关崩溃后重新连接，由模型写完的那一轮只出现一次。

## 数据与回滚

- 打开新版时原地升级，数据版本从 `2026120502` 升到 `2026122501`，文件、设置和备忘录都保留（[证据](../evidence/2026-12-25/upgrade-from-production-ed90a04.json)）。
- **升级是单向的。** 回滚到 `817db711` 以后，打开过新版的浏览器会看到「需要更新」，数据不丢，但要等换回新版才能用。没打开过新版的浏览器不受影响。
- 当前数据的位置从新版起多记一份在 OPFS 的 `aiao-desktop-location.json`。旧版不认它：如果浏览器在指针写盘之前崩溃，接着又回滚到旧版使用，之后换回新版时以这份记录为准，旧版期间写的内容不会显示。
- **线上版本导出的备份不能恢复到新版**，备份只认同一数据版本（[ADESK-US-111](../stories/desktop/ADESK-US-111-backup-and-storage-health.md)）。需要留存的用户，升级后重新导出一份。

## 发布前必须先合入

| 问题                                       | 状态                                                                                         |
| ------------------------------------------ | -------------------------------------------------------------------------------------------- |
| 安装版升级失败后打开旧版，两边都看不到数据 | [#32](https://github.com/aiao-io/aiao-desktop/pull/32)                                       |
| 浏览器写盘之前崩溃，重开后打开旧数据       | 与本节同一个 PR；五种强杀场景由 `pnpm nx run aiao-desktop-e2e:verify-initial-workspace` 复验 |
| macOS 安装版从 Dock 退出丢文稿             | 与本节同一个 PR；只影响安装版，注销与关机待真实设备验收                                      |

## 发布步骤

1. 在干净的工作树检出候选提交，运行 `pnpm nx run aiao-desktop:verify`。
2. 从步骤 1 留下的产物记下完整产物摘要和入口摘要，之后不再重新构建。
3. 量冷启动：`pnpm nx run aiao-desktop-e2e:measure-launch-latency --parallel=1 -- --brotli --enforce-budget`，P95 不高于 3000 ms，报告里的产物摘要与步骤 2 一致。
4. 核对线上基线。本机登录了多个 Cloudflare 账号时，先用 `CLOUDFLARE_ACCOUNT_ID` 指定项目所在的账号，否则命令会停下：

   ```bash
   pnpm nx run aiao-desktop:preflight-production -- --previous-index-sha256=0941318702dc67b5c9d753bdab208bd3baad1d05f3a35b2b05348f50aca23aa1
   ```

5. 用步骤 2 的摘要做一次 `deploy --excludeTaskDependencies -- --dry-run "--expected-artifact-sha256=…"`。
6. **负责人同意后**，去掉 `--dry-run`，加上步骤 4 的 `--previous-index-sha256`，正式上传。
7. 按 README 跑 `verify-domains` 和两个域名的 `verify-aiao-code`，把结果记进[验收台账](../verification-report.md)。

步骤 4 已在 2026-12-25 试跑通过：三个地址都匹配上面的入口摘要。发布当天要重跑。
