import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { request } from 'node:https';
import { text } from 'node:stream/consumers';

/** 外网访问（ADESK-US-230，D-41）：本人填写的 Tailscale 地址，开启后网关多接受它。 */
export interface External {
  enabled: boolean;
  address: string;
}

export function readExternal(value: unknown): External {
  const { enabled, address } = (value ?? {}) as Partial<Record<keyof External, unknown>>;
  return { enabled: enabled === true, address: typeof address === 'string' && address.length <= 300 ? address : '' };
}

/** 整理成来源的写法；多一个斜杠、大写和 `:443` 不算错，别的都不猜。 */
export function externalOrigin(address: string): string | undefined {
  const url = URL.parse(address.trim());
  if (!url || url.protocol !== 'https:' || url.username || url.password) return undefined;
  if (url.pathname !== '/' || url.search || url.hash) return undefined;
  return url.origin;
}

/** 能不能这样开启外网访问；返回第一条不满足的原因。 */
export function externalProblem(address: string, origin: string): string | undefined {
  if (!origin) return '从外网连接时，不能不限来源。请先填写允许配对的桌面。';
  if (!origin.startsWith('https://')) return '从外网连接时，允许配对的桌面要用 https:// 开头的地址。';
  if (!address.trim()) return '请填写外网地址。';
  const wanted = externalOrigin(address);
  if (!wanted) return '外网地址要用 https:// 开头，只填到域名，后面不要有别的内容。';
  /* Cloudflare 能看到传输的内容，要先写明代价才能开放（US-230 阶段 B）。 */
  if (!new URL(wanted).hostname.endsWith('.ts.net')) return '现在只支持 Tailscale 的地址，它以 .ts.net 结尾。';
  return undefined;
}

export const STEPS = ['address', 'secure', 'arrival', 'desktop', 'live'] as const;
export type Step = (typeof STEPS)[number];
/** 通过的步骤，以及第一个没通过的和原因；后面的不再检查。 */
export interface CheckReport {
  at: number;
  passed: Step[];
  failed?: { step: Step; error: string };
}

interface CheckOptions {
  address: string;
  origin: string;
  /** Mica 现在监听的本机端口，写进要重新运行的命令。 */
  port: number;
  probe: () => { path: string; answer: string };
  funnel: () => Promise<boolean>;
  signal: AbortSignal;
}

const STEP_MS = 8000;
/** 回答只有一百多字节；别的程序回一大段时不整个读进来。 */
const MAX_BYTES = 4096;

class Failed extends Error {
  constructor(
    readonly step: Step,
    message: string
  ) {
    super(message);
  }
}

/** 连不上时说明是哪一步：找不到地址、证书有问题，还是没有人在转发。 */
function reason(error: unknown): Failed {
  const code = error instanceof Error && 'code' in error ? String(error.code) : '';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN')
    return new Failed('address', '找不到这个地址。请核对有没有写错，以及 Tailscale 是不是已经登录并连接。');
  if (/CERT|SELF_SIGNED|UNABLE_TO|ALTNAME/u.test(code))
    return new Failed('secure', '这个地址的证书无效。请核对地址，并在 Tailscale 后台启用 HTTPS Certificates。');
  return new Failed(
    'secure',
    '地址找到了，但连不上。请确认 Tailscale 已连接、后台启用了 HTTPS Certificates，再重新运行开始转发的命令。'
  );
}

type Answer = { status: number; allowed?: string; body: string };

function ask(url: string, { signal }: CheckOptions, method: string, origin?: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const headers = origin ? { Origin: origin } : {};
    const limit = AbortSignal.any([signal, AbortSignal.timeout(STEP_MS)]);
    const sent = request(url, { method, headers, agent: false, signal: limit }, res => {
      let size = 0;
      res.on('data', chunk => (size += chunk.length) > MAX_BYTES && res.destroy());
      const allowed = res.headers['access-control-allow-origin'];
      const answer = (body: string) => resolve({ status: res.statusCode ?? 0, allowed, body });
      text(res).then(answer, () => answer(''));
    });
    sent.on('error', reject).end();
  });
}

/** 只看握手成不成功，不认证，接上就断开。 */
function opens(url: string, { origin, signal }: CheckOptions): Promise<boolean> {
  return new Promise(resolve => {
    const headers = {
      Origin: origin,
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': randomBytes(16).toString('base64')
    };
    const limit = AbortSignal.any([signal, AbortSignal.timeout(STEP_MS)]);
    request(url, { headers, agent: false, signal: limit })
      .on('upgrade', (_, socket) => {
        resolve(true);
        socket.destroy();
      })
      .on('response', res => {
        resolve(false);
        res.destroy();
      })
      .on('error', () => resolve(false))
      .end();
  });
}

