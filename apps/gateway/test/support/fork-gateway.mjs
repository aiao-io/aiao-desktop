import { fork } from 'node:child_process';
import { once } from 'node:events';

export async function forkGateway(t, origin, fixture) {
  /* 自成进程组：强行结束网关时，停在半路的模型子进程要一起结束，否则成为孤儿一直占着内存。 */
  const detached = process.platform !== 'win32';
  const child = fork(new URL('./restart-gateway.mjs', import.meta.url), [], { execArgv: [], silent: true, detached });
  child.stderr?.on('data', chunk => process.stderr.write(`[gateway:${child.pid}] ${chunk}`));
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.connected) child.disconnect();
    await exited;
  });
  const ready = once(child, 'message', { signal: AbortSignal.timeout(10000) });
  child.send({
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
    pid: child.pid,
    async kill() {
      if (detached) process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
      await exited;
    }
  };
}
