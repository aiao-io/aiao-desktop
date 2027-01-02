import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { modelFixture, textReply } from '../../test/support/model-fixture.mjs';
import { fakeScreenHost } from '../../test/support/screen-host.mjs';
import { startLoopback } from './loopback.mjs';
import { createScreenShare } from './screen-share.mjs';

const origin = 'http://127.0.0.1:4411';
const click = { kind: 'screen_input', type: 'pointer', action: 'down', button: 0, frame: 1, x: 10.5, y: 20 };

async function open(t, gateway, path, from = origin) {
  const socket = new WebSocket(gateway.url.replace(/^http/u, 'ws') + path, { origin: from });
  t.after(() => socket.terminate());
  const events = on(socket, 'message', { signal: AbortSignal.timeout(20_000), close: ['close'] });
  t.after(() => events.return());
  await once(socket, 'open', { signal: AbortSignal.timeout(3000) });
  const closed = once(socket, 'close');
  return {
    socket,
    closed,
    send: frame => socket.send(JSON.stringify(frame)),
    async read() {
      const { value, done } = await events.next();
      if (done) return undefined;
      return value[1] ? value[0] : JSON.parse(value[0]);
    }
  };
}

/** 等服务端处理完刚发出的帧；1 秒内不成立就失败。 */
async function until(ready) {
  const deadline = Date.now() + 1000;
  while (!ready() && Date.now() < deadline) await delay(5);
  assert.ok(ready());
}

async function pair(gateway, from = origin) {
  const response = await fetch(gateway.url + '/pair', {
    method: 'POST',
    headers: { origin: from, Authorization: `Bearer ${gateway.issue()}` }
  });
  return (await response.json()).token;
}

async function fixture(
  t,
  { enabled = true, control = false, config = { cwd: '.', env: {} }, from = origin, allowed = origin } = {}
) {
  const host = fakeScreenHost();
  const share = createScreenShare(host);
  const gateway = await startLoopback(allowed, { ...config, screen: share });
  let closing;
  const stop = () => (closing ??= gateway.close());
  t.after(stop);
  if (enabled) await share.enable({ apps: ['com.apple.TextEdit'], control });
  const token = await pair(gateway, from);
  const chat = await open(t, gateway, '/chat', from);
  chat.send({ kind: 'auth', token });
  const ready = await chat.read();
  let request = 0;
  const ask = async frame => {
    chat.send({ ...frame, requestId: `r${++request}` });
    const reply = await chat.read();
    assert.equal(reply.requestId, `r${request}`);
    return reply;
  };
  /** 换票据并接入画面通道，返回画面连接与替身采集。 */
  const view = async (window = 11, shapes = undefined) => {
    const { token } = await ask({ kind: 'screen_open', window });
    const screen = await open(t, gateway, '/screen', from);
    screen.send({ kind: 'auth_screen', token, shapes });
    assert.deepEqual(await screen.read(), { kind: 'screen_started', mode: control ? 'control' : 'view' });
    return { screen, token, capture: host.captures.at(-1) };
  };
  return { host, share, gateway, stop, chat, ready, ask, view };
}

test('支持远程窗口的网关只声明能力；没开启时说明原因，桌面没有开启它的办法', async t => {
  const { ready, chat, ask, share } = await fixture(t, { enabled: false });
  assert.equal(ready.screen, true);
  chat.send({ kind: 'screen_watch' });
  assert.deepEqual(await chat.read(), { kind: 'screen_state', enabled: false, reason: 'off' });
  assert.deepEqual(await ask({ kind: 'screen_windows' }), {
    kind: 'screen_error',
    requestId: 'r1',
    error: 'off'
  });
  assert.equal((await ask({ kind: 'screen_enable', apps: ['com.apple.TextEdit'] })).error, 'invalid');
  assert.equal(share.state().enabled, false);
  await share.enable({ apps: ['com.apple.TextEdit'] });
  const state = await chat.read();
  assert.equal(state.kind, 'screen_state');
  assert.equal(state.enabled, true);
  assert.equal(state.mode, 'view');
});

test('Mac 安装版能配对、换票据并收到画面，不用改「允许配对的桌面」（ADESK-US-231）', async t => {
  for (const allowed of ['https://desktop.aiao.io', null]) {
    const from = 'tauri://localhost';
    const { gateway, share, view } = await fixture(t, { from, allowed });
    const { screen, capture } = await view();
    assert.deepEqual(share.viewer(), { origin: from, app: 'TextEdit' });
    capture.frame(Buffer.from([7]));
    assert.equal((await screen.read()).subarray(20)[0], 7);
    await assert.rejects(open(t, gateway, '/screen', 'tauri://remote'));
  }
});

