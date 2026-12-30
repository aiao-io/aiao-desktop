import AxeBuilder from '@axe-core/playwright';
import assert from 'node:assert/strict';
import { access, chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { expect } from 'playwright/test';
import { inspectFolder } from '../../../apps/gateway/src/core/shared-folders.mjs';
import { createShared } from '../../../apps/gateway/src/core/shared.mjs';
import { gitHome } from '../../../apps/gateway/test/support/git-remote.mjs';
import { COMPUTER, desktopFixture } from '../remote-folders-support.mjs';
import { localVscodeRoute, VSCODE } from './workbench-artifact.mjs';

/** 用 Aiao Code 打开远程文件夹（ADESK-US-224）：真实网关、桌面正式构建和 Aiao Code 正式构建（`AIAO_VSCODE_DIST`）。 */

const BINARY = Buffer.from([0, 255, 128, 13, 10, 1]);
const CRLF = '\uFEFFexport const answer = 42;\r\nexport const name = "中文";\r\n';

async function site(t, { writable = true, repository = true, files = {} } = {}) {
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'aiao-remote-workspace-')));
  /* 桌面还开着，文件夹里可能正有 Git 在写。 */
  t.after(() => rm(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const machine = gitHome(outside);
  const root = join(outside, 'Site');
  const write = async (path, content) => {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), content);
  };
  const tracked = { 'README.md': 'one\ntwo\n', 'src/main.ts': CRLF, 'src/icon.bin': BINARY, '.gitignore': 'dist/\n' };
  for (const [path, content] of Object.entries({ ...tracked, ...files })) await write(path, content);
  const git = (...args) => machine.git(root, ...args);
  if (repository) {
    git('init', '--quiet');
    git('add', '.');
    git('commit', '--quiet', '--message', 'first');
  }
  await write('dist/bundle.js', 'ignored');
  await write('.env', 'SECRET=1');
  const folders = createShared({ env: machine.env });
  folders.set([{ ...(await inspectFolder(root)), writable }]);
  const read = path => readFile(join(root, path), 'utf8');
  return { root, git, folders, write, read };
}

/** 记下 Aiao Code 收到的每一条消息，和它用来核对的入口。 */
function observe(origin) {
  if (location.origin !== origin) return;
  const url = new URL(location.href);
  url.searchParams.set('workbench-verify', '');
  history.replaceState(null, '', url);
  const received = (window.received = []);
  const keep = ({ data, ports }) => {
    received.push(typeof data === 'string' ? data : JSON.stringify(data));
    for (const port of ports) port.addEventListener('message', keep);
  };
  window.addEventListener('message', keep, true);
}

async function start(t, { locale, terminal, ...options } = {}) {
  const place = await site(t, options);
  const fixture = await desktopFixture(t, { folders: place.folders, locale, terminal });
  const { page } = fixture;
  await page.context().route(new RegExp(`^${VSCODE}/`), localVscodeRoute());
  await page.context().addInitScript(observe, VSCODE);
  const code = page.locator('.win[data-app="vscode"]');
  const conflict = code.locator('[data-workspace-conflict]');
  return {
    ...place,
    ...fixture,
    root: place.root,
    code,
    state: code.locator('[data-remote-workspace-state]'),
    notes: code.locator('[data-remote-workspace-notes]'),
    failure: code.locator('[data-webapp-reason]'),
    conflict,
    choose: choice => conflict.locator(`[data-conflict-choice="${choice}"]`).click()
  };
}

