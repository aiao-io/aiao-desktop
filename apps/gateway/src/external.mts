import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { request } from 'node:https';
import { text } from 'node:stream/consumers';

/** 经谁的服务转发：本人自己的 Tailscale，或自己的 Cloudflare 账号和域名。 */
export type Via = 'tailscale' | 'cloudflare';
export const isVia = (value: unknown): value is Via => value === 'tailscale' || value === 'cloudflare';

/** 外网访问（ADESK-US-230，D-41）：本人填写的外网地址，开启后网关多接受它。 */
export interface External {
  enabled: boolean;
  via: Via;
  address: string;
}

/** Cloudflare 免费和 Pro 套餐一次最多上传 100 MB；桌面传更大的文件失败时，据此说明原因。 */
export const UPLOAD_LIMIT: Partial<Record<Via, number>> = { cloudflare: 100_000_000 };

export function readExternal(value: unknown): External {
  const { enabled, via, address } = (value ?? {}) as Partial<Record<keyof External, unknown>>;
  return {
    enabled: enabled === true,
    via: isVia(via) ? via : 'tailscale',
    address: typeof address === 'string' && address.length <= 300 ? address : ''
  };
}

/** 整理成来源的写法；多一个斜杠、大写和 `:443` 不算错，别的都不猜。 */
export function externalOrigin(address: string): string | undefined {
  const url = URL.parse(address.trim());
  if (!url || url.protocol !== 'https:' || url.username || url.password) return undefined;
  if (url.pathname !== '/' || url.search || url.hash) return undefined;
  return url.origin;
}

/** 能不能这样开启外网访问；返回第一条不满足的原因。 */
export function externalProblem({ via, address }: External, origin: string): string | undefined {
  if (!origin) return '从外网连接时，不能不限来源。请先填写允许配对的桌面。';
  if (!origin.startsWith('https://')) return '从外网连接时，允许配对的桌面要用 https:// 开头的地址。';
  if (!address.trim()) return '请填写外网地址。';
  const wanted = externalOrigin(address);
  if (!wanted) return '外网地址要用 https:// 开头，只填到域名，后面不要有别的内容。';
  const { hostname } = new URL(wanted);
  const tailscale = hostname.endsWith('.ts.net');
  if (via === 'tailscale') return tailscale ? undefined : 'Tailscale 的地址以 .ts.net 结尾，请核对。';
  if (tailscale) return '这是 Tailscale 的地址，请在上面改选 Tailscale。';
  if (hostname.endsWith('.trycloudflare.com')) return '临时隧道的地址每次都会变，请用你自己的域名。';
  /* IP 地址和 localhost 不是隧道：那样 Mica 分不清请求是不是从外面来的。 */
  if (!/\.[a-z][a-z0-9-]*$/u.test(hostname)) return '请填写你自己的域名，例如 https://mica.example.com。';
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
  via: Via;
  address: string;
  origin: string;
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

/** 每种方式各自的说法：出了什么问题，到哪里改。 */
const ADVICE = {
  tailscale: {
    missing: '找不到这个地址。请核对有没有写错，以及 Tailscale 是不是已经登录并连接。',
    invalid: '这个地址的证书无效。请核对地址，并在 Tailscale 后台启用 HTTPS Certificates。',
    closed: '连不上这个地址。请确认 Tailscale 已连接、后台启用了 HTTPS Certificates，再重新运行「开始转发」的命令。',
    down: '转发开着，但没有连到 Mica，可能是端口不对。请重新运行「开始转发」的命令。',
    page: '这个地址先跳到了别的页面，例如登录页。请去掉它，只转发到 Mica。',
    elsewhere: '这个地址到了别的程序或另一台电脑，不是这个 Mica。请重新运行「开始转发」的命令。',
    renamed: '到了这台 Mac，但主机名被转发程序改掉了。请去掉改写主机名的设置。'
  },
  cloudflare: {
    missing: '找不到这个地址。请核对有没有写错，以及隧道的 Routes 里有没有它。',
    invalid: '这个地址没有有效的证书。请用一级子域名，例如 mica.example.com；再多一级就没有证书。',
    closed: '连不上这个地址。请核对有没有写错，并检查这台 Mac 的网络。',
    down: '隧道开着，但没有连到 Mica。请把 Routes 里的 Service URL 改成下面「转发到」的地址。',
    page: '这个地址前面有登录页，桌面过不去。请在 Cloudflare 后台去掉给它加的 Access 应用。',
    elsewhere: '这个地址没有转到这个 Mica。请核对 Routes 里的域名和 Service URL。',
    renamed: '到了这台 Mac，但主机名被改掉了。请在 Routes 里把 HTTP Host Header 留空。'
  }
} as const;
/** 隧道没有运行时 Cloudflare 回 530，这是它自己的状态码。 */
const NO_TUNNEL = '隧道没有运行。请到 Cloudflare 后台查看，没有连接就重新运行后台给出的安装命令。';
const CHALLENGED = 'Cloudflare 把请求拦下了。请在它的安全设置里，不要对这个地址做人机验证。';

/** 连不上时说明是哪一步：找不到地址、证书有问题，还是没有人在转发。 */
function reason(error: unknown, via: Via): Failed {
  const code = error instanceof Error && 'code' in error ? String(error.code) : '';
  const { missing, invalid, closed } = ADVICE[via];
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new Failed('address', missing);
  /* Cloudflare 没有这个名字的证书时，握手到一半就拒绝。 */
  if (/CERT|SELF_SIGNED|UNABLE_TO|ALTNAME/u.test(code) || (via === 'cloudflare' && /SSL|EPROTO/u.test(code)))
    return new Failed('secure', invalid);
  return new Failed('secure', closed);
}

type Answer = { status: number; allowed?: string; challenged: boolean; body: string };
/** 有的域名会拒绝不报名字的请求。 */
const AGENT = 'Mica';

function ask(url: string, { signal }: CheckOptions, method: string, origin?: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const headers = { 'User-Agent': AGENT, ...(origin && { Origin: origin }) };
    const limit = AbortSignal.any([signal, AbortSignal.timeout(STEP_MS)]);
    const sent = request(url, { method, headers, agent: false, signal: limit }, res => {
      let size = 0;
      res.on('data', chunk => (size += chunk.length) > MAX_BYTES && res.destroy());
      const allowed = res.headers['access-control-allow-origin'];
      const mitigated = res.headers['cf-mitigated'] !== undefined;
      const answer = (body: string) =>
        resolve({
          status: res.statusCode ?? 0,
          allowed,
          challenged: mitigated || /^error code: 10\d\d\b/u.test(body),
          body
        });
      text(res).then(answer, () => answer(''));
    });
    sent.on('error', reject).end();
  });
}

