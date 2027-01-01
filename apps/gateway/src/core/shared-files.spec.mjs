import assert from 'node:assert/strict';
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { reasonOf, sharedFiles } from './shared-files.mjs';
import { forbiddenFolder, inspectFolder, sharedFolders } from './shared-folders.mjs';
import {
  LOCKED_NAMES,
  lockedName,
  maybeKeyFile,
  newName,
  plainSegment,
  TEMPORARY,
  temporaryName
} from './shared-names.mjs';

async function temporary(t, name = 'aiao-shared-') {
  const root = await realpath(await mkdtemp(join(tmpdir(), name)));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function shared(t, { writable = true } = {}) {
  const outside = await temporary(t);
  const root = join(outside, 'project');
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'README.md'), '# readme\n');
  await writeFile(join(root, 'src/token.ts'), 'export const token = 1;\n');
  const folders = sharedFolders();
  const folder = await inspectFolder(root);
  folders.set([{ ...folder, writable }]);
  return { root, outside, folders, folder, share: folder.id, files: sharedFiles(folders) };
}

const fails = (work, code) => assert.rejects(work, error => assert.equal(reasonOf(error), code) ?? true);
const names = page => page.entries.map(entry => entry.name);

async function save(files, share, path, version, ...chunks) {
  const file = await files.writeFile(share, path, version);
  try {
    for (const chunk of chunks) await file.write(chunk);
    return await file.commit();
  } finally {
    await file.discard();
  }
}

test('只锁真正放凭据的名字，字样相近的源码照常使用', () => {
  for (const name of ['.git', '.SSH', '.env', '.env.local', 'id_ed25519', 'server.pem', 'credentials.json', '.npmrc'])
    assert.equal(lockedName(name), true, name);
  for (const name of [
    'token.ts',
    'password-form.tsx',
    '.env.example',
    'id_rsa.pub',
    '.gitignore',
    'keys.ts',
    '密钥.md'
  ])
    assert.equal(lockedName(name), false, name);
  for (const name of ['报告 1.txt', '.eslintrc', 'a'.repeat(255)]) assert.equal(newName(name), true, name);
  for (const name of [
    '',
    '.',
    '..',
    'a/b',
    'a\\b',
    'a\0b',
    'a\nb',
    'NUL.txt',
    '.env',
    `${TEMPORARY}x`,
    '长'.repeat(86),
    3
  ])
    assert.equal(newName(name), false, String(name));
});

const spellings = name =>
  [
    name.toUpperCase(),
    name.replaceAll('s', '\u017f'),
    name.replaceAll('k', '\u212a'),
    name.replaceAll('st', '\ufb06'),
    `${name}\u200c`,
    `${name.slice(0, 2)}\u206f\ufeff${name.slice(2)}`,
    name.replaceAll('.', '\uf029'),
    `\ufeff${name}`,
    `${name}\uf000`,
    `${name}\uf02a`,
    `${name}\uf000x`,
    `${name}\uf02a.example`,
    `\ufeff\u200e${name.replaceAll('.', '\uf029').toUpperCase()}\uf02a\uf000.txt`
  ].filter(other => other !== name);

test('凭据文件按磁盘认名字的规则核对，名字只是相近的照常', () => {
  const others = [
    '.env',
    '.env.local',
    'id_rsa',
    'id_ecdsa_sk',
    'client_secret_1.json',
    'a.pem',
    'a.keystore',
    'a.jks'
  ];
  for (const name of [...LOCKED_NAMES, ...others])
    for (const other of [name, ...spellings(name)]) {
      assert.equal(lockedName(other), true, escape(other));
      assert.equal(newName(other), false, escape(other));
    }
  for (const other of ['a.key', ...spellings('a.key'), 'a\uf000.key', 'a\uf02ab.key', 'a\uf000.key\uf02ab'])
    assert.equal(maybeKeyFile(other), true, escape(other));
  for (const other of [
    'a\uf000.pem',
    'id_\uf02a\uf000.p12',
    '.env.ex\u200cample',
    '.env.sample\uf000x',
    '.env.a\nb',
    'a\uf000.pem\uf02ab',
    '.env.',
    '.env\uf029\u200c'
  ])
    assert.equal(lockedName(other), true, escape(other));
  for (const other of [`${TEMPORARY}x`, TEMPORARY].flatMap(name => [name, ...spellings(name)])) {
    assert.equal(temporaryName(other), true, escape(other));
    assert.equal(plainSegment(other), false, escape(other));
    assert.equal(newName(other), false, escape(other));
  }
  const empty = ['\u200c', '\uf029', '.\uf029', '\uf029\uf029', '.\u200c.', '\uf000', '\uf02ax'];
  for (const other of [...empty, '.\uf000x', '..\uf02a', '\ufeff.\uf029\uf000x']) {
    assert.equal(plainSegment(other), false, escape(other));
    assert.equal(newName(other), false, escape(other));
  }
  const similar = [
    'credential',
    'credentials.txt',
    'my-credentials',
    '.sshd',
    '.env.sample',
    '.env.\u017fample',
    '.env.di\ufb06',
    '.aiao',
    '.aiao\uf000-part-x',
    'notes\uf000.txt',
    'notes\uf02a draft.md',
    'a\uf025b\uf028c.txt',
    'credential\uf000s',
    '\u{1f468}\u200d\u{1f469}.md'
  ];
  for (const name of [...similar, 'Stra\u00dfe.txt', '\u03a3\u03af\u03c3.md']) {
    assert.equal(lockedName(name), false, escape(name));
    assert.equal(newName(name), true, escape(name));
  }
});

