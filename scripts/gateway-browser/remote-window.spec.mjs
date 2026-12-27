import AxeBuilder from '@axe-core/playwright';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium, expect } from 'playwright/test';
import { startDesktopServer } from '../../apps/e2e/src/desktop-server.mjs';
import { createHelpers } from '../../apps/e2e/src/harness/helpers.mjs';
import { startLoopback } from '../../apps/gateway/src/core/loopback.mjs';
import { createScreenShare } from '../../apps/gateway/src/core/screen-share.mjs';
import { fakeScreenHost } from '../../apps/gateway/test/support/screen-host.mjs';

const TITLE = 'AIAO-WINDOW-TITLE-7f3a.txt';
const TEXTEDIT = 'com.apple.TextEdit';
const WECHAT = 'com.tencent.xinWeChat';

/** 两种系统语言下登记目标、打开应用与查看窗口要点的文案（与桌面目录一致）。 */
const LABELS = {
  'en-US': {
    settings: 'Settings',
    region: 'Remote targets',
    add: 'Add target',
    name: 'Target name',
    system: 'Operating system',
    address: 'Gateway address',
    screen: 'Remote windows',
    terminal: 'Terminal',
    consent: 'I authorize this target and the selected capabilities',
    register: 'Register target',
    app: 'Remote Window',
    target: 'Target',
    code: 'Pairing code',
    connect: 'Connect',
    stop: 'Stop Viewing',
    picture: 'Live picture of a TextEdit window on Studio Mac',
    mode: 'Studio Mac · View only'
  },
  'zh-CN': {
    settings: '系统设置',
    region: '远程目标',
    add: '添加目标',
    name: '目标名称',
    system: '操作系统',
    address: '网关地址',
    screen: '远程窗口',
    terminal: '终端',
    consent: '我授权此目标和所选能力',
    register: '登记目标',
    app: '远程窗口',
    target: '目标',
    code: '配对码',
    connect: '连接',
    stop: '停止查看',
    picture: '「Studio Mac」上 TextEdit 窗口的实时画面',
    mode: 'Studio Mac · 只看'
  }
};

/**
 * 用浏览器自带的编码器做真实的 H.264 关键帧：左右两种颜色，尺寸补齐到偶数，多出的一列是红色，
 * 页面必须按窗口的实际尺寸把它裁掉。
 */
const encodeKeyFrame = async (page, width, height, left, right) =>
  Buffer.from(
    await page.evaluate(
      async ({ width, height, left, right }) => {
        const even = value => value + (value % 2);
        const canvas = new OffscreenCanvas(even(width), even(height));
        const context = canvas.getContext('2d');
        context.fillStyle = 'red';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = left;
        context.fillRect(0, 0, width / 2, height);
        context.fillStyle = right;
        context.fillRect(width / 2, 0, width / 2, height);
        const chunks = [];
        const encoder = new VideoEncoder({
          output: chunk => {
            const bytes = new Uint8Array(chunk.byteLength);
            chunk.copyTo(bytes);
            chunks.push(...bytes);
          },
          error: error => chunks.push(error)
        });
        encoder.configure({
          codec: 'avc1.42001f',
          width: canvas.width,
          height: canvas.height,
          avc: { format: 'annexb' },
          latencyMode: 'realtime'
        });
        const frame = new VideoFrame(canvas, { timestamp: 0 });
        encoder.encode(frame, { keyFrame: true });
        frame.close();
        await encoder.flush();
        return chunks;
      },
      { width, height, left, right }
    )
  );

