import AxeBuilder from '@axe-core/playwright';
import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import WebSocket from 'ws';
import { fixture, start } from './artifact.mjs';
import { modelFixture, textReply } from './support/model-fixture.mjs';
import { screenHelper } from './support/screen-helper.mjs';

const nativePage = new URL('../../../dist/apps/gateway-ui/index.html', import.meta.url).href;

test('Chromium 管理页可登录、保存配置、签发配对码和撤销连接', { timeout: 25_000 }, async t => {
  const { state, env, cli } = await fixture(t);
  const service = await start(t, cli, { ...env, ANTHROPIC_API_KEY: 'fixture-key' });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(service.admin);
  const login = async token => {
    await page.getByLabel('管理令牌').fill(token);
    await page.getByRole('button', { name: '进入管理页' }).click();
  };
  await login('wrong-token');
  await page.getByText('请求失败（401）').waitFor();
  await login((await readFile(join(state, 'admin-token'), 'utf8')).trim());
  await page.getByText('模型凭据已配置', { exact: true }).waitFor();
  await page.getByRole('button', { name: '生成配对码' }).click();
  await page.getByText('有效期 60 秒，仅可使用一次').waitFor();
  assert.match(await page.locator('#code').textContent(), /^[\w-]{43}$/u);
  await page.getByRole('button', { name: '撤销配对和连接' }).click();
  await page.getByText('已撤销配对和连接。').waitFor();
  assert.equal(await page.locator('#code').textContent(), '');
  await page.getByLabel('桌面来源').fill('http://127.0.0.1:4411');
  await page.getByLabel('Git 项目根目录').fill(join(state, 'projects'));
  await page.getByRole('button', { name: '保存配置' }).click();
  await page.getByText('重启服务后生效。', { exact: false }).waitFor();
  assert.equal(await page.getByRole('button', { name: '生成配对码' }).isDisabled(), true);
  const config = JSON.parse(await readFile(join(state, 'config.json'), 'utf8'));
  assert.equal(config.projectsRoot, join(state, 'projects'));
  await page.getByRole('button', { name: '退出管理页' }).click();
  await page.getByLabel('管理令牌').waitFor();
  assert.deepEqual(pageErrors, []);
});