/** 等编辑器就绪，返回操作它的几个动作。 */
async function editor(page, code) {
  await expect(code.locator('[data-webapp-state="ready"]')).toBeVisible({ timeout: 30_000 });
  const frame = await (await code.locator('iframe').elementHandle()).contentFrame();
  await frame.waitForFunction(() => window.workbench);
  await frame.evaluate(() => window.workbench.ready);
  const source = frame.getByRole('textbox', { name: '项目源码' });
  const item = path => frame.locator(`[data-tree-path=${JSON.stringify(path)}]`);
  const select = async path => {
    await item(path).dblclick();
    await expect(
      frame.locator('[role="tab"][aria-selected="true"]').filter({ hasText: path.split('/').at(-1) })
    ).toHaveCount(1);
  };
  return {
    frame,
    item,
    select,
    problems: frame.locator('[data-log="problems"]'),
    output: frame.locator('[data-log="output"]'),
    async type(path, text) {
      await select(path);
      await source.press('ControlOrMeta+a');
      await source.pressSequentially(text);
    },
    async append(path, text) {
      await select(path);
      await source.press('ControlOrMeta+End');
      await source.pressSequentially(text);
    },
    save: () => source.press('ControlOrMeta+s'),
    files: () => frame.evaluate(() => Object.keys(window.workbench.session.state.files).sort()),
    text: path => frame.evaluate(name => window.workbench.session.state.files[name], path),
    modified: path => frame.evaluate(name => window.workbench.session.isModified(name), path),
    async close() {
      await frame.locator('[data-window-action="close"]').dispatchEvent('click');
      await expect(code).toHaveCount(0);
    },
    async menu(path, id) {
      await item(path).click({ button: 'right' });
      await frame.locator(`[data-menu-id="${id}"]`).click();
    }
  };
}

/** 从 Finder 打开当前文件夹。 */
async function openFolder(fixture, name = 'Open in Aiao Code') {
  await fixture.finder.locator('[data-body]').click({ button: 'right', position: { x: 500, y: 330 } });
  await fixture.menu(name).click();
}

async function openCode(t, options) {
  const fixture = await start(t, options);
  await fixture.openShare('Site');
  await openFolder(fixture);
  return { ...fixture, entry: fixture.item, ...(await editor(fixture.page, fixture.code)) };
}

async function accessible(page, selector) {
  const { violations } = await new AxeBuilder({ page }).include(selector).analyze();
  assert.deepEqual(
    violations.map(({ id, nodes }) => [id, nodes.map(({ html }) => html)]),
    []
  );
}

const exists = path =>
  access(path).then(
    () => true,
    () => false
  );

