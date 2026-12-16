import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expect } from 'playwright/test';
import { chooseTarget, pairedOverlay } from './paired-overlay.mjs';

test('授权目标的登记分支可在重开桌面后离线读取', async t => {
  const { git, gateway, coding, inspect, page, external } = await pairedOverlay(t);
  const saved = coding.getByRole('region', { name: 'Saved remote checkouts' });
  await expect(saved.getByText('main', { exact: true })).toBeVisible();
  await git('switch', '-c', 'feature/other');
  await inspect.click();
  await expect(saved.getByText('feature/other', { exact: true })).toBeVisible();
  await page.reload();
  await coding.waitFor();
  await chooseTarget(page, coding, gateway.url);
  await coding.getByRole('button', { name: 'Workspace', exact: true }).click();
  await expect(saved.getByText('feature/other', { exact: true })).toBeVisible();
  await expect(saved.getByText('main', { exact: true })).toHaveCount(1);
  /* 工作区面板是模态的：关掉再切回本机网关；未连接的本机网关没有工作区，也就不再列出远程目标的登记分支。 */
  await page.keyboard.press('Escape');
  await expect(coding.getByRole('dialog', { name: 'Workspace', exact: true })).toHaveCount(0);
  await chooseTarget(page, coding, 'Local gateway port');
  await expect(saved).toHaveCount(0);
  assert.deepEqual(external, []);
});
