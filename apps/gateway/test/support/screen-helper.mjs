import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

/**
 * 替身采集程序：说与 Mica 随附程序相同的管道协议，画面是固定字节。
 * `MODE` 写在启动脚本里：`denied` 缺屏幕录制授权，`crash` 收到开始采集后退出，`broken` 回不合规的长度。
 */
export async function screenHelper(t, mode = '') {
  const directory = await mkdtemp(join(tmpdir(), 'aiao-screen-helper-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'mica-screen');
  await writeFile(
    path,
    `#!/bin/sh\nMODE='${mode}' LOG='${join(directory, 'log')}' exec '${process.execPath}' '${fileURLToPath(import.meta.url)}' "$@"\n`
  );
  await chmod(path, 0o755);
  return { path, log: join(directory, 'log') };
}

function emit(type, body) {
  const head = Buffer.alloc(5);
  head.writeUInt32LE(body.length + 1, 0);
  head.writeUInt8(type, 4);
  /* 拆成两次写，父进程必须能拼回一条消息。 */
  process.stdout.write(head.subarray(0, 3));
  process.stdout.write(Buffer.concat([head.subarray(3), body]));
}
const json = value => emit(0, Buffer.from(JSON.stringify(value)));

function frame(session, sequence, key, data) {
  const head = Buffer.alloc(21);
  head.writeUInt32LE(session, 0);
  head.writeUInt32LE(sequence, 4);
  head.writeUInt8(key ? 1 : 0, 8);
  head.writeDoubleLE(Date.now(), 9);
  head.writeUInt16LE(601, 17);
  head.writeUInt16LE(401, 19);
  emit(1, Buffer.concat([head, data]));
}

const handlers = {
  apps: ({ id }) =>
    json({
      id,
      apps: [
        { id: 'com.apple.TextEdit', name: 'TextEdit' },
        { id: 'com.apple.Terminal', name: 'Terminal' }
      ]
    }),
  windows: ({ id, apps }) =>
    json({
      id,
      windows: apps.map((app, index) => ({ id: index + 1, app, appName: app, title: 'T', width: 1, height: 1 }))
    }),
  start({ session, window }) {
    if (process.env.MODE === 'crash') process.exit(3);
    if (process.env.MODE === 'broken') return process.stdout.write(Buffer.from([255, 255, 255, 255, 0]));
    if (window === 404) return json({ event: 'ended', session, reason: 'closed' });
    json({ event: 'status', session, state: 'live' });
    frame(session, 1, true, Buffer.alloc(100_000, 7));
  },
  ack: ({ session, count }) => frame(session, 1 + count, false, Buffer.from([count])),
  refresh: ({ session }) => json({ event: 'status', session, state: 'offscreen' }),
  stop: ({ session }) => frame(session, 99, false, Buffer.from([0]))
};

if (import.meta.main) {
  const [action] = process.argv.slice(2);
  if (action === 'check') process.exit(process.env.MODE === 'denied' ? 1 : 0);
  if (action === 'request') process.exit(0);
  createInterface({ input: process.stdin }).on('line', line => {
    const request = JSON.parse(line);
    handlers[request.cmd]?.(request);
  });
}
