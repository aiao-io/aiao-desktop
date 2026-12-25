import { spawn } from 'node:child_process';

const running = new Set();
let watching = false;
const killAll = () => running.forEach(child => child.kill('SIGKILL'));

/** 第一次启动子进程时登记一次；Node 收到这些信号会直接结束，不触发 `exit`。 */
function watchInterruption() {
  if (watching) return;
  watching = true;
  process.once('exit', killAll);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
    process.once(signal, () => {
      killAll();
      /* 登记过监听，信号就不再让进程结束。没有别人处理时重发一次；Playwright 也处理这些信号，那就由它收尾。 */
      if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
    });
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
