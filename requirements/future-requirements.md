# Aiao Desktop 后续方向

已立项的方向见 [status-overview](status-overview.md)（状态）与 [roadmap](roadmap.md)（顺序与依赖）；本页保留候选方向与已毕业条目的去向；已立项工作的当前状态以故事为准。

## 当前孵化

先用门禁与冒烟守住产品结构和既有桌面行为（[ADESK-EPIC-001](epics/ADESK-EPIC-001.md)、[ADESK-EPIC-002](epics/ADESK-EPIC-002.md)），再按具体场景扩展。

## 已立项的新方向

[Tauri 原生桌面版与本地运行时](epics/ADESK-EPIC-005.md) 已从候选方向立项并进入开发，三个故事都在进行中，正式安装包尚未验收。首版故事覆盖安装启动、工作区迁移、升级卸载和故障恢复，目标平台先定为 macOS 与 Windows。它不会改变当前浏览器版和 PWA 的交付边界，也不承诺浏览器与安装版实时同步。

[远程文件夹与远程应用](epics/ADESK-EPIC-006.md) 已从候选方向立项，是当前的核心（[D-37](decisions.md#d-37远程文件夹与远程应用是核心功能)）。远程文件夹由 [US-219](stories/application/ADESK-US-219-remote-files.md)、[US-223](stories/application/ADESK-US-223-remote-folder-sharing-and-sync.md)～[US-225](stories/application/ADESK-US-225-remote-folder-git.md) 承接，待开发。查看和操作另一台 Mac 上的应用窗口由 [US-220](stories/application/ADESK-US-220-remote-window.md) 承接：本机「只看」已随 Mica 0.4.2 发布，本机鼠标键盘操作已随 Mica 0.7.0 发布，局域网未开工。目标登记与连接由 [US-210](stories/application/ADESK-US-210-remote-app-simulation-and-scheduling.md)、远程终端由 [US-215](stories/application/ADESK-US-215-remote-terminal.md) 承接，已在本机档验收，跨机未验收。从外网连接 Mica 由 [US-230](stories/application/ADESK-US-230-mica-external-access.md) 承接，2027-01-02 立项，代码已完成，差验收。Claude 编码（[US-213](stories/application/ADESK-US-213-remote-coding-client.md)、[US-214](stories/application/ADESK-US-214-working-tree-overlay-sync.md)）暂停。

让远程应用的窗口像本机应用一样摆在系统里，由 [US-231](stories/application/ADESK-US-231-coherence-mode.md) 承接，2027-01-02 立项，只在安装版里做，先做 Mac（[D-43](decisions.md#d-43融合模式只在安装版里做先做-mac)）；剪贴板随它的阶段 2 做。

以下没有立项，完成范围评审前不进入交付承诺：整台桌面、由 Aiao 提供的公网中继、Windows 被控端和声音；使用远程机器的网络出口；跨会话调度。

## 候选方向

以下方向仍需要具体使用场景、能力缺口和独立验收范围后再立故事，不随当前故事自动承诺：

- **运营批准应用目录已立项**：[US-207](stories/application/ADESK-US-207-approved-app-catalog.md) 已完成源码与本地正式构建验收，完整性、版本化入口、精确来源与卸载范围见 [D-22](decisions.md#d-22运营批准目录与版本切换)。初始正式目录为空；真实版本条目仍需运营和发布方提供。

- **远程文件夹的后续**：先把 [D-37](decisions.md#d-37远程文件夹与远程应用是核心功能) 的首版做完，再按实际需要逐条立项。
  - 把选中的文件夹整个留在本地离线使用；删除时移到远程电脑的废纸篓；两台远程电脑之间直接传文件。
  - 用 GitHub Desktop 应用打开远程仓库；在 Git 面板里处理合并冲突。
- **安装版与 Mica 之间自建 P2P 直连**（2027-01-02 负责人提出可以考虑）：两台电脑不在同一个网络时，不装 Tailscale 也能连接。
  - 场景：不想或不能在两台电脑上安装和登录 Tailscale 的人，用安装版操作外面的那台 Mac。网页版不在范围内。
  - 现在的判断：可行，建议用 iroh；换来的是省事，不是更快；仍要有人运行中继。比较和做法见[评估](plans/2027-01-02-p2p-transport-research.md)。
  - 解锁条件：①经 Tailscale 直连的操作延迟已经测出来（[US-231](stories/application/ADESK-US-231-coherence-mode.md) 的 AC#6），并且画面通道本身够快；②两台电脑、两个网络的原型给出直连比例和延迟；③负责人决定中继由谁运行和付费，并改定 [D-41](decisions.md#d-41从外网连接只用本人自己的-tailscale-或-cloudflare)。
- **用户安装任意 Web 应用**：用户输入网址安装、应用商店、代码签名和批准流程。批准边界仍是 [D-10](decisions.md#d-10应用分三类登记在同一张表里)；这需要独立的安全模型，不是上一条的扩展。
- **Aiao Code 显式复制已毕业**：[US-208](stories/application/ADESK-US-208-aiao-code-file-copy.md) 使用现有 Orbit 文件面板完成单文件/项目 ZIP 复制，单次 512 KiB，两个存储域独立；嵌入本机文件夹输入与取消失败路径已验收。通用弹窗、持续目录句柄、多选和拖放等仍是候选；GitHub 授权另走 [US-203 #7](stories/application/ADESK-US-203-aiao-code.md#验收标准) 的专用回跳，不扩大 sandbox。
- **外网内容本地化已毕业**：[US-113](stories/desktop/ADESK-US-113-offline-resources.md) 已完成本地壁纸预缓存、实际断网切换及天气地图真实失败、陈旧状态与重试。远程应用与离线世界地图不在本次范围。
- **各内置应用的内部功能逐项验收已毕业**：[逐应用台账](plans/2026-11-17-builtin-workflows.md)记录了各应用主要任务与失败恢复的本地正式构建验收，涉及 [US-109](stories/desktop/ADESK-US-109-document-workflow.md)（TextEdit）、[US-110](stories/desktop/ADESK-US-110-file-management.md)（Finder）和 US-114～US-127；终端由 [US-102](stories/desktop/ADESK-US-102-local-data-and-real-disk.md) 与 [US-211](stories/application/ADESK-US-211-git-terminal-workspace.md) 覆盖。台账里记为未接入的能力，有的后来已补上（如 Freeform 的撤销与重做，见 [US-124](stories/desktop/ADESK-US-124-freeform-workflow.md)）；仍然缺少的按具体场景另立故事，不自动承诺。

## 使用闭环与数据保障

下面的候选来自对需求完整性的评审：现有故事回答了「怎样打开应用、怎样组织代码、怎样验收」，对「用户完成一项工作、失败以后怎样保住成果」回答得少。它们**不是对当前版本的新增承诺**，最小验收范围是立项草案；前两项已由 US-109～US-111 完成，扩大使用范围的其余条件见 [roadmap](roadmap.md#扩大使用范围的条件)。

- **本地数据保障已毕业**：[US-111](stories/desktop/ADESK-US-111-backup-and-storage-health.md) 完成备份恢复与存储健康，[US-109](stories/desktop/ADESK-US-109-document-workflow.md) 完成保存状态与未保存保护；以下保留立项前的场景与范围草案。
  - 场景：用户已经能把真实的工作成果写进浏览器本地库，而数据只在当前浏览器的这个站点（Origin）下——清除站点数据、换浏览器、换域名都会丢。OPFS 受浏览器配额限制，清除站点数据会清掉它；普通存储与获得持久化授权的存储清理条件不同，所以「刷新后还在」是测试结论，不是数据永久安全。
  - 历史缺口（已由 US-111 处理）：没有备份与导出（[ADESK-US-102](stories/desktop/ADESK-US-102-local-data-and-real-disk.md)、[ADESK-US-106](stories/desktop/ADESK-US-106-database-upgrade-path.md) 都明确排除）；TextEdit 新建保存、关闭保护和冲突处理已按本次授权立项为 [US-109](stories/desktop/ADESK-US-109-document-workflow.md)，其自动验收单独记录；配额不足、存储不可用、Worker 初始化失败、没有 OPFS 的浏览器上的行为没有验收（[D-07](decisions.md#d-07系统数据存在本地-sqlite) 的 IndexedDB 后备只覆盖库文件）；写文件体与写目录行是两步，中断后可能留下孤儿文件体；「抹掉」只重置磁盘卷，用户界面没说清清除了什么、没清什么。
  - 最小验收范围草案：①保存状态（保存中 / 已保存 / 保存失败）可见，失败时编辑内容保留、旧内容不变、存储恢复后可重试，成功后才显示「已保存」；②新建的 TextEdit 文档有保存入口，未保存时关窗或退出有处理选项；③导出：把文件树、文件体、应用记录与偏好导出成一个一致的快照，新浏览器配置导入后内容一致，损坏的包被拒绝且原数据不变，明确不含远程应用在它自己来源下的数据；④存储健康：显示空间估计与不可用状态，容量不足时保存失败不破坏旧内容；⑤「抹掉」的确认、取消与各数据域的清理范围写清（用户文件、各应用记录、系统偏好、游戏 localStorage、终端镜像、远程应用数据分别是否清除），执行被打断后的结果有定义。
  - 解锁条件：定下主要用户与「扩大使用范围」的条件（[roadmap](roadmap.md#扩大使用范围的条件)）；在 [ADESK-US-106](stories/desktop/ADESK-US-106-database-upgrade-path.md) 的升级 / 降级基线之后做范围评审。[ADESK-US-004](stories/platform/ADESK-US-004-custom-domain.md) 的跨域名迁移依赖其中的导出 / 导入。
- **本机文件与虚拟磁盘互通已毕业**：[US-110](stories/desktop/ADESK-US-110-file-management.md) 完成本机批量导入、256 MiB 上限、单文件原字节下载及失败反馈；集成应用复制协作已由 US-208 独立完成本地正式构建验收。
- **冲突与删除恢复已毕业**：[US-109](stories/desktop/ADESK-US-109-document-workflow.md) 完成文档冲突及另存副本，[US-110](stories/desktop/ADESK-US-110-file-management.md) 完成废纸篓恢复、重名保留与原目录失效后的显式选择。后续其他应用冲突按具体场景补齐。
- **文件类型关联与 Open With 已毕业**：[US-212](stories/desktop/ADESK-US-212-file-info-and-open-with.md) 按 [D-28](decisions.md#d-28文件类型关联与打开方式) 完成扩展名级默认应用、Open With 与未知类型提示，Finder、桌面图标、聚焦搜索与终端 `open` 共用一条契约；「最近使用」跳过已不存在的文件。按单个文件指定打开方式、唤起系统 Safari / Preview 不在该故事范围内。
- **应用停止与资源管理已毕业**：[US-112](stories/desktop/ADESK-US-112-runtime-activity.md) 完成真实窗口列表、协商关闭与受控游戏隐藏暂停；D-15 已允许可读生命周期桥接。跨源应用冻结和操作系统资源测量仍不承诺。
- **数据与能力说明入口已毕业**：桌面帮助说明本站保存什么、抹掉与重置会影响什么、哪些数据会发往远程，以及权限被拒时怎么处理（[逐应用台账](plans/2026-11-17-builtin-workflows.md) B07）；远程应用的数据不进备份、抹掉时也会保留，写在备份与抹掉的界面里。它与 [ADESK-US-007](stories/platform/ADESK-US-007-external-content-disclosure.md)（第三方来源说明）并列，不替代它。
- **命令发现（帮助与快捷键替代已毕业）**：桌面帮助已能搜索本地文件与备份、抹掉与重置、远程数据、权限和快捷键五类说明（[逐应用台账](plans/2026-11-17-builtin-workflows.md) B07）；[US-107](stories/desktop/ADESK-US-107-shell-interaction-coverage.md) 已把被浏览器或系统占用的快捷键及其界面入口登记在[能力矩阵](capability-matrix.md#快捷键)。按名称搜索应用菜单命令、在帮助里写明支持范围仍是候选。
- **完整离线**：桌面 PWA 的离线启动与版本更新已由 [ADESK-US-009](stories/platform/ADESK-US-009-pwa.md) 交付并独立断网验收。远程集成应用、外网内容、未下载的终端资源仍需网络；扩大这些离线保证前另行立项，冒烟拦截外网不能代替验收。
