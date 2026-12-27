import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { validateConfig } from './config.mjs';
import { checkModels, type ModelProvider } from './core/coding-models.mjs';
import { codingHistoryOptions } from './core/operator-config.mjs';
import { modelBase, operatorGateway, type Gateway } from './core/operator.mjs';
import { screenHost } from './core/screen-host.mjs';
import { createScreenShare, type ScreenShare } from './core/screen-share.mjs';

type Request = Record<string, unknown>;

const profile = join(homedir(), '.config/anthropic');
// 仅由原生宿主在清空环境后传入，IPC 请求不能指定可执行文件。
const claude = process.env.MICA_CLAUDE_PATH;
const screenHelper = process.env.MICA_SCREEN_PATH;

/** 只采信宿主校验过的 CLI 的状态分类，不将账号信息、输出或错误写入 IPC。 */
function status(cwd: string, isolated: boolean): Promise<'none' | 'console' | 'unsupported' | 'unknown'> {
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
    const login = await status(cwd, true);
    return login === 'none' ? await status(cwd, false) : login;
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

async function start(request: Request) {
  const { origin, port, projectsRoot } = request;
  if (typeof origin !== 'string') return { error: '请检查桌面来源。' };
  const coding = request.coding !== false;
  if (request.screen === true && !screenHelper) return { error: '此安装包缺少远程窗口采集组件。' };
  const screen = screenHelper && request.screen !== false ? createScreenShare(screenHost(screenHelper)) : undefined;
  if (!coding && !screen) return { error: '请至少选择一项服务。' };
  const provider = coding ? await credentials(request) : undefined;
  if (provider && 'error' in provider) return provider;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 0 || port > 65535) return { error: '端口无效。' };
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
    const { apiKey, ...options } = provider ?? {};
    const service = await operatorGateway(origin ? config.origin : null, apiKey, {
      ...options,
      loopbackPort: port,
      projectsRoot: config.projectsRoot,
      screen,
      ...codingHistoryOptions({})
    });
    return { ...service, provider, origin, screen };
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EADDRINUSE') {
      return { error: '端口被占用，请更换端口或停止其他网关。' };
    }
    return { error: '启动失败，请检查项目目录权限，或关闭使用同一会话目录的其他网关。' };
  }
}

let gateway: (Gateway & { provider?: ModelProvider; origin: string; screen?: ScreenShare }) | undefined;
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
  if (!gateway) {
    const provider = await credentials(request);
    return 'error' in provider ? provider : inspect(provider, selected);
  }
  if ('auth' in request || 'apiKey' in request || 'baseUrl' in request)
    return { error: '请先停止服务再更换模型配置。' };
  const { provider } = gateway;
  if (!provider) return { error: '请先启用 Claude 编码服务。' };
  if (checking) return { error: '正在检查模型，请稍候。' };
  // 运行中不能让上游网络请求占用串行管道，否则检查期间无法撤销配对。
  checking = inspect(provider, selected).then(result => {
    lastCheck = result;
    checking = undefined;
  });
  return { pending: true };
}

const refusals = {
  invalid: '请选择开启时长和至少一个正在运行的应用。',
  permission: 'Mica 还没有「屏幕录制」授权，远程窗口没有开启。请在系统设置里允许 Mica，再试一次。',
  stopped: '开启途中被停止，远程窗口没有开启。需要时请再开启一次。',
  unavailable: '无法读取窗口，远程窗口没有开启。请稍后重试。'
};

/** 远程窗口只在这里开启和关闭（D-36）：网络侧没有对应的接口。返回空表示照常回服务状态。 */
async function share(screen: ScreenShare, request: Request) {
  if (request.action === 'screen_off') return screen.disable();
  if (request.action === 'screen_on') {
    const { error } = await screen.enable(request);
    return error && { error: refusals[error] };
  }
  if (request.action === 'screen_permission') {
    return screen.request().then(
      () => ({}),
      () => ({ error: '无法打开系统设置，请手动前往「隐私与安全性 → 屏幕与系统音频录制」。' })
    );
  }
  try {
    const [apps, permitted] = await Promise.all([screen.apps(), screen.check()]);
    return { apps, permitted };
  } catch {
    return { error: '无法读取正在运行的应用，请稍后重试。' };
  }
}

const SCREEN_ACTIONS = ['screen_apps', 'screen_on', 'screen_off', 'screen_permission'];

async function handle(request: Request) {
  const { action } = request;
  if (action === 'models' || action === 'test_model') return diagnostic(request);
  if (action === 'model_result' && gateway)
    return checking ? { pending: true } : (lastCheck ?? { error: '请先检查模型。' });
  if (action === 'auth' && !gateway) return { login: await detect() };
  if (action === 'start' && !gateway) {
    const result = await start(request);
    if ('error' in result) return result;
    gateway = result;
  } else if (gateway?.screen && SCREEN_ACTIONS.includes(String(action))) {
    const result = await share(gateway.screen, request);
    if (result) return result;
  } else if (!gateway || !['issue', 'status', 'revoke'].includes(String(action))) {
    return { error: '当前状态不支持此操作。' };
  }
  if (action === 'revoke') gateway.revoke();
  const code = action === 'issue' || action === 'start' ? gateway.issue() : undefined;
  const auth =
    gateway.provider ?
      gateway.provider.consoleProfile ?
        'local'
      : 'api'
    : 'off';
  const { screen } = gateway;
  return {
    endpoint: gateway.url,
    origin: gateway.origin,
    ...(!gateway.origin && { pairedOrigin: gateway.pairedOrigin() }),
    auth,
    code,
    ...gateway.pairingStatus(),
    ...(screen && { screen: { ...screen.state(), apps: screen.shared(), viewer: screen.viewer() } })
  };
}

// 只与宿主走匿名管道，不开 HTTP 管理口。宿主异常退出时 EOF 同样关闭网关。
try {
  for await (const line of createInterface({ input: process.stdin })) {
    const response = await handle(JSON.parse(line));
    process.stdout.write(JSON.stringify(response) + '\n');
  }
} finally {
  lifetime.abort();
  await Promise.all([gateway?.close(), checking]);
}