test('原生管理界面：键盘查看帮助、配置、启动、重发、撤销与停止服务', { timeout: 20000 }, async t => {
  const { env, cli } = await fixture(t);
  let attempts = 0;
  const provider = await modelFixture(t, textReply, {
    listModels(_req, res) {
      if (++attempts === 1) return res.writeHead(401).end('fixture-secret');
      const data = attempts === 2 ? [] : [{ id: 'first' }, { id: 'vendor/second' }];
      res.end(JSON.stringify({ data }));
    }
  });
  const { sidecar } = await import('./sidecar.mjs');
  let running = false;
  const service = await sidecar(t, join(cli, '../native.mjs'), env);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 860, height: 690 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.exposeFunction('invoke', async (command, { request } = {}) => {
    if (command === 'choose_projects') return env.AIAO_GATEWAY_STATE_DIR;
    assert.equal(command, 'gateway');
    if (request.action === 'prepare') return { node: 'local', claude: 'download' };
    if (request.action === 'provider') return null;
    if (request.action === 'status' && !running) return {};
    if (request.action === 'start') running = true;
    if (request.action === 'stop') {
      running = false;
      await service.close();
      return {};
    }
    if (request.action === 'auth') return { login: 'none' };
    return service.send(request.action === 'start' ? { ...request, port: 0 } : request);
  });
  await page.addInitScript(() => {
    window.__TAURI__ = { core: { invoke: window.invoke }, event: { listen: async () => undefined } };
  });
  await page.goto(nativePage);
  const help = page.getByRole('button', { name: '连接不上怎么办？' });
  await help.press('Space');
  assert.equal(await help.getAttribute('aria-expanded'), 'true');
  await page.getByText(/端口被占用/u).waitFor({ timeout: 3000 });
  const button = name => page.getByRole('button', { name, exact: true });
  await button('选择目录').press('Enter');
  await page.waitForFunction(() => document.querySelector('#projects').value !== '');
  assert.equal(await page.title(), 'Mica');
  const base = page.getByLabel('Base URL', { exact: true });
  await base.waitFor({ timeout: 2000 });
  assert.equal(await base.inputValue(), 'https://api.anthropic.com');
  assert.ok(await page.getByLabel('模型 API Key').evaluate(input => input.validity.valueMissing));
  const { violations } = await new AxeBuilder({ page }).analyze();
  assert.deepEqual(
    violations.map(item => item.id),
    []
  );
  await button('启动服务').press('Enter');
  assert.equal(running, false);
  await page.getByLabel('模型 API Key').fill('fixture-secret');
  await button('显示密钥').press('Space');
  assert.equal(await page.getByLabel('模型 API Key').getAttribute('type'), 'text');
  await base.fill('https://models.example');
  assert.equal(await page.getByLabel('模型 API Key').inputValue(), '');
  await button('恢复官方地址').press('Enter');
  assert.equal(await base.inputValue(), 'https://api.anthropic.com');
  assert.equal(await page.getByLabel('模型 API Key').getAttribute('type'), 'password');
  await button('高级设置').press('Space');
  const origin = page.getByLabel('允许配对的桌面来源');
  assert.equal(await origin.inputValue(), 'https://desktop.aiao.io');
  await origin.fill('http://localhost:4410/');
  await base.fill(provider.env.ANTHROPIC_BASE_URL);
  const check = button('读取模型列表');
  await check.waitFor({ timeout: 2000 });
  const diagnostics = page.getByRole('region', { name: '模型检查' });
  const models = diagnostics.getByRole('listbox', { name: '可用模型' });
  await page.getByLabel('模型 API Key').fill('fixture-secret');
  await check.press('Enter');
  await diagnostics.getByText(/HTTP 401/u).waitFor({ timeout: 3000 });
  await check.press('Space');
  await diagnostics.getByText(/没有可用模型/u).waitFor({ timeout: 3000 });
  assert.ok(await models.isHidden());
  await check.press('Enter');
  await models.waitFor({ timeout: 3000 });
  assert.equal(running, false);
  assert.ok(await models.evaluate(list => list === document.activeElement));
  assert.deepEqual(await models.getByRole('option').allTextContents(), ['first', 'vendor/second']);
  await models.press('ArrowDown');
  assert.equal(await models.inputValue(), 'vendor/second');
  await button('测试模型').press('Enter');
  await diagnostics.getByText(/vendor\/second.*可能产生费用/u).waitFor({ timeout: 2000 });
  await page.keyboard.press('Escape');
  assert.ok(await button('测试模型').evaluate(button => button === document.activeElement));
  assert.equal(provider.requests.length, 0);
  await button('测试模型').press('Space');
  await button('确认发送').press('Enter');
  await diagnostics.getByText(/测试成功.*ms/u).waitFor({ timeout: 6000 });
  assert.ok(await button('测试模型').evaluate(button => button === document.activeElement));
  assert.deepEqual(
    provider.requests.map(request => request.model),
    ['vendor/second']
  );
  assert.doesNotMatch(await diagnostics.innerText(), /fixture-secret|桌面/u);
  assert.deepEqual(
    (await new AxeBuilder({ page }).include('#diagnostics').analyze()).violations.map(item => item.id),
    []
  );
  await page.getByLabel('模型 API Key').fill('new-key');
  assert.ok(await models.isHidden());
  await page.getByLabel('模型 API Key').fill('fixture-secret');
  await button('启动服务').press('Enter');
  await page.getByText('等待配对', { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator('#active-origin').textContent(), 'http://localhost:4410');
  const endpoint = await page.locator('#endpoint').textContent();
  const preflight = origin => fetch(`${endpoint}/pair`, { method: 'OPTIONS', headers: { origin } });
  assert.equal((await preflight('http://localhost:4410')).status, 204);
  assert.equal((await preflight('http://127.0.0.1:4410')).status, 403);
  assert.equal((await preflight('https://desktop.aiao.io')).status, 403);
  assert.equal(await page.getByLabel('模型 API Key').inputValue(), '');
  const code = page.getByLabel('一次性配对码', { exact: true });
  const old = await code.inputValue();
  assert.match(old, /^[\w-]{43}$/u);
  await check.press('Enter');
  await models.waitFor({ timeout: 3000 });
  assert.equal(await code.inputValue(), old);
  assert.equal(await page.getByLabel('模型 API Key').inputValue(), '');
  await button('重新生成').press('Space');
  await page.waitForFunction(before => document.querySelector('#code').value !== before, old);
  await button('撤销配对').press('Enter');
  await page.getByText('配对已撤销', { exact: true }).waitFor();
  assert.equal(await code.inputValue(), '');
  await button('停止服务').press('Enter');
  await button('启动服务').waitFor();
  assert.ok(await models.isHidden());
  assert.deepEqual(errors, []);
});

test('认证方式：优先本机、手动 API、停止后切换、失效提示及重新检测', { timeout: 20000 }, async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  let login = 'console';
  let current;
  const starts = [];
  let offer = 'https://models.example/anthropic';
  await page.exposeFunction('invoke', (_, { request }) => {
    if (request.action === 'prepare') return { node: 'local', claude: 'download' };
    if (request.action === 'provider') {
      const base = offer;
      offer = null;
      return base;
    }
    if (request.action === 'auth') return { login };
    if (request.action === 'stop') current = undefined;
    if (request.action === 'start') {
      starts.push(request);
      current = {
        endpoint: 'http://127.0.0.1:4414',
        origin: request.origin,
        auth: request.auth,
        code: 'fixture',
        expiresAt: Date.now() + 60000
      };
    }
    return current ?? {};
  });
  await page.addInitScript(() => {
    window.__TAURI__ = {
      core: { invoke: window.invoke },
      event: {
        listen: async (event, callback, options) => {
          if (event === 'provider-offer' && options.target === 'main') window.offer = callback;
        }
      }
    };
  });
  await page.goto(nativePage);
  const mode = page.getByRole('radiogroup', { name: '认证方式' });
  const option = name => mode.getByRole('radio', { name, exact: true });
  const key = page.getByLabel('模型 API Key');
  const button = name => page.getByRole('button', { name, exact: true });
  await page.getByText(/已检测到本机 Console 登录/u).waitFor();
  assert.ok(await option('自动').isChecked());
  assert.ok(await key.isHidden());
  const base = page.getByLabel('Base URL', { exact: true });
  assert.ok(await base.isHidden());
  await page.getByText('https://models.example/anthropic', { exact: true }).waitFor({ timeout: 2000 });
  await button('启动服务').press('Enter');
  await page.getByText('当前认证：本机 Console').waitFor();
  assert.ok(await button('使用此地址').isDisabled());
  assert.equal(starts[0].auth, 'local');
  assert.ok(!starts[0].apiKey && !starts[0].baseUrl);
  await button('停止服务').press('Enter');
  await option('自动').press('ArrowRight');
  assert.ok(await option('本机 Console').isChecked());
  await page.keyboard.press('ArrowRight');
  assert.ok(await option('API Key').isChecked());
  await key.fill('fixture-secret');
  assert.equal(await base.inputValue(), 'https://api.anthropic.com');
  await button('使用此地址').press('Enter');
  assert.equal(await base.inputValue(), 'https://models.example/anthropic');
  assert.equal(await key.inputValue(), '');
  await key.fill('fixture-secret');
  await button('重新检测').press('Enter');
  await button('启动服务').press('Enter');
  await page.getByText('当前认证：API Key').waitFor();
  assert.equal(starts[1].apiKey, 'fixture-secret');
  assert.equal(starts[1].baseUrl, 'https://models.example/anthropic');
  offer = 'https://other.example';
  await page.evaluate(() => window.offer());
  await page.getByText('https://other.example', { exact: true }).waitFor();
  assert.ok(await button('使用此地址').isDisabled());
  await button('忽略').press('Enter');
  assert.equal(await base.inputValue(), 'https://models.example/anthropic');
  assert.equal(starts.length, 2);
  login = 'none';
  await button('停止服务').press('Enter');
  await option('本机 Console').click();
  await button('重新检测').press('Space');
  await page.getByText(/未检测到本机登录/u).waitFor();
  assert.ok(await button('启动服务').isDisabled());
  await option('自动').click();
  await key.waitFor();
  assert.equal(await key.inputValue(), '');
  assert.equal(await base.inputValue(), 'https://api.anthropic.com');
  login = 'unsupported';
  await button('重新检测').press('Enter');
  await page.getByText(/已检测到 Claude Code 登录/u).waitFor();
  assert.ok(await key.isVisible());
  login = 'unknown';
  await button('重新检测').press('Enter');
  await page.getByText(/无法检测本机登录/u).waitFor();
  assert.ok(await key.isVisible());
});

