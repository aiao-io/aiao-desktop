import AxeBuilder from '@axe-core/playwright';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { chromium, expect, webkit } from 'playwright/test';
import { startDesktopServer } from '../../apps/e2e/src/desktop-server.mjs';
import { createHelpers } from '../../apps/e2e/src/harness/helpers.mjs';
import { startLoopback } from '../../apps/gateway/src/core/loopback.mjs';
import { createScreenShare } from '../../apps/gateway/src/core/screen-share.mjs';
import { fakeScreenHost } from '../../apps/gateway/test/support/screen-host.mjs';
import { chooseTarget } from './remote-window-support.mjs';

const TITLE = 'AIAO-WINDOW-TITLE-7f3a.txt';
const TEXTEDIT = 'com.apple.TextEdit';
const WECHAT = 'com.tencent.xinWeChat';
const CODE = 'STUDIO-MAC-24680-code';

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
    gateway: 'Remote Gateway',
    target: 'Remote target',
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
    gateway: '远程网关',
    target: '远程目标',
    code: '配对码',
    connect: '连接',
    stop: '停止查看',
    picture: '「Studio Mac」上 TextEdit 窗口的实时画面',
    mode: 'Studio Mac · 只看'
  }
};

/**
 * 默认用 Chromium。`AIAO_ENGINE=webkit` 换成 Mac 安装版同类的引擎（ADESK-US-231）：
 * 仿真像素密度和输入法要用 CDP，只有 Chromium 有，在 WebKit 上跳过这两步。
 */
const WEBKIT = process.env.AIAO_ENGINE === 'webkit';
const launchChromium = () => chromium.launch({ args: ['--disable-gpu'] });

async function openContext(t, options) {
  if (!WEBKIT) {
    const browser = await launchChromium();
    t.after(() => browser.close());
    return browser.newContext(options);
  }
  // WebKit 的临时会话没有 OPFS，桌面打不开本地库。
  const profile = await mkdtemp(join(tmpdir(), 'aiao-webkit-'));
  const context = await webkit.launchPersistentContext(profile, options);
  t.after(async () => {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  });
  return context;
}

/** 被控端的画面总是由系统编码器做的，与看它的浏览器无关；WebKit 自己编的帧格式不同，所以也交给 Chromium 编。 */
let painter;
after(async () => (await painter)?.context().browser().close());
async function openPainter() {
  const browser = await launchChromium();
  const page = await browser.newPage();
  await page.route('https://encode.test/', route =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
  );
  await page.goto('https://encode.test/');
  return page;
}
const encoderPage = page => (WEBKIT ? (painter ??= openPainter()) : page);

/**
 * 用浏览器自带的编码器做真实的 H.264 关键帧：左右两种颜色，尺寸补齐到偶数，多出的一列是红色，
 * 页面必须按窗口的实际尺寸把它裁掉。
 */
const encodeKeyFrame = async (page, width, height, left, right) =>
  Buffer.from(
    await (
      await encoderPage(page)
    ).evaluate(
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
          codec: 'avc1.420033',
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
async function desktopFixture(
  t,
  { locale = 'en-US', appId = 'remote-window', appName, apps, installed, pairingCode, capability = 'screen' } = {}
) {
  const text = LABELS[locale];
  const desktop = await startDesktopServer();
  t.after(() => desktop.close());
  const host = fakeScreenHost({ apps, installed });
  host.list[0] = { ...host.list[0], title: TITLE };
  const share = createScreenShare(host);
  const gateway = await startLoopback(desktop.origin, { cwd: '.', env: {}, screen: share, pairingCode });
  let closing;
  const stop = () => (closing ??= gateway.close());
  t.after(stop);
  const context = await openContext(t, {
    locale,
    serviceWorkers: 'block',
    viewport: { width: 1320, height: 900 }
  });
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
    window.sockets = [];
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        window.sockets.push(this);
      }
    };
  });
  const helpers = createHelpers(page);
  await page.goto(`${desktop.origin}/?boot=0`);
  await helpers.win('finder').waitFor({ timeout: 30_000 });
  await helpers.launch(text.settings);
  const settings = helpers.win('settings');
  await settings.locator('[data-sec="remote-targets"]').click();
  const pane = settings.getByRole('region', { name: text.region });
  for (const [name, address, access] of [
    ['Studio Mac', gateway.url, text[capability]],
    ['Terminal box', 'https://10.0.0.8:4500', text.terminal]
  ]) {
    await pane.getByRole('button', { name: text.add, exact: true }).click();
    await pane.getByLabel(text.name).fill(name);
    await pane.getByLabel(text.system).fill('macOS');
    await pane.getByLabel(text.address).fill(address);
    await pane.getByRole('checkbox', { name: access, exact: true }).check();
    await pane.getByLabel(text.consent).check();
    await pane.getByRole('button', { name: text.register }).click();
    await expect(pane.locator('[data-target-id]').filter({ hasText: name })).toBeVisible();
  }
  await settings.locator('.tl .c').click();
  await helpers.launch(appName ?? text.app);
  /* 应用列表，和从列表里打开的应用各是一个窗口；「远程微信」没有列表。 */
  const launcher = helpers.win('remote-window').filter({ has: page.locator('app-remote-launcher') });
  const window = helpers.win(appId).filter({ has: page.locator('app-remote-app-window') });
  const entry = appId === 'remote-window' ? launcher : window;
  await entry.waitFor();
  const panel = page.getByRole('dialog', { name: text.gateway, exact: true });
  /** 从窗口工具栏右侧的网关按钮配对，内容里没有连接表单。配好后面板还开着。 */
  const pair = async (code = gateway.issue()) => {
    await entry.locator('.rw-toolbar').locator('[data-remote-window-gateway]').press('Enter');
    await chooseTarget(panel, text.target, gateway.url);
    await panel.getByLabel(text.code).fill(code);
    await panel.getByRole('button', { name: text.connect, exact: true }).click();
    await expect(panel.locator('[data-gateway-latency]')).toBeVisible();
  };
  return {
    text,
    page,
    helpers,
    launcher,
    window,
    panel,
    host,
    share,
    gateway,
    stop,
    errors,
    logs,
    phase: window.locator('[data-remote-window-phase]'),
    picture: window.getByRole('img', { name: text.picture }),
    row: window.getByRole('button', { name: `${TITLE} 600 × 400`, exact: true }),
    allow: control => share.enable({ apps: [TEXTEDIT], control }),
    /** 等桌面打开画面连接，返回采集端收到的这一次采集。 */
    async capture(index = host.captures.length - 1) {
      await expect.poll(() => host.captures.length).toBeGreaterThan(index);
      return host.captures.at(index);
    },
    pair,
    /** 配对，再收起面板。 */
    async connect(code) {
      await pair(code);
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await expect(entry.locator('[data-remote-window-gateway]')).toHaveText('Studio Mac');
    },
    /** 点列表里的应用图标；列表在后台时对读屏隐藏，不能按角色找。 */
    async openApp(name = 'TextEdit') {
      await launcher.locator('[data-remote-window-app]').filter({ hasText: name }).press('Enter');
      await window.first().waitFor();
    }
  };
}

