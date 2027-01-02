import type { ScreenShare } from './screen-share.mjs';
import type { SharedFolders } from './shared.mjs';
import type { ShellShare } from './shell-share.mjs';
import type { TlsOptions } from './tls-listener.mjs';

export interface Gateway {
  url: string;
  transcriptDirectory?: string;
  pairedOrigin(): string | null;
  /** 现在的桌面是不是从外网连着。 */
  pairedExternally(): boolean;
  /** 多接受一个 `https://` 外网地址，或用 `null` 关闭；`uploadLimit` 是这条路一次最多能传的字节数。 */
  setExternal(address: string | null, uploadLimit?: number): void;
  /** 登记一次检查：从外网地址取 `path`，回来的 `answer` 要对得上。 */
  probe(): { path: string; answer: string };
  pairingStatus(): { paired: boolean; expiresAt: number | null };
  issue(): string;
  replaceCode(code: string): string;
  revoke(): void;
  close(): Promise<void>;
}

export function modelBase(value: string | undefined): string | undefined;
export function operatorGateway(
  origin: string | null,
  apiKey: string | undefined,
  options: {
    authToken?: string;
    consoleProfile?: string;
    claudePath?: string;
    baseUrl?: string;
    pairingCode?: string;
    historyRoot?: string;
    transcriptRoot?: string;
    codingRoot?: string;
    projectsRoot?: string;
    models?: readonly string[];
    efforts?: readonly string[];
    overlayRoot?: string;
    loopbackPort: number;
    screen?: ScreenShare;
    /** 这台 Mac 自己的终端，只有 Mica 传入；命令行网关用 Docker 隔离的那一种。 */
    terminal?: ShellShare;
    folders?: SharedFolders;
    tls?: TlsOptions;
  }
): Promise<Gateway>;