test('轻量版先准备运行环境；显示下载进度，失败时可用键盘重试，成功后才检测登录', { timeout: 15000 }, async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  await page.addInitScript(() => {
    let attempt = 0;
    let progress;
    window.calls = [];
    window.__TAURI__ = {
      event: {
        listen: async (event, callback) => {
          if (event === 'runtime-progress') progress = callback;
        }
      },
      core: {
        invoke: async (_, { request }) => {
          window.calls.push(request.action);
          if (request.action === 'prepare') {
            if (++attempt === 1) {
              progress({
                payload: { component: 'Claude Code', host: 'mirror.test', received: 5242880, total: 10485760 }
              });
              return new Promise((_, reject) => (window.fail = () => reject('下载失败，请检查网络。')));
            }
            return { node: 'local', claude: 'cache' };
          }
          if (request.action === 'auth') return { login: 'none' };
          if (request.action === 'provider') return null;
          return {};
        }
      }
    };
  });
  await page.goto(nativePage);
  const progress = page.getByRole('progressbar', { name: '运行环境下载进度' });
  await progress.waitFor();
  assert.equal(await progress.getAttribute('aria-valuenow'), '50');
  await page.getByText(/正在从 mirror\.test 下载 Claude Code/u).waitFor();
  assert.ok(await page.getByRole('button', { name: '启动服务' }).isHidden());
  assert.ok(!(await page.evaluate(() => window.calls.includes('auth'))));
  await page.evaluate(() => window.fail());
  await page.getByRole('alert').filter({ hasText: '下载失败' }).waitFor();
  await page.getByRole('button', { name: '重试' }).press('Enter');
  await page.getByLabel('模型 API Key').waitFor();
  await page.getByText(/Node.js：本机.*Claude Code：缓存/u).waitFor();
  assert.ok(await progress.isHidden());
  assert.deepEqual(await page.evaluate(() => window.calls.filter(name => name !== 'provider')), [
    'prepare',
    'prepare',
    'status',
    'auth'
  ]);
});

