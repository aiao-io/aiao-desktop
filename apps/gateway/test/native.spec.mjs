import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { chmod, mkdir, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { fixture } from './artifact.mjs';
import { sidecar } from './sidecar.mjs';
import { modelFixture, textReply } from './support/model-fixture.mjs';
import { screenHelper } from './support/screen-helper.mjs';
import { shellHelper } from './support/shell-helper.mjs';

const settings = {
  action: 'start',
  auth: 'api',
  origin: 'https://desktop.aiao.io',
  port: 0,
  apiKey: 'fixture-secret',
  baseUrl: '',
  projectsRoot: ''
};

const [TextEdit, WeChat] = [
  { id: 'com.apple.TextEdit', name: 'TextEdit' },
  { id: 'com.tencent.xinWeChat', name: 'WeChat' }
];
const FIXED = /^(?:[2-9A-HJKMNP-Z]{4}-){3}[2-9A-HJKMNP-Z]{4}$/u;

/** 恢复了 Claude 编码的构建。 */
async function setup(t) {
  const { env, cli } = await fixture(t, { coding: true });
  return sidecar(t, join(cli, '../native.mjs'), env);
}

/** 带替身采集程序的 Mica 服务；`launch` 再调用一次就是退出后重新打开。 */
async function mica(t, options) {
  const { env, cli, state } = await fixture(t, options);
  const launch = async mode => {
    const { path } = await screenHelper(t, mode);
    return sidecar(t, join(cli, '../native.mjs'), { ...env, MICA_SCREEN_PATH: path });
  };
  const request = ({ endpoint }, path, token, origin = settings.origin) =>
    fetch(endpoint + path, {
      method: path === '/pair' ? 'POST' : 'GET',
      headers: { origin, Authorization: `Bearer ${token}` }
    });
  return { launch, request, state, file: join(state, 'mica.json') };
}

test('启动前只读模型目录；确认后仅测试目录中的模型，不回传回复或供应商错误正文', { timeout: 20000 }, async t => {
  let status = 401;
  const { env, requests } = await modelFixture(t, textReply, {
    prefix: '/anthropic',
    listModels(req, res) {
      assert.equal(req.headers['x-api-key'], settings.apiKey);
      if (status !== 200) return res.writeHead(status).end('fixture-secret');
      res.end(JSON.stringify({ data: [{ id: 'first' }, { id: 'vendor/second' }, { id: '../invalid' }] }));
    }
  });
  const { send, close } = await setup(t);
  const list = { action: 'models', auth: 'api', apiKey: settings.apiKey, baseUrl: env.ANTHROPIC_BASE_URL };
  assert.ok((await send({ ...list, baseUrl: 'http://example.org' })).error);
  assert.ok((await send({ ...list, apiKey: '' })).error);
  assert.match((await send(list)).error, /HTTP 401/u);
  status = 200;
  assert.deepEqual(await send(list), { models: ['first', 'vendor/second'] });
  const testModel = { ...list, action: 'test_model', model: 'vendor/second' };
  assert.ok((await send({ ...testModel, model: 'other' })).error);
  assert.ok((await send({ ...testModel, model: null })).error);
  assert.equal(requests.length, 0);
  assert.deepEqual(await send(testModel), { tested: true });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, 'vendor/second');
  assert.ok(!requests[0].tools?.length);
  assert.ok((await send({ action: 'model_result' })).error);
  await close();
});

test('运行中用已启动的凭据异步检查，不阻塞换配对码，也不接受替换地址', { timeout: 10000 }, async t => {
  const waiting = Promise.withResolvers();
  const { env, requests } = await modelFixture(t, textReply, {
    listModels(req, res) {
      assert.equal(req.headers['x-api-key'], settings.apiKey);
      waiting.resolve(res);
    }
  });
  const { send, close } = await setup(t);
  const { endpoint, code } = await send({ ...settings, baseUrl: env.ANTHROPIC_BASE_URL });
  assert.ok((await send({ action: 'models', baseUrl: 'https://elsewhere.example' })).error);
  assert.deepEqual(await send({ action: 'models' }), { pending: true });
  const response = await waiting.promise;
  assert.ok((await send({ action: 'models' })).error);
  assert.deepEqual(await send({ action: 'model_result' }), { pending: true });
  assert.notEqual((await send({ action: 'replace_code' })).code, code);
  response.end(JSON.stringify({ data: [{ id: 'test' }] }));
  let result;
  do {
    await delay(10);
    result = await send({ action: 'model_result' });
  } while (result.pending);
  assert.deepEqual(result, { models: ['test'] });
  assert.equal((await send({ action: 'status' })).endpoint, endpoint);
  assert.equal(requests.length, 0);
  await close();
});

