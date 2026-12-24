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

const windowOf = (page, app) => page.locator(`.win[data-app="${app}"]:not(.closing)`);

/** 登录壳 → 桌面：等登录壳退场，再等窗口恢复稳定。 */
export async function enterDesktop(page) {
  await page.locator('#lock .lk-pw').click({ timeout: 60_000 });
  await expect(page.locator('app-startup-shell')).toHaveCount(0, { timeout: 120_000 });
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

async function openApp(page, name, app) {
  await page.locator('#dock .di[data-app="launchpad"]').click();
  const search = page.locator('#lpad:not(.out) [data-lq]');
  await expect(search).toBeFocused();
  await search.fill(name);
  await search.press('Enter');
  await expect(windowOf(page, app).last()).toBeVisible();
}

async function closeWindows(page) {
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

/** 首次启动后建立一个文件、一条备忘录和一项系统设置。 */
export async function createSampleData(page) {
  await closeWindows(page);
  const finder = await openDesktopFolder(page);
  await finder
    .locator('input[type="file"]')
    .setInputFiles({ name: SAMPLE.file, mimeType: 'text/plain', buffer: Buffer.from(SAMPLE.body) });
  await expect(finder.locator(`[role="option"][data-name="${SAMPLE.file}"]`)).toBeVisible();
  await openApp(page, 'Notes', 'notes');
  const notes = windowOf(page, 'notes');
  // 安装版的数据不在浏览器里，界面不能这么说（US-011 AC#4）。
  await expect(notes.locator('.gh').first()).toHaveText('On This Device');
  await notes.locator('[data-new]').click();
  await expect(notes.locator('[data-doc] h1')).toHaveText('New Note');
  await notes.locator('[data-doc]').fill(SAMPLE.note);
  await expect(notes.locator('[data-items]')).toContainText(SAMPLE.note);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.keyboard.press('Meta+Space');
  await expect(page.locator('#spot [data-sq]')).toBeFocused();
  await page.keyboard.type('dark mode');
  await page.keyboard.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
}

/** 从界面读回三项数据；任何一项不在都抛错。 */
export async function readSampleData(page) {
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await closeWindows(page);
  const finder = await openDesktopFolder(page);
  await expect(finder.locator(`[role="option"][data-name="${SAMPLE.file}"]`)).toBeVisible();
  await openApp(page, 'Notes', 'notes');
  await expect(windowOf(page, 'notes').locator('[data-items]')).toContainText(SAMPLE.note);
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
