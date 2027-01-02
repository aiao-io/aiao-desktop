import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { test } from 'node:test';
import { heartbeat } from './heartbeat.mjs';

class Socket extends EventEmitter {
  asked = 0;
  ended = false;
  ping() {
    this.asked += 1;
  }
  terminate() {
    this.ended = true;
  }
}

test('隔一会儿问一次；有回音或有消息就留着，没有回音的断开；关掉以后不再问', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const sockets = Object.assign(new EventEmitter(), { clients: new Set() });
  const join = heartbeat(sockets, 1000);
  const [answering, busy, gone] = Array.from({ length: 3 }, () => {
    const socket = new Socket();
    sockets.clients.add(socket);
    join(socket);
    return socket;
  });
  const beat = () => t.mock.timers.tick(1000);
  beat();
  answering.emit('pong');
  busy.emit('message');
  beat();
  assert.deepEqual(
    [answering, busy, gone].map(({ asked, ended }) => [asked, ended]),
    [
      [2, false],
      [2, false],
      [1, true]
    ]
  );
  const closed = once(sockets, 'close');
  sockets.emit('close');
  await closed;
  beat();
  assert.equal(answering.asked, 2);
});
