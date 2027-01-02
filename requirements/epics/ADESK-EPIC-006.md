---
id: ADESK-EPIC-006
status: In Progress
startDate: TBD
targetDate: TBD
owner: jimmy
---

# 远程文件夹与远程应用

## 愿景

在一台电脑的网页桌面里，直接使用另一台电脑上的文件夹和应用。文件夹出现在 Finder 的「网络」里，能打开、保存、用 Aiao Code 开发；应用以单个窗口显示和操作。开放什么、能不能写，都由那台电脑前的本人决定。

2026-12-29 负责人确定以远程文件夹和远程应用为核心，原有的 Claude 编码暂停（[D-37](../decisions.md#d-37远程文件夹与远程应用是核心功能)）。

## 为什么单列一个 Epic

[ADESK-EPIC-003](ADESK-EPIC-003.md) 解决集成 Web 应用在当前浏览器桌面中的登记、加载和窗口宿主。远程应用还需要远程目标注册、连接会话、操作调度、结果回传、远程权限、断线恢复和远程数据来源边界，属于跨机器的运行模型，单独管理验收和风险。

## 目标

远程文件夹：

- [ ] 本人在 Mica 里选择共享的文件夹和权限，网关提供接口，桌面只同步变化的部分（[ADESK-US-223](../stories/application/ADESK-US-223-remote-folder-sharing-and-sync.md)）。
- [ ] 在 Finder「网络」里像用本地磁盘一样使用远程文件夹（[ADESK-US-219](../stories/application/ADESK-US-219-remote-files.md)）。
- [ ] 为远程文件夹初始化 Git，查看改动、提交、推送和拉取（[ADESK-US-225](../stories/application/ADESK-US-225-remote-folder-git.md)）。
- [ ] 用 Aiao Code 打开远程文件夹开发（[ADESK-US-224](../stories/application/ADESK-US-224-remote-folder-in-aiao-code.md)）。
- [ ] 不开网页桌面，也能在另一台电脑的访达里挂载共享文件夹（[ADESK-US-228](../stories/application/ADESK-US-228-webdav-mount.md)）。

远程应用：

- [ ] 经被控端本人开启后，在桌面查看并操作局域网内另一台 Mac 上的单个应用窗口（[ADESK-US-220](../stories/application/ADESK-US-220-remote-window.md)），画面异常时能查看并复制诊断信息（[ADESK-US-222](../stories/application/ADESK-US-222-remote-window-diagnostics.md)）。
- [ ] 配对一次以后自动连接，打开「远程窗口」就看到能用的应用；在 Mica 里能添加和拖入应用（[ADESK-US-227](../stories/application/ADESK-US-227-pair-once-app-launcher.md)）。
- [ ] 在 Mac 安装版里进入融合模式，远程应用的窗口像本机应用一样摆在系统里，随时能切回来（[ADESK-US-231](../stories/application/ADESK-US-231-coherence-mode.md)）。

共同基础：

- [ ] 登记和删除授权远程目标、声明能力，图形版 Mica 能在局域网里提供服务并恢复连接（[ADESK-US-210](../stories/application/ADESK-US-210-remote-app-simulation-and-scheduling.md)）。
- [ ] 两台电脑之间能手动输入短配对码完成配对，桌面来源默认受限（[ADESK-US-221](../stories/application/ADESK-US-221-gateway-pairing-code.md)）。
- [ ] 两台电脑不在同一个网络时，用本人自己的 Tailscale 或 Cloudflare 连接，Mica 里有教学和检查（[ADESK-US-230](../stories/application/ADESK-US-230-mica-external-access.md)）。
- [ ] 在桌面 Terminal 里连接远程目标执行命令（[ADESK-US-215](../stories/application/ADESK-US-215-remote-terminal.md)）。
- [ ] 经被控端本人开启后，在桌面 Terminal 里使用那台 Mac 自己的终端，范围是整台 Mac 或选定的文件夹（[ADESK-US-229](../stories/application/ADESK-US-229-mica-terminal.md)）。
- [ ] 正式产品 1.0 起，提供给用户的 Mica 安装包都经过正式签名与公证，不合格的包发不出来（[ADESK-US-014](../stories/platform/ADESK-US-014-mica-signed-release.md)）。

暂停：

- [x] Mica 与桌面隐藏 Claude 编码的入口，代码和数据保留（[ADESK-US-226](../stories/application/ADESK-US-226-park-claude-coding.md)）。涉及 [ADESK-US-213](../stories/application/ADESK-US-213-remote-coding-client.md)、[ADESK-US-214](../stories/application/ADESK-US-214-working-tree-overlay-sync.md)，以及已交付的 US-217、US-218。

## 故事

> 本清单只列范围，**不带状态**。状态见 [status-overview](../status-overview.md)（真相源是各 story 的 YAML `status`）。

- [ADESK-US-210 远程目标登记、能力声明与连接会话](../stories/application/ADESK-US-210-remote-app-simulation-and-scheduling.md) (High)
- [ADESK-US-213 远程编码客户端](../stories/application/ADESK-US-213-remote-coding-client.md) (High)
- [ADESK-US-214 工作区未提交变更回显与提交清理](../stories/application/ADESK-US-214-working-tree-overlay-sync.md) (High)
- [ADESK-US-215 远程终端](../stories/application/ADESK-US-215-remote-terminal.md) (High)
- [ADESK-US-217 cladue 设置与退出](../stories/application/ADESK-US-217-cladue-settings-and-quit.md) (High)
- [ADESK-US-218 cladue 记住配对](../stories/application/ADESK-US-218-cladue-remember-pairing.md) (Medium)
- [ADESK-US-219 远程文件夹：在 Finder「网络」里使用另一台电脑的文件夹](../stories/application/ADESK-US-219-remote-files.md) (High)
- [ADESK-US-220 远程窗口：查看与操作远程 Mac 上的应用窗口](../stories/application/ADESK-US-220-remote-window.md) (High)
- [ADESK-US-221 跨机配对：可手抄的配对码与桌面来源限制](../stories/application/ADESK-US-221-gateway-pairing-code.md) (High)
- [ADESK-US-222 远程窗口的画面信息与诊断复制](../stories/application/ADESK-US-222-remote-window-diagnostics.md) (Low)
- [ADESK-US-223 远程文件夹的共享、接口与增量同步](../stories/application/ADESK-US-223-remote-folder-sharing-and-sync.md) (High)
- [ADESK-US-224 用 Aiao Code 打开远程文件夹开发](../stories/application/ADESK-US-224-remote-folder-in-aiao-code.md) (High)
- [ADESK-US-225 远程文件夹的 Git：初始化、提交、推送与拉取](../stories/application/ADESK-US-225-remote-folder-git.md) (High)
- [ADESK-US-226 暂停 Claude 编码，Mica 与桌面改以远程文件夹和远程应用为主](../stories/application/ADESK-US-226-park-claude-coding.md) (High)
- [ADESK-US-227 一次配对、远程应用列表与 Mica 新界面](../stories/application/ADESK-US-227-pair-once-app-launcher.md) (High)
- [ADESK-US-228 用 WebDAV 挂载共享文件夹](../stories/application/ADESK-US-228-webdav-mount.md) (Medium)
- [ADESK-US-229 Mica 的远程终端：使用那台 Mac 自己的终端](../stories/application/ADESK-US-229-mica-terminal.md) (High)
- [ADESK-US-230 从外网连接 Mica：用自己的 Tailscale 或 Cloudflare](../stories/application/ADESK-US-230-mica-external-access.md) (High)
- [ADESK-US-231 融合模式：远程应用的窗口像本机应用一样摆在系统里](../stories/application/ADESK-US-231-coherence-mode.md) (High)
- [ADESK-US-014 Mica 安装包的正式签名与发布检查](../stories/platform/ADESK-US-014-mica-signed-release.md) (Low)

## 非目标

- 当前浏览器版或 PWA 自动获得远程执行能力。
- 把任意公网地址或未知机器变成无需授权的远程代理。
- 复制整台远程操作系统桌面，以及音频、摄像头、USB 和操作系统级设备转发。单个应用窗口的画面与操作由 [ADESK-US-220](../stories/application/ADESK-US-220-remote-window.md) 承接，边界见 [D-36](../decisions.md#d-36远程窗口的范围与授权边界)。
- 长期无人值守的远程控制，以及由 Aiao 提供的公网中继。从外网连接只用本人自己的服务（[D-41](../decisions.md#d-41从外网连接只用本人自己的-tailscale-或-cloudflare)）。
- 把远程文件夹整个复制到本地磁盘，或收进桌面备份。远程文件夹在 Finder 里以 `/Volumes` 下的磁盘出现，本地只有可清除的缓存和待上传的内容；只有用户拖到本地的才是普通本地文件。
- 用 WebDAV 代替网页里的「网络」。它只是同一份共享的另一个入口，没有增量同步、离线保存和 Git（[D-39](../decisions.md#d-39webdav-入口的范围与授权边界)）。
- 为远程机器提供 root、管理员或超出应用授权范围的隐式权限。
