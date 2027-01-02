import { featureCatalog } from './feature-catalog';

/** 「远程窗口」（ADESK-US-220）的界面文案；应用名在壳层目录（启动台、Dock 也要用）。 */
export const REMOTE_WINDOW_EN = {
  'apps.remoteWechat.howTo':
    'Press the Gateway button at the top right to connect to the Mac where you use WeChat. In Mica → Remote Window there, add WeChat and turn sharing on.',
  'apps.remoteWindow.noGateway': 'Not connected to a Mac yet.',
  'apps.remoteWindow.noGateway.howTo':
    'Press the Gateway button at the top right to connect. The apps that Mac shares then appear here.',
  'apps.remoteWindow.apps.empty': 'No apps are shared yet. Add them in Mica → Remote Window on that Mac.',
  'apps.remoteWindow.reconnect': 'Reconnect',
  'apps.remoteWindow.addAccess':
    'This target was added without Remote windows access. In Settings → Remote targets, choose “Add capabilities…” for this target and select Remote windows.',
  'apps.remoteWindow.openSettings': 'Open Remote Targets Settings…',
  'apps.remoteWindow.status.shutdown':
    'Mica stopped its service on the target. This window reconnects when it starts again.',
  'apps.remoteWindow.status.unsupported':
    'This target does not offer remote windows. That Mac must run the Mica app, in a version that supports them; the command-line gateway does not have them.',
  'apps.remoteWindow.share.off': 'Remote windows are off on {target}.',
  'apps.remoteWindow.share.stopped': 'Remote windows were turned off on {target}.',
  'apps.remoteWindow.share.expired': 'The time allowed on {target} has run out, so remote windows are off.',
  'apps.remoteWindow.share.shutdown': 'Mica stopped its service on {target}, so remote windows are off.',
  'apps.remoteWindow.share.permission':
    '{target} no longer has the Screen Recording permission, so remote windows are off.',
  'apps.remoteWindow.share.howTo':
    'Turn them on in Mica → Remote Window on that Mac. They cannot be turned on from here. This page updates by itself.',
  'apps.remoteWindow.share.until': 'Open until {time}',
  'apps.remoteWindow.refresh': 'Refresh',
  'apps.remoteWindow.loading': 'Loading windows…',
  'apps.remoteWindow.launching': 'Opening {app} on {target}…',
  'apps.remoteWindow.launch': 'Open',
  'apps.remoteWindow.launchFailed': 'It could not be opened: {reason}',
  'apps.remoteWindow.none': '{app} has no open windows on {target}.',
  'apps.remoteWindow.none.viewOnly':
    'This share is view only, so apps cannot be opened from here. Open it on that Mac, or choose View and Control in Mica.',
  'apps.remoteWindow.outdated':
    'Update Mica on that Mac so its windows can be matched to apps. Get it from Gateway in the menu bar.',
  'apps.remoteWindow.listFailed': 'The window list could not be loaded: {reason}',
  'apps.remoteWindow.untitled': 'Untitled',
  'apps.remoteWindow.viewOnly': 'View only',
  'apps.remoteWindow.viewOnlyHint':
    'Clicks and typing are not sent: {target} shares this window as view only. To control it, choose View and Control in Mica → Remote Window there. This needs Mica 0.6.0 or later.',
  'apps.remoteWindow.control': 'Can control',
  'apps.remoteWindow.keys':
    'Click the picture to control this window. Typing then goes to it; press ⇧Esc to return the keyboard to this desktop. Shortcuts the browser keeps for itself are in the Send Keys menu.',
  'apps.remoteWindow.keyboard': 'Keyboard for the remote {app} window',
  'apps.remoteWindow.sendKeys': 'Send Keys',
  'apps.remoteWindow.menu': 'Remote',
  'apps.remoteWindow.leave': 'Return Keyboard to Desktop',
  'apps.remoteWindow.restore': 'Restore Window',
  'apps.remoteWindow.blocked.accessibility':
    'Clicks and typing do not reach {target}: Mica no longer has the Accessibility permission there. Allow it in System Settings → Privacy & Security → Accessibility on that Mac.',
  'apps.remoteWindow.blocked.hidden':
    'The last click or key was dropped because the window was not on screen on {target}.',
  'apps.remoteWindow.blocked.failed': '{target} dropped the last click or key.',
  'apps.remoteWindow.viewing': 'Remote window view',
  'apps.remoteWindow.picture': 'Live picture of a {app} window on {target}',
  'apps.remoteWindow.stop': 'Stop Viewing',
  'apps.remoteWindow.back': 'Back to Windows',
  'apps.remoteWindow.reopen': 'Open Again',
  'apps.remoteWindow.phase.opening': 'Waiting for the picture…',
  'apps.remoteWindow.phase.live': 'Live',
  'apps.remoteWindow.phase.offscreen': 'The window is minimized or not on screen. The picture returns when it is back.',
  'apps.remoteWindow.phase.locked': '{target} is locked. The picture returns after it is unlocked.',
  'apps.remoteWindow.phase.ended': 'Viewing ended: {reason}',
  'apps.remoteWindow.phase.retrying': 'Lost the connection to {target}. The picture returns once it reconnects.',
  'apps.remoteWindow.reason.closed': 'the window was closed',
  'apps.remoteWindow.reason.decode': 'this browser could not decode the picture',
  'apps.remoteWindow.reason.disconnected': 'the connection was lost',
  'apps.remoteWindow.reason.expired': 'the allowed time ran out',
  'apps.remoteWindow.reason.failed': 'the gateway sent an invalid message',
  'apps.remoteWindow.reason.off': 'remote windows are off on the target',
  'apps.remoteWindow.reason.notShared': 'the target does not share this app',
  'apps.remoteWindow.reason.outdated': 'Mica on the target needs an update',
  'apps.remoteWindow.reason.pairing_expired': 'the pairing expired',
  'apps.remoteWindow.reason.permission': 'the target no longer has the Screen Recording permission',
  'apps.remoteWindow.reason.quit': 'the app quit',
  'apps.remoteWindow.reason.refused': 'the target does not allow this window, or it no longer exists',
  'apps.remoteWindow.reason.replaced': 'another window was opened from this gateway',
  'apps.remoteWindow.reason.revoked': 'the pairing was revoked',
  'apps.remoteWindow.reason.shutdown': 'Mica stopped its service on the target',
  'apps.remoteWindow.reason.stopped': 'it was stopped on the target',
  'apps.remoteWindow.reason.timeout': 'the target did not answer in time',
  'apps.remoteWindow.reason.unavailable': 'the target could not capture the window'
} as const;