/** 正式桌面构建 + 回环网关：采集端是替身，授权、票据与画面通道都是真的。 */
async function desktopFixture(t, { locale = 'en-US', appId = 'remote-window', appName, apps } = {}) {
  const text = LABELS[locale];
  const desktop = await startDesktopServer();
  t.after(() => desktop.close());
  const host = fakeScreenHost({ apps });
  host.list[0] = { ...host.list[0], title: TITLE };
  const share = createScreenShare(host);
  const gateway = await startLoopback(desktop.origin, { cwd: '.', env: {}, screen: share });
  let closing;
  const stop = () => (closing ??= gateway.close());
  t.after(stop);
  const browser = await chromium.launch({ args: ['--disable-gpu'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ locale, serviceWorkers: 'block', viewport: { width: 1320, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  const logs = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    logs.push(message.text());
    if (message.type() === 'error' && message.text().startsWith('ERROR')) errors.push(message.text());
  });
  const origins = [desktop.origin, gateway.url];
  await page.route('**/*', route =>
    origins.includes(new URL(route.request().url()).origin) ? route.continue() : route.abort()
  );
  await page.addInitScript(() => {
    const native = window.matchMedia.bind(window);
    window.matchMedia = text => {
      const query = native(text);
      if (text.includes('dppx')) window.densityQuery = query;
      return query;
    };
  });
  const helpers = createHelpers(page);
  await page.goto(`${desktop.origin}/?boot=0`);
  await helpers.win('finder').waitFor({ timeout: 30_000 });
  await helpers.launch(text.settings);
  const settings = helpers.win('settings');
  await settings.locator('[data-sec="remote-targets"]').click();
  const pane = settings.getByRole('region', { name: text.region });
  for (const [name, address, capability] of [
    ['Studio Mac', gateway.url, text.screen],
    ['Terminal box', 'https://10.0.0.8:4500', text.terminal]
  ]) {
    await pane.getByRole('button', { name: text.add, exact: true }).click();
    await pane.getByLabel(text.name).fill(name);
    await pane.getByLabel(text.system).fill('macOS');
    await pane.getByLabel(text.address).fill(address);
    await pane.getByRole('checkbox', { name: capability, exact: true }).check();
    await pane.getByLabel(text.consent).check();
    await pane.getByRole('button', { name: text.register }).click();
    await expect(pane.locator('[data-target-id]').filter({ hasText: name })).toBeVisible();
  }
  await settings.locator('.tl .c').click();
  await helpers.launch(appName ?? text.app);
  const window = helpers.win(appId);
  await window.waitFor();
  return {
    text,
    page,
    helpers,
    window,
    host,
    share,
    gateway,
    stop,
    errors,
    logs,
    phase: window.locator('[data-remote-window-phase]'),
    picture: window.getByRole('img', { name: text.picture }),
    row: window.getByRole('button', { name: `${TITLE} TextEdit · 600 × 400`, exact: true }),
    allow: () => share.enable({ hours: 1, apps: [TEXTEDIT] }),
    /** 等桌面打开画面连接，返回采集端收到的这一次采集。 */
    async capture(index = host.captures.length - 1) {
      await expect.poll(() => host.captures.length).toBeGreaterThan(index);
      return host.captures.at(index);
    },
    async connect() {
      const target = window.getByRole('combobox', { name: text.target, exact: true });
      await target.selectOption({ label: `Studio Mac · ${gateway.url}` });
      await window.getByLabel(text.code).fill(gateway.issue());
      await window.getByRole('button', { name: text.connect, exact: true }).click();
    }
  };
}

const violations = async page =>
  (await new AxeBuilder({ page }).include('app-remote-window').analyze()).violations.map(item => item.id);

/** 画布上一点的颜色，用来认出画的是哪一帧。 */
const colorAt = (picture, x, y) =>
  picture.evaluate((canvas, [x, y]) => [...canvas.getContext('2d').getImageData(x, y, 1, 1).data.slice(0, 3)], [x, y]);
const close = (actual, expected) => actual.every((value, index) => Math.abs(value - expected[index]) <= 24);

test('未开启时说明到被控端开启；开启后列出所选应用的窗口，画面按窗口实际像素显示并跟随尺寸', async t => {
  const fixture = await desktopFixture(t);
  const { page, window, host, picture, phase, row } = fixture;

  /* AC#1：没登记能力的目标不可选；没开启时说明去哪里开，桌面没有开启的入口。 */
  await expect(window.locator('option:disabled')).toHaveText(
    'Terminal box · https://10.0.0.8:4500 (no Remote windows access)'
  );
  await fixture.connect();
  const off = window.locator('[data-remote-window-off]');
  await expect(off).toContainText('Remote windows are off on Studio Mac.');
  await expect(off).toContainText('Turn them on in Mica on that Mac');
  assert.deepEqual(await window.getByRole('button').allTextContents(), ['', '', '', ' Disconnect ']);
  assert.deepEqual(await violations(page), []);

  /* AC#4：只列所选应用的窗口，未授权应用的标题不到桌面。 */
  assert.deepEqual(await fixture.allow(), {});
  await expect(row).toBeVisible();
  assert.equal(await window.locator('[data-remote-window-row]').count(), 2);
  assert.ok(!(await window.textContent()).includes('Private page'));
  assert.deepEqual(await violations(page), []);

  /* AC#5 + AC#12：键盘打开，焦点在「停止查看」；画面是窗口的实际像素，补齐的偶数边不显示。 */
  await row.press('Enter');
  await expect(window.getByRole('button', { name: 'Stop Viewing' })).toBeFocused();
  await expect(phase).toHaveText('Waiting for the picture…');
  await expect(picture).toBeHidden();
  const capture = await fixture.capture(0);
  assert.deepEqual(capture.target, { window: 11, app: TEXTEDIT });
  capture.sink.status('live');
  capture.frame(await encodeKeyFrame(page, 601, 401, 'blue', 'lime'), true);
  await expect(picture).toBeVisible();
  await expect(phase).toHaveText('Live');
  await expect(window.locator('[data-remote-window-mode]')).toHaveText('Studio Mac · View only');
  assert.deepEqual(await picture.evaluate(canvas => [canvas.width, canvas.height]), [601, 401]);
  assert.deepEqual(
    await picture.evaluate(canvas => [canvas.getBoundingClientRect().width, canvas.getBoundingClientRect().height]),
    [601, 401]
  );
  assert.ok(close(await colorAt(picture, 100, 200), [0, 0, 255]));
  assert.ok(close(await colorAt(picture, 500, 200), [0, 255, 0]));
  await expect.poll(() => capture.acked).toBe(1);
  assert.deepEqual(await violations(page), []);

  capture.frame(await encodeKeyFrame(page, 480, 333, 'lime', 'blue'), true, 480, 333);
  await expect.poll(() => picture.evaluate(canvas => [canvas.width, canvas.height])).toEqual([480, 333]);
  assert.ok(close(await colorAt(picture, 100, 200), [0, 255, 0]));

  /*
   * 移到两倍像素密度的显示器：窗口没变大小，画面仍是一个像素对一个像素。
   * 浏览器仿真只改密度读数、不派发变化事件，由这里补上；第二次变化说明换了密度后仍在听。
   */
  const box = () =>
    picture.evaluate(canvas => [canvas.getBoundingClientRect().width, canvas.getBoundingClientRect().height]);
  const cdp = await page.context().newCDPSession(page);
  const density = async deviceScaleFactor => {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1320,
      height: 900,
      deviceScaleFactor,
      mobile: false
    });
    await page.evaluate(() => window.densityQuery.dispatchEvent(new Event('change')));
  };
  await density(2);
  await expect.poll(box).toEqual([240, 166.5]);
  await density(1);
  await expect.poll(box).toEqual([480, 333]);

  /* 只看：点击、拖动、滚动和按键都不产生任何发往被控端的消息；发了别的消息，画面连接会被断开。 */
  await picture.click();
  await picture.hover();
  await page.mouse.wheel(0, 200);
  await page.keyboard.type('abc');
  capture.frame(await encodeKeyFrame(page, 480, 333, 'blue', 'lime'), true, 480, 333);
  await expect.poll(() => capture.acked).toBe(3);
  assert.equal(capture.closed, false);

  /* AC#7：离开屏幕、锁屏时撤下画面，恢复后等新画面；窗口关闭后说明原因，回到列表。 */
  capture.sink.status('offscreen');
  await expect(phase).toHaveText('The window is minimized or not on screen. The picture returns when it is back.');
  await expect(picture).toBeHidden();
  capture.sink.status('locked');
  await expect(phase).toHaveText('Studio Mac is locked. The picture returns after it is unlocked.');
  capture.sink.status('live');
  await expect(phase).toHaveText('Waiting for the picture…');
  await expect(picture).toBeHidden();
  capture.frame(await encodeKeyFrame(page, 601, 401, 'lime', 'blue'), true);
  await expect(picture).toBeVisible();
  host.list.shift();
  capture.sink.ended('closed');
  await expect(phase).toHaveText('Viewing ended: the window was closed');
  await expect(picture).toBeHidden();
  await expect(window.getByRole('button', { name: 'Open Again' })).toHaveCount(0);
  await window.getByRole('button', { name: 'Back to Windows' }).press('Enter');
  await expect(window.getByRole('button', { name: 'Plan.txt TextEdit · 500 × 300', exact: true })).toBeFocused();
  await expect(row).toHaveCount(0);
  assert.deepEqual(fixture.errors, []);
});

