import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gitHome, gitRemote, marker } from '../../test/support/git-remote.mjs';
import { startLoopback } from './loopback.mjs';
import { inspectFolder } from './shared-folders.mjs';
import { createShared } from './shared.mjs';

const origin = 'http://127.0.0.1:4411';

/** 共享一个文件夹、开网关并配对，返回调用 Git 接口的函数。 */
async function connect(t, root, options, writable = true) {
  const folder = await inspectFolder(root);
  const folders = createShared(options);
  /** `inner` 是另外共享的里层文件夹。 */
  const share = (writable, ...inner) => folders.set([{ ...folder, writable }, ...inner]);
  share(writable);
  const gateway = await startLoopback(origin, { cwd: '.', env: {}, folders });
  t.after(() => gateway.close());
  const headers = { origin, Authorization: `Bearer ${gateway.issue()}` };
  const { token } = await (await fetch(`${gateway.url}/pair`, { method: 'POST', headers })).json();
  /** `signal` 用来模拟桌面断开。 */
  const call = async (name, body = {}, { signal } = {}) => {
    const response = await fetch(`${gateway.url}/files/v1/git/${name}`, {
      method: 'POST',
      headers: { origin, Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ share: folder.id, path: '', ...body }),
      signal
    });
    return { status: response.status, body: await response.json() };
  };
  return { share, call };
}

async function start(t, { writable = true, config, env, networkMs, programs, repository = true } = {}) {
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'aiao-shared-git-')));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const machine = gitHome(outside, config);
  const root = join(outside, 'project');
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'README.md'), 'one\ntwo\nthree\n');
  const git = (...args) => machine.git(root, ...args);
  if (repository) {
    git('init', '--quiet');
    git('add', '.');
    git('commit', '--quiet', '--message', 'first');
  }
  const { share, call } = await connect(t, root, { env: { ...machine.env, ...env }, networkMs, programs }, writable);
  const ok = async (name, body) => {
    const { status, body: value } = await call(name, body);
    assert.ok(status < 300, `${name}: ${status} ${JSON.stringify(value)}`);
    return value;
  };
  const fails = async (name, body, error) => {
    const { status, body: value } = await call(name, body);
    assert.deepEqual([name, value], [name, { error }]);
    assert.ok(status >= 400);
  };
  const write = (path, text) => writeFile(join(root, path), text);
  return { outside, root, machine, git, share, call, ok, fails, write };
}

const change = ({ path, from, index, worktree, blocked }) =>
  [`${index}${worktree}`, path, from, blocked].filter(Boolean).join(' ');
const changes = status => status.changes.map(change);

test('初始化出可用的仓库，默认分支按那台电脑的设置；已在仓库里时拒绝', async t => {
  const { root, git, ok, fails, call } = await start(t, { repository: false });
  assert.deepEqual(await ok('repository'), { repository: null });
  await fails('status', {}, 'not_repository');
  const { status, body } = await call('init');
  assert.equal(status, 201);
  assert.equal(body.branch, 'trunk');
  assert.equal(body.head, null);
  assert.deepEqual(changes(body), ['.? README.md']);
  assert.deepEqual((await readdir(root)).sort(), ['.git', 'README.md', 'src']);
  assert.equal(await readFile(join(root, 'README.md'), 'utf8'), 'one\ntwo\nthree\n');
  assert.equal(git('branch', '--show-current').trim(), 'trunk');
  await fails('init', {}, 'exists');
  await fails('init', { path: 'src' }, 'exists');
  assert.deepEqual(await ok('repository', { path: 'src' }), { repository: { path: '', branch: 'trunk' } });

  /* 第一次提交之前也能暂存、取消暂存和提交。 */
  await ok('stage', { files: ['README.md'] });
  await ok('unstage', { files: ['README.md'] });
  const staged = await ok('stage', { files: ['README.md'] });
  assert.deepEqual(changes(staged), ['A. README.md']);
  assert.deepEqual(await ok('log'), { commits: [], more: false });
  await ok('commit', { message: '第一次提交', staged: staged.staged });
  assert.equal(git('log', '--format=%an <%ae> %s').trim(), '远程作者 <author@example.com> 第一次提交');
});

/** 编辑器用的文件清单，地址在 `git/` 外面。 */
const TREE = '../tree';

test('给编辑器的文件清单不含被忽略的、凭据和链接，子文件夹只列里面的', async t => {
  const { root, git, ok, fails, write } = await start(t);
  await write('.gitignore', 'dist/\n*.log\n');
  await write('src/main.ts', 'export {};\n');
  await write('src/-odd [name].ts', '1\n');
  git('add', '.');
  git('commit', '--quiet', '--message', 'second');
  await mkdir(join(root, 'dist'));
  await write('dist/bundle.js', 'x'.repeat(5000));
  await write('debug.log', 'log\n');
  await write('src/new.ts', 'new\n');
  await write('.env', 'TOKEN=1\n');
  await write('server.key', '-----BEGIN PRIVATE KEY-----');
  await symlink('README.md', join(root, 'link'));
  await mkdir(join(root, 'nested'));
  git('init', '--quiet', 'nested');
  await writeFile(join(root, 'nested/inside.txt'), 'other repository\n');
  await rm(join(root, 'README.md'));

  const all = await ok(TREE);
  assert.deepEqual(all.repository, { path: '', branch: 'trunk' });
  const listed = all.files.map(({ path }) => path).sort();
  assert.deepEqual(listed, ['.gitignore', 'src/-odd [name].ts', 'src/main.ts', 'src/new.ts']);
  assert.deepEqual([all.count, all.skipped, all.partial], [4, 4, false]);
  assert.deepEqual(all.largest, { path: '.gitignore', size: 12 });
  assert.equal(all.bytes, 12 + 2 + 11 + 4);
  assert.equal(git('status', '--porcelain', '--', 'src'), '?? src/new.ts\n', '列清单不改动仓库');

  const inside = await ok(TREE, { path: 'src' });
  assert.deepEqual(inside.repository, { path: '', branch: 'trunk' });
  assert.deepEqual(inside.files.map(({ path }) => path).sort(), ['-odd [name].ts', 'main.ts', 'new.ts']);

  const over = await ok(TREE, { limit: 3 });
  assert.deepEqual([over.files, over.count, over.bytes], [[], 4, all.bytes], '超过上限时只说明实际数量和大小');
  await fails(TREE, { limit: 0 }, 'invalid');
  await fails(TREE, { limit: 10_001 }, 'invalid');
  await fails(TREE, { extra: 1 }, 'invalid');
  await fails(TREE, { path: '../outside' }, 'invalid');
});