test('配对码长期有效：可以反复配对，重新打开也不变；本人换码后旧码和旧连接立即失效', { timeout: 15000 }, async t => {
  const { launch, request, file } = await mica(t);
  const first = await launch();
  const { code, settings: saved, endpoint: none } = await first.send({ action: 'status' });
  assert.match(code, FIXED);
  assert.equal(none, undefined);
  assert.deepEqual(saved, {
    origin: 'https://desktop.aiao.io',
    port: 4414,
    projectsRoot: '',
    auth: 'off',
    baseUrl: '',
    folders: [],
    apps: [],
    control: false,
    language: 'system'
  });
  const started = await first.send({ action: 'start', port: 0 });
  assert.match(started.endpoint, /^http:\/\/127\.0\.0\.1:\d+$/u);
  assert.equal(started.code, code);
  assert.equal(started.pairedOrigin, null);
  assert.equal(started.auth, 'off');
  assert.equal((await request(started, '/api/status', code)).status, 404);
  assert.equal((await request(started, '/pair', code, 'https://elsewhere.example')).status, 403);
  const pair = async (service, value = code) => {
    const response = await request(service, '/pair', value);
    return response.ok ? (await response.json()).token : response.status;
  };
  assert.equal((await pair(started)).length, 43);
  assert.equal((await pair(started)).length, 43);
  assert.equal((await first.send({ action: 'status' })).pairedOrigin, settings.origin);
  await first.close();

  const { send, close } = await launch();
  const again = await send({ action: 'start', port: 0 });
  assert.equal(again.code, code);
  const token = await pair(again);
  assert.equal((await request(again, '/session', token)).status, 200);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).code, code);

  assert.match((await send({ action: 'replace_code', code: 'too-short' })).error, /16 到 64 位/u);
  assert.equal((await request(again, '/session', token)).status, 200, '不合格的新码不影响现在的连接');
  const mine = 'my-own-code_2026';
  assert.equal((await send({ action: 'replace_code', code: mine })).code, mine);
  assert.equal((await request(again, '/session', token)).status, 401);
  assert.equal(await pair(again), 401);
  assert.equal((await pair(again, mine)).length, 43);
  const { code: random } = await send({ action: 'replace_code' });
  assert.match(random, FIXED);
  assert.notEqual(random, code);
  await close();
  await assert.rejects(request(again, '/session', token));
});

test('界面语言记得住：没有启动服务时也能换，重新打开还是它；认不出的语言不收', { timeout: 15000 }, async t => {
  const { launch, file } = await mica(t);
  const first = await launch();
  assert.equal((await first.send({ action: 'language', language: 'en' })).settings.language, 'en');
  assert.match((await first.send({ action: 'language', language: 'fr' })).error, /无效/u);
  /* 宿主自己从文件里读这一项。 */
  assert.equal(JSON.parse(await readFile(file, 'utf8')).language, 'en');
  await first.close();
  const { send, close } = await launch();
  assert.equal((await send({ action: 'settings' })).settings.language, 'en');
  assert.equal((await send({ action: 'language', language: 'system' })).settings.language, 'system');
  await close();
});

test('设置坏了一项只影响那一项；API Key 不落盘；写不下来时说明', { timeout: 15000 }, async t => {
  const { launch, file } = await mica(t, { coding: true });
  const code = 'fixture-stored-code';
  await writeFile(
    file,
    JSON.stringify({
      code,
      origin: 'http://localhost:4410',
      port: 80,
      projectsRoot: 'relative',
      auth: 'other',
      folders: [{ path: 'relative', name: 'a' }, { path: '/nonexistent', name: 'a/b' }, null],
      apps: [TextEdit, { id: 1 }, null, TextEdit],
      hours: 4,
      control: true,
      language: 'fr'
    })
  );
  const first = await launch();
  const status = await first.send({ action: 'status' });
  assert.equal(status.code, code);
  assert.deepEqual(status.settings, {
    origin: 'http://localhost:4410',
    port: 4414,
    projectsRoot: '',
    auth: 'off',
    baseUrl: '',
    folders: [],
    apps: [TextEdit],
    control: true,
    language: 'system'
  });
  const { auth, settings: started } = await first.send({ ...settings, baseUrl: 'http://localhost:3000' });
  assert.equal(auth, 'api');
  assert.equal(started.auth, 'api');
  assert.equal(started.baseUrl, 'http://localhost:3000');
  assert.doesNotMatch(await readFile(file, 'utf8'), /fixture-secret/u);
  await first.close();

  /* 上次用的是 API Key，它没有存；先只开其余服务，记住的选择不变。 */
  const second = await launch();
  const resumed = await second.send({ action: 'start', port: 0, coding: false });
  assert.equal(resumed.auth, 'off');
  assert.equal(resumed.settings.auth, 'api');
  assert.equal(resumed.settings.origin, settings.origin);
  await second.close();

  await writeFile(file, 'not json');
  const third = await launch();
  assert.match((await third.send({ action: 'status' })).code, FIXED);
  await third.close();

  await chmod(file, 0);
  const locked = await launch();
  const unreadable = await locked.send({ action: 'status' });
  assert.equal(unreadable.unsaved, true);
  await locked.close();
  await chmod(file, 0o600);
  assert.notEqual(JSON.parse(await readFile(file, 'utf8')).code, unreadable.code, '读不了的文件不能被盖掉');
});

