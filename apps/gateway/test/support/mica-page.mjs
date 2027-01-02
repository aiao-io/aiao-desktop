import AxeBuilder from '@axe-core/playwright';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { chromium } from 'playwright';
import { version } from '../../native/release.mjs';
import { fixture } from '../artifact.mjs';
import { sidecar } from '../sidecar.mjs';
import { screenHelper } from './screen-helper.mjs';
import { shellHelper } from './shell-helper.mjs';

const dist = new URL('../../../../dist/apps/', import.meta.url);
const conf = new URL('../../native/src-tauri/tauri.conf.json', import.meta.url);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

/**
 * 在 Chromium 里打开 Mica 的界面，服务是真的 `native.mjs`，采集程序和终端程序是替身。这里顶替 Rust 宿主：
 * 没启动时临时起一个进程办完就结束，启动后一直用同一个（见 `src-tauri/src/main.rs` 的 `dispatch`）。
 * `coding` 为真时界面和服务都带着 Claude 编码（ADESK-US-226 的恢复开关）。
 * `env` 是另外传给服务的环境变量。`answer` 先看一眼请求，返回非空就用它作答；`requests` 是收到过的动作。
 */
export async function micaPage(
  t,
  {
    answer = () => undefined,
    coding = false,
    env: extra = {},
    viewport = { width: 900, height: 680 },
    colorScheme,
    locale = 'zh-CN'
  } = {}
) {
  const ui = new URL(coding ? 'gateway-ui-coding/' : 'gateway-ui/', dist);
  const { env, cli, state } = await fixture(t, { coding });
  const [{ path }, shell] = await Promise.all([screenHelper(t), shellHelper(t)]);
  const helpers = { MICA_SCREEN_PATH: path, MICA_SHELL_PATH: shell };
  const launch = () => sidecar(t, join(cli, '../native.mjs'), { ...env, ...helpers, ...extra });
  let service;
  async function once(request) {
    const temporary = await launch();
    const reply = await temporary.send(request);
    await temporary.close();
    return reply;
  }
  async function dispatch(request) {
    const { action } = request;
    if (action === 'status' && !service) return {};
    if (action === 'stop') {
      await service?.close();
      service = undefined;
      return {};
    }
    if (action === 'auth' || ('auth' in request && ['models', 'test_model'].includes(action))) return once(request);
    if (!service && action !== 'start') return once(request);
    service ??= await launch();
    const reply = await service.send(action === 'start' ? { ...request, port: 0 } : request);
    if (action === 'start' && reply.error) {
      await service.close();
      service = undefined;
    }
    return reply;
  }
  const requests = [];
  let queue = Promise.resolve();
  function invoke(command, { request = {} } = {}) {
    requests.push(command === 'gateway' ? request : { action: command });
    const run = async () => {
      const given = await answer(command === 'gateway' ? request : { action: command });
      if (given !== undefined) return given;
      if (request.action === 'about') {
        const saved = await readFile(join(state, 'mica.json'), 'utf8').catch(() => '{}');
        return { version, language: JSON.parse(saved).language ?? 'system' };
      }
      if (request.action === 'prepare')
        return { node: 'local', screenAvailable: true, ...(request.coding && { claude: 'download' }) };
      return request.action === 'provider' ? null : dispatch(request);
    };
    queue = queue.then(run, run);
    return queue;
  }

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport, colorScheme, locale })).newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const { security } = JSON.parse(await readFile(conf, 'utf8')).app;
  /* 带上安装版的内容安全策略，界面不能依赖它会拦下的内联样式。 */
  await page.route('http://mica.test/**', async route => {
    const name = new URL(route.request().url()).pathname.slice(1) || 'index.html';
    await route.fulfill({
      body: await readFile(new URL(name, ui)),
      headers: { 'content-type': types[extname(name)], 'content-security-policy': security.csp }
    });
  });
  await page.exposeFunction('invoke', invoke);
  await page.addInitScript(() => {
    window.events = {};
    window.__TAURI__ = {
      core: { invoke: window.invoke },
      event: { listen: async (name, run, { target }) => target === 'main' && (window.events[name] = run) }
    };
  });
  await page.goto('http://mica.test/');
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  return {
    page,
    button,
    errors,
    requests,
    state,
    /** 直接问正在运行的服务，不经界面。 */
    ask: request => (queue = queue.then(() => dispatch(request))),
    actions: () => requests.map(request => request.action),
    tab: name => page.getByRole('tab', { name, exact: true }),
    /** 宿主发来的事件。 */
    emit: (name, payload) =>
      page.evaluate(([event, value]) => window.events[event]({ payload: value }), [name, payload]),
    async accessible() {
      const { violations } = await new AxeBuilder({ page }).analyze();
      assert.deepEqual(
        violations.map(({ id, nodes }) => [id, nodes.map(node => node.html)]),
        []
      );
    }
  };
}