const violations = async page =>
  (await new AxeBuilder({ page }).include('app-remote-window').analyze()).violations.map(item => item.id);

/** 画布上一点的颜色，用来认出画的是哪一帧。 */
const colorAt = (picture, x, y) =>
  picture.evaluate((canvas, [x, y]) => [...canvas.getContext('2d').getImageData(x, y, 1, 1).data.slice(0, 3)], [x, y]);
const close = (actual, expected) => actual.every((value, index) => Math.abs(value - expected[index]) <= 24);

test('网关按钮在工具栏；没开启时说明到被控端开启，开启后列出应用图标，点开就是窗口，画面按实际像素显示并跟随尺寸', async t => {
  const fixture = await desktopFixture(t);
  const { page, host, launcher, window, picture, phase, row } = fixture;

  /* 还没连接：内容里只有说明，连接在工具栏右侧的网关按钮里。 */
  await expect(launcher.locator('[data-remote-window-empty]')).toContainText('Press the Gateway button');
  assert.deepEqual(
    (await launcher.getByRole('button').allTextContents()).map(name => name.trim()),
    ['', '', '', 'Gateway']
  );
  assert.equal(await launcher.getByRole('textbox').count(), 0);
  assert.deepEqual(await violations(page), []);
  const box = await launcher.locator('[data-remote-window-gateway]').boundingBox();
  const frame = await launcher.boundingBox();
  assert.ok(frame.x + frame.width - box.x - box.width < 24 && box.y - frame.y < 24);

  /* AC#1：没开启时说明去哪里开，桌面没有开启的入口。 */
  await fixture.connect();
  const off = launcher.locator('[data-remote-window-off]');
  await expect(off).toContainText('Remote windows are off on Studio Mac.');
  await expect(off).toContainText('Turn them on in Mica');
  assert.deepEqual(
    (await launcher.getByRole('button').allTextContents()).map(name => name.trim()),
    ['', '', '', 'Studio Mac']
  );
  assert.deepEqual(await violations(page), []);

  /* AC#4：只列所选应用，图标由网关提供；未授权的应用和窗口标题不到桌面。 */
  const icon = await page.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]);
  host.icons = async ids => Object.fromEntries(ids.map(id => [id, icon]));
  assert.deepEqual(await fixture.allow(), {});
  const tile = launcher.locator('[data-remote-window-app]');
  await expect(tile).toHaveCount(1);
  await expect(tile).toHaveText('TextEdit');
  await expect(tile.locator('img')).toHaveAttribute('src', `data:image/png;base64,${icon}`);
  await expect(launcher.locator('[data-remote-window-share]')).toHaveText('View only');
  assert.ok(!(await launcher.textContent()).includes('Private page'));
  assert.deepEqual(await violations(page), []);

  /* AC#5 + AC#12：键盘打开，焦点在「停止查看」；画面是窗口的实际像素，补齐的偶数边不显示。 */
  await fixture.openApp();
  await expect(window.getByRole('button', { name: 'Stop Viewing' })).toBeFocused();
  await expect(phase).toHaveText('Waiting for the picture…');
  await expect(picture).toBeHidden();
  const capture = await fixture.capture(0);
  assert.deepEqual(capture.target, { window: 11, app: TEXTEDIT, control: false });
  capture.sink.status('live');
  capture.frame(await encodeKeyFrame(page, 601, 401, 'blue', 'lime'), true);
  await expect(picture).toBeVisible();
  await expect(phase).toHaveText('Live');
  await expect(window.locator('[data-remote-window-mode]')).toHaveText('Studio Mac · View only');
  assert.deepEqual(await picture.evaluate(canvas => [canvas.width, canvas.height]), [601, 401]);
  /* 窗口打开时有一小段放大的动画，等它停下再量。 */
  const shown = () =>
    picture.evaluate(canvas => [canvas.getBoundingClientRect().width, canvas.getBoundingClientRect().height]);
  await expect.poll(shown).toEqual([601, 401]);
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
  if (!WEBKIT) {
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
    await expect.poll(shown).toEqual([240, 166.5]);
    await density(1);
    await expect.poll(shown).toEqual([480, 333]);
  }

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
  await expect(window.getByRole('button', { name: 'Plan.txt 500 × 300', exact: true })).toBeFocused();
  await expect(row).toHaveCount(0);
  assert.deepEqual(fixture.errors, []);
});

