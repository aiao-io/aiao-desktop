import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { stateDirectory, validateConfig } from './config.mjs';
import { checkModels, type ModelProvider } from './core/coding-models.mjs';
import { codingHistoryOptions } from './core/operator-config.mjs';
import { modelBase, operatorGateway, type Gateway } from './core/operator.mjs';
import { randomFixedCode, strongFixedCode } from './core/pairing.mjs';
import { screenHost } from './core/screen-host.mjs';
import { createScreenShare, type ScreenShare } from './core/screen-share.mjs';
import { DAV_ROOT, DAV_USER } from './core/shared-dav.mjs';
import { createShellShare } from './core/shell-share.mjs';
import {
  checkExternal,
  externalOrigin,
  externalProblem,
  funnelOn,
  isVia,
  tailscaleAddress,
  UPLOAD_LIMIT,
  type CheckReport
} from './external.mjs';
import { CODING } from './features.mjs';
import { folderDesk } from './folders.mjs';
import { lanAddresses, lanProblem, type Lan } from './lan.mjs';
import {
  isLanguage,
  isShellScope,
  loadSettings,
  MAX_APPS,
  parseSettings,
  readLan,
  saveSettings,
  type Settings
} from './settings.mjs';

type Request = Record<string, unknown>;

const profile = join(homedir(), '.config/anthropic');
// 仅由原生宿主在清空环境后传入，IPC 请求不能指定可执行文件。
const claude = process.env.MICA_CLAUDE_PATH;
const screenHelper = process.env.MICA_SCREEN_PATH;
const shellHelper = process.env.MICA_SHELL_PATH;
/** 只有测试传入替身；平时到固定的位置找。 */
const tailscalePath = process.env.MICA_TAILSCALE_PATH;
/** 没有启动服务时也要能列应用、改名单，所以共享不随网关创建；网关停止时把它一起关掉。 */
const screen = screenHelper ? createScreenShare(screenHost(screenHelper)) : undefined;
const directory = stateDirectory(process.env);
let settings: Settings;
/** 设置没能写下来：这次照常用，但界面要说明下次打开会变。 */
let unsaved = false;
try {
  settings = await loadSettings(directory);
} catch {
  settings = parseSettings({});
  unsaved = true;
}

/** 共享清单也不随网关创建：没有启动服务时一样能看、能改。 */
const folders = folderDesk(
  () => settings.folders,
  next => remember({ folders: next }),
  (next, apply) => revoke({ folders: next }, apply),
  openTerminal
);
const openMount = () => folders.shared.dav.setPassword(settings.webdav ? settings.webdavPassword : undefined);
openMount();

const terminal = shellHelper ? createShellShare(shellHelper) : undefined;
/** 按现在的设置和共享的文件夹放行；收窄时正在用的终端当场结束。 */
function openTerminal() {
  const { terminal: enabled, terminalScope: scope } = settings;
  const grant = scope === 'mac' ? { scope } : { scope, folders: folders.listed() };
  terminal?.set(enabled ? grant : undefined);
}
openTerminal();

/** 只采信宿主校验过的 CLI 的状态分类，不将账号信息、输出或错误写入 IPC。 */
function loginStatus(cwd: string, isolated: boolean): Promise<'none' | 'console' | 'unsupported' | 'unknown'> {
  if (!claude) return Promise.resolve('unknown');
  const env = {
    PATH: process.env.PATH,
    HOME: isolated ? cwd : homedir(),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    ...(isolated && { CLAUDE_CONFIG_DIR: join(cwd, '.claude'), ANTHROPIC_CONFIG_DIR: profile })
  };
  return new Promise(resolve => {
    execFile(
      claude,
      ['--setting-sources', '', 'auth', 'status', '--json'],
      { cwd, env, timeout: 4500, maxBuffer: 65536, encoding: 'utf8' },
      (error, stdout) => {
        try {
          const result: Request = JSON.parse(stdout);
          if (error?.code === 1 && result.loggedIn === false) return resolve('none');
          if (error || result.loggedIn !== true) return resolve('unknown');
          const consoleLogin = isolated && result.apiProvider === 'firstParty' && result.authMethod === 'oauth_token';
          resolve(consoleLogin ? 'console' : 'unsupported');
        } catch {
          resolve('unknown');
        }
      }
    );
  });
}

