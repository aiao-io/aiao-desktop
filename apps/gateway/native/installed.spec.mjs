import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { on, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import WebSocket from 'ws';
import { sidecar } from '../test/sidecar.mjs';
import { consoleFixture } from '../test/support/console-profile.mjs';
import { modelFixture, textReply } from '../test/support/model-fixture.mjs';
import { installer, output } from './release.mjs';

const origin = 'https://desktop.aiao.io';

test('只读挂载当前架构 DMG，用包内 Node 和真实 Agent SDK 完成本机替身对话', { timeout: 60000 }, async t => {
  const { cwd, env, authHeaders } = await modelFixture(t, textReply);
  const mount = await mkdtemp(join(tmpdir(), 'aiao-gateway-dmg-'));
  execFileSync('hdiutil', [
    'attach',
    '-readonly',
    '-nobrowse',
    '-mountpoint',
    mount,
    join(output, installer(process.arch))
  ]);
  try {
    const app = join(mount, 'Aiao Gateway.app');
    execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
    const runtime = join(app, 'Contents/Resources/runtime');
    await consoleFixture(cwd);
    await run(t, runtime, cwd, { auth: 'local', apiKey: '', baseUrl: '' });
    assert.equal(authHeaders.length, 0);
    await run(t, runtime, cwd, { auth: 'api', apiKey: env.ANTHROPIC_API_KEY, baseUrl: env.ANTHROPIC_BASE_URL });
    assert.deepEqual(authHeaders[0], { 'x-api-key': env.ANTHROPIC_API_KEY, authorization: undefined });
  } finally {
    execFileSync('hdiutil', ['detach', mount]);
    await rm(mount, { force: true, recursive: true });
  }
});

async function run(t, runtime, home, credentials) {
  const service = await sidecar(
    t,
    join(runtime, 'native.mjs'),
    { HOME: home, PATH: '/usr/bin:/bin' },
    join(runtime, 'node')
  );
  try {
    assert.deepEqual(await service.send({ action: 'auth' }), { login: 'console' });
    const { endpoint, code, auth } = await service.send({
      action: 'start',
      origin,
      port: 0,
      projectsRoot: '',
      ...credentials
    });
    assert.equal(auth, credentials.auth);
    const pair = await fetch(`${endpoint}/pair`, {
      method: 'POST',
      headers: { origin, Authorization: `Bearer ${code}` }
    });
    assert.equal(pair.status, 200);
    const { token } = await pair.json();
    await chat(endpoint, token, auth);
  } finally {
    await service.close();
  }
}

async function chat(endpoint, token, auth) {
  const socket = new WebSocket(endpoint.replace('http:', 'ws:') + '/chat', { origin });
  try {
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
    const frames = on(socket, 'message', { signal: AbortSignal.timeout(30000), close: ['close'] });
    socket.send(JSON.stringify({ kind: 'auth', token }));
    for await (const [bytes] of frames) {
      const frame = JSON.parse(bytes);
      if (frame.kind === 'ready') socket.send(JSON.stringify({ kind: 'settings', refreshModels: true }));
      if (frame.kind === 'settings_changed' && frame.modelCatalog !== 'loading') {
        assert.equal(frame.modelCatalog, 'ready');
        assert.ok(frame.models.includes(frame.model));
        if (auth === 'local') return;
        socket.send(JSON.stringify({ kind: 'prompt', text: 'hello' }));
      }
      if (frame.kind === 'complete') return assert.equal(frame.text, '桌面');
      if (['error', 'failed'].includes(frame.kind)) assert.fail(frame.reason);
    }
    assert.fail('连接提前关闭');
  } finally {
    socket.terminate();
  }
}
