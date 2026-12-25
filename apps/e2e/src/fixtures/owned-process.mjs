import { spawn } from 'node:child_process';
import { constants } from 'node:os';

const running = new Set();
let watching = false;

/**
 * 第一次启动子进程时登记一次。收到这些信号就退出，收尾都放在 `exit` 里：Playwright 也在那里结束自己的浏览器。
 * 不能只关子进程：Playwright 开着浏览器时，SIGTERM 与 SIGHUP 不会让脚本结束，后面的步骤会再启动浏览器。
 */
function watchInterruption() {
  if (watching) return;
  watching = true;
  process.once('exit', () => running.forEach(child => child.kill('SIGKILL')));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
    process.once(signal, () => process.exit(128 + constants.signals[signal]));
}

/**
 * 与 `spawn` 相同，另外保证脚本中途被打断（Ctrl-C、被结束、出错退出）时子进程跟着结束。
 * Playwright 启动的浏览器自己会关；直接 `spawn` 的浏览器不会，会一直留在后台占着处理器。
 */
export function spawnOwned(command, args, options) {
  const child = spawn(command, args, options);
  watchInterruption();
  running.add(child);
  child.once('exit', () => running.delete(child));
  return child;
}