/** 用同一服务签发的配对码接入一个桌面，并打开第一个窗口的画面。 */
async function watchWindow(t, { endpoint, origin, code }) {
  const connect = async path => {
    const socket = new WebSocket(endpoint.replace('http:', 'ws:') + path, { origin });
    t.after(() => socket.terminate());
    await once(socket, 'open', { signal: AbortSignal.timeout(3000) });
    const frames = on(socket, 'message', { signal: AbortSignal.timeout(10000) });
    return { socket, frames, send: frame => socket.send(JSON.stringify(frame)) };
  };
  const next = async (frames, kind) => {
    // 不用 for await：中途返回会关掉整个消息流。
    for (;;) {
      const [bytes, binary] = (await frames.next()).value;
      const frame = binary ? { kind: 'picture' } : JSON.parse(bytes);
      if (frame.kind === kind) return frame;
    }
  };
  const headers = { origin, Authorization: `Bearer ${code}` };
  const { token } = await (await fetch(`${endpoint}/pair`, { method: 'POST', headers })).json();
  const chat = await connect('/chat');
  chat.send({ kind: 'auth', token });
  await next(chat.frames, 'ready');
  chat.send({ kind: 'screen_open', requestId: 'a', window: 1 });
  const ticket = await next(chat.frames, 'screen_ticket');
  const screen = await connect('/screen');
  screen.send({ kind: 'auth_screen', token: ticket.token });
  await next(screen.frames, 'picture');
  return { ended: () => next(screen.frames, 'screen_ended') };
}

