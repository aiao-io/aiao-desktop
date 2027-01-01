import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 替身终端程序：命令行和描述符与 `native/shell/main.c` 相同，但不开伪终端，也不运行给它的命令。
 * `mount` 和 `unmount` 什么也不做，临时主目录就是一个普通文件夹。
 * 先报告自己是怎样被启动的，再把输入原样送回；输入 `exit 数字` 就以这个退出码结束，控制通道关闭也结束。
 */
export async function shellHelper(t) {
  const directory = await mkdtemp(join(tmpdir(), 'aiao-shell-helper-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'mica-shell');
  await writeFile(path, `#!/bin/sh\nexec '${process.execPath}' '${fileURLToPath(import.meta.url)}' "$@"\n`);
  await chmod(path, 0o755);
  return path;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && !['mount', 'unmount'].includes(process.argv[2])) {
  const [, , rows, columns, file, ...args] = process.argv;
  const say = (text, done) => process.stdout.write(text, done);
  say(`${JSON.stringify({ rows, columns, file, args, cwd: process.cwd(), env: process.env })}\n`);
  const control = new Socket({ fd: 3, readable: true, writable: false });
  control.on('data', data => say(`size ${data}`));
  control.on('close', () => process.exit(0));
  process.stdin.on('data', data => {
    const code = /^exit (\d+)/u.exec(data)?.[1];
    if (code === undefined) return void say(data);
    say('bye\n', () => process.exit(Number(code)));
  });
}