test('被控端关闭、撤销配对时一秒内断开并说明原因；标题和画面不进日志、本地库与窗口标题', async t => {
  const fixture = await desktopFixture(t);
  const { page, window, share, gateway, picture, phase, row } = fixture;
  await fixture.connect();
  await fixture.allow();
  await row.click();
  const first = await fixture.capture(0);
  first.sink.status('live');
  const frame = await encodeKeyFrame(page, 601, 401, 'blue', 'lime');
  first.frame(frame, true);
  await expect(picture).toBeVisible();

  /* AC#11：本地库、localStorage、控制台和桌面窗口标题里都没有窗口标题；能找到登记的目标名，说明确实读到了本地库。 */
  const found = await page.evaluate(async needle => {
    const decoder = new TextDecoder('latin1');
    const hits = [];
    let control = 0;
    const walk = async (directory, path) => {
      for await (const [name, handle] of directory.entries()) {
        if (handle.kind === 'directory') {
          await walk(handle, `${path}/${name}`);
          continue;
        }
        const text = decoder.decode(await (await handle.getFile()).arrayBuffer());
        if (text.includes('Studio Mac')) control += 1;
        if (text.includes(needle)) hits.push(`${path}/${name}`);
      }
    };
    await walk(await navigator.storage.getDirectory(), '');
    if (JSON.stringify({ ...localStorage }).includes(needle)) hits.push('localStorage');
    if (document.title.includes(needle)) hits.push('document.title');
    return { hits, control };
  }, TITLE);
  assert.deepEqual(found.hits, []);
  assert.ok(found.control > 0);
  assert.ok(!fixture.logs.join('\n').includes(TITLE));
  assert.ok(!(await window.getAttribute('aria-label')).includes(TITLE));

  /* AC#3：被控端停止后一秒内断开并说明原因，之后没有新画面；桌面回到「已关闭」。 */
  let from = Date.now();
  share.disable();
  await expect(phase).toHaveText('Viewing ended: it was stopped on the target', { timeout: 1000 });
  assert.ok(Date.now() - from < 1000);
  await expect(picture).toBeHidden();
  assert.equal(first.closed, true);
  await window.getByRole('button', { name: 'Back to Windows' }).click();
  await expect(window.locator('[data-remote-window-off]')).toContainText(
    'Remote windows were turned off on Studio Mac.'
  );

  /* AC#9：撤销配对后一秒内断开画面，回到输入配对码。 */
  await fixture.allow();
  await row.click();
  const second = await fixture.capture(1);
  second.sink.status('live');
  second.frame(frame, true);
  await expect(picture).toBeVisible();
  from = Date.now();
  gateway.revoke();
  await expect(picture).toBeHidden({ timeout: 1000 });
  assert.ok(Date.now() - from < 1000);
  assert.equal(second.closed, true);
  await expect(window.locator('[data-remote-window-status]')).toHaveText(
    'The pairing code was rejected, or the pairing has ended. Pair again.'
  );
  assert.deepEqual(fixture.errors, []);
});