test('打开后直接编辑远程文件：保存、新建、改名、移动、删除都落在那台电脑上，编辑器拿不到地址和凭据', async t => {
  const fixture = await start(t);
  const { page, root, read, item: entry, finder, gateway, errors, code, state, notes } = fixture;
  const tokens = new Set();
  page.on('request', request => {
    const token = request.headers()['authorization']?.replace('Bearer ', '');
    if (token) tokens.add(token);
  });
  await fixture.openShare('Site');
  await openFolder(fixture);
  const ide = await editor(page, code);
  await expect(ide.frame.locator('[data-slot="workspace-label"]')).toHaveText(`Site — ${COMPUTER}`);
  assert.deepEqual(await ide.files(), ['.gitignore', 'README.md', 'src/icon.bin', 'src/main.ts']);
  await expect(state).toHaveText(`Site on ${COMPUTER}`);
  await expect(notes).toContainText(
    'Files ignored by Git, links, and files that may contain passwords or keys aren’t loaded.'
  );
  await expect(notes).toContainText('Commits don’t run hooks.');
  await expect(notes).toContainText(`The terminal in this window runs in the browser, not on ${COMPUTER}.`);

  /* 连续保存，字节与编辑内容一致；没改的文件连修改时间都不变。 */
  const before = await stat(join(root, 'src/main.ts'), { bigint: true });
  await ide.type('README.md', 'first edit');
  await ide.save();
  await expect.poll(() => read('README.md')).toBe('first edit');
  await ide.type('README.md', 'second edit');
  await ide.save();
  await expect.poll(() => read('README.md')).toBe('second edit');
  await expect.poll(() => ide.modified('README.md')).toBe(false);
  await expect(fixture.conflict).toHaveCount(0);
  assert.equal((await stat(join(root, 'src/main.ts'), { bigint: true })).ctimeNs, before.ctimeNs);
  assert.equal(await read('src/main.ts'), CRLF);
  assert.deepEqual(await readFile(join(root, 'src/icon.bin')), BINARY);

  /* 改一行 CRLF 文本，其余的行、换行和开头的 BOM 都不变。 */
  await ide.append('src/main.ts', '// end');
  await ide.save();
  await expect.poll(() => read('src/main.ts')).toBe(`${CRLF}// end`);
  await expect.poll(() => ide.modified('src/main.ts')).toBe(false);

  /* 新建文件和文件夹、改名、移动、删除。 */
  await ide.frame.evaluate(async () => {
    const { session } = window.workbench;
    session.edit('docs/guide/new.md', 'new file\n');
    await session.save();
  });
  assert.equal(await read('docs/guide/new.md'), 'new file\n');
  await ide.frame.evaluate(() => window.workbench.session.rename('docs/guide/new.md', 'docs/guide/renamed.md'));
  assert.equal(await read('docs/guide/renamed.md'), 'new file\n');
  await ide.frame.evaluate(() => window.workbench.session.move('docs/guide', 'manual/guide'));
  assert.equal(await read('manual/guide/renamed.md'), 'new file\n');
  assert.equal(await exists(join(root, 'docs/guide')), false);
  await expect(entry('manual')).toHaveCount(1);
  await ide.menu('README.md', 'delete');
  await ide.frame.getByRole('button', { name: '永久删除' }).click();
  await expect.poll(() => exists(join(root, 'README.md'))).toBe(false);
  await expect(entry('README.md')).toHaveCount(0);
  const left = ['.gitignore', 'manual/guide/renamed.md', 'src/icon.bin', 'src/main.ts'];
  await expect.poll(() => ide.files()).toEqual(left);

  /* 做不成时恢复原状并说明原因。 */
  await writeFile(join(root, 'taken.ts'), 'taken');
  await ide.frame.evaluate(() => window.workbench.session.rename('src/main.ts', 'taken.ts').catch(() => undefined));
  assert.equal(await read('taken.ts'), 'taken');
  assert.equal(await read('src/main.ts'), `${CRLF}// end`);
  assert.deepEqual(await ide.files(), left);
  await expect(ide.problems).toContainText('An item with this name already exists.');

  /* 编辑器收到的消息和它存下的内容里，没有网关地址、会话凭据和远程绝对路径。 */
  const stored = await ide.frame.evaluate(async () => {
    const texts = [...window.received, JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })];
    const decoder = new TextDecoder('latin1');
    const visit = async folder => {
      for await (const entry of folder.values()) {
        texts.push(entry.name);
        if (entry.kind === 'directory') await visit(entry);
        else
          await entry.getFile().then(
            async file => texts.push(decoder.decode(await file.arrayBuffer())),
            () => undefined
          );
      }
    };
    await visit(await navigator.storage.getDirectory());
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      for (const store of db.objectStoreNames)
        texts.push(
          await new Promise(resolve => {
            const request = db.transaction(store).objectStore(store).getAll();
            request.onsuccess = () => resolve(JSON.stringify(request.result));
          })
        );
      db.close();
    }
    return texts;
  });
  assert.ok(stored.length > 20 && stored.some(text => text.includes('renamed.md')), '确实记下了消息和存储');
  assert.ok(tokens.size > 0);
  for (const secret of [new URL(gateway.url).host, root, ...tokens])
    assert.ok(!stored.some(text => text.includes(secret)), `编辑器里出现了 ${secret}`);
  await accessible(page, '[data-remote-workspace]');
  assert.equal(await finder.count(), 1);
  assert.deepEqual(errors, []);
});

