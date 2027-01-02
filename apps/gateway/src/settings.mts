import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { randomFixedCode, strongFixedCode } from './core/pairing.mjs';
import type { ScreenApp } from './core/screen-share.mjs';
import type { ShellScope } from './core/shell-share.mjs';
import { readExternal, type External } from './external.mjs';
import { folderName, MAX_FOLDERS, type SharedFolder } from './folders.mjs';
import type { Lan } from './lan.mjs';

/** Mica 记住的设置（ADESK-US-227）。模型 API Key 不在其中，它只在内存里。 */
export interface Settings {
  /** 固定配对码；本人不换就一直有效。 */
  code: string;
  /** 允许配对的桌面来源；空的表示不限来源，只凭配对码。 */
  origin: string;
  port: number;
  /** 局域网服务（ADESK-US-210）：地址、证书和私钥的位置。关掉以后还记着，不用重填。 */
  lan: Lan;
  /** 外网访问（ADESK-US-230）：开没开，以及本人填的地址。关掉以后还记着。 */
  external: External;
  projectsRoot: string;
  /** 上次选的 Claude 编码认证方式；`off` 是没有启用编码。 */
  auth: 'off' | 'api' | 'local';
  baseUrl: string;
  /** 共享的文件夹（ADESK-US-223）。 */
  folders: SharedFolder[];
  /** 能不能用 WebDAV 挂载这些文件夹（ADESK-US-228），以及它单独的密码；第一次开启时才生成。 */
  webdav: boolean;
  webdavPassword: string;
  /** 远程终端（ADESK-US-229）开没开，以及能用整台 Mac 还是只限共享的文件夹。重新打开 Mica 后沿用。 */
  terminal: boolean;
  terminalScope: ShellScope;
  /** 远程窗口的应用名单和能不能操作。只是记住选择，开启仍要本人点。 */
  apps: ScreenApp[];
  control: boolean;
  /** 界面语言。宿主在运行环境备好之前就要用，自己读这一项（`main.rs` 的 `saved_language`）。 */
  language: Language;
}

export type Language = 'system' | 'zh' | 'en';
export const isLanguage = (value: unknown): value is Language => value === 'system' || value === 'zh' || value === 'en';

export const isShellScope = (value: unknown): value is ShellScope => value === 'mac' || value === 'folders';

export const MAX_APPS = 64;
const FILE = 'mica.json';

const text = (value: unknown, limit: number): value is string => typeof value === 'string' && value.length <= limit;

function readApps(value: unknown): ScreenApp[] {
  if (!Array.isArray(value)) return [];
  const apps = new Map<string, ScreenApp>();
  for (const row of value) {
    if (text(row?.id, 256) && row.id && text(row.name, 256)) apps.set(row.id, { id: row.id, name: row.name });
  }
  return [...apps.values()].slice(0, MAX_APPS);
}

function readFolders(value: unknown): SharedFolder[] {
  if (!Array.isArray(value)) return [];
  const folders = new Map<string, SharedFolder>();
  for (const row of value) {
    if (text(row?.path, 4096) && isAbsolute(row.path) && folderName(row.name))
      folders.set(row.path, { path: row.path, name: row.name, writable: row.writable === true });
  }
  return [...folders.values()].slice(0, MAX_FOLDERS);
}

const port = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1024 && value <= 65535 ? value : fallback;

const path = (value: unknown): string => (text(value, 4096) && isAbsolute(value) ? value : '');

/** 开着却坏了一项的，仍算开着：启动时会说明缺什么，不会悄悄改成只监听本机。 */
export function readLan(value: unknown): Lan {
  const stored = (value ?? {}) as Partial<Record<keyof Lan, unknown>>;
  return {
    enabled: stored.enabled === true,
    host: text(stored.host, 64) ? stored.host : '',
    port: port(stored.port, 8443),
    cert: path(stored.cert),
    key: path(stored.key)
  };
}

/** 逐项校验：一项坏了只有那一项回到默认，不连累其余的。 */
export function parseSettings(value: unknown): Settings {
  const stored = (value ?? {}) as Partial<Record<keyof Settings, unknown>>;
  const { code, origin, projectsRoot, auth, baseUrl, folders, webdav, webdavPassword } = stored;
  const { terminal, terminalScope, apps, control, language } = stored;
  const mountable = strongFixedCode(webdavPassword);
  return {
    code: strongFixedCode(code) ? code : randomFixedCode(),
    origin: text(origin, 2048) ? origin : 'https://desktop.aiao.io',
    port: port(stored.port, 4414),
    lan: readLan(stored.lan),
    external: readExternal(stored.external),
    projectsRoot: path(projectsRoot),
    auth: auth === 'api' || auth === 'local' ? auth : 'off',
    baseUrl: text(baseUrl, 2048) ? baseUrl : '',
    folders: readFolders(folders),
    webdav: mountable && webdav === true,
    webdavPassword: mountable ? webdavPassword : '',
    terminal: terminal === true,
    /* 认不出的范围按小的算。 */
    terminalScope: isShellScope(terminalScope) ? terminalScope : 'folders',
    apps: readApps(apps),
    control: control === true,
    language: isLanguage(language) ? language : 'system'
  };
}

/**
 * 没有文件或内容坏了，就当作第一次使用；配对码在这时生成，并立即写下来，不然下次打开又变了。
 * 文件在、却读不了时直接报错，不拿新的配对码盖掉它。
 */
export async function loadSettings(directory: string): Promise<Settings> {
  let stored: { code?: unknown } | undefined;
  try {
    stored = JSON.parse(await readFile(join(directory, FILE), 'utf8'));
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
      throw error;
  }
  const settings = parseSettings(stored);
  if (stored?.code !== settings.code) await saveSettings(directory, settings);
  return settings;
}

/** 里面有配对码和挂载密码，目录和文件都只有本人能读。先写临时文件再改名，中途断电不会留下半份。 */
export async function saveSettings(directory: string, settings: Settings): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  const temp = join(directory, `.mica-${randomBytes(12).toString('hex')}.tmp`);
  try {
    await writeFile(temp, JSON.stringify(settings, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temp, join(directory, FILE));
  } finally {
    await rm(temp, { force: true });
  }
}
