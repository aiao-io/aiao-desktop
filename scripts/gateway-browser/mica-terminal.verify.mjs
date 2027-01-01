import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from 'playwright/test';
import { startDesktopServer } from '../../apps/e2e/src/desktop-server.mjs';
import { createHelpers } from '../../apps/e2e/src/harness/helpers.mjs';
import { sidecar } from '../../apps/gateway/test/sidecar.mjs';

/**
 * 远程终端的真机验收（ADESK-US-229）：正式桌面构建、真的 Mica 服务、真的终端程序和 macOS 沙盒，只差 Mica 的窗口。
 * 个人文件夹和设置都用临时的，不碰本人的。要先构建 web 和网关，只在 macOS 上跑，不进 CI：
 *   node --test scripts/gateway-browser/mica-terminal.verify.mjs
 * `AIAO_TERMINAL_SHOTS` 是截图的目录，不写就不截。
 */
const from = path => fileURLToPath(new URL(path, import.meta.url));
const shots = process.env.AIAO_TERMINAL_SHOTS;

async function mica(t, origin) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mica-terminal-verify-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [home, work, docs] = await Promise.all(
    ['home', 'work', 'docs'].map(async name => {
      await mkdir(join(root, name));
      return join(root, name);
    })
  );
  const helper = join(root, 'mica-shell');
  execFileSync('xcrun', ['clang', '-std=c17', '-O2', from('../../apps/gateway/native/shell/main.c'), '-o', helper]);
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    AIAO_GATEWAY_STATE_DIR: join(root, 'state'),
    MICA_SHELL_PATH: helper
  };
  const service = await sidecar(t, from('../../dist/apps/gateway/native.mjs'), env);
  await service.send({ action: 'folder_add', paths: [work, docs] });
  await service.send({ action: 'folder_change', path: work, writable: true });
  const { endpoint, code } = await service.send({ action: 'start', port: 0, origin });
  return { ...service, home, work, docs, endpoint, code };
}

test('网页桌面连接 Mica 的终端：未开启、只限共享的文件夹、整台 Mac，中途收窄和换码', { timeout: 180_000 }, async t => {
  const desktop = await startDesktopServer();
  t.after(() => desktop.close());
  const host = await mica(t, desktop.origin);
  const browser = await chromium.launch({ args: ['--disable-gpu'] });
  t.after(() => browser.close());
  const page = await browser.newPage({
    locale: 'zh-CN',
    serviceWorkers: 'block',
    viewport: { width: 1320, height: 900 }
  });
  page.setDefaultTimeout(40_000);
  const wait = { timeout: 40_000 };
  await page.route('**/*', route =>
    [desktop.origin, host.endpoint].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort()
  );
  const { win, launch } = createHelpers(page);
  await page.goto(`${desktop.origin}/?boot=0`);
  await win('finder').waitFor();
  await launch('设置');
  const settings = win('settings');
  await settings.locator('[data-sec="remote-targets"]').click();
  const pane = settings.getByRole('region', { name: '远程目标' });
  await pane.getByRole('button', { name: '添加目标', exact: true }).click();
  await pane.getByLabel('目标名称').fill('书房的 Mac');
  await pane.getByLabel('操作系统').fill('macOS');
  await pane.getByLabel('网关地址').fill(host.endpoint);
  await pane.getByRole('checkbox', { name: '终端', exact: true }).check();
  await pane.getByLabel('我授权此目标和所选能力').check();
  await pane.getByRole('button', { name: '登记目标' }).click();
  await expect(pane.locator('[data-target-id]')).toBeVisible(wait);
  await settings.locator('.tl .c').click();

  await launch('终端');
  const window = win('terminal');
  await window.getByRole('button', { name: '远程 Shell…', exact: true }).click();
  const panel = window.locator('.terminal-remote-panel');
  const status = panel.getByRole('status');
  const rows = panel.locator('.xterm-rows');
  const shot = name => shots && window.screenshot({ path: join(shots, `${name}.png`) });
  const connect = () => panel.getByRole('button', { name: '连接', exact: true }).click();
  const run = async command => {
    await panel.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type(command);
    await page.keyboard.press('Enter');
  };
  const usable = async () => (await host.send({ action: 'status' })).terminal;

  /* 配对不会打开终端，要本人在 Mica 里开启；开启后不用重新配对。 */
  await panel.getByRole('combobox', { name: '目标', exact: true }).selectOption({ index: 1 });
  await panel.getByLabel('配对码').fill(host.code);
  await connect();
  await expect(status).toContainText('那台 Mac 没有开启远程终端', wait);
  await shot('1-off');
  await host.send({ action: 'terminal_change', enabled: true });
  await connect();
  await expect(status).toContainText('只能用共享的文件夹', wait);
  assert.deepEqual(await usable(), { enabled: true, scope: 'folders', active: true });

  await run('ls; echo 你好 > work/a.txt; echo no > docs/b.txt; echo do""ne=$?');
  await expect(rows).toContainText('done=1', wait);
  await expect(rows).toContainText('operation not permitted: docs/b.txt');
  assert.equal(await readFile(join(host.work, 'a.txt'), 'utf8'), '你好\n');
  await assert.rejects(readFile(join(host.docs, 'b.txt')));
  await run(`cat ${host.home}/x; ls ${host.home}; echo out""side=$?`);
  await expect(rows).toContainText('outside=1', wait);
  /* 等命令真的跑起来再中断；标记拆开写，免得认成终端回显的命令本身。 */
  await run(`sh -c 'echo run""ning; exec sleep 60'`);
  await expect(rows).toContainText('running', wait);
  await page.keyboard.press('Control+c');
  await expect(rows).toContainText('^C', wait);
  await run('echo interrupt""ed=$?');
  await expect(rows).toContainText('interrupted=130', wait);
  await shot('2-folders');

  /* 正在用的文件夹改成只读：沙盒改不了，所以结束它。 */
  await host.send({ action: 'folder_change', path: host.work, writable: false });
  await expect(status).toContainText('关闭了远程终端，或收窄了范围', wait);
  await shot('3-stopped');
  assert.equal((await usable()).active, false);

  await host.send({ action: 'terminal_change', scope: 'mac' });
  await connect();
  await expect(status).toContainText('可以用整台 Mac', wait);
  await run('echo whole > ~/from-desktop.txt; echo ho""me=$?');
  await expect(rows).toContainText('home=0', wait);
  assert.equal(await readFile(join(host.home, 'from-desktop.txt'), 'utf8'), 'whole\n');
  await shot('4-mac');

  await host.send({ action: 'replace_code' });
  await expect(status).not.toContainText('可以用整台 Mac', wait);
  await expect.poll(async () => (await usable()).active, wait).toBe(false);
  await shot('5-replaced');
  await host.close();
});