test(
  '应用名单：能从应用列表或访达添加，不能共享的不加；开启期间增减当场生效，下次打开还在',
  { timeout: 15000 },
  async t => {
    const { launch } = await mica(t);
    const first = await launch();
    assert.deepEqual((await first.send({ action: 'app_choices' })).choices, [
      { ...TextEdit, running: true },
      { ...WeChat, running: false }
    ]);
    assert.deepEqual((await first.send({ action: 'app_icons', ids: [WeChat.id, 'com.apple.Terminal'] })).icons, {
      [WeChat.id]: `${WeChat.id}@64`
    });
    const dropped = await first.send({
      action: 'app_add',
      paths: ['/Applications/WeChat.app', '/Applications/Terminal.app', '/etc/hosts']
    });
    assert.deepEqual([dropped.added, dropped.ignored], [['WeChat'], 2]);
    assert.deepEqual(dropped.settings.apps, [WeChat]);
    assert.deepEqual((await first.send({ action: 'app_add', ids: [WeChat.id] })).added, []);
    assert.match((await first.send({ action: 'screen_on', control: true })).error, /先启动服务/u);
    await first.close();

    const { send, close } = await launch();
    const started = await send({ action: 'start', port: 0 });
    assert.deepEqual(started.settings.apps, [WeChat]);
    assert.equal(started.screen.enabled, false, '记住的只是选择，重新打开后仍要本人开启');
    const on = await send({ action: 'screen_on', control: true });
    assert.equal(on.screen.mode, 'control');
    assert.equal(on.settings.control, true);
    const added = await send({ action: 'app_add', ids: [TextEdit.id] });
    assert.deepEqual(added.settings.apps, [WeChat, TextEdit]);
    assert.deepEqual(added.screen, { enabled: true, mode: 'control', viewer: null });
    assert.equal((await send({ action: 'app_remove', id: WeChat.id })).screen.enabled, true);
    const emptied = await send({ action: 'app_remove', id: TextEdit.id });
    assert.deepEqual(emptied.settings.apps, []);
    assert.deepEqual(emptied.screen, { enabled: false, reason: 'stopped', viewer: null });
    assert.match((await send({ action: 'screen_on', control: true })).error, /重新添加应用/u);
    await close();
  }
);

/** 用配对码换一个凭据，之后直接请求共享文件夹的接口。 */
async function client(request, service) {
  const { token } = await (await request(service, '/pair', service.code)).json();
  const headers = { origin: settings.origin, Authorization: `Bearer ${token}` };
  const call = (operation, query = {}, init = {}) =>
    fetch(`${service.endpoint}/files/v1/${operation}?${new URLSearchParams(query)}`, {
      ...init,
      headers: { ...headers, ...init.headers }
    });
  return { call, shares: async () => (await (await call('shares')).json()).shares };
}

test('共享文件夹：默认只读，能改名和改权限，当场生效；重新打开还在；凭配对码才能访问', { timeout: 20000 }, async t => {
  const { launch, request, state, file } = await mica(t);
  const site = join(await realpath(state), 'Site');
  await mkdir(site);
  await writeFile(join(site, 'notes.txt'), 'first');
  const first = await launch();
  const added = await first.send({ action: 'folder_add', paths: [site] });
  assert.deepEqual([added.added, added.refused], [['Site'], []]);
  assert.deepEqual(added.settings.folders, [{ path: site, name: 'Site', writable: false, state: 'ready' }]);
  assert.match((await first.send({ action: 'folder_add', paths: [site] })).refused[0].reason, /已经共享/u);
  for (const name of ['', ' a', 'a/b', 7, 'x'.repeat(101)])
    assert.match((await first.send({ action: 'folder_change', path: site, name })).error, /名称/u);
  assert.ok((await first.send({ action: 'folder_change', path: site, writable: 'yes' })).error);
  assert.ok((await first.send({ action: 'folder_change', path: '/elsewhere', name: 'a' })).error);
  await first.send({ action: 'folder_change', path: site, name: '网站' });
  await first.close();
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).folders, [{ path: site, name: '网站', writable: false }]);

  const { send, close } = await launch();
  const service = await send({ action: 'start', port: 0 });
  assert.equal(service.settings.folders[0].state, 'ready');
  assert.equal(
    (await fetch(`${service.endpoint}/files/v1/shares`, { headers: { origin: settings.origin } })).status,
    401
  );
  const { call, shares } = await client(request, service);
  const [{ id, ...share }] = await shares();
  assert.deepEqual(share, { name: '网站', writable: false });
  const put = body =>
    call('content', { share: id, path: 'new.txt' }, { method: 'PUT', body, headers: { 'If-None-Match': '*' } });
  assert.equal((await put('no')).status, 403);
  await send({ action: 'folder_change', path: site, writable: true });
  assert.equal((await put('yes')).status, 201);
  assert.equal(await readFile(join(site, 'new.txt'), 'utf8'), 'yes');

  /* 正在上传时停止服务：不留半个文件。 */
  let uploading = true;
  async function* endless() {
    while (uploading) {
      yield new Uint8Array(65536);
      await delay(2);
    }
  }
  const upload = call(
    'content',
    { share: id, path: 'big.bin' },
    { method: 'PUT', body: endless(), duplex: 'half', headers: { 'If-None-Match': '*' } }
  ).then(
    response => response.status,
    () => 'broken'
  );
  for (let left = 400; (await readdir(site)).length < 3; left--) {
    assert.ok(left, '上传没有开始');
    await delay(5);
  }
  await close();
  assert.notEqual(await upload, 201);
  /* 请求断了，数据源不会自己停；不停它，测试进程退不出。 */
  uploading = false;
  assert.deepEqual((await readdir(site)).sort(), ['new.txt', 'notes.txt']);

  const third = await launch();
  const again = await client(request, await third.send({ action: 'start', port: 0 }));
  assert.deepEqual(await again.shares(), [{ id, name: '网站', writable: true }]);
  assert.deepEqual((await third.send({ action: 'folder_remove', path: site })).settings.folders, []);
  assert.deepEqual(await again.shares(), []);
  await third.close();
});