test('别处改过的文件不直接覆盖：看差异后取消、保留两份或保存自己的；删掉的可以重新保存', async t => {
  const { page, root, read, write, conflict, choose, ...ide } = await openCode(t);
  const title = conflict.getByRole('heading');
  await ide.type('README.md', 'mine');
  await write('README.md', 'theirs\ntwo\n');
  await ide.save();
  await expect(title).toHaveText(`“README.md” also changed on ${COMPUTER}`);
  await expect(conflict.locator('[data-workspace-diff] .line:not(.hunk)')).toHaveText([
    '1 − theirs',
    '2 − two',
    '1 + mine'
  ]);
  await accessible(page, '[data-workspace-conflict]');

  /* 取消：什么都不写，编辑内容还在，原因看得见。 */
  await choose('cancel');
  await expect(conflict).toHaveCount(0);
  await expect(ide.problems).toContainText('Your edits are still in the editor.');
  assert.equal(await read('README.md'), 'theirs\ntwo\n');
  assert.equal(await ide.text('README.md'), 'mine');
  assert.equal(await ide.modified('README.md'), true);

  /* 再保存仍然要问；保留两份后，另一份在旁边，并在编辑器里打开。 */
  await ide.save();
  await expect(conflict).toContainText(`README (${COMPUTER}).md`);
  await choose('keepBoth');
  await expect.poll(() => read('README.md')).toBe('mine');
  assert.equal(await read(`README (${COMPUTER}).md`), 'theirs\ntwo\n');
  await expect.poll(() => ide.text(`README (${COMPUTER}).md`)).toBe('theirs\ntwo\n');
  await expect.poll(() => ide.modified('README.md')).toBe(false);

  /* 保存自己的。几个文件一起保存时，没有冲突的照常写。 */
  await write('README.md', 'theirs again\n');
  await write('src/icon.bin', Buffer.from([0, 9, 9]));
  await ide.frame.evaluate(() => {
    const { session } = window.workbench;
    session.edit('README.md', 'mine again');
    session.edit('src/icon.bin', new Uint8Array([0, 7]));
    session.edit('src/main.ts', 'export {};');
    session.save().catch(() => undefined);
  });
  await expect(conflict).toContainText('File 1 of 2');
  assert.equal(await read('src/main.ts'), 'export {};');
  const first = await conflict.textContent();
  await choose('replace');
  await expect(conflict).toContainText('File 2 of 2');
  assert.match(first + (await conflict.textContent()), /This isn’t a text file/u);
  await choose('replace');
  await expect.poll(() => read('README.md')).toBe('mine again');
  await expect.poll(async () => [...(await readFile(join(root, 'src/icon.bin')))]).toEqual([0, 7]);

  await rm(join(root, 'README.md'));
  await ide.type('README.md', 'restored');
  await ide.save();
  await expect(title).toHaveText(`“README.md” was deleted on ${COMPUTER}`);
  await choose('replace');
  await expect.poll(() => read('README.md').catch(() => '')).toBe('restored');

  /* 只有修改时间变了不算冲突。 */
  await writeFile(join(root, 'README.md'), 'restored');
  await ide.type('README.md', 'touched');
  await ide.save();
  await expect.poll(() => read('README.md')).toBe('touched');
  await expect(conflict).toHaveCount(0);
});

test('只读的文件夹能看不能存，编辑内容可以存到别处；超过上限时说明是哪一项，不打开残缺的项目', async t => {
  const fixture = await start(t, { writable: false });
  const { page, code, state, read, failure, menu, item, finder, root, write, folders } = fixture;
  await fixture.openShare('Site');
  await openFolder(fixture);
  const ide = await editor(page, code);
  await expect(state).toContainText('Read-only: changes can’t be saved here');
  await ide.type('README.md', 'not allowed');
  await ide.save();
  await expect(ide.problems).toContainText('This folder is shared as read-only.');
  assert.equal(await read('README.md'), 'one\ntwo\n');
  assert.equal(await ide.text('README.md'), 'not allowed');
  await ide.frame.locator('[data-action="title-menu"]').click();
  await ide.frame.locator('[data-menu-id="desktop-export-file"]').press('Enter');
  const panel = page.locator('[data-file-panel]');
  const place = (await panel.locator('[data-fp-path]').textContent()).trim().split(/\W+/u).at(-1);
  await panel.locator('[data-fp-name]').fill('kept.md');
  await panel.locator('[data-fp-confirm]').click();
  await expect(panel).toHaveCount(0);
  /* 面板先关、文件后写，写入之前关掉窗口就不写了：等编辑器说复制好了再关。 */
  await expect(ide.output).toContainText('已复制到桌面：kept.md');
  await ide.close();
  await finder.locator(`[data-place="${place}"]`).click();
  await item('kept.md').dblclick();
  const kept = fixture.helpers.win('textedit');
  await expect(kept.getByRole('textbox').first()).toHaveText('not allowed');
  await kept.locator('.tl .c').click();
  await finder.locator('[data-place="Volumes/Site"]').click();

  const tooLarge = async (path, reason) => {
    await openFolder(fixture);
    await expect(failure).toHaveText(reason, { timeout: 30_000 });
    await expect(code.locator('iframe')).toHaveCount(0);
    await rm(join(root, path), { recursive: true });
    await code.locator('.tl .c').click();
    await expect(code).toHaveCount(0);
  };
  await write('big/video.dat', Buffer.alloc(3 * 1024 * 1024));
  await tooLarge(
    'big',
    '“big/video.dat” is 3.1 MB. Aiao Code can open files up to 2.1 MB each. Open a subfolder without this file instead.'
  );
  for (let index = 0; index < 11; index++) await write(`big/${index}.dat`, Buffer.alloc(2 * 1024 * 1024 - index));
  await tooLarge('big', /^The files in this folder total 23\.1 MB\. Aiao Code can open up to 21 MB\./u);
  await Promise.all(Array.from({ length: 2005 }, (_, index) => write(`many/${index % 9}/${index}.txt`, `${index}`)));
  await openFolder(fixture);
  await expect(failure).toHaveText(
    'This folder has 2009 files. Aiao Code can open up to 2000. Open a subfolder instead.'
  );
  await accessible(page, '.win[data-app="vscode"]');
  await code.locator('.tl .c').click();
  /* 按提示改为打开子文件夹。 */
  await item('src').click({ button: 'right' });
  await menu('Open in Aiao Code').click();
  const inner = await editor(page, code);
  assert.deepEqual(await inner.files(), ['icon.bin', 'main.ts']);
  assert.equal(await finder.count(), 1);
  assert.equal(folders.list().length, 1);
});