/** 只看握手成不成功，不认证，接上就断开。 */
function opens(url: string, { origin, signal }: CheckOptions): Promise<boolean> {
  return new Promise(resolve => {
    const headers = {
      'User-Agent': AGENT,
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
  const { via, address, probe, funnel } = options;
  const advice = ADVICE[via];
  const { path, answer } = probe();
  const reply = await ask(address + path, options, 'GET').catch(error => {
    throw reason(error, via);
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
        '这个地址开着 Funnel，整个互联网都能打开。请重新运行「开始转发」的命令，它会关掉 Funnel。'
      );
    if (found.external === true) return;
    throw new Failed('arrival', advice.renamed);
  }
  const { status, challenged } = reply;
  if (status === 530) throw new Failed('arrival', NO_TUNNEL);
  if (challenged) throw new Failed('arrival', CHALLENGED);
  if (status >= 502 && status <= 504) throw new Failed('arrival', advice.down);
  if (status >= 300 && status < 400) throw new Failed('arrival', advice.page);
  throw new Failed('arrival', advice.elsewhere);
}

/**
 * 从外网地址绕一圈回到这个 Mica，逐步核对。连接从这台 Mac 发出，证明不了另一台电脑的网络也通。
 * 只用一次性编号，不带配对码和会话凭据。
 */
export async function checkExternal(options: CheckOptions): Promise<CheckReport> {
  const { via, address, origin } = options;
  const passed: Step[] = [];
  const report = (failed?: CheckReport['failed']) => ({ at: Date.now(), passed, ...(failed && { failed }) });
  try {
    await arrive(options);
    passed.push('address', 'secure', 'arrival');
    const { status, allowed } = await ask(`${address}/pair`, options, 'OPTIONS', origin).catch(error => {
      throw reason(error, via);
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