/** 已配对的桌面终端连接；`open` 返回网关的答复和替身报告的启动方式。 */
async function terminal(t, request, service) {
  const { token } = await (await request(service, '/pair', service.code)).json();
  const socket = new WebSocket(`${service.endpoint.replace(/^http/u, 'ws')}/chat`, { origin: settings.origin });
  t.after(() => socket.terminate());
  await once(socket, 'open');
  const closed = once(socket, 'close');
  const events = on(socket, 'message');
  const send = frame => socket.send(JSON.stringify(frame));
  /* 共享文件夹的变化通知也走这条连接，与终端无关。 */
  async function read() {
    let frame;
    do frame = JSON.parse((await events.next()).value[0]);
    while (frame.kind !== 'ready' && !frame.kind.startsWith('shell_'));
    return frame;
  }
  send({ kind: 'auth', token });
  async function open() {
    send({ kind: 'shell_open', rows: 24, columns: 80 });
    const answer = await read();
    if (answer.kind !== 'shell_started') return { answer };
    let text = '';
    while (!text.includes('\n')) text += Buffer.from((await read()).data, 'base64');
    return { answer, launched: JSON.parse(text) };
  }
  return { ready: await read(), open, read, closed };
}

test('远程终端默认关闭，只能在本机开启；范围当场生效，重新打开还记得', { timeout: 30000 }, async t => {
  const { env, cli, state } = await fixture(t);
  const { request } = await mica(t);
  const site = join(await realpath(state), 'Site');
  await mkdir(site);
  await mkdir(env.HOME);
  const path = await shellHelper(t);
  const launch = () => sidecar(t, join(cli, '../native.mjs'), { ...env, MICA_SHELL_PATH: path });
  const saved = async () => {
    const { terminal, terminalScope } = JSON.parse(await readFile(join(state, 'mica.json'), 'utf8'));
    return { terminal, terminalScope };
  };
  const first = await launch();
  await first.send({ action: 'folder_add', paths: [site] });
  const service = await first.send({ action: 'start', port: 0 });
  assert.deepEqual(service.terminal, { enabled: false, scope: 'folders', active: false });
  for (const change of [{}, { enabled: 'yes' }, { scope: 'all' }, { enabled: true, scope: 1 }])
    assert.ok((await first.send({ action: 'terminal_change', ...change })).error);
  assert.deepEqual((await first.send({ action: 'status' })).terminal, service.terminal);

  const desk = await terminal(t, request, service);
  assert.equal(desk.ready.hostShell, true);
  assert.deepEqual((await desk.open()).answer, { kind: 'shell_error', reason: 'disabled' });
  assert.equal((await first.send({ action: 'terminal_change', enabled: true })).terminal.enabled, true);
  assert.deepEqual(await saved(), { terminal: true, terminalScope: 'folders' });
  const shared = await desk.open();
  assert.equal(shared.answer.scope, 'folders');
  assert.equal(shared.launched.file, '/usr/bin/sandbox-exec');
  assert.ok(shared.launched.args.includes(`F0=${site}`));
  assert.equal((await first.send({ action: 'status' })).terminal.active, true);

  /* 放宽不打断；移除正在用的文件夹当场结束。 */
  await first.send({ action: 'folder_change', path: site, writable: true });
  assert.equal((await first.send({ action: 'status' })).terminal.active, true);
  await first.send({ action: 'folder_remove', path: site });
  const { kind, stopped } = await desk.read();
  assert.deepEqual([kind, stopped], ['shell_closed', true]);

  const whole = await first.send({ action: 'terminal_change', scope: 'mac' });
  assert.deepEqual(whole.terminal, { enabled: true, scope: 'mac', active: false });
  const mac = await desk.open();
  assert.equal(mac.answer.scope, 'mac');
  assert.deepEqual(mac.launched.args, ['-l']);
  await first.send({ action: 'terminal_change', enabled: false });
  assert.equal((await desk.read()).stopped, true);
  assert.deepEqual((await desk.open()).answer, { kind: 'shell_error', reason: 'disabled' });

  await first.send({ action: 'terminal_change', enabled: true });
  await desk.open();
  await first.send({ action: 'replace_code' });
  await desk.closed;
  while ((await first.send({ action: 'status' })).terminal.active) await delay(10);
  await first.close();

  const second = await launch();
  assert.deepEqual((await second.send({ action: 'status' })).terminal, { enabled: true, scope: 'mac', active: false });
  await second.close();
  await writeFile(join(state, 'mica.json'), JSON.stringify({ terminal: 'yes', terminalScope: 'everything' }));
  const third = await launch();
  assert.deepEqual((await third.send({ action: 'status' })).terminal, {
    enabled: false,
    scope: 'folders',
    active: false
  });
  await third.close();
});

