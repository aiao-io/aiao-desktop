import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';

const MODULE = new URL('./owned-process.mjs', import.meta.url).href;
/** 先执行 `body` 再报出子进程的编号：收到编号时，`body` 里登记的信号处理已经生效。 */
const scriptOf = body => `
  const { spawnOwned } = await import(${JSON.stringify(MODULE)});
  const child = spawnOwned(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], { stdio: 'ignore' });
  ${body}
  console.log(child.pid);
`;

const alive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** 另起一个 Node 进程，让它启动一个一直不退的子进程；返回两者，`t` 结束时都收掉。 */
async function interrupted(t, body) {
  const script = spawn(process.execPath, ['--input-type=module', '-e', scriptOf(body)], {
    stdio: ['ignore', 'pipe', 'ignore']
  });
  const exited = once(script, 'exit');
  const [line] = await once(script.stdout, 'data');
  const child = Number(String(line));
  assert.ok(Number.isInteger(child) && child > 0);
  t.after(() => {
    script.kill('SIGKILL');
    if (alive(child)) process.kill(child, 'SIGKILL');
  });
  return { script, child, exited };
}

async function assertGone(pid) {
  for (let attempt = 0; attempt < 100 && alive(pid); attempt++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(alive(pid), false, `子进程 ${pid} 还在`);
}

/* Playwright 开着浏览器时也监听这些信号，但收到 SIGTERM、SIGHUP 只关浏览器，不结束脚本。 */
const OTHER_LISTENERS = `for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => undefined);`;

for (const [signal, code] of [
  ['SIGINT', 130],
  ['SIGTERM', 143],
  ['SIGHUP', 129]
])
  test(`脚本收到 ${signal} 时结束，并关掉自己启动的进程`, async t => {
    for (const body of ['', OTHER_LISTENERS]) {
      const { script, child, exited } = await interrupted(t, body);
      assert.ok(alive(child));
      script.kill(signal);
      assert.deepEqual(await exited, [code, null]);
      await assertGone(child);
    }
  });

test('脚本直接退出或抛出没有接住的错误时也关掉', async t => {
  for (const [body, code] of [
    ['setTimeout(() => process.exit(3));', 3],
    ['setTimeout(() => { throw new Error("boom"); });', 1]
  ]) {
    const { child, exited } = await interrupted(t, body);
    assert.deepEqual(await exited, [code, null]);
    await assertGone(child);
  }
});
