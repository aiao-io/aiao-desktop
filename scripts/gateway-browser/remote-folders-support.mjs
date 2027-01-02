import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from 'playwright/test';
import { startDesktopServer } from '../../apps/e2e/src/desktop-server.mjs';
import { createHelpers } from '../../apps/e2e/src/harness/helpers.mjs';
import { startGateway as listen } from '../../apps/gateway/src/core/loopback.mjs';
import { inspectFolder } from '../../apps/gateway/src/core/shared-folders.mjs';
import { createShared } from '../../apps/gateway/src/core/shared.mjs';

export const COMPUTER = 'Office Mac';

/** 登记电脑时用到的文案。 */
const WORDS = {
  'en-US': {
    settings: 'Settings',
    region: 'Remote targets',
    add: 'Add target',
    name: 'Target name',
    system: 'Operating system',
    address: 'Gateway address',
    files: 'Files',
    terminal: 'Terminal',
    consent: 'I authorize this target and the selected capabilities',
    register: 'Register target'
  },
  'zh-CN': {
    settings: '系统设置',
    region: '远程目标',
    add: '添加目标',
    name: '目标名称',
    system: '操作系统',
    address: '网关地址',
    files: '文件管理',
    terminal: '终端',
    consent: '我授权此目标和所选能力',
    register: '登记目标'
  }
};