test('设置写不下来时，收回权限照样当场生效，并说明没有记住；放开的不生效', { timeout: 30000 }, async t => {
  const { env, cli, state } = await fixture(t);
  const { request } = await mica(t);
  const site = join(await realpath(state), 'Site');
  await mkdir(site);
  await mkdir(env.HOME);
  const path = await shellHelper(t);
  const { send, close } = await sidecar(t, join(cli, '../native.mjs'), { ...env, MICA_SHELL_PATH: path });
  await send({ action: 'folder_add', paths: [site] });
  await send({ action: 'folder_change', path: site, writable: true });
  await send({ action: 'webdav_change', enabled: true });
  await send({ action: 'terminal_change', enabled: true });
  const service = await send({ action: 'start', port: 0 });
  const desk = await terminal(t, request, service);
  assert.equal((await mounted(service.webdav)).status, 207);

  /* 同名的文件夹占住位置，设置就写不下来。 */
  const file = join(state, 'mica.json');
  await rm(file);
  await mkdir(file);
  const revoked = async change => {
    const reply = await send(change);
    assert.match(reply.error, /已经生效，但没能保存/u, JSON.stringify(change));
    assert.equal(reply.unsaved, true);
    return reply;
  };
  async function ends(change) {
    assert.equal((await desk.open()).answer.kind, 'shell_started');
    const reply = await revoked(change);
    assert.equal((await desk.read()).stopped, true, JSON.stringify(change));
    return reply;
  }
  assert.equal(
    (await ends({ action: 'folder_change', path: site, writable: false })).settings.folders[0].writable,
    false
  );
  assert.match((await send({ action: 'folder_change', path: site, writable: true })).error, /无法保存设置/u);
  assert.equal((await send({ action: 'status' })).settings.folders[0].writable, false);
  assert.deepEqual((await ends({ action: 'folder_remove', path: site })).settings.folders, []);
  assert.equal((await revoked({ action: 'webdav_change', enabled: false })).webdav.enabled, false);
  assert.equal((await mounted(service.webdav)).status, 403);
  assert.equal((await ends({ action: 'terminal_change', enabled: false })).terminal.enabled, false);
  assert.deepEqual((await desk.open()).answer, { kind: 'shell_error', reason: 'disabled' });
  assert.match((await send({ action: 'terminal_change', enabled: true })).error, /无法保存设置/u);
  assert.equal((await send({ action: 'status' })).terminal.enabled, false);
  const { code } = await revoked({ action: 'replace_code' });
  assert.notEqual(code, service.code);
  await desk.closed;

  /* 能写了以后，下一次保存把前面没记住的一起写下来。 */
  await rm(file, { recursive: true });
  const kept = await send({ action: 'language', language: 'en' });
  assert.deepEqual([kept.error, kept.unsaved], [undefined, undefined]);
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual([saved.code, saved.terminal, saved.webdav, saved.folders], [code, false, false, []]);
  await close();
});

test('服务没有启动时设置写不下来，就是没有改，不说已经生效', { timeout: 30000 }, async t => {
  const { env, cli, state } = await fixture(t);
  await mkdir(env.HOME);
  const path = await shellHelper(t);
  const { send, close } = await sidecar(t, join(cli, '../native.mjs'), { ...env, MICA_SHELL_PATH: path });
  await send({ action: 'terminal_change', enabled: true });
  const file = join(state, 'mica.json');
  await rm(file);
  await mkdir(file);
  const reply = await send({ action: 'terminal_change', enabled: false });
  assert.match(reply.error, /无法保存设置/u);
  assert.equal(reply.settings, undefined);
  assert.equal((await send({ action: 'settings' })).terminal.enabled, true);
  await close();
});

test('里层只读的文件夹现在用不了，终端里也不会变成外层的可读写', { timeout: 30000 }, async t => {
  const { env, cli, state } = await fixture(t);
  const { request } = await mica(t);
  const code = join(await realpath(state), 'code');
  const vendor = join(code, 'vendor');
  await mkdir(vendor, { recursive: true });
  await mkdir(env.HOME);
  const path = await shellHelper(t);
  const { send, close } = await sidecar(t, join(cli, '../native.mjs'), { ...env, MICA_SHELL_PATH: path });
  await send({ action: 'folder_add', paths: [code, vendor] });
  await send({ action: 'folder_change', path: code, writable: true });
  await send({ action: 'terminal_change', enabled: true });
  const service = await send({ action: 'start', port: 0 });
  await rename(vendor, join(code, 'VENDOR'));
  const { settings } = await send({ action: 'folder_check' });
  assert.deepEqual(
    settings.folders.map(({ state }) => state),
    ['ready', 'missing']
  );
  const desk = await terminal(t, request, service);
  const { args } = (await desk.open()).launched;
  assert.ok(args.includes(`F1=${vendor}`), '仍然在规则里');
  assert.ok(args.some(value => value.includes('(deny file-write* (subpath (param "F1")))')));
  await close();
});

