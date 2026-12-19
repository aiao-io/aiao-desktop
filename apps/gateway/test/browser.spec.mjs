import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { fixture, start } from './artifact.mjs';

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
  const { sidecar } = await import('./sidecar.mjs');
  let running = false;
  const service = await sidecar(t, join(cli, '../native.mjs'), env);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 860, height: 690 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.exposeFunction('invoke', async (command, { request } = {}) => {
    if (command === 'choose_projects') return env.AIAO_GATEWAY_STATE_DIR;
    assert.equal(command, 'gateway');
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
    window.__TAURI__ = { core: { invoke: window.invoke } };
  });
  await page.goto(new URL('../native/ui/index.html', import.meta.url).href);
  await page.getByText('连接不上怎么办？').press('Space');
  await page.getByText(/端口被占用/u).waitFor({ timeout: 3000 });
  const button = name => page.getByRole('button', { name, exact: true });
  await button('选择目录').press('Enter');
  await page.waitForFunction(() => document.querySelector('#projects').value !== '');
  await page.getByLabel('模型 API Key').fill('fixture-secret');
  await button('启动服务').press('Enter');
  await page.getByText('等待配对', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('模型 API Key').inputValue(), '');
  const code = page.getByLabel('一次性配对码', { exact: true });
  const old = await code.inputValue();
  assert.match(old, /^[\w-]{43}$/u);
  await button('重新生成').press('Space');
  await page.waitForFunction(before => document.querySelector('#code').value !== before, old);
  await button('撤销配对').press('Enter');
  await page.getByText('配对已撤销', { exact: true }).waitFor();
  assert.equal(await code.inputValue(), '');
  await button('停止服务').press('Enter');
  await button('启动服务').waitFor();
  assert.deepEqual(errors, []);
});

test('认证方式：优先本机、手动 API、停止后切换、失效提示及重新检测', { timeout: 20000 }, async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  let login = 'console';
  let current;
  const starts = [];
  await page.exposeFunction('invoke', (_, { request }) => {
    if (request.action === 'auth') return { login };
    if (request.action === 'stop') current = undefined;
    if (request.action === 'start') {
      starts.push(request);
      current = {
        endpoint: 'http://127.0.0.1:4414',
        auth: request.auth,
        code: 'fixture',
        expiresAt: Date.now() + 60000
      };
    }
    return current ?? {};
  });
  await page.addInitScript(() => {
    window.__TAURI__ = { core: { invoke: window.invoke } };
  });
  await page.goto(new URL('../native/ui/index.html', import.meta.url).href);
  const mode = page.getByRole('combobox', { name: '认证方式' });
  const key = page.getByLabel('模型 API Key');
  const button = name => page.getByRole('button', { name, exact: true });
  await page.getByText(/已检测到本机 Console 登录/u).waitFor();
  assert.equal(await mode.inputValue(), 'auto');
  assert.ok(await key.isHidden());
  await button('启动服务').press('Enter');
  await page.getByText('当前认证：本机 Console').waitFor();
  assert.equal(starts[0].auth, 'local');
  assert.ok(!starts[0].apiKey && !starts[0].baseUrl);
  await button('停止服务').press('Enter');
  await mode.selectOption('api');
  await key.fill('fixture-secret');
  await button('重新检测').press('Enter');
  await button('启动服务').press('Enter');
  await page.getByText('当前认证：API Key').waitFor();
  assert.equal(starts[1].apiKey, 'fixture-secret');
  login = 'none';
  await button('停止服务').press('Enter');
  await mode.selectOption('local');
  await button('重新检测').press('Space');
  await page.getByText(/未检测到本机登录/u).waitFor();
  assert.ok(await button('启动服务').isDisabled());
  await mode.selectOption('auto');
  await key.waitFor();
  assert.equal(await key.inputValue(), '');
  login = 'unsupported';
  await button('重新检测').press('Enter');
  await page.getByText(/已检测到 Claude Code 登录/u).waitFor();
  assert.ok(await key.isVisible());
  login = 'unknown';
  await button('重新检测').press('Enter');
  await page.getByText(/无法检测本机登录/u).waitFor();
  assert.ok(await key.isVisible());
});