test('开启为可操作时，点击、滚动、文字和快捷键按画面位置送到被控端；可以只用键盘退出，断开时全部松开', async t => {
  const fixture = await desktopFixture(t);
  const { page, window, picture, phase } = fixture;
  await fixture.connect();
  assert.deepEqual(await fixture.allow(true), {});
  await fixture.openApp();
  const stop = window.getByRole('button', { name: 'Stop Viewing' });
  const capture = await fixture.capture(0);
  assert.deepEqual(capture.target, { window: 11, app: TEXTEDIT, control: true });
  capture.sink.status('live');
  capture.frame(await encodeKeyFrame(page, 601, 401, 'blue', 'lime'), true);
  await expect(picture).toBeVisible();
  await expect(window.locator('[data-remote-window-mode]')).toHaveText('Studio Mac · Can control');
  await expect(window.locator('[data-remote-window-keys]')).toContainText('press ⇧Esc to return the keyboard');
  await expect.poll(() => capture.acked).toBe(1);
  assert.deepEqual(await violations(page), []);

  /** 取走到目前为止收到的输入；移动的条数取决于浏览器的帧率，只看有没有。 */
  const taken = async (count, keep = ({ action }) => action !== 'move') => {
    await expect.poll(() => capture.inputs.filter(keep).length).toBeGreaterThanOrEqual(count);
    return capture.inputs.splice(0).filter(keep);
  };
  const near = (input, x, y) =>
    assert.ok(Math.abs(input.x - x) <= 1 && Math.abs(input.y - y) <= 1, `${input.x},${input.y}`);

  /* 和点开本机应用一样，打开后键盘就归它；还没操作过时什么也不送。 */
  const keyboard = window.getByRole('textbox', { name: 'Keyboard for the remote TextEdit window' });
  await expect(keyboard).toBeFocused();
  await expect(keyboard).toHaveAccessibleDescription(/press ⇧Esc/u);
  assert.deepEqual(capture.inputs.splice(0), []);

  await picture.click({ position: { x: 100, y: 200 } });
  const [down, up] = await taken(2);
  assert.deepEqual([down.action, up.action, down.button, down.frame], ['down', 'up', 0, 1]);
  near(down, 100, 200);
  near(up, 100, 200);
  await expect(keyboard).toBeFocused();

  /* 右键交给被控端，不弹出浏览器或桌面自己的菜单。 */
  await picture.click({ position: { x: 599, y: 399 }, button: 'right', modifiers: ['Shift'] });
  const [right] = await taken(2);
  assert.deepEqual([right.button, right.modifiers], [1, 1]);
  near(right, 599, 399);
  await expect(page.getByRole('menu')).toHaveCount(0);

  await page.mouse.wheel(0, 120);
  const [wheel] = await taken(1, ({ type }) => type === 'wheel');
  assert.deepEqual([wheel.dx, wheel.dy], [0, 120]);

  await page.keyboard.type('a B');
  await page.keyboard.insertText('你好');
  assert.equal((await taken(4)).map(({ text }) => text).join(''), 'a B你好');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Meta+a');
  assert.deepEqual(
    (await taken(4)).map(({ code, down, modifiers }) => [code, down, modifiers]),
    [
      [36, true, 0],
      [36, false, 0],
      [0, true, 8],
      [0, false, 8]
    ]
  );

  /* ⇧Esc 把键盘交还桌面，被控端松开全部按键；之后的按键不再送出。 */
  await page.keyboard.down('ArrowDown');
  await page.keyboard.press('Shift+Escape');
  await expect(stop).toBeFocused();
  assert.deepEqual(
    (await taken(2)).map(({ type }) => type),
    ['key', 'release']
  );
  await page.keyboard.up('ArrowDown');
  await page.keyboard.press('ArrowLeft');

  /* 浏览器自己占用的快捷键由菜单代发，发完就松手。 */
  const menus = page.getByRole('menubar');
  await menus.getByRole('menuitem', { name: 'Send Keys', exact: true }).click();
  await page.getByRole('menuitem', { name: '⌘W', exact: true }).click();
  assert.deepEqual(
    (await taken(3)).map(({ type, code, down }) => [type, code, down]),
    [
      ['key', 13, true],
      ['key', 13, false],
      ['release', undefined, undefined]
    ]
  );

  /* 被控端丢弃了输入：说明原因；恢复后撤下。 */
  capture.sink.blocked('accessibility');
  const alert = window.getByRole('alert');
  await expect(alert).toContainText('Mica no longer has the Accessibility permission');
  assert.deepEqual(await violations(page), []);
  capture.sink.blocked(null);
  await expect(alert).toHaveCount(0);

  /* 拖动途中被控端关闭：说明原因，不再送出；重新开启为只看后，同一个窗口不能再操作。 */
  await picture.hover({ position: { x: 50, y: 50 } });
  await page.mouse.down();
  await taken(1);
  fixture.share.disable();
  await expect(phase).toHaveText('Viewing ended: it was stopped on the target');
  await page.mouse.up();
  await expect(window.locator('.rw-phase').getByRole('button')).toHaveCount(0);
  assert.deepEqual(await fixture.allow(false), {});
  /* 重新开启后不用再点，画面自己回来。 */
  const view = await fixture.capture(1);
  view.sink.status('live');
  view.frame(await encodeKeyFrame(page, 601, 401, 'blue', 'lime'), true);
  await expect(picture).toBeVisible();
  await expect(window.locator('[data-remote-window-view-only]')).toContainText('Clicks and typing are not sent');
  await expect(window.getByRole('textbox')).toHaveCount(0);
  await expect(menus.getByRole('menuitem', { name: 'Send Keys', exact: true })).toHaveCount(0);
  await picture.click();
  await page.keyboard.type('x');
  await expect.poll(() => view.acked).toBe(1);
  assert.deepEqual([capture.inputs, view.inputs, view.closed], [[], [], false]);
  assert.deepEqual(fixture.errors, []);
});

test('被控端关闭、撤销配对时一秒内断开并说明原因；标题和画面不进日志、本地库与窗口标题', async t => {
  const fixture = await desktopFixture(t);
  const { page, window, share, gateway, picture, phase } = fixture;
  await fixture.connect();
  await fixture.allow();
  await fixture.openApp();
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

  /* AC#9：撤销配对后一秒内断开画面，说明要重新配对。 */
  await fixture.allow();
  await window.locator('[data-remote-window-row]').first().click();
  const second = await fixture.capture(1);
  second.sink.status('live');
  second.frame(frame, true);
  await expect(picture).toBeVisible();
  from = Date.now();
  gateway.revoke();
  await expect(picture).toBeHidden({ timeout: 1000 });
  assert.ok(Date.now() - from < 1000);
  assert.equal(second.closed, true);
  await expect(window.locator('[data-remote-window-status]')).toContainText(
    'The pairing code is wrong, or it was changed in Mica.'
  );
  assert.deepEqual(fixture.errors, []);
});

