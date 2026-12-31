import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fakeScreenHost } from '../../test/support/screen-host.mjs';
import { MAX_VIEWS, createScreenShare } from './screen-share.mjs';

async function shared(t, options = {}) {
  const host = fakeScreenHost(options);
  const share = createScreenShare(host);
  t.after(() => share.close());
  return { host, share };
}

test('默认关闭；必须选至少一个列出的应用才能开启', async t => {
  const { share } = await shared(t);
  assert.deepEqual(share.state(), { enabled: false, reason: 'off' });
  for (const request of [
    {},
    { apps: [] },
    { apps: 'com.apple.TextEdit' },
    { apps: [null] },
    { apps: ['com.example.not-running'] }
  ])
    assert.deepEqual(await share.enable(request), { error: 'invalid' });
  assert.equal(share.state().enabled, false);
  assert.deepEqual(await share.enable({ apps: ['com.apple.TextEdit'] }), {});
  assert.deepEqual(share.state(), { enabled: true, mode: 'view' });
});

test('名单上的终端、密码管理软件，以及系统设置和 Mica 自己不列出，也不能绕过列表开启', async t => {
  const denied = [
    'com.apple.Terminal',
    'com.googlecode.iterm2',
    'dev.commandline.waveterm',
    'com.termius-dmg.mac',
    'com.termius.mac',
    'com.cmuxterm.app',
    'com.vandyke.SecureCRT',
    'com.outercorner.Secrets',
    'com.keepersecurity.passwordmanager',
    'com.apple.systempreferences',
    'com.apple.Passwords',
    'com.apple.keychainaccess',
    'com.1password.1password',
    'COM.APPLE.TERMINAL',
    'io.aiao.gateway'
  ];
  const { share } = await shared(t, {
    apps: [...denied.map(id => ({ id, name: id })), { id: 'com.apple.TextEdit', name: 'TextEdit' }]
  });
  assert.deepEqual(await share.apps(), [{ id: 'com.apple.TextEdit', name: 'TextEdit' }]);
  for (const id of denied) {
    assert.deepEqual(await share.enable({ apps: ['com.apple.TextEdit', id] }), { error: 'invalid' });
  }
  assert.equal(share.state().enabled, false);
});

test('缺少屏幕录制授权时不开启，并说明缺哪一项', async t => {
  const { share, host } = await shared(t, { permitted: false });
  assert.deepEqual(await share.enable({ apps: ['com.apple.TextEdit'] }), { error: 'permission' });
  assert.deepEqual(share.state(), { enabled: false, reason: 'off' });
  host.permitted = true;
  assert.deepEqual(await share.enable({ apps: ['com.apple.TextEdit'] }), {});
});

test('只返回所选应用的窗口；采集端多给的窗口也被过滤，未授权的窗口拿不到票据', async t => {
  const { share, host } = await shared(t);
  await assert.rejects(share.windows(), { code: 'off' });
  await share.enable({ apps: ['com.apple.TextEdit'] });
  assert.deepEqual(
    (await share.windows()).map(row => row.id),
    [11, 12]
  );
  assert.deepEqual(host.requested, [['com.apple.TextEdit']]);
  await assert.rejects(share.find(21), { code: 'refused' });
  await assert.rejects(share.find('11'), { code: 'refused' });
  assert.equal((await share.find(11)).window.id, 11);
});

test('没有时间限制：不停止就一直开着；停止时终止授权并通知', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'] });
  const { share } = await shared(t);
  const seen = [];
  const unwatch = share.watch(state => seen.push(state));
  await share.enable({ apps: ['com.apple.TextEdit'] });
  const { signal } = await share.find(11);
  t.mock.timers.tick(30 * 24 * 3_600_000);
  assert.deepEqual(share.state(), { enabled: true, mode: 'view' });
  assert.equal(signal.aborted, false);
  share.disable();
  assert.deepEqual(share.state(), { enabled: false, reason: 'stopped' });
  assert.equal(signal.reason, 'stopped');
  assert.deepEqual(
    seen.map(state => state.reason ?? 'on'),
    ['on', 'stopped']
  );
  unwatch();
  await share.enable({ apps: ['com.apple.TextEdit'] });
  assert.equal(seen.length, 2);
});

test('重新开启会作废上一次授权；开启后被撤掉屏幕录制授权时关闭并说明', async t => {
  const { share, host } = await shared(t);
  await share.enable({ apps: ['com.apple.TextEdit'] });
  const { signal } = await share.find(11);
  await share.enable({ apps: ['com.apple.Safari'] });
  assert.equal(signal.aborted, true);
  await assert.rejects(share.find(11), { code: 'refused' });
  host.failing = true;
  await assert.rejects(share.windows(), { code: 'unavailable' });
  assert.equal(share.state().enabled, true);
  host.permitted = false;
  await assert.rejects(share.windows(), { code: 'off' });
  assert.deepEqual(share.state(), { enabled: false, reason: 'permission' });
});

