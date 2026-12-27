import { appendFileSync, existsSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

/**
 * 替身采集程序：说与 Mica 随附程序相同的管道协议，画面是固定字节。
 * `MODE` 写在启动脚本里：`denied` 缺屏幕录制授权，`crash` 收到开始采集后退出，`broken` 回不合规的长度，
 * `later` 有没有授权看 `granted` 文件在不在，而且和 macOS 一样，常驻进程一直沿用启动那一刻的结果。
 * `starts()` 返回常驻进程一共启动过几次。
 */
export async function screenHelper(t, mode = '') {
  const directory = await mkdtemp(join(tmpdir(), 'aiao-screen-helper-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'mica-screen');
  const granted = join(directory, 'granted');
  const started = join(directory, 'started');
  await writeFile(
    path,
    `#!/bin/sh\nMODE='${mode}' GRANTED='${granted}' STARTED='${started}' exec '${process.execPath}' '${fileURLToPath(import.meta.url)}' "$@"\n`
  );
  await chmod(path, 0o755);
  return { path, granted, starts: async () => (await readFile(started, 'utf8')).length };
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

const { MODE, GRANTED, STARTED } = process.env;
const permitted = MODE === 'later' ? existsSync(GRANTED) : MODE !== 'denied';

const handlers = {
  icons: ({ id }) => json({ id, icons: {} }),
  apps: ({ id }) =>
    json({
      id,
      apps: [
        { id: 'com.apple.TextEdit', name: 'TextEdit' },
        { id: 'com.apple.Terminal', name: 'Terminal' }
      ]
    }),
  windows: ({ id, apps }) =>
    json(
      permitted ?
        {
          id,
          windows: apps.map((app, index) => ({ id: index + 1, app, appName: app, title: 'T', width: 1, height: 1 }))
        }
      : { id, error: true }
    ),
  start({ session, window }) {
    if (MODE === 'crash') process.exit(3);
    if (MODE === 'broken') return process.stdout.write(Buffer.from([255, 255, 255, 255, 0]));
    if (window === 404) return json({ event: 'ended', session, reason: 'closed' });
    if (window === 500) return json({ event: 'ended', session, reason: 'unavailable' });
    json({ event: 'status', session, state: 'live' });
    frame(session, 1, true, Buffer.alloc(100_000, 7));
  },
  ack: ({ session, count }) => frame(session, 1 + count, false, Buffer.from([count])),
  refresh: ({ session }) => json({ event: 'status', session, state: 'offscreen' }),
  stop: ({ session }) => frame(session, 99, false, Buffer.from([0]))
};

if (import.meta.main) {
  const [action] = process.argv.slice(2);
  if (action === 'check') process.exit(permitted ? 0 : 1);
  if (action === 'request') process.exit(0);
  appendFileSync(STARTED, '.');
  createInterface({ input: process.stdin }).on('line', line => {
    const request = JSON.parse(line);
    handlers[request.cmd]?.(request);
  });
}
