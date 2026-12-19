import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fixture } from './artifact.mjs';
import { sidecar } from './sidecar.mjs';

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
  assert.deepEqual(await send({ action: 'status' }), { endpoint, auth: 'api', expiresAt: null, paired: true });
  assert.equal((await request('/session', token)).status, 200);
  const replacement = await send({ action: 'issue' });
  assert.notEqual(replacement.code, code);
  assert.deepEqual(await send({ action: 'revoke' }), { endpoint, auth: 'api', expiresAt: null, paired: false });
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
  const bin = join(cli, '../node_modules/@anthropic-ai', `claude-agent-sdk-darwin-${process.arch}`);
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
  const { send, close } = await sidecar(t, join(cli, '../native.mjs'), { ...env, ANTHROPIC_API_KEY: 'fixture-secret' });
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