test('正在取列表时本人关闭了，不返回窗口标题', async t => {
  const { share, host } = await shared(t);
  await share.enable({ apps: ['com.apple.TextEdit'] });
  const listing = Promise.withResolvers();
  host.windows = () => listing.promise;
  const answer = assert.rejects(share.windows(), { code: 'off' });
  share.disable();
  listing.resolve(host.list);
  await answer;
});

test('本人用 macOS 菜单栏停止共享时一并关闭；采集失败时再看授权还在不在', async t => {
  const { share, host } = await shared(t);
  const ended = [];
  const view = async () => {
    await share.enable({ apps: ['com.apple.TextEdit'] });
    const { window } = await share.find(11);
    share.view({ window, origin: 'http://127.0.0.1:4411' }, { ended: reason => ended.push(reason) });
    return host.captures.at(-1).sink;
  };
  (await view()).ended('stopped');
  assert.deepEqual(share.state(), { enabled: false, reason: 'stopped' });

  (await view()).ended('unavailable');
  await setImmediate();
  assert.equal(share.state().enabled, true);

  const broken = await view();
  host.check = async () => {
    throw new Error('helper');
  };
  broken.ended('unavailable');
  await setImmediate();
  assert.equal(share.state().enabled, true, '查不出授权时不能当成被撤销');

  host.check = async () => true;
  const lost = await view();
  host.check = async () => false;
  lost.ended('unavailable');
  await setImmediate();
  assert.deepEqual(share.state(), { enabled: false, reason: 'permission' });
  assert.deepEqual(ended, ['stopped', 'unavailable', 'unavailable', 'unavailable']);
});

test('开启还在等应用列表和授权检查时，停止或撤销配对都让这次开启作废', async t => {
  const stops = {
    菜单栏停止: async ({ host }) => host.captures.at(-1).sink.ended('stopped'),
    撤销配对或本人停止: async ({ share }) => share.disable()
  };
  for (const wait of ['describe', 'check'])
    for (const [name, stop] of Object.entries(stops)) {
      const context = await shared(t);
      const { share, host } = context;
      await share.enable({ apps: ['com.apple.TextEdit'] });
      const { window } = await share.find(11);
      share.view({ window, origin: 'http://127.0.0.1:4411' }, { ended: () => undefined });
      const answer = await host[wait]({ apps: ['com.apple.Safari'] });
      const waiting = Promise.withResolvers();
      host[wait] = () => waiting.promise;
      const pending = share.enable({ apps: ['com.apple.Safari'] });
      await stop(context);
      waiting.resolve(answer);
      assert.deepEqual(await pending, { error: 'stopped' }, `${name}（${wait}）`);
      assert.equal(share.state().enabled, false, `${name}（${wait}）`);
    }
});

test('还没有开启过时，等待中的开启也能被停止；之后可以照常再开启', async t => {
  const { share } = await shared(t);
  const pending = share.enable({ apps: ['com.apple.TextEdit'] });
  share.disable();
  assert.deepEqual(await pending, { error: 'stopped' });
  assert.deepEqual(share.state(), { enabled: false, reason: 'off' });
  assert.deepEqual(await share.enable({ apps: ['com.apple.TextEdit'] }), {});
});

test('关闭网关后不能再开启，等待中的开启请求也不生效', async t => {
  const { share, host } = await shared(t);
  const pending = share.enable({ apps: ['com.apple.TextEdit'] });
  await share.close();
  assert.deepEqual(await pending, { error: 'unavailable' });
  assert.equal(share.state().enabled, false);
  assert.equal(host.closed, true);
});

test('网关停止时用单独的原因结束，桌面不会当成配对出错', async t => {
  const { share } = await shared(t);
  const seen = [];
  share.watch(state => seen.push(state.reason ?? 'on'));
  await share.enable({ apps: ['com.apple.TextEdit'] });
  const { signal } = await share.find(11);
  await share.close();
  assert.equal(signal.reason, 'shutdown');
  assert.deepEqual(seen, ['on', 'shutdown']);
});

test('可操作要另有「辅助功能」授权，缺了就不开启，也不降成只看；已开启的只看不能自己变成可操作', async t => {
  const { share, host } = await shared(t);
  const request = { apps: ['com.apple.TextEdit'] };
  host.controllable = false;
  assert.deepEqual(await share.enable({ ...request, control: true }), { error: 'accessibility' });
  assert.equal(share.state().enabled, false);
  assert.deepEqual(await share.enable({ ...request, control: 'yes' }), { error: 'invalid' });
  assert.deepEqual(await share.enable(request), {});
  assert.equal(share.state().mode, 'view');
  const sink = { ended: () => undefined };
  const { window } = await share.find(11);
  assert.ok(!share.view({ window, origin: 'https://desktop.test' }, sink).input);
  host.controllable = true;
  assert.deepEqual(await share.enable({ ...request, control: true }), {});
  assert.equal(share.state().mode, 'control');
  const viewing = share.view({ window, origin: 'https://desktop.test' }, sink);
  viewing.input({ type: 'release' });
  assert.deepEqual(host.captures.at(-1).inputs, [{ type: 'release' }]);
});