test('没有采集端的网关不声明能力，也不接受画面连接', async t => {
  const gateway = await startLoopback(origin, { cwd: '.', env: {} });
  t.after(() => gateway.close());
  const chat = await open(t, gateway, '/chat');
  chat.send({ kind: 'auth', token: await pair(gateway) });
  assert.equal((await chat.read()).screen, undefined);
  chat.send({ kind: 'screen_windows', requestId: 'a' });
  assert.deepEqual(await chat.read(), { kind: 'screen_error', requestId: 'a', error: 'unsupported' });
  await assert.rejects(open(t, gateway, '/screen'));
});

test('列表只有所选应用的窗口；直接请求其他窗口被拒绝，不返回标题', async t => {
  const { ask, host } = await fixture(t);
  const { windows } = await ask({ kind: 'screen_windows' });
  assert.deepEqual(windows, [
    { id: 11, app: 'TextEdit', bundleId: 'com.apple.TextEdit', title: 'Notes.txt', width: 600, height: 400 },
    { id: 12, app: 'TextEdit', bundleId: 'com.apple.TextEdit', title: 'Plan.txt', width: 500, height: 300 }
  ]);
  for (const window of [21, 999, '11', null]) {
    const refused = await ask({ kind: 'screen_open', window });
    assert.deepEqual(refused, { kind: 'screen_error', requestId: refused.requestId, error: 'refused' });
  }
  const wrongApp = await ask({ kind: 'screen_open', window: 11, bundleId: 'com.tencent.xinWeChat' });
  assert.deepEqual(wrongApp, { kind: 'screen_error', requestId: wrongApp.requestId, error: 'refused' });
  assert.equal(host.captures.length, 0);
});

test('画面带序号与取得时刻；浏览器确认后才归还额度，重复和超前的确认不算', async t => {
  const { view, share } = await fixture(t);
  const { screen, capture } = await view();
  assert.deepEqual(capture.target, { window: 11, app: 'com.apple.TextEdit', control: false });
  assert.deepEqual(share.viewer(), { origin, app: 'TextEdit' });
  const before = Date.now();
  for (let index = 0; index < 3; index++) capture.frame(Buffer.from([index]));
  for (let index = 0; index < 3; index++) {
    const bytes = await screen.read();
    assert.equal(bytes.readUInt8(0), 1);
    assert.equal(bytes.readUInt8(1), index === 0 ? 1 : 0);
    assert.equal(bytes.readUInt32LE(4), index + 1);
    assert.ok(bytes.readDoubleLE(8) >= before);
    assert.deepEqual([bytes.readUInt16LE(16), bytes.readUInt16LE(18)], [601, 401]);
    assert.deepEqual([...bytes.subarray(20)], [index]);
  }
  screen.send({ kind: 'screen_ack', sequence: 2 });
  screen.send({ kind: 'screen_ack', sequence: 2 });
  await until(() => capture.acked === 2);
  screen.send({ kind: 'screen_refresh' });
  await until(() => capture.refreshed === 1);
  capture.sink.status('offscreen');
  assert.deepEqual(await screen.read(), { kind: 'screen_status', state: 'offscreen' });
  assert.equal(capture.acked, 2);
  screen.send({ kind: 'screen_ack', sequence: 9 });
  assert.equal((await screen.closed)[0], 1008);
});

test('只看时发送任何操作都被拒绝并断开，采集端收不到输入', async t => {
  const { view, share } = await fixture(t);
  const frames = [
    click,
    { kind: 'screen_input', type: 'text', text: 'a' },
    { kind: 'screen_input' },
    { kind: 'auth_screen', token: 'x' },
    'text'
  ];
  for (const frame of frames) {
    const { screen, capture } = await view();
    if (typeof frame === 'string') screen.socket.send(frame);
    else screen.send(frame);
    assert.equal((await screen.closed)[0], 1008);
    await until(() => capture.closed);
    assert.deepEqual(capture.inputs, []);
  }
  assert.equal(share.state().mode, 'view');
});