test('磁盘根目录、主目录和它的上级、资源库、系统目录与凭据文件夹不能共享', async t => {
  const home = await temporary(t);
  for (const [path, reason] of [
    ['/', 'root'],
    ['/Volumes', 'root'],
    [home, 'home'],
    [join(home, '..'), 'home'],
    [join(home, 'Library/Mail'), 'library'],
    [join(home, '.ssh'), 'locked'],
    [join(home, 'work/.git/hooks'), 'locked'],
    [process.platform === 'win32' ? process.env.SystemRoot : '/usr/local', 'system'],
    [join(home, 'work'), null]
  ])
    assert.equal(forbiddenFolder(path, home), reason, path);

  await mkdir(join(home, 'work'));
  await writeFile(join(home, 'note.txt'), '');
  const found = await inspectFolder(join(home, 'work'), home);
  assert.match(found.id, /^[\da-f]{16}$/u);
  assert.equal(found.name, 'work');
  assert.equal((await inspectFolder(join(home, 'work'), home)).id, found.id, '标识只由位置决定');
  await fails(inspectFolder('work', home), 'invalid');
  await fails(inspectFolder(join(home, 'gone'), home), 'missing');
  await fails(inspectFolder(join(home, 'note.txt'), home), 'not_directory');
  /* 链接指向主目录时，按真实位置拒绝。 */
  await symlink(home, join(home, 'work/link'));
  await assert.rejects(inspectFolder(join(home, 'work/link'), home), { code: 'forbidden', reason: 'home' });
});

test('没有读取权限的文件夹在共享时就说明，不当成空文件夹', { skip: process.getuid?.() === 0 }, async t => {
  const root = await temporary(t);
  await mkdir(join(root, 'private'), { mode: 0o000 });
  await fails(inspectFolder(join(root, 'private')), 'permission');
});

test('共享清单不带远程路径，重名自动加序号；移除和改只读会中止正在进行的读写', async t => {
  const root = await temporary(t);
  await mkdir(join(root, 'a/docs'), { recursive: true });
  await mkdir(join(root, 'b/Docs'), { recursive: true });
  const [first, second] = [await inspectFolder(join(root, 'a/docs')), await inspectFolder(join(root, 'b/Docs'))];
  const folders = sharedFolders();
  let changes = 0;
  const unsubscribe = folders.subscribe(() => changes++);
  folders.set([{ ...first, writable: true }, second, first]);
  assert.deepEqual(folders.list(), [
    { id: first.id, name: 'docs', writable: true },
    { id: second.id, name: 'Docs 2', writable: false }
  ]);

  const before = folders.get(first.id);
  folders.set([{ ...first, writable: true }, second]);
  assert.equal(before.locked.signal.aborted, false, '没变的文件夹不受影响');
  folders.set([{ ...first, writable: false }, second]);
  assert.equal(before.locked.signal.aborted, true);
  assert.equal(before.removed.signal.aborted, false, '改成只读时仍可以读');
  folders.set([second]);
  assert.equal(before.removed.signal.aborted, true);
  assert.equal(folders.get(first.id), undefined);
  unsubscribe();
  folders.set([]);
  assert.equal(changes, 4);
});