test('正在看时停止 Mica 的服务，说明是停止了；没取完列表就关掉应用也不报错', async t => {
  const fixture = await desktopFixture(t);
  const { window, host, picture } = fixture;
  await fixture.connect();
  await fixture.allow();
  await fixture.openApp();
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
  await again.openApp();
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
  const { page, launcher, window, picture, phase, row, text } = fixture;
  await fixture.connect();
  await expect(launcher.locator('[data-remote-window-off]')).toContainText('「Studio Mac」没有开启远程窗口。');
  await fixture.allow();
  const tile = launcher.getByRole('button', { name: 'TextEdit', exact: true });
  await expect(tile).toBeVisible();
  const gateway = launcher.getByRole('button', { name: '远程网关，已连接 · Studio Mac', exact: true });
  await expect(gateway).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(tile).toBeFocused();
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

test('远程微信连上就直接打开微信的窗口，不经过列表；停止后只列出获准的微信窗口', async t => {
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
  /* 微信还没有开放：说明没有它的窗口，别的应用的窗口不列出来。 */
  await expect(window.locator('[data-remote-window-none]')).toContainText('Remote WeChat has no open windows');
  await expect(window.locator('[data-remote-window-row]')).toHaveCount(0);
  share.disable();
  assert.deepEqual(await share.enable({ apps: [TEXTEDIT, WECHAT] }), {});

  const row = window.getByRole('button', { name: 'WeChat 600 × 400', exact: true });
  await expect(window.getByRole('button', { name: 'Stop Viewing' })).toBeFocused();
  const capture = await fixture.capture(0);
  assert.deepEqual(capture.target, { window: 31, app: WECHAT, control: false });
  capture.sink.status('live');
  capture.frame(await encodeKeyFrame(page, 601, 401, 'blue', 'lime'), true);
  const picture = window.getByRole('img', { name: 'Live picture of a 微信 window on Studio Mac' });
  await expect(picture).toBeVisible();
  assert.ok(close(await colorAt(picture, 100, 200), [0, 0, 255]));
  assert.deepEqual(await violations(page), []);
  await page.keyboard.press('Space');
  await expect(row).toBeFocused();
  await expect(window.locator('[data-remote-window-row]')).toHaveCount(1);
  await expect.poll(() => capture.closed).toBe(true);
  assert.equal(host.captures.length, 1);
  assert.deepEqual(fixture.errors, []);
});

/**
 * 一个会改大小、能最小化、弹菜单、开新窗口的远程微信：采集端是替身，两倍像素密度，大小按点算。
 * `shared`：配对之前那边已经开启，画面出来时网关面板还开着。
 */
async function wechatFixture(t, { shared = false } = {}) {
  const fixture = await desktopFixture(t, {
    appId: 'remote-wechat',
    appName: 'Remote WeChat',
    apps: [{ id: WECHAT, name: 'WeChat' }]
  });
  const { page, host, share, window } = fixture;
  const row = { id: 31, app: WECHAT, appName: 'WeChat', title: TITLE, width: 600, height: 400, shown: true };
  host.list.splice(0, Infinity, row);
  const BUTTONS = [4, 22, 40].map(x => [x, 8, 16, 16]);
  const MIN = [300, 260];
  /** 让一次采集像真的窗口那样回应：报告样子和取景、画出对应大小的画面。 */
  const act = async (capture, { size = [600, 400], resizable = true, left = 'blue', right = 'lime' } = {}) => {
    const { sink } = capture;
    const window = {
      size,
      report: asked =>
        sink.shape('window', {
          width: window.size[0],
          height: window.size[1],
          buttons: BUTTONS,
          resizable,
          minimizable: true,
          radius: 16,
          ...(asked && { asked })
        }),
      /** 画一帧；`panes` 是弹出的菜单，伸到窗口外面时画面跟着变大。 */
      async paint(panes = [], colors = [left, right]) {
        const [w, h] = window.size;
        const x = Math.min(0, ...panes.map(([x]) => x));
        const y = Math.min(0, ...panes.map(([, y]) => y));
        const width = Math.max(w, ...panes.map(([x, , width]) => x + width)) - x;
        const height = Math.max(h, ...panes.map(([, y, , height]) => y + height)) - y;
        const key = `${width} ${height} ${colors}`;
        const data = (pictures[key] ??= await encodeKeyFrame(page, width * 2, height * 2, ...colors));
        sink.shape('scene', { scale: 2, x, y, width: w, height: h, panes });
        capture.frame(data, true, width * 2, height * 2);
      }
    };
    const pictures = {};
    /* 画面按先后编码，一次做完再做下一次。 */
    let queue = Promise.resolve();
    const run = async ({ action, width, height, asked }) => {
      if (action === 'resize') {
        window.size = resizable ? [Math.max(MIN[0], width), Math.max(MIN[1], height)] : window.size;
        window.report(asked);
        await window.paint();
      }
      if (action === 'minimize') sink.status('offscreen');
      if (action === 'restore') {
        sink.status('live');
        await window.paint();
      }
      if (action === 'close' && !capture.refuses) sink.ended('closed');
    };
    capture.onArrange = command => (queue = queue.then(() => run(command)));
    window.report();
    sink.status('live');
    await window.paint();
    return window;
  };
  if (!shared) {
    await fixture.connect();
    await expect(window.locator('[data-remote-window-off]')).toBeVisible();
  }
  assert.deepEqual(await share.enable({ apps: [WECHAT], control: true }), {});
  if (shared) await fixture.pair();
  const capture = await fixture.capture(0);
  const remote = await act(capture);
  const picture = window.locator('[data-remote-window-picture]');
  await expect(picture).toBeVisible();
  /** 元素在页面上的位置和大小，取整。 */
  const box = locator =>
    locator.evaluate(element => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return [left, top, width, height].map(Math.round);
    });
  /** 桌面窗口松手后会滑行一小段，等它停下再量。 */
  const settled = async locator => {
    let last;
    await expect
      .poll(async () => {
        const [before, now] = [last, (last = await box(locator))];
        return isDeepStrictEqual(before, now);
      })
      .toBe(true);
    return last;
  };
  const sizeOf = async locator => (await box(locator)).slice(2);
  return {
    ...fixture,
    act,
    box,
    sizeOf,
    settled,
    captured: fixture.capture,
    capture,
    remote,
    picture,
    windows: page.locator('.win[data-app="remote-wechat"]')
  };
}

test('可操作的远程微信像本机应用：没有工具栏，两边大小同步，能填满桌面、最小化和还原', async t => {
  const fixture = await wechatFixture(t);
  const { page, window, picture, capture, remote, box, sizeOf, settled } = fixture;
  const keyboard = window.locator('[data-remote-window-keyboard]');
  await expect(keyboard).toBeFocused();
  await expect(window.locator('.rw-toolbar')).toHaveCount(0);
  await expect(window.getByRole('button', { name: 'Stop Viewing' })).toHaveCount(0);
  await expect.poll(() => sizeOf(window)).toEqual([600, 400]);
  assert.deepEqual(await box(picture), await box(window));
  assert.deepEqual(await violations(page), []);
  assert.ok(!(await window.getAttribute('aria-label')).includes(TITLE));

  /* 窗口按钮正好盖在远程窗口自己的三颗上。 */
  const [left, top] = await box(window);
  for (const [index, name] of ['.c', '.m', '.f'].entries()) {
    const [x, y, width, height] = await box(window.locator(`.tl ${name}`));
    assert.deepEqual([x + width / 2 - left, y + height / 2 - top], [12 + index * 18, 16]);
  }

  /* 拖右下角：远程窗口跟着变，松手后一样大；画面是一个点对一个 CSS 像素。圆角裁掉了尖角，离边 14 点的地方也要抓得住。 */
  const drag = async (from, to) => {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 8 });
    await page.mouse.up();
  };
  await drag([left + 586, top + 386], [left + 706, top + 446]);
  await expect.poll(() => remote.size).toEqual([720, 460]);
  await expect.poll(() => sizeOf(picture)).toEqual([720, 460]);
  assert.deepEqual(await sizeOf(window), [720, 460]);
  assert.deepEqual(await picture.evaluate(canvas => [canvas.width, canvas.height]), [1440, 920]);

  /* 远程应用有自己的最小尺寸：桌面窗口也缩不到更小。 */
  await drag([left + 714, top + 454], [left + 180, top + 170]);
  await expect.poll(() => sizeOf(window)).toEqual([300, 260]);
  assert.deepEqual(remote.size, [300, 260]);

  /* 远程窗口自己变了大小，桌面窗口跟过去。 */
  remote.size = [640, 420];
  remote.report();
  await remote.paint();
  await expect.poll(() => sizeOf(window)).toEqual([640, 420]);
  await expect.poll(() => sizeOf(picture)).toEqual([640, 420]);

  /* 标题栏：拖动只移动桌面窗口，单击落到远程窗口，双击填满桌面、再双击还原。 */
  capture.inputs.length = 0;
  await drag([left + 300, top + 10], [left + 340, top + 30]);
  const [x, y, ...size] = await settled(window);
  assert.ok(x >= left + 40 && y >= top + 20, `${x},${y}`);
  assert.deepEqual(size, [640, 420]);
  assert.deepEqual(
    capture.inputs.filter(({ action }) => action === 'down'),
    []
  );
  await page.mouse.click(x + 300, y + 10);
  await expect.poll(() => capture.inputs.filter(({ action }) => ['down', 'up'].includes(action)).length).toBe(2);
  const [press] = capture.inputs.filter(({ action }) => action === 'down');
  assert.deepEqual([press.x, press.y], [600, 20]);
  await page.mouse.dblclick(x + 300, y + 10);
  await expect.poll(async () => (await sizeOf(window))[0]).toBe(1320);
  await expect.poll(async () => remote.size).toEqual(await sizeOf(window));
  await window.locator('.tl .f').click();
  await expect.poll(() => sizeOf(window)).toEqual([640, 420]);
  await expect.poll(() => remote.size).toEqual([640, 420]);
  await expect(page.locator('html')).not.toHaveClass(/fullscreen/u);
  assert.equal(await page.evaluate(() => document.fullscreenElement), null);

  /* 最小化和还原：两边一起。 */
  capture.arranged.length = 0;
  await window.locator('.tl .m').click();
  await expect.poll(() => capture.arranged.map(({ action }) => action)).toEqual(['minimize']);
  await expect(window).toBeHidden();
  await page
    .locator('#dock')
    .getByRole('button', { name: /Remote WeChat/u })
    .first()
    .click();
  await expect.poll(() => capture.arranged.map(({ action }) => action)).toEqual(['minimize', 'restore']);
  await expect(picture).toBeVisible();

  /* 那边自己收起了窗口：说明情况，一键还原。 */
  capture.sink.status('offscreen');
  await window.locator('[data-remote-window-restore]').click();
  await expect(picture).toBeVisible();
  assert.equal(capture.arranged.length, 3);

  /* 红色按钮只是不看了，不关那边的窗口。 */
  await window.locator('.tl .c').click();
  await expect(window).toHaveCount(0);
  await expect.poll(() => capture.closed).toBe(true);
  assert.ok(!capture.arranged.some(({ action }) => action === 'close'));
  assert.deepEqual(fixture.errors, []);
});

