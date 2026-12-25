import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { DESKTOP, lanModelServer } from './lan-support.mjs';

/**
 * B 机一条命令搭好受验目标：全新的合成工作树、含 IP SAN 的一次性证书、只听回环的模型替身，再起插桩网关。
 * 网关跑在单独的进程里，`stop` 直接结束它（与断电、崩溃相同），`start` 在原地址、原历史目录上重启。
 *
 * 用法（B 机的交互终端）：
 *   LAN_IP=<B 机局域网 IPv4> node scripts/gateway-browser/lan-target.mjs [--recovery]
 *   默认起延迟采样用的模型替身；`--recovery` 起会话恢复用的替身，并在重启之间保留会话历史。
 *   终端段另需 AIAO_SHELL_DOCKER_SOCKET 与 AIAO_SHELL_IMAGE_ID；端口可用 LAN_GATEWAY_PORT、LAN_TS_PORT 改。
 * 退出时删除临时目录，连同私钥和合成历史。
 */

const INSTRUMENT = fileURLToPath(new URL('./lan-instrument.mjs', import.meta.url));
const START_TIMEOUT = 30_000;
const WINDOWS = process.platform === 'win32';

async function prepareKit(address) {
  const kit = await mkdtemp(join(tmpdir(), 'adesk-lan-target-'));
  const tree = join(kit, 'tree');
  const history = join(kit, 'history');
  await mkdir(tree);
  await mkdir(history, { mode: 0o700 });
  await writeFile(join(tree, 'edit.txt'), 'original\n');
  const git = (...args) => execFileSync('git', ['-C', tree, ...args], { stdio: 'ignore' });
  git('init', '-b', 'main');
  git('remote', 'add', 'origin', 'git@github.com:Example/Notebook.git');
  git('add', '-A');
  const identity = ['user.name=Fixture', 'user.email=test@example.invalid', 'commit.gpgsign=false'];
  git(...identity.flatMap(value => ['-c', value]), 'commit', '-m', 'base');
  const cert = join(kit, 'cert.pem');
  const key = join(kit, 'key.pem');
  const request = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=lan-gateway'];
  const san = ['-addext', `subjectAltName=IP:${address}`];
  execFileSync('openssl', [...request, ...san, '-keyout', key, '-out', cert], { stdio: 'ignore' });
  return { kit, tree, history, cert, key };
}

/** 起受验目标；`code`、`stop`、`start` 就是操作者在 B 机能做的三件事。 */
export async function startLanTarget({ address, recovery = false, port = 4499, timestampPort = 4601 }) {
  const { kit, tree, history, cert, key } = await prepareKit(address);
  const model = await lanModelServer(0, recovery ? '--recovery-model' : '--latency-model');
  const { AIAO_FILES_ROOTS, AIAO_SHELL_DOCKER_SOCKET, AIAO_SHELL_IMAGE_ID, PATH, SystemRoot } = process.env;
  const env = {
    PATH,
    ...(SystemRoot && { SystemRoot }),
    ...(AIAO_FILES_ROOTS && { AIAO_FILES_ROOTS }),
    ...(AIAO_SHELL_DOCKER_SOCKET && { AIAO_SHELL_DOCKER_SOCKET }),
    ...(AIAO_SHELL_IMAGE_ID && { AIAO_SHELL_IMAGE_ID }),
    AIAO_DESKTOP_ORIGIN: DESKTOP,
    AIAO_GATEWAY_BIND: address,
    AIAO_GATEWAY_PORT: String(port),
    AIAO_GATEWAY_CERT: cert,
    AIAO_GATEWAY_KEY: key,
    AIAO_OVERLAY_WORKTREE: tree,
    LAN_TS_PORT: String(timestampPort),
    ANTHROPIC_API_KEY: 'fixture-not-a-credential',
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${model.address().port}`,
    ...(recovery && { AIAO_CODING_HISTORY_ROOT: history })
  };
  let gateway;

  const reply = async child => {
    const settled = new AbortController();
    const signal = AbortSignal.any([settled.signal, AbortSignal.timeout(START_TIMEOUT)]);
    const died = once(child, 'exit', { signal }).then(([code]) => {
      throw new Error(`网关进程已退出（${code}）`);
    });
    try {
      const [message] = await Promise.race([once(child, 'message', { signal }), died]);
      return message;
    } finally {
      settled.abort();
    }
  };
  const start = async () => {
    if (gateway) throw new Error('网关已在运行');
    const child = fork(INSTRUMENT, [], {
      env,
      execArgv: [],
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      /* 自成进程组，停掉时连同它起的模型子进程一起结束。 */
      detached: !WINDOWS
    });
    gateway = child;
    await reply(child);
  };
  const stop = async () => {
    if (!gateway) return;
    const child = gateway;
    gateway = undefined;
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    if (WINDOWS) child.kill('SIGKILL');
    else process.kill(-child.pid, 'SIGKILL');
    await exited;
  };
  const close = async () => {
    await stop();
    model.close();
    model.closeAllConnections();
    await rm(kit, { recursive: true, force: true });
  };
  try {
    await start();
  } catch (error) {
    await close();
    throw error;
  }
  return {
    gatewayUrl: `https://${address}:${port}`,
    timestampUrl: `http://${address}:${timestampPort}`,
    cert,
    start,
    stop,
    close,
    /** 签发一个 60 秒内有效、只能用一次的配对码。 */
    async code() {
      if (!gateway) throw new Error('网关没有运行，先输入 start');
      const answer = reply(gateway);
      gateway.send('issue');
      return (await answer).code;
    }
  };
}

async function main() {
  const { stdin: input, stdout: output } = process;
  if (!input.isTTY || !output.isTTY) throw new Error('请在交互终端里运行，不要重定向：配对码只显示在这里。');
  const address = process.env.LAN_IP;
  if (!address) throw new Error('Missing LAN_IP');
  const target = await startLanTarget({
    address,
    recovery: process.argv.includes('--recovery'),
    port: Number(process.env.LAN_GATEWAY_PORT ?? 4499),
    timestampPort: Number(process.env.LAN_TS_PORT ?? 4601)
  });
  const terminal = createInterface({ input, output });
  const showCode = async () => output.write(`一次性配对码（60 秒）：${await target.code()}\n`);
  const actions = {
    '': showCode,
    stop: async () => {
      await target.stop();
      output.write('网关已停止\n');
    },
    start: async () => {
      await target.start();
      output.write('网关已重启\n');
    }
  };
  try {
    output.write(
      `网关：${target.gatewayUrl}\n时间戳：${target.timestampUrl}\n把公开证书复制到 A 机：${target.cert}\n` +
        '回车 = 签发配对码；stop = 结束网关；start = 重启网关；quit = 退出并删除临时目录\n'
    );
    for await (const line of terminal) {
      const command = line.trim();
      if (command === 'quit') break;
      const action = actions[command];
      if (!action) output.write('可用：回车、stop、start、quit\n');
      else await action().catch(error => output.write(`${error.message}\n`));
    }
  } finally {
    terminal.close();
    await target.close();
  }
}

if (import.meta.main)
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