test(
  'Mica 里开启远程窗口：先选时长和应用，写明能看到什么，显示正在被谁查看，停止即断开',
  { timeout: 25000 },
  async t => {
    const { env, cli } = await fixture(t);
    const { sidecar } = await import('./sidecar.mjs');
    const { path } = await screenHelper(t);
    const service = await sidecar(t, join(cli, '../native.mjs'), { ...env, MICA_SCREEN_PATH: path });
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await (await browser.newContext({ viewport: { width: 860, height: 900 } })).newPage();
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let current;
    let permitted = false;
    const requests = [];
    await page.exposeFunction('invoke', async (_, { request }) => {
      requests.push(request.action);
      if (request.action === 'prepare') return { node: 'local', screenAvailable: true };
      if (request.action === 'provider') return null;
      if (request.action === 'auth') return { login: 'none' };
      if (request.action === 'status' && !current) return {};
      if (request.action === 'screen_apps' && !permitted) return { ...(await service.send(request)), permitted };
      if (request.action === 'screen_on' && !permitted) return { error: '还没有「屏幕录制」授权' };
      const reply = await service.send(request.action === 'start' ? { ...request, port: 0 } : request);
      if (request.action === 'start') current = reply;
      return reply;
    });
    await page.addInitScript(() => {
      window.__TAURI__ = { core: { invoke: window.invoke }, event: { listen: async () => undefined } };
    });
    await page.goto(nativePage);
    assert.ok(await page.getByLabel('模型 API Key').isHidden());
    assert.ok(await page.getByRole('checkbox', { name: '远程窗口' }).isChecked());
    /* 来源默认是正式桌面；这一条走本人清空来源的路径。 */
    await page.getByRole('button', { name: '高级设置', exact: true }).press('Space');
    await page.getByLabel('允许配对的桌面来源').fill('');
    await page.getByRole('button', { name: '启动服务', exact: true }).press('Enter');

    const panel = page.getByRole('region', { name: '远程窗口' });
    const button = name => panel.getByRole('button', { name, exact: true });
    await panel.getByText('未开启', { exact: true }).waitFor();
    await panel.getByText(/目前只能看，不能操作/u).waitFor();
    const app = panel.getByRole('checkbox', { name: 'TextEdit' });
    await app.waitFor();
    assert.equal(await panel.getByRole('checkbox').count(), 1);
    assert.equal(await app.isChecked(), false);
    assert.ok(await button('开启远程窗口').isDisabled());
    await panel.getByLabel('开启时长').selectOption({ label: '4 小时' });
    assert.ok(await button('开启远程窗口').isDisabled());
    await app.press('Space');

    /* 缺授权：说明缺哪一项、去哪里打开，不显示为已开启。 */
    await panel.getByText('缺少 macOS「屏幕录制」授权。').waitFor();
    await button('开启远程窗口').press('Enter');
    await panel.getByRole('alert').filter({ hasText: '屏幕录制' }).waitFor();
    await panel.getByText('未开启', { exact: true }).waitFor();
    await button('打开系统设置').press('Enter');
    assert.ok(requests.includes('screen_permission'));
    assert.deepEqual(
      (await new AxeBuilder({ page }).include('#screen').analyze()).violations.map(item => item.id),
      []
    );
    permitted = true;
    await button('刷新应用').press('Enter');
    await panel.getByText('缺少 macOS「屏幕录制」授权。').waitFor({ state: 'hidden' });
    assert.ok(await app.isChecked());

    await button('开启远程窗口').press('Enter');
    await panel.getByText('已开启 · 只看', { exact: true }).waitFor();
    await panel.getByText('现在没有人在查看').waitFor();
    await panel.getByText('可以查看：TextEdit').waitFor();
    await panel.getByText(/^剩余 (4 小时 0 分|3 小时 59 分)$/u).waitFor();
    const viewerOrigin = 'http://127.0.0.1:4411';
    assert.equal(current.auth, 'off');
    assert.equal(current.origin, '');
    const viewer = await watchWindow(t, { ...current, origin: viewerOrigin });
    await panel.getByText(`${viewerOrigin} 正在查看「com.apple.TextEdit」的窗口`).waitFor();
    assert.deepEqual(
      (await new AxeBuilder({ page }).include('#screen').analyze()).violations.map(item => item.id),
      []
    );
    const ended = viewer.ended();
    await button('停止并关闭远程窗口').press('Enter');
    assert.deepEqual(await ended, { kind: 'screen_ended', reason: 'stopped' });
    await panel.getByText('已关闭', { exact: true }).waitFor();
    /* 重新开启必须重选，不沿用上次的时长和应用。 */
    assert.equal(await panel.getByLabel('开启时长').inputValue(), '');
    await app.waitFor();
    assert.equal(await app.isChecked(), false);
    assert.deepEqual(errors, []);
    await service.close();
  }
);
