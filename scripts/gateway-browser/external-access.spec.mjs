import { test } from 'node:test';
import { chromium, expect } from 'playwright/test';
import { startDesktopServer } from '../../apps/e2e/src/desktop-server.mjs';
import { createHelpers } from '../../apps/e2e/src/harness/helpers.mjs';
import { startLoopback } from '../../apps/gateway/src/core/loopback.mjs';
import { loopbackCertificate } from '../../apps/gateway/test/support/loopback-certificate.mjs';
import { MAC, SITE, tailnet } from '../../apps/gateway/test/support/tailnet.mjs';
import { sharedFolders } from './remote-folders-support.mjs';

const CODE = 'fixture-external-code';

for (const [name, host] of [
  ['Tailscale', MAC],
  ['Cloudflare', SITE]
])
  test(
    `经 ${name} 配对并打开共享文件夹；那台 Mac 关闭外网访问后断开，重新开启要再输配对码`,
    {
      timeout: 90_000
    },
    async t => {
      const [{ server: pem, publicKeyHash }, net, { folders }] = await Promise.all([
        loopbackCertificate(t),
        tailnet(t, host),
        sharedFolders(t)
      ]);
      const desktop = await startDesktopServer({ tls: pem });
      t.after(() => desktop.close());
      const gateway = await startLoopback(desktop.origin, { cwd: '.', env: {}, folders, pairingCode: CODE });
      t.after(() => gateway.close());
      gateway.issue();
      gateway.setExternal(net.address);
      net.state.port = Number(new URL(gateway.url).port);

      const browser = await chromium.launch({
        args: [
          '--disable-gpu',
          /* 本机开着代理软件时，这个名字会被送到代理那里去。 */
          '--proxy-server=direct://',
          `--host-resolver-rules=MAP ${host} 127.0.0.1`,
          `--ignore-certificate-errors-spki-list=${publicKeyHash},${net.publicKeyHash}`
        ]
      });
      t.after(() => browser.close());
      const page = await browser.newPage({
        locale: 'zh-CN',
        serviceWorkers: 'block',
        viewport: { width: 1320, height: 900 }
      });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/*', route =>
        [desktop.origin, net.address].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort()
      );
      await page.goto(`${desktop.origin}/?boot=0`);
      const { win } = createHelpers(page);
      const finder = win('finder');
      await finder.waitFor({ timeout: 30_000 });
      await finder.locator('[data-place="Network"]').click();
      await finder.locator('[data-remote-register]').click();
      const pane = win('settings').getByRole('region', { name: '远程目标', includeHidden: true });
      await pane.getByRole('button', { name: '添加目标', exact: true }).click();
      await pane.getByLabel('目标名称').fill('Studio');
      await pane.getByLabel('操作系统').fill('macOS');
      await pane.getByLabel('网关地址').fill(net.address);
      await pane.getByRole('checkbox', { name: '文件管理', exact: true }).check();
      await pane.getByLabel('我授权此目标和所选能力').check();
      await pane.getByRole('button', { name: '登记目标' }).click();
      await expect(finder.locator('[data-title]')).toHaveText('Studio');

      const bar = finder.locator('[data-remote-status]');
      const pair = async () => {
        await finder.locator('[data-remote-code]').fill(CODE);
        await finder.locator('[data-remote-connect]').click();
        await expect(bar).toContainText('已连接');
      };
      await pair();
      await expect(finder.locator('[role="option"][data-name="Site"]')).toBeVisible();
      expect([gateway.pairedOrigin(), gateway.pairedExternally()]).toEqual([desktop.origin, true]);

      gateway.setExternal(null);
      await expect(bar).toContainText('正在重试');
      const opener = page.getByRole('button', { name: /^远程网关/u });
      await opener.click();
      const panel = page.getByRole('dialog', { name: '远程网关' });
      await expect(panel.getByText(/从外网连接时，到那台 Mac 的 Mica「设置」里检查/u)).toBeVisible();
      await opener.click();
      await expect(panel).toBeHidden();
      expect(gateway.pairedOrigin()).toBe(null);
      gateway.setExternal(net.address);
      await pair();
      expect(gateway.pairedExternally()).toBe(true);
      expect(errors).toEqual([]);
    }
  );
