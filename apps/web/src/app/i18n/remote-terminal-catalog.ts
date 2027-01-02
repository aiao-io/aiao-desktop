import { featureCatalog } from './feature-catalog';

export const REMOTE_TERMINAL_EN = {
  'apps.terminal.targetLabel': 'Target',
  'apps.terminal.codeLabel': 'Pairing code',
  'apps.terminal.connect': 'Connect',
  'apps.terminal.chooseRemote': 'Choose a remote target',
  'apps.terminal.noRemoteTargets': 'Add a target with Terminal access in Settings → Remote targets.',
  'apps.terminal.openRemote': 'Remote Shell…',
  'apps.terminal.pairAgain': 'Pair Again',
  'apps.terminal.reconnect': 'Reconnect',
  'apps.terminal.remoteShell': 'Remote shell',
  'apps.terminal.remoteReach.folders': 'Connected to that Mac. Commands can use only its shared folders.',
  'apps.terminal.remoteReach.isolated': 'Isolated remote shell connected.',
  'apps.terminal.remoteReach.mac': 'Connected to that Mac. Commands can use all of it.',
  'apps.terminal.remoteStatus.busy': 'The remote shell is already in use. Close it and try again.',
  'apps.terminal.remoteStatus.closed': 'Remote shell ended.',
  'apps.terminal.remoteStatus.connecting': 'Connecting to the gateway…',
  'apps.terminal.remoteStatus.disabled':
    'This gateway doesn’t offer a terminal. If you use Mica, update it to the latest version.',
  'apps.terminal.remoteStatus.disconnected': 'Connection lost. Reconnect to recover the shell.',
  'apps.terminal.remoteStatus.expired':
    'The connection was lost for too long, so that shell has ended. Connect to start a new one.',
  'apps.terminal.remoteStatus.failed': 'The remote shell could not run. Check the gateway and try again.',
  'apps.terminal.remoteStatus.inputBlocked': 'Input could not be sent. Open a new shell.',
  'apps.terminal.remoteStatus.newPairing': 'This session is unavailable. Use a new pairing code to start a shell.',
  'apps.terminal.remoteStatus.opening': 'Starting the remote shell…',
  'apps.terminal.remoteStatus.outputLost': 'Some output is no longer available. Start a new shell.',
  'apps.terminal.remoteStatus.reconnecting': 'Recovering the remote shell…',
  'apps.terminal.remoteStatus.rejected': 'The gateway rejected the pairing code.',
  'apps.terminal.remoteStatus.stopped':
    'The remote terminal was turned off, or its access was reduced, on that Mac. This session has ended.',
  'apps.terminal.remoteStatus.targetDenied': 'Choose a target that grants Terminal access.',
  'apps.terminal.remoteStatus.turnedOff':
    'Remote Terminal is off on that Mac. Turn it on in Mica under Remote Terminal, then connect again.',
  'apps.terminal.remoteStatus.unreachable': 'The gateway could not be reached. Try again.'
} as const;

export const REMOTE_TERMINAL_ZH = {
  'apps.terminal.targetLabel': '目标',
  'apps.terminal.codeLabel': '配对码',
  'apps.terminal.connect': '连接',
  'apps.terminal.chooseRemote': '选择远程目标',
  'apps.terminal.noRemoteTargets': '在「设置 → 远程目标」中添加具备终端能力的远程目标。',
  'apps.terminal.openRemote': '远程 Shell…',
  'apps.terminal.pairAgain': '重新配对',
  'apps.terminal.reconnect': '重连',
  'apps.terminal.remoteShell': '远程 shell',
  'apps.terminal.remoteReach.folders': '已连接那台 Mac 的终端，只能用共享的文件夹。',
  'apps.terminal.remoteReach.isolated': '已连接隔离的远程 shell。',
  'apps.terminal.remoteReach.mac': '已连接那台 Mac 的终端，可以用整台 Mac。',
  'apps.terminal.remoteStatus.busy': '远程终端已在使用中。关闭后重试。',
  'apps.terminal.remoteStatus.closed': '远程 shell 已结束。',
  'apps.terminal.remoteStatus.connecting': '正在连接网关…',
  'apps.terminal.remoteStatus.disabled': '这个网关不提供终端。用 Mica 时请更新到最新版本。',
  'apps.terminal.remoteStatus.disconnected': '连接已中断。重连可尝试恢复 shell。',
  'apps.terminal.remoteStatus.expired': '断开的时间太长，原来的 shell 已经结束。点「连接」开启新的。',
  'apps.terminal.remoteStatus.failed': '远程 shell 运行失败。请检查网关并重试。',
  'apps.terminal.remoteStatus.inputBlocked': '输入发送失败。请开启新的 shell。',
  'apps.terminal.remoteStatus.newPairing': '该会话已不可用。请用新的配对码启动 shell。',
  'apps.terminal.remoteStatus.opening': '正在启动远程 shell…',
  'apps.terminal.remoteStatus.outputLost': '部分输出已无法找回。请开启新的 shell。',
  'apps.terminal.remoteStatus.reconnecting': '正在恢复远程 shell…',
  'apps.terminal.remoteStatus.rejected': '网关拒绝了配对码。',
  'apps.terminal.remoteStatus.stopped': '那台 Mac 关闭了远程终端，或收窄了范围，这次的终端已经结束。',
  'apps.terminal.remoteStatus.targetDenied': '请选择具备终端能力的远程目标。',
  'apps.terminal.remoteStatus.turnedOff': '那台 Mac 没有开启远程终端。请在 Mica 的「远程终端」里开启，再连接一次。',
  'apps.terminal.remoteStatus.unreachable': '无法连接网关。请重试。'
} satisfies Record<keyof typeof REMOTE_TERMINAL_EN, string>;

export const useRemoteTerminalI18n = featureCatalog(REMOTE_TERMINAL_EN, REMOTE_TERMINAL_ZH);
