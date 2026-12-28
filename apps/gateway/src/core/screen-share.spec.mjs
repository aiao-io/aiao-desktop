import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fakeScreenHost } from '../../test/support/screen-host.mjs';
import { createScreenShare } from './screen-share.mjs';

const HOUR = 3_600_000;

async function shared(t, options = {}) {
  let time = 1_000_000;
  let uptime = 0;
  const host = fakeScreenHost(options);
  const share = createScreenShare(
    host,
    () => time,
    () => uptime
  );
  t.after(() => share.close());
  return { host, share, advance: ms => (time += ms), pass: ms => (uptime += ms), now: () => time };
}

test('默认关闭；必须选 1、4、8 小时之一和至少一个列出的应用才能开启', async t => {
  const { share, now } = await shared(t);
  assert.deepEqual(share.state(), { enabled: false, reason: 'off' });
  for (const request of [
    {},
    { hours: 2, apps: ['com.apple.TextEdit'] },
    { hours: '1', apps: ['com.apple.TextEdit'] },
    { hours: 1, apps: [] },
    { hours: 1, apps: 'com.apple.TextEdit' },
    { hours: 1, apps: [null] },
    { hours: 1, apps: ['com.example.not-running'] }
  ])
    assert.deepEqual(await share.enable(request), { error: 'invalid' });
  assert.equal(share.state().enabled, false);
  assert.deepEqual(await share.enable({ hours: 4, apps: ['com.apple.TextEdit'] }), {});
  assert.deepEqual(share.state(), { enabled: true, mode: 'view', expiresAt: now() + 4 * HOUR });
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
    assert.deepEqual(await share.enable({ hours: 1, apps: ['com.apple.TextEdit', id] }), { error: 'invalid' });
  }
  assert.equal(share.state().enabled, false);
});

test('缺少屏幕录制授权时不开启，并说明缺哪一项', async t => {
  const { share, host } = await shared(t, { permitted: false });
  assert.deepEqual(await share.enable({ hours: 1, apps: ['com.apple.TextEdit'] }), { error: 'permission' });
  assert.deepEqual(share.state(), { enabled: false, reason: 'off' });
  host.permitted = true;
  assert.deepEqual(await share.enable({ hours: 1, apps: ['com.apple.TextEdit'] }), {});
});

test('只返回所选应用的窗口；采集端多给的窗口也被过滤，未授权的窗口拿不到票据', async t => {
  const { share, host } = await shared(t);
  await assert.rejects(share.windows(), { code: 'off' });
  await share.enable({ hours: 1, apps: ['com.apple.TextEdit'] });
  assert.deepEqual(
    (await share.windows()).map(row => row.id),
    [11, 12]
  );
  assert.deepEqual(host.requested, [['com.apple.TextEdit']]);
  await assert.rejects(share.find(21), { code: 'refused' });
  await assert.rejects(share.find('11'), { code: 'refused' });
  assert.equal((await share.find(11)).window.id, 11);
});

test('到期与手动关闭都终止授权并通知；睡眠醒来按墙上时钟判断到期', async t => {
  const { share, advance } = await shared(t);
  const seen = [];
  const unwatch = share.watch(state => seen.push(state));
  await share.enable({ hours: 1, apps: ['com.apple.TextEdit'] });
  const { signal } = await share.find(11);
  advance(HOUR);
  assert.deepEqual(share.state(), { enabled: false, reason: 'expired' });
  assert.equal(signal.aborted, true);
  assert.equal(signal.reason, 'expired');
  await share.enable({ hours: 1, apps: ['com.apple.TextEdit'] });
  share.disable();
  assert.deepEqual(share.state(), { enabled: false, reason: 'stopped' });
  assert.deepEqual(
    seen.map(state => state.reason ?? 'on'),
    ['on', 'expired', 'on', 'stopped']
  );
  unwatch();
  await share.enable({ hours: 1, apps: ['com.apple.TextEdit'] });
  assert.equal(seen.length, 4);
});

