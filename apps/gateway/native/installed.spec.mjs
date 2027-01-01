import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { on, once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import WebSocket from 'ws';
import { sidecar } from '../test/sidecar.mjs';
import { consoleFixture } from '../test/support/console-profile.mjs';
import { modelFixture, textReply } from '../test/support/model-fixture.mjs';
import { installer, output } from './release.mjs';

const origin = 'https://desktop.aiao.io';

test(
  '只读挂载轻量 DMG，校验外部运行环境、本机复用和缓存，共享一个文件夹；带编码的包再跑真实 SDK 替身对话',
  { timeout: process.env.MICA_CHECK_DOWNLOADS === '1' ? 3800000 : 120000 },
  async t => {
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
      const app = join(mount, 'Mica.app');
      execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
      const scheme = execFileSync(
        'plutil',
        ['-extract', 'CFBundleURLTypes.0.CFBundleURLSchemes.0', 'raw', join(app, 'Contents/Info.plist')],
        { encoding: 'utf8' }
      );
      assert.equal(scheme.trim(), 'aiao-mica');
      /* 远程窗口的采集程序随包安装；退出码 0 是已有屏幕录制授权，1 是没有，其余都说明它跑不起来。 */
      assert.ok([0, 1].includes(spawnSync(join(app, 'Contents/MacOS/mica-screen'), ['check']).status));
      /* 远程终端的程序同样随包安装；不带参数时它只报告用法错误，退出码 64。 */
      assert.equal(spawnSync(join(app, 'Contents/MacOS/mica-shell')).status, 64);
      const runtime = join(app, 'Contents/Resources/runtime');
      assert.ok(!existsSync(join(runtime, 'node')));
      assert.ok(!existsSync(join(runtime, 'node_modules/@anthropic-ai', `claude-agent-sdk-darwin-${process.arch}`)));
      const cache = join(cwd, 'Mica Runtime');
      execFileSync(
        'cargo',
        [
          'test',
          '--release',
          '--locked',
          '--manifest-path',
          'src-tauri/Cargo.toml',
          'mounted_runtime',
          '--',
          '--ignored'
        ],
        {
          env: {
            ...process.env,
            MICA_TEST_RESOURCES: runtime,
            MICA_TEST_CACHE: cache,
            MICA_TEST_ARCHIVES: join(output, 'cache')
          },
          stdio: 'inherit'
        }
      );
      const manifest = JSON.parse(await readFile(join(runtime, 'runtime.json'), 'utf8'));
      const tools = {
        node: join(cache, manifest.node.executable, 'node'),
        claude: join(cache, manifest.claude.executable, 'claude')
      };
      await share(t, runtime, tools, cwd);
      /* 默认的包不带 Claude 编码（ADESK-US-226）；`AIAO_CODING=1` 打的包才有下面这些。 */
      const { CODING } = await import(pathToFileURL(join(runtime, 'features.mjs')).href);
      if (!CODING) return;
      await consoleFixture(cwd);
      await run(t, runtime, tools, cwd, { auth: 'local', apiKey: '', baseUrl: '' });
      assert.equal(authHeaders.length, 0);
      await run(t, runtime, tools, cwd, {
        auth: 'api',
        apiKey: env.ANTHROPIC_API_KEY,
        baseUrl: env.ANTHROPIC_BASE_URL
      });
      assert.deepEqual(authHeaders[0], { 'x-api-key': env.ANTHROPIC_API_KEY, authorization: undefined });
    } finally {
      execFileSync('hdiutil', ['detach', mount]);
      await rm(mount, { force: true, recursive: true });
    }
  }
);

/** 用包内的程序共享一个文件夹，凭配对码读到里面的文件。 */
async function share(t, runtime, tools, home) {
  const folder = join(await realpath(home), 'Shared');
  await mkdir(folder);
  await writeFile(join(folder, 'notes.txt'), 'shared');
  const env = { HOME: home, PATH: '/usr/bin:/bin' };
  const service = await sidecar(t, join(runtime, 'native.mjs'), env, tools.node);
  try {
    assert.deepEqual((await service.send({ action: 'folder_add', paths: [folder] })).added, ['Shared']);
    const { endpoint, code } = await service.send({ action: 'start', origin, port: 0, coding: false });
    const authorized = token => ({ headers: { origin, Authorization: `Bearer ${token}` } });
    const { token } = await (await fetch(`${endpoint}/pair`, { method: 'POST', ...authorized(code) })).json();
    const { shares } = await (await fetch(`${endpoint}/files/v1/shares`, authorized(token))).json();
    assert.deepEqual(
      shares.map(({ name, writable }) => [name, writable]),
      [['Shared', false]]
    );
    const query = new URLSearchParams({ share: shares[0].id, path: 'notes.txt' });
    const content = await fetch(`${endpoint}/files/v1/content?${query}`, authorized(token));
    assert.equal(await content.text(), 'shared');
  } finally {
    await service.close();
  }
}

async function run(t, runtime, tools, home, credentials) {
  const service = await sidecar(
    t,
    join(runtime, 'native.mjs'),
    { HOME: home, PATH: '/usr/bin:/bin', MICA_CLAUDE_PATH: tools.claude },
    tools.node
  );
  try {
    assert.deepEqual(await service.send({ action: 'auth' }), { login: 'console' });
    const { models } = await service.send({ action: 'models', ...credentials });
    assert.ok(models.length > 0);
    if (credentials.auth === 'api') {
      const result = await service.send({ action: 'test_model', ...credentials, model: models[0] });
      assert.deepEqual(result, { tested: true });
    }
    const { endpoint, code, auth } = await service.send({
      action: 'start',
      origin,
      port: 0,
      projectsRoot: credentials.auth === 'local' ? home : '',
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
