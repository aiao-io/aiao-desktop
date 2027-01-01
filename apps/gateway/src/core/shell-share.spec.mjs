import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readlink, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { shellHelper } from '../../test/support/shell-helper.mjs';
import { createShellShare } from './shell-share.mjs';

const size = { rows: 24, columns: 80 };

async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'aiao-shell-share-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const helper = await shellHelper(t);
  const share = createShellShare(helper);
  t.after(() => share.set(undefined));
  const folder = async (name, writable = false) => {
    const path = join(root, name);
    await mkdir(path);
    return { path, name, writable };
  };
  return { share, folder, helper };
}

/** 读到 `pattern` 为止；先到的第一行是替身报告自己怎样被启动。 */
function reader(shell) {
  let text = '';
  const waiting = new Set();
  shell.output.on('data', data => {
    text += data;
    for (const check of waiting) check();
  });
  const until = pattern =>
    new Promise(resolve => {
      const check = () => {
        const match = pattern.exec(text);
        if (!match) return;
        waiting.delete(check);
        resolve(match);
      };
      waiting.add(check);
      check();
    });
  return { until, launched: async () => JSON.parse((await until(/^(\{.*\})\n/u))[1]) };
}

test('默认关闭；关闭时打不开', async t => {
  const { share } = await setup(t);
  assert.deepEqual(share.state(), { enabled: false, active: false });
  assert.equal(share.available(), false);
  await assert.rejects(share.open(size));
});

test('整台 Mac：在个人文件夹里运行本人的登录 shell，不套沙盒，也不带上 Mica 自己的环境变量', async t => {
  const { share } = await setup(t);
  process.env.MICA_TEST_SECRET = 'hidden';
  t.after(() => delete process.env.MICA_TEST_SECRET);
  share.set({ scope: 'mac' });
  assert.deepEqual(share.state(), { enabled: true, scope: 'mac', active: false });
  const shell = await share.open({ rows: 31, columns: 97 });
  assert.equal(shell.scope, 'mac');
  assert.equal(share.state().active, true);
  const { launched, until } = reader(shell);
  const { rows, columns, file, args, cwd, env } = await launched();
  assert.deepEqual([rows, columns, file, args], ['31', '97', userInfo().shell || '/bin/zsh', ['-l']]);
  assert.equal(cwd, await realpath(homedir()));
  assert.equal(env.HOME, homedir());
  assert.equal(env.MICA_TEST_SECRET, undefined);
  assert.equal(shell.write('你好\n'), true);
  await until(/你好/u);
  await shell.resize({ rows: 40, columns: 120 });
  await until(/size 40 120\n/u);
  shell.write('exit 7\n');
  await until(/bye/u);
  assert.deepEqual(await shell.finished, { exitCode: 7 });
  assert.equal(share.state().active, false);
});

test('只限共享的文件夹：套上沙盒，用临时主目录，里面有各个文件夹的入口；结束后清掉', async t => {
  const { share, folder } = await setup(t);
  const [docs, code] = [await folder('docs'), await folder('code', true)];
  share.set({ scope: 'folders', folders: [docs, code] });
  const shell = await share.open(size);
  assert.equal(shell.scope, 'folders');
  const { file, args, cwd, env } = await reader(shell).launched();
  assert.equal(file, '/usr/bin/sandbox-exec');
  assert.deepEqual(args.slice(-2), ['/bin/zsh', '-i']);
  for (const value of [`HOME=${cwd}`, `F0=${docs.path}`, `F1=${code.path}`]) assert.ok(args.includes(value), value);
  assert.equal(env.HOME, cwd);
  assert.notEqual(cwd, homedir());
  assert.ok(env.TMPDIR.startsWith(cwd) && env.TMPPREFIX.startsWith(cwd));
  assert.equal(await readlink(join(cwd, 'code')), code.path);
  await shell.close();
  assert.deepEqual(await shell.finished, { exitCode: null });
  assert.equal(existsSync(dirname(cwd)), false);
  assert.equal(existsSync(code.path), true, '只清临时主目录，不动共享的文件夹');
});