test('那边已经开着时配对：远程微信在面板后面打开，不抢面板的键盘；收起面板就交给它', async t => {
  const { page, window, panel, capture, errors } = await wechatFixture(t, { shared: true });
  const keyboard = window.locator('[data-remote-window-keyboard]');
  await expect(panel).toBeVisible();
  await expect(keyboard).not.toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(keyboard).toBeFocused();
  await page.keyboard.type('a');
  await expect.poll(() => capture.inputs.flatMap(({ text }) => text ?? [])).toEqual(['a']);
  assert.deepEqual(errors, []);
});

test('输入法跟着远程的输入光标；菜单可以伸到窗口外面，照样点得准', async t => {
  const fixture = await wechatFixture(t);
  const { page, window, capture, remote, box } = fixture;
  const keyboard = window.locator('[data-remote-window-keyboard]');
  await expect.poll(() => fixture.sizeOf(window)).toEqual([600, 400]);
  const [left, top] = await box(window);

  /* 还没有光标位置时放在点过的地方；有了就正好叠在光标上，候选框出现在那一行下面。 */
  await page.mouse.click(left + 200, top + 300);
  await expect.poll(async () => (await box(keyboard)).slice(0, 2)).toEqual([left + 200, top + 291]);
  capture.sink.shape('caret', { caret: [320, 350, 1, 17] });
  await expect.poll(async () => (await box(keyboard)).slice(0, 2)).toEqual([left + 320, top + 350]);
  assert.equal((await box(keyboard))[3], 17);
  assert.equal(await keyboard.evaluate(field => getComputedStyle(field).opacity), '0');

  /* 组字时就地显示拼音，底色照着画面；上屏后整段送出，拼音不留下。 */
  if (!WEBKIT) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'nihao', selectionStart: 5, selectionEnd: 5 });
    await expect(keyboard).toHaveValue('nihao');
    assert.deepEqual(
      await keyboard.evaluate(field => {
        const style = getComputedStyle(field);
        return [style.opacity, style.color, field.getBoundingClientRect().width > 20];
      }),
      ['1', 'rgb(17, 17, 17)', true]
    );
    capture.inputs.length = 0;
    await cdp.send('Input.insertText', { text: '你好' });
    await expect.poll(() => capture.inputs.map(({ text }) => text)).toEqual(['你好']);
    await expect(keyboard).toHaveValue('');
    assert.equal(await keyboard.evaluate(field => getComputedStyle(field).opacity), '0');
  }

  /* 右键菜单伸出窗口右边和下边：完整显示在最上层，窗口和画面都不动。 */
  const popup = page.locator('[data-remote-window-popup]');
  await expect(popup).toBeHidden();
  const menu = [520, 340, 160, 120, 12];
  await remote.paint([menu], ['yellow', 'aqua']);
  await expect(popup).toBeVisible();
  assert.deepEqual(await box(popup), [left + 520, top + 340, 160, 120]);
  assert.deepEqual(await fixture.sizeOf(window), [600, 400]);
  assert.deepEqual(await fixture.sizeOf(fixture.picture), [600, 400]);
  capture.inputs.length = 0;
  await page.mouse.click(left + 640, top + 430);
  await expect.poll(() => capture.inputs.filter(({ action }) => action === 'down').length).toBe(1);
  const pick = capture.inputs.find(({ action }) => action === 'down');
  assert.deepEqual([pick.x, pick.y], [1280, 860]);

  /* 贴着浏览器边缘放不下时往回挪，点到的仍是同一条命令。 */
  await page.mouse.move(left + 300, top + 10);
  await page.mouse.down();
  await page.mouse.move(1310, top + 10, { steps: 4 });
  await page.mouse.up();
  const [moved] = await fixture.settled(window);
  await expect.poll(async () => (await box(popup))[0]).toBe(1320 - 4 - 160);
  assert.ok(moved + 520 > 1320 - 4 - 160);
  capture.inputs.length = 0;
  await page.mouse.click(1320 - 4 - 160 + 120, top + 430);
  await expect.poll(() => capture.inputs.filter(({ action }) => action === 'down').length).toBe(1);
  const again = capture.inputs.find(({ action }) => action === 'down');
  assert.deepEqual([again.x, again.y], [1280, 860]);

  /* 命令执行后画面里没有菜单了，那一层随之收起；松开发生在收起之后也照样送到。 */
  await remote.paint();
  await expect(popup).toBeHidden();
  assert.equal(capture.inputs.filter(({ action }) => action === 'up').length, 1);
  assert.deepEqual(fixture.errors, []);
});