test('同一个桌面可以同时看几个窗口；同一个窗口再开、或换了桌面，新的顶替旧的', async t => {
  const { share, host } = await shared(t);
  await share.enable({ apps: ['com.apple.TextEdit'], control: true });
  const ended = [];
  const { window } = await share.find(11);
  const view = (desktop, id, appName = 'TextEdit') =>
    share.view(
      { window: { ...window, id, appName }, origin: 'https://desktop.test', desktop },
      { ended: reason => ended.push([id, reason]), shape: (event, shape) => ended.push([id, event, shape]) }
    );
  const [mine, other] = [{}, {}];
  view(mine, 11).arrange({ action: 'minimize' });
  view(mine, 12, 'Safari');
  assert.deepEqual(host.captures[0].arranged, [{ action: 'minimize' }]);
  assert.deepEqual(share.viewer(), { origin: 'https://desktop.test', app: 'TextEdit、Safari' });
  assert.deepEqual(ended, []);
  host.captures[1].sink.shape('caret', { caret: null });
  assert.deepEqual(ended.splice(0), [[12, 'caret', { caret: null }]]);
  view(mine, 11);
  assert.deepEqual(ended.splice(0), [[11, 'replaced']]);
  assert.deepEqual(
    host.captures.map(capture => capture.closed),
    [true, false, false]
  );
  view(other, 12);
  assert.deepEqual(ended.splice(0), [
    [12, 'replaced'],
    [11, 'replaced']
  ]);
  for (let id = 100; id < 100 + MAX_VIEWS; id += 1) view(other, id);
  assert.deepEqual(ended.splice(0), [[12, 'replaced']], '到上限时顶替最早的');
  share.disable();
  assert.equal(share.state().enabled, false);
});

test('没有运行的应用也能选；从访达拖进来的文件只认能共享的应用', async t => {
  const { share } = await shared(t, {
    installed: [
      { id: 'com.tencent.xinWeChat', name: 'WeChat' },
      { id: 'com.apple.Terminal', name: 'Terminal' }
    ]
  });
  assert.deepEqual(
    (await share.installed()).map(app => app.id),
    ['com.apple.TextEdit', 'com.apple.Safari', 'com.tencent.xinWeChat']
  );
  assert.deepEqual(
    await share.describe({ paths: ['/Applications/WeChat.app', '/Applications/Terminal.app', '/etc/hosts'] }),
    [{ id: 'com.tencent.xinWeChat', name: 'WeChat' }]
  );
  assert.deepEqual(await share.icons(['com.tencent.xinWeChat', 'com.apple.Terminal'], 64), {
    'com.tencent.xinWeChat': 'com.tencent.xinWeChat@64'
  });
  assert.deepEqual(await share.enable({ apps: ['com.tencent.xinWeChat'] }), {});
  assert.deepEqual(share.catalog(), [
    { id: 'com.tencent.xinWeChat', name: 'WeChat', icon: 'com.tencent.xinWeChat@48' }
  ]);
});

test('开启期间增减应用当场生效：还在名单里的窗口不断开，拿掉的当场结束', async t => {
  const { share, host } = await shared(t);
  const [text, safari] = ['com.apple.TextEdit', 'com.apple.Safari'];
  assert.deepEqual(await share.adjust({ apps: [text] }), { error: 'stopped' });
  await share.enable({ apps: [text] });
  const { signal } = await share.find(11);
  const seen = [];
  share.watch(state => seen.push(state.enabled));
  const ended = [];
  const view = async id => {
    const { window } = await share.find(id);
    share.view({ window, origin: 'https://desktop.test' }, { ended: reason => ended.push([id, reason]) });
  };
  assert.deepEqual(await share.adjust({ apps: [text, safari] }), {});
  assert.equal(signal.aborted, false);
  assert.deepEqual(
    share.catalog().map(app => app.icon),
    [`${text}@48`, `${safari}@48`]
  );
  await view(11);
  await view(21);
  assert.deepEqual(await share.adjust({ apps: [text] }), {});
  assert.deepEqual(ended, [[21, 'refused']]);
  assert.equal(share.permits(text), true);
  assert.equal(share.permits(safari), false);
  assert.deepEqual(seen, [true, true]);
  for (const bad of [{ apps: [] }, { apps: ['com.apple.Terminal'] }])
    assert.deepEqual(await share.adjust(bad), { error: 'invalid' });
  assert.equal(host.captures[0].closed, false);
  const pending = share.adjust({ apps: [safari] });
  share.disable();
  assert.deepEqual(await pending, { error: 'stopped' });
  assert.equal(share.state().enabled, false);
});
