export interface ScreenApp {
  id: string;
  name: string;
}
/** 采集端：Mica 随附的采集程序，测试用替身。 */
export interface ScreenHost {
  close(): Promise<void>;
}
export type ScreenState =
  | { enabled: true; mode: 'view'; expiresAt: number }
  | { enabled: false; reason: 'off' | 'stopped' | 'expired' | 'permission' | 'shutdown' };
export type ScreenRefusal = 'invalid' | 'permission' | 'stopped' | 'unavailable';
export interface ScreenShare {
  state(): ScreenState;
  shared(): string[];
  viewer(): { origin: string; app: string } | null;
  apps(): Promise<ScreenApp[]>;
  check(): Promise<boolean>;
  request(): Promise<void>;
  enable(request: { hours?: unknown; apps?: unknown }): Promise<{ error?: ScreenRefusal }>;
  disable(): void;
  close(): Promise<void>;
}

export function createScreenShare(host: ScreenHost, now?: () => number, uptime?: () => number): ScreenShare;