test('里层只读的文件夹经外层也改不了，它暂时不在原处时也一样', { timeout: 20000 }, async t => {
  const { launch, request, state } = await mica(t);
  const code = join(await realpath(state), 'code');
  const vendor = join(code, 'vendor');
  await mkdir(vendor, { recursive: true });
  const { send, close } = await launch();
  await send({ action: 'folder_add', paths: [code, vendor] });
  await send({ action: 'folder_change', path: code, writable: true });
  const { call, shares } = await client(request, await send({ action: 'start', port: 0 }));
  const [{ id }] = await shares();
  const create = async path => {
    const body = JSON.stringify({ share: id, path });
    const headers = { 'content-type': 'application/json' };
    const response = await call('directories', {}, { method: 'POST', body, headers });
    return (await response.json()).error ?? response.status;
  };
  assert.deepEqual([await create('vendor/new'), await create('beside')], ['read_only', 201]);

  await rename(vendor, join(state, 'away'));
  const { settings } = await send({ action: 'folder_check' });
  assert.equal(settings.folders[1].state, 'missing');
  assert.equal((await shares()).length, 1);
  assert.deepEqual([await create('vendor'), await create('other')], ['read_only', 201]);
  await send({ action: 'folder_remove', path: vendor });
  assert.equal(await create('vendor'), 201, '移除以后，那里就只按外层的权限');
  await close();
});

test('没有随附终端程序的版本不提供远程终端', { timeout: 15000 }, async t => {
  const { launch, request } = await mica(t);
  const { send, close } = await launch();
  const service = await send({ action: 'start', port: 0 });
  assert.equal(service.terminal, undefined);
  assert.ok((await send({ action: 'terminal_change', enabled: true })).error);
  const desk = await terminal(t, request, service);
  assert.equal(desk.ready.hostShell, undefined);
  assert.deepEqual((await desk.open()).answer, { kind: 'shell_error', reason: 'disabled' });
  await close();
});

/** macOS 挂载程序那样的请求：不带网页来源，用名称和密码登录。 */
async function mounted({ address, user, password }, path = '', method = 'PROPFIND') {
  const { hostname, port, pathname } = new URL(address);
  const authorization = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
  const req = httpRequest({ hostname, port, path: pathname + path, method, headers: { depth: '1', authorization } });
  const [res] = await once(req.end(), 'response');
  return { status: res.statusCode, text: Buffer.concat(await res.toArray()).toString() };
}

test(
  'WebDAV 默认关闭；开启后用单独的密码访问同一份共享，重新打开不变；换密码、移除共享和关闭当场生效',
  { timeout: 15000 },
  async t => {
    const { launch, request, state, file } = await mica(t);
    const site = join(await realpath(state), 'Site');
    await mkdir(site);
    await writeFile(join(site, 'a.txt'), 'shared');
    const first = await launch();
    const before = await first.send({ action: 'folder_add', paths: [site] });
    assert.deepEqual([before.webdav.enabled, before.webdav.password], [false, '']);
    const closed = await first.send({ action: 'start', port: 0 });
    const guess = { ...closed.webdav, password: closed.code };
    assert.equal((await mounted(guess)).status, 403);
    assert.ok((await first.send({ action: 'webdav_change', enabled: 'yes' })).error);
    const { webdav, code, endpoint } = await first.send({ action: 'webdav_change', enabled: true });
    assert.equal(webdav.address, `${endpoint}/Mica/`);
    assert.match(webdav.password, FIXED);
    assert.notEqual(webdav.password, code);
    assert.match((await mounted(webdav)).text, /<D:href>\/Mica\/Site\/<\/D:href>/u);
    assert.equal((await mounted(webdav, 'Site/a.txt', 'GET')).text, 'shared');
    assert.equal((await mounted({ ...webdav, password: code })).status, 401);
    assert.equal((await request(closed, '/pair', webdav.password)).status, 401);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    await first.close();

    /* 没有启动服务时也能看、能换；配对码不受影响。 */
    const { send, close } = await launch();
    const saved = await send({ action: 'settings' });
    assert.deepEqual([saved.webdav.enabled, saved.webdav.password], [true, webdav.password]);
    const next = (await send({ action: 'webdav_change', replace: true })).webdav;
    assert.notEqual(next.password, webdav.password);
    const started = await send({ action: 'start', port: 0 });
    assert.equal(started.code, code);
    const { token } = await (await request(started, '/pair', code)).json();
    const old = { ...started.webdav, password: webdav.password };
    assert.equal((await mounted(old)).status, 401);
    assert.equal((await mounted(started.webdav)).status, 207);
    await send({ action: 'replace_code' });
    assert.equal((await request(started, '/session', token)).status, 401);
    assert.equal((await mounted(started.webdav)).status, 207, '换配对码不影响挂载');
    await send({ action: 'folder_remove', path: site });
    assert.equal((await mounted(started.webdav, 'Site/a.txt', 'GET')).status, 404);
    const off = await send({ action: 'webdav_change', enabled: false });
    assert.equal(off.webdav.password, next.password, '关掉再开，密码不变');
    assert.equal((await mounted(started.webdav)).status, 403);
    await close();
  }
);

