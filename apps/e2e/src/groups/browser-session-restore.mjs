import { createPersistentProfile } from '../fixtures/persistent-profile.mjs';
import { launchRealFocusChrome } from '../fixtures/real-focus-chrome.mjs';
import { PREFERENCES, RESUME_KEY, resumeSaved, surgery } from '../harness/database.mjs';
import { createHelpers } from '../harness/helpers.mjs';

const APP_ORIGIN_PATTERN = /^https?:\/\//;

/** 移动窗口后隔多久关掉浏览器（毫秒）；要明显短于用户能察觉的停顿，又给慢机器留出写库的时间。 */
const QUICK_CLOSE_DELAY = 250;
/** 从松手到开始关闭超过这么久的一轮不算数：隔得够久，写得慢的版本也能通过。 */
const QUICK_CLOSE_LIMIT = 380;
const QUICK_CLOSE_ROUNDS = 3;

async function appIds(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('.win:not(.closing)[data-app]')]
      .map(node => node.getAttribute('data-app'))
      .filter(Boolean)
  );
}

async function openProfilePage(profile, origin, restored = false) {
  const context = await profile.open();
  await context.route(
    url => {
      if (!APP_ORIGIN_PATTERN.test(url)) return false;
      return new URL(url).origin !== origin;
    },
    route => route.abort()
  );
  const page = context.pages()[0] ?? (await context.newPage());
  const helpers = createHelpers(page);
  await page.goto(`${origin}/?boot=0`, { waitUntil: 'load' });
  if (restored) await helpers.restored();
  else await helpers.win('finder').waitFor();
  return { context, page, helpers };
}

async function openOnly(page, helpers, name, id) {
  await helpers.closeAll();
  await helpers.launch(name);
  await helpers.win(id).waitFor();
  await page.waitForTimeout(700);
}

async function closeProfilePage(page) {
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await page.waitForTimeout(700);
  await page.close();
}

async function updateResumeSnapshot(context, origin, distRoot, update) {
  await surgery({ context, origin, distRoot }, async db => {
    const rows = await db.shell.rows(`SELECT "value" FROM "${PREFERENCES}" WHERE "key" = ?`, [RESUME_KEY]);
    if (!rows[0]) throw new Error('浏览器会话快照不存在');
    const current = JSON.parse(rows[0][0]);
    const next = update(current);
    await db.shell.execute(`UPDATE "${PREFERENCES}" SET "value" = ? WHERE "key" = ?`, [
      JSON.stringify(next),
      RESUME_KEY
    ]);
  });
}

/** 恢复出来的窗口与预期的出入；没有出入返回空列表。 */
function differences(apps, { has = [], lacks = [] }) {
  return [
    ...has.filter(id => !apps.includes(id)).map(id => `应有 ${id} 窗口，实际 ${apps}`),
    ...lacks.filter(id => apps.includes(id)).map(id => `不该有 ${id} 窗口，实际 ${apps}`)
  ];
}

/** 返回检查项的问题列表；中途出错时错误本身就是问题。 */
async function runCheck(task) {
  try {
    return await task();
  } catch (error) {
    return [String(error?.message ?? error)];
  }
}

/** 在真实焦点的浏览器里打开桌面，从程序坞启动一个应用。 */
async function openRealTab(chrome, origin, appId) {
  const page = await chrome.newPage();
  await page.goto(`${origin}/?boot=0`);
  await page.bringToFront();
  await page.waitFor(() => !!document.querySelector('.win[data-app="finder"]:not(.closing)'));
  await page.click(`#dock .di[data-app="${appId}"]`);
  await page.waitFor(id => !!document.querySelector(`.win[data-app="${id}"]:not(.closing)`), appId);
  return page;
}