test('远程微信新开的窗口在桌面上也是一个新窗口：各自操作、各自关闭', async t => {
  const fixture = await wechatFixture(t);
  const { page, host, capture, windows, window, act, box, sizeOf } = fixture;
  await expect.poll(() => sizeOf(window)).toEqual([600, 400]);
  const [left, top] = await box(window);
  const child = { id: 32, app: WECHAT, appName: 'WeChat', title: `${TITLE}-2`, width: 420, height: 320, shown: true };
  host.list.unshift(child);
  capture.sink.shape('opened', { window: 32, x: 90, y: 60, width: 420, height: 320 });
  const second = await fixture.captured(1);
  assert.deepEqual(second.target, { window: 32, app: WECHAT, control: true });
  assert.equal(capture.closed, false);
  const remote = await act(second, { size: [420, 320], left: 'yellow', right: 'aqua' });
  await expect(windows).toHaveCount(2);
  const opened = windows.last();
  await expect(opened.locator('[data-remote-window-picture]')).toBeVisible();
  await expect.poll(() => box(opened)).toEqual([left + 90, top + 60, 420, 320]);
  await expect(opened.locator('.rw-toolbar')).toHaveCount(0);
  await expect(opened.locator('[data-remote-window-keyboard]')).toBeFocused();
  assert.deepEqual(await violations(page), []);

  /* 键盘和鼠标只到正在用的那一个；同一个窗口再报一次只是调到前面。 */
  await page.keyboard.type('a');
  await expect.poll(() => second.inputs.filter(({ type }) => type === 'text').length).toBe(1);
  assert.deepEqual(
    capture.inputs.filter(({ type }) => type === 'text'),
    []
  );
  await page.mouse.click(left + 40, top + 390);
  await expect(window.first().locator('[data-remote-window-keyboard]')).toBeFocused();
  capture.sink.shape('opened', { window: 32, x: 90, y: 60, width: 420, height: 320 });
  await expect(opened).toHaveClass(/front/u);
  await expect(windows).toHaveCount(2);
  assert.equal(host.captures.length, 2);

  /* 那边不肯马上关（在问要不要保存）就留着；肯关时，桌面上的窗口跟着消失，主窗口不受影响。 */
  second.refuses = true;
  await opened.locator('.tl .c').click();
  await expect.poll(() => second.arranged.at(-1)?.action).toBe('close');
  await page.waitForTimeout(300);
  await expect(windows).toHaveCount(2);
  host.list.shift();
  second.sink.ended('closed');
  await expect(windows).toHaveCount(1);
  assert.equal(capture.closed, false);
  assert.equal(remote.size[0], 420);

  /* 在那边直接关掉主窗口，桌面上的也关掉。 */
  host.list.length = 0;
  capture.sink.ended('closed');
  await expect(windows).toHaveCount(0);
  assert.deepEqual(fixture.errors, []);
});

