import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { chromium } from 'playwright';

import { spawnOwned } from './fixtures/owned-process.mjs';
import { createHelpers } from './harness/helpers.mjs';
import { acceptsFiles } from './harness/user-file.mjs';

const START_TIMEOUT = 30_000;
const DEFAULT_DATABASE = 'aiao-desktop@0_1.sqlite';
const databaseOf = generation => `aiao-desktop-${generation}@0_1.sqlite`;

/** 当前数据指针、首次安装与抹除的日志，以及 OPFS 根目录的条目名。 */
export function state(page) {
  return page.evaluate(async () => {
    const parse = key => JSON.parse(localStorage.getItem(`aiao-desktop:${key}`) ?? 'null');
    const root = await navigator.storage.getDirectory();
    return {
      selection: parse('data-location'),
      pending: parse('starter-pending'),
      erasing: parse('erase-pending'),
      paths: await Array.fromAsync(root.keys())
    };
  });
}

export async function blockExternal(context, origin) {
  await context.route(
    url => url.origin !== origin,
    route => route.abort()
  );
}

function endpointOf(child) {
  return new Promise((resolve, reject) => {
    let output = '';
    const fail = reason => reject(new Error(`Chromium 没有启动（${reason}）：${output.slice(-500)}`));
    const timer = setTimeout(() => fail('超时'), START_TIMEOUT);
    child.once('error', error => fail(error.message));
    child.once('exit', code => fail(`退出码 ${code}`));
    child.stderr.on('data', chunk => {
      output += chunk;
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(output);
      if (!match) return;
      clearTimeout(timer);
      resolve(match[1]);
    });
  });
}

/** 能直接杀掉的 Chromium：Playwright 自己启动的浏览器只能正常关闭，而正常关闭会先把站点数据写完。 */
async function launch(userDataDir) {
  const child = spawnOwned(
    chromium.executablePath(),
    [
      '--headless=new',
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      '--use-mock-keychain',
      '--window-size=1440,900',
      /* 与 Playwright 的默认一致：Linux CI 上没有可用的浏览器沙箱。 */
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
      `--user-data-dir=${userDataDir}`,
      'about:blank'
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  const exited = new Promise(resolve => child.once('close', resolve));
  const kill = async () => {
    child.kill('SIGKILL');
    await exited;
  };
  try {
    const browser = await chromium.connectOverCDP(await endpointOf(child));
    return { context: browser.contexts()[0], kill };
  } catch (error) {
    await kill();
    throw error;
  }
}

/**
 * 一份可以反复启动、强杀的浏览器配置。Chromium 隔几秒到一分钟才把 localStorage 写盘，等它「恰好还没写」要看机器快慢；
 * 所以进程真的强杀，重开后再把 localStorage 摆成 `flushed`——上一次写盘那一刻的内容。OPFS 保持强杀后的原样。
 */
async function withCrashableDesktop(origin, run) {
  const userDataDir = await mkdtemp(join(tmpdir(), 'aiao-desktop-crash-'));
  let chrome;
  const newPage = async () => {
    chrome = await launch(userDataDir);
    await blockExternal(chrome.context, origin);
    const page = await chrome.context.newPage();
    page.on('dialog', dialog => dialog.accept());
    /* 与其余用例的 `serviceWorkers: 'block'`、`locale: 'en-US'` 相同；连上去的默认上下文没有这两个选项。 */
    await page.addInitScript(() => {
      navigator.serviceWorker.register = async () => undefined;
      Object.defineProperty(navigator, 'language', { value: 'en-US' });
    });
    return page;
  };
  const enter = async page => {
    await page.goto(`${origin}/?boot=0`, { waitUntil: 'commit' });
    const helpers = createHelpers(page);
    await helpers.restored();
    return { page, helpers };
  };
  try {
    await run({
      newPage,
      enter,
      open: async () => enter(await newPage()),
      crashAndReopen: async flushed => {
        await chrome.kill();
        const page = await newPage();
        await page.goto(`${origin}/manifest.webmanifest`);
        await page.evaluate(entries => {
          localStorage.clear();
          for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
        }, flushed);
        return enter(page);
      }
    });
  } finally {
    await chrome?.kill();
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 5 });
  }
}

const localEntries = page => page.evaluate(() => ({ ...localStorage }));

/** 从访达把一个文本文件存到桌面，等它出现在桌面上。 */
export async function saveOnDesktop({ page, helpers }, name) {
  await helpers.closeAll();
  await page.locator('#dock .di[data-app="finder"]').click();
  const finder = helpers.win('finder').last();
  await finder.locator('[data-place="Desktop"]').click();
  await acceptsFiles(finder.locator('[data-body]'));
  await finder
    .locator('input[type="file"]')
    .setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(`content of ${name}`) });
  await helpers.desktopIcon(name).waitFor();
}

/** 重开的桌面用的是 `selection` 指向的那份数据，有 `has`、没有 `lacks`，也没有另建默认库。 */
async function expectDesktop({ page, helpers }, { selection, has, lacks = [] }) {
  await helpers.desktopIcon(has).waitFor();
  for (const name of lacks) assert.equal(await helpers.desktopIcon(name).count(), 0, `不该出现 ${name}`);
  const reopened = await state(page);
  assert.deepEqual(reopened.selection, selection);
  assert.equal(reopened.pending, null);
  assert.equal(reopened.erasing, null);
  assert(reopened.paths.includes(databaseOf(selection.active)));
  assert(!reopened.paths.includes(DEFAULT_DATABASE));
}