test('票据只能用一次；没有票据、来源不对、授权已关闭都在第一帧之前拒绝', async t => {
  const { gateway, view, ask, share, host } = await fixture(t);
  const { token } = await view();
  const captures = host.captures.length;
  for (const frame of [
    { kind: 'auth_screen', token },
    { kind: 'auth_screen', token: 'invalid' },
    { kind: 'auth_screen' },
    { kind: 'auth', token }
  ]) {
    const screen = await open(t, gateway, '/screen');
    screen.send(frame);
    assert.equal(await screen.read(), undefined);
    assert.equal((await screen.closed)[0], 1008);
  }
  await assert.rejects(open(t, gateway, '/screen', 'https://elsewhere.example'));
  await assert.rejects(open(t, gateway, '/screen', gateway.url));
  const late = await ask({ kind: 'screen_open', window: 11 });
  share.disable();
  const screen = await open(t, gateway, '/screen');
  screen.send({ kind: 'auth_screen', token: late.token });
  assert.equal((await screen.closed)[0], 1008);
  assert.equal(host.captures.length, captures);
});

test('手动关闭、撤销配对、停止网关立即断开并给出原因，此后不再有画面，授权也不留', async t => {
  for (const [cause, reason] of [
    [({ share }) => share.disable(), 'stopped'],
    [({ gateway }) => gateway.revoke(), 'revoked'],
    [({ stop }) => void stop(), 'shutdown']
  ]) {
    const session = await fixture(t);
    const { screen, capture } = await session.view();
    const started = performance.now();
    cause(session);
    capture.frame();
    assert.deepEqual(await screen.read(), { kind: 'screen_ended', reason });
    assert.equal(await screen.read(), undefined);
    assert.ok(performance.now() - started < 1000);
    assert.equal(capture.closed, true);
    assert.equal(session.share.viewer(), null);
    assert.equal(session.share.state().enabled, false);
  }
});

test('撤销配对后重新配对，远程窗口仍是关闭的；要在被控端重新开启', async t => {
  const { gateway, share } = await fixture(t);
  gateway.revoke();
  const again = await open(t, gateway, '/chat');
  again.send({ kind: 'auth', token: await pair(gateway) });
  assert.equal((await again.read()).kind, 'ready');
  again.send({ kind: 'screen_watch' });
  assert.deepEqual(await again.read(), { kind: 'screen_state', enabled: false, reason: 'stopped' });
  again.send({ kind: 'screen_open', window: 11, requestId: 'x' });
  assert.deepEqual(await again.read(), { kind: 'screen_error', requestId: 'x', error: 'off' });
  assert.deepEqual(share.catalog(), []);
});

test('只是换一台桌面配对时，本人开启的时长不受影响', async t => {
  const { gateway, share } = await fixture(t);
  const again = await open(t, gateway, '/chat');
  again.send({ kind: 'auth', token: await pair(gateway) });
  await again.read();
  assert.equal(share.state().enabled, true);
});

test('停止网关时，桌面在断开之前先收到原因', async t => {
  const { stop, chat } = await fixture(t);
  chat.send({ kind: 'screen_watch' });
  assert.equal((await chat.read()).enabled, true);
  const closing = stop();
  assert.deepEqual(await chat.read(), { kind: 'screen_state', enabled: false, reason: 'shutdown' });
  assert.equal(await chat.read(), undefined);
  await closing;
});

test('配对到期时，画面连接用「配对已到期」结束', async t => {
  /* 配对一小时没有探测就到期：只拦下这个长计时，时刻由测试拨快，其余短计时照常。 */
  let expire;
  let ahead = 0;
  const [timer, clock] = [globalThis.setTimeout, Date.now];
  t.mock.method(Date, 'now', () => clock() + ahead);
  t.mock.method(globalThis, 'setTimeout', (run, ms, ...rest) => {
    if (ms > 60_000) expire = run;
    return timer(run, ms, ...rest);
  });
  const { view, share } = await fixture(t, { enabled: false });
  await share.enable({ apps: ['com.apple.TextEdit'] });
  const { screen } = await view();
  ahead = 3_600_000;
  expire();
  assert.deepEqual(await screen.read(), { kind: 'screen_ended', reason: 'pairing_expired' });
  assert.equal(share.state().enabled, true);
});

test('桌面被另一次配对顶替时，断开的原因写明是被顶替，桌面据此不自动抢回来', async t => {
  const { gateway, chat } = await fixture(t);
  await pair(gateway);
  assert.equal(String((await chat.closed)[1]), 'replaced');
  const revoked = await fixture(t);
  revoked.gateway.revoke();
  assert.equal(String((await revoked.chat.closed)[1]), 'revoked');
});

