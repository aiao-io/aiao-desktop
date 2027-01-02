import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { chromium, expect } from 'playwright/test';
import { startDesktopServer } from '../../apps/e2e/src/desktop-server.mjs';
import { createHelpers } from '../../apps/e2e/src/harness/helpers.mjs';
import { startLoopback } from '../../apps/gateway/src/core/loopback.mjs';
import { createScreenShare } from '../../apps/gateway/src/core/screen-share.mjs';
import { loopbackCertificate } from '../../apps/gateway/test/support/loopback-certificate.mjs';
import { fakeScreenHost } from '../../apps/gateway/test/support/screen-host.mjs';
import { MAC, SITE, tailnet } from '../../apps/gateway/test/support/tailnet.mjs';
import { sharedFolders } from './remote-folders-support.mjs';

const CODE = 'fixture-external-code';
const TEXTEDIT = 'com.apple.TextEdit';

/** 一直开着的终端：不运行命令，只记住有没有被关掉。 */
function fakeShell() {
  const ended = Promise.withResolvers();
  const shell = {
    opened: 0,
    closed: false,
    output: new PassThrough(),
    async open() {
      shell.opened += 1;
      return {
        output: shell.output,
        finished: ended.promise,
        write: () => true,
        resize: async () => undefined,
        async close() {
          shell.closed = true;
          ended.resolve({ exitCode: null });
        }
      };
    }
  };
  return shell;
}

/** 正式桌面构建，经 `host` 连到一个开着外网访问的网关；登记好这台 Mac，停在 Finder 里等着输入配对码。 */
async function outsideDesktop(t, host) {
  const [{ server: pem, publicKeyHash }, net, { folders }] = await Promise.all([
    loopbackCertificate(t),
    tailnet(t, host),
    sharedFolders(t)
  ]);
  const desktop = await startDesktopServer({ tls: pem });
  t.after(() => desktop.close());
  const screens = fakeScreenHost();
  const share = createScreenShare(screens);
  const shell = fakeShell();
  const gateway = await startLoopback(desktop.origin, {
    cwd: '.',
    env: {},
    folders,
    screen: share,
    shellRuntime: shell,
    pairingCode: CODE
  });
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
  const helpers = createHelpers(page);
  const { win } = helpers;
  const finder = win('finder');
  await finder.waitFor({ timeout: 30_000 });
  await finder.locator('[data-place="Network"]').click();
  await finder.locator('[data-remote-register]').click();
  const pane = win('settings').getByRole('region', { name: '远程目标', includeHidden: true });
  await pane.getByRole('button', { name: '添加目标', exact: true }).click();
  await pane.getByLabel('目标名称').fill('Studio');
  await pane.getByLabel('操作系统').fill('macOS');
  await pane.getByLabel('网关地址').fill(net.address);
  for (const name of ['文件管理', '远程窗口', '终端']) await pane.getByRole('checkbox', { name, exact: true }).check();
  await pane.getByLabel('我授权此目标和所选能力').check();
  await pane.getByRole('button', { name: '登记目标' }).click();
  await expect(finder.locator('[data-title]')).toHaveText('Studio');

  const bar = finder.locator('[data-remote-status]');
  const code = finder.locator('[data-remote-code]');
  return {
    desktop,
    net,
    gateway,
    share,
    screens,
    shell,
    page,
    helpers,
    finder,
    bar,
    code,
    errors,
    async pair() {
      await code.fill(CODE);
      await finder.locator('[data-remote-connect]').click();
      await expect(bar).toContainText('已连接');
    }
  };
}

for (const [name, host] of [
  ['Tailscale', MAC],
  ['Cloudflare', SITE]
])
  test(
    `经 ${name} 配对并打开共享文件夹；那台 Mac 关闭外网访问后断开，重新开启后自己接上`,
    { timeout: 90_000 },
    async t => {
      const { desktop, net, gateway, page, finder, bar, code, errors, pair } = await outsideDesktop(t, host);
      await pair();
      await expect(finder.locator('[role="option"][data-name="Site"]')).toBeVisible();
      expect([gateway.pairedOrigin(), gateway.pairedExternally()]).toEqual([desktop.origin, true]);

      gateway.setExternal(null);
      await expect(bar).toContainText('正在重试');
      const opener = page.getByRole('button', { name: /^远程网关/u });
      await opener.click();
      const panel = page.getByRole('dialog', { name: '远程网关' });
      await expect(panel.getByText(/从外网连接时，到那台 Mac 的 Mica「外网访问」里检查/u)).toBeVisible();
      await opener.click();
      await expect(panel).toBeHidden();
      expect(gateway.pairedOrigin()).toBe(null);
      gateway.setExternal(net.address);
      await expect(bar).toContainText('已连接', { timeout: 30_000 });
      await expect(code).toHaveCount(0);
      expect(gateway.pairedExternally()).toBe(true);
      expect(errors).toEqual([]);
    }
  );