async function detectLogin() {
  const cwd = await mkdtemp(join(tmpdir(), 'aiao-login-'));
  try {
    // 先用与推理一致的隔离环境验证 Console 档案；普通 Claude Code 登录只用来解释为何不能使用。
    const login = await loginStatus(cwd, true);
    return login === 'none' ? await loginStatus(cwd, false) : login;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

function detect() {
  return detectLogin().catch(() => 'unknown' as const);
}

async function credentials({ auth, apiKey, baseUrl }: Request): Promise<ModelProvider | { error: string }> {
  if (auth !== 'api' && auth !== 'local') return { error: '请选择认证方式。' };
  if (typeof apiKey !== 'string' || (auth === 'api' && !/^[!-~]{1,4096}$/u.test(apiKey)))
    return { error: '请输入有效的模型 API Key。' };
  if (auth === 'local' && (apiKey || baseUrl)) return { error: '本机登录不能同时设置 API Key 或模型地址。' };
  if (auth === 'local' && (await detect()) !== 'console') {
    return { error: '本机 Console 登录不可用，请重新检测或手动切换到 API Key。' };
  }
  if (typeof baseUrl !== 'string') return { error: '模型地址无效。' };
  try {
    return {
      apiKey,
      baseUrl: modelBase(baseUrl),
      consoleProfile: auth === 'local' ? profile : undefined,
      claudePath: claude
    };
  } catch {
    return { error: '请检查 Base URL。仅本机允许 HTTP，地址中不能包含凭据、查询参数或片段。' };
  }
}

/** 界面给的只是改了的几项；端口填错时照原样留着，好说明原因。 */
function wantedLan(request: Request): Lan {
  const wanted = { ...settings.lan, ...(request.lan as object | undefined) };
  return { ...readLan(wanted), port: Number(wanted.port) };
}

const ONE_WAY = '外网访问和局域网服务只能开一个。请先关闭另一个。';

/** 开着的外网访问和这次要用的来源、监听方式配不配得上；缺一项时不悄悄关掉它，说明原因。 */
function externalConflict(origin: string, lan: boolean): string | undefined {
  if (!settings.external.enabled) return undefined;
  return lan ? ONE_WAY : externalProblem(settings.external, origin);
}

/** 没有给出的设置沿用上次的。`coding` 为假只是这次不启用编码，不改变记住的认证方式。 */
async function start(request: Request) {
  const { origin = settings.origin, port = settings.port, projectsRoot = settings.projectsRoot } = request;
  const auth = request.auth ?? settings.auth;
  const { apiKey = '', baseUrl = auth === 'api' ? settings.baseUrl : '' } = request;
  if (typeof origin !== 'string') return { error: '请检查桌面来源。' };
  const coding = CODING && request.coding !== false && auth !== 'off';
  const provider = coding ? await credentials({ auth, apiKey, baseUrl }) : undefined;
  if (provider && 'error' in provider) return provider;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 0 || port > 65535) return { error: '端口无效。' };
  const lan = wantedLan(request);
  const problem = externalConflict(origin, lan.enabled) ?? (lan.enabled && (await lanProblem(lan, origin)));
  if (problem) return { error: problem };
  let config;
  try {
    config = validateConfig({
      origin: origin || 'http://127.0.0.1',
      projectsRoot: coding ? projectsRoot : '',
      codingRoot: '',
      historyRoot: ''
    });
    modelBase(config.origin);
  } catch {
    return { error: '请检查桌面来源、项目目录和模型地址。仅本机允许 HTTP。' };
  }
  try {
    const service = await operatorGateway(origin ? config.origin : null, provider?.apiKey, {
      baseUrl: provider?.baseUrl,
      consoleProfile: provider?.consoleProfile,
      claudePath: provider?.claudePath,
      pairingCode: settings.code,
      loopbackPort: port,
      ...(lan.enabled && { tls: lan }),
      projectsRoot: config.projectsRoot,
      screen,
      terminal,
      folders: folders.shared,
      ...(CODING && codingHistoryOptions({}))
    });
    service.issue();
    openExternal(service);
    await folders.check();
    await remember({
      origin,
      /* 0 是让系统挑端口，只有测试这么用。 */
      ...(port && { port }),
      lan,
      ...(CODING && request.auth !== undefined && { auth: coding ? (auth as 'api' | 'local') : 'off' }),
      ...(coding && { baseUrl: provider?.baseUrl ?? '', projectsRoot: config.projectsRoot ?? '' })
    }).catch(() => {
      unsaved = true;
    });
    return { ...service, provider };
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EADDRINUSE') {
      return { error: '端口被占用，请更换端口或停止其他网关。' };
    }
    return { error: '启动失败，请检查项目目录权限，或关闭使用同一会话目录的其他网关。' };
  }
}