/** 首次安装后什么都没写盘。 */
async function afterFirstInstall({ open, crashAndReopen }) {
  const desktop = await open();
  await saveOnDesktop(desktop, 'mine.txt');
  const { selection } = await state(desktop.page);
  assert.match(selection.active, /^[a-f0-9]{12}$/u);
  await expectDesktop(await crashAndReopen({}), { selection, has: 'mine.txt' });
}

/** 安装比第一次写盘还慢：盘上只有安装日志，没有指针；日志指向的正是已经写全、用户用过的那份。 */
async function afterSlowFirstInstall({ newPage, enter, crashAndReopen }) {
  const page = await newPage();
  await page.addInitScript(() => {
    const create = FileSystemFileHandle.prototype.createWritable;
    FileSystemFileHandle.prototype.createWritable = function (...args) {
      if (this.name.endsWith('.sqlite')) window.__flushed ??= { ...localStorage };
      return create.apply(this, args);
    };
  });
  const desktop = await enter(page);
  const flushed = await page.evaluate(() => window.__flushed);
  await saveOnDesktop(desktop, 'mine.txt');
  const { selection } = await state(page);
  assert.equal(JSON.parse(flushed['aiao-desktop:starter-pending']).generation, selection.active);
  assert.equal(flushed['aiao-desktop:data-location'], undefined);
  await expectDesktop(await crashAndReopen(flushed), { selection, has: 'mine.txt' });
}

async function afterRestore({ open, crashAndReopen }, archive) {
  const desktop = await open();
  const { page, helpers } = desktop;
  await saveOnDesktop(desktop, 'before-restore.txt');
  const flushed = await localEntries(page);
  const original = (await state(page)).selection;
  await helpers.launch('Disk Utility');
  const panel = page.locator('app-backup-panel');
  await panel.locator('input[type="file"]').setInputFiles({
    name: 'desktop.aiao-backup',
    mimeType: 'application/vnd.aiao.desktop-backup',
    buffer: archive
  });
  const confirm = panel.locator('[data-restore-confirm] button.pri');
  await confirm.waitFor();
  await Promise.all([page.waitForEvent('load', { timeout: 60_000 }), confirm.click()]);
  await helpers.restored();
  await saveOnDesktop(desktop, 'after-restore.txt');
  const { selection } = await state(page);
  assert.equal(selection.previous, original.active);
  const reopened = await crashAndReopen(flushed);
  await expectDesktop(reopened, { selection, has: 'after-restore.txt', lacks: ['before-restore.txt'] });
  await reopened.helpers.desktopIcon('in-backup.txt').waitFor();
}

async function signOut({ helpers }) {
  await helpers.launch('Settings');
  const settings = helpers.win('settings');
  await settings.locator('[data-account]').click();
  await settings.locator('[data-account-signout]').click();
  await settings.locator('[data-account-confirm]').click();
}

async function afterErase({ open, crashAndReopen }) {
  const desktop = await open();
  const { page, helpers } = desktop;
  await saveOnDesktop(desktop, 'before-erase.txt');
  const flushed = await localEntries(page);
  const original = (await state(page)).selection.active;
  await Promise.all([page.waitForEvent('load', { timeout: 60_000 }), signOut(desktop)]);
  await helpers.restored();
  await saveOnDesktop(desktop, 'after-erase.txt');
  const { selection } = await state(page);
  assert.notEqual(selection.active, original);
  const reopened = await crashAndReopen(flushed);
  await expectDesktop(reopened, { selection, has: 'after-erase.txt', lacks: ['before-erase.txt'] });
  assert(!(await state(reopened.page)).paths.some(path => path.includes(original)));
}

/** 抹除删到一半进程就死了，抹除意图也没写盘：用户要求过删除，下一次启动要接着删完。 */
async function duringErase({ open, crashAndReopen }) {
  const desktop = await open();
  const { page } = desktop;
  await saveOnDesktop(desktop, 'before-erase.txt');
  const flushed = await localEntries(page);
  const original = (await state(page)).selection.active;
  await page.evaluate(() => {
    const remove = FileSystemDirectoryHandle.prototype.removeEntry;
    FileSystemDirectoryHandle.prototype.removeEntry = async function (...args) {
      await remove.apply(this, args);
      window.__erasePaused = true;
      return new Promise(() => undefined);
    };
  });
  await signOut(desktop);
  await page.waitForFunction(() => window.__erasePaused === true);
  assert(
    (await state(page)).paths.some(path => path.includes(original)),
    '抹除应当只做了一部分'
  );
  const reopened = await crashAndReopen(flushed);
  await reopened.helpers.desktopIcon('prasenx.txt').waitFor();
  assert.equal(await reopened.helpers.desktopIcon('before-erase.txt').count(), 0);
  const { selection, erasing, paths } = await state(reopened.page);
  assert.notEqual(selection.active, original);
  assert.equal(erasing, null);
  assert(!paths.some(path => path.includes(original)));
}

const CASES = { afterFirstInstall, afterSlowFirstInstall, afterRestore, afterErase, duringErase };

/**
 * 浏览器进程在 localStorage 写盘之前被强杀，重开后仍是原来的数据。`archive` 是含桌面文件 `in-backup.txt` 的备份。
 * 返回各用例的名字与结果。
 */
export async function verifyCrashes(origin, archive) {
  const results = {};
  for (const [name, run] of Object.entries(CASES)) {
    await withCrashableDesktop(origin, desktop => run(desktop, archive)).catch(error => {
      throw new Error(`强杀后重开：${name}`, { cause: error });
    });
    results[name] = true;
  }
  return results;
}