test('正在看时停止 Mica 的服务，说明是停止了；没取完列表就关掉应用也不报错', async t => {
  const fixture = await desktopFixture(t);
  const { window, host, picture, row } = fixture;
  const note = window.locator('[data-remote-window-add-access]');
  await expect(note).toContainText('Access cannot be added to a saved target.');
  await fixture.connect();
  await fixture.allow();
  await row.click();
  const capture = await fixture.capture(0);
  capture.sink.status('live');
  capture.frame(await encodeKeyFrame(fixture.page, 601, 401, 'blue', 'lime'), true);
  await expect(picture).toBeVisible();
  const from = Date.now();
  await fixture.stop();
  const status = window.locator('[data-remote-window-status]');
  await expect(status).toContainText('Mica stopped its service on the target.', { timeout: 1000 });
  assert.ok(Date.now() - from < 1000);
  await expect(picture).toBeHidden();

  const again = await desktopFixture(t);
  await again.connect();
  await again.allow();
  await again.row.click();
  await again.capture(0);
  again.host.windows = () => new Promise(() => undefined);
  await again.window.getByRole('button', { name: 'Stop Viewing' }).click();
  await again.window.locator('.tl .c').click();
  await expect(again.window).toHaveCount(0);
  /* 错误在关闭之后才上报，等页面空闲下来再核对。 */
  await again.page.evaluate(() => new Promise(resolve => setTimeout(resolve, 200)));
  assert.equal(host.closed, true);
  assert.deepEqual([...fixture.errors, ...again.errors], []);
});

