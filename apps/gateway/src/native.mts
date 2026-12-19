import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { validateConfig } from './config.mjs';
import { codingHistoryOptions } from './core/operator-config.mjs';
import { modelBase, operatorGateway, type Gateway } from './core/operator.mjs';

type Request = Record<string, unknown>;

const profile = join(homedir(), '.config/anthropic');
// 仅由原生宿主在清空环境后传入，IPC 请求不能指定可执行文件。
const claude = process.env.MICA_CLAUDE_PATH;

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

async function start({ origin, auth, apiKey, port, projectsRoot, baseUrl }: Request) {
  if (auth !== 'api' && auth !== 'local') return { error: '请选择认证方式。' };
  if (typeof apiKey !== 'string' || (auth === 'api' && !/^[!-~]{1,4096}$/u.test(apiKey)))
    return { error: '请输入有效的模型 API Key。' };
  if (auth === 'local' && (apiKey || baseUrl)) return { error: '本机登录不能同时设置 API Key 或模型地址。' };
  if (auth === 'local' && (await detect()) !== 'console') {
    return { error: '本机 Console 登录不可用，请重新检测或手动切换到 API Key。' };
  }
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 0 || port > 65535) return { error: '端口无效。' };
  if (typeof baseUrl !== 'string') return { error: '模型地址无效。' };
  let config;
  try {
    config = validateConfig({ origin, projectsRoot, codingRoot: '', historyRoot: '' });
    modelBase(config.origin);
    modelBase(baseUrl);
  } catch {
    return { error: '请检查桌面来源、项目目录和模型地址。仅本机允许 HTTP。' };
  }
  try {
    const service = await operatorGateway(config.origin, apiKey, {
      claudePath: claude,
      consoleProfile: auth === 'local' ? profile : undefined,
      loopbackPort: port,
      baseUrl,
      projectsRoot: config.projectsRoot,
      ...codingHistoryOptions({})
    });
    return { ...service, auth };
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EADDRINUSE') {
      return { error: '端口被占用，请更换端口或停止其他网关。' };
    }
    return { error: '启动失败，请检查项目目录权限，或关闭使用同一会话目录的其他网关。' };
  }
}

let gateway: (Gateway & { auth: string }) | undefined;

async function handle(request: Request) {
  const { action } = request;
  if (action === 'auth' && !gateway) return { login: await detect() };
  if (action === 'start' && !gateway) {
    const result = await start(request);
    if ('error' in result) return result;
    gateway = result;
  } else if (!gateway || !['issue', 'status', 'revoke'].includes(String(action))) {
    return { error: '当前状态不支持此操作。' };
  }
  if (action === 'revoke') gateway.revoke();
  const code = action === 'issue' || action === 'start' ? gateway.issue() : undefined;
  return { endpoint: gateway.url, auth: gateway.auth, code, ...gateway.pairingStatus() };
}

// 只与宿主走匿名管道，不开 HTTP 管理口。宿主异常退出时 EOF 同样关闭网关。
try {
  for await (const line of createInterface({ input: process.stdin })) {
    const response = await handle(JSON.parse(line));
    process.stdout.write(JSON.stringify(response) + '\n');
  }
} finally {
  await gateway?.close();
}