test('顶栏可配对，显示延迟与多个获准应用，并缓存原生图标', async t => {
  const fixture = await desktopFixture(t, {
    apps: [
      { id: TEXTEDIT, name: 'TextEdit' },
      { id: WECHAT, name: 'WeChat' }
    ]
  });
  const { host, page, panel, share, window, gateway } = fixture;
  host.list.push({ id: 31, app: WECHAT, appName: 'WeChat', title: 'WeChat login', width: 600, height: 400 });
  const icon = await page.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]);
  host.icons = async () => ({ [WECHAT]: icon });
  assert.deepEqual(await share.enable({ apps: [TEXTEDIT, WECHAT] }), {});

  const toolbar = page.locator('#mb-status');
  await toolbar.getByRole('button', { name: 'Remote Gateway', exact: true }).press('Enter');
  /* 只用键盘选目标；列表开着时 Esc 只收起列表，不关面板。 */
  const target = panel.getByRole('combobox', { name: 'Remote target' });
  await expect(target).toBeFocused();
  await expect(target).toHaveText('Choose a target');
  await page.keyboard.press('Enter');
  await expect(panel.getByRole('option', { name: /^Studio Mac/u })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel.getByRole('listbox')).toBeHidden();
  await expect(target).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(target).toHaveText(`Studio Mac · ${gateway.url}`);
  await page.keyboard.press('Tab');
  await expect(panel.getByLabel('Pairing code')).toBeFocused();
  await panel.getByLabel('Pairing code').fill(gateway.issue());
  await panel.getByRole('button', { name: 'Connect', exact: true }).press('Enter');
  await expect(toolbar.getByRole('button', { name: 'Remote Gateway, connected' })).toBeVisible();
  await expect(panel.locator('[data-gateway-latency]')).toHaveAttribute('data-gateway-latency', /^\d+$/u);
  /* 连上的那台不再是可选的目标，剩下的一台直接选好。 */
  await expect(target).toHaveText('Terminal box · https://10.0.0.8:4500');
  assert.deepEqual(
    (await new AxeBuilder({ page }).include('app-gateway-panel').analyze()).violations.map(({ id }) => id),
    []
  );
  await expect(panel.getByRole('button', { name: 'TextEdit', exact: true })).toBeVisible();
  const wechat = panel.getByRole('button', { name: 'WeChat', exact: true });
  await expect(wechat.locator('img')).toHaveAttribute('src', `data:image/png;base64,${icon}`);
  assert.equal(
    await page.evaluate(key => localStorage.getItem(key), `gateway-app-icon:${gateway.url}:${WECHAT}`),
    icon
  );
  await wechat.press('Enter');
  assert.deepEqual((await fixture.capture(0)).target, { window: 31, app: WECHAT, control: false });
  await window.getByRole('button', { name: 'Stop Viewing' }).click();
  await expect(window.getByRole('button', { name: /^WeChat login/ })).toBeVisible();
  await expect(window.locator('[data-remote-window-row]')).toHaveCount(1);

  await toolbar.getByRole('button', { name: 'Remote Gateway, connected' }).press('Enter');
  share.disable();
  await expect(panel.getByRole('button', { name: 'WeChat', exact: true })).toHaveCount(0);
  await expect(panel.getByText('Add apps in Mica → Remote Window and turn it on.')).toBeVisible();
  assert.deepEqual(fixture.errors, []);
});