async function remember(change: Partial<Settings>) {
  const next = { ...settings, ...change };
  await saveSettings(directory, next);
  settings = next;
  unsaved = false;
}

class NotKept extends Error {}

/**
 * 收回权限的改动先生效再保存：设置写不下来时，已经收回的不能照旧能用。
 * 没写下来的留在内存里，下一次保存时一起写。服务没有启动时没有什么要收回，写不下来就是没有改。
 */
async function revoke(change: Partial<Settings>, apply: () => unknown): Promise<undefined> {
  if (!gateway) {
    await remember(change);
    await apply();
    return undefined;
  }
  settings = { ...settings, ...change };
  unsaved = true;
  await apply();
  await remember({}).catch(cause => {
    throw new NotKept('The change is in effect but was not saved', { cause });
  });
  return undefined;
}

let gateway: (Gateway & { provider?: ModelProvider }) | undefined;
const lifetime = new AbortController();
type CheckResult = { models: string[] } | { tested: true } | { error: string };
let checking: Promise<void> | undefined;
let lastCheck: CheckResult | undefined;

async function inspect(provider: ModelProvider, model?: string): Promise<CheckResult> {
  try {
    const result = await checkModels(provider, model, lifetime.signal);
    if (!('failure' in result)) return result;
    if (result.failure === 'timeout') return { error: '模型服务响应超时，请检查网络后重试。' };
    if (result.failure === 'missing') return { error: '所选模型已不在列表中，请重新读取模型列表。' };
    if (result.failure === 'inference') return { error: '测试未收到有效回复，请检查模型权限、账户额度和消息接口。' };
    if (provider.consoleProfile) return { error: '无法读取 Console 模型，请检查登录状态和网络。' };
    const status = result.status;
    const hint =
      status === 401 || status === 403 ? '请检查 API Key 和模型权限。'
      : status === 429 ? '请求过于频繁或额度不足，请稍后重试。'
      : '请检查网络和 Base URL，Mica 会自动追加 /v1/models。';
    return { error: `无法读取模型列表${status ? `（HTTP ${status}）` : ''}。${hint}` };
  } catch {
    return { error: '模型检查未完成，请检查运行环境后重试。' };
  }
}

async function diagnostic(request: Request) {
  const model = request.action === 'test_model' ? request.model : undefined;
  if (request.action === 'test_model' && (typeof model !== 'string' || !model)) return { error: '请先选择模型。' };
  const selected = typeof model === 'string' ? model : undefined;
  /* 带着凭据来的是还没启用的配置，宿主为它单独起进程；不带的才用正在运行的凭据，也不接受换地址。 */
  if ('auth' in request) {
    const provider = await credentials(request);
    return 'error' in provider ? provider : inspect(provider, selected);
  }
  if (!gateway || 'apiKey' in request || 'baseUrl' in request) return { error: '请先填写模型认证信息。' };
  const { provider } = gateway;
  if (!provider) return { error: '请先启用 Claude 编码服务。' };
  if (checking) return { error: '正在检查模型，请稍候。' };
  // 运行中不能让上游网络请求占用串行管道，否则检查期间无法换配对码或停止共享。
  checking = inspect(provider, selected).then(result => {
    lastCheck = result;
    checking = undefined;
  });
  return { pending: true };
}

const refusals = {
  invalid: '名单里的应用都找不到了，请重新添加应用。',
  permission: 'Mica 还没有「屏幕录制」授权，远程窗口没有开启。请在系统设置里允许 Mica，再试一次。',
  accessibility:
    'Mica 还没有「辅助功能」授权，不能操作鼠标和键盘，远程窗口没有开启。请在系统设置里允许 Mica，或改成「只看」。',
  stopped: '开启途中被停止，远程窗口没有开启。需要时请再开启一次。',
  unavailable: '无法读取窗口，远程窗口没有开启。请稍后重试。'
};

