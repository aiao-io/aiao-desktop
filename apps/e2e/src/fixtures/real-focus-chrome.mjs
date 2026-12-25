import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

import { chromium } from 'playwright';

import { spawnOwned } from './owned-process.mjs';

const START_TIMEOUT = 30_000;
const WAIT_TIMEOUT = 30_000;
const EXIT_TIMEOUT = 30_000;

/** 浏览器级的 CDP 连接：按编号对应请求与响应，按会话分发事件。 */
async function connect(endpoint) {
  const socket = new WebSocket(endpoint);
  await once(socket, 'open');
  const pending = new Map();
  const listeners = new Set();
  let sequence = 0;
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    const waiting = pending.get(message.id);
    if (!waiting) return listeners.forEach(listener => listener(message));
    pending.delete(message.id);
    if (message.error) waiting.reject(new Error(message.error.message));
    else waiting.resolve(message.result);
  });
  socket.addEventListener('close', () => {
    for (const { reject } of pending.values()) reject(new Error('浏览器连接已断开'));
    pending.clear();
  });
  return {
    listeners,
    close: () => socket.close(),
    send(method, params = {}, sessionId) {
      const { promise, resolve, reject } = Promise.withResolvers();
      pending.set(++sequence, { resolve, reject });
      socket.send(JSON.stringify({ id: sequence, method, params, sessionId }));
      return promise;
    }
  };
}

/** 一个标签页；`route`、`goto`、`evaluate`、`close` 与 Playwright 同名同义，sqlite 夹具可以直接用。 */
async function openPage(connection) {
  const { targetId } = await connection.send('Target.createTarget', { url: 'about:blank', background: true });
  const { sessionId } = await connection.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => connection.send(method, params, sessionId);
  await send('Page.enable');

  const evaluate = async (work, argument) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression: `(${work})(${JSON.stringify(argument)})`,
      awaitPromise: true,
      returnByValue: true
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const waitFor = async (work, argument) => {
    const deadline = Date.now() + WAIT_TIMEOUT;
    while (!(await evaluate(work, argument))) {
      if (Date.now() > deadline) throw new Error(`等待超时：${work}（${JSON.stringify(argument)}）`);
      await delay(100);
    }
  };
  return {
    evaluate,
    waitFor,
    /** 拦下一个地址，用 `route.fulfill({ status, headers, body })` 答复。 */
    async route(url, handler) {
      connection.listeners.add(({ method, params, sessionId: from }) => {
        if (from !== sessionId || method !== 'Fetch.requestPaused') return;
        const fulfill = ({ status, headers, body }) =>
          send('Fetch.fulfillRequest', {
            requestId: params.requestId,
            responseCode: status,
            responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })),
            body: Buffer.from(body).toString('base64')
          });
        void handler({ fulfill });
      });
      await send('Fetch.enable', { patterns: [{ urlPattern: url }] });
    },
    async goto(url) {
      const { promise: loaded, resolve } = Promise.withResolvers();
      const listener = ({ method, sessionId: from }) => {
        if (from === sessionId && method === 'Page.loadEventFired') resolve();
      };
      connection.listeners.add(listener);
      const { errorText } = await send('Page.navigate', { url });
      if (errorText) throw new Error(`打不开 ${url}：${errorText}`);
      await loaded;
      connection.listeners.delete(listener);
    },
    /** 用真实的鼠标事件点元素中央。 */
    async click(selector) {
      await waitFor(query => !!document.querySelector(query), selector);
      const point = await evaluate(query => {
        const box = document.querySelector(query).getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }, selector);
      for (const type of ['mousePressed', 'mouseReleased'])
        await send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    },
    /** 切到这个标签页，等它真正拿到焦点。 */
    async bringToFront() {
      await connection.send('Target.activateTarget', { targetId });
      await waitFor(() => document.visibilityState === 'visible' && document.hasFocus());
    },
    close: () => connection.send('Target.closeTarget', { targetId })
  };
}

/**
 * 切换标签页时有真实焦点与可见性变化的无头 Chromium。
 *
 * Playwright 给它连上的每个页面都打开焦点模拟，所有标签页一直「可见且有焦点」，所以这里直接走 CDP。
 * 只能用完整 Chromium：Headless Shell 自己就没有标签页切换。新标签页都开在后台，要用时调 `bringToFront()`。
 *
 * @param {{ userDataDir: string }} options 用户数据目录，归调用方删除
 */
export async function launchRealFocusChrome({ userDataDir }) {
  const child = spawnOwned(
    chromium.executablePath(),
    [
      '--headless=new',
      '--remote-debugging-port=0',
      '--no-first-run',
      '--use-mock-keychain',
      '--window-size=1440,900',
      /* 与 Playwright 的默认一致：Linux CI 上没有可用的浏览器沙箱。 */
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
      `--user-data-dir=${userDataDir}`,
      'about:blank'
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  const exited = new Promise(resolve => child.once('close', resolve));
  const kill = async () => {
    child.kill('SIGKILL');
    await exited;
  };
  try {
    const endpoint = await new Promise((resolve, reject) => {
      let output = '';
      const fail = reason => reject(new Error(`Chromium 没有启动（${reason}）：${output.slice(-500)}`));
      const timer = setTimeout(() => fail('超时'), START_TIMEOUT);
      child.once('error', error => fail(error.message));
      child.once('exit', code => fail(`退出码 ${code}`));
      child.stderr.on('data', chunk => {
        output += chunk;
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(output);
        if (!match) return;
        clearTimeout(timer);
        resolve(match[1]);
      });
    });
    const connection = await connect(endpoint);
    return {
      newPage: () => openPage(connection),
      /** 正常退出浏览器，等它把站点数据写完。 */
      async close() {
        await connection.send('Browser.close');
        const timer = setTimeout(() => child.kill('SIGKILL'), EXIT_TIMEOUT);
        const code = await exited;
        clearTimeout(timer);
        if (code !== 0) throw new Error(`Chromium 没有正常退出（退出码 ${code}）`);
      },
      /** 直接结束浏览器进程；刚写的 localStorage 可能还没落盘（Chromium 攒几秒才写）。已经退出时什么也不做。 */
      async kill() {
        connection.close();
        await kill();
      }
    };
  } catch (error) {
    await kill();
    throw error;
  }
}
