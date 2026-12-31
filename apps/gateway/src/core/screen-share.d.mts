export interface ScreenApp {
  id: string;
  name: string;
}
/** 采集端：Mica 随附的采集程序，测试用替身。 */
export interface ScreenHost {
  close(): Promise<void>;
}
export type ScreenState =
  | { enabled: true; mode: 'view' | 'control' }
  | { enabled: false; reason: 'off' | 'stopped' | 'permission' | 'shutdown' };
export type ScreenRefusal = 'invalid' | 'permission' | 'accessibility' | 'stopped' | 'unavailable';
export interface ScreenShare {
  state(): ScreenState;
  /** `app` 是正在看的应用，几个应用用顿号隔开。 */
  viewer(): { origin: string; app: string } | null;
  apps(): Promise<ScreenApp[]>;
  installed(): Promise<ScreenApp[]>;
  describe(wanted: { apps?: string[]; paths?: string[] }): Promise<ScreenApp[]>;
  icons(ids: string[], size: number): Promise<Record<string, string>>;
  check(): Promise<boolean>;
  checkInput(): Promise<boolean>;
  request(): Promise<void>;
  requestInput(): Promise<void>;
  enable(request: { apps?: unknown; control?: unknown }): Promise<{ error?: ScreenRefusal }>;
  adjust(request: { apps?: unknown }): Promise<{ error?: ScreenRefusal }>;
  disable(): void;
  close(): Promise<void>;
}

export function createScreenShare(host: ScreenHost): ScreenShare;