test('配对一次以后一直能连：重新打开桌面、Mica 重启都自动接上；在 Mica 换了配对码才要重新输入', async t => {
  const fixture = await desktopFixture(t, { pairingCode: CODE });
  const { page, launcher, panel, gateway, share, helpers } = fixture;
  await fixture.connect();
  await fixture.allow(true);
  const tile = launcher.getByRole('button', { name: 'TextEdit', exact: true });
  await expect(tile).toBeVisible();

  /* 刷新后不用再输配对码；打开过的应用窗口不恢复，应用列表恢复。 */
  await fixture.openApp();
  await fixture.capture(0);
  await page.reload();
  await expect(tile).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('app-remote-app-window')).toHaveCount(0);

  /* 第二个标签页不来抢；本人要在那边用，点「在这里继续」，原来的说明被接手。 */
  const other = await page.context().newPage();
  await other.goto(page.url());
  const second = createHelpers(other);
  await second.win('finder').waitFor({ timeout: 30_000 });
  await second.launch('Remote Window');
  const elsewhere = other.locator('app-remote-launcher');
  await expect(elsewhere).toContainText('Another tab of this desktop is connected');
  await expect(tile).toBeVisible();
  await elsewhere.locator('[data-remote-window-gateway]').click();
  await other.getByRole('button', { name: 'Continue Here', exact: true }).click();
  await expect(elsewhere.getByRole('button', { name: 'TextEdit', exact: true })).toBeVisible();
  await expect(launcher).toContainText('Another window or browser took over this gateway.');
  await other.close();
  await launcher.locator('[data-remote-window-gateway]').click();
  await panel.getByRole('button', { name: 'Continue Here', exact: true }).click();
  await expect(tile).toBeVisible();
  await page.keyboard.press('Escape');

  /* Mica 停了再启动（同一个配对码）：自己接上，应用要在 Mica 里重新开启。 */
  const { port } = new URL(gateway.url);
  await fixture.stop();
  await expect(launcher).toContainText('Gateway unavailable.');
  await helpers.win('remote-window').first().waitFor();
  const host = fakeScreenHost();
  const again = createScreenShare(host);
  const restarted = await startLoopback(new URL(page.url()).origin, {
    cwd: '.',
    env: {},
    screen: again,
    pairingCode: CODE,
    loopbackPort: Number(port)
  });
  t.after(() => restarted.close());
  restarted.issue();
  await expect(launcher.locator('[data-remote-window-off]')).toContainText('Remote windows are off', {
    timeout: 20_000
  });
  assert.equal(share.state().enabled, false);
  assert.deepEqual(await again.enable({ apps: [TEXTEDIT], control: true }), {});
  await expect(tile).toBeVisible();

  /* 换了配对码：旧码立即失效，也不再记着；用新码配对一次就好。 */
  restarted.replaceCode(`${CODE}-new`);
  await launcher.locator('[data-remote-window-gateway]').click();
  await expect(panel).toContainText('The pairing code is wrong, or it was changed in Mica.');
  await expect(panel.getByRole('combobox', { name: 'Remote target' })).toContainText('Studio Mac');
  await panel.getByLabel('Pairing code').fill(`${CODE}-new`);
  await panel.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Forget Pairing Code', exact: true })).toBeVisible();

  /* 忘记配对码：断开，之后刷新也不再自动连接。 */
  await panel.getByRole('button', { name: 'Forget Pairing Code', exact: true }).click();
  await expect(panel.getByLabel('Pairing code')).toBeVisible();
  /* 界面马上生效，写进本地库要几十毫秒；人刷新不了这么快，脚本会。 */
  await page.waitForTimeout(500);
  await page.reload();
  await expect(launcher.locator('[data-remote-window-empty]')).toBeVisible({ timeout: 30_000 });
  const kept = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  assert.ok(![kept, fixture.logs.join('\n'), page.url()].join('\n').includes(CODE));
  assert.deepEqual(fixture.errors, []);
});

test('点没有运行的应用就请那边打开；只看时说明不能打开；断线恢复后画面自己回来', async t => {
  const fixture = await desktopFixture(t, {
    pairingCode: CODE,
    installed: [{ id: WECHAT, name: 'WeChat' }]
  });
  const { page, host, share, window } = fixture;
  await fixture.connect();
  assert.deepEqual(await share.enable({ apps: [WECHAT, TEXTEDIT] }), {});
  await fixture.openApp('WeChat');
  const none = window.locator('[data-remote-window-none]');
  await expect(none).toContainText('This share is view only');
  assert.deepEqual(host.opened, []);
  assert.deepEqual(await violations(page), []);

  /* 改成可以操作：不用再点，直接请那边打开，窗口出来就显示。 */
  assert.deepEqual(await share.enable({ apps: [WECHAT, TEXTEDIT], control: true }), {});
  await expect(window.locator('[data-remote-window-launching]')).toContainText('Opening WeChat on Studio Mac');
  await expect.poll(() => host.opened).toEqual([WECHAT]);
  assert.deepEqual(await violations(page), []);
  host.list.push({ id: 31, app: WECHAT, appName: 'WeChat', title: TITLE, width: 600, height: 400 });
  const capture = await fixture.capture(0);
  assert.deepEqual(capture.target, { window: 31, app: WECHAT, control: true });

  /* 每个应用各开一个窗口；再点一次图标只是调到前面。 */
  await fixture.openApp('TextEdit');
  await expect(window).toHaveCount(2);
  await fixture.capture(1);
  await fixture.openApp('WeChat');
  await expect(window).toHaveCount(2);
  await expect(page.locator('.win.front app-remote-app-window')).toHaveCount(1);

  /* 连接断一下：两个窗口都自己接上，接着显示原来的窗口。 */
  await page.evaluate(() => window.sockets.findLast(({ url }) => url.endsWith('/chat')).close());
  await expect.poll(() => host.captures.length).toBe(4);
  assert.deepEqual(
    host.captures
      .slice(2)
      .map(({ target }) => target.window)
      .toSorted(),
    [11, 31]
  );

  /* 打不开时说明原因，可以再试。 */
  host.list.length = 0;
  for (const { sink } of [...host.captures]) sink.ended('quit');
  host.open = async () => {
    throw new Error('missing');
  };
  const quit = window.filter({ hasText: 'the app quit' });
  await expect(quit).toHaveCount(2);
  await quit.first().getByRole('button', { name: 'Open Again', exact: true }).click();
  await expect(window.locator('[data-remote-window-none]')).toContainText('It could not be opened');
  assert.deepEqual(fixture.errors, []);
});

test('登记时没有勾选远程窗口的目标，连上后指引去设置补加，加好就能用', async t => {
  const fixture = await desktopFixture(t, { capability: 'terminal' });
  const { page, launcher, helpers } = fixture;
  await fixture.connect();
  const missing = launcher.locator('[data-remote-window-add-access]');
  await expect(missing).toContainText('Add capabilities…');
  assert.deepEqual(await violations(page), []);
  await launcher.locator('[data-remote-window-settings]').click();
  const targets = helpers.win('settings').getByRole('listitem').filter({ hasText: 'Studio Mac' });
  await targets.getByRole('button', { name: /^Add capabilities for Studio Mac / }).click();
  await targets.getByRole('checkbox', { name: 'Remote windows', exact: true }).check();
  await targets.getByRole('checkbox', { name: /^I authorize/ }).check();
  await targets.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(targets.locator('.capability')).toHaveText(['Terminal', 'Remote windows']);
  await expect(missing).toHaveCount(0);
  assert.deepEqual(fixture.errors, []);
});