test('Python、Go、Shell、没有扩展名的脚本和 Makefile 都能编辑，只改动的那一行变；其他编码的文件字节不变', async t => {
  const texts = {
    'app/main.py': 'def main():\n    return "你好"\n',
    'server.go': 'package main\n\nfunc main() {\n\trun()\n}\n',
    'deploy.sh': '#!/bin/sh\necho done\n',
    'bin/run': '#!/usr/bin/env node\n',
    Makefile: 'build:\n\tgo build\n',
    'setup.bat': '\uFEFF@echo off\r\necho done\r\n'
  };
  const gbk = Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0a]);
  const { page, root, read, conflict, finder, menu, code, ...fixture } = await start(t, {
    files: { ...texts, 'legacy.txt': gbk }
  });
  await chmod(join(root, 'deploy.sh'), 0o755);
  await fixture.openShare('Site');
  await openFolder({ finder, menu });
  const ide = await editor(page, code);
  for (const [path, text] of Object.entries(texts)) {
    await ide.append(path, '# end');
    await ide.save();
    await expect.poll(() => read(path)).toBe(`${text}# end`);
    await expect.poll(() => ide.modified(path)).toBe(false);
  }
  assert.equal((await stat(join(root, 'deploy.sh'))).mode & 0o777, 0o755);
  assert.equal(
    await ide.frame.evaluate(() => window.workbench.session.state.files['legacy.txt'] instanceof Uint8Array),
    true
  );
  assert.deepEqual(await readFile(join(root, 'legacy.txt')), gbk);
  await expect(conflict).toHaveCount(0);
});