test('临时主目录清不掉时，终端照常结束，不影响网关；下次启动再清', async t => {
  const { share, helper } = await setup(t);
  share.set({ scope: 'folders', folders: [] });
  const shell = await share.open(size);
  const { cwd } = await reader(shell).launched();
  /* Go 的模块缓存就是这样：文件夹只读，里面的文件删不掉。 */
  const cache = join(cwd, 'cache');
  await mkdir(cache);
  await writeFile(join(cache, 'a.go'), '');
  await chmod(cache, 0o500);
  shell.write('exit 3\n');
  assert.deepEqual(await shell.finished, { exitCode: 3 });
  await new Promise(setImmediate);
  assert.equal(share.state().active, false);
  const again = await share.open(size);
  await again.close();
  await chmod(cache, 0o700);
  assert.ok(existsSync(cache));

  /* 名字里是创建它的进程；那个进程已经不在，就是上次留下的。 */
  const left = join(tmpdir(), `mica-terminal-${spawnSync(process.execPath, ['-e', '']).pid}-left`);
  await mkdir(join(left, 'home'), { recursive: true });
  const next = createShellShare(helper);
  next.set({ scope: 'folders', folders: [] });
  await (await next.open(size)).close();
  assert.equal(existsSync(left), false);
  assert.ok(existsSync(cache), '还在运行的进程用的不能清');
  await rm(dirname(cwd), { recursive: true });
});

test('已经不在原处的文件夹不放行，其余照常', async t => {
  const { share, folder } = await setup(t);
  const [kept, gone] = [await folder('kept'), await folder('gone')];
  share.set({ scope: 'folders', folders: [kept, gone] });
  await rm(gone.path, { recursive: true });
  const shell = await share.open(size);
  const { args } = await reader(shell).launched();
  assert.ok(args.includes(`F0=${kept.path}`));
  assert.ok(!args.some(value => value.includes(gone.path)));
});

test('关闭、收窄范围、移除文件夹或改成只读，正在用的终端当场结束；放宽不打断', async t => {
  const { share, folder } = await setup(t);
  const [docs, code] = [await folder('docs'), await folder('code', true)];
  const both = { scope: 'folders', folders: [docs, code] };
  const narrower = [
    [both, undefined],
    [both, { scope: 'folders', folders: [docs] }],
    [both, { scope: 'folders', folders: [docs, { ...code, writable: false }] }],
    [both, { scope: 'folders', folders: [docs, code, { ...code, path: join(code.path, 'vendor'), writable: false }] }],
    [{ scope: 'mac' }, both]
  ];
  for (const [before, next] of narrower) {
    share.set(before);
    const shell = await share.open(size);
    await reader(shell).launched();
    share.set(next);
    assert.deepEqual(await shell.finished, { exitCode: null, stopped: true });
  }
  share.set(both);
  const shell = await share.open(size);
  const { launched, until } = reader(shell);
  await launched();
  const inner = { ...docs, path: join(docs.path, 'inner') };
  share.set({ scope: 'folders', folders: [docs, code, inner] });
  share.set({ scope: 'folders', folders: [{ ...docs, writable: true }, code, await folder('more')] });
  shell.write('still here\n');
  await until(/still here/u);
  share.set({ scope: 'mac' });
  shell.write('whole mac\n');
  await until(/whole mac/u);
  assert.equal(share.state().active, true);
  await shell.close();
  assert.deepEqual(await shell.finished, { exitCode: null }, '是用户关的，不是放宽时被结束的');
});

test('开启途中被关闭，这次就不算打开', async t => {
  const { share } = await setup(t);
  share.set({ scope: 'folders', folders: [] });
  const opening = share.open(size);
  share.set(undefined);
  await assert.rejects(opening);
  assert.equal(share.state().active, false);
});

test('一次只开一个；终端程序启动不了时报错，不留下占用', async t => {
  const { share } = await setup(t);
  share.set({ scope: 'mac' });
  const shell = await share.open(size);
  await assert.rejects(share.open(size));
  await shell.close();
  await shell.finished;

  const broken = createShellShare('/nonexistent/mica-shell');
  broken.set({ scope: 'folders', folders: [] });
  await assert.rejects(broken.open(size));
  assert.equal(broken.state().active, false);
});