type Failure = { error: string };
const UNSAVED = '无法保存设置，请检查主目录下 .aiao-gateway 文件夹的权限和磁盘空间。';
const REVERTS =
  '已经生效，但没能保存：重新启动服务或重新打开 Mica，会回到原来的设置。请检查主目录下 .aiao-gateway 文件夹的权限和磁盘空间。';
const ids = (value: unknown) => (Array.isArray(value) ? value.filter(id => typeof id === 'string') : []);

/**
 * 开启用记住的名单。已经在用同一种方式共享时不重新开启，不断开正在看的桌面。
 * 卸载了的应用跳过，不拦着其余的。
 */
async function turnOn(share: ScreenShare, { control }: Request): Promise<Failure | undefined> {
  const state = share.state();
  const apps = (await share.describe({ apps: settings.apps.map(app => app.id) })).map(app => app.id);
  const same = state.enabled && (state.mode === 'control') === control;
  const { error } = await (same ? share.adjust({ apps }) : share.enable({ apps, control }));
  if (error) return { error: refusals[error] };
  await remember({ control: control === true });
}

/** 正在共享时，新的名单当场生效；名单空了就关闭。 */
async function showApps(share: ScreenShare) {
  if (!settings.apps.length) share.disable();
  if (!share.state().enabled) return;
  const { error } = await share.adjust({ apps: settings.apps.map(app => app.id) });
  /* 名单已经改了却没能生效，不能让拿掉的应用继续被看。 */
  if (error) share.disable();
}

async function addApps(share: ScreenShare, request: Request) {
  const [wanted, paths] = [ids(request.ids), ids(request.paths)];
  const found = await share.describe({ apps: wanted, paths });
  const apps = new Map([...settings.apps, ...found].map(app => [app.id, app]));
  if (apps.size > MAX_APPS) return { error: `最多添加 ${MAX_APPS} 个应用。` };
  const added = [...apps.values()].slice(settings.apps.length).map(app => app.name);
  if (added.length) {
    await remember({ apps: [...apps.values()] });
    await showApps(share);
  }
  return { ...status(), added, ignored: wanted.length + paths.length - found.length };
}

/** 远程窗口只在这里开启、改名单和关闭（D-36）：网络侧没有对应的接口。返回空表示照常回服务状态。 */
const screenActions: Record<string, (share: ScreenShare, request: Request) => Promise<object | undefined> | void> = {
  screen_on: async (share, request) => (gateway ? turnOn(share, request) : { error: '请先启动服务，再开启远程窗口。' }),
  screen_off: share => share.disable(),
  async screen_check(share) {
    const [permitted, controllable] = await Promise.all([share.check(), share.checkInput()]);
    return { permitted, controllable };
  },
  screen_permission(share, { input }) {
    return (input === true ? share.requestInput() : share.request()).then(
      () => ({}),
      () => ({
        error:
          input === true ?
            '无法打开系统设置，请手动前往「隐私与安全性 → 辅助功能」。'
          : '无法打开系统设置，请手动前往「隐私与安全性 → 屏幕与系统音频录制」。'
      })
    );
  },
  /** 可以添加的应用：正在运行的排在前面。 */
  async app_choices(share) {
    const [running, installed] = await Promise.all([share.apps(), share.installed()]);
    const active = new Set(running.map(app => app.id));
    const rows = [
      ...running.map(app => ({ ...app, running: true })),
      ...installed.filter(app => !active.has(app.id)).map(app => ({ ...app, running: false }))
    ];
    return { choices: rows };
  },
  app_icons: async (share, request) => ({
    icons: await share.icons(ids(request.ids).slice(0, MAX_APPS), request.large === true ? 128 : 64)
  }),
  app_add: addApps,
  app_remove: (share, { id }) => revoke({ apps: settings.apps.filter(app => app.id !== id) }, () => showApps(share))
};

