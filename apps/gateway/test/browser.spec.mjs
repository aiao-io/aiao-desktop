import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { mkdir, readFile, realpath, rename, rm } from 'node:fs/promises';
import { request } from 'node:https';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import WebSocket from 'ws';
import { version } from '../native/release.mjs';
import { fixture, start } from './artifact.mjs';
import { loopbackCertificate } from './support/loopback-certificate.mjs';
import { micaPage } from './support/mica-page.mjs';
import { modelFixture, textReply } from './support/model-fixture.mjs';
import { SITE, tailnet } from './support/tailnet.mjs';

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

test('打开 Mica 就启动服务；配对码不变、可复制，本人换码后旧码失效', { timeout: 30000 }, async t => {
  const { page, tab, button, ask, actions, accessible, errors } = await micaPage(t);
  await page.getByText('服务运行中', { exact: true }).waitFor();
  assert.ok(!actions().includes('screen_on'), '远程窗口不会自己开启');
  await tab('远程文件夹').press('ArrowDown');
  assert.equal(await tab('远程窗口').getAttribute('aria-selected'), 'true');
  await tab('远程窗口').press('ArrowDown');
  await tab('远程终端').press('ArrowDown');
  await page.getByRole('heading', { name: '配对', exact: true }).waitFor();
  await accessible();
  const code = page.getByRole('status', { name: '配对码' });
  const first = await code.textContent();
  assert.match(first, /^(?:[2-9A-Z]{4}-){3}[2-9A-Z]{4}$/u);
  await page.getByText('现在没有桌面连接', { exact: false }).waitFor();
  await button('复制配对码').press('Enter');
  await page.getByText(/^已(?:复制|选中)配对码/u).waitFor();

  const { endpoint } = await ask({ action: 'status' });
  const pair = value =>
    fetch(`${endpoint}/pair`, {
      method: 'POST',
      headers: { origin: 'https://desktop.aiao.io', Authorization: `Bearer ${value}` }
    });
  assert.equal((await pair(first)).status, 200);
  assert.equal((await pair(first)).status, 200);
  await page.getByText('desktop.aiao.io 已连接', { exact: true }).waitFor();

  await button('更换…').press('Enter');
  const dialog = page.getByRole('dialog', { name: '更换配对码' });
  await dialog.getByText(/旧码立即失效/u).waitFor();
  await accessible();
  await dialog.getByLabel('新的配对码').fill('too-short');
  await button('更换', dialog).press('Enter');
  await dialog.getByRole('alert').filter({ hasText: '16 到 64 位' }).waitFor();
  assert.equal(await code.textContent(), first);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await button('更换…').evaluate(node => node === document.activeElement));
  await button('更换…').press('Enter');
  await dialog.getByLabel('新的配对码').press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  await page.getByText(/已更换配对码/u).waitFor();
  const next = await code.textContent();
  assert.notEqual(next, first);
  assert.equal((await pair(first)).status, 401);
  assert.equal((await pair(next)).status, 200);
  assert.deepEqual(errors, []);
});