test('电脑的时钟被往回拨时，不会多给时间，剩余时间也照实减少', async t => {
  const { share, advance, pass, now } = await shared(t);
  await share.enable({ hours: 1, apps: ['com.apple.TextEdit'] });
  const { signal } = await share.find(11);
  advance(-3 * HOUR);
  pass(HOUR / 2);
  assert.deepEqual(share.state(), { enabled: true, mode: 'view', expiresAt: now() + HOUR / 2 });
  advance(HOUR / 2);
  pass(HOUR / 2);
  assert.deepEqual(share.state(), { enabled: false, reason: 'expired' });
  assert.equal(signal.reason, 'expired');
});

test('没有人询问时也会在 1 秒内到期', async t => {
  const { share, advance } = await shared(t);
  await share.enable({ hours: 1, apps: ['com.apple.TextEdit'] });
  const { signal } = await share.find(11);
  advance(HOUR);
  const { promise, resolve, reject } = Promise.withResolvers();
  signal.addEventListener('abort', resolve, { once: true });
  const late = setTimeout(() => reject(new Error('没有按时到期')), 1000);
  await promise;
  clearTimeout(late);
});

test('重新开启会作废上一次授权；开启后被撤掉屏幕录制授权时关闭并说明', async t => {
  const { share, host } = await shared(t);
  await share.enable({ hours: 1, apps: ['com.apple.TextEdit'] });
  const { signal } = await share.find(11);
  await share.enable({ hours: 1, apps: ['com.apple.Safari'] });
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
  await share.enable({ hours: 1, apps: ['com.apple.TextEdit'] });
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
    await share.enable({ hours: 1, apps: ['com.apple.TextEdit'] });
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
  for (const wait of ['apps', 'check'])
    for (const [name, stop] of Object.entries(stops)) {
      const context = await shared(t);
      const { share, host } = context;
      await share.enable({ hours: 1, apps: ['com.apple.TextEdit'] });
      const { window } = await share.find(11);
      share.view({ window, origin: 'http://127.0.0.1:4411' }, { ended: () => undefined });
      const answer = await host[wait]();
      const waiting = Promise.withResolvers();
      host[wait] = () => waiting.promise;
      const pending = share.enable({ hours: 8, apps: ['com.apple.Safari'] });
      await stop(context);
      waiting.resolve(answer);
      assert.deepEqual(await pending, { error: 'stopped' }, `${name}（${wait}）`);
      assert.equal(share.state().enabled, false, `${name}（${wait}）`);
    }
});

test('还没有开启过时，等待中的开启也能被停止；之后可以照常再开启', async t => {
  const { share } = await shared(t);
  const pending = share.enable({ hours: 1, apps: ['com.apple.TextEdit'] });
  share.disable();
  assert.deepEqual(await pending, { error: 'stopped' });
  assert.deepEqual(share.state(), { enabled: false, reason: 'off' });
  assert.deepEqual(await share.enable({ hours: 1, apps: ['com.apple.TextEdit'] }), {});
});

test('上一次开启恰好到期，不影响正在进行的续期', async t => {
  const { share, advance, pass } = await shared(t);
  await share.enable({ hours: 1, apps: ['com.apple.TextEdit'] });
  const pending = share.enable({ hours: 4, apps: ['com.apple.TextEdit'] });
  advance(HOUR);
  pass(HOUR);
  assert.deepEqual(share.state(), { enabled: false, reason: 'expired' });
  assert.deepEqual(await pending, {});
  assert.equal(share.state().enabled, true);
});

test('关闭网关后不能再开启，等待中的开启请求也不生效', async t => {
  const { share, host } = await shared(t);
  const pending = share.enable({ hours: 1, apps: ['com.apple.TextEdit'] });
  await share.close();
  assert.deepEqual(await pending, { error: 'unavailable' });
  assert.equal(share.state().enabled, false);
  assert.equal(host.closed, true);
});

test('网关停止时用单独的原因结束，桌面不会当成配对出错', async t => {
  const { share } = await shared(t);
  const seen = [];
  share.watch(state => seen.push(state.reason ?? 'on'));
  await share.enable({ hours: 1, apps: ['com.apple.TextEdit'] });
  const { signal } = await share.find(11);
  await share.close();
  assert.equal(signal.reason, 'shutdown');
  assert.deepEqual(seen, ['on', 'shutdown']);
});