test('只列打开的这一层，条目写明大小、版本和标识，读不到的写明原因', async t => {
  const { root, outside, files, share } = await shared(t);
  await writeFile(join(outside, 'private.txt'), 'private');
  await mkdir(join(root, '.git'));
  await writeFile(join(root, '.env'), 'TOKEN=1');
  await writeFile(join(root, 'talk.key'), 'PK\x03\x04keynote');
  await writeFile(join(root, 'server.key'), '-----BEGIN PRIVATE KEY-----');
  await symlink('README.md', join(root, 'link-inside'));
  await symlink(join(outside, 'private.txt'), join(root, 'link-outside'));
  await symlink('.git', join(root, 'link-git'));
  await symlink('server.key', join(root, 'link-key'));
  await symlink('nowhere', join(root, 'link-broken'));

  const page = await files.list(share, '');
  const rows = Object.fromEntries(page.entries.map(entry => [entry.name, entry]));
  assert.equal(rows.src.kind, 'directory');
  assert.equal(rows['README.md'].size, 9);
  assert.match(rows['README.md'].id, /^[\da-f]{8}-[\da-f]{4}-8[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u);
  assert.equal(rows['link-inside'].size, 9);
  assert.equal(rows['link-inside'].link, true);
  const blocked = Object.fromEntries(page.entries.filter(row => row.blocked).map(row => [row.name, row.blocked]));
  assert.deepEqual(blocked, {
    '.env': 'locked',
    '.git': 'locked',
    'link-broken': 'missing',
    'link-git': 'locked',
    'link-key': 'locked',
    'link-outside': 'outside',
    'server.key': 'locked'
  });
  assert.equal(rows['.env'].size, 0, '锁定的条目不透露大小');
  assert.ok(!JSON.stringify(page).includes(outside), '返回内容里没有远程电脑上的绝对路径');
  assert.deepEqual(names(await files.list(share, 'src')), ['token.ts']);
});

test('翻页不重复也不漏，写到一半的临时文件不出现', async t => {
  const { root, files, share } = await shared(t);
  for (let index = 0; index < 7; index++) await writeFile(join(root, 'src', `${index}.txt`), '');
  await writeFile(join(root, 'src', `${TEMPORARY}half`), 'half');
  const seen = [];
  let after;
  do {
    const page = await files.list(share, 'src', { after, limit: 3 });
    seen.push(...names(page));
    after = page.next;
  } while (after);
  assert.deepEqual(seen, ['0.txt', '1.txt', '2.txt', '3.txt', '4.txt', '5.txt', '6.txt', 'token.ts']);
  assert.deepEqual(names(await files.list(share, 'src', { after: 'zzz' })), []);
});

test('上次被强行结束留下的残件在列出时清掉，刚写过的和名字不合规的不动', async t => {
  const { root, files, folders, folder, share } = await shared(t);
  const leftover = `${TEMPORARY}11111111-2222-3333-4444-555555555555`;
  const fresh = `${TEMPORARY}11111111-2222-3333-4444-666666666666`;
  const foreign = `${TEMPORARY}notes`;
  const old = new Date(Date.now() - 10 * 60_000);
  for (const name of [leftover, fresh, foreign]) await writeFile(join(root, 'src', name), 'half');
  for (const name of [leftover, foreign]) await utimes(join(root, 'src', name), old, old);
  folders.set([{ ...folder, writable: false }]);
  await files.list(share, 'src');
  assert.ok((await readdir(join(root, 'src'))).includes(leftover), '只读的共享什么都不改');
  folders.set([{ ...folder, writable: true }]);
  await files.list(share, 'src');
  assert.deepEqual((await readdir(join(root, 'src'))).sort(), [foreign, fresh, 'token.ts'].sort());
});

test('越界、锁定和特殊文件都拒绝，原因可以区分', async t => {
  const { root, outside, files, share } = await shared(t);
  await writeFile(join(outside, 'private.txt'), 'private');
  await mkdir(join(root, '.git'));
  await writeFile(join(root, '.git/config'), '');
  await symlink(outside, join(root, 'escape'));
  await symlink('.git', join(root, 'repo'));
  for (const [path, code] of [
    ['../private.txt', 'invalid'],
    ['/etc/hosts', 'invalid'],
    ['src//token.ts', 'invalid'],
    ['src/./token.ts', 'invalid'],
    ['a\0b', 'invalid'],
    ['x'.repeat(5000), 'invalid'],
    [undefined, 'invalid'],
    ['escape/private.txt', 'outside'],
    ['.git/config', 'locked'],
    ['repo/config', 'locked'],
    ['src', 'is_directory'],
    ['gone.txt', 'missing'],
    ['README.md/x', 'missing']
  ]) {
    await fails(files.openFile(share, path), code);
    if (path !== 'src') await fails(files.writeFile(share, path, 'version'), code);
  }
  await fails(files.list(share, 'README.md'), 'not_directory');
  await fails(files.list('0'.repeat(16), ''), 'missing');
  await fails(files.makeDirectory(share, 'escape/new'), 'outside');
  await fails(files.makeDirectory(share, '.ssh'), 'locked');
  await fails(files.writeFile(share, 'escape/new.txt', null), 'outside');
  await fails(files.writeFile(share, '', null), 'invalid');
  assert.deepEqual((await readdir(outside)).sort(), ['private.txt', 'project']);
});

test('只读的共享能看能读，任何改动都拒绝', async t => {
  const { root, files, share } = await shared(t, { writable: false });
  const { version } = await files.entry(share, 'README.md');
  const { handle } = await files.openFile(share, 'README.md');
  await handle.close();
  await fails(files.writeFile(share, 'README.md', version), 'read_only');
  await fails(files.writeFile(share, 'new.txt', null), 'read_only');
  await fails(files.makeDirectory(share, 'new'), 'read_only');
  await fails(files.move(share, 'README.md', version, 'b.md'), 'read_only');
  await fails(files.copy(share, 'README.md', version, 'b.md'), 'read_only');
  await fails(files.remove(share, 'README.md', version), 'read_only');
  assert.deepEqual((await readdir(root)).sort(), ['README.md', 'src']);
});

/** 一个文件夹里的全部内容：名字、权限位和文件内容。用来证明「什么都没变」。 */
async function snapshot(root) {
  const rows = await readdir(root, { recursive: true, withFileTypes: true });
  const described = rows.map(async row => {
    const path = join(row.parentPath, row.name);
    const { mode } = await lstat(path);
    return [path, mode, row.isFile() ? await readFile(path, 'utf8') : ''];
  });
  return (await Promise.all(described)).sort(([a], [b]) => (a < b ? -1 : 1));
}

/** 可读写的共享里有只读的 `fixed` 和 `box/inner`，`fixed` 里又有可读写的 `open`。 */
async function nested(t) {
  const base = await shared(t);
  const { root, folders, folder } = base;
  for (const path of ['fixed/deep', 'fixed/open', 'box/inner']) await mkdir(join(root, path), { recursive: true });
  for (const path of ['fixed/a.txt', 'fixed/deep/b.txt', 'fixed/open/c.txt', 'box/inner/d.txt', 'box/e.txt'])
    await writeFile(join(root, path), path);
  await symlink('fixed', join(root, 'folder-link'));
  await symlink('fixed/a.txt', join(root, 'file-link'));
  await symlink('../src', join(root, 'fixed/out'));
  const inspected = async (path, writable) => ({ ...(await inspectFolder(join(root, path))), writable });
  const inner = [
    await inspected('fixed', false),
    await inspected('box/inner', false),
    await inspected('fixed/open', true)
  ];
  folders.set([{ ...folder, writable: true }, ...inner]);
  const version = async path => (await base.files.entry(base.share, path)).version;
  return { ...base, inner, version };
}

test('里层只读的共享经外层也改不了，外层的其余部分照常', async t => {
  const { root, files, share, version, inner } = await nested(t);
  const before = await snapshot(root);
  const note = await version('README.md');
  for (const path of ['fixed/a.txt', 'fixed/deep/b.txt', 'folder-link/a.txt', 'box/inner/d.txt']) {
    await fails(files.writeFile(share, path, await version(path)), 'read_only');
    await fails(files.move(share, path, await version(path), 'src/taken'), 'read_only');
    await fails(files.move(share, path, await version(path), `${path}.bak`), 'read_only');
    await fails(files.move(share, 'README.md', note, path, { replace: await version(path) }), 'read_only');
    await fails(files.copy(share, path, await version(path), 'src/copied'), 'read_only');
    await fails(files.remove(share, path, await version(path)), 'read_only');
    await fails(files.assertWritable(share, path), 'read_only');
  }
  await fails(files.writeFile(share, 'file-link', await version('file-link')), 'read_only');
  await fails(files.assertWritable(share, 'file-link'), 'read_only');
  for (const path of ['fixed/new', 'fixed/deep/new', 'folder-link/new', 'box/inner/new']) {
    await fails(files.writeFile(share, path, null), 'read_only');
    await fails(files.makeDirectory(share, path), 'read_only');
    await fails(files.move(share, 'README.md', note, path), 'read_only');
    await fails(files.move(share, 'src', undefined, path), 'read_only');
    await fails(files.copy(share, 'README.md', note, path), 'read_only');
  }
  /* 里层文件夹本身，以及装着它的上级，也不能搬走或删掉。 */
  for (const path of ['fixed', 'fixed/deep', 'fixed/open', 'box', 'box/inner']) {
    await fails(files.move(share, path, undefined, 'src/taken'), 'read_only');
    await fails(files.move(share, path, undefined, `${path}-renamed`), 'read_only');
    await fails(files.remove(share, path, undefined), 'read_only');
  }
  await fails(files.copy(share, 'fixed', undefined, 'src/copied'), 'read_only');
  await fails(files.remove(share, 'fixed/out', await version('fixed/out')), 'read_only');
  assert.deepEqual(await snapshot(root), before);

  /* 里层可以读，外层别处照常能改；指向里层的链接只是外层的一个条目。 */
  const { handle } = await files.openFile(share, 'fixed/a.txt');
  await handle.close();
  await files.assertWritable(share, 'box/e.txt');
  await save(files, share, 'box/e.txt', await version('box/e.txt'), 'changed');
  await save(files, share, 'fixed-not', null, 'similar name');
  await files.makeDirectory(share, 'box/beside');
  await files.move(share, 'box/beside', undefined, 'beside');
  await files.move(share, 'file-link', await version('file-link'), 'renamed-link');
  await files.remove(share, 'renamed-link', await version('renamed-link'));
  await files.remove(share, 'folder-link', await version('folder-link'));
  assert.equal(await readFile(join(root, 'fixed/a.txt'), 'utf8'), 'fixed/a.txt');
  await fails(files.writeFile(inner[0].id, 'a.txt', await version('fixed/a.txt')), 'read_only');
});

test('权限以最里面的共享为准；外层只读时，里层可读写也不放宽外层', async t => {
  const { root, files, folders, folder, share, version, inner } = await nested(t);
  const open = inner[2].id;
  await save(files, share, 'fixed/open/c.txt', await version('fixed/open/c.txt'), 'from outside');
  await save(files, open, 'new.txt', null, 'from inside');
  await files.move(share, 'fixed/open/new.txt', await version('fixed/open/new.txt'), 'src/new.txt');
  await files.remove(share, 'src/new.txt', await version('src/new.txt'));
  await fails(files.move(share, 'fixed/open/c.txt', await version('fixed/open/c.txt'), 'fixed/c.txt'), 'read_only');

  folders.set([{ ...folder, writable: false }, ...inner]);
  const before = await snapshot(root);
  const { version: seen } = await files.entry(share, 'fixed/open/c.txt');
  await fails(files.writeFile(share, 'fixed/open/c.txt', seen), 'read_only');
  await fails(files.writeFile(share, 'fixed/open/new.txt', null), 'read_only');
  await fails(files.makeDirectory(share, 'fixed/open/new'), 'read_only');
  await fails(files.remove(share, 'fixed/open/c.txt', seen), 'read_only');
  await fails(files.assertWritable(share, 'fixed/open/c.txt'), 'read_only');
  assert.deepEqual(await snapshot(root), before);
  await save(files, open, 'c.txt', seen, 'still writable');
});

test('换一种写法称呼同一个文件夹，仍按里层的权限', async t => {
  const { root, files, share, version } = await nested(t);
  if (!(await lstat(join(root, 'FIXED')).catch(() => null))) return t.skip('这个磁盘区分大小写');
  const before = await snapshot(root);
  const seen = await version('fixed/a.txt');
  for (const name of ['FIXED', 'Fixed', 'box/INNER', 'BOX']) {
    await fails(files.move(share, name, undefined, 'src/taken'), 'read_only');
    await fails(files.remove(share, name, undefined), 'read_only');
  }
  await fails(files.move(share, 'FIXED', undefined, 'Fixed'), 'read_only');
  await fails(files.writeFile(share, 'FIXED/A.txt', seen), 'read_only');
  await fails(files.makeDirectory(share, 'FIXED/new'), 'read_only');
  await fails(files.remove(share, 'FIXED/A.TXT', seen), 'read_only');
  assert.deepEqual(await snapshot(root), before);

  /* 本人只给它改了大小写：名单里还是原来的写法，照样护住。 */
  await rename(join(root, 'fixed'), join(root, 'FIXED'));
  await fails(files.makeDirectory(share, 'FIXED/new'), 'read_only');
  await fails(files.remove(share, 'fixed', undefined), 'read_only');
});

test('写到一半时里层改成只读，换上去之前就拒绝', async t => {
  const { root, files, folders, folder, share, version, inner } = await nested(t);
  const outer = { ...folder, writable: true };
  folders.set([outer]);
  const [changed, created] = [
    await files.writeFile(share, 'fixed/a.txt', await version('fixed/a.txt')),
    await files.writeFile(share, 'fixed/new.txt', null)
  ];
  for (const file of [changed, created]) await file.write('late');
  folders.set([outer, ...inner]);
  for (const file of [changed, created]) {
    await fails(file.commit(), 'read_only');
    await file.discard();
  }
  assert.equal(await readFile(join(root, 'fixed/a.txt'), 'utf8'), 'fixed/a.txt');
  assert.deepEqual((await readdir(join(root, 'fixed'))).sort(), ['a.txt', 'deep', 'open', 'out']);

  /* 复制到一半：临时内容已经出现，还没有放到目标名字上。 */
  folders.set([outer]);
  for (let index = 0; index < 300; index++) await writeFile(join(root, 'src', `${index}.txt`), 'x');
  const copying = files.copy(share, 'src', undefined, 'fixed/src');
  const begun = async () => (await readdir(join(root, 'fixed'))).some(name => name.startsWith(TEMPORARY));
  while (!(await begun()));
  folders.set([outer, ...inner]);
  await fails(copying, 'read_only');
  assert.deepEqual((await readdir(join(root, 'fixed'))).sort(), ['a.txt', 'deep', 'open', 'out']);
});

test('里层的文件夹现在用不了，原来的位置仍按它自己的权限', async t => {
  const { root, files, folders, folder, share, version, inner } = await nested(t);
  const [fixed, box, open] = inner;
  folders.set([{ ...folder, writable: true }], [fixed, box, open]);
  assert.deepEqual(
    folders.list().map(({ id }) => id),
    [share],
    '用不了的不给桌面看'
  );
  assert.equal(folders.get(fixed.id), undefined);
  const seen = await version('fixed/a.txt');
  await fails(files.writeFile(share, 'fixed/a.txt', seen), 'read_only');
  await fails(files.remove(share, 'box', undefined), 'read_only');
  await save(files, share, 'fixed/open/c.txt', await version('fixed/open/c.txt'), 'allowed');
  /* 本人暂时移走了它：不能在原来的位置放别的东西。 */
  await rename(join(root, 'box/inner'), join(root, '../inner'));
  await fails(files.makeDirectory(share, 'box/inner'), 'read_only');
  await fails(files.move(share, 'src', undefined, 'box/inner'), 'read_only');
  /* 换成通往别处的链接时，链接本身和它指向的地方都护住。 */
  await rename(join(root, 'fixed'), join(root, 'moved'));
  await symlink('moved', join(root, 'fixed'));
  await fails(files.remove(share, 'fixed', await version('fixed')), 'read_only');
  await fails(files.writeFile(share, 'moved/a.txt', seen), 'read_only');
  await fails(files.remove(share, 'moved', undefined), 'read_only');
});

test('里层只读的文件夹不在原处时，原来的名字不论怎么写都留着', async t => {
  const { root, files, folders, folder, share, version } = await nested(t);
  /* 每一组的第一个是共享时的名字，后面的是不分大小写的磁盘会当成同一个的写法。 */
  const names = [
    ['vendor', 'VENDOR', 'Vendor'],
    ['caf\u00e9', 'cafe\u0301', 'CAF\u00c9', 'CAFE\u0301'],
    ['disk', 'DIS\u212a', 'di\u017fk'],
    ['stra\u00dfe', 'STRASSE', 'STRA\u1e9eE'],
    ['old files', '\ufeffold files', 'ol\u200dd files', 'old\uf028files', 'OLD files\uf02a', 'old files\uf000x'],
    ['what? (1)*', 'what\uf025 (1)*', 'what? (1)\uf021']
  ];
  const inner = [];
  for (const path of [...names.map(([name]) => `box/${name}`), 'gone/inner']) {
    await mkdir(join(root, path), { recursive: true });
    inner.push({ ...(await inspectFolder(join(root, path))), writable: false });
  }
  const outer = { ...folder, writable: true };
  const note = await version('README.md');
  const refused = async path => {
    await fails(files.makeDirectory(share, path), 'read_only');
    await fails(files.writeFile(share, path, null), 'read_only');
    await fails(files.move(share, 'README.md', note, path), 'read_only');
    await fails(files.move(share, 'src', undefined, path), 'read_only');
    await fails(files.copy(share, 'README.md', note, path), 'read_only');
  };
  for (const [name] of names) await rm(join(root, 'box', name), { recursive: true });
  await rm(join(root, 'gone'), { recursive: true });
  const before = await snapshot(root);
  for (const entries of [[[outer, ...inner]], [[outer], inner]]) {
    folders.set(...entries);
    for (const path of [...names.flat().map(name => `box/${name}`), 'gone', 'GONE']) await refused(path);
  }
  assert.deepEqual(await snapshot(root), before);

  /* 名字只是相近，或在别的文件夹里的，照常。 */
  for (const path of ['box/vendors', 'box/VENDO', 'src/VENDOR', 'box/old\uf025files', 'GONER'])
    await files.makeDirectory(share, path);
  await files.makeDirectory(share, 'box/vendors/vendor');
  const { writable } = await folders.permissions();
  const asked = ['box', 'box/VENDOR', 'box/VENDOR/a', 'box/vendors/vendor'];
  assert.deepEqual(
    asked.map(path => writable(join(root, path))),
    [true, false, false, true]
  );

  /* 上级换成了链接：链接指向的地方也留着这个名字，链接自己不能移走。 */
  await rename(join(root, 'box'), join(root, 'elsewhere'));
  await symlink('elsewhere', join(root, 'box'));
  for (const path of ['elsewhere/VENDOR', 'box/VENDOR', 'elsewhere/vendor']) await refused(path);
  if (!(await lstat(join(root, 'BOX')).catch(() => null))) return;
  await fails(files.remove(share, 'BOX', await version('BOX')), 'read_only');
  await fails(files.move(share, 'BOX', await version('BOX'), 'src/taken'), 'read_only');
});

test('经外层列出里层只读的文件夹时，不清理里面的残件', async t => {
  const { root, files, share } = await nested(t);
  const leftover = `${TEMPORARY}11111111-2222-3333-4444-555555555555`;
  const old = new Date(Date.now() - 10 * 60_000);
  for (const place of ['fixed', 'box']) {
    await writeFile(join(root, place, leftover), 'half');
    await utimes(join(root, place, leftover), old, old);
    await files.list(share, place);
  }
  assert.ok((await readdir(join(root, 'fixed'))).includes(leftover));
  assert.ok(!(await readdir(join(root, 'box'))).includes(leftover));
});

test('写入核对版本，保留权限位，不影响另一处硬链接，也不留临时文件', async t => {
  const { root, outside, files, share } = await shared(t);
  await writeFile(join(root, 'run.sh'), 'old', { mode: 0o755 });
  await chmod(join(root, 'run.sh'), 0o755);
  await link(join(root, 'run.sh'), join(outside, 'store.sh'));
  const before = await files.entry(share, 'run.sh');
  const after = await save(files, share, 'run.sh', before.version, 'new ', 'content');
  assert.equal(await readFile(join(root, 'run.sh'), 'utf8'), 'new content');
  assert.equal((await stat(join(root, 'run.sh'))).mode & 0o777, 0o755);
  assert.equal(await readFile(join(outside, 'store.sh'), 'utf8'), 'old');
  assert.notEqual(after.version, before.version);
  await fails(save(files, share, 'run.sh', before.version, 'stale'), 'conflict');

  /* 开始写之后远程又被改过：换上去之前再核对一次。 */
  const file = await files.writeFile(share, 'run.sh', after.version);
  await file.write('mine');
  await writeFile(join(root, 'run.sh'), 'theirs');
  await fails(file.commit(), 'conflict');
  await file.discard();
  assert.equal(await readFile(join(root, 'run.sh'), 'utf8'), 'theirs');

  const created = await save(files, share, 'src/报告.txt', null, 'hello');
  assert.equal(created.size, 5);
  assert.equal((await stat(join(root, 'src/报告.txt'))).mode & 0o777, 0o644);
  await fails(files.writeFile(share, 'src/报告.txt', null), 'exists');
  const late = await files.writeFile(share, 'src/late.txt', null);
  await late.write('mine');
  await writeFile(join(root, 'src/late.txt'), 'theirs');
  await fails(late.commit(), 'exists');
  await late.discard();
  assert.equal(await readFile(join(root, 'src/late.txt'), 'utf8'), 'theirs');
  for (const folder of [root, join(root, 'src')])
    assert.ok(!(await readdir(folder)).some(name => name.startsWith(TEMPORARY)));
});

test('经链接写入时改的是链接指向的文件，链接本身还在', async t => {
  const { root, files, share } = await shared(t);
  await symlink('../README.md', join(root, 'src/readme'));
  const { version } = await files.entry(share, 'src/readme');
  await save(files, share, 'src/readme', version, 'via link');
  assert.equal(await readFile(join(root, 'README.md'), 'utf8'), 'via link');
  assert.equal((await lstat(join(root, 'src/readme'))).isSymbolicLink(), true);
});

test('写入途中改成只读，换上去之前就拒绝', async t => {
  const { root, files, folders, folder, share } = await shared(t);
  const { version } = await files.entry(share, 'README.md');
  const file = await files.writeFile(share, 'README.md', version);
  await file.write('late');
  folders.set([{ ...folder, writable: false }]);
  assert.equal(file.signal.aborted, true);
  await fails(file.commit(), 'read_only');
  await file.discard();
  assert.equal(await readFile(join(root, 'README.md'), 'utf8'), '# readme\n');
});

test('保留旧修改时间的覆盖、换成同名的另一个文件夹，都认得出来', async t => {
  const { root, files, share } = await shared(t);
  const path = join(root, 'README.md');
  const info = await stat(path);
  const before = await files.entry(share, 'README.md');
  await new Promise(resolve => setTimeout(resolve, 5));
  await writeFile(path, '# README\n');
  await utimes(path, info.atime, new Date(info.mtimeMs - 86_400_000));
  const after = await files.entry(share, 'README.md');
  assert.equal(after.size, before.size);
  assert.ok(after.modified < before.modified);
  assert.ok(after.updatedAt > before.updatedAt, '更新时刻不随修改时间倒退');
  assert.notEqual(after.version, before.version);

  await mkdir(join(root, 'other'));
  await writeFile(join(root, 'other/token.ts'), 'older content');
  const old = await files.entry(share, 'src/token.ts');
  await rm(join(root, 'src'), { recursive: true });
  await rename(join(root, 'other'), join(root, 'src'));
  assert.notEqual((await files.entry(share, 'src/token.ts')).id, old.id);
});

test('新建、改名、移动、复制和删除都不覆盖，只改大小写也可以', async t => {
  const { root, files, share } = await shared(t);
  assert.equal((await files.makeDirectory(share, 'docs')).kind, 'directory');
  await fails(files.makeDirectory(share, 'docs'), 'exists');
  await fails(files.makeDirectory(share, 'none/docs'), 'missing');
  await fails(files.makeDirectory(share, undefined), 'invalid');

  const readme = await files.entry(share, 'README.md');
  await fails(files.move(share, 'README.md', 'old', 'docs/a.md'), 'conflict');
  await fails(files.move(share, 'README.md', readme.version, 'src'), 'exists');
  await fails(files.move(share, 'README.md', readme.version, '.env'), 'locked');
  await fails(files.move(share, 'README.md', readme.version, ''), 'invalid');
  await fails(files.move(share, '', readme.version, 'x'), 'invalid');
  const moved = await files.move(share, 'README.md', readme.version, 'docs/readme.md');
  assert.equal(moved.path, 'docs/readme.md');
  const cased = await files.move(share, 'docs/readme.md', moved.version, 'docs/README.md');
  assert.deepEqual(await readdir(join(root, 'docs')), ['README.md']);

  await fails(files.move(share, 'docs', undefined, 'docs/inner'), 'invalid');
  await files.copy(share, 'docs/README.md', cased.version, 'docs/copy.md');
  await fails(files.copy(share, 'docs/README.md', cased.version, 'docs/copy.md'), 'exists');
  await chmod(join(root, 'docs/copy.md'), 0o755);
  await symlink('copy.md', join(root, 'docs/link'));
  await files.copy(share, 'docs', undefined, 'src/docs');
  assert.equal(await readFile(join(root, 'src/docs/copy.md'), 'utf8'), '# readme\n');
  assert.equal((await stat(join(root, 'src/docs/copy.md'))).mode & 0o777, 0o755);
  assert.equal((await lstat(join(root, 'src/docs/link'))).isSymbolicLink(), true);
  const cancelled = AbortSignal.abort();
  await fails(files.copy(share, 'docs', undefined, 'docs2', cancelled), 'cancelled');
  await fails(files.copy(share, 'docs', undefined, 'docs/self'), 'invalid');

  const linked = await files.entry(share, 'docs/link');
  await files.copy(share, 'docs/link', linked.version, 'docs/link2');
  await files.remove(share, 'docs/link', linked.version);
  assert.deepEqual((await readdir(join(root, 'docs'))).sort(), ['README.md', 'copy.md', 'link2']);
  assert.deepEqual(await files.summary(share, 'docs/copy.md'), { items: 1, bytes: 9, locked: false });
  assert.deepEqual(await files.summary(share, 'docs'), { items: 3, bytes: 18, locked: false });
  await files.move(share, 'docs', undefined, 'src/papers');
  await files.remove(share, 'src', undefined);
  assert.deepEqual(await readdir(root), []);
});

test('含锁定内容的文件夹可以移动，不能删除或复制', async t => {
  const { root, files, share } = await shared(t);
  await mkdir(join(root, 'src/.git'));
  await writeFile(join(root, 'src/.git/config'), '[core]');
  assert.deepEqual(await files.summary(share, 'src'), { items: 2, bytes: 24, locked: true });
  await fails(files.remove(share, 'src', undefined), 'locked');
  await fails(files.copy(share, 'src', undefined, 'copy'), 'locked');
  await fails(files.remove(share, 'src/.git', undefined), 'locked');
  assert.deepEqual((await readdir(root)).sort(), ['README.md', 'src']);
  await files.move(share, 'src', undefined, 'app');
  assert.equal(await readFile(join(root, 'app/.git/config'), 'utf8'), '[core]');
  await writeFile(join(root, '.env'), 'TOKEN=1');
  const locked = await files.entry(share, 'app').then(() => files.list(share, ''));
  assert.equal(locked.entries.find(({ name }) => name === '.env').blocked, 'locked');
});

test('凭据文件按磁盘上的实际名字核对，不能改名、复制或删除', async t => {
  const { root, files, share } = await shared(t);
  await writeFile(join(root, 'credentials'), 'secret');
  await mkdir(join(root, '.ssh'));
  const before = (await readdir(root)).sort();
  const names = ['credential\u017f', '.\u017fsh'];
  if (!(await lstat(join(root, names[0])).catch(() => null))) return t.skip('这个磁盘区分这两种写法');
  for (const name of names) {
    const { version } = await files.entry(share, name);
    await fails(files.move(share, name, version, 'plain'), 'locked');
    await fails(files.copy(share, name, version, 'plain'), 'locked');
    await fails(files.remove(share, name, version), 'locked');
  }
  assert.deepEqual((await readdir(root)).sort(), before);
});

test('凭据文件按磁盘认名字的规则核对，已经在磁盘上的也一样', async t => {
  const { root, files, share } = await shared(t);
  const { version } = await files.entry(share, 'README.md');
  const odd = ['credential\u017f.json', '.\u017f\u017fh', '.env\u200c', '\uf029npmrc', '.aws\uf000x', '.kube\uf02a'];
  for (const name of odd) {
    await fails(files.writeFile(share, name, null), 'locked');
    await fails(files.makeDirectory(share, name), 'locked');
    await fails(files.makeDirectory(share, `src/${name}`), 'locked');
    await fails(files.move(share, 'README.md', version, name), 'locked');
    await fails(files.move(share, 'src', undefined, name), 'locked');
    await fails(files.copy(share, 'README.md', version, name), 'locked');
  }
  assert.deepEqual((await readdir(root)).sort(), ['README.md', 'src']);

  /* 已经在磁盘上的，写入和替换以后仍然锁定。 */
  const [saved, folder] = ['src/credential\u017f.json', 'src/.\u017f\u017fh'];
  await writeFile(join(root, saved), '');
  await writeFile(join(root, 'src/credentials.json'), 'secret');
  await mkdir(join(root, folder));
  await writeFile(join(root, folder, 'config'), 'secret');
  for (const replaced of [false, true]) {
    if (replaced) {
      await writeFile(join(root, 'next'), 'secret');
      await rename(join(root, 'next'), join(root, 'src/credentials.json'));
    }
    const { entries } = await files.list(share, 'src');
    const locked = entries.filter(({ blocked }) => blocked === 'locked').map(({ name }) => name);
    assert.deepEqual(
      locked,
      entries.map(({ name }) => name).filter(name => name !== 'token.ts')
    );
    assert.ok(locked.length >= 2);
    for (const path of [saved, `src/${locked[0]}`, `${folder}/config`])
      await fails(files.openFile(share, path), 'locked');
  }
  const seen = (await files.entry(share, saved)).version;
  await fails(files.writeFile(share, saved, seen), 'locked');
  await fails(files.move(share, saved, seen, 'plain'), 'locked');
  await fails(files.copy(share, saved, seen, 'plain'), 'locked');
  await fails(files.remove(share, saved, seen), 'locked');
  await fails(files.list(share, folder), 'locked');
  await fails(files.copy(share, 'src', undefined, 'copied'), 'locked');
  await fails(files.remove(share, 'src', undefined), 'locked');
});

test('名字里带这些字符的普通文件照常列出、打开、保存和改名', async t => {
  const { root, files, share } = await shared(t);
  const ordinary = ['notes\uf000 draft.txt', 'a\uf025b\uf028c.md', 'b\uf02a.txt', '\u{1f468}\u200d\u{1f469}.md'];
  for (const name of ordinary) await writeFile(join(root, name), 'text');
  const { entries } = await files.list(share, '');
  for (const name of ordinary) {
    const entry = entries.find(item => item.name === name);
    assert.equal(entry?.blocked, undefined, escape(name));
    const { handle } = await files.openFile(share, name);
    assert.equal(await handle.readFile('utf8'), 'text');
    await handle.close();
    await save(files, share, name, entry.version, 'next');
    await files.move(share, name, (await files.entry(share, name)).version, `src/${name}`);
    assert.equal(await readFile(join(root, 'src', name), 'utf8'), 'next');
  }
  assert.equal((await readdir(join(root, 'src'))).length, ordinary.length + 1);
});

test('按名字查找子文件夹里的条目，不进锁定的文件夹，到上限说明结果不完整', async t => {
  const { root, files, share } = await shared(t);
  await mkdir(join(root, 'src/deep/.git'), { recursive: true });
  await writeFile(join(root, 'src/deep/Token-2.ts'), '');
  await writeFile(join(root, 'src/deep/.git/token'), '');
  const found = await files.search(share, '', ' token ');
  assert.deepEqual(found.entries.map(entry => [entry.path, entry.parent]).sort(), [
    ['src/deep/Token-2.ts', 'src/deep'],
    ['src/token.ts', 'src']
  ]);
  assert.equal(found.partial, false);
  assert.deepEqual(names(await files.search(share, 'src/deep', 'token')), ['Token-2.ts']);
  assert.equal((await files.search(share, '', 'token', { limit: 1 })).partial, true);
  await fails(files.search(share, '', '  '), 'invalid');
  await fails(files.search(share, '', 'x', { signal: AbortSignal.abort() }), 'cancelled');
});

test('查找和统计跳过打不开的子文件夹，删除则拒绝', { skip: process.getuid?.() === 0 }, async t => {
  const { root, files, share } = await shared(t);
  await mkdir(join(root, 'src/private'), { mode: 0o000 });
  assert.deepEqual(names(await files.search(share, '', 'token')), ['token.ts']);
  assert.equal((await files.summary(share, 'src')).items, 2);
  await fails(files.remove(share, 'src', undefined), 'permission');
  assert.ok((await readdir(join(root, 'src'))).includes('token.ts'));
});

test('文件清单按时停下并说明不完整；请求取消时不再继续', async t => {
  const { files, share } = await shared(t);
  const late = await files.inventory(share, '', { limit: 10, timeoutMs: -1 });
  assert.deepEqual([late.files, late.partial], [[], true]);
  await fails(files.inventory(share, '', { limit: 10, signal: AbortSignal.abort() }), 'cancelled');
});

test('系统错误换成固定的原因码，说不清的不带出细节', () => {
  assert.equal(reasonOf(Object.assign(new Error('/Users/me/x'), { code: 'ENOSPC' })), 'full');
  assert.equal(reasonOf(Object.assign(new Error(), { code: 'EIO' })), 'unavailable');
  assert.equal(reasonOf(new Error('/Users/me/x')), 'unavailable');
  assert.equal(reasonOf(undefined), 'unavailable');
});
