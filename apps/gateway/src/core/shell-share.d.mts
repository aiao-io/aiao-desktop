/** `mac`：整台 Mac；`folders`：只限共享的文件夹。 */
export type ShellScope = 'mac' | 'folders';
export interface ShellFolder {
  /** 真实路径，要先经 `inspectFolder` 核对。 */
  path: string;
  name: string;
  writable: boolean;
}
export type ShellGrant = { scope: 'mac' } | { scope: 'folders'; folders: readonly ShellFolder[] };

export interface ShellShare {
  available(): boolean;
  /** `active`：有桌面正在用。 */
  state(): { enabled: boolean; scope?: ShellScope; active: boolean };
  set(grant: ShellGrant | undefined): void;
}

export function createShellShare(helper: string): ShellShare;