test('不是仓库，或那台电脑的 Git 用不了时，清单是文件夹里的全部文件', async t => {
  const plain = await start(t, { repository: false });
  await plain.write('.npmrc', 'token\n');
  await plain.write('src/a.ts', 'a\n');
  const all = await plain.ok(TREE);
  assert.deepEqual([all.repository, all.problem], [null, undefined]);
  assert.deepEqual(all.files.map(({ path }) => path).sort(), ['README.md', 'src/a.ts']);
  assert.equal(all.skipped, 1);

  const without = await start(t, { env: { PATH: '/nonexistent' }, programs: [] });
  const listed = await without.ok(TREE);
  assert.deepEqual([listed.repository, listed.problem], [null, 'git_missing']);
  assert.deepEqual(
    listed.files.map(({ path }) => path),
    ['README.md']
  );
  assert.equal(listed.skipped, 0, '.git 不算没载入的文件');
});

test('没有 Git 或版本太旧时说明原因，不留下半个仓库，也不碰会弹安装窗口的程序', async t => {
  const empty = await mkdtemp(join(tmpdir(), 'aiao-no-git-'));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const old = join(empty, 'old');
  await mkdir(old);
  await writeFile(join(old, 'git'), '#!/bin/sh\necho git version 2.30.1\n');
  await chmod(join(old, 'git'), 0o755);
  const { root, fails } = await start(t, { repository: false, env: { PATH: old } });
  await fails('init', {}, 'git_outdated');
  assert.deepEqual((await readdir(root)).sort(), ['README.md', 'src']);

  /* macOS 的 /usr/bin/git 一直在，没装开发工具时只会弹窗；Linux 上换成一个空文件夹。 */
  const PATH = process.platform === 'darwin' ? '/usr/bin' : join(empty, 'none');
  const missing = await start(t, { repository: false, env: { PATH, DEVELOPER_DIR: empty }, programs: [] });
  await missing.fails('init', {}, 'git_missing');
  assert.deepEqual((await readdir(missing.root)).sort(), ['README.md', 'src']);
  missing.git('init', '--quiet');
  await missing.fails('status', {}, 'git_missing');
  assert.deepEqual(await missing.ok('repository'), { repository: { path: '', branch: 'trunk' } });
});

test('共享文件夹里的同名程序不会被当成 Git 运行', async t => {
  const { outside, root, machine } = await start(t);
  const { marks, program } = marker(outside);
  const bin = join(root, 'node_modules/.bin');
  await mkdir(bin, { recursive: true });
  for (const name of ['git', 'ssh', 'sh']) program(join(bin, name), name);
  const { call } = await connect(t, root, { env: { ...machine.env, PATH: `${bin}:.:${machine.env.PATH}` } });
  assert.equal((await call('status')).status, 200);
  assert.deepEqual(await readdir(marks), []);
});