test(
  '不能共享的位置说明原因；读不到的不给桌面，恢复后自己可用；换成别处的链接不跟过去',
  { timeout: 20000 },
  async t => {
    const { launch, request, state } = await mica(t);
    const root = await realpath(state);
    const [closed, moved, app] = ['closed', 'moved', 'Tool.app'].map(name => join(root, name));
    const mail = join(root, 'home/Library/Mail');
    await Promise.all([closed, moved, app, mail].map(path => mkdir(path, { recursive: true })));
    await writeFile(join(root, 'file'), '');
    await chmod(closed, 0);
    t.after(() => chmod(closed, 0o700).catch(() => undefined));
    const { send, close } = await launch();
    const { refused, added } = await send({
      action: 'folder_add',
      paths: ['/', root, '/usr', mail, join(root, 'file'), join(root, 'gone'), app]
    });
    assert.deepEqual(added, []);
    for (const [index, reason] of [
      /整个磁盘/u,
      /个人文件夹/u,
      /系统文件夹/u,
      /资源库/u,
      /不是文件夹/u,
      /找不到/u,
      /远程窗口/u
    ].entries())
      assert.match(refused[index].reason, reason);
    const both = await send({ action: 'folder_add', paths: [closed, moved] });
    assert.deepEqual(both.added, ['closed', 'moved']);
    const states = ({ settings: { folders } }) => folders.map(folder => folder.state);
    assert.deepEqual(states(both), ['permission', 'ready']);
    const service = await send({ action: 'start', port: 0 });
    const { shares } = await client(request, service);
    assert.deepEqual(
      (await shares()).map(({ name }) => name),
      ['moved']
    );
    await chmod(closed, 0o700);
    assert.deepEqual(states(await send({ action: 'folder_check' })), ['ready', 'ready']);
    assert.deepEqual(
      (await shares()).map(({ name }) => name),
      ['closed', 'moved']
    );
    assert.match((await send({ action: 'folder_change', path: moved, name: 'CLOSED' })).error, /同名/u);
    await rename(moved, join(root, 'elsewhere'));
    await symlink(join(root, 'elsewhere'), moved);
    assert.deepEqual(states(await send({ action: 'folder_check' })), ['ready', 'missing']);
    assert.deepEqual(
      (await shares()).map(({ name }) => name),
      ['closed']
    );
    await close();
  }
);

test('Claude 编码暂停：绕过界面也用不了；旧的编码配置原样留着', { timeout: 15000 }, async t => {
  const { launch, request, file } = await mica(t);
  const old = { code: 'fixture-stored-code', auth: 'api', baseUrl: 'https://models.example', projectsRoot: '/tmp' };
  await writeFile(file, JSON.stringify(old));
  const { send, close } = await launch();
  for (const action of ['auth', 'models', 'test_model', 'model_result'])
    assert.ok((await send({ ...settings, action, model: 'a' })).error, action);
  const service = await send({ ...settings, projectsRoot: '/tmp' });
  assert.deepEqual([service.coding, service.auth], [false, 'off']);
  const { token } = await (await request(service, '/pair', service.code)).json();
  const socket = new WebSocket(`${service.endpoint.replace(/^http/u, 'ws')}/chat`, { origin: settings.origin });
  t.after(() => socket.terminate());
  await once(socket, 'open');
  socket.send(JSON.stringify({ kind: 'auth', token }));
  const next = async () => JSON.parse((await once(socket, 'message'))[0]);
  const ready = await next();
  assert.equal(ready.folders, true);
  assert.ok(!ready.models && !ready.projects && !ready.overlay, JSON.stringify(ready));
  socket.send(JSON.stringify({ kind: 'chat', requestId: 'a', text: 'hello' }));
  const answer = once(socket, 'message').then(([data]) => JSON.parse(data).kind);
  const closed = once(socket, 'close').then(() => 'closed');
  assert.match(await Promise.race([answer, closed]), /error|closed/u);
  await send({ action: 'replace_code' });
  const kept = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual([kept.auth, kept.baseUrl, kept.projectsRoot], [old.auth, old.baseUrl, old.projectsRoot]);
  await close();
});

test('本机启动拒绝不安全的来源、模型地址、空凭据、非法端口和目录，不回显输入', { timeout: 15000 }, async t => {
  const { send, close } = await setup(t);
  for (const change of [
    { origin: 'http://elsewhere.example' },
    { origin: 'https://desktop.aiao.io/path' },
    { baseUrl: 'http://elsewhere.example' },
    { apiKey: ' ' },
    { auth: 'unknown' },
    { auth: 'local' },
    { port: 70000 },
    { projectsRoot: 'relative' },
    { projectsRoot: '/nonexistent/fixture-secret' },
    { action: 'other' }
  ])
    assert.ok((await send({ ...settings, ...change })).error);
  assert.ok((await send({ ...settings, origin: 'http://127.0.0.1:4411', baseUrl: 'http://localhost:3000' })).code);
  assert.ok((await send(settings)).error);
  await close();
});

