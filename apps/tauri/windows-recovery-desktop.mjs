import { expect as playwrightExpect } from 'playwright/test';

import { closeWindows, enterDesktop, openApp, windowOf, windowsSettled } from './windows-lifecycle-desktop.mjs';

const expect = playwrightExpect.configure({ timeout: 30_000 });
/** 恢复要复制并校验整份工作区，再重新载入页面。 */
const RESTORE_TIMEOUT_MS = 120_000;

/** 浏览器版的新标签页，跳过开机画面。 */
export async function openBrowserDesktop(context, origin) {
  const page = await context.newPage();
  await page.goto(`${origin}/?boot=0`);
  await windowsSettled(page);
  return page;
}

async function openBackupPanel(page) {
  await closeWindows(page);
  await openApp(page, 'Disk Utility', 'diskutil');
  return backupPanel(page);
}

const backupPanel = page => windowOf(page, 'diskutil').last().locator('app-backup-panel');
const confirmation = page => backupPanel(page).locator('[data-restore-confirm]');

export async function exportBackup(page, path) {
  const panel = await openBackupPanel(page);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    panel.getByRole('button', { name: 'Export Backup', exact: true }).click()
  ]);
  await download.saveAs(path);
}

/** 选中一份有效备份：确认栏必须写明它从哪里导出，这时还没有改动任何数据。 */
export async function chooseBackup(page, path, sourceOrigin) {
  const panel = await openBackupPanel(page);
  await panel.locator('input[type="file"]').setInputFiles(path);
  await expect(confirmation(page)).toContainText(sourceOrigin);
}

export async function discardChosenBackup(page) {
  await confirmation(page).getByRole('button', { name: 'Cancel Restore', exact: true }).click();
  await expect(confirmation(page)).toHaveCount(0);
}

/** 坏包在确认之前就被拒绝；返回界面给出的原因。 */
export async function refusedBackup(page, path) {
  const panel = await openBackupPanel(page);
  await panel.locator('input[type="file"]').setInputFiles(path);
  const reason = await restoreError(page);
  await expect(confirmation(page)).toHaveCount(0);
  return reason;
}

export async function restoreError(page) {
  const alert = backupPanel(page).getByRole('alert');
  await expect(alert).toBeVisible({ timeout: RESTORE_TIMEOUT_MS });
  return alert.innerText();
}

/** 确认恢复，不等结果：中断与失败的用例自己接着处理。 */
export const startRestore = page =>
  confirmation(page).getByRole('button', { name: 'Restore Desktop', exact: true }).click();

/** 确认恢复；安装版恢复后重新载入，回到登录壳。 */
export async function confirmRestore(page) {
  await Promise.all([page.waitForEvent('load', { timeout: RESTORE_TIMEOUT_MS }), startRestore(page)]);
  await enterDesktop(page);
}

const problem = page => page.locator('[data-data-problem]').getByRole('alertdialog');

/** 登录后出现的是数据故障卡片，不是桌面。 */
export async function problemCard(page) {
  await page.locator('#lock .lk-pw').click({ timeout: 60_000 });
  await expect(problem(page)).toBeVisible({ timeout: RESTORE_TIMEOUT_MS });
}

export async function readProblem(page) {
  const card = problem(page);
  return {
    title: await card.locator('[data-dp-title]').innerText(),
    message: await card.locator('[data-dp-message]').innerText(),
    advice: await card.locator('[data-dp-advice]').innerText()
  };
}

/** 应用的 WebView 自己的浏览器存储里，属于桌面数据的条目；安装版的数据只该在工作区里。 */
export function desktopDataInWebview(page) {
  return page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const names = await Array.fromAsync(root.keys());
    return names.filter(name => name.startsWith('aiao-desktop') || name.includes('sqlite'));
  });
}

/** 点「打开保留的工作区」；失败时卡片留在原处并写明原因。 */
export async function failToResume(page) {
  await resumeButton(page).click();
  const failure = problem(page).locator('[data-dp-failure]');
  await expect(failure).toBeVisible();
  await expect(resumeButton(page)).toBeEnabled();
  return failure.innerText();
}

const resumeButton = page => problem(page).getByRole('button', { name: 'Open Retained Workspace', exact: true });

export async function resumeRetained(page) {
  await Promise.all([page.waitForEvent('load'), resumeButton(page).click()]);
  await enterDesktop(page);
}

/** 从「准备卸载」退出；`choice` 是 keep 或 erase。返回面板上关于去留的说明。 */
export async function exitThroughUninstallPanel(page, choice) {
  await closeWindows(page);
  await openApp(page, 'Disk Utility', 'diskutil');
  await windowOf(page, 'diskutil').last().locator('[data-native-uninstall]').click();
  const panel = page.getByRole('dialog', { name: 'Prepare to Uninstall…', exact: true });
  await expect(panel).toBeVisible();
  // 默认焦点在取消上，回车不会删除数据。
  await expect(panel.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  const explained = await panel.locator('.mac-dialog-message').allInnerTexts();
  await panel.locator(`[data-uninstall-${choice}]`).click();
  return explained;
}
