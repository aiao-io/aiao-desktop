import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { forkGroup } from './process-group.mjs';

const GATEWAY = fileURLToPath(new URL('./restart-gateway.mjs', import.meta.url));

export async function forkGateway(t, origin, fixture) {
  const group = forkGroup(GATEWAY, { stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
  const { leader } = group;
  leader.stderr.on('data', chunk => process.stderr.write(`[gateway:${leader.pid}] ${chunk}`));
  t.after(group.end);
  const ready = once(leader, 'message', { signal: AbortSignal.timeout(10000) });
  leader.send({
    origin,
    root: fixture.cwd,
    env: fixture.env,
    overlayRoot: fixture.overlayRoot,
    tls: fixture.tls,
    shell: fixture.shell
  });
  const [{ url, code }] = await ready;
  return {
    url,
    code,
    pid: leader.pid,
    /** 只有网关崩溃：模型子进程接着跑完，测试收尾时再结束。 */
    crash: () => group.crash(),
    /** 断电：网关与它起的模型子进程同时结束。 */
    kill: () => group.kill()
  };
}