/** 到了哪里：只有这一个 Mica 说得出答案，别的都按回答的样子说明。 */
async function arrive(options: CheckOptions) {
  const { address, port, probe, funnel } = options;
  const { path, answer } = probe();
  const reply = await ask(address + path, options, 'GET').catch(error => {
    throw reason(error);
  });
  let found: { answer?: unknown; external?: unknown } = {};
  try {
    found = JSON.parse(reply.body) ?? {};
  } catch {
    /* 不是 Mica 的回答，下面按状态说明。 */
  }
  if (found.answer === answer) {
    if (await funnel())
      throw new Failed(
        'arrival',
        '这个地址开着 Funnel，整个互联网都能打开。请运行 tailscale funnel reset 关掉，再重新开始转发。'
      );
    if (found.external === true) return;
    throw new Failed('arrival', '到了这台 Mac，但主机名被转发程序改掉了。请去掉改写主机名的设置。');
  }
  const again = `请运行 tailscale serve --bg ${port} 重新设置。`;
  if (reply.status >= 502 && reply.status <= 504)
    throw new Failed('arrival', `转发开着，但没有连到 Mica，可能是端口不对。${again}`);
  if (reply.status >= 300 && reply.status < 400)
    throw new Failed('arrival', '这个地址先跳到了别的页面，例如登录页。请去掉它，只转发到 Mica。');
  throw new Failed('arrival', `这个地址到了别的程序或另一台电脑，不是这个 Mica。${again}`);
}

/**
 * 从外网地址绕一圈回到这个 Mica，逐步核对。连接从这台 Mac 发出，证明不了另一台电脑的网络也通。
 * 只用一次性编号，不带配对码和会话凭据。
 */
export async function checkExternal(options: CheckOptions): Promise<CheckReport> {
  const { address, origin } = options;
  const passed: Step[] = [];
  const report = (failed?: CheckReport['failed']) => ({ at: Date.now(), passed, ...(failed && { failed }) });
  try {
    await arrive(options);
    passed.push('address', 'secure', 'arrival');
    const { status, allowed } = await ask(`${address}/pair`, options, 'OPTIONS', origin).catch(error => {
      throw reason(error);
    });
    if (status !== 204 || allowed !== origin)
      throw new Failed('desktop', '允许配对的桌面从这个地址连不上。请关闭外网访问，再重新开启。');
    passed.push('desktop');
    if (!(await opens(`${address}/chat`, options)))
      throw new Failed('live', '实时连接没有建立，文件夹、窗口和终端都用不了。请确认转发程序支持 WebSocket。');
    passed.push('live');
    return report();
  } catch (error) {
    if (!(error instanceof Failed)) throw error;
    if (!passed.length) passed.push(...STEPS.slice(0, STEPS.indexOf(error.step)));
    return report({ step: error.step, error: error.message });
  }
}

/** App Store 版没有单独的命令，要直接运行应用里的程序。 */
const TAILSCALE = ['/usr/local/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'];

/** 只读 Tailscale 的状态，不登录、不改设置；没有安装或没有回答时返回空。 */
async function tailscale(path: string | undefined, args: string[]): Promise<Record<string, unknown> | undefined> {
  for (const file of path ? [path] : TAILSCALE) {
    const output = await new Promise<string>(resolve => {
      const options = {
        env: { TAILSCALE_BE_CLI: '1' },
        timeout: 4000,
        maxBuffer: 1_048_576,
        encoding: 'utf8'
      } as const;
      execFile(file, args, options, (error, stdout) => resolve(error ? '' : stdout));
    });
    try {
      const value: unknown = JSON.parse(output);
      if (value && typeof value === 'object') return value as Record<string, unknown>;
    } catch {
      /* 换下一个位置。 */
    }
  }
  return undefined;
}

/** 这台 Mac 在 Tailscale 里的地址，免得手抄。 */
export async function tailscaleAddress(path?: string): Promise<{ address: string } | { error: string }> {
  const status = await tailscale(path, ['status', '--json', '--peers=false']);
  if (!status) return { error: '没有读到 Tailscale 的地址。请确认已经安装并打开，或者自己填写。' };
  const { DNSName } = (status.Self ?? {}) as { DNSName?: unknown };
  const address = typeof DNSName === 'string' && externalOrigin(`https://${DNSName.replace(/\.$/u, '')}`);
  if (status.BackendState !== 'Running' || !address)
    return { error: 'Tailscale 还没有连接。请打开它并登录，再试一次。' };
  return { address };
}

/** 本人是不是把这个地址也开成了 Funnel；读不到时当作没有，网关反正会拒绝经 Funnel 来的请求。 */
export async function funnelOn(address: string, path?: string): Promise<boolean> {
  const { host, port } = new URL(address);
  const allowed = (await tailscale(path, ['serve', 'status', '--json']))?.AllowFunnel as Record<string, unknown>;
  return allowed?.[port ? host : `${host}:443`] === true;
}