/** 开关 WebDAV 挂载，或换掉它的密码；当场生效，已经挂载的立即断开。 */
async function changeMount({ enabled = settings.webdav, replace }: Request): Promise<Failure | undefined> {
  if (typeof enabled !== 'boolean') return { error: '无效操作。' };
  const webdavPassword = (replace !== true && settings.webdavPassword) || randomFixedCode();
  const change = { webdav: enabled, webdavPassword };
  /* 正开着时，关闭和换密码都是收回。 */
  if (settings.webdav && (!enabled || replace === true)) return revoke(change, openMount);
  await remember(change);
  openMount();
}

/** 开关远程终端，或换它的范围（D-40）；和远程窗口一样只在这里改，网络侧没有对应的接口。 */
async function changeTerminal({ enabled, scope }: Request): Promise<Failure | undefined> {
  const change: Partial<Settings> = {
    ...(typeof enabled === 'boolean' && { terminal: enabled }),
    ...(isShellScope(scope) && { terminalScope: scope })
  };
  const wanted = [enabled, scope].filter(value => value !== undefined).length;
  if (!terminal || !wanted || Object.keys(change).length !== wanted) return { error: '无效操作。' };
  const narrower = enabled === false || (scope === 'folders' && settings.terminalScope === 'mac');
  if (settings.terminal && narrower) return revoke(change, openTerminal);
  await remember(change);
  openTerminal();
}

/** 按现在的设置多接受外网地址，或不再接受。 */
function openExternal(service = gateway) {
  const { enabled, via, address } = settings.external;
  service?.setExternal(enabled ? address : null, UPLOAD_LIMIT[via]);
}

let reaching: AbortController | undefined;
let reached: CheckReport | undefined;

/** 关掉或换了地址，正在做的检查和上一次的结果都不作数。 */
function forgetReach() {
  reaching?.abort();
  reaching = undefined;
  reached = undefined;
}

/** 从外网地址绕回来要几秒，结果随状态给出，期间不耽误别的操作。 */
function checkReach() {
  const { enabled, via, address } = settings.external;
  if (!gateway || !enabled || reaching) return;
  const { probe } = gateway;
  const run = new AbortController();
  reaching = run;
  reached = undefined;
  const done = (report?: CheckReport) => {
    if (reaching !== run) return;
    reaching = undefined;
    reached = report;
  };
  void checkExternal({
    via,
    address,
    origin: settings.origin,
    probe,
    funnel: async () => via === 'tailscale' && (await funnelOn(address, tailscalePath)),
    signal: AbortSignal.any([lifetime.signal, run.signal])
  }).then(done, () => done());
}

/** 开关外网访问（D-41）：当场生效，不重启服务，本机的连接不受影响。 */
async function changeExternal({ enabled, ...request }: Request): Promise<Failure | undefined> {
  const { via, address } = { ...settings.external, ...request };
  if (typeof enabled !== 'boolean' || !isVia(via) || typeof address !== 'string') return { error: '无效操作。' };
  const apply = () => {
    forgetReach();
    openExternal();
  };
  if (!enabled) return revoke({ external: { ...settings.external, enabled } }, apply);
  const problem = settings.lan.enabled ? ONE_WAY : externalProblem({ enabled, via, address }, settings.origin);
  if (problem) return { error: problem };
  await remember({ external: { enabled, via, address: externalOrigin(address) ?? '' } });
  apply();
  checkReach();
}

const PRIVACY = 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders';

/** 文件夹只在这里共享、取消和开放挂载：网络侧没有对应的接口。返回空表示照常回服务状态。 */
const folderActions: Record<string, (request: Request) => Promise<object | undefined>> = {
  async folder_add({ paths }) {
    const result = await folders.add(ids(paths));
    return { ...status(), ...result };
  },
  async folder_change({ path, name, writable }) {
    const error = await folders.change(path, { name, writable });
    return error ? { error } : undefined;
  },
  async folder_remove({ path }) {
    await folders.remove(path);
    return undefined;
  },
  async folder_check() {
    await folders.check();
    return undefined;
  },
  webdav_change: changeMount,
  folder_permission: () =>
    new Promise(resolve => {
      execFile('/usr/bin/open', [PRIVACY], error =>
        resolve(error ? { error: '无法打开系统设置，请手动前往「隐私与安全性 → 文件与文件夹」。' } : undefined)
      );
    })
};