/** 两个共享文件夹：Site 可读写，Archive 只读。 */
export async function sharedFolders(t) {
  const root = await mkdtemp(join(tmpdir(), 'aiao-remote-folders-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const site = join(root, 'Site');
  const archive = join(root, 'Archive');
  await mkdir(join(site, 'src', 'deep'), { recursive: true });
  await mkdir(archive);
  await writeFile(join(site, 'notes.txt'), 'first line');
  await writeFile(join(site, '.env'), 'TOKEN=1');
  await writeFile(join(site, 'credentials.json'), '{}');
  await writeFile(join(site, 'src', 'main.ts'), 'export const answer = 42;\n');
  await writeFile(join(site, 'src', 'deep', 'leaf.txt'), 'leaf');
  await writeFile(join(archive, 'old.txt'), 'old');
  const folders = createShared();
  folders.set([
    { ...(await inspectFolder(site)), writable: true },
    { ...(await inspectFolder(archive)), writable: false }
  ]);
  return { site, archive, folders };
}

/**
 * 正式桌面构建 + 回环网关；登记好一台电脑，停在 Finder 的「网络」。
 * 不给 `folders` 时用 {@link sharedFolders}；`terminal` 登记时另外授权远程终端；`pairingCode` 让网关像 Mica 一样用固定的配对码。给了 `certificate` 时桌面和网关都走 HTTPS，像局域网里那样。给了 `profile` 目录就用普通窗口（默认是隐私窗口，网页存的东西只在内存里）。`cut()` 之后桌面连不上这个网关，`mend()` 恢复。`gateway()` 另起一个，`addComputer()` 再登记一台。
 */
export async function desktopFixture(
  t,
  { locale = 'en-US', folders, terminal = false, pairingCode, certificate, profile } = {}
) {
  const words = WORDS[locale];
  const shared = folders ? { folders } : await sharedFolders(t);
  const desktop = await startDesktopServer({ tls: certificate?.server });
  t.after(() => desktop.close());
  const origins = new Set([desktop.origin]);
  const startGateway = async config => {
    const started = await listen(desktop.origin, { cwd: '.', env: {}, ...config }, certificate?.tls);
    t.after(() => started.close());
    origins.add(started.url);
    return started;
  };
  const gateway = await startGateway({ folders: shared.folders, pairingCode });
  const launch = { args: ['--disable-gpu'] };
  if (certificate) launch.args.push(`--ignore-certificate-errors-spki-list=${certificate.publicKeyHash}`);
  const options = { locale, serviceWorkers: 'block', viewport: { width: 1320, height: 900 } };
  const browser = profile ? null : await chromium.launch(launch);
  if (browser) t.after(() => browser.close());
  const context =
    browser ?
      await browser.newContext(options)
    : await chromium.launchPersistentContext(profile, { ...launch, ...options });
  t.after(() => context.close());
  const errors = [];
  let reachable = true;
  const sockets = [];
  await context.routeWebSocket(`${gateway.url.replace(/^http/u, 'ws')}/chat`, socket => {
    if (!reachable) return void socket.close({ code: 1001 });
    sockets.push({ socket, server: socket.connectToServer() });
  });
  await context.route('**/*', route => {
    const { origin } = new URL(route.request().url());
    return origins.has(origin) && (origin !== gateway.url || reachable) ? route.continue() : route.abort();
  });
  const openPage = async () => {
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error' && message.text().startsWith('ERROR')) errors.push(message.text());
    });
    await page.goto(`${desktop.origin}/?boot=0`);
    const helpers = createHelpers(page);
    const finder = helpers.win('finder');
    await finder.waitFor({ timeout: 30_000 });
    return {
      page,
      helpers,
      finder,
      item: name => finder.locator(`[role="option"][data-name=${JSON.stringify(name)}]`),
      bar: finder.locator('[data-remote-status]'),
      names: () => finder.locator('.fitem .nm').allInnerTexts(),
      toast: page.locator('#toast, .toast'),
      menu: name => page.getByRole('menuitem', { name, exact: true }),
      async pair(from = gateway) {
        await finder.locator('[data-remote-code]').fill(from.issue());
        await finder.locator('[data-remote-connect]').click();
      }
    };
  };
  const main = await openPage();
  const { helpers, finder, item, bar } = main;
  const settings = helpers.win('settings');
  /* 登记好以后设置窗口退到后台，对读屏隐藏。 */
  const pane = settings.getByRole('region', { name: words.region, includeHidden: true });
  const addComputer = async (name, address, ...capabilities) => {
    await pane.getByRole('button', { name: words.add, exact: true }).click();
    await pane.getByLabel(words.name).fill(name);
    await pane.getByLabel(words.system).fill('macOS');
    await pane.getByLabel(words.address).fill(address);
    for (const capability of capabilities.length ? capabilities : [words.files])
      await pane.getByRole('checkbox', { name: capability, exact: true }).check();
    await pane.getByLabel(words.consent).check();
    await pane.getByRole('button', { name: words.register }).click();
    await expect(settings.locator('[data-target-id]').filter({ hasText: name })).toBeVisible();
  };
  await finder.locator('[data-place="Network"]').click();
  await finder.locator('[data-remote-register]').click();
  await addComputer(COMPUTER, gateway.url, words.files, ...(terminal ? [words.terminal] : []));
  /* 登记好以后自己回到 Finder，停在这台电脑上，等着输入配对码。 */
  await expect(finder.locator('[data-title]')).toHaveText(COMPUTER);
  await expect(finder.locator('[data-remote-code]')).toBeFocused();
  await settings.locator('.tl .c').dispatchEvent('click');
  await finder.locator('[data-place="Network"]').click();
  return {
    ...shared,
    ...main,
    words,
    settings,
    gateway,
    errors,
    openPage,
    startGateway,
    addComputer,
    async openShare(name) {
      await item(COMPUTER).dblclick();
      await main.pair();
      await expect(item(name)).toBeVisible();
      await item(name).dblclick();
      await expect(finder.locator(`[data-place="Volumes/${name}"]`)).toHaveAttribute('aria-current', 'true');
      await expect(bar).toContainText(COMPUTER);
    },
    cut() {
      reachable = false;
      for (const { socket, server } of sockets.splice(0)) {
        server.close();
        socket.close({ code: 1001, reason: 'cut by test' });
      }
    },
    mend() {
      reachable = true;
    }
  };
}