/** 在桌面页上放一个内嵌页面并点进去，让焦点留在它里面。 */
async function focusEmbeddedPage(page) {
  await page.evaluate(() => {
    const frame = document.createElement('iframe');
    frame.id = 'smoke-embedded';
    frame.srcdoc = '<!doctype html><input style="position:fixed;inset:0;width:100%;height:100%">';
    frame.style.cssText = 'position:fixed;left:20px;top:60px;width:320px;height:120px;z-index:2147483647';
    return new Promise(resolve => {
      frame.addEventListener('load', () => resolve());
      document.body.append(frame);
    });
  });
  await page.click('#smoke-embedded');
  await page.waitFor(() => document.activeElement?.id === 'smoke-embedded');
}

const notesPosition = page =>
  page.evaluate(() => {
    const win = document.querySelector('.win[data-app="notes"]:not(.closing)');
    return win && `${win.offsetLeft},${win.offsetTop}`;
  });

/** 拖动 Notes 窗口再松手。松手前停一下：带着速度松手窗口还会滑行一段，位置要等滑完才定。 */
async function dragNotes(page, helpers) {
  const handle = await helpers.win('notes').locator('.nt-fmt').boundingBox();
  const [x, y] = [handle.x + 24, handle.y + 10];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 120, y + 70, { steps: 6 });
  await page.waitForTimeout(150);
  await page.mouse.move(x + 121, y + 70);
  await page.mouse.up();
}

/** 移动 Notes 窗口后马上关掉浏览器再打开；窗口在新位置返回 null，否则返回问题。 */
async function moveThenClose(session, origin) {
  const profile = await createPersistentProfile({ engine: session.engine });
  try {
    const first = await openProfilePage(profile, origin);
    await openOnly(first.page, first.helpers, 'Notes', 'notes');
    await resumeSaved({ context: first.context, origin, distRoot: session.distRoot }, ['notes']);
    const before = await notesPosition(first.page);
    await dragNotes(first.page, first.helpers);
    const released = performance.now();
    const moved = await notesPosition(first.page);
    await first.page.waitForTimeout(Math.max(0, QUICK_CLOSE_DELAY - (performance.now() - released)));
    const waited = Math.round(performance.now() - released);
    await first.context.close();
    if (moved === before) return `窗口没有被拖动，仍在 ${before}`;
    if (waited > QUICK_CLOSE_LIMIT) return `松手后 ${waited} 毫秒才开始关浏览器，这一轮不算数`;

    const restored = await openProfilePage(profile, origin, true);
    const after = await notesPosition(restored.page);
    await restored.context.close();
    return after === moved ? null : `松手 ${waited} 毫秒后关掉，窗口应在 ${moved}，实际 ${after}（移动前 ${before}）`;
  } finally {
    await profile.dispose();
  }
}

/** 第一个标签页开 Notes、第二个开 Calculator，切回第一个后退出浏览器；重开应恢复第一个的窗口。 */
async function returnToFirstTab(session, origin, { embedded = false } = {}) {
  const profile = await createPersistentProfile({ engine: session.engine });
  try {
    const chrome = await launchRealFocusChrome(profile);
    try {
      const desktop = { context: chrome, origin, distRoot: session.distRoot };
      const first = await openRealTab(chrome, origin, 'notes');
      if (embedded) await focusEmbeddedPage(first);
      await openRealTab(chrome, origin, 'calculator');
      await resumeSaved(desktop, ['finder', 'calculator']);
      await first.bringToFront();
      await resumeSaved(desktop, ['finder', 'notes']);
      /* 正常退出，不强杀：这里验的是窗口恢复；强杀后重开由 verify-initial-workspace 覆盖。 */
      await chrome.close();
    } finally {
      await chrome.kill();
    }
    const restored = await openProfilePage(profile, origin, true);
    const apps = await appIds(restored.page);
    await restored.context.close();
    return differences(apps, { has: ['notes'], lacks: ['calculator'] });
  } finally {
    await profile.dispose();
  }
}

