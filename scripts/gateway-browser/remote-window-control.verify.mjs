import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect } from 'playwright/test';
import { startDesktopServer } from '../../apps/e2e/src/desktop-server.mjs';
import { createHelpers } from '../../apps/e2e/src/harness/helpers.mjs';
import { startLoopback } from '../../apps/gateway/src/core/loopback.mjs';
import { screenHost } from '../../apps/gateway/src/core/screen-host.mjs';
import { createScreenShare } from '../../apps/gateway/src/core/screen-share.mjs';
import {
  TEST_APP,
  buildHelper,
  buildTestWindow,
  connectDesktop,
  helperSources,
  testWindow
} from './remote-window-support.mjs';

/**
 * 远程窗口「可操作」的真机验收（ADESK-US-220 阶段 B，本机档）：真实采集程序、真实测试窗口、Chrome 与正式桌面构建，
 * 一分钟左右，不进 CI。只操作脚本自己打开的测试窗口；Chrome 不显示界面，不抢前台。
 * 要求运行它的终端已有 macOS「屏幕录制」和「辅助功能」授权；没有时可以用 MICA_SCREEN_PATH 指向已获授权的采集程序。
 * 用法：node scripts/gateway-browser/remote-window-control.verify.mjs [存放截图与结果的目录] [只跑名字符合这个正则的项]
 */
/** 点击位置允许的误差：画面按比例缩小显示时，浏览器的一个像素对应不止一个画面像素。 */
const TOLERANCE = 2;
/** 右键菜单第 n 项的中心相对右键位置的偏移（macOS 27 实测：上边距 6，每项 24）。 */
const menuItem = index => [40, 6 + 24 * (index + 0.5)];
const holdsDisplay = () =>
  /mica-screen.*PreventUserIdleDisplaySleep/u.test(execFileSync('pmset', ['-g', 'assertions'], { encoding: 'utf8' }));