test('中文界面只用键盘完成浏览、打开与停止，读屏名称完整', async t => {
  const fixture = await desktopFixture(t, { locale: 'zh-CN' });
  const { page, window, picture, phase, row, text } = fixture;
  await fixture.connect();
  await expect(window.locator('[data-remote-window-off]')).toContainText('「Studio Mac」没有开启远程窗口。');
  await fixture.allow();
  await expect(row).toBeVisible();
  await window.getByRole('button', { name: '刷新', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(row).toBeFocused();
  await page.keyboard.press('Space');
  await expect(window.getByRole('button', { name: text.stop })).toBeFocused();
  const capture = await fixture.capture(0);
  capture.sink.status('live');
  capture.frame(await encodeKeyFrame(page, 601, 401, 'blue', 'lime'), true);
  await expect(picture).toBeVisible();
  await expect(phase).toHaveText('实时');
  await expect(window.locator('[data-remote-window-mode]')).toHaveText(text.mode);
  assert.deepEqual(await violations(page), []);
  await page.keyboard.press('Enter');
  await expect(row).toBeFocused();
  await expect.poll(() => capture.closed).toBe(true);
  assert.deepEqual(fixture.errors, []);
});

test('远程微信只列出获准的微信窗口，键盘开启后解码画面并可停止', async t => {
  const fixture = await desktopFixture(t, {
    appId: 'remote-wechat',
    appName: 'Remote WeChat',
    apps: [
      { id: TEXTEDIT, name: 'WeChat' },
      { id: WECHAT, name: '微信' }
    ]
  });
  const { host, page, share, window } = fixture;
  host.list[0].appName = 'WeChat';
  host.list.push({ id: 31, app: WECHAT, appName: '微信', title: 'WeChat', width: 600, height: 400 });
  await fixture.allow();
  await fixture.connect();
  await expect(window.getByRole('status').filter({ hasText: 'Open WeChat on that Mac' })).toBeVisible();
  await expect(window.locator('[data-remote-window-row]')).toHaveCount(0);
  assert.deepEqual(await share.enable({ hours: 1, apps: [TEXTEDIT, WECHAT] }), {});

  const row = window.getByRole('button', { name: 'WeChat 微信 · 600 × 400', exact: true });
  await expect(window.locator('[data-remote-window-row]')).toHaveCount(1);
  await window.getByRole('button', { name: 'Refresh' }).focus();
  await page.keyboard.press('Tab');
  await expect(row).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(window.getByRole('button', { name: 'Stop Viewing' })).toBeFocused();
  const capture = await fixture.capture(0);
  assert.deepEqual(capture.target, { window: 31, app: WECHAT });
  capture.sink.status('live');
  capture.frame(await encodeKeyFrame(page, 601, 401, 'blue', 'lime'), true);
  const picture = window.getByRole('img', { name: 'Live picture of a 微信 window on Studio Mac' });
  await expect(picture).toBeVisible();
  assert.ok(close(await colorAt(picture, 100, 200), [0, 0, 255]));
  assert.deepEqual(await violations(page), []);
  await page.keyboard.press('Space');
  await expect(row).toBeFocused();
  await expect.poll(() => capture.closed).toBe(true);
  assert.deepEqual(fixture.errors, []);
});

test('顶栏可配对，显示延迟与多个获准应用，并缓存原生图标', async t => {
  const fixture = await desktopFixture(t, {
    apps: [
      { id: TEXTEDIT, name: 'TextEdit' },
      { id: WECHAT, name: 'WeChat' }
    ]
  });
  const { host, page, share, window, gateway } = fixture;
  host.list.push({ id: 31, app: WECHAT, appName: 'WeChat', title: 'WeChat login', width: 600, height: 400 });
  const icon = await page.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]);
  host.icons = async () => ({ [WECHAT]: icon });
  assert.deepEqual(await share.enable({ hours: 1, apps: [TEXTEDIT, WECHAT] }), {});

  const toolbar = page.locator('#mb-status');
  await toolbar.getByRole('button', { name: 'Remote Gateway', exact: true }).press('Enter');
  const panel = page.getByRole('dialog', { name: 'Remote Gateway', exact: true });
  await panel.getByLabel('Remote target').selectOption({ label: `Studio Mac · ${gateway.url}` });
  await panel.getByLabel('Pairing code').fill(gateway.issue());
  await panel.getByRole('button', { name: 'Connect', exact: true }).press('Enter');
  await expect(toolbar.getByRole('button', { name: 'Remote Gateway, connected' })).toBeVisible();
  await expect(panel.locator('[data-gateway-latency]')).toHaveAttribute('data-gateway-latency', /^\d+$/u);
  await expect(panel.getByRole('button', { name: 'TextEdit', exact: true })).toBeVisible();
  const wechat = panel.getByRole('button', { name: 'WeChat', exact: true });
  await expect(wechat.locator('img')).toHaveAttribute('src', `data:image/png;base64,${icon}`);
  assert.equal(
    await page.evaluate(key => localStorage.getItem(key), `gateway-app-icon:${gateway.url}:${WECHAT}`),
    icon
  );
  await wechat.press('Enter');
  await expect(window.getByRole('button', { name: /^WeChat login/ })).toBeVisible();
  await expect(window.locator('[data-remote-window-row]')).toHaveCount(1);

  await toolbar.getByRole('button', { name: 'Remote Gateway, connected' }).press('Enter');
  share.disable();
  await expect(panel.getByRole('button', { name: 'WeChat', exact: true })).toHaveCount(0);
  await expect(panel.getByText('Choose apps to share in Mica → Remote Window.')).toBeVisible();
  assert.deepEqual(fixture.errors, []);
});
