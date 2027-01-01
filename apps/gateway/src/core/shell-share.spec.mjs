import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises';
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

/** 记下要求卸载的位置，其余照常交给替身。 */
async function recording(helper, log) {
  const path = `${log}.sh`;
  await writeFile(path, `#!/bin/sh\n[ "$1" = unmount ] && echo "$2" >> '${log}'\nexec '${helper}' "$@"\n`);
  await chmod(path, 0o755);
  return path;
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

  /* 名字里是创建它的进程；还在运行，就不是上次留下的。 */
  const next = createShellShare(helper);
  next.set({ scope: 'folders', folders: [] });
  await (await next.open(size)).close();
  assert.ok(existsSync(cache), '还在运行的进程用的不能清');
  await rm(dirname(cwd), { recursive: true });
});

test('启动时只清自己上次留下的临时主目录，名字相近的都不动，也不跟着链接走', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'aiao-shell-sweep-')));
  const before = process.env.TMPDIR;
  process.env.TMPDIR = root;
  t.after(async () => {
    /* Linux 上通常没有这个变量，赋成 undefined 会变成一个叫 undefined 的路径。 */
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
    await rm(root, { recursive: true, force: true });
  });
  const { pid } = spawnSync(process.execPath, ['-e', '']);
  const place = (...names) => mkdir(join(root, ...names), { recursive: true });
  await place(`mica-terminal-${pid}-AbCdEf`, 'home');
  await writeFile(join(root, `mica-terminal-${pid}-AbCdEf`, 'home.sparseimage'), '');
  await place('elsewhere', 'home');
  await place('mica-terminal-verify-AbCdEf', 'home');
  await place(`mica-terminal-${pid}-Mixed1`, 'notes');
  await place(`mica-terminal-${pid}-Linked`);
  await symlink(join(root, 'elsewhere'), join(root, `mica-terminal-${pid}-Linked`, 'home'));
  await symlink(join(root, 'elsewhere'), join(root, `mica-terminal-${pid}-Direct`));
  await writeFile(join(root, 'mica-terminal-notes.txt'), 'keep');
  await writeFile(join(root, `mica-terminal-${pid}-Plain1`), 'keep');
  const kept = (await readdir(root)).filter(name => !name.endsWith('AbCdEf') || name.includes('verify'));

  const helper = await shellHelper(t);
  const log = join(root, 'unmounted.txt');
  const share = createShellShare(await recording(helper, log));
  share.set({ scope: 'folders', folders: [] });
  await (await share.open(size)).close();
  const left = (await readdir(root)).filter(name => name.startsWith('mica-terminal-') || name === 'elsewhere');
  assert.deepEqual(left.sort(), kept.sort());
  assert.ok(existsSync(join(root, 'elsewhere', 'home')));
  const touched = (await readFile(log, 'utf8')).trim().split('\n');
  assert.ok(!touched.some(path => /Linked|Direct|verify|Mixed1/u.test(path)), '不能卸载链接指向的卷');
});

test('已经不在原处的文件夹不放行，其余照常', async t => {
  const { share, folder } = await setup(t);
  const [kept, gone, refused] = await Promise.all(['kept', 'gone', 'refused'].map(name => folder(name, true)));
  /* 没有授权的文件夹还在原处，也不能放行。 */
  share.set({ scope: 'folders', folders: [kept, gone, { ...refused, unusable: true }] });
  await rm(gone.path, { recursive: true });
  const shell = await share.open(size);
  const { args, cwd } = await reader(shell).launched();
  const rules = args.at(-3);
  for (const { path, name } of [gone, refused]) {
    const [parameter] = args.find(value => value.endsWith(`=${path}`) && value.startsWith('F')).split('=');
    assert.ok(!rules.includes(`(allow file-read* (subpath (param "${parameter}")))`), name);
    assert.ok(rules.includes(`(deny file-write* (subpath (param "${parameter}")))`), name);
  }
  const entries = (await readdir(cwd)).filter(name => !name.startsWith('.'));
  assert.deepEqual(entries, ['kept']);
});

test('里层只读的文件夹只改了大小写，再开终端时仍按只读', async t => {
  const { share, folder } = await setup(t);
  const code = await folder('code', true);
  const vendor = { path: join(code.path, 'vendor'), name: 'vendor', writable: false };
  await mkdir(vendor.path);
  share.set({ scope: 'folders', folders: [code, vendor] });
  await rename(vendor.path, join(code.path, 'VENDOR'));
  const shell = await share.open(size);
  const { args } = await reader(shell).launched();
  assert.ok(args.includes(`F1=${vendor.path}`));
  assert.ok(args.at(-3).includes('(deny file-write* (subpath (param "F1")))'));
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
    [both, { scope: 'folders', folders: [docs, { ...code, unusable: true }] }],
    [both, { scope: 'folders', folders: [docs, code, { ...code, path: join(code.path, 'gone'), unusable: true }] }],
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
  share.set({ scope: 'folders', folders: [docs, code, { ...inner, unusable: true }] });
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