test('源代码管理与在那台电脑上运行 Git 一致；打开的是子文件夹时不提交外面的改动', async t => {
  const fixture = await openCode(t);
  const { page, root, git, read, write, entry, code, errors, ...ide } = fixture;
  const porcelain = () =>
    git('status', '--porcelain', '-z', '--untracked-files=all').split('\0').filter(Boolean).sort();
  /* 编辑器自己的 Git 视图显示的，和命令行看到的一样。 */
  const status = view =>
    view.frame.evaluate(async () => {
      const { backend, state } = window.workbench.session;
      const { entries } = await backend.status(state.projectId);
      return entries.map(({ index, worktree, path }) => `${index}${worktree} ${path}`).sort();
    });
  const texts = kind =>
    ide.frame.evaluate(async side => {
      const { backend, state } = window.workbench.session;
      const { base, modified } = await backend.readDiff(state.projectId, 'README.md', side);
      return [base.text, modified.text];
    }, kind);
  const button = name => ide.frame.getByRole('button', { name, exact: true });
  const change = name => ide.frame.getByRole('treeitem', { name, exact: true });
  /** 点改动列表里某个文件旁边的按钮；鼠标移到那一行才出现。 */
  const act = async (row, name) => {
    await change(row).hover();
    await button(name).click();
  };

  await ide.type('README.md', 'one\nTWO');
  await ide.save();
  await expect.poll(() => read('README.md')).toBe('one\nTWO');
  await ide.frame.evaluate(async () => {
    const { session } = window.workbench;
    session.edit('src/new file.ts', 'new\n');
    await session.save();
  });
  assert.deepEqual(porcelain(), [' M README.md', '?? .env', '?? src/new file.ts']);
  assert.deepEqual(await status(ide), porcelain());
  assert.deepEqual(await texts('working'), ['one\ntwo\n', 'one\nTWO']);

  await button('切换 Git 视图').click();
  for (const name of ['README.md，已修改', 'src/new file.ts，未跟踪', '.env，未跟踪'])
    await expect(change(name)).toHaveCount(1);
  await change('README.md，已修改').click();
  await expect(ide.frame.locator('[role="tab"][aria-selected="true"]').filter({ hasText: 'README.md' })).toHaveCount(1);

  /* 全部暂存不碰凭据文件；单独暂存它会说明原因。 */
  await button('暂存所有更改').click();
  await expect.poll(porcelain).toEqual(['?? .env', 'A  src/new file.ts', 'M  README.md']);
  await expect.poll(() => status(ide)).toEqual(porcelain());
  assert.deepEqual(await texts('staged'), ['one\ntwo\n', 'one\nTWO']);
  await act('.env，未跟踪', '暂存更改 .env');
  await expect(ide.problems).toContainText('This item is locked');
  await act('src/new file.ts，已添加', '取消暂存 src/new file.ts');
  await expect.poll(porcelain).toEqual(['?? .env', '?? src/new file.ts', 'M  README.md']);

  /* 放弃改动：新文件删掉，编辑器里也没有了。之后又改过的不动。 */
  await act('src/new file.ts，未跟踪', '删除未跟踪文件 src/new file.ts');
  await button('删除文件').click();
  await expect.poll(porcelain).toEqual(['?? .env', 'M  README.md']);
  await expect.poll(() => ide.files()).toEqual(['.gitignore', 'README.md', 'src/icon.bin', 'src/main.ts']);
  await write('src/main.ts', 'changed elsewhere\n');
  await button('刷新').click();
  await act('src/main.ts，已修改', '丢弃更改 src/main.ts');
  await button('丢弃更改').click();
  await expect(ide.problems).toContainText('isn’t the version loaded here');
  assert.equal(await read('src/main.ts'), 'changed elsewhere\n');
  git('checkout', '--', 'src/main.ts');

  /* 提交和历史。 */
  await ide.frame.getByRole('textbox', { name: '提交说明' }).fill('提交：改了说明');
  await button('提交已暂存内容').click();
  await expect.poll(() => git('log', '-1', '--format=%s').trim()).toBe('提交：改了说明');
  await expect.poll(() => status(ide)).toEqual(['?? .env']);
  assert.equal(git('show', 'HEAD:README.md'), 'one\nTWO');
  const history = await ide.frame.evaluate(() => {
    const { backend, state } = window.workbench.session;
    return backend.history(state.projectId);
  });
  assert.deepEqual(
    history.map(({ oid, message }) => `${oid} ${message}`),
    git('log', '--format=%H %s').trimEnd().split('\n')
  );
  await ide.close();

  /* 只打开子文件夹：看得到里面的改动；外面有已暂存的内容时不替用户提交。 */
  await write('src/main.ts', 'inside\n');
  await write('README.md', 'outside\n');
  git('add', '--all', '--', 'README.md', 'src');
  await entry('src').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open in Aiao Code' }).click();
  const inner = await editor(page, code);
  assert.deepEqual(await status(inner), ['M  main.ts']);
  const commit = () =>
    inner.frame.evaluate(() => {
      const { backend, state } = window.workbench.session;
      return backend.commit(state.projectId, 'inside').then(
        () => 'done',
        error => error.message
      );
    });
  assert.match(await commit(), /staged changes outside this folder/u);
  git('reset', '--quiet', '--', 'README.md');
  await status(inner);
  assert.equal(await commit(), 'done');
  assert.deepEqual(git('show', '--format=%s', '--name-only').trim().split(/\n+/u), ['inside', 'src/main.ts']);
  assert.deepEqual(porcelain(), [' M README.md', '?? .env']);
  assert.equal(await exists(join(root, '.git/index.lock')), false);
  assert.deepEqual(errors, []);
});