export const REMOTE_WINDOW_ZH = {
  'apps.remoteWechat.howTo': '点右上角的「网关」，连接你用微信的那台 Mac；再到它的 Mica「远程窗口」里添加微信并开启。',
  'apps.remoteWindow.noGateway': '还没有连接 Mac。',
  'apps.remoteWindow.noGateway.howTo': '点右上角的「网关」连接，那台 Mac 开放的应用就会列在这里。',
  'apps.remoteWindow.apps.empty': '还没有开放应用。请到那台 Mac 的 Mica「远程窗口」里添加。',
  'apps.remoteWindow.reconnect': '重连',
  'apps.remoteWindow.addAccess':
    '登记这个目标时没有勾选「远程窗口」。请到「设置 → 远程目标」，在这个目标上点「添加能力…」，勾选「远程窗口」。',
  'apps.remoteWindow.openSettings': '打开远程目标设置…',
  'apps.remoteWindow.status.shutdown': '目标上的 Mica 已停止服务。重新启动后，这里会自动接上。',
  'apps.remoteWindow.status.unsupported':
    '这个目标不提供远程窗口。需要在那台 Mac 上运行带界面的 Mica，并且版本支持远程窗口；命令行网关没有这项功能。',
  'apps.remoteWindow.share.off': '「{target}」没有开启远程窗口。',
  'apps.remoteWindow.share.stopped': '「{target}」已关闭远程窗口。',
  'apps.remoteWindow.share.expired': '「{target}」允许的时长已到，远程窗口已关闭。',
  'apps.remoteWindow.share.shutdown': '「{target}」上的 Mica 已停止服务，远程窗口已关闭。',
  'apps.remoteWindow.share.permission': '「{target}」的「屏幕录制」授权已撤销，远程窗口已关闭。',
  'apps.remoteWindow.share.howTo':
    '请到那台 Mac 的 Mica「远程窗口」里点「开启远程窗口」，不能从这里开启。开启后这里会自动更新。',
  'apps.remoteWindow.share.until': '开放到 {time}',
  'apps.remoteWindow.refresh': '刷新',
  'apps.remoteWindow.loading': '正在读取窗口…',
  'apps.remoteWindow.launching': '正在「{target}」上打开「{app}」…',
  'apps.remoteWindow.launch': '打开',
  'apps.remoteWindow.launchFailed': '无法打开：{reason}',
  'apps.remoteWindow.none': '「{target}」上的「{app}」没有打开的窗口。',
  'apps.remoteWindow.none.viewOnly':
    '这次开放的是「只看」，不能从这里打开应用。请在那台 Mac 上打开它，或在 Mica 里改为「查看和操作」。',
  'apps.remoteWindow.outdated': '请更新那台 Mac 上的 Mica，才能认出窗口属于哪个应用。点顶栏的「网关」下载。',
  'apps.remoteWindow.listFailed': '无法读取窗口列表：{reason}',
  'apps.remoteWindow.untitled': '无标题',
  'apps.remoteWindow.viewOnly': '只看',
  'apps.remoteWindow.viewOnlyHint':
    '点击和按键不会送出：「{target}」开放的是「只看」。要操作它，请在那台 Mac 的 Mica「远程窗口」里改为「查看和操作」。需要 Mica 0.6.0 或更高版本。',
  'apps.remoteWindow.control': '可操作',
  'apps.remoteWindow.keys':
    '点击画面即可操作这个窗口，之后键盘输入也发给它；按 ⇧Esc 把键盘交还桌面。浏览器自己占用的快捷键在「发送按键」菜单里。',
  'apps.remoteWindow.keyboard': '向远程的 {app} 窗口输入',
  'apps.remoteWindow.sendKeys': '发送按键',
  'apps.remoteWindow.menu': '远程',
  'apps.remoteWindow.leave': '把键盘交还桌面',
  'apps.remoteWindow.restore': '还原窗口',
  'apps.remoteWindow.blocked.accessibility':
    '点击和按键没有送到「{target}」：那台 Mac 上的 Mica 没有「辅助功能」授权了。请在它的「系统设置 → 隐私与安全性 → 辅助功能」里允许 Mica。',
  'apps.remoteWindow.blocked.hidden': '刚才的点击或按键没有送出：窗口当时不在「{target}」的屏幕上。',
  'apps.remoteWindow.blocked.failed': '「{target}」没有接受刚才的点击或按键。',
  'apps.remoteWindow.viewing': '远程窗口画面',
  'apps.remoteWindow.picture': '「{target}」上 {app} 窗口的实时画面',
  'apps.remoteWindow.stop': '停止查看',
  'apps.remoteWindow.back': '返回窗口列表',
  'apps.remoteWindow.reopen': '重新打开',
  'apps.remoteWindow.phase.opening': '正在等待画面…',
  'apps.remoteWindow.phase.live': '实时',
  'apps.remoteWindow.phase.offscreen': '窗口已最小化或不在屏幕上。恢复后继续显示画面。',
  'apps.remoteWindow.phase.locked': '「{target}」已锁屏。解锁后继续显示画面。',
  'apps.remoteWindow.phase.ended': '已停止查看：{reason}',
  'apps.remoteWindow.phase.retrying': '和「{target}」的连接断开了，正在重试。连上后继续显示画面。',
  'apps.remoteWindow.reason.closed': '窗口已关闭',
  'apps.remoteWindow.reason.decode': '这个浏览器无法解码画面',
  'apps.remoteWindow.reason.disconnected': '连接已中断',
  'apps.remoteWindow.reason.expired': '允许的时长已到',
  'apps.remoteWindow.reason.failed': '网关返回了无效消息',
  'apps.remoteWindow.reason.off': '目标没有开启远程窗口',
  'apps.remoteWindow.reason.notShared': '目标没有开放这个应用',
  'apps.remoteWindow.reason.outdated': '目标上的 Mica 需要更新',
  'apps.remoteWindow.reason.pairing_expired': '配对已到期',
  'apps.remoteWindow.reason.permission': '目标的「屏幕录制」授权已撤销',
  'apps.remoteWindow.reason.quit': '应用已退出',
  'apps.remoteWindow.reason.refused': '目标不允许查看这个窗口，或窗口已不存在',
  'apps.remoteWindow.reason.replaced': '这个网关上打开了另一个窗口',
  'apps.remoteWindow.reason.revoked': '配对已撤销',
  'apps.remoteWindow.reason.shutdown': '目标上的 Mica 已停止服务',
  'apps.remoteWindow.reason.stopped': '已在目标上停止',
  'apps.remoteWindow.reason.timeout': '目标没有及时回应',
  'apps.remoteWindow.reason.unavailable': '目标无法采集这个窗口'
} satisfies Record<keyof typeof REMOTE_WINDOW_EN, string>;

export const useRemoteWindowI18n = featureCatalog(REMOTE_WINDOW_EN, REMOTE_WINDOW_ZH);