test('桌面点一个没有窗口的应用时，可操作才替它打开；只看时不行，名单外的也不行', async t => {
  const { ask, host } = await fixture(t, { control: true });
  const launch = bundleId => ask({ kind: 'screen_launch', bundleId });
  assert.equal((await launch('com.apple.TextEdit')).kind, 'screen_launched');
  for (const app of ['com.apple.Safari', 'com.apple.Terminal', null])
    assert.equal((await launch(app)).error, 'refused');
  assert.deepEqual(host.opened, ['com.apple.TextEdit']);
  host.failing = true;
  assert.equal((await launch('com.apple.TextEdit')).error, 'unavailable');
  const viewing = await fixture(t);
  assert.equal((await viewing.ask({ kind: 'screen_launch', bundleId: 'com.apple.TextEdit' })).error, 'refused');
  assert.deepEqual(viewing.host.opened, []);
});

test('大图标按应用单独取，名单外的不给', async t => {
  const { ask, share } = await fixture(t);
  const [listed] = (await ask({ kind: 'screen_catalog' })).apps;
  assert.deepEqual(listed, { id: 'com.apple.TextEdit', name: 'TextEdit', icon: 'com.apple.TextEdit@48' });
  assert.equal((await ask({ kind: 'screen_icon', bundleId: 'com.apple.TextEdit' })).icon, 'com.apple.TextEdit@128');
  assert.equal((await ask({ kind: 'screen_icon', bundleId: 'com.apple.Safari' })).error, 'refused');
  share.disable();
  assert.equal((await ask({ kind: 'screen_icon', bundleId: 'com.apple.TextEdit' })).error, 'off');
});

test('换到票据之后本人把应用拿掉了，画面不会打开', async t => {
  const { ask, share, gateway, host } = await fixture(t);
  const { token } = await ask({ kind: 'screen_open', window: 11 });
  assert.deepEqual(await share.adjust({ apps: ['com.apple.Safari'] }), {});
  const screen = await open(t, gateway, '/screen');
  screen.send({ kind: 'auth_screen', token });
  assert.deepEqual(await screen.read(), { kind: 'screen_ended', reason: 'refused' });
  assert.equal(host.captures.length, 0);
});

test('浏览器不收却反复要求重来时，网关只补一次，不堆积画面', async t => {
  const { view, share } = await fixture(t);
  const { screen, capture } = await view();
  const picture = Buffer.alloc(8 * 1024 * 1024);
  capture.onRefresh = () => capture.frame(picture, true);
  screen.socket.pause();
  capture.frame(picture);
  for (let index = 0; index < 200; index++) screen.send({ kind: 'screen_refresh' });
  await delay(200);
  assert.equal(capture.refreshed, 0);
  assert.equal(capture.closed, false);
  assert.notEqual(share.viewer(), null);
  screen.socket.resume();
  assert.equal((await screen.read()).readUInt32LE(4), 1);
  assert.equal((await screen.read()).readUInt32LE(4), 2);
  assert.equal(capture.refreshed, 1);
});

test('窗口关闭或应用退出时说明原因；同一个窗口再开一次顶替旧的，不同的窗口可以同时看', async t => {
  const { view, share } = await fixture(t);
  const first = await view();
  const other = await view(12);
  const second = await view();
  assert.deepEqual(await first.screen.read(), { kind: 'screen_ended', reason: 'replaced' });
  assert.equal(first.capture.closed, true);
  assert.equal(second.capture.closed, false);
  assert.equal(other.capture.closed, false);
  other.screen.socket.close();
  await until(() => other.capture.closed);
  second.capture.sink.ended('quit');
  assert.deepEqual(await second.screen.read(), { kind: 'screen_ended', reason: 'quit' });
  assert.equal(share.viewer(), null);
  const third = await view();
  third.screen.socket.close();
  await third.screen.closed;
  await until(() => third.capture.closed);
  assert.equal(share.viewer(), null);
});