test('断线、重连和刷新都不丢编辑内容；重新连上后先核对版本再保存', async t => {
  const fixture = await openCode(t);
  const { page, code, state, conflict, choose, read, write, errors, ...ide } = fixture;
  /** 只是断线时自己会连上。 */
  const back = async () => {
    fixture.mend();
    await expect(state).toHaveText(`Site on ${COMPUTER}`, { timeout: 40_000 });
  };
  await ide.type('README.md', 'draft one');
  fixture.cut();
  await expect(state).toContainText('Offline: your edits are kept');
  await ide.save();
  await expect(ide.problems).toContainText('Not connected to the remote computer.');
  assert.equal(await ide.text('README.md'), 'draft one');
  assert.equal(await read('README.md'), 'one\ntwo\n');
  await back();
  await ide.save();
  await expect.poll(() => read('README.md')).toBe('draft one');
  await expect(conflict).toHaveCount(0);

  /* 断线期间别处改过：重新连上后保存，先问。 */
  await ide.type('README.md', 'draft two');
  fixture.cut();
  await expect(state).toContainText('Offline');
  await write('README.md', 'changed while offline\n');
  await back();
  await ide.save();
  await expect(conflict.locator('[data-workspace-diff]')).toContainText('changed while offline');
  await choose('cancel');
  await expect(conflict).toHaveCount(0);

  /* 刷新桌面：窗口先说明没有连上；连上以后自动打开，草稿还在，保存前仍然先问。 */
  await expect.poll(() => ide.modified('README.md')).toBe(true);
  await page.waitForTimeout(1000);
  await page.reload();
  await expect(fixture.failure).toHaveText('Not connected to the remote computer.', { timeout: 30_000 });
  await expect(state).toContainText('Offline');
  await code.locator('[data-remote-workspace-connect]').click();
  const pairing = page.locator('.win.front[data-app="finder"]');
  await pairing.locator('[data-remote-code]').fill(fixture.gateway.issue());
  await pairing.locator('[data-remote-connect]').click();
  await expect(state).toHaveText(`Site on ${COMPUTER}`);
  await pairing.locator('.tl .c').click();
  const again = await editor(page, code);
  await expect.poll(() => again.text('README.md')).toBe('draft two');
  assert.equal(await read('README.md'), 'changed while offline\n');
  await again.select('README.md');
  await again.save();
  await expect(conflict.locator('[data-workspace-diff]')).toContainText('changed while offline');
  await choose('replace');
  await expect.poll(() => read('README.md')).toBe('draft two');
  assert.deepEqual(errors, []);
});