/** 浏览器会话恢复的正式 Chromium 持久 profile 验收。 */
export const browserSessionRestore = {
  name: 'browser-session-restore',
  description:
    '持久 Chromium profile、浏览器重启恢复、直接关掉浏览器后重开、移动窗口后马上关掉浏览器、活跃标签页竞争、显式关闭和恢复失败边界',
  engines: ['chromium'],
  keys: [
    'sessionRestore.browserProcessRestartRestoresWindows',
    'sessionRestore.abruptCloseRestoresWindows',
    'sessionRestore.quickCloseKeepsMovedWindow',
    'sessionRestore.recentActiveTabWins',
    'sessionRestore.returnedTabWins',
    'sessionRestore.returnedToEmbeddedAppWins',
    'sessionRestore.activeTabDoesNotDuplicateResume',
    'sessionRestore.explicitCloseNotRestored',
    'sessionRestore.corruptSnapshotStartsFresh',
    'sessionRestore.failedWindowDoesNotBlock',
    'sessionRestore.persistentChromiumProfile'
  ],
  async run(session, server) {
    const origin = server?.origin ?? session.origin;
    const result = {};

    const restartProfile = await createPersistentProfile({ engine: session.engine });
    try {
      const first = await openProfilePage(restartProfile, origin);
      await openOnly(first.page, first.helpers, 'Notes', 'notes');
      await first.helpers.launch('Calculator');
      await first.helpers.win('calculator').waitFor();
      await resumeSaved({ context: first.context, origin, distRoot: session.distRoot }, ['notes', 'calculator']);
      const before = await appIds(first.page);
      await closeProfilePage(first.page);
      await first.context.close();

      const restored = await openProfilePage(restartProfile, origin, true);
      const after = await appIds(restored.page);
      result.browserProcessRestartRestoresWindows =
        before.includes('notes') &&
        before.includes('calculator') &&
        after.includes('notes') &&
        after.includes('calculator') &&
        !after.includes('finder');
      result.persistentChromiumProfile = result.browserProcessRestartRestoresWindows;
      await closeProfilePage(restored.page);
      await updateResumeSnapshot(restored.context, origin, session.distRoot, () => ({ version: 999 }));
      await restored.context.close();

      const corrupt = await openProfilePage(restartProfile, origin, true);
      const corruptApps = await appIds(corrupt.page);
      result.corruptSnapshotStartsFresh =
        corruptApps.includes('finder') && !corruptApps.includes('notes') && !corruptApps.includes('calculator');
      await corrupt.context.close();
    } finally {
      await restartProfile.dispose();
    }

    /* 用户直接关掉浏览器再打开：页面随即消失，来不及做任何收尾，也不在这里替它派发 pagehide 或多等一会儿。 */
    result.abruptCloseRestoresWindows = await runCheck(async () => {
      const profile = await createPersistentProfile({ engine: session.engine });
      try {
        const first = await openProfilePage(profile, origin);
        await openOnly(first.page, first.helpers, 'Notes', 'notes');
        await resumeSaved({ context: first.context, origin, distRoot: session.distRoot }, ['notes']);
        await first.context.close();

        const restored = await openProfilePage(profile, origin, true);
        const apps = await appIds(restored.page);
        await restored.context.close();
        return differences(apps, { has: ['notes'], lacks: ['finder'] });
      } finally {
        await profile.dispose();
      }
    });

    /* 移动窗口后马上关掉浏览器：写库要赶在页面消失之前完成。偶尔慢一次的机器再试，三轮都没赶上才算问题。 */
    result.quickCloseKeepsMovedWindow = await runCheck(async () => {
      const problems = [];
      for (let round = 0; round < QUICK_CLOSE_ROUNDS; round++) {
        const problem = await moveThenClose(session, origin);
        if (!problem) return [];
        problems.push(problem);
      }
      return problems;
    });

    result.recentActiveTabWins = await runCheck(async () => {
      const profile = await createPersistentProfile({ engine: session.engine });
      try {
        const first = await openProfilePage(profile, origin);
        await openOnly(first.page, first.helpers, 'Notes', 'notes');
        const secondPage = await first.context.newPage();
        const secondHelpers = createHelpers(secondPage);
        await secondPage.goto(`${origin}/?boot=0`, { waitUntil: 'load' });
        await secondHelpers.win('finder').waitFor();
        await secondPage.bringToFront();
        await openOnly(secondPage, secondHelpers, 'Calculator', 'calculator');
        await resumeSaved({ context: first.context, origin, distRoot: session.distRoot }, ['calculator']);
        await closeProfilePage(first.page);
        await closeProfilePage(secondPage);
        await first.context.close();

        const restored = await openProfilePage(profile, origin, true);
        const apps = await appIds(restored.page);
        await restored.context.close();
        return differences(apps, { has: ['calculator'], lacks: ['notes'] });
      } finally {
        await profile.dispose();
      }
    });

    /* 切回第一个标签页、不动任何窗口就关浏览器。 */
    result.returnedTabWins = await runCheck(() => returnToFirstTab(session, origin));
    /* 同上，但焦点留在内嵌应用里：切回来时桌面页自己收不到焦点事件。 */
    result.returnedToEmbeddedAppWins = await runCheck(() => returnToFirstTab(session, origin, { embedded: true }));

    result.activeTabDoesNotDuplicateResume = await runCheck(async () => {
      const profile = await createPersistentProfile({ engine: session.engine });
      try {
        const first = await openProfilePage(profile, origin);
        await openOnly(first.page, first.helpers, 'Notes', 'notes');
        await resumeSaved({ context: first.context, origin, distRoot: session.distRoot }, ['notes']);
        const secondPage = await first.context.newPage();
        const secondHelpers = createHelpers(secondPage);
        await secondPage.goto(`${origin}/?boot=0`, { waitUntil: 'load' });
        await secondHelpers.win('finder').waitFor();
        const apps = await appIds(secondPage);
        await closeProfilePage(first.page);
        await first.context.close();
        return differences(apps, { has: ['finder'], lacks: ['notes'] });
      } finally {
        await profile.dispose();
      }
    });

    result.explicitCloseNotRestored = await runCheck(async () => {
      const profile = await createPersistentProfile({ engine: session.engine });
      try {
        const first = await openProfilePage(profile, origin);
        await openOnly(first.page, first.helpers, 'Notes', 'notes');
        await resumeSaved({ context: first.context, origin, distRoot: session.distRoot }, ['notes']);
        await first.helpers.closeAll();
        await first.page.waitForFunction(() => document.querySelectorAll('.win:not(.closing)').length === 0);
        await resumeSaved({ context: first.context, origin, distRoot: session.distRoot }, []);
        await closeProfilePage(first.page);
        await first.context.close();

        const reopened = await openProfilePage(profile, origin);
        const apps = await appIds(reopened.page);
        await reopened.context.close();
        return differences(apps, { has: ['finder'], lacks: ['notes'] });
      } finally {
        await profile.dispose();
      }
    });

    result.failedWindowDoesNotBlock = await runCheck(async () => {
      const profile = await createPersistentProfile({ engine: session.engine });
      try {
        const first = await openProfilePage(profile, origin);
        await openOnly(first.page, first.helpers, 'Notes', 'notes');
        await first.helpers.launch('Calculator');
        await first.helpers.win('calculator').waitFor();
        await resumeSaved({ context: first.context, origin, distRoot: session.distRoot }, ['notes', 'calculator']);
        await closeProfilePage(first.page);
        await updateResumeSnapshot(first.context, origin, session.distRoot, current => ({
          ...current,
          windows: [
            ...current.windows,
            {
              ...current.windows[0],
              appId: 'retired-window-app',
              name: 'Retired app'
            }
          ]
        }));
        await first.context.close();

        const restored = await openProfilePage(profile, origin, true);
        const apps = await appIds(restored.page);
        await restored.context.close();
        return differences(apps, { has: ['notes', 'calculator'], lacks: ['retired-window-app'] });
      } finally {
        await profile.dispose();
      }
    });

    return { sessionRestore: result };
  }
};