test('状态、差异与在那台电脑上直接运行 Git 一致；凭据只有名字', async t => {
  const { root, git, ok, fails, write } = await start(t);
  await Promise.all([
    write('src/keep.txt', Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n')),
    write('src/旧 名字.txt', 'renamed content that is long enough\nto be found again\n'),
    write('gone.txt', 'gone\n'),
    write('image.bin', Buffer.from([0, 1, 2, 3])),
    write('.env', 'SECRET=old\n'),
    write('server.key', 'old private key'),
    write('.gitignore', 'ignored/\n')
  ]);
  git('add', '--all');
  git('commit', '--quiet', '--message', 'second');
  git('mv', 'src/旧 名字.txt', 'src/新 名字.txt');
  await rm(join(root, 'gone.txt'));
  await write('src/keep.txt', Array.from({ length: 40 }, (_, i) => `line ${i === 20 ? 'x' : i}`).join('\n'));
  await write('README.md', 'one\nTWO\nthree\n');
  git('add', 'README.md');
  await write('README.md', 'one\nTWO\nthree\nfour\n');
  await write('image.bin', Buffer.from([0, 9, 9]));
  await write('.env', 'SECRET=new\n');
  await rm(join(root, 'server.key'));
  await write('中文 & 空格.txt', '新的\n');
  await mkdir(join(root, 'ignored'));
  await write('ignored/x.txt', '');

  const status = await ok('status');
  assert.deepEqual(
    changes(status).sort(),
    [
      '.D gone.txt',
      '.D server.key locked',
      '.M .env locked',
      '.M image.bin',
      '.M src/keep.txt',
      '.? 中文 & 空格.txt',
      'MM README.md',
      'R. src/新 名字.txt src/旧 名字.txt'
    ].sort()
  );
  const expected = git('status', '--porcelain', '-z', '--untracked-files=all').split('\0').filter(Boolean);
  assert.equal(status.total, expected.filter(line => line !== 'src/旧 名字.txt').length);
  assert.equal(status.branch, 'trunk');
  assert.equal(status.head, git('rev-parse', 'HEAD').trim());

  const patch = async (file, staged) => (await ok('diff', { file, staged })).patch;
  assert.equal(await patch('src/keep.txt'), git('diff', '--', 'src/keep.txt'));
  assert.equal(await patch('README.md', true), git('diff', '--cached', '--', 'README.md'));
  assert.equal(await patch('README.md'), git('diff', '--', 'README.md'));
  assert.equal(await patch('gone.txt'), git('diff', '--', 'gone.txt'));
  assert.equal(await patch('src/新 名字.txt', true), git('diff', '--cached', '-M', '--', 'src'));
  assert.match(await patch('中文 & 空格.txt'), /@@ -0,0 \+1 @@\n\+新的\n$/u);
  const { binary, sizes } = await ok('diff', { file: 'image.bin' });
  assert.deepEqual([binary, sizes], [true, [4, 3]]);
  /* 上下文放到最大，就能拼出两边的完整内容。 */
  const whole = await ok('diff', { file: 'src/keep.txt', context: 1_000_000 });
  assert.equal(whole.patch.split('\n').filter(line => /^[ +]line/u.test(line)).length, 40);
  for (const file of ['.env', 'server.key']) await fails('diff', { file }, 'locked');
  await fails('diff', { file: 'src/keep.txt', staged: true }, 'conflict');
  await fails('diff', { file: '../secret' }, 'conflict');
  await fails('diff', { file: 'README.md', context: -1 }, 'invalid');
});

test('凭据文件按磁盘认名字的规则核对，Git 里也只有名字', async t => {
  const { git, ok, fails, write, root } = await start(t);
  const odd = 'credential\u017f.json';
  const before = (await ok(TREE)).count;
  await write(odd, 'secret\n');
  const row = (await ok('status')).changes.find(({ path }) => path === odd);
  assert.equal(row.blocked, 'locked');
  await fails('diff', { file: odd }, 'locked');
  await fails('stage', { files: [odd] }, 'locked');
  await fails('discard', { files: [{ path: odd, version: row.version }] }, 'locked');
  const { count, skipped, files } = await ok(TREE);
  assert.deepEqual([count, skipped, files.some(({ path }) => path === odd)], [before, 1, false]);
  git('add', '--all');
  await fails('diff', { file: odd, staged: true }, 'locked');
  assert.equal(await readFile(join(root, odd), 'utf8'), 'secret\n');
});

test('暂存、取消暂存和放弃改动只影响选中的文件，并核对用户看到的版本', async t => {
  const { root, git, ok, fails, write } = await start(t);
  await write('src/b.txt', 'b\n');
  await write('c.txt', 'c\n');
  await write('.env', 'SECRET=1\n');
  git('add', 'src/b.txt', 'c.txt');
  git('commit', '--quiet', '--message', 'more');
  await write('src/b.txt', 'b2\n');
  await write('README.md', 'changed\n');
  await rm(join(root, 'c.txt'));
  await write('*.txt', 'star\n');
  await write('-n', 'dash\n');

  assert.deepEqual(
    changes(await ok('stage', { files: ['*.txt', '-n', 'c.txt'] })).sort(),
    ['.M README.md', '.M src/b.txt', '.? .env locked', 'A. *.txt', 'A. -n', 'D. c.txt'].sort()
  );
  await fails('stage', { files: ['.env'] }, 'locked');
  await fails('stage', { files: ['*.txt'] }, 'conflict');
  await fails('stage', { files: [] }, 'invalid');
  await fails('unstage', { files: ['README.md'] }, 'conflict');
  assert.ok(changes(await ok('unstage', { files: ['*.txt', 'c.txt'] })).includes('.? *.txt'));

  const status = await ok('status');
  const version = path => status.changes.find(found => found.path === path).version;
  await write('README.md', 'changed again\n');
  await fails('discard', { files: [{ path: 'README.md', version: version('README.md') }] }, 'conflict');
  assert.equal(await readFile(join(root, 'README.md'), 'utf8'), 'changed again\n');
  await fails('discard', { files: [{ path: '.env', version: version('.env') }] }, 'locked');
  const after = await ok('discard', {
    files: ['src/b.txt', '*.txt', 'c.txt'].map(path => ({ path, version: version(path) }))
  });
  assert.deepEqual(changes(after).sort(), ['.? .env locked', '.M README.md', 'A. -n']);
  assert.equal(await readFile(join(root, 'src/b.txt'), 'utf8'), 'b\n');
  assert.equal(await readFile(join(root, 'c.txt'), 'utf8'), 'c\n');
  assert.equal(await readFile(join(root, '.env'), 'utf8'), 'SECRET=1\n');

  /* 改名在暂存区里是两处改动，一起退回。 */
  git('mv', 'src/b.txt', 'src/moved.txt');
  assert.ok(changes(await ok('unstage', { files: ['src/moved.txt'] })).includes('.D src/b.txt'));
});

test('提交核对用户看到的暂存内容；没设置身份时拒绝，不编造作者', async t => {
  const { git, ok, fails, write } = await start(t);
  const clean = await ok('status');
  await fails('commit', { message: 'x', staged: clean.staged }, 'nothing');
  await write('README.md', 'second\n');
  const seen = await ok('stage', { files: ['README.md'] });
  await write('other.txt', 'by someone else\n');
  git('add', 'other.txt');
  await fails('commit', { message: 'x', staged: seen.staged }, 'conflict');
  await fails('commit', { message: '  \n', staged: seen.staged }, 'invalid');
  const { staged } = await ok('status');
  const message = '标题：中文\n\n# 井号开头的一行也保留\n--amend\n';
  const done = await ok('commit', { message, staged });
  assert.deepEqual(done.changes, []);
  assert.equal(git('log', '-1', '--format=%B').trim(), message.trim());
  assert.equal(git('rev-list', '--count', 'HEAD').trim(), '2');

  const nobody = await start(t, { config: '', repository: false });
  await nobody.ok('init');
  const ready = await nobody.ok('stage', { files: ['README.md'] });
  await nobody.fails('commit', { message: 'x', staged: ready.staged }, 'identity');
  assert.throws(() => nobody.git('rev-parse', 'HEAD'));
  /* 仓库自己的身份优先于那台电脑的默认身份。 */
  nobody.git('config', 'user.name', '仓库作者');
  nobody.git('config', 'user.email', 'repo@example.com');
  await nobody.ok('commit', { message: 'x', staged: ready.staged });
  assert.equal(nobody.git('log', '--format=%an').trim(), '仓库作者');
});

test('历史与 git log 一致；新建和切换分支，会覆盖改动时拒绝', async t => {
  const { root, git, ok, fails, write } = await start(t);
  for (let index = 0; index < 5; index++) git('commit', '--quiet', '--allow-empty', '--message', `提交 ${index}`);
  const first = await ok('log', { limit: 4 });
  const rest = await ok('log', { limit: 4, skip: 4 });
  assert.deepEqual([first.more, rest.more], [true, false]);
  assert.equal(
    [...first.commits, ...rest.commits]
      .map(({ id, author, date, subject }) => [id, author, date, subject].join('|'))
      .join('\n'),
    git('log', '--format=%H|%an|%aI|%s').trim()
  );

  assert.equal((await ok('switch', { branch: '功能/一', create: true })).branch, '功能/一');
  await write('README.md', 'on feature\n');
  await write('new.txt', 'tracked here\n');
  await ok('stage', { files: ['README.md', 'new.txt'] });
  await ok('commit', { message: 'feature', staged: (await ok('status')).staged });
  assert.equal((await ok('switch', { branch: 'trunk' })).branch, 'trunk');
  assert.deepEqual(await ok('branches'), { branches: ['trunk', '功能/一'] });
  assert.equal(await readFile(join(root, 'README.md'), 'utf8'), 'one\ntwo\nthree\n');

  await write('README.md', 'not committed\n');
  await fails('switch', { branch: '功能/一' }, 'dirty');
  assert.equal(await readFile(join(root, 'README.md'), 'utf8'), 'not committed\n');
  git('checkout', '--quiet', '--', 'README.md');
  /* 被忽略的文件平时会被直接覆盖，这里也拒绝。 */
  await write('.git/info/exclude', 'new.txt\n');
  await write('new.txt', 'mine\n');
  await fails('switch', { branch: '功能/一' }, 'dirty');
  assert.equal(await readFile(join(root, 'new.txt'), 'utf8'), 'mine\n');

  await fails('switch', { branch: '功能/一', create: true }, 'exists');
  await fails('switch', { branch: 'nothing' }, 'missing');
  for (const branch of ['--detach', '-c', '@{-1}', 'HEAD', 'a..b', 'refs/heads/trunk', '', 7])
    await fails('switch', { branch, create: true }, 'invalid');
  assert.deepEqual(await ok('branches'), { branches: ['trunk', '功能/一'] });
});

test('抓取、拉取和推送用那台电脑的凭据完成；分叉时停下，不合并也不强推', async t => {
  const { outside, root, machine, git, ok, fails, write } = await start(t);
  const remote = await gitRemote(t, outside, machine);
  const { url, path } = remote.create('site.git');
  assert.equal((await ok('status')).remote, null);
  await fails('push', { branch: 'trunk' }, 'no_remote');
  await fails('fetch', {}, 'no_remote');
  /* 凭据写在本人的设置里，由那里登记的程序给出；网址里也带一份，不能出现在任何回应里。 */
  const helper = join(outside, 'home', 'helper');
  await writeFile(helper, '#!/bin/sh\n[ "$1" = get ] && printf "username=me\\npassword=s3cret-pass\\n"\nexit 0\n');
  await chmod(helper, 0o755);
  execFileSync('git', ['config', '--global', 'credential.helper', helper], { env: machine.env });
  remote.mode = 'login';
  git('remote', 'add', 'origin', url.replace('http://', 'http://me@'));

  await fails('push', { branch: 'other' }, 'conflict');
  const pushed = await ok('push', { branch: 'trunk' });
  assert.deepEqual([pushed.upstream, pushed.ahead, pushed.behind, pushed.remote], ['origin/trunk', 0, 0, 'origin']);
  assert.equal(machine.git(path, 'rev-parse', 'trunk'), git('rev-parse', 'HEAD'));
  assert.ok(remote.authorization.some(value => value.startsWith('Basic ')));

  const other = join(outside, 'other');
  remote.mode = 'open';
  await machine.connect(outside, 'clone', '--quiet', url, other);
  const commitThere = async (name, text) => {
    await writeFile(join(other, name), text);
    machine.git(other, 'add', '.');
    machine.git(other, 'commit', '--quiet', '--message', `${name} from there`);
    await machine.connect(other, 'push', '--quiet');
  };
  await commitThere('there.txt', 'there\n');
  const fetched = await ok('fetch');
  assert.deepEqual([fetched.ahead, fetched.behind], [0, 1]);
  await assert.rejects(lstat(join(root, 'there.txt')));
  await write('there.txt', 'mine, not committed\n');
  await fails('pull', { branch: 'trunk' }, 'dirty');
  assert.equal(await readFile(join(root, 'there.txt'), 'utf8'), 'mine, not committed\n');
  await rm(join(root, 'there.txt'));
  const pulled = await ok('pull', { branch: 'trunk' });
  assert.deepEqual([pulled.ahead, pulled.behind], [0, 0]);
  assert.equal(await readFile(join(root, 'there.txt'), 'utf8'), 'there\n');

  await commitThere('again.txt', 'again\n');
  await write('README.md', 'mine\n');
  const { staged } = await ok('stage', { files: ['README.md'] });
  await ok('commit', { message: 'mine', staged });
  const [mine, theirs] = [git('rev-parse', 'HEAD'), machine.git(path, 'rev-parse', 'trunk')];
  await fails('push', { branch: 'trunk' }, 'diverged');
  await fails('pull', { branch: 'trunk' }, 'diverged');
  assert.deepEqual([git('rev-parse', 'HEAD'), machine.git(path, 'rev-parse', 'trunk')], [mine, theirs]);
  const status = await ok('status');
  assert.deepEqual([status.ahead, status.behind], [1, 1]);
  assert.doesNotMatch(JSON.stringify(status), /s3cret|me@|127\.0\.0\.1/u);

  /* 仓库设置里的强推规则、镜像和别的目标都不生效。 */
  git('config', 'remote.origin.push', '+refs/heads/*:refs/heads/*');
  git('config', 'push.followTags', 'true');
  await fails('push', { branch: 'trunk' }, 'diverged');
  git('config', '--unset', 'remote.origin.push');
  await ok('switch', { branch: 'topic', create: true });
  git('branch', '--set-upstream-to', 'origin/trunk');
  await fails('push', { branch: 'topic' }, 'upstream_name');
  git('branch', '--unset-upstream');
  assert.equal((await ok('push', { branch: 'topic' })).upstream, 'origin/topic');
});

test('需要登录、远端没有响应或桌面断开时按时结束，不留下 Git 进程', async t => {
  const { outside, machine, git, call, ok, fails } = await start(t, { networkMs: 2000 });
  const remote = await gitRemote(t, outside, machine);
  const { url } = remote.create('site.git');
  git('remote', 'add', 'origin', url.replace('http://', 'http://user:s3cret-pass@'));
  remote.mode = 'login';
  git('remote', 'set-url', 'origin', url);
  await fails('push', { branch: 'trunk' }, 'auth');
  await fails('fetch', {}, 'auth');

  const running = () =>
    execFileSync('ps', ['-Ao', 'pid,command'], { encoding: 'utf8' })
      .split('\n')
      .filter(line => line.includes(outside) || line.includes(remote.origin));
  remote.mode = 'silent';
  const started = Date.now();
  const { status, body } = await call('push', { branch: 'trunk' });
  assert.deepEqual([status, body], [504, { error: 'timeout' }]);
  assert.ok(Date.now() - started < 5000);
  assert.deepEqual(running(), []);

  const leaving = new AbortController();
  const seen = remote.requests;
  const pending = call('fetch', {}, { signal: leaving.signal });
  while (remote.requests === seen) await new Promise(resolve => setTimeout(resolve, 10));
  assert.notDeepEqual(running(), []);
  leaving.abort();
  await assert.rejects(pending);
  for (let index = 0; running().length && index < 100; index++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(running(), []);

  git('remote', 'set-url', 'origin', 'http://127.0.0.1:9/none.git');
  await fails('fetch', {}, 'unreachable');
  for (const address of [join(outside, 'remotes/site.git'), `ext::sh -c touch% ${join(outside, 'ran')}`]) {
    git('remote', 'set-url', 'origin', address);
    await fails('fetch', {}, 'unsupported');
  }
  assert.ok(!(await readdir(outside)).includes('ran'));
  assert.equal((await ok('status')).branch, 'trunk');
});

test('仓库指定的程序一次都不运行，提交钩子、过滤器、签名和外部差异都不例外', async t => {
  const { outside, root, machine, git, ok, fails, write } = await start(t);
  const { marks, program } = marker(outside);
  const remote = await gitRemote(t, outside, machine);
  const { url } = remote.create('site.git');
  await mkdir(join(root, '.husky'));
  await mkdir(join(root, 'tools'));
  await write('data.big', 'raw\n');
  git('remote', 'add', 'origin', url);
  git('add', '--all');
  git('commit', '--quiet', '--message', 'data');
  git('branch', 'plain');

  const hooks = [
    'pre-commit',
    'prepare-commit-msg',
    'commit-msg',
    'post-commit',
    'post-checkout',
    'post-merge',
    'pre-push',
    'reference-transaction',
    'post-index-change',
    'pre-auto-gc',
    'post-rewrite'
  ];
  for (const name of hooks) {
    program(join(root, '.git/hooks', name), `hook-${name}`);
    program(join(root, '.husky', name), `husky-${name}`);
  }
  const tool = name => program(join(root, 'tools', name), name);
  const settings = {
    'core.hooksPath': '.husky',
    'hook.a.b.command': tool('config-hook'),
    'core.fsmonitor': tool('fsmonitor'),
    'core.pager': tool('pager'),
    'core.editor': tool('editor'),
    'core.askPass': tool('askpass'),
    /* 标记程序会照原样回传输入，冒充 SSH 时两边会一直互等，所以不给它输入。 */
    'core.sshCommand': `${tool('ssh')} </dev/null`,
    'core.alternateRefsCommand': tool('alternates'),
    'credential.helper': `!${tool('credential')}`,
    [`credential.${remote.origin}.helper`]: `!${tool('credential-url')}`,
    'diff.external': tool('external-diff'),
    'diff.words.command': tool('driver-diff'),
    'diff.words.textconv': tool('textconv'),
    'filter.big.clean': tool('clean'),
    'filter.big.smudge': tool('smudge'),
    'filter.big.process': tool('process'),
    'filter.big.required': 'true',
    'gpg.program': tool('gpg'),
    'commit.gpgSign': 'true',
    'push.gpgSign': 'if-asked',
    'log.showSignature': 'true',
    'merge.verifySignatures': 'false'
  };
  for (const [key, value] of Object.entries(settings)) git('config', key, value);
  for (const event of ['pre-commit', 'post-commit', 'pre-push', 'post-checkout', 'reference-transaction'])
    git('config', '--add', 'hook.a.b.event', event);
  /* 上面准备时本人自己的 Git 会运行它们，清掉再开始看。 */
  await write('.gitattributes', '*.big filter=big\n*.md diff=words\n');
  await write('README.md', 'ONE\ntwo\nthree\n');
  await write('data.big', 'changed\n');
  await write('src/new.md', 'new\n');
  await rm(marks, { recursive: true, force: true });
  await mkdir(marks);

  await ok('repository');
  const status = await ok('status');
  assert.deepEqual(
    changes(status).filter(line => /big|md/u.test(line)),
    ['.M README.md', '.M data.big filtered', '.? src/new.md']
  );
  await ok('diff', { file: 'README.md' });
  await ok('diff', { file: 'src/new.md' });
  await fails('diff', { file: 'data.big' }, 'filtered');
  await fails('stage', { files: ['data.big'] }, 'filtered');
  await fails('discard', { files: [status.changes.find(({ path }) => path === 'data.big')] }, 'filtered');
  await ok('stage', { files: ['src/new.md'] });
  await ok('unstage', { files: ['src/new.md'] });
  await ok('stage', { files: ['src/new.md', '.gitattributes'] });
  await ok('diff', { file: 'src/new.md', staged: true });
  const readme = status.changes.find(({ path }) => path === 'README.md');
  await ok('discard', { files: [{ path: 'README.md', version: readme.version }] });
  await ok('commit', { message: 'without hooks', staged: (await ok('status')).staged });
  await ok('log');
  await ok('branches');
  await ok('switch', { branch: 'topic', create: true });
  await ok('push', { branch: 'topic' });
  await ok('fetch');
  await ok('pull', { branch: 'topic' });
  remote.mode = 'login';
  await fails('push', { branch: 'topic' }, 'auth');
  /* 走 SSH 时用系统的 ssh，不用仓库指定的那个；这个端口没有服务，马上就会失败。 */
  git('remote', 'set-url', 'origin', 'ssh://nobody@127.0.0.1:9/site.git');
  await fails('fetch', {}, 'unreachable');
  git('remote', 'set-url', 'origin', url);
  remote.mode = 'open';
  await fails('switch', { branch: 'none' }, 'missing');
  assert.deepEqual(await readdir(marks), []);
  const [commit] = git('cat-file', 'commit', 'HEAD').split('\n\n');
  assert.doesNotMatch(commit, /gpgsig/u);

  /* 换过去会改写要过滤的文件时停下，免得写出没处理过的内容。 */
  const content = await readFile(join(root, 'data.big'), 'utf8');
  const owner = ['-c', 'filter.big.required=false', '-c', 'commit.gpgSign=false'];
  git('config', '--unset', 'filter.big.process');
  assert.throws(() => git('ls-remote', 'ssh://nobody@127.0.0.1:9/site.git'));
  git(...owner, 'commit', '--quiet', '--all', '--message', 'big');
  /* 对照：本人直接运行 Git 时，这些程序确实会运行。 */
  const ran = await readdir(marks);
  for (const name of ['husky-pre-commit', 'config-hook', 'fsmonitor', 'clean', 'ssh'])
    assert.ok(ran.includes(name), name);
  await rm(marks, { recursive: true, force: true });
  await mkdir(marks);
  await fails('switch', { branch: 'plain' }, 'filtered');
  assert.equal(await readFile(join(root, 'data.big'), 'utf8'), content);
  assert.deepEqual(await readdir(marks), []);
});

test('别处在用、没做完的合并、放在共享之外的 .git：说明原因并停下，不删锁文件', async t => {
  const { outside, root, machine, git, ok, fails, write } = await start(t);
  await write('README.md', 'x\n');
  await write('.git/index.lock', '');
  await fails('stage', { files: ['README.md'] }, 'busy');
  assert.ok(await lstat(join(root, '.git/index.lock')));
  assert.deepEqual(changes(await ok('status')), ['.M README.md']);
  await rm(join(root, '.git/index.lock'));

  /* 设置文件放在桌面能改的地方时整个不操作。 */
  for (const path of ['../shared.gitconfig', join(root, 'not-yet-there')]) {
    git('config', 'include.path', path);
    await fails('status', {}, 'git_config_shared');
  }
  git('config', '--unset', 'include.path');

  git('commit', '--quiet', '--all', '--message', 'ours');
  git('switch', '--quiet', '--create', 'theirs', 'HEAD~1');
  await write('README.md', 'y\n');
  git('commit', '--quiet', '--all', '--message', 'theirs');
  assert.throws(() => git('merge', 'trunk'));
  const status = await ok('status');
  assert.equal(status.unfinished, true);
  assert.equal(status.changes[0].conflict, true);
  await fails('stage', { files: ['README.md'] }, 'unfinished');
  await fails('commit', { message: 'x', staged: status.staged }, 'unfinished');
  await fails('switch', { branch: 'trunk' }, 'unfinished');
  await fails('discard', { files: [{ path: 'README.md' }] }, 'unfinished');
  git('merge', '--abort');

  /* 工作树的 .git 是个指向别处的文件；里面嵌着的仓库不能当普通文件暂存。 */
  git('worktree', 'add', '--quiet', join(root, 'linked'), '-b', 'linked');
  for (const name of ['repository', 'status', 'fetch', 'init']) await fails(name, { path: 'linked' }, 'git_elsewhere');
  await mkdir(join(root, 'nested'));
  machine.git(join(root, 'nested'), 'init', '--quiet');
  assert.ok(changes(await ok('status')).includes('.? nested/ repository'));
  await fails('stage', { files: ['nested/'] }, 'unsupported');
  assert.equal((await ok('repository', { path: 'nested' })).repository.path, 'nested');

  /* 只共享仓库里的一个子文件夹：仓库在共享之外。 */
  const parent = await start(t);
  await mkdir(join(parent.root, 'packages/app'), { recursive: true });
  const inner = await connect(t, join(parent.root, 'packages/app'), { env: parent.machine.env });
  for (const name of ['repository', 'init', 'status'])
    assert.deepEqual((await inner.call(name)).body, { error: 'git_elsewhere' });
  assert.ok(!(await readdir(join(parent.root, 'packages/app'))).includes('.git'));
  await symlink(join(outside, 'home'), join(root, '.git/objects-link'));
  await fails('status', {}, 'git_elsewhere');
});

test('只读共享只能看；接口不接受固定操作以外的参数', async t => {
  const { root, share, ok, fails, call, write } = await start(t);
  await write('README.md', 'x\n');
  share(false);
  const index = await lstat(join(root, '.git/index'));
  const status = await ok('status');
  assert.deepEqual(changes(status), ['.M README.md']);
  await ok('diff', { file: 'README.md' });
  await ok('log');
  await ok('branches');
  assert.equal((await lstat(join(root, '.git/index'))).mtimeMs, index.mtimeMs);
  const attempts = {
    init: {},
    stage: { files: ['README.md'] },
    unstage: { files: ['README.md'] },
    discard: { files: [{ path: 'README.md', version: status.changes[0].version }] },
    commit: { message: 'x', staged: status.staged },
    switch: { branch: 'x', create: true },
    fetch: {},
    pull: { branch: 'trunk' },
    push: { branch: 'trunk' }
  };
  for (const [name, body] of Object.entries(attempts)) await fails(name, body, 'read_only');
  share(true);
  await fails('push', { branch: 'trunk', force: true }, 'invalid');
  await fails('commit', { message: 'x', staged: '', args: ['--amend'] }, 'invalid');
  await fails('status', { path: ['--help'] }, 'invalid');
  await fails('status', { path: '.git' }, 'locked');
  await fails('log', { limit: '--all' }, 'invalid');
  assert.equal((await call('rebase')).status, 404);
  assert.equal(await readFile(join(root, 'README.md'), 'utf8'), 'x\n');
});

/** 仓库里有一个只读共享 `fixed`，它里面又有可读写的 `fixed/open`；`box/inner` 是空的只读共享。 */
async function nested(t) {
  const base = await start(t);
  const { root, git, share, write } = base;
  for (const path of ['fixed/open', 'box/inner', 'empty']) await mkdir(join(root, path), { recursive: true });
  await write('fixed/a.txt', 'a\n');
  await write('fixed/open/b.txt', 'b\n');
  await write('box/c.txt', 'c\n');
  git('add', '.');
  git('commit', '--quiet', '--message', 'nested');
  const inner = [];
  for (const [path, writable] of [
    ['fixed', false],
    ['box/inner', false],
    ['empty', false],
    ['fixed/open', true]
  ])
    inner.push({ ...(await inspectFolder(join(root, path))), writable });
  share(true, ...inner);
  /** 在另一个分支上提交 `work` 暂存的改动，再回到 `trunk`。 */
  const branch = async (name, work) => {
    git('switch', '--quiet', '--create', name, 'trunk');
    await work();
    git('commit', '--quiet', '--message', name);
    git('switch', '--quiet', 'trunk');
    for (const path of ['fixed/open', 'box/inner', 'empty']) await mkdir(join(root, path), { recursive: true });
  };
  const version = async path => (await base.ok('status')).changes.find(row => row.path === path)?.version;
  const text = path => readFile(join(root, path), 'utf8');
  return { ...base, inner, branch, version, text };
}

test('放弃改动不会动到里层只读的共享；选中的里面有一个，就一个都不改', async t => {
  const { root, git, ok, fails, write, version, text } = await nested(t);
  for (const path of ['README.md', 'fixed/a.txt', 'fixed/open/b.txt']) await write(path, 'changed\n');
  await write('fixed/new.txt', 'new\n');
  const pick = async (...paths) => ({
    files: await Promise.all(paths.map(async path => ({ path, version: await version(path) })))
  });
  for (const path of ['fixed/a.txt', 'fixed/new.txt'])
    await fails('discard', await pick('README.md', path), 'read_only');
  assert.deepEqual(
    [await text('README.md'), await text('fixed/a.txt'), await text('fixed/new.txt')],
    ['changed\n', 'changed\n', 'new\n']
  );
  await ok('discard', await pick('README.md', 'fixed/open/b.txt'));
  assert.deepEqual([await text('README.md'), await text('fixed/open/b.txt')], ['one\ntwo\nthree\n', 'b\n']);

  /* 暂存和提交只改外层的仓库，不改里层的文件。 */
  const { staged } = await ok('stage', { files: ['fixed/a.txt'] });
  await ok('commit', { message: '里层的改动', staged });
  assert.equal(git('show', 'HEAD:fixed/a.txt'), 'changed\n');
  assert.equal(await text('fixed/a.txt'), 'changed\n');
  await rm(join(root, 'fixed/a.txt'));
  await fails('discard', await pick('fixed/a.txt'), 'read_only');
  await assert.rejects(lstat(join(root, 'fixed/a.txt')));
});

test('放弃改动时，里面有只读共享的文件夹不会被换回文件，换成链接的也不跟过去', async t => {
  const { root, git, share, ok, fails, write, version, text } = await nested(t);
  await write('place', 'file\n');
  await mkdir(join(root, 'docs'));
  await write('docs/a.txt', 'docs\n');
  git('add', '.');
  git('commit', '--quiet', '--message', 'place');
  await rm(join(root, 'place'));
  await mkdir(join(root, 'place/inner'), { recursive: true });
  await write('place/inner/keep.txt', 'keep\n');
  await rm(join(root, 'docs'), { recursive: true });
  await symlink('fixed', join(root, 'docs'));
  const inner = ['fixed', 'place/inner'].map(async path => ({
    ...(await inspectFolder(join(root, path))),
    writable: false
  }));
  share(true, ...(await Promise.all(inner)));
  await fails('discard', { files: [{ path: 'place', version: await version('place') }] }, 'read_only');
  assert.equal(await text('place/inner/keep.txt'), 'keep\n');
  await ok('discard', { files: [{ path: 'docs/a.txt', version: await version('docs/a.txt') }] });
  assert.deepEqual([await text('docs/a.txt'), await text('fixed/a.txt')], ['docs\n', 'a\n']);
});

test('切换分支会改到里层只读的共享时拒绝，仓库和文件都不变；改不到的照常', async t => {
  const { root, git, ok, fails, write, branch, text } = await nested(t);
  const head = git('rev-parse', 'HEAD');
  const save = async (path, content) => {
    await write(path, content);
    git('add', path);
  };
  await branch('changes', () => save('fixed/a.txt', 'theirs\n'));
  await branch('adds', () => save('fixed/new.txt', 'new\n'));
  await branch('deletes', () => git('rm', '--quiet', 'fixed/a.txt'));
  /* 里层可读写的文件夹空了以后，Git 会把它一起删掉，而它在只读的文件夹里。 */
  await branch('prunes', () => git('rm', '--quiet', 'fixed/open/b.txt'));
  await branch('replaces', async () => {
    await rm(join(root, 'empty'), { recursive: true });
    await save('empty', 'a file\n');
  });
  await branch('submodule', async () => {
    await save('.gitmodules', '[submodule "s"]\n\tpath = fixed/sub\n\turl = x\n\tignore = all\n');
    git('update-index', '--add', '--cacheinfo', `160000,${head.trim()},fixed/sub`);
  });
  /* 仓库里的设置能让差异里看不到子模块。 */
  git('config', 'diff.ignoreSubmodules', 'all');
  for (const name of ['changes', 'adds', 'deletes', 'prunes', 'replaces', 'submodule']) {
    await fails('switch', { branch: name }, 'read_only');
    assert.equal(git('branch', '--show-current').trim(), 'trunk', name);
  }
  assert.equal(git('status', '--porcelain'), '');
  assert.deepEqual((await readdir(join(root, 'fixed'))).sort(), ['a.txt', 'open']);
  assert.ok((await lstat(join(root, 'empty'))).isDirectory());

  await branch('outside', async () => {
    await save('README.md', 'theirs\n');
    await save('fixed/open/b.txt', 'theirs\n');
    git('rm', '--quiet', 'box/c.txt');
  });
  assert.equal((await ok('switch', { branch: 'outside' })).branch, 'outside');
  assert.deepEqual([await text('README.md'), await text('fixed/open/b.txt')], ['theirs\n', 'theirs\n']);
  assert.deepEqual(await readdir(join(root, 'box')), ['inner']);
  await ok('switch', { branch: 'fresh', create: true });

  /* 放在外层的子模块不受影响；它不是文件，不用看过滤程序。 */
  git('switch', '--quiet', 'trunk');
  await write('.git/info/attributes', 'sub filter=big\n');
  await branch('beside', () => git('update-index', '--add', '--cacheinfo', `160000,${head.trim()},sub`));
  await ok('switch', { branch: 'beside' });
  assert.ok((await readdir(root)).includes('sub'));
});

test('分支里的文件夹换了大小写写法，或只检出一部分文件时，也不会改到里层只读的共享', async t => {
  const { root, git, fails, write, branch } = await nested(t);
  await write('blob', 'theirs\n');
  const blob = git('hash-object', '-w', 'blob').trim();
  await rm(join(root, 'blob'));
  await branch('cased', () => git('update-index', '--add', '--cacheinfo', `100644,${blob},FIXED/new.txt`));
  if (await lstat(join(root, 'FIXED')).catch(() => null)) {
    git('clean', '--quiet', '--force', 'fixed');
    await fails('switch', { branch: 'cased' }, 'read_only');
    assert.deepEqual((await readdir(join(root, 'fixed'))).sort(), ['a.txt', 'open']);
  }
  /* 本人改了检出范围还没有套用时，下一次切换会把范围外的文件一起删掉，和两边的差别无关。 */
  await branch('plain', async () => {
    await write('README.md', 'theirs\n');
    git('add', 'README.md');
  });
  git('config', 'core.sparseCheckout', 'true');
  await write('.git/info/sparse-checkout', '/*\n!/fixed/\n');
  await fails('switch', { branch: 'plain' }, 'read_only');
  assert.deepEqual((await readdir(join(root, 'fixed'))).sort(), ['a.txt', 'open']);
});

test('里层的文件夹不在原处时，切换分支和放弃改动也不会在那里建出东西', async t => {
  const { root, git, share, inner, ok, fails, write, version } = await nested(t);
  await mkdir(join(root, 'caf\u00e9'));
  await mkdir(join(root, 'gone/inner'), { recursive: true });
  for (const path of ['caf\u00e9', 'gone/inner'])
    inner.push({ ...(await inspectFolder(join(root, path))), writable: false });
  share(true, ...inner);
  await write('blob', 'theirs\n');
  const blob = git('hash-object', '-w', 'blob').trim();
  await rm(join(root, 'blob'));
  const places = [
    'empty/a',
    'EMPTY/a',
    'EMPTY/deep/a',
    'CAFE\u0301/a',
    'box/INNER',
    'gone/a',
    'GONE/a',
    'fixed/open/new'
  ];
  /* 直接写出提交，不经过工作区：那里现在放不下这些名字。 */
  const branch = (name, path) => {
    git('update-index', '--add', '--cacheinfo', `100644,${blob},${path}`);
    git('branch', name, git('commit-tree', '-p', 'trunk', '-m', name, git('write-tree').trim()).trim());
    git('read-tree', 'trunk');
  };
  for (const [index, path] of places.entries()) branch(`b${index}`, path);
  branch('beside', 'emptied/a');
  for (const path of ['empty', 'caf\u00e9', 'gone', 'box/inner', 'fixed/open'])
    await rm(join(root, path), { recursive: true });
  const before = [(await readdir(root)).sort(), await readdir(join(root, 'box')), await readdir(join(root, 'fixed'))];
  for (const [index, path] of places.entries()) {
    await fails('switch', { branch: `b${index}` }, 'read_only');
    assert.equal(git('branch', '--show-current').trim(), 'trunk', path);
  }
  /* 里层可读写的文件夹不见了，放弃改动会把它建回只读的文件夹里。 */
  const lost = { path: 'fixed/open/b.txt', version: await version('fixed/open/b.txt') };
  await fails('discard', { files: [lost] }, 'read_only');
  assert.deepEqual(
    [(await readdir(root)).sort(), await readdir(join(root, 'box')), await readdir(join(root, 'fixed'))],
    before
  );
  assert.equal((await ok('switch', { branch: 'beside' })).branch, 'beside');
});

test('拉取会改到里层只读的共享时停下，说明原因，文件不变', async t => {
  const { outside, machine, git, ok, fails, text } = await nested(t);
  const remote = await gitRemote(t, outside, machine);
  const { url } = remote.create('site.git');
  git('remote', 'add', 'origin', url);
  await ok('push', { branch: 'trunk' });
  const other = join(outside, 'other');
  await machine.connect(outside, 'clone', '--quiet', url, other);
  const commitThere = async path => {
    await writeFile(join(other, path), 'theirs\n');
    machine.git(other, 'commit', '--quiet', '--all', '--message', path);
    await machine.connect(other, 'push', '--quiet');
  };
  await commitThere('box/c.txt');
  assert.equal((await ok('pull', { branch: 'trunk' })).behind, 0);
  assert.equal(await text('box/c.txt'), 'theirs\n');
  await commitThere('fixed/a.txt');
  const before = git('rev-parse', 'HEAD');
  await fails('pull', { branch: 'trunk' }, 'read_only');
  assert.deepEqual([git('rev-parse', 'HEAD'), await text('fixed/a.txt')], [before, 'a\n']);
  assert.equal((await ok('status')).behind, 1);
});

test('仓库就在里层只读的共享里时，经外层也只能看', async t => {
  const { root, machine, ok, fails, call, write } = await nested(t);
  const inner = join(root, 'fixed');
  await fails('init', { path: 'box/inner' }, 'exists');
  machine.git(inner, 'init', '--quiet');
  machine.git(inner, 'add', 'a.txt');
  machine.git(inner, 'commit', '--quiet', '--message', 'inner');
  await write('fixed/a.txt', 'changed\n');
  const at = { path: 'fixed' };
  const status = await ok('status', at);
  assert.deepEqual(changes(status), ['.M a.txt', '.? open/b.txt']);
  await ok('log', at);
  const before = [await readdir(join(inner, '.git')), machine.git(inner, 'rev-parse', 'HEAD')];
  for (const [name, body] of Object.entries({
    stage: { files: ['a.txt'] },
    commit: { message: 'x', staged: status.staged },
    discard: { files: [{ path: 'a.txt', version: status.changes[0].version }] },
    switch: { branch: 'x', create: true },
    fetch: {},
    pull: { branch: 'trunk' },
    push: { branch: 'trunk' }
  }))
    await fails(name, { ...at, ...body }, 'read_only');
  assert.deepEqual([await readdir(join(inner, '.git')), machine.git(inner, 'rev-parse', 'HEAD')], before);
  await rm(join(root, '.git'), { recursive: true });
  await fails('init', { path: 'box/inner' }, 'read_only');
  assert.deepEqual(await readdir(join(root, 'box/inner')), []);
  assert.equal((await call('init', { path: 'box' })).status, 201);
});
