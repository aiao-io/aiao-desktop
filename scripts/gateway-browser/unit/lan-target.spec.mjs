import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { on, once } from 'node:events';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { request } from 'node:https';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { DESKTOP, RECOVERY } from '../lan-support.mjs';
import { startLanTarget } from '../lan-target.mjs';

const ADDRESS = '127.0.0.1';

async function freePort() {
  const server = createServer().listen(0, ADDRESS);
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

async function start(t, recovery) {
  const target = await startLanTarget({
    address: ADDRESS,
    recovery,
    port: await freePort(),
    timestampPort: await freePort()
  });
  t.after(target.close);
  return target;
}

/** 本进程直接起的各进程组里还活着的进程，组长与组员分开。 */
function runningGroups() {
  const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map(line => line.trim().split(/\s+/u).map(Number));
  const leaders = rows.filter(([pid, parent, group]) => parent === process.pid && pid === group).map(([pid]) => pid);
  const members = rows.filter(([pid, , group]) => leaders.includes(group) && pid !== group).map(([pid]) => pid);
  return { leaders, members };
}

const alive = pid => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/** 以受验桌面的来源配对并打开会话通道。 */
async function connect(t, target) {
  const ca = readFileSync(target.cert);
  const headers = { origin: DESKTOP, Authorization: `Bearer ${await target.code()}` };
  const pairing = request(`${target.gatewayUrl}/pair`, { method: 'POST', headers, ca });
  pairing.end();
  const [response] = await once(pairing, 'response');
  assert.equal(response.statusCode, 200);
  const { token } = JSON.parse((await response.toArray()).join(''));
  const socket = new WebSocket(`${target.gatewayUrl.replace('https', 'wss')}/chat`, { origin: DESKTOP, ca });
  t.after(() => socket.terminate());
  await once(socket, 'open');
  const frames = on(socket, 'message', { signal: t.signal });
  const send = frame => socket.send(JSON.stringify(frame));
  const until = async kind => {
    for (;;) {
      const frame = await frames.next();
      if (frame.done) assert.fail(`Missing ${kind}`);
      const event = JSON.parse(frame.value[0].toString());
      assert.ok(!['error', 'failed', 'history_error'].includes(event.kind), JSON.stringify(event));
      if (event.kind === kind) return event;
    }
  };
  send({ kind: 'auth', token });
  await until('ready');
  return { send, until };
}

async function replay({ send, until }) {
  send({ kind: 'sessions' });
  const {
    rows: [session]
  } = await until('sessions');
  send({ kind: 'messages', id: session.id });
  return (await until('messages')).rows;
}

test('stop 只杀网关：模型子进程把回复说完，重启后回放全文；quit 结束全部进程', { timeout: 90_000 }, async t => {
  const target = await start(t, true);
  const first = await connect(t, target);
  first.send({ kind: 'prompt', text: RECOVERY.late });
  let shown = '';
  while (shown !== '桌面') shown += (await first.until('text')).text;
  await target.stop();
  await assert.rejects(target.code(), /网关没有运行/u);
  await target.start();
  const second = await connect(t, target);
  let rows = await replay(second);
  while (rows.at(-1).text !== '桌面恢复') {
    await delay(200, undefined, { signal: t.signal });
    rows = await replay(second);
  }
  assert.deepEqual(
    rows.map(row => [row.role, row.text, row.outcome]),
    [
      ['user', RECOVERY.late, undefined],
      ['assistant', '桌面恢复', 'complete']
    ]
  );

  second.send({ kind: 'prompt', text: RECOVERY.hold });
  await second.until('text');
  await target.stop();
  /* 网关已经没了，停在半路的模型子进程还在：真实崩溃就会留下它。 */
  const { leaders, members } = runningGroups();
  assert.notEqual(members.length, 0);
  await target.close();
  /* 信号已经发出，系统回收进程还要一瞬；一直不退出就由测试超时判失败。 */
  while ([...leaders, ...members].some(alive)) await delay(50, undefined, { signal: t.signal });
});

test('forget 清空会话历史，网关停着才行；重启后没有会话可以恢复', { timeout: 60_000 }, async t => {
  const target = await start(t, true);
  const first = await connect(t, target);
  first.send({ kind: 'prompt', text: RECOVERY.complete });
  await first.until('complete');
  assert.equal((await replay(first)).length, 2);
  await assert.rejects(target.forget(), /先输入 stop/u);
  await target.stop();
  await target.forget();
  await target.start();
  const second = await connect(t, target);
  second.send({ kind: 'sessions' });
  assert.deepEqual((await second.until('sessions')).rows, []);
});

test('采样模式的会话历史也在临时目录里：stop 之后仍在，quit 连同私钥一起删除', { timeout: 60_000 }, async t => {
  const target = await start(t, false);
  const kit = dirname(target.cert);
  const sessions = () => readdirSync(join(kit, 'history'));
  assert.equal(sessions().length, 1);
  await target.stop();
  assert.equal(sessions().length, 1);
  await target.start();
  assert.equal(sessions().length, 1);
  await target.close();
  assert.equal(existsSync(kit), false);
});