async function replaceCode({ code = randomFixedCode() }: Request): Promise<Failure | undefined> {
  if (!strongFixedCode(code))
    return { error: '配对码要有 16 到 64 位，只用字母、数字、下划线和连字符，并且至少有 8 个不同的字符。' };
  return revoke({ code }, () => gateway?.replaceCode(code));
}

async function changeLanguage({ language }: Request): Promise<Failure | undefined> {
  if (!isLanguage(language)) return { error: '无效操作。' };
  await remember({ language });
}

/** 设置和服务状态一起给：界面只认这一份，不自己另存。 */
function status() {
  const { code, lan, external, webdav, webdavPassword, terminal: enabled, terminalScope, ...saved } = settings;
  const configured = lan.enabled ? `https://${lan.host}:${lan.port}` : `http://127.0.0.1:${settings.port}`;
  const address = gateway?.url ?? configured;
  return {
    code,
    /** 桌面要填的连接地址；服务没有启动时是启动以后的地址。 */
    address,
    lan: { ...lan, addresses: lanAddresses() },
    external: { ...external, ...(reaching && { checking: true }), ...(reached && { check: reached }) },
    webdav: { enabled: webdav, address: `${address}${DAV_ROOT}/`, user: DAV_USER, password: webdavPassword },
    settings: { ...saved, folders: folders.view() },
    coding: CODING,
    ...(unsaved && { unsaved }),
    ...(gateway && {
      endpoint: gateway.url,
      pairedOrigin: gateway.pairedOrigin(),
      pairedExternally: gateway.pairedExternally(),
      auth:
        gateway.provider ?
          gateway.provider.consoleProfile ?
            'local'
          : 'api'
        : 'off'
    }),
    ...(screen && { screen: { ...screen.state(), viewer: screen.viewer() } }),
    ...(terminal && { terminal: { enabled, scope: terminalScope, active: terminal.state().active } })
  };
}

async function handle(request: Request): Promise<object> {
  const action = String(request.action);
  if (action === 'status' || action === 'settings') return status();
  if (CODING) {
    if (action === 'models' || action === 'test_model') return diagnostic(request);
    if (action === 'model_result' && gateway)
      return checking ? { pending: true } : (lastCheck ?? { error: '请先检查模型。' });
    if (action === 'auth') return { login: await detect() };
  }
  if (action === 'start' && !gateway) {
    const result = await start(request);
    if ('error' in result) return result;
    gateway = result;
    return status();
  }
  /* 先核对再重启：填错时不打断正在用的服务。 */
  if (action === 'lan_check') {
    const error = settings.external.enabled ? ONE_WAY : await lanProblem(wantedLan(request), settings.origin);
    return error ? { error } : {};
  }
  if (action === 'external_change') return (await changeExternal(request)) ?? status();
  if (action === 'external_address') return tailscaleAddress(tailscalePath);
  if (action === 'external_check') {
    checkReach();
    return status();
  }
  if (action === 'replace_code') return (await replaceCode(request)) ?? status();
  if (action === 'terminal_change') return (await changeTerminal(request)) ?? status();
  if (action === 'language') return (await changeLanguage(request)) ?? status();
  if (Object.hasOwn(folderActions, action)) return (await folderActions[action](request)) ?? status();
  if (!screen || !Object.hasOwn(screenActions, action)) return { error: '当前状态不支持此操作。' };
  return (await screenActions[action](screen, request)) ?? status();
}

/** 走到这里的只有三种：收回了却没能保存、设置写不下去，或采集程序没有回应。 */
function failure(error: unknown): Failure {
  if (error instanceof NotKept) return { ...status(), error: REVERTS };
  return { error: error instanceof Error && 'syscall' in error ? UNSAVED : '无法读取这台 Mac 上的应用，请稍后重试。' };
}

// 只与宿主走匿名管道，不开 HTTP 管理口。宿主异常退出时 EOF 同样关闭网关。
try {
  for await (const line of createInterface({ input: process.stdin })) {
    const response = await handle(JSON.parse(line)).catch(failure);
    process.stdout.write(JSON.stringify(response) + '\n');
  }
} finally {
  lifetime.abort();
  await Promise.all([gateway?.close() ?? screen?.close(), checking]);
}