test('认证探测只返回分类；本机模式启动前复查 Console，不接受自定义地址或订阅登录', { timeout: 15000 }, async t => {
  const { env, cli } = await fixture(t, { coding: true });
  const bin = join(env.HOME, 'runtime');
  await mkdir(bin, { recursive: true });
  const probe = (profile, regular = profile) =>
    writeFile(
      join(bin, 'claude'),
      `#!/bin/sh
if [ -n "$ANTHROPIC_API_KEY$ANTHROPIC_AUTH_TOKEN$ANTHROPIC_BASE_URL" ]; then exit 2; fi
if [ -n "$CLAUDE_CONFIG_DIR" ]; then
  [ "$ANTHROPIC_CONFIG_DIR" = "${env.HOME}/.config/anthropic" ] && [ "$HOME" != "${env.HOME}" ] || exit 2
  method=${profile}
else
  method=${regular}
fi
if [ "$method" = invalid ]; then echo fixture-secret; exit 1; fi
if [ "$method" = none ]; then echo '{"loggedIn":false}'; exit 1; fi
echo '{"loggedIn":true,"authMethod":"'"$method"'","apiProvider":"firstParty","email":"fixture-secret"}'
`,
      { mode: 0o755 }
    );
  const { send, close } = await sidecar(t, join(cli, '../native.mjs'), {
    ...env,
    MICA_CLAUDE_PATH: join(bin, 'claude'),
    ANTHROPIC_API_KEY: 'fixture-secret'
  });
  const detect = () => send({ action: 'auth' });
  const local = { ...settings, auth: 'local', apiKey: '' };
  assert.deepEqual(await detect(), { login: 'unknown' });
  await probe('invalid');
  assert.deepEqual(await detect(), { login: 'unknown' });
  await probe('none');
  assert.deepEqual(await detect(), { login: 'none' });
  await probe('none', 'claude.ai');
  assert.deepEqual(await detect(), { login: 'unsupported' });
  await probe('oauth_token');
  assert.deepEqual(await detect(), { login: 'console' });
  assert.ok((await send({ ...local, baseUrl: 'https://other.example' })).error);
  await probe('none');
  assert.ok((await send(local)).error);
  await probe('oauth_token');
  const result = await send(local);
  assert.equal(result.auth, 'local');
  assert.ok(result.code);
  await close();
});

test('远程窗口只能经父子管道开启；缺授权时说明，关闭和换码即时生效', { timeout: 15000 }, async t => {
  const { launch } = await mica(t);
  const denied = await launch('denied');
  const off = { enabled: false, reason: 'off', viewer: null };
  assert.deepEqual((await denied.send(settings)).screen, off);
  await denied.send({ action: 'app_add', ids: [TextEdit.id] });
  assert.equal((await denied.send({ action: 'screen_check' })).permitted, false);
  assert.match((await denied.send({ action: 'screen_on', control: false })).error, /屏幕录制/u);
  assert.deepEqual(await denied.send({ action: 'screen_permission' }), {});
  assert.deepEqual((await denied.send({ action: 'status' })).screen, off);
  await denied.close();

  const { send, close } = await launch();
  await send(settings);
  assert.deepEqual(await send({ action: 'screen_check' }), { permitted: true, controllable: true });
  assert.ok((await send({ action: 'screen_on', control: 'yes' })).error);
  const { screen } = await send({ action: 'screen_on', control: false });
  assert.deepEqual(screen, { enabled: true, mode: 'view', viewer: null });
  const stopped = { enabled: false, reason: 'stopped', viewer: null };
  assert.deepEqual((await send({ action: 'screen_off' })).screen, stopped);
  await send({ action: 'screen_on', control: false });
  assert.deepEqual((await send({ action: 'replace_code' })).screen, stopped);
  await close();
});

test('可操作要有辅助功能授权；缺授权时说明，不悄悄降成只看', { timeout: 15000 }, async t => {
  const { launch } = await mica(t);
  const { send, close } = await launch('view');
  await send(settings);
  await send({ action: 'app_add', ids: [TextEdit.id] });
  assert.deepEqual(await send({ action: 'screen_check' }), { permitted: true, controllable: false });
  assert.match((await send({ action: 'screen_on', control: true })).error, /辅助功能/u);
  assert.equal((await send({ action: 'status' })).screen.enabled, false);
  assert.deepEqual(await send({ action: 'screen_permission', input: true }), {});
  assert.equal((await send({ action: 'screen_on', control: false })).screen.mode, 'view');
  await close();
});

test('先看过应用清单、后给授权时，不用重启 Mica 就能开启并列出窗口', { timeout: 15000 }, async t => {
  const { env, cli } = await fixture(t);
  const { path, granted } = await screenHelper(t, 'later');
  const { send, close } = await sidecar(t, join(cli, '../native.mjs'), { ...env, MICA_SCREEN_PATH: path });
  const { endpoint, code } = await send(settings);
  const { origin } = settings;
  assert.equal((await send({ action: 'app_add', ids: [TextEdit.id] })).settings.apps.length, 1);
  assert.equal((await send({ action: 'screen_check' })).permitted, false);
  const request = { action: 'screen_on', control: false };
  assert.match((await send(request)).error, /屏幕录制/u);
  await writeFile(granted, '');
  assert.equal((await send(request)).screen.enabled, true);
  const { token } = await (
    await fetch(`${endpoint}/pair`, { method: 'POST', headers: { origin, Authorization: `Bearer ${code}` } })
  ).json();
  const socket = new WebSocket(`${endpoint.replace(/^http/u, 'ws')}/chat`, { origin });
  t.after(() => socket.terminate());
  await once(socket, 'open');
  socket.send(JSON.stringify({ kind: 'auth', token }));
  assert.equal(JSON.parse((await once(socket, 'message'))[0]).kind, 'ready');
  socket.send(JSON.stringify({ kind: 'screen_windows', requestId: 'a' }));
  assert.equal(JSON.parse((await once(socket, 'message'))[0]).windows?.length, 1);
  await close();
});
