import assert from 'node:assert/strict';
import { test } from 'node:test';
import { screenHelper } from '../../test/support/screen-helper.mjs';
import { screenHost } from './screen-host.mjs';

async function start(t, mode) {
  const { path } = await screenHelper(t, mode);
  const host = screenHost(path);
  t.after(() => host.close());
  return host;
}

/** 收集一次采集的事件，按需等下一件。 */
function recorder() {
  const queue = [];
  let wake;
  const push = item => {
    queue.push(item);
    wake?.();
  };
  return {
    sink: {
      frame: frame => push(['frame', frame]),
      status: state => push(['status', state]),
      ended: reason => push(['ended', reason])
    },
    async next() {
      const late = AbortSignal.timeout(5000);
      while (!queue.length) {
        const { promise, resolve } = Promise.withResolvers();
        wake = resolve;
        late.addEventListener('abort', resolve, { once: true });
        await promise;
        late.throwIfAborted();
      }
      return queue.shift();
    }
  };
}

test('授权检查只看退出码；程序不存在时算没有授权', async t => {
  assert.equal(await (await start(t)).check(), true);
  assert.equal(await (await start(t, 'denied')).check(), false);
  const missing = screenHost('/nonexistent/mica-screen');
  assert.equal(await missing.check(), false);
  await missing.request();
  await assert.rejects(missing.apps());
  await missing.close();
});

test('应用与窗口按请求对回；同时发出的请求互不串', async t => {
  const host = await start(t);
  const [apps, first, second] = await Promise.all([host.apps(), host.windows(['a']), host.windows(['b', 'c'])]);
  assert.equal(apps.length, 2);
  assert.deepEqual(
    [first, second].map(rows => rows.map(row => row.app)),
    [['a'], ['b', 'c']]
  );
});

test('画面拆包后仍完整；确认、刷新与停止传给采集程序，停止后的画面不再上交', async t => {
  const host = await start(t);
  const first = recorder();
  const capture = host.capture({ window: 1, app: 'a' }, first.sink);
  assert.deepEqual(await first.next(), ['status', 'live']);
  const [, frame] = await first.next();
  assert.equal(frame.sequence, 1);
  assert.equal(frame.key, true);
  assert.equal(frame.data.length, 100_000);
  assert.deepEqual([frame.width, frame.height], [601, 401]);
  assert.ok(Math.abs(Date.now() - frame.capturedAt) < 5000);
  capture.ack(2);
  assert.deepEqual([...(await first.next())[1].data], [2]);
  capture.refresh();
  assert.deepEqual(await first.next(), ['status', 'offscreen']);
  capture.close();
  const second = recorder();
  host.capture({ window: 404, app: 'a' }, second.sink);
  assert.deepEqual(await second.next(), ['ended', 'closed']);
});

test('采集程序崩溃或回错长度时，画面以不可用结束，下一次请求重新启动', async t => {
  for (const mode of ['crash', 'broken']) {
    const host = await start(t, mode);
    const record = recorder();
    host.capture({ window: 1, app: 'a' }, record.sink);
    assert.deepEqual(await record.next(), ['ended', 'unavailable']);
    assert.equal((await host.apps()).length, 2);
  }
});

test('关闭后不再启动采集程序', async t => {
  const host = await start(t);
  await host.apps();
  await host.close();
  await assert.rejects(host.apps());
  const record = recorder();
  host.capture({ window: 1, app: 'a' }, record.sink);
  assert.deepEqual(await record.next(), ['ended', 'unavailable']);
});
