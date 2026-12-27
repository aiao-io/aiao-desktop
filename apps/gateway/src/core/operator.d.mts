import type { ScreenShare } from './screen-share.mjs';
import type { TlsOptions } from './tls-listener.mjs';

export interface Gateway {
  url: string;
  transcriptDirectory?: string;
  pairedOrigin(): string | null;
  pairingStatus(): { paired: boolean; expiresAt: number | null };
  issue(): string;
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
    tls?: TlsOptions;
  }
): Promise<Gateway>;
