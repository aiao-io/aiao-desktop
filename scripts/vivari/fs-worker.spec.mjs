import assert from 'node:assert/strict';
import { on } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';

const require = createRequire(import.meta.url);
const assets = join(dirname(require.resolve('@vivari/core/package.json')), 'dist', 'assets');
const names = (await readdir(assets)).filter(name => name.startsWith('fs-worker-') && name.endsWith('.js'));
assert.equal(names.length, 1, '预期恰好一个 fs-worker 资源');
const source = await readFile(join(assets, names[0]), 'utf8');

/* 与 SDK 的共享窗口布局一致：6 个控制字，随后是 1 MiB 数据区。 */
const STATE = 0;
const OPCODE = 1;
const LENGTH = 2;
const REPLY_LENGTH = 3;
const REQUESTED = 1;
const OK = 2;
const FAILED = 3;
const EXISTS = 3;
const HEADER_BYTES = 24;
const DATA_BYTES = 1 << 20;
const REPLY_TIMEOUT_MS = 5_000;

/** 浏览器里消息处理抛错只会上报，worker 继续收下一条消息；Node 里会直接退出，所以在这里接住。 */
const PRELUDE = `
  const { parentPort } = require('node:worker_threads');
  globalThis.self = globalThis;
  globalThis.postMessage = message => parentPort.postMessage(message);
  parentPort.on('message', data => {
    if (data.type === 'flush') return parentPort.postMessage({ type: 'flushed' });
    try { globalThis.onmessage({ data }); }
    catch (error) { parentPort.postMessage({ type: 'uncaught', message: String(error) }); }
  });
`;

/** 在真正的 worker 里运行安装好的 fs-worker，返回一个按 SDK 协议收发请求的客户端。 */
async function startFsWorker(t) {
  const worker = new Worker(`${PRELUDE}\n${source.replaceAll('import.meta.url', '"file:///fs-worker.js"')}`, {
    eval: true
  });
  t.after(() => worker.terminate());
  const uncaught = [];
  worker.on('message', message => message.type === 'uncaught' && uncaught.push(message.message));
  const received = async type => {
    for await (const [message] of on(worker, 'message')) if (message.type === type) return;
  };
  await received('ready');
  /** 答复经共享内存唤醒，上报走消息，后者可能晚到；消息按序送达，等到冲刷回执时之前的上报都已收下。 */
  const reported = async () => {
    const flushed = received('flushed');
    worker.postMessage({ type: 'flush' });
    await flushed;
    return uncaught;
  };
  const buffer = new SharedArrayBuffer(HEADER_BYTES + DATA_BYTES);
  const ctrl = new Int32Array(buffer, 0, HEADER_BYTES / 4);
  const data = new Uint8Array(buffer, HEADER_BYTES, DATA_BYTES);
  worker.postMessage({ type: 'fs-register', client: 7, sab: buffer });
  const ring = (opcode, frame, state) => {
    data.set(frame, 0);
    Atomics.store(ctrl, OPCODE, opcode);
    Atomics.store(ctrl, LENGTH, frame.length);
    Atomics.store(ctrl, STATE, state);
    worker.postMessage({ type: 'fs', client: 7 });
  };
  return {
    reported,
    /** 状态不是「已请求」时响铃，等 worker 处理完再读窗口。 */
    async ringWithoutRequest(opcode, frame) {
      ring(opcode, frame, OK);
      await reported();
      return { state: Atomics.load(ctrl, STATE), bytes: Buffer.from(data.slice(0, frame.length)) };
    },
    async request(opcode, frame) {
      ring(opcode, frame, REQUESTED);
      const waiting = Atomics.waitAsync(ctrl, STATE, REQUESTED, REPLY_TIMEOUT_MS);
      if (waiting.async) await waiting.value;
      return {
        state: Atomics.load(ctrl, STATE),
        reply: Buffer.from(data.slice(0, Atomics.load(ctrl, REPLY_LENGTH)))
      };
    }
  };
}

/** 请求帧：标志、字段数，然后每个字段是长度加内容。 */
function frame(fields, { count = fields.length, lengths = fields.map(field => field.length) } = {}) {
  const word = value => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32LE(value);
    return bytes;
  };
  return Buffer.concat([
    word(0),
    word(count),
    ...fields.flatMap((field, index) => [word(lengths[index]), Buffer.from(field)])
  ]);
}

test('正常请求得到答复', async t => {
  const fs = await startFsWorker(t);
  const { state, reply } = await fs.request(EXISTS, frame(['/']));
  assert.equal(state, OK);
  assert.deepEqual([...reply], [1]);
});

for (const [name, broken, detail] of [
  ['长度为 0', Buffer.alloc(0), 'count=? field=? offset=0 need=4 length=0'],
  ['字段数比实际多', frame(['/home'], { count: 9 }), 'count=9 field=1 offset=17 need=4 length=17'],
  ['字段长度越过帧尾', frame(['/home', 'x'], { lengths: [4_000, 1] }), 'count=2 field=0 offset=12 need=4000 length=22'],
  ['最后一个字段越过帧尾', frame(['/home'], { lengths: [6] }), 'count=1 field=0 offset=12 need=6 length=17']
])
  test(`解不开的请求（${name}）也要答复错误，调用方不能一直等下去`, async t => {
    const fs = await startFsWorker(t);
    const expected = `EPROTO: undecodable fs request (client=7 opcode=${EXISTS} state=${REQUESTED} ${detail})`;
    const { state, reply } = await fs.request(EXISTS, broken);
    assert.equal(state, FAILED, `没有答复；worker 里未捕获的错误：${(await fs.reported()).join('；')}`);
    assert.equal(reply.toString(), expected);

    const next = await fs.request(EXISTS, frame(['/']));
    assert.equal(next.state, OK, '答复错误之后，同一个客户端的下一条请求照常工作');
    assert.deepEqual(await fs.reported(), [`Error: ${expected}`], '错误同时照常上报，冒烟才能发现它再次出现');
  });

test('客户端没有在等答复时，解不开的内容只上报，不改写它的窗口', async t => {
  const fs = await startFsWorker(t);
  const broken = frame(['/home'], { count: 9 });
  const window = await fs.ringWithoutRequest(EXISTS, broken);
  assert.equal(window.state, OK);
  assert.deepEqual(window.bytes, broken);
  assert.match((await fs.reported()).join(), /state=2 count=9/);
});
