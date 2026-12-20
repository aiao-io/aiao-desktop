import { expect } from 'playwright/test';

export async function createOverlayRepository(page, { launch, win }, name) {
  await launch('GitHub Desktop');
  const app = win('github');
  await app.locator('[data-github-repository-menu]').click();
  const menu = app.locator('[data-github-repository-menu-popup]');
  await menu.getByRole('button', { name: 'Add', exact: true }).click();
  await menu.getByRole('menuitem', { name: 'Create New Repository…' }).click();
  await app.locator('[data-github-new-repository]').fill(name);
  await app.locator('[data-github-create]').click();
  await expect(app.locator('[data-github-repository-name]')).toHaveText(name);
  await expect(app.locator('[data-github-sync-action]')).toBeEnabled();
  await page.getByRole('menuitem', { name: 'Repository', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Repository Settings…', exact: true }).click();
  const origin = app.getByRole('textbox', { name: 'Primary Remote Repository (origin) URL' });
  await origin.fill('https://github.com/example/notebook.git');
  await origin.press('Enter');
  await expect(origin).toHaveCount(0);
}

export async function registerTarget({ launch, win }, gatewayUrl, name, capabilities) {
  await launch('Settings');
  await win('settings').locator('[data-sec="remote-targets"]').click();
  const pane = win('settings').getByRole('region', { name: 'Remote targets' });
  await pane.getByRole('button', { name: 'Add target', exact: true }).click();
  await pane.getByLabel('Target name').fill(name);
  await pane.getByLabel('Operating system').fill('Linux');
  await pane.getByLabel('Gateway address').fill(gatewayUrl);
  for (const capability of capabilities) await pane.locator(`input[name="cap"][value="${capability}"]`).check();
  await pane.getByLabel('I authorize this target and the selected capabilities').check();
  await pane.getByRole('button', { name: 'Register target' }).click();
  const row = pane.locator('[data-target-id]');
  await expect(row).toContainText(gatewayUrl);
  await expect(row).toContainText('Disconnected');
  return row;
}

export async function connectTarget(page, scope, gatewayUrl, code) {
  await scope.getByLabel('Pairing code').fill(code);
  const exchange = page.waitForResponse(
    response => response.url() === `${gatewayUrl}/pair` && response.request().method() === 'POST'
  );
  await scope.getByRole('button', { name: 'Connect', exact: true }).click();
  const paired = await exchange;
  if (!paired.ok()) throw new Error(`Pairing failed: ${paired.status()}`);
  return (await paired.json()).token;
}

export async function pairRegisteredTarget(page, row, gatewayUrl, code) {
  await row.getByRole('button', { name: 'Pair…', exact: true }).click();
  const token = await connectTarget(page, row, gatewayUrl, code);
  await expect(row).toContainText('Connected');
  await expect(row.locator('[data-connection-id]')).toBeVisible();
  return token;
}