test('画面端一直不收、不确认时，同一配对上的编码对话和终端照常工作', async t => {
  const output = new PassThrough();
  const typed = [];
  const shell = {
    output,
    finished: new Promise(() => undefined),
    write: data => typed.push(data) > 0,
    resize: async () => undefined,
    close: async () => undefined
  };
  const { cwd, env } = await modelFixture(t, textReply);
  const { view, chat, share } = await fixture(t, { config: { cwd, env, shellRuntime: { open: async () => shell } } });
  const { screen, capture } = await view();
  screen.socket.pause();
  const picture = Buffer.alloc(256 * 1024);
  for (let index = 0; index < 60; index++) capture.frame(picture);

  chat.send({ kind: 'shell_open', rows: 24, columns: 80 });
  const { kind, sessionId } = await chat.read();
  assert.equal(kind, 'shell_started');
  chat.send({ kind: 'shell_input', sessionId, data: 'ls' });
  await until(() => typed.length === 1);
  output.write('a.txt');
  const printed = await chat.read();
  assert.deepEqual([printed.kind, atob(printed.data)], ['shell_output', 'a.txt']);

  chat.send({ kind: 'prompt', text: 'hello' });
  let frame = await chat.read();
  while (!['complete', 'failed', 'error'].includes(frame.kind)) frame = await chat.read();
  assert.deepEqual([frame.kind, frame.text], ['complete', '桌面']);
  /* 暂停读取的客户端察觉不到服务端断开，所以看服务端，再恢复读取核对一帧不少。 */
  assert.equal(capture.acked, 0);
  assert.equal(capture.closed, false);
  assert.deepEqual(share.viewer(), { origin, app: 'TextEdit' });
  screen.socket.resume();
  for (let index = 1; index <= 60; index++) assert.equal((await screen.read()).readUInt32LE(4), index);
});

test('可操作时输入按顺序交给采集端，被挡下的原因回给桌面', async t => {
  const { view, chat, share } = await fixture(t, { control: true });
  chat.send({ kind: 'screen_watch' });
  assert.equal((await chat.read()).mode, 'control');
  const { screen, capture } = await view();
  screen.send(click);
  screen.send({ ...click, action: 'up', modifiers: 8 });
  screen.send({ kind: 'screen_input', type: 'key', code: 'KeyC', down: true, modifiers: 8 });
  screen.send({ kind: 'screen_input', type: 'text', text: '你好' });
  screen.send({ kind: 'screen_input', type: 'release' });
  await until(() => capture.inputs.length === 5);
  assert.deepEqual(capture.inputs, [
    { type: 'pointer', action: 'down', button: 0, frame: 1, x: 10.5, y: 20, modifiers: 0 },
    { type: 'pointer', action: 'up', button: 0, frame: 1, x: 10.5, y: 20, modifiers: 8 },
    { type: 'key', code: 8, down: true, modifiers: 8 },
    { type: 'text', text: '你好' },
    { type: 'release' }
  ]);
  capture.sink.blocked('permission');
  assert.deepEqual(await screen.read(), { kind: 'screen_input', blocked: 'permission' });
  capture.sink.blocked(null);
  assert.deepEqual(await screen.read(), { kind: 'screen_input', blocked: null });
  share.disable();
  assert.deepEqual(await screen.read(), { kind: 'screen_ended', reason: 'stopped' });
  await screen.closed;
  assert.equal(capture.closed, true);
});

test('可操作时不合规的输入也断开', async t => {
  const { view } = await fixture(t, { control: true });
  const { screen, capture } = await view();
  screen.send({ ...click, x: 'left' });
  assert.equal((await screen.closed)[0], 1008);
  assert.deepEqual(capture.inputs, []);
});

test('窗口的样子、取景、光标和新开的窗口只发给认识它们的桌面；改大小、最小化、关闭交给采集端', async t => {
  const { view } = await fixture(t, { control: true });
  const old = await view(12);
  old.capture.sink.shape('scene', { scale: 2 });
  old.capture.sink.status('offscreen');
  assert.deepEqual(await old.screen.read(), { kind: 'screen_status', state: 'offscreen' });

  const { screen, capture } = await view(11, true);
  assert.equal(capture.target.control, true);
  capture.sink.shape('window', { width: 600, height: 400, asked: 1, kind: 'ready' });
  assert.deepEqual(await screen.read(), { kind: 'screen_window', width: 600, height: 400, asked: 1 });
  capture.sink.shape('opened', { window: 13, x: 5, y: 6, width: 300, height: 200 });
  assert.deepEqual(await screen.read(), { kind: 'screen_opened', window: 13, x: 5, y: 6, width: 300, height: 200 });
  const resize = { action: 'resize', width: 700, height: 500, asked: 2 };
  screen.send({ kind: 'screen_arrange', ...resize });
  screen.send({ kind: 'screen_arrange', action: 'close' });
  await until(() => capture.arranged.length === 2);
  assert.deepEqual(capture.arranged, [resize, { action: 'close' }]);
  screen.send({ kind: 'screen_arrange', action: 'quit' });
  assert.equal((await screen.closed)[0], 1008);
});

test('只看时改窗口也不行：断开，采集端收不到', async t => {
  const { view } = await fixture(t);
  const { screen, capture } = await view(11, true);
  screen.send({ kind: 'screen_arrange', action: 'minimize' });
  assert.equal((await screen.closed)[0], 1008);
  assert.deepEqual(capture.arranged, []);
});