async function main() {
  const output = resolve(process.argv[2] ?? join(tmpdir(), 'aiao-remote-window-control'));
  await mkdir(output, { recursive: true });
  const directory = await mkdtemp(join(tmpdir(), 'aiao-remote-window-'));
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => rm(directory, { recursive: true, force: true }));
  const [helper, testApp] = await Promise.all([
    process.env.MICA_SCREEN_PATH ?? helperSources().then(sources => buildHelper(directory, sources)),
    buildTestWindow(directory)
  ]);
  const host = screenHost(helper);
  /* 记下窗口何时不在画面上：测试期间有人切换桌面空间时，操作会照设计丢弃，不能算成产品的错。 */
  const states = [];
  const capture = host.capture;
  host.capture = (target, sink) =>
    capture(target, {
      ...sink,
      status(state) {
        states.push(state);
        sink.status(state);
      },
      blocked(reason) {
        if (reason) states.push(`blocked:${reason}`);
        sink.blocked(reason);
      }
    });
  const share = createScreenShare(host);
  if (!(await host.check())) throw new Error('没有「屏幕录制」授权');
  if (!(await host.checkInput())) throw new Error('没有「辅助功能」授权');
  const source = testWindow(testApp);
  cleanup.defer(() => source.close());
  await source.ready;
  let shape = await source.send('board');
  await delay(500);
  if ((await source.send('events')).front) throw new Error('测试窗口没有退到后台，测不出后台操作');
  const desktop = await startDesktopServer();
  cleanup.defer(() => desktop.close());
  const gateway = await startLoopback(desktop.origin, { cwd: '.', env: {}, screen: share });
  cleanup.defer(() => gateway.close());
  const browser = await chromium.launch({ channel: 'chrome' });
  cleanup.defer(() => browser.close());
  const context = await browser.newContext({
    locale: 'zh-CN',
    serviceWorkers: 'block',
    viewport: { width: 1280, height: 860 },
    deviceScaleFactor: 2
  });
  const page = await context.newPage();
  const helpers = createHelpers(page);
  await page.goto(`${desktop.origin}/?boot=0`);
  await helpers.win('finder').waitFor({ timeout: 30_000 });
  const { tile, window: windows } = await connectDesktop(page, helpers, gateway);
  const window = windows.first();

  const popup = page.locator('[data-remote-window-popup]:popover-open');
  const picture = window.locator('[data-remote-window-picture]');
  const phase = window.locator('[data-remote-window-phase]');
  const keyboard = window.locator('[data-remote-window-keyboard]');
  const size = () => picture.evaluate(canvas => [canvas.width, canvas.height]);
  const result = {
    chrome: browser.version(),
    scale: shape.scale,
    dpr: await page.evaluate(() => devicePixelRatio),
    checks: {}
  };
  cleanup.defer(async () => {
    await writeFile(join(output, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
    console.log(JSON.stringify(result, null, 2));
  });
  /** 逐项记录，一项失败不影响后面的；第一次失败时留下当时的页面。 */
  const check = async (name, run) => {
    if (!new RegExp(process.argv[3] ?? '', 'u').test(name)) return;
    states.length = 0;
    try {
      result.checks[name] = (await run()) ?? true;
    } catch (error) {
      result.checks[name] = `失败：${error.message.split('\n').slice(0, 16).join(' ')}`;
      if (!result.failed) await page.screenshot({ path: join(output, 'failed.png') });
      result.failed = true;
      if (states.length) result.checks[name] += `（期间窗口状态：${states.join('、')}）`;
    }
  };

  const open = async control => {
    const { error } = await share.enable({ apps: [TEST_APP], control });
    if (error) throw new Error(`开启失败：${error}`);
    /* 第一次从应用图标打开；之后窗口还在，重新开启就自己接上。 */
    if (!(await windows.count())) await tile.press('Enter');
    await expect(phase).toHaveText('实时');
    await expect.poll(size).toEqual([shape.width, shape.height]);
  };
  /** 等操作送达，再取走测试窗口收到的全部操作。 */
  const taken = async (ms = 250) => {
    await delay(ms);
    return source.send('events');
  };
  const named = ({ events }, ...names) => events.filter(([name]) => names.includes(name));
  /** 元素在页面上的位置和大小（CSS 像素）。 */
  const box = locator =>
    locator.evaluate(element => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return [left, top, width, height];
    });
  /** 窗口里的一点（点，从窗口左上角算）在页面上的位置；画面正好铺满时，一点就是一个 CSS 像素。 */
  const place = async (x, y, canvas = picture) => {
    const [left, top, width] = await box(canvas);
    const zoom = width / ((await canvas.evaluate(element => element.width)) / shape.scale);
    return [left + x * zoom, top + y * zoom];
  };
  const points = () => [shape.width / shape.scale, shape.height / shape.scale];
  const key = async (...keys) => {
    for (const name of keys) await page.keyboard.press(name);
  };

  /* AC#14：只看时，点击和按键不产生任何操作。 */
  await open(false);
  await check('AC14 只看时没有任何操作', async () => {
    await page.mouse.click(...(await place(200, 100)));
    await page.keyboard.type('abc');
    assert.deepEqual((await taken()).events, []);
  });
  share.disable();
  await open(true);

  /* AC#15：四角和中心的位置，改变窗口尺寸后再来一遍；画面放不下时按比例缩小，仍要点得准。 */
  const positions = async () => {
    const [width, height] = points();
    const bottom = Math.floor((height - 32) / 2) + 32;
    let worst = 0;
    for (const [x, y] of [
      [6, 40],
      [width - 6, 40],
      [6, bottom - 8],
      [width - 6, bottom - 8],
      [width / 2, bottom / 2 + 16]
    ]) {
      await page.mouse.click(...(await place(x, y)));
      const [down, up] = named(await taken(), 'down', 'up');
      assert.ok(down && up, `(${x}, ${y}) 没有收到点击`);
      worst = Math.max(worst, ...[down, up].flatMap(([, left, top]) => [Math.abs(left - x), Math.abs(top - y)]));
    }
    assert.ok(worst <= TOLERANCE, `偏差 ${worst}`);
    const shown = await picture.evaluate(canvas => canvas.getBoundingClientRect().width / canvas.width);
    return { points: [width, height], shown: Number(shown.toFixed(3)), worst: Number(worst.toFixed(2)) };
  };
  await check('AC15 四角与中心', positions);
  shape = await source.send('resize 1180 760');
  await expect.poll(size).toEqual([shape.width, shape.height]);
  await check('AC15 放大窗口后四角与中心', positions);
  shape = await source.send('resize 701 533');
  await expect.poll(size).toEqual([shape.width, shape.height]);
  await delay(600);
  await check('AC15 双击、拖动与滚动', async () => {
    await page.mouse.dblclick(...(await place(200, 100)));
    assert.deepEqual(
      named(await taken(), 'down').map(row => row[3]),
      [1, 2]
    );
    await page.mouse.move(...(await place(100, 80)));
    await page.mouse.down();
    await page.mouse.move(...(await place(300, 160)), { steps: 5 });
    await page.mouse.up();
    const drag = named(await taken(), 'down', 'drag', 'up');
    assert.deepEqual([drag[0][0], drag.at(-2)[0], drag.at(-1)[0]], ['down', 'drag', 'up']);
    assert.ok(Math.abs(drag.at(-1)[1] - 300) <= TOLERANCE && Math.abs(drag.at(-1)[2] - 160) <= TOLERANCE);
    /* 模拟高倍屏时，Chrome 把自动化的滚轮量除以倍数再交给网页。 */
    await page.mouse.wheel(0, 90 * result.dpr);
    assert.equal(
      named(await taken(), 'scroll').reduce((sum, [, , y]) => sum + y, 0),
      -90
    );
  });

  /* AC#16：文字、组好的中文、快捷键；退出按键捕获后不再送出，也没有键保持按下。 */
  await check('AC16 文字与快捷键', async () => {
    await page.mouse.click(...(await place(40, points()[1] - 30)));
    await page.keyboard.type('Hello ');
    await page.keyboard.insertText('你好，世界');
    assert.equal((await taken()).text, 'Hello 你好，世界');
    await key('Meta+a');
    await page.keyboard.type('x');
    assert.equal((await taken()).text, 'x');
    await key('Meta+z');
    assert.equal((await taken()).text, 'Hello 你好，世界');
  });
  await check('AC16 拖动途中退出，全部松开并还原', async () => {
    await page.mouse.move(...(await place(100, 80)));
    await page.mouse.down();
    await page.keyboard.down('ArrowDown');
    assert.equal((await taken()).active, true);
    await key('Shift+Escape');
    await page.mouse.up();
    await page.keyboard.up('ArrowDown');
    await page.keyboard.type('zzz');
    const after = await taken(500);
    assert.deepEqual(
      after.events.map(([name]) => name),
      ['up', 'keyup']
    );
    assert.equal(after.active, false);
    await expect(window).toBeFocused();
  });

  /* AC#22：没有工具栏，窗口按钮盖在远程窗口自己的上面；拖动、填满桌面时远程窗口跟着变，也不会比它的最小尺寸更小。 */
  const same = async (want, tolerance = 1) => {
    let seen;
    await expect
      .poll(
        async () => {
          const [, , width, height] = await box(window);
          const { size: remote } = await source.send('events');
          const shown = (await size()).map(value => value / shape.scale);
          seen = { window: [width, height], remote, shown };
          const near = (a, b) => a.every((value, index) => Math.abs(value - b[index]) <= tolerance);
          return near(remote, seen.window) && near(shown, remote) && (!want || near(remote, want));
        },
        { intervals: [30] }
      )
      .toBe(true)
      .catch(() => assert.fail(JSON.stringify(seen)));
    return seen.remote;
  };
  const drag = async ([x, y], [dx, dy], steps) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps });
    await page.mouse.up();
  };
  /** 右下角的缩放把手；再靠外就在圆角以外，点到的是后面的东西。 */
  const grip = ([left, top, width, height]) => [left + width - 9, top + height - 9];
  await check('AC22 没有工具栏，窗口按钮对齐', async () => {
    await expect(window.locator('.rw-toolbar')).toHaveCount(0);
    const [left, top] = await box(window);
    await window.screenshot({ path: join(output, 'window.png') });
    return Promise.all(
      ['.c', '.m', '.f'].map(async name => {
        const [x, y, width, height] = await box(window.locator(`.tl ${name}`));
        return [x + width / 2 - left, y + height / 2 - top].map(value => Number(value.toFixed(1)));
      })
    );
  });
  await check('AC22 拖右下角，远程窗口跟着变', async () => {
    await source.send('min 400 300');
    const handle = grip(await box(window));
    const started = performance.now();
    await drag(handle, [120, 60], 30);
    const dragged = performance.now() - started;
    const remote = await same([821, 593]);
    return { remote, dragMs: Math.round(dragged), settledMs: Math.round(performance.now() - started - dragged) };
  });
  await check('AC22 缩到远程窗口的最小尺寸为止', async () => {
    await drag(grip(await box(window)), [-600, -400], 30);
    return same([400, 300]);
  });
  await check('AC22 双击标题栏填满桌面，再点绿色按钮还原', async () => {
    const [left, top] = await box(window);
    await page.mouse.dblclick(left + 200, top + 8);
    await expect.poll(async () => (await box(window))[2]).toBe(1280);
    const zoomed = await same();
    await window.screenshot({ path: join(output, 'zoomed.png') });
    await window.locator('.tl .f').click();
    return { zoomed, restored: await same([400, 300]) };
  });
  await check('AC22 远程窗口自己变大小，桌面窗口跟过去', async () => {
    shape = await source.send('resize 701 533');
    return same([701, 533]);
  });
  await check('AC22 一起最小化，一起还原', async () => {
    await window.locator('.tl .m').click();
    await expect.poll(async () => (await source.send('events')).minimized).toBe(true);
    await page
      .locator('#dock')
      .getByRole('button', { name: /远程窗口/u })
      .first()
      .click();
    const started = performance.now();
    await expect.poll(async () => (await source.send('events')).minimized).toBe(false);
    await expect(phase).toHaveText('实时');
    const ms = Math.round(performance.now() - started);
    assert.equal((await source.send('events')).front, false, '还原后测试窗口留在了最前面');
    await same([701, 533]);
    return { ms };
  });
  await check('AC22 拖标题栏只移动桌面窗口', async () => {
    const [left, top] = await box(window);
    await taken();
    await drag([left + 300, top + 10], [-30, 24], 6);
    await delay(500);
    const [x, y] = await box(window);
    assert.ok(Math.abs(x - left) >= 30 && y - top >= 24, `${x - left},${y - top}`);
    assert.deepEqual(named(await taken(), 'down', 'up', 'drag'), []);
  });

  /* AC#23：接收键盘的输入框正好叠在远程的输入光标上，打字、换行时跟着走。 */
  await check('AC23 输入法对齐远程的输入光标', async () => {
    await page.mouse.click(...(await place(40, points()[1] - 30)));
    const off = [];
    for (const text of ['', ' and more', '\n第二行']) {
      if (text) await page.keyboard.insertText(text);
      await delay(1500);
      const [left, top] = await box(window);
      const [x, y, , height] = await box(keyboard);
      const { caret } = await source.send('events');
      off.push([x - left - caret[0], y - top - caret[1], height - caret[3]].map(value => Number(value.toFixed(1))));
    }
    assert.ok(
      off.flat().every(value => Math.abs(value) <= 3),
      JSON.stringify(off)
    );
    return off;
  });

  /* AC#20：右键菜单和弹出列表完整出现在画面里，用鼠标和方向键都能选中。 */
  await check('AC20 右键菜单', async () => {
    const [x, y] = [points()[0] - 60, 90];
    await page.mouse.click(...(await place(x, y)), { button: 'right' });
    /* 菜单伸到窗口右边以外，照样完整显示；窗口和画面都不动。 */
    await expect(popup).toBeVisible();
    await delay(300);
    const [left, , width] = await box(popup);
    const [frame, , extent] = await box(window);
    assert.ok(left + width > frame + extent, `菜单右边 ${left + width}，窗口右边 ${frame + extent}`);
    await page.screenshot({ path: join(output, 'menu.png') });
    assert.deepEqual(await size(), [shape.width, shape.height]);
    const [dx, dy] = menuItem(1);
    await page.mouse.move(...(await place(x + dx, y + dy)));
    await page.mouse.click(...(await place(x + dx, y + dy)));
    assert.deepEqual(named(await taken(600), 'pick'), [['pick', 'Item 1']]);
    await expect(popup).toHaveCount(0);
    await page.mouse.click(...(await place(200, 90)), { button: 'right' });
    await delay(500);
    await key('ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter');
    assert.deepEqual(named(await taken(600), 'pick'), [['pick', 'Item 2']]);
  });
  await check('AC20 弹出列表', async () => {
    const [width, height] = points();
    const [x, y] = [width / 2 + 60, height - Math.round((height - 32) / 2) + 45];
    await page.mouse.click(...(await place(x, y)));
    await expect(popup).toBeVisible();
    await delay(300);
    await page.screenshot({ path: join(output, 'list.png') });
    await key('ArrowDown', 'Enter');
    assert.deepEqual(named(await taken(600), 'choose'), [['choose', 'Two']]);
    await page.mouse.click(...(await place(200, 100)));
    assert.equal(named(await taken(), 'down').length, 1);
  });

  /* AC#24：双击开出来的新窗口，在桌面上也是一个新窗口；各自操作，关掉它就是关掉那边的。 */
  await check('AC24 双击新开的窗口', async () => {
    await source.send('spawn');
    const [left, top] = await box(window);
    await page.mouse.dblclick(...(await place(200, 100)));
    const started = performance.now();
    await expect(windows).toHaveCount(2);
    const child = windows.last();
    const shown = child.locator('[data-remote-window-picture]');
    await expect(shown).toBeVisible();
    const ms = Math.round(performance.now() - started);
    await expect.poll(async () => (await box(child)).slice(2)).toEqual([420, 292]);
    const [x, y] = await box(child);
    await page.screenshot({ path: join(output, 'child.png') });
    await taken();
    await page.mouse.click(...(await place(150, 120, shown)));
    await page.keyboard.press('ArrowUp');
    const mine = await taken();
    assert.deepEqual(
      mine.events.map(([name]) => name),
      ['child-down', 'child-up', 'child-key', 'child-keyup']
    );
    assert.ok(Math.abs(mine.events[0][1] - 150) <= TOLERANCE && Math.abs(mine.events[0][2] - 120) <= TOLERANCE);
    await child.locator('.tl .c').click();
    await expect(windows).toHaveCount(1);
    assert.equal((await source.send('events')).child, false);
    await expect(phase).toHaveText('实时');
    return { ms, offset: [x - left, y - top].map(Math.round) };
  });

  /* AC#17：别的应用盖在上面时，输入仍只到目标窗口；目标不在屏幕上时丢弃并说明。 */
  await check('AC17 被其他应用挡住', async () => {
    const cover = testWindow(testApp);
    try {
      await cover.ready;
      await cover.send('board');
      await cover.send('resize 900 700');
      await cover.send('restore');
      await page.mouse.click(...(await place(200, 100)));
      await page.keyboard.press('ArrowUp');
      const mine = await taken();
      assert.deepEqual(
        mine.events.map(([name]) => name),
        ['down', 'up', 'key', 'keyup']
      );
      assert.deepEqual((await cover.send('events')).events, []);
      assert.equal(mine.front, false, '测试窗口不该变成系统的前台应用');
    } finally {
      cover.close();
    }
  });
  await check('AC17 不在屏幕上时丢弃并说明', async () => {
    await keyboard.focus();
    await source.send('minimize');
    await expect(phase).toContainText('窗口已最小化或不在屏幕上');
    await key('ArrowUp');
    await source.send('restore');
    await expect(phase).toHaveText('实时');
    assert.deepEqual(named(await taken(), 'key'), []);
    await key('ArrowUp');
    assert.equal(named(await taken(), 'key').length, 1);
  });

  /* AC#18：拖动途中断线，被控端自己松开；重连后不补发，要重新核对授权。 */
  await check('AC18 断线后松开且不补发', async () => {
    await page.mouse.move(...(await place(100, 80)));
    await page.mouse.down();
    await taken();
    share.disable();
    await expect(phase).toContainText('已停止查看');
    await page.keyboard.type('late');
    await page.mouse.up();
    const after = await taken(600);
    assert.deepEqual(
      after.events.map(([name]) => name),
      ['up']
    );
    assert.equal(after.active, false);
    await open(true);
    assert.deepEqual((await taken(500)).events, []);
  });

  /* AC#21 的一部分：只在有人查看时阻止空闲熄屏。 */
  await check('AC21 查看期间阻止空闲熄屏，停止后放开', async () => {
    assert.equal(holdsDisplay(), true);
    await window.locator('.tl .c').click();
    await expect.poll(holdsDisplay, { timeout: 5000 }).toBe(false);
    assert.equal((await source.send('events')).visible, true, '红色按钮不该关掉远程窗口');
  });
  process.exitCode = result.failed ? 1 : 0;
}

await main();
