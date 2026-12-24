import { expect as playwrightExpect } from 'playwright/test';

const expect = playwrightExpect.configure({ timeout: 30_000 });
/** 验收工作区里的合成数据；升级、卸载、重装后都要逐项读回。 */
export const SAMPLE = Object.freeze({
  file: 'Lifecycle-Sample.txt',
  body: 'Windows 生命周期验收 🌏\r\nsecond line\n',
  note: 'windows-lifecycle-note'
});
/** 允许跨域读取的公开地址：断网时 fetch 必须失败，放行后必须能拿到响应（状态码不限）。 */
const NETWORK_PROBE = 'https://api.github.com/zen';

export const windowOf = (page, app) => page.locator(`.win[data-app="${app}"]:not(.closing)`);

/** 登录壳 → 桌面：等登录壳退场，再等窗口恢复稳定。 */
export async function enterDesktop(page) {
  await page.locator('#lock .lk-pw').click({ timeout: 60_000 });
  await expect(page.locator('app-startup-shell')).toHaveCount(0, { timeout: 120_000 });
  await windowsSettled(page);
}

/** 恢复出来的窗口数量稳定、内容都已载入。 */
export async function windowsSettled(page) {
  await page.waitForFunction(
    holdFor => {
      const count = document.querySelectorAll('.win:not(.closing)').length;
      const loading = document.querySelectorAll('.win:not(.closing) [data-window-loading]').length;
      const probe = (window['__lifecycleProbe'] ??= { count: -1, since: 0 });
      if (probe.count !== count) Object.assign(probe, { count, since: performance.now() });
      return count > 0 && loading === 0 && performance.now() - probe.since >= holdFor;
    },
    800,
    { timeout: 60_000, polling: 100 }
  );
}

export async function openApp(page, name, app) {
  await page.locator('#dock .di[data-app="launchpad"]').click();
  const search = page.locator('#lpad:not(.out) [data-lq]');
  await expect(search).toBeFocused();
  await search.fill(name);
  await search.press('Enter');
  await expect(windowOf(page, app).last()).toBeVisible();
}

export async function closeWindows(page) {
  const buttons = page.locator('.win:not(.closing) .tl .c');
  for (let left = await buttons.count(); left > 0; left--) {
    await buttons.last().evaluate(button => button.click());
    await expect(buttons).toHaveCount(left - 1);
  }
}

async function openDesktopFolder(page) {
  await openApp(page, 'Finder', 'finder');
  await windowOf(page, 'finder').last().locator('[data-place="Desktop"]').click();
  return windowOf(page, 'finder').last();
}

const fileIn = (finder, name) => finder.locator(`[role="option"][data-name="${name}"]`);

/** 从 Finder 把一个文本文件导入桌面文件夹。 */
export async function importTextFile(page, name, body) {
  await closeWindows(page);
  const finder = await openDesktopFolder(page);
  await finder.locator('input[type="file"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(body) });
  await expect(fileIn(finder, name)).toBeVisible();
}

/** 桌面文件夹里必须有 `present`、没有 `absent`。 */
export async function expectDesktopFiles(page, { present = [], absent = [] }) {
  await closeWindows(page);
  const finder = await openDesktopFolder(page);
  for (const name of present) await expect(fileIn(finder, name)).toBeVisible();
  for (const name of absent) await expect(fileIn(finder, name)).toHaveCount(0);
}

/** 建一条备忘录；`storage` 是侧栏必须写明的数据所在（安装版不能说在浏览器里，US-011 AC#4）。 */
export async function createNote(page, text, storage) {
  await openApp(page, 'Notes', 'notes');
  const notes = windowOf(page, 'notes');
  await expect(notes.locator('.gh').first()).toHaveText(storage);
  await notes.locator('[data-new]').click();
  await expect(notes.locator('[data-doc] h1')).toHaveText('New Note');
  await notes.locator('[data-doc]').fill(text);
  await expect(notes.locator('[data-items]')).toContainText(text);
}

export async function expectNote(page, text) {
  await openApp(page, 'Notes', 'notes');
  await expect(windowOf(page, 'notes').locator('[data-items]')).toContainText(text);
}

/** 从聚焦搜索切到深色外观。 */
export async function switchToDark(page) {
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.keyboard.press('Meta+Space');
  await expect(page.locator('#spot [data-sq]')).toBeFocused();
  await page.keyboard.type('dark mode');
  await page.keyboard.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
}

/** 首次启动后建立一个文件、一条备忘录和一项系统设置。 */
export async function createSampleData(page) {
  await importTextFile(page, SAMPLE.file, SAMPLE.body);
  await createNote(page, SAMPLE.note, 'On This Device');
  await switchToDark(page);
}

/** 从界面读回三项数据；任何一项不在都抛错。 */
export async function readSampleData(page) {
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expectDesktopFiles(page, { present: [SAMPLE.file] });
  await expectNote(page, SAMPLE.note);
}

const unsavedPrompt = page => page.getByRole('alertdialog', { name: 'Save changes before closing?' });

/** 留一份未保存文稿，交给调用方请求退出。 */
export async function startUnsavedDraft(page, text) {
  await openApp(page, 'TextEdit', 'textedit');
  await windowOf(page, 'textedit').last().locator('[data-te-doc]').fill(text);
}

/** 退出请求必须先问：取消后文稿原样还在。 */
export async function cancelUnsavedExit(page, text) {
  await unsavedPrompt(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(unsavedPrompt(page)).toHaveCount(0);
  await expect(windowOf(page, 'textedit').last().locator('[data-te-doc]')).toHaveText(text);
}

export async function discardUnsavedExit(page) {
  await unsavedPrompt(page).getByRole('button', { name: 'Don’t Save', exact: true }).click();
}

/** 退出询问里选存储：把新文稿存到桌面文件夹，存完应用自己继续退出。 */
export async function saveUnsavedExit(page, name) {
  await unsavedPrompt(page).getByRole('button', { name: 'Save Changes', exact: true }).click();
  const panel = page.locator('[data-file-panel]');
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Desktop', exact: true }).click();
  await panel.locator('[data-fp-name]').fill(name);
  await panel.locator('[data-fp-confirm]').click();
}

/** 开始把一批本机文件导入桌面文件夹，不等它完成。 */
export async function startImport(page, paths) {
  await closeWindows(page);
  const finder = await openDesktopFolder(page);
  await finder.locator('input[type="file"]').setInputFiles(paths);
}

export function probeNetwork(page) {
  return page.evaluate(async url => {
    try {
      const response = await fetch(url, { cache: 'no-store' });
      return { reached: true, status: response.status };
    } catch (error) {
      return { reached: false, error: String(error) };
    }
  }, NETWORK_PROBE);
}

/** 运行中的页面实际执行的入口脚本：文件名与内容摘要，用来和本次正式构建比对。 */
export function readPageIdentity(page) {
  return page.evaluate(async () => {
    const scripts = [...document.querySelectorAll('script[type="module"][src]')].map(script => script.src);
    const bytes = await (await fetch(scripts[0])).arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return {
      origin: location.origin,
      scripts: scripts.map(src => new URL(src).pathname.slice(1)),
      entrySha256: [...digest].map(byte => byte.toString(16).padStart(2, '0')).join(''),
      crossOriginIsolated,
      userAgent: navigator.userAgent
    };
  });
}