test('设置：改允许配对的桌面要重启服务；停止后可以再启动；帮助用键盘展开', { timeout: 30000 }, async t => {
  const { page, tab, button, ask, accessible, errors } = await micaPage(t, { colorScheme: 'dark' });
  await page.getByText('服务运行中', { exact: true }).waitFor();
  const code = (await ask({ action: 'status' })).code;
  await tab('配对').click();
  await button('更改允许配对的桌面').press('Enter');
  const origin = page.getByRole('textbox', { name: '允许配对的桌面' });
  assert.equal(await origin.inputValue(), 'https://desktop.aiao.io');
  await page.waitForFunction(() => document.activeElement.id === 'origin');
  assert.ok(await button('保存并重启服务').isDisabled());
  await accessible();
  await origin.fill('http://localhost:4410/');
  await origin.press('Enter');
  await page.waitForFunction(() => document.querySelector('#active-origin').textContent === 'http://localhost:4410');
  await page.getByText('服务运行中', { exact: true }).waitFor();
  const { endpoint, ...status } = await ask({ action: 'status' });
  assert.equal(status.code, code, '重启服务不换配对码');
  const preflight = from => fetch(`${endpoint}/pair`, { method: 'OPTIONS', headers: { origin: from } });
  assert.equal((await preflight('http://localhost:4410')).status, 204);
  assert.equal((await preflight('https://desktop.aiao.io')).status, 403);

  /* 启动不了的设置不留下来，服务按原来的设置恢复。 */
  await origin.fill('http://elsewhere.example');
  await origin.press('Enter');
  await page.getByRole('alert').filter({ hasText: '仅本机允许 HTTP' }).waitFor();
  await page.getByText('服务运行中', { exact: true }).waitFor();
  assert.equal((await ask({ action: 'status' })).settings.origin, 'http://localhost:4410');

  await button('停止服务').press('Enter');
  await page.getByText('服务已停止', { exact: true }).waitFor();
  await tab('配对').click();
  assert.equal(await page.getByRole('status', { name: '配对码' }).textContent(), code, '停止后也看得到配对码');
  await button('启动服务').press('Enter');
  await page.getByText('服务运行中', { exact: true }).waitFor();
  await tab('帮助').click();
  const proxy = button('开着 Clash Verge 时连不上怎么办？');
  await proxy.press('Enter');
  await page.getByText(/关掉「始终使用默认绕过」/u).waitFor();
  await button('复制要绕过的地址').press('Enter');
  await page.getByText(/^已(?:复制|选中)地址/u).waitFor();
  const help = button('连接不上怎么办？');
  await help.press('Space');
  assert.equal(await help.getAttribute('aria-expanded'), 'true');
  await page.getByText(/端口被占用/u).waitFor();
  await accessible();
  assert.deepEqual(errors, []);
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

test('应用名单：从列表搜索添加、从访达拖进来或选择，不能共享的说明原因；键盘可以移除', { timeout: 30000 }, async t => {
  const answers = { choose_apps: ['/Applications/TextEdit.app'] };
  const { page, tab, button, emit, accessible, errors } = await micaPage(t, {
    answer: ({ action }) => answers[action]
  });
  await page.getByText('服务运行中', { exact: true }).waitFor();
  await tab('远程窗口').click();
  const apps = page.getByRole('list', { name: '可以打开的应用' }).getByRole('listitem');
  assert.equal(await apps.count(), 1, '只有「添加应用」');
  assert.ok(await button('开启远程窗口').isDisabled());
  await button('添加应用').press('Enter');
  const picker = page.getByRole('dialog', { name: '添加应用' });
  const row = name => picker.getByRole('button', { name });
  await row('TextEdit').waitFor();
  assert.equal(await row('Terminal').count(), 0);
  assert.deepEqual(await picker.getByRole('heading', { level: 3 }).allTextContents(), ['正在运行', '其他应用']);
  await accessible();
  await picker.getByRole('searchbox', { name: '搜索应用' }).fill('wech');
  await row('TextEdit').waitFor({ state: 'detached' });
  await row('WeChat').press('Enter');
  await picker.getByRole('button', { name: 'WeChat', pressed: true }).waitFor();
  await picker.getByRole('searchbox', { name: '搜索应用' }).fill('nothing');
  await picker.getByText(/没有找到/u).waitFor();
  await button('从访达选择…', picker).press('Enter');
  await picker.waitFor({ state: 'hidden' });
  await page.getByText('已添加 TextEdit。', { exact: true }).waitFor();
  assert.equal(await apps.count(), 3);
  await page.waitForFunction(() => [...document.querySelectorAll('#apps img')].every(image => image.src));
  await accessible();
  /* 没移除成功就还能再点一次。 */
  answers.app_remove = { error: '无法保存设置。' };
  await button('移除 TextEdit').press('Enter');
  await page.getByText('无法保存设置。', { exact: true }).waitFor();
  assert.ok(await button('移除 TextEdit').evaluate(node => !node.disabled && node === document.activeElement));
  delete answers.app_remove;
  await button('移除 TextEdit').press('Enter');
  await page.getByText('已移除 TextEdit。', { exact: true }).waitFor();
  assert.ok(await button('添加应用').evaluate(node => node === document.activeElement));

  const drop = page.getByText('松开即可添加应用', { exact: true });
  const paths = ['/Applications/TextEdit.app', '/Applications/Terminal.app'];
  await tab('帮助').click();
  await emit('tauri://drag-enter', { paths });
  await drop.waitFor();
  await emit('tauri://drag-leave');
  await drop.waitFor({ state: 'hidden' });
  await emit('tauri://drag-enter', { paths });
  await emit('tauri://drag-drop', { paths });
  await drop.waitFor({ state: 'hidden' });
  await page.getByText(/已添加 TextEdit。1 项不能添加/u).waitFor();
  assert.equal(await apps.count(), 3);
  assert.deepEqual(errors, []);
});

test(
  '开启远程窗口：缺授权时指出去哪里打开，显示正在被谁查看；没有时限，开启期间可改方式，停止即断开',
  { timeout: 40000 },
  async t => {
    let permitted = false;
    let controllable = false;
    const { page, tab, button, ask, requests, accessible, errors } = await micaPage(t, {
      answer({ action }) {
        if (action === 'screen_check') return { permitted, controllable };
        if (action === 'screen_on' && !permitted) return { error: 'Mica 还没有「屏幕录制」授权。' };
        return undefined;
      }
    });
    await page.getByText('服务运行中', { exact: true }).waitFor();
    await tab('远程窗口').click();
    const recording = page.getByText('缺少 macOS「屏幕录制」授权');
    const accessibility = page.getByText(/缺少 macOS「辅助功能」授权/u);
    await recording.waitFor();
    assert.ok(await accessibility.isHidden(), '只看时不需要辅助功能授权');
    await page.getByText(/对方能看到所选应用的全部窗口/u).waitFor();
    await ask({ action: 'app_add', ids: ['com.apple.TextEdit'] });
    await button('移除 TextEdit').waitFor();
    await button('开启远程窗口').press('Enter');
    await page.getByRole('alert').filter({ hasText: '屏幕录制' }).waitFor();
    await page.locator('#screen-state').filter({ hasText: '未开启' }).waitFor();
    await button('打开屏幕录制设置').press('Enter');
    await accessible();
    permitted = true;
    await recording.waitFor({ state: 'hidden' });

    assert.deepEqual(await page.locator('#sharing').getByRole('radio').allTextContents(), ['只看', '查看和操作']);
    await button('开启远程窗口').press('Enter');
    await page.getByText('已开启 · 只看', { exact: true }).waitFor();
    assert.ok(await button('停止共享').evaluate(node => node === document.activeElement));
    await page.getByText('现在没有人在查看。', { exact: true }).waitFor();
    const origin = 'https://desktop.aiao.io';
    const viewer = await watchWindow(t, { ...(await ask({ action: 'status' })), origin });
    await page.getByText(`${origin} 正在查看「com.apple.TextEdit」`, { exact: true }).waitFor();
    await accessible();

    /* 改成可操作：缺授权时保持只看，不假装改成了。 */
    const control = page.getByRole('radio', { name: '查看和操作' });
    const ended = viewer.ended();
    await control.click();
    await page.getByText('已开启 · 可操作', { exact: true }).waitFor();
    assert.deepEqual(await ended, { kind: 'screen_ended', reason: 'stopped' }, '换方式要重新打开窗口');
    await accessibility.waitFor();
    await button('打开辅助功能设置').press('Enter');
    assert.ok(requests.some(({ action, input }) => action === 'screen_permission' && input === true));
    controllable = true;
    await accessibility.waitFor({ state: 'hidden' });
    const second = await watchWindow(t, { ...(await ask({ action: 'status' })), origin });
    await page.getByText(`${origin} 正在查看并可操作「com.apple.TextEdit」`, { exact: true }).waitFor();
    const stopped = second.ended();
    await button('停止共享').press('Enter');
    assert.deepEqual(await stopped, { kind: 'screen_ended', reason: 'stopped' });
    await page.getByText('已停止', { exact: true }).waitFor();
    /* 名单和选择都记住，再开启只要点一下。 */
    assert.ok(await control.isChecked());
    assert.ok(await button('开启远程窗口').isEnabled());
    assert.deepEqual(errors, []);
  }
);

test('Claude 编码：填 API Key、检查模型、启用、停用；密钥用完即清', { timeout: 40000 }, async t => {
  let attempts = 0;
  const provider = await modelFixture(t, textReply, {
    listModels(_req, res) {
      if (++attempts === 1) return res.writeHead(401).end('fixture-secret');
      const data = attempts === 2 ? [] : [{ id: 'first' }, { id: 'vendor/second' }];
      res.end(JSON.stringify({ data }));
    }
  });
  const { page, tab, button, ask, actions, accessible, errors } = await micaPage(t, {
    coding: true,
    answer: ({ action }) =>
      action === 'auth' ? { login: 'none' }
      : action === 'choose_projects' ? '/tmp'
      : undefined
  });
  await page.getByText('服务运行中', { exact: true }).waitFor();
  assert.ok(!actions().includes('auth'), '没有启用编码时不检测登录，也不下载 Claude Code');
  await tab('Claude 编码').click();
  await button('开始设置').press('Enter');
  const key = page.getByLabel('模型 API Key');
  await key.waitFor();
  await page.waitForFunction(() => document.activeElement.id === 'key');
  const base = page.getByLabel('Base URL', { exact: true });
  assert.equal(await base.inputValue(), 'https://api.anthropic.com');
  await accessible();
  await button('启用 Claude 编码').press('Enter');
  assert.ok(await key.evaluate(input => input.validity.valueMissing));
  await key.fill('fixture-secret');
  await button('显示密钥').press('Space');
  assert.equal(await key.getAttribute('type'), 'text');
  await base.fill('https://models.example');
  assert.equal(await key.inputValue(), '', '换地址要重新输入密钥');
  await button('恢复官方地址').press('Enter');
  assert.equal(await base.inputValue(), 'https://api.anthropic.com');
  assert.equal(await key.getAttribute('type'), 'password');
  await button('选择目录').press('Enter');
  await page.waitForFunction(() => document.querySelector('#projects').value !== '');
  await page.getByLabel(/Git 项目目录/u).fill('');

  await base.fill(provider.env.ANTHROPIC_BASE_URL);
  await key.fill('fixture-secret');
  const check = button('读取模型列表');
  const diagnostics = page.getByRole('region', { name: '模型检查' });
  const models = diagnostics.getByRole('listbox', { name: '可用模型' });
  await check.press('Enter');
  await diagnostics.getByText(/HTTP 401/u).waitFor();
  await check.press('Space');
  await diagnostics.getByText(/没有可用模型/u).waitFor();
  assert.ok(await models.isHidden());
  await check.press('Enter');
  await models.waitFor();
  assert.ok(await models.evaluate(list => list === document.activeElement));
  assert.deepEqual(await models.getByRole('option').allTextContents(), ['first', 'vendor/second']);
  await models.press('ArrowDown');
  await button('测试模型').press('Enter');
  await diagnostics.getByText(/vendor\/second.*可能产生费用/u).waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await button('测试模型').evaluate(node => node === document.activeElement));
  assert.equal(provider.requests.length, 0);
  await button('测试模型').press('Space');
  await button('确认发送').press('Enter');
  await diagnostics.getByText(/测试成功.*ms/u).waitFor();
  assert.deepEqual(
    provider.requests.map(request => request.model),
    ['vendor/second']
  );
  assert.doesNotMatch(await diagnostics.innerText(), /fixture-secret|桌面/u);
  await accessible();
  await page.getByText('服务运行中', { exact: true }).waitFor();

  await button('启用 Claude 编码').press('Enter');
  await page.getByText('已启用', { exact: true }).waitFor();
  await page.getByText(/^认证：API Key。/u).waitFor();
  assert.equal(await key.inputValue(), '');
  assert.equal((await ask({ action: 'status' })).auth, 'api');
  await check.press('Enter');
  await models.waitFor();
  await accessible();
  await button('停用').press('Enter');
  await page.getByText('未启用', { exact: true }).waitFor();
  assert.equal((await ask({ action: 'status' })).settings.auth, 'off');
  assert.deepEqual(errors, []);
});

test(
  'Claude 编码：有本机 Console 登录就默认用它；外部地址要本人核对；启用失败时服务恢复',
  { timeout: 30000 },
  async t => {
    let login = 'console';
    let offer = 'https://models.example/anthropic';
    let coding = '';
    const starts = [];
    const { page, tab, button, emit, errors } = await micaPage(t, {
      coding: true,
      answer(request) {
        if (request.action === 'auth') return { login };
        if (request.action === 'provider') {
          const base = offer;
          offer = null;
          return base;
        }
        if (request.action === 'start') {
          starts.push(request);
          if (coding && request.coding !== false) return { error: coding };
        }
        return undefined;
      }
    });
    /* 打开时就有提议：直接带到编码页，核对后切到 API Key。 */
    await page.getByText('https://models.example/anthropic', { exact: true }).waitFor();
    await button('忽略').press('Enter');
    assert.ok(await button('开始设置').evaluate(node => node === document.activeElement));
    await button('开始设置').press('Enter');
    const option = name => page.getByRole('radio', { name, exact: true });
    await page.getByText(/已检测到本机 Console 登录/u).waitFor();
    assert.ok(await option('本机 Console').isChecked());
    assert.ok(await page.getByLabel('模型 API Key').isHidden());
    coding = '本机 Console 登录不可用，请重新检测或手动切换到 API Key。';
    await button('启用 Claude 编码').press('Enter');
    await page.getByRole('alert').filter({ hasText: '本机 Console 登录不可用' }).waitFor();
    await page.getByText('服务运行中', { exact: true }).waitFor();
    assert.equal(starts.at(-2).auth, 'local');
    assert.ok(!starts.at(-2).apiKey && !starts.at(-2).baseUrl);
    assert.equal(starts.at(-1).coding, false);

    offer = 'https://other.example';
    await tab('帮助').click();
    await emit('provider-offer');
    await page.getByText('https://other.example', { exact: true }).waitFor();
    await button('使用此地址').press('Enter');
    await page.waitForFunction(() => document.activeElement.id === 'key');
    assert.ok(await option('API Key').isChecked());
    assert.equal(await page.getByLabel('Base URL', { exact: true }).inputValue(), 'https://other.example');
    for (const [state, text] of [
      ['none', /未检测到本机登录/u],
      ['unsupported', /已检测到 Claude Code 登录/u],
      ['unknown', /无法检测本机登录/u]
    ]) {
      login = state;
      await button('重新检测').press('Enter');
      await page.getByText(text).waitFor();
    }
    await option('本机 Console').click();
    assert.ok(await button('启用 Claude 编码').isDisabled());
    await button('取消').press('Enter');
    await button('开始设置').waitFor();
    assert.deepEqual(errors, []);
  }
);

test('先准备运行环境：显示下载进度，失败时可用键盘重试，成功后才启动服务', { timeout: 15000 }, async t => {
  let attempt = 0;
  let fail;
  const { page, button, actions, emit, errors } = await micaPage(t, {
    answer({ action }) {
      if (action !== 'prepare' || ++attempt > 1) return undefined;
      return new Promise((_, reject) => (fail = () => reject(new Error('下载失败，请检查网络。'))));
    }
  });
  await page.waitForFunction(() => window.events['runtime-progress']);
  await emit('runtime-progress', { component: 'Node.js', host: 'mirror.test', received: 5242880, total: 10485760 });
  const progress = page.getByRole('progressbar', { name: '运行环境下载进度' });
  await progress.waitFor();
  assert.equal(await progress.getAttribute('aria-valuenow'), '50');
  await page.getByText(/正在从 mirror\.test 下载 Node\.js/u).waitFor();
  assert.ok(!actions().includes('start'));
  fail();
  await page.getByRole('alert').filter({ hasText: '下载失败' }).waitFor();
  assert.equal(await page.locator('#version').textContent(), version, '没准备好也看得到版本号');
  await button('重试').press('Enter');
  await page.getByText('服务运行中', { exact: true }).waitFor();
  assert.ok(await progress.isHidden());
  assert.deepEqual(actions().slice(0, 7), [
    'about',
    'prepare',
    'about',
    'prepare',
    'status',
    'settings',
    'screen_check'
  ]);
  assert.deepEqual(errors, []);
});

test(
  '导航写明现在开着什么；操作的结果滚到哪里都看得到，读完自己收起；指路的按钮和 ⌘, 把焦点带过去',
  { timeout: 30000 },
  async t => {
    const { page, tab, button, ask, accessible, errors, state } = await micaPage(t, {
      viewport: { width: 900, height: 520 }
    });
    await page.getByText('服务运行中', { exact: true }).waitFor();
    await page.getByText('没有桌面连接', { exact: true }).waitFor();
    const open = () =>
      page
        .getByRole('tab')
        .evaluateAll(tabs =>
          tabs.map(node => document.getElementById(node.getAttribute('aria-describedby'))?.textContent ?? '').join('|')
        );
    const settled = wanted =>
      page.waitForFunction(
        text =>
          ['folders', 'windows', 'terminal']
            .map(name => document.querySelector(`#on-${name}`).textContent)
            .join('|') === text,
        wanted
      );
    assert.equal(await open(), '|||||||', '什么都没开');

    /* 开不了的时候说明先做什么。 */
    await tab('远程窗口').click();
    await page.getByText('先在下面添加应用，才能开启。', { exact: true }).waitFor();
    assert.ok(await button('开启远程窗口').isDisabled());
    await ask({ action: 'app_add', ids: ['com.apple.TextEdit'] });
    await page.getByText('先在下面添加应用，才能开启。', { exact: true }).waitFor({ state: 'hidden' });
    await button('开启远程窗口').press('Enter');
    const site = join(await realpath(state), 'Site');
    await mkdir(site);
    await ask({ action: 'folder_add', paths: [site] });
    await tab('远程终端').click();
    await button('开启远程终端').press('Enter');
    await settled('1|开|开');
    assert.equal(await open(), '1|开|开|||||', '读屏也念得到');
    await accessible();

    const focused = id => page.waitForFunction(at => document.activeElement.closest(at), id);
    await tab('远程文件夹').click();
    await button('打开「局域网」').press('Enter');
    await focused('ui-tabs-tab[value="lan"]');
    await button('怎样准备证书').press('Enter');
    await focused('#help-certificate');
    assert.equal(await button('怎样准备局域网的证书？').getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Meta+,');
    await focused('ui-tabs-tab[value="settings"]');

    /* 把等着收起的时间缩短，不真的等。 */
    await page.evaluate(() => {
      const wait = window.setTimeout;
      window.setTimeout = (run, ms) => wait(run, ms > 5000 ? 400 : ms);
    });
    const main = page.locator('main');
    const notice = page.locator('#notice');
    await tab('外网访问').click();
    await main.evaluate(node => node.scrollTo(0, node.scrollHeight));
    assert.ok(await main.evaluate(node => node.scrollTop > 0));
    await button('复制停止转发的命令').press('Enter');
    await notice.filter({ hasText: /^已(?:复制|选中)命令/u }).waitFor();
    const { y, height } = await page.locator('#toast').boundingBox();
    assert.ok(y >= 0 && y + height <= 520, '没有滚到顶上也看得到');
    await page.waitForFunction(() => document.querySelector('#notice').textContent === '');
    await tab('帮助').click();
    assert.equal(await main.evaluate(node => node.scrollTop), 0, '换页从头看起');

    /* 关掉终端以后可能还有命令在运行，这句话要等本人关掉。 */
    await tab('远程终端').click();
    await button('关闭远程终端').press('Enter');
    await notice.filter({ hasText: /可能还在运行/u }).waitFor();
    await page.waitForTimeout(700);
    assert.match(await notice.textContent(), /可能还在运行/u);
    await accessible();
    await button('关闭提示').press('Enter');
    await focused('ui-tabs-tab[value="terminal"]');
    assert.equal(await notice.textContent(), '');
    assert.ok(await page.locator('#notice-close').isHidden());

    /* 服务停了就都不算开着；记住的开关还在。 */
    await button('开启远程终端').press('Enter');
    await settled('1|开|开');
    await tab('设置').click();
    await button('停止服务').press('Enter');
    await settled('1||');
    assert.ok(await page.getByText('没有桌面连接', { exact: true }).isHidden());
    await tab('远程终端').click();
    await page.locator('#terminal-state').filter({ hasText: '服务已停止' }).waitFor();
    await tab('远程窗口').click();
    await page.getByText('先启动服务，才能开启。', { exact: true }).waitFor();
    assert.deepEqual(errors, []);
  }
);

test('窄窗口：导航换到上面，左右方向键切换，内容不横向溢出', { timeout: 15000 }, async t => {
  const { page, tab, state, ask, accessible } = await micaPage(t, {
    coding: true,
    viewport: { width: 480, height: 520 }
  });
  await page.getByText('服务运行中', { exact: true }).waitFor();
  const long = join(await realpath(state), 'a-folder-name-without-any-place-to-break-'.repeat(2));
  await mkdir(long);
  await ask({ action: 'folder_add', paths: [long] });
  await page.getByRole('list', { name: '共享的文件夹' }).getByRole('listitem').waitFor();
  await tab('远程窗口').click();
  await tab('远程窗口').press('ArrowRight');
  assert.equal(await tab('远程终端').getAttribute('aria-selected'), 'true');
  for (const name of [
    '远程文件夹',
    '远程窗口',
    '远程终端',
    '配对',
    '局域网',
    '外网访问',
    'Claude 编码',
    '设置',
    '帮助'
  ]) {
    await tab(name).click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
    assert.ok(await page.locator('main').evaluate(node => node.scrollWidth <= node.clientWidth), name);
  }
  await tab('远程文件夹').click();
  await accessible();
});

test(
  '远程文件夹：只用键盘添加、改名、允许修改和移除；不能共享的说明原因；重新打开还在',
  { timeout: 30000 },
  async t => {
    const picked = [];
    const { page, button, ask, actions, accessible, errors, state } = await micaPage(t, {
      answer: ({ action }) => (action === 'choose_folders' ? picked : undefined)
    });
    await page.getByText('服务运行中', { exact: true }).waitFor();
    const root = await realpath(state);
    const [site, notes] = ['Site', 'Notes'].map(name => join(root, name));
    await Promise.all([site, notes].map(path => mkdir(path)));
    await page.getByText('还没有共享文件夹', { exact: true }).waitFor();
    await accessible();

    /* 在系统面板里取消，什么都不变。 */
    await button('添加文件夹…').press('Enter');
    await page.waitForFunction(() => !document.querySelector('#folder-add button[data-pending]'));
    assert.ok(!actions().includes('folder_add'));
    picked.push(site, notes, '/', '/usr');
    await button('添加文件夹…').press('Enter');
    await page.getByText('已共享「Site」「Notes」，桌面现在只能看。', { exact: true }).waitFor();
    await page
      .getByRole('alert')
      .filter({ hasText: /「\/」：不能共享整个磁盘；「usr」：系统文件夹不能共享。/u })
      .waitFor();
    const rows = page.getByRole('list', { name: '共享的文件夹' }).getByRole('listitem');
    assert.equal(await rows.count(), 2);
    assert.ok(await page.getByText('还没有共享文件夹', { exact: true }).isHidden());
    await accessible();

    /* 改成可读写要确认；Esc 就保持只读。 */
    const access = page.getByRole('radiogroup', { name: '「Site」的权限' });
    const option = name => access.getByRole('radio', { name, exact: true });
    const saved = async () => (await ask({ action: 'status' })).settings.folders.map(row => [row.name, row.writable]);
    const confirm = page.getByRole('dialog', { name: '允许修改「Site」里的文件？' });
    await option('只读').press('ArrowRight');
    await confirm.getByText(/将来会运行的代码/u).waitFor();
    await accessible();
    await page.keyboard.press('Escape');
    await confirm.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelector('#folders [aria-checked="true"]').textContent === '只读');
    assert.deepEqual(await saved(), [
      ['Site', false],
      ['Notes', false]
    ]);
    await option('只读').press('ArrowRight');
    await button('允许修改', confirm).press('Enter');
    await confirm.waitFor({ state: 'hidden' });
    await page.getByText('已配对的桌面可以修改「Site」里的文件。', { exact: true }).waitFor();
    assert.ok(await option('可读写').isChecked());

    await button('给「Site」改名').press('Enter');
    const naming = page.getByRole('dialog', { name: '改名' });
    const name = naming.getByLabel('桌面上的名称');
    assert.equal(await name.inputValue(), 'Site');
    await name.fill('Notes');
    await name.press('Enter');
    await naming.getByRole('alert').filter({ hasText: '同名' }).waitFor();
    await accessible();
    await name.fill('网站');
    await name.press('Enter');
    await naming.waitFor({ state: 'hidden' });
    assert.ok(await button('给「网站」改名').evaluate(node => node === document.activeElement));
    assert.deepEqual(await saved(), [
      ['网站', true],
      ['Notes', false]
    ]);

    /* 停止服务以后照样能看、能改；启动后仍是同一份清单。 */
    await page.getByRole('tab', { name: '设置' }).click();
    await button('停止服务').press('Enter');
    await page.getByText('服务已停止', { exact: true }).waitFor();
    await page.getByRole('tab', { name: '远程文件夹' }).click();
    await button('移除「Notes」').press('Enter');
    await page.getByText(/不再共享「Notes」/u).waitFor();
    assert.ok(await button('添加文件夹…').evaluate(node => node === document.activeElement));
    assert.equal(await rows.count(), 1);
    await button('启动服务').press('Enter');
    await page.getByText('服务运行中', { exact: true }).waitFor();
    assert.deepEqual(await saved(), [['网站', true]]);

    /* 可读写改回只读不用确认。 */
    await page.getByRole('radio', { name: '可读写', exact: true }).press('ArrowLeft');
    await page.getByText('「网站」已改为只读。', { exact: true }).waitFor();
    assert.deepEqual(await saved(), [['网站', false]]);
    assert.deepEqual(errors, []);
  }
);

test(
  '在访达里打开：只用键盘开启、复制地址和密码、更换密码和关闭；说明不用配对就能访问',
  { timeout: 20000 },
  async t => {
    const { page, button, ask, accessible, errors } = await micaPage(t);
    await page.getByText('服务运行中', { exact: true }).waitFor();
    const section = page.getByRole('region', { name: '在访达里打开（WebDAV）' });
    const state = section.getByRole('status');
    assert.equal(await state.textContent(), '未开启');
    const current = async () => (await ask({ action: 'status' })).webdav;
    assert.equal((await current()).enabled, false);
    assert.ok(await section.getByText(/不用配对就能访问/u).isHidden());

    await button('开启挂载', section).press('Enter');
    await section.getByText('已开启', { exact: true }).waitFor();
    assert.ok(await button('关闭挂载', section).evaluate(node => node === document.activeElement));
    const { address, user, password } = await current();
    for (const text of [address, user, password]) await section.getByText(text, { exact: true }).waitFor();
    await section.getByText(/不用配对就能访问/u).waitFor();
    await accessible();
    await button('复制服务器地址', section).press('Enter');
    await page.getByText(/^已(?:复制|选中)服务器地址/u).waitFor();
    await button('复制密码', section).press('Enter');
    await page.getByText(/^已(?:复制|选中)密码/u).waitFor();
    await button('更换密码', section).press('Enter');
    await page.getByText(/^已更换密码/u).waitFor();
    const next = (await current()).password;
    assert.notEqual(next, password);
    await section.getByText(next, { exact: true }).waitFor();
    await button('关闭挂载', section).press('Enter');
    await section.getByText('未开启', { exact: true }).waitFor();
    assert.ok(await button('开启挂载', section).evaluate(node => node === document.activeElement));
    assert.ok(await section.getByText(next, { exact: true }).isHidden());
    assert.equal((await current()).enabled, false);
    await accessible();
    assert.deepEqual(errors, []);
  }
);

test('远程终端：只用键盘开启、换范围和关闭；整台 Mac 要确认；列出能用的文件夹和谁在用', { timeout: 30000 }, async t => {
  let override;
  const { page, tab, button, ask, emit, accessible, errors, state } = await micaPage(t, {
    answer: ({ action }) => (action === 'status' ? override : undefined)
  });
  await page.getByText('服务运行中', { exact: true }).waitFor();
  const root = await realpath(state);
  const [site, notes] = ['Site', 'Notes'].map(name => join(root, name));
  await Promise.all([site, notes].map(path => mkdir(path)));
  await tab('远程终端').click();
  const panel = page.getByRole('tabpanel', { name: '远程终端' });
  const current = async () => (await ask({ action: 'status' })).terminal;
  await panel.getByText('未开启', { exact: true }).waitFor();
  await panel.getByText(/还没有共享文件夹/u).waitFor();
  await accessible();

  await ask({ action: 'folder_add', paths: [site, notes] });
  await ask({ action: 'folder_change', path: site, writable: true });
  const usable = panel.getByRole('list', { name: '终端里能用的文件夹' }).getByRole('listitem');
  await usable.nth(1).waitFor();
  assert.deepEqual(await usable.allTextContents(), ['Site可读写', 'Notes只读']);

  await button('开启远程终端').press('Enter');
  await panel.getByText('已开启 · 只限共享的文件夹', { exact: true }).waitFor();
  assert.ok(await button('关闭远程终端').evaluate(node => node === document.activeElement));
  await panel.getByText('现在没有人在使用。', { exact: true }).waitFor();
  await accessible();

  /* 整台 Mac 要确认；Esc 就保持原来的范围。 */
  const scope = panel.getByRole('radiogroup', { name: '对方可以用' });
  const option = name => scope.getByRole('radio', { name, exact: true });
  const confirm = page.getByRole('dialog', { name: '允许使用整台 Mac？' });
  await option('共享的文件夹').press('ArrowRight');
  await confirm.getByText(/读取、修改和删除你的全部文件/u).waitFor();
  await accessible();
  await page.keyboard.press('Escape');
  await confirm.waitFor({ state: 'hidden' });
  await page.waitForFunction(
    () => document.querySelector('#terminal-scope [aria-checked="true"]').textContent === '共享的文件夹'
  );
  assert.equal((await current()).scope, 'folders');
  await option('共享的文件夹').press('ArrowRight');
  await button('允许使用整台 Mac', confirm).press('Enter');
  await confirm.waitFor({ state: 'hidden' });
  await panel.getByText('已开启 · 整台 Mac', { exact: true }).waitFor();
  assert.ok(await usable.first().isHidden());
  assert.deepEqual(await current(), { enabled: true, scope: 'mac', active: false });
  await accessible();

  const status = await ask({ action: 'status' });
  override = { ...status, pairedOrigin: 'https://desktop.aiao.io', terminal: { ...status.terminal, active: true } };
  await panel.getByText('https://desktop.aiao.io 正在使用终端。', { exact: true }).waitFor();
  /* 安装版没有网址，显示名字。 */
  override = { ...override, pairedOrigin: 'tauri://localhost' };
  await panel.getByText('Aiao Desktop 安装版 正在使用终端。', { exact: true }).waitFor();
  await page.locator('#connected').getByText('Aiao Desktop 安装版 已连接', { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector('#paired').textContent === 'Aiao Desktop 安装版');
  override = undefined;

  await option('整台 Mac').press('ArrowLeft');
  await panel.getByText('已开启 · 只限共享的文件夹', { exact: true }).waitFor();
  await button('关闭远程终端').press('Enter');
  await panel.getByText('未开启', { exact: true }).waitFor();
  /* 收窄以后再关闭，当时转到后台的命令也可能还在。 */
  await page.getByText(/已关闭远程终端，终端里的命令已经结束。如果用过「整台 Mac」/u).waitFor();
  assert.ok(await button('开启远程终端').evaluate(node => node === document.activeElement));
  assert.deepEqual(await current(), { enabled: false, scope: 'folders', active: false });

  /* 文件夹还在清单里，只是现在找不到：不能叫人再添加一次。 */
  await Promise.all([site, notes].map(path => rm(path, { recursive: true })));
  await ask({ action: 'folder_check' });
  await panel.getByText(/共享的文件夹现在都用不了/u).waitFor();

  /* 设置写不下来：照样关掉，说明没有记住，不说成和平时一样。 */
  await button('开启远程终端').press('Enter');
  await button('关闭远程终端').waitFor();
  const file = join(root, 'mica.json');
  await rm(file);
  await mkdir(file);
  await button('关闭远程终端').press('Enter');
  await page.getByText(/已经生效，但没能保存/u).waitFor();
  await panel.getByText('未开启', { exact: true }).waitFor();
  assert.ok(await button('开启远程终端').evaluate(node => node === document.activeElement));
  assert.equal(await page.getByText(/已关闭远程终端/u).count(), 0);

  /* 从菜单栏停止时出的问题，宿主打开窗口后在这里说明。 */
  await emit('problem', '本机服务没有响应，请重新启动。');
  await page.getByText('本机服务没有响应，请重新启动。', { exact: true }).waitFor();
  await rm(file, { recursive: true });
  assert.deepEqual(errors, []);
});

test(
  '从另一台电脑连接：只用键盘选证书、开启和关闭；缺一项或开不起来时说明原因，原来的服务照常',
  { timeout: 40000 },
  async t => {
    const picked = [];
    const { page, tab, button, ask, requests, actions, accessible, errors } = await micaPage(t, {
      answer: ({ action }) => (action === 'choose_file' ? (picked.shift() ?? null) : undefined)
    });
    const { tls } = await loopbackCertificate(t);
    await page.getByText('服务运行中', { exact: true }).waitFor();
    await tab('局域网').click();
    const form = page.getByRole('form', { name: '局域网' });
    const state = form.getByRole('status');
    assert.equal(await state.textContent(), '未开启');
    const status = () => ask({ action: 'status' });
    const { endpoint } = await status();
    /* 测试只监听本机，不真的开到局域网上；列表里平时没有这个地址。 */
    const local = '127.0.0.1';
    const list = form.getByLabel('这台 Mac 的地址');
    await list.evaluate((node, address) => node.add(new Option(address)), local);
    await list.selectOption(local);
    await accessible();

    const problem = text => form.getByRole('alert').filter({ hasText: text }).waitFor();
    await button('开启局域网服务', form).press('Enter');
    await problem('请选择证书和私钥。');
    picked.push(tls.cert);
    await button('选择证书…', form).press('Enter');
    const inputs = ['证书', '私钥', '局域网端口'].map(name => form.getByLabel(name, { exact: true }));
    const [cert, key, port] = inputs;
    await page.waitForFunction(path => document.querySelector('#lan-cert').value === path, tls.cert);
    assert.ok(await page.locator('#lan-error').isHidden(), '选了文件，上一条原因就收起来');
    await button('选择私钥…', form).press('Enter');
    await page.waitForFunction(() => !document.querySelector('#lan-choose-key [data-pending]'));
    assert.equal(await key.inputValue(), '', '取消选择时不变');
    await key.fill(tls.cert);
    await port.fill('80');
    await port.press('Enter');
    await problem('局域网端口要在 1024 到 65535 之间。');
    const blocker = createServer().listen(0, local);
    await once(blocker, 'listening');
    t.after(() => blocker.close());
    const wanted = blocker.address().port;
    await port.fill(String(wanted));
    await port.press('Enter');
    await problem('私钥不是 PEM 格式，或已损坏。');
    assert.ok(!actions().includes('stop'), '填错时不重启服务');
    assert.equal((await status()).endpoint, endpoint);
    await accessible();

    /* 核对都通过，端口却被别的程序占着：原来的服务恢复起来，填的内容还在。 */
    await key.fill(tls.key);
    await key.press('Enter');
    await page.getByRole('alert').filter({ hasText: '端口被占用' }).waitFor();
    await page.getByText('服务运行中', { exact: true }).waitFor();
    assert.match((await status()).endpoint, /^http:\/\/127\.0\.0\.1:/u);
    assert.deepEqual([await cert.inputValue(), await key.inputValue()], [tls.cert, tls.key]);
    blocker.close();
    await once(blocker, 'close');

    await button('开启局域网服务', form).press('Enter');
    await form.getByText('已开启', { exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement === document.querySelector('#lan-off button'));
    const address = `https://${local}:${wanted}`;
    assert.equal((await status()).endpoint, address);
    await form.getByText(address, { exact: true }).waitFor();
    await form.getByText(tls.cert, { exact: true }).waitFor();
    assert.ok(await list.isHidden());
    assert.deepEqual(requests.findLast(({ action }) => action === 'start').lan.host, local);
    await button('复制连接地址', form).press('Enter');
    await page.getByText(/^已(?:复制|选中)连接地址/u).waitFor();
    await accessible();
    await tab('配对').click();
    await page.locator('#address').filter({ hasText: address }).waitFor();
    await page.getByText(/^在另一台电脑上信任你选的证书/u).waitFor();
    assert.ok(await page.getByText(/^在这台 Mac 的浏览器里打开网页桌面/u).isHidden());
    await accessible();
    await tab('远程文件夹').click();
    await page.getByText(/^同一网络里的电脑都能连接/u).waitFor();
    /* 两种只能开一个：不等点了开启才说，并带到能关掉它的那一页。 */
    await tab('外网访问').click();
    await page.getByText(/^局域网服务开着，两种只能开一个/u).waitFor();
    await accessible();
    await button('打开「局域网」').press('Enter');
    await page.waitForFunction(() => document.activeElement.closest('ui-tabs-tab')?.getAttribute('value') === 'lan');

    await tab('局域网').click();
    await button('关闭局域网服务', form).press('Enter');
    await form.getByText('未开启', { exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement === document.querySelector('#lan-on button'));
    assert.match((await status()).endpoint, /^http:\/\/127\.0\.0\.1:/u);
    assert.equal(await cert.inputValue(), tls.cert, '关掉以后不用重填');
    assert.deepEqual(errors, []);
  }
);

test('从外网连接：只用键盘读地址、确认、开启、检查和关闭；没通过时说明是哪一步', { timeout: 40000 }, async t => {
  const net = await tailnet(t);
  const { page, tab, button, ask, actions, accessible, errors } = await micaPage(t, { env: net.env });
  await page.getByText('服务运行中', { exact: true }).waitFor();
  await tab('外网访问').click();
  const form = page.getByRole('form', { name: '外网访问' });
  const status = () => ask({ action: 'status' });
  const { endpoint, code } = await status();
  net.state.port = Number(new URL(endpoint).port);
  await form.getByText('未开启', { exact: true }).waitFor();
  await form.getByText(`tailscale serve --bg ${net.state.port}`, { exact: true }).waitFor();
  for (const name of ['复制开始转发的命令', '复制停止转发的命令']) {
    await button(name, form).press('Enter');
    await page.getByText(/^已(?:复制|选中)命令/u).waitFor();
  }
  await accessible();

  const address = form.getByLabel('外网地址', { exact: true });
  const confirm = page.getByRole('dialog', { name: '开启外网访问？' });
  const allow = async () => {
    await address.press('Enter');
    await confirm.getByText(/写进公开的证书日志，删不掉/u).waitFor();
    await button('开启', confirm).press('Enter');
  };
  await button('读取地址', form).press('Enter');
  await page.waitForFunction(() => document.querySelector('#external-wanted').value === 'https://mac.example.ts.net');
  await address.fill('http://mac.example.ts.net');
  await allow();
  await form
    .getByRole('alert')
    .filter({ hasText: /https:\/\/ 开头/u })
    .waitFor();
  await accessible();
  await address.fill(net.address);
  await button('开启外网访问…', form).press('Enter');
  await accessible();
  await page.keyboard.press('Escape');
  await confirm.waitFor({ state: 'hidden' });
  assert.equal((await status()).external.enabled, false, '取消就不开启');

  await allow();
  await form.getByText('已开启', { exact: true }).waitFor();
  await page.waitForFunction(() => document.activeElement === document.querySelector('#external-off button'));
  await form.getByText(net.address, { exact: true }).waitFor();
  await form.getByText(/检查全部通过。$/u).waitFor();
  const results = form.getByRole('list', { name: '检查结果' }).getByRole('listitem');
  assert.deepEqual(await results.allTextContents(), [
    '找得到地址通过',
    '能建立加密连接通过',
    '到达的是这台 Mac通过',
    '允许配对的桌面能连接通过',
    '实时连接可用通过'
  ]);
  assert.ok(!actions().includes('stop'), '不重启服务');
  await accessible();
  await tab('局域网').click();
  await page.getByText(/^外网访问开着，两种只能开一个/u).waitFor();
  await accessible();
  await button('打开「外网访问」').press('Enter');
  await form.waitFor();
  const { port } = net.state;
  net.state.port = 1;
  await button('重新检查', form).press('Enter');
  await form.getByText(/检查没有通过。转发开着，但没有连到 Mica/u).waitFor();
  assert.deepEqual((await results.allTextContents()).slice(2), [
    '到达的是这台 Mac没有通过',
    '允许配对的桌面能连接没有检查',
    '实时连接可用没有检查'
  ]);
  await accessible();

  /* 一个桌面从外网连上：侧栏和「配对」页都说明它是从外网来的。 */
  net.state.port = port;
  const headers = { Host: 'mac.example.ts.net', Origin: 'https://desktop.aiao.io', Authorization: `Bearer ${code}` };
  const paired = await new Promise((resolve, reject) => {
    const target = { host: '127.0.0.1', port: new URL(net.address).port, servername: headers.Host, ca: net.ca };
    headers.Host = new URL(net.address).host;
    request({ ...target, method: 'POST', path: '/pair', headers, agent: false }, res => {
      res.resume();
      resolve(res.statusCode);
    })
      .on('error', reject)
      .end();
  });
  assert.equal(paired, 200);
  await page.getByText('desktop.aiao.io 已从外网连接', { exact: true }).waitFor();
  await tab('配对').click();
  await page.getByText('https://desktop.aiao.io（从外网连接）', { exact: true }).waitFor();
  await page.locator('#paired-external').filter({ hasText: net.address }).waitFor();
  await page.getByText(/网络里知道配对码的人也能连接/u).waitFor();
  await accessible();

  await tab('外网访问').click();
  await button('关闭外网访问', form).press('Enter');
  await form.getByText('未开启', { exact: true }).waitFor();
  await page.waitForFunction(() => document.activeElement === document.querySelector('#external-on button'));
  await page.getByText(/^已关闭外网访问/u).waitFor();
  assert.equal((await status()).pairedOrigin, null);
  assert.equal(await address.inputValue(), net.address, '关掉以后不用重填');
  assert.ok(await results.first().isHidden());
  assert.deepEqual(errors, []);
});

test('经 Cloudflare 连接：换一种方式，步骤、命令和代价跟着换；没通过时说明到哪里改', { timeout: 40000 }, async t => {
  const net = await tailnet(t, SITE);
  const { page, tab, button, ask, accessible, errors } = await micaPage(t, { env: net.env });
  await page.getByText('服务运行中', { exact: true }).waitFor();
  await tab('外网访问').click();
  const form = page.getByRole('form', { name: '外网访问' });
  const choice = form.getByRole('radiogroup', { name: '用哪一种' });
  const option = name => choice.getByRole('radio', { name, exact: true });
  const { endpoint } = await ask({ action: 'status' });
  net.state.port = Number(new URL(endpoint).port);
  await option('Tailscale').press('ArrowRight');
  await form.getByText(/Cloudflare 能看到传输的全部内容/u).waitFor();
  assert.ok(await button('读取地址', form).isHidden());
  assert.ok(
    await form
      .getByText(/^tailscale serve/u)
      .first()
      .isHidden()
  );
  await form.getByText(endpoint, { exact: true }).waitFor();
  for (const name of ['复制安装的命令', '复制停止隧道的命令']) {
    await button(name, form).press('Enter');
    await page.getByText(/^已(?:复制|选中)命令/u).waitFor();
  }
  await button('复制转发到的地址', form).press('Enter');
  await page.getByText(/^已(?:复制|选中)地址/u).waitFor();
  await accessible();

  /* 换回去再换回来，只有选着的那一种的说明和按钮。 */
  await option('Cloudflare').press('ArrowLeft');
  await button('读取地址', form).waitFor();
  await option('Tailscale').press('ArrowRight');
  const address = form.getByLabel('外网地址', { exact: true });
  const confirm = page.getByRole('dialog', { name: '开启外网访问？' });
  const allow = async value => {
    await address.fill(value);
    await address.press('Enter');
    await confirm.getByText(/包括文件、窗口画面、键盘输入、终端输出和配对码/u).waitFor();
    assert.ok(await confirm.getByText(/公开的证书日志/u).isHidden());
    await accessible();
    await button('开启', confirm).press('Enter');
  };
  await allow('https://quick-words.trycloudflare.com');
  await form.getByRole('alert').filter({ hasText: '临时隧道的地址每次都会变' }).waitFor();
  await allow(net.address);
  await form.getByText(/检查全部通过。$/u).waitFor();
  assert.ok(await choice.isHidden(), '开着的时候不能换');
  await form.getByText(/一次最多上传 100 MB/u).waitFor();
  await accessible();
  net.state.reply = (_, res) => res.writeHead(530).end('error code: 1033');
  await button('重新检查', form).press('Enter');
  await form.getByText(/检查没有通过。隧道没有运行/u).waitFor();
  await tab('配对').click();
  await page.getByText(/互联网上知道配对码的人都能连接/u).waitFor();
  assert.ok(await page.getByText(/网络里知道配对码的人也能连接/u).isHidden());
  await accessible();

  await tab('外网访问').click();
  await button('关闭外网访问', form).press('Enter');
  await form.getByText('未开启', { exact: true }).waitFor();
  assert.equal(await option('Cloudflare').getAttribute('aria-checked'), 'true', '记着上次用的方式');
  assert.equal(await address.inputValue(), net.address);
  await option('Cloudflare').press('ArrowLeft');
  assert.equal(await address.inputValue(), '', '两种方式的地址不通用');
  await option('Tailscale').press('ArrowRight');
  assert.equal(await address.inputValue(), net.address);
  assert.deepEqual(errors, []);
});

test('远程文件夹不能用时说明原因，恢复后提示自己消失；从访达拖进来的按种类分开', { timeout: 30000 }, async t => {
  let blocked;
  const { page, tab, button, ask, actions, emit, accessible, errors, state } = await micaPage(t, {
    answer: ({ action }) =>
      action === 'folder_permission' ? {}
      : ['status', 'folder_check'].includes(action) ? blocked
      : undefined
  });
  await page.getByText('服务运行中', { exact: true }).waitFor();
  const site = join(await realpath(state), 'Site');
  await mkdir(site);
  await tab('帮助').click();
  await emit('tauri://drag-enter', { paths: [site] });
  await page.getByText('松开即可共享文件夹', { exact: true }).waitFor();
  await emit('tauri://drag-leave');
  const paths = [site, '/Applications/TextEdit.app'];
  await emit('tauri://drag-enter', { paths });
  await page.getByText('松开即可添加', { exact: true }).waitFor();
  await emit('tauri://drag-drop', { paths });
  await page.getByText('已添加 TextEdit。已共享「Site」，桌面现在只能看。', { exact: true }).waitFor();
  assert.equal(await tab('远程文件夹').getAttribute('aria-selected'), 'true');

  await rename(site, `${site}-moved`);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const gone = page.getByText(/^找不到这个文件夹/u);
  await gone.waitFor();
  await accessible();
  await rename(`${site}-moved`, site);
  await gone.waitFor({ state: 'hidden' });

  /* 缺系统授权的样子：测试里做不出真实的 macOS 询问，由替身给出这个状态。 */
  const settings = button('打开系统设置');
  assert.ok(await settings.isHidden());
  const status = await ask({ action: 'status' });
  const folders = status.settings.folders.map(folder => ({ ...folder, state: 'privacy' }));
  blocked = { ...status, settings: { ...status.settings, folders } };
  await page.getByText(/缺少 macOS「文件与文件夹」授权/u).waitFor();
  await accessible();
  await settings.press('Enter');
  await page.waitForFunction(() => !document.querySelector('#folders button[data-pending]'));
  assert.ok(actions().includes('folder_permission'));
  blocked = undefined;
  await settings.waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
});

/** 页面里还剩的中文。藏着的提示和对话框也算：它们都已经在页面里。语言名称总是用它自己的语言写，不算。 */
const leftovers = page =>
  page.evaluate(() => {
    const found = [];
    const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    while (nodes.nextNode()) {
      const { data, attributes = [], parentElement } = nodes.currentNode;
      if (parentElement.lang !== 'zh-CN') found.push(data ?? '', ...[...attributes].map(({ value }) => value));
    }
    return found.filter(text => /\p{Script=Han}/u.test(text));
  });

test(
  '设置里看得到版本号，可以切换中英文：当场全部换掉，菜单栏也跟着换，重新打开还是所选的语言',
  { timeout: 30000 },
  async t => {
    const { page, tab, ask, requests, state, accessible, errors } = await micaPage(t);
    await page.getByText('服务运行中', { exact: true }).waitFor();
    const site = join(await realpath(state), 'Site');
    await mkdir(site);
    await ask({ action: 'folder_add', paths: [site] });
    await ask({ action: 'app_add', ids: ['com.apple.TextEdit'] });
    await page.waitForFunction(() => document.querySelectorAll('#apps li').length === 2);
    await tab('设置').click();
    assert.equal(await page.locator('#version').textContent(), version);
    const language = page.locator('#language');
    assert.equal(await language.inputValue(), 'system');
    assert.deepEqual(await language.locator('option').allTextContents(), ['跟随系统', '中文', 'English']);
    assert.match(await page.locator('#sources').textContent(), /本机/u);
    const chinese = await page.locator('body').innerText();

    await page.getByLabel('语言').selectOption('en');
    await page.getByText('Service running', { exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('#sources').textContent === 'Node.js: on this Mac');
    assert.deepEqual(await leftovers(page), []);
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
    assert.deepEqual(await language.locator('option').allTextContents(), ['Same as System', '中文', 'English']);
    assert.equal(requests.find(({ action }) => action === 'language').english, true, '菜单栏的语言由界面告诉宿主');
    await accessible();
    await tab('Remote Folders').click();
    await page.getByRole('radiogroup', { name: 'Access to “Site”' }).waitFor();
    assert.equal(await page.getByRole('list', { name: 'Shared folders' }).getByRole('listitem').count(), 1);

    /* 重新打开：准备运行环境之前就已经是英文。 */
    requests.length = 0;
    await page.reload();
    await page.getByText('Service running', { exact: true }).waitFor();
    assert.equal(requests.find(({ action }) => action === 'prepare').english, true);
    assert.deepEqual(await leftovers(page), []);

    await tab('Settings').click();
    assert.equal(await language.inputValue(), 'en');
    await page.getByLabel('Language').selectOption('system');
    await page.getByText('服务运行中', { exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('#sources').textContent.includes('本机'));
    assert.equal(await page.locator('body').innerText(), chinese, '换回来和原来一字不差');
    assert.deepEqual(errors, []);
  }
);

test('不是中文的系统上全部显示英文，窄窗口也放得下', { timeout: 40000 }, async t => {
  let permitted = false;
  const picked = [];
  const net = await tailnet(t);
  const { page, tab, button, ask, emit, requests, accessible, errors, state } = await micaPage(t, {
    env: net.env,
    locale: 'fr-FR',
    viewport: { width: 480, height: 520 },
    answer: ({ action }) =>
      action === 'choose_folders' ? picked
      : action === 'screen_check' ? { permitted, controllable: false }
      : undefined
  });
  await page.getByText('Service running', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
  assert.deepEqual(await leftovers(page), []);
  const names = [
    'Remote Folders',
    'Remote Window',
    'Remote Terminal',
    'Pairing',
    'LAN Access',
    'Outside Access',
    'Settings',
    'Help'
  ];
  assert.deepEqual(await page.getByRole('tab').locator('span').allTextContents(), names);
  for (const name of names) {
    await tab(name).click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
    assert.ok(await page.locator('main').evaluate(node => node.scrollWidth <= node.clientWidth), name);
    await accessible();
  }

  const site = join(await realpath(state), 'Site');
  await mkdir(site);
  await tab('Remote Folders').click();
  picked.push(site, '/', '/usr');
  await button('Add Folder…').press('Enter');
  await page.getByText('Now sharing “Site”. Desktops can only view files.', { exact: true }).waitFor();
  await page
    .getByRole('alert')
    .filter({ hasText: 'Not added: “/” (a whole disk can’t be shared); “usr” (system folders can’t be shared).' })
    .waitFor();
  await page
    .getByRole('radiogroup', { name: 'Access to “Site”' })
    .getByRole('radio', { name: 'Read and Write' })
    .click();
  await button('Allow Changes', page.getByRole('dialog', { name: 'Allow changes to files in “Site”?' })).press('Enter');
  await page.getByText('Paired desktops can now change files in “Site”.', { exact: true }).waitFor();
  const mount = page.getByRole('region', { name: 'Open in Finder (WebDAV)' });
  await button('Turn On', mount).press('Enter');
  await button('Turn Off', mount).waitFor();
  await button('Rename “Site”').press('Enter');
  const naming = page.getByRole('dialog', { name: 'Rename' });
  await naming.getByLabel('Name on the desktop').fill('a/b');
  await naming.getByLabel('Name on the desktop').press('Enter');
  await naming.getByRole('alert').filter({ hasText: 'up to 100 characters' }).waitFor();
  assert.deepEqual(await leftovers(page), []);
  await accessible();
  await page.keyboard.press('Escape');

  await emit('tauri://drag-drop', { paths: ['/Applications/TextEdit.app', '/Applications/Terminal.app'] });
  await page.getByText(/^Added TextEdit\.Items not added: 1\./u).waitFor();
  await page.getByText('macOS screen recording access is missing', { exact: true }).waitFor();
  permitted = true;
  await button('Turn On Remote Window').press('Enter');
  await page.getByText('On · View Only', { exact: true }).waitFor();
  await page.getByText('No one is viewing now.', { exact: true }).waitFor();
  await button('Add App').press('Enter');
  await page.getByRole('dialog', { name: 'Add App' }).getByRole('heading', { name: 'Running now' }).waitFor();
  assert.deepEqual(await leftovers(page), []);
  await accessible();
  await page.keyboard.press('Escape');

  await tab('Outside Access').click();
  const outside = page.getByRole('form', { name: 'Outside Access' });
  net.state.port = Number(new URL((await ask({ action: 'status' })).endpoint).port);
  await outside.getByLabel('Outside address', { exact: true }).fill(net.address);
  await button('Turn On Outside Access…', outside).press('Enter');
  const allowing = page.getByRole('dialog', { name: 'Turn on outside access?' });
  await button('Turn On', allowing).press('Enter');
  await outside.getByText(/^All checks passed at/u).waitFor();
  net.state.port = 1;
  await button('Check Again', outside).press('Enter');
  await outside.getByText(/Forwarding is on but doesn’t reach Mica/u).waitFor();
  await button('Turn Off Outside Access', outside).press('Enter');
  await outside.getByRole('radio', { name: 'Tailscale', exact: true }).press('ArrowRight');
  await outside.getByText(/Cloudflare can see everything that’s sent/u).waitFor();
  assert.ok(await page.locator('main').evaluate(node => node.scrollWidth <= node.clientWidth), '命令和地址会换行');
  assert.deepEqual(await leftovers(page), []);
  await accessible();
  /* 菜单栏和系统的选择面板由宿主显示，语言由界面告诉它。 */
  assert.equal(requests.find(({ action }) => action === 'prepare').english, true);
  assert.deepEqual(errors, []);
});

test('默认构建里没有 Claude 编码：不检测登录、不下载，外部地址也不采用', { timeout: 15000 }, async t => {
  const { page, button, requests, errors } = await micaPage(t, {
    answer: ({ action }) => (action === 'provider' ? 'https://models.example' : undefined)
  });
  await page.getByText('服务运行中', { exact: true }).waitFor();
  assert.deepEqual(await page.getByRole('tab').locator('span').allTextContents(), [
    '远程文件夹',
    '远程窗口',
    '远程终端',
    '配对',
    '局域网',
    '外网访问',
    '设置',
    '帮助'
  ]);
  assert.doesNotMatch(await page.content(), /claude|编码|模型|API Key/iu);
  assert.ok(await button('添加文件夹…').isVisible());
  assert.deepEqual(
    requests.filter(({ action, coding }) => ['auth', 'provider'].includes(action) || (action === 'prepare' && coding)),
    []
  );
  assert.equal(await page.evaluate(() => 'provider-offer' in window.events), false);
  assert.deepEqual(errors, []);
});