/**
 * 断线的说明要等桌面发现才有：自己这边关掉马上知道，那边关掉时要连续几次没有回音。
 * 终端断开超过 30 秒，那边就会结束它。
 */
for (const [title, side, noticed] of [
  ['这台电脑关掉 Tailscale', 'client', true],
  ['那台 Mac 关掉 Tailscale', 'mac', true],
  ['那台 Mac 关掉 Tailscale 又很快打开，桌面还没发现', 'mac', false]
])
  test(
    `${title}，打开后不用输配对码就接上，远程窗口和终端回到原来那个；刷新也自动连接，忘记以后才要再输`,
    { timeout: 180_000 },
    async t => {
      const fixture = await outsideDesktop(t, MAC);
      const { net, share, screens, shell, page, helpers, finder, bar, code, errors } = fixture;
      await fixture.pair();
      expect(await share.enable({ apps: [TEXTEDIT], control: false })).toEqual({});
      await helpers.launch('终端');
      const terminal = helpers.win('terminal');
      await terminal.getByRole('button', { name: '远程 Shell…', exact: true }).click();
      await terminal.getByRole('combobox', { name: '目标' }).selectOption({ label: `Studio · ${net.address}` });
      await terminal.getByRole('button', { name: '连接', exact: true }).click();
      const session = terminal.locator('[data-remote-terminal-status]');
      await expect(session).toHaveText('已连接隔离的远程 shell。');
      shell.output.write('BEFORE');
      await helpers.launch('远程窗口');
      const tile = page.locator('app-remote-launcher [data-remote-window-app]');
      await tile.press('Enter');
      const window = page.locator('app-remote-app-window');
      const phase = window.locator('[data-remote-window-phase]');
      const windows = () => screens.captures.map(({ target }) => target.window);
      await expect.poll(windows).toEqual([11]);
      /* 换成列表里的第二个窗口：恢复后要回到它，不是列表里的第一个。 */
      await window.getByRole('button', { name: '停止查看' }).click();
      await window.getByRole('button', { name: /^Plan\.txt/u }).click();
      await expect.poll(windows).toEqual([11, 12]);

      const turnOn = net.turnOff(side);
      if (noticed) {
        const retrying = '和「Studio」的连接断开了，正在重试。连上后继续显示画面。';
        await expect(phase).toHaveText(retrying, { timeout: 45_000 });
        await expect(bar).toContainText(/正在(重试|连接)/u);
        /* 中间重试过几次，也不能变成要输配对码。 */
        await page.waitForTimeout(6000);
        await expect(phase).toHaveText(retrying);
        await expect(code).toHaveCount(0);
      } else await page.waitForTimeout(10_000);
      expect(windows()).toEqual([11, 12]);

      turnOn();
      const start = Date.now();
      await expect.poll(windows, { timeout: 30_000 }).toEqual([11, 12, 12]);
      t.diagnostic(`打开 Tailscale 后 ${Date.now() - start} 毫秒接上`);
      await expect(phase).toHaveText('正在等待画面…');
      await expect(bar).toContainText('已连接');
      await expect(tile).toBeVisible();
      const long = side === 'mac' && noticed;
      await expect(session).toHaveText(
        long ? '断开的时间太长，原来的 shell 已经结束。点「连接」开启新的。' : '已连接隔离的远程 shell。'
      );
      expect([shell.opened, shell.closed]).toEqual([1, long]);
      if (!long) {
        shell.output.write(' AFTER');
        await expect(terminal.locator('.terminal-remote-panel .xterm-rows')).toContainText('BEFORE AFTER');
      }

      /* 配对码长期记住，刷新也不用再输；它只在本地库里。忘记以后才要重新配对。 */
      const reload = async () => {
        await page.reload();
        await finder.waitFor({ timeout: 30_000 });
      };
      await reload();
      await expect(bar).toContainText('已连接', { timeout: 30_000 });
      const kept = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
      expect(kept + page.url()).not.toContain(CODE);
      await page
        .getByRole('button', { name: /^远程网关/u })
        .first()
        .click();
      const panel = page.getByRole('dialog', { name: '远程网关' });
      await panel.getByRole('button', { name: '忘记配对码', exact: true }).click();
      await expect(panel.getByLabel('配对码')).toBeVisible();
      /* 界面马上生效，写进本地库要几十毫秒。 */
      await page.waitForTimeout(500);
      await reload();
      await expect(bar).toContainText('请输入 Mica 里显示的配对码', { timeout: 30_000 });
      await expect(code).toBeVisible();
      expect(errors).toEqual([]);
    }
  );