test('中文界面只用键盘打开、保存、处理冲突和提交；终端说明不在远程运行，并能打开那台电脑的终端', async t => {
  const fixture = await start(t, { locale: 'zh-CN', terminal: true });
  const { page, code, finder, state, notes, conflict, read, write, git, helpers, errors } = fixture;
  const { keyboard } = page;
  await fixture.openShare('Site');
  await finder.locator('[data-more]').press('Enter');
  const open = fixture.menu('用 Aiao Code 打开');
  await expect(open).toBeVisible();
  for (let step = 0; step < 12 && !(await open.evaluate(node => node === document.activeElement)); step++)
    await keyboard.press('ArrowDown');
  await expect(open).toBeFocused();
  await keyboard.press('Enter');
  const ide = await editor(page, code);
  const inside = () => ide.frame.evaluate(() => document.hasFocus());
  const focused = () => ide.frame.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  await expect.poll(inside).toBe(true);
  await expect(state).toHaveText(`${COMPUTER} 上的 Site`);
  await expect(notes).toContainText('被 Git 忽略的文件、链接，以及可能含有密码或密钥的文件没有载入。');
  await expect(notes).toContainText('提交时不运行提交钩子。');
  await expect(notes).toContainText(`这个窗口里的终端在浏览器里运行，不在 ${COMPUTER} 上。`);

  /* 打开、编辑、保存。 */
  await keyboard.press('ControlOrMeta+p');
  await keyboard.type('README');
  await expect(ide.frame.getByRole('option', { name: /README\.md/u }).first()).toBeVisible();
  await keyboard.press('Enter');
  await expect.poll(focused).toBe('项目源码');
  await keyboard.press('ControlOrMeta+a');
  await keyboard.type('键盘');
  await keyboard.press('ControlOrMeta+s');
  await expect.poll(() => read('README.md')).toBe('键盘');

  /* 冲突：先停在「取消」，Tab 不离开弹窗，处理完焦点回到编辑器。 */
  await write('README.md', '远程\n');
  await keyboard.type('二');
  await keyboard.press('ControlOrMeta+s');
  await expect(conflict.getByRole('heading')).toHaveText(`“README.md”在 ${COMPUTER} 上也改过`);
  await expect(conflict.locator('[data-conflict-choice="cancel"]')).toBeFocused();
  const visited = new Set();
  for (let step = 0; step < 6; step++) {
    await keyboard.press('Tab');
    visited.add(await conflict.locator(':focus').evaluate(node => node.textContent.trim()));
  }
  for (const name of ['取消', '保存我的', '保留两份']) assert.ok(visited.has(name), name);
  await keyboard.press('Escape');
  await expect(conflict).toHaveCount(0);
  await expect.poll(inside).toBe(true);
  await expect(ide.problems).toContainText('你的编辑仍在编辑器里。');
  await keyboard.press('ControlOrMeta+s');
  await expect(conflict.locator('[data-conflict-choice="cancel"]')).toBeFocused();
  const replace = conflict.locator('[data-conflict-choice="replace"]');
  for (let step = 0; step < 6 && !(await replace.evaluate(node => node === document.activeElement)); step++)
    await keyboard.press('Tab');
  await keyboard.press('Enter');
  await expect.poll(() => read('README.md')).toBe('键盘二');
  await expect.poll(inside).toBe(true);
  await expect.poll(() => ide.modified('README.md')).toBe(false);
  /* Tab 从刚才编辑的地方接着走，不从头开始。 */
  await keyboard.press('Tab');
  await keyboard.press('Shift+Tab');
  await expect.poll(focused).toBe('项目源码');

  /* 暂存并提交。 */
  const message = ide.frame.getByRole('textbox', { name: '提交说明' });
  /* 焦点在编辑器里也能用这个快捷键打开。 */
  const openChanges = async () => {
    /* 保存以后编辑器在后台生成预览，这时不接受别的命令。 */
    await expect(ide.frame.locator('[data-action="refresh-tree"]').first()).toBeEnabled();
    await keyboard.press('ControlOrMeta+Shift+g');
    await expect(message).toBeFocused();
  };
  await openChanges();
  const reach = async (target, key) => {
    for (let step = 0; step < 40 && !(await target.evaluate(node => node === document.activeElement)); step++)
      await keyboard.press(key);
    await expect(target).toBeFocused();
  };
  await reach(ide.frame.getByRole('button', { name: '暂存所有更改', exact: true }), 'Tab');
  await keyboard.press('Enter');
  await expect.poll(() => git('diff', '--cached', '--name-only').trim()).toBe('README.md');
  await expect(ide.frame.getByRole('treeitem', { name: '.env，未跟踪', exact: true })).toHaveCount(1);
  await openChanges();
  await keyboard.type('只用键盘');
  await keyboard.press('ControlOrMeta+Enter');
  await expect.poll(() => git('log', '-1', '--format=%s').trim()).toBe('只用键盘');

  /* 往回走出编辑器就是窗口底部的那一条，从那里打开那台电脑的终端。 */
  await reach(code.locator('[data-remote-workspace-terminal]'), 'Shift+Tab');
  await keyboard.press('Enter');
  const terminal = helpers.win('terminal');
  await expect(terminal.locator('.terminal-remote-form select')).toHaveJSProperty('selectedIndex', 1);
  await expect(terminal.locator('.terminal-remote-form')).toContainText(COMPUTER);
  await expect(terminal.locator('.terminal-remote-form button[type="submit"]')).toBeEnabled();
  assert.deepEqual(errors, []);
});
