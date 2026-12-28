import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { fixture } from './artifact.mjs';
import { sidecar } from './sidecar.mjs';
import { modelFixture, textReply } from './support/model-fixture.mjs';
import { screenHelper } from './support/screen-helper.mjs';

const settings = {
  action: 'start',
  auth: 'api',
  origin: 'https://desktop.aiao.io',
  port: 0,
  apiKey: 'fixture-secret',
  baseUrl: '',
  projectsRoot: ''
};

async function setup(t) {
  const { env, cli } = await fixture(t);
  return sidecar(t, join(cli, '../native.mjs'), env);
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
  assert.ok((await send({ action: 'issue' })).error);
  await close();
});

test('运行中用已启动的凭据异步检查，不阻塞撤销配对，也不接受替换地址', { timeout: 10000 }, async t => {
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
  assert.equal((await send({ action: 'revoke' })).expiresAt, null);
  response.end(JSON.stringify({ data: [{ id: 'test' }] }));
  let result;
  do {
    await delay(10);
    result = await send({ action: 'model_result' });
  } while (result.pending);
  assert.deepEqual(result, { models: ['test'] });
  assert.equal((await send({ action: 'status' })).endpoint, endpoint);
  assert.notEqual((await send({ action: 'issue' })).code, code);
  assert.equal(requests.length, 0);
  await close();
});

test('原生管理仅走父子管道；配对一次、撤销以及父进程退出均即时生效', { timeout: 15000 }, async t => {
  const { send, close } = await setup(t);
  const { endpoint, code, paired, expiresAt } = await send(settings);
  assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+$/u);
  assert.match(code, /^[\w-]{43}$/u);
  assert.equal(paired, false);
  assert.ok(expiresAt > Date.now());
  const request = (path, token, Origin = settings.origin) =>
    fetch(endpoint + path, {
      method: path === '/pair' ? 'POST' : 'GET',
      headers: { Origin, Authorization: `Bearer ${token}` }
    });
  assert.equal((await request('/api/status', code)).status, 404);
  assert.equal((await request('/pair', code, 'https://elsewhere.example')).status, 403);
  const { token } = await (await request('/pair', code)).json();
  assert.equal((await request('/pair', code)).status, 401);
  const active = { endpoint, origin: settings.origin, auth: 'api', expiresAt: null };
  assert.deepEqual(await send({ action: 'status' }), { ...active, paired: true });
  assert.equal((await request('/session', token)).status, 200);
  const replacement = await send({ action: 'issue' });
  assert.notEqual(replacement.code, code);
  assert.deepEqual(await send({ action: 'revoke' }), { ...active, paired: false });
  assert.equal((await request('/pair', replacement.code)).status, 401);
  assert.equal((await request('/session', token)).status, 401);
  await close();
  await assert.rejects(request('/session', token));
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
  const { env, cli } = await fixture(t);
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

test('远程窗口只能经父子管道开启；缺授权时说明，应用清单不含终端，关闭即时生效', { timeout: 15000 }, async t => {
  const { env, cli } = await fixture(t);
  const launch = async mode => {
    const { path } = await screenHelper(t, mode);
    return sidecar(t, join(cli, '../native.mjs'), { ...env, MICA_SCREEN_PATH: path });
  };
  const denied = await launch('denied');
  assert.ok((await denied.send({ action: 'screen_apps' })).error);
  assert.deepEqual((await denied.send(settings)).screen, { enabled: false, reason: 'off', apps: [], viewer: null });
  assert.equal((await denied.send({ action: 'screen_apps' })).permitted, false);
  assert.match((await denied.send({ action: 'screen_on', hours: 1, apps: ['com.apple.TextEdit'] })).error, /屏幕录制/u);
  assert.deepEqual(await denied.send({ action: 'screen_permission' }), {});
  assert.equal((await denied.send({ action: 'status' })).screen.enabled, false);
  await denied.close();

  const { send, close } = await launch();
  await send(settings);
  assert.deepEqual(await send({ action: 'screen_apps' }), {
    apps: [{ id: 'com.apple.TextEdit', name: 'TextEdit' }],
    permitted: true
  });
  assert.ok((await send({ action: 'screen_on', hours: 3, apps: ['com.apple.TextEdit'] })).error);
  assert.ok((await send({ action: 'screen_on', hours: 1, apps: ['com.apple.Terminal'] })).error);
  const { screen } = await send({ action: 'screen_on', hours: 8, apps: ['com.apple.TextEdit'] });
  assert.equal(screen.enabled, true);
  assert.deepEqual(screen.apps, ['TextEdit']);
  assert.ok(Math.abs(screen.expiresAt - Date.now() - 8 * 3_600_000) < 5000);
  assert.deepEqual((await send({ action: 'screen_off' })).screen, {
    enabled: false,
    reason: 'stopped',
    apps: [],
    viewer: null
  });
  await send({ action: 'screen_on', hours: 1, apps: ['com.apple.TextEdit'] });
  const revoked = await send({ action: 'revoke' });
  assert.equal(revoked.paired, false);
  assert.deepEqual(revoked.screen, { enabled: false, reason: 'stopped', apps: [], viewer: null });
  await close();
});

test('先看过应用清单、后给授权时，不用重启 Mica 就能开启并列出窗口', { timeout: 15000 }, async t => {
  const { env, cli } = await fixture(t);
  const { path, granted } = await screenHelper(t, 'later');
  const { send, close } = await sidecar(t, join(cli, '../native.mjs'), { ...env, MICA_SCREEN_PATH: path });
  const { endpoint, origin, code } = await send(settings);
  assert.equal((await send({ action: 'screen_apps' })).permitted, false);
  const request = { action: 'screen_on', hours: 1, apps: ['com.apple.TextEdit'] };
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
