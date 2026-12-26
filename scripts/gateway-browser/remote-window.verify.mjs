import { execFileSync, spawn } from 'node:child_process';
import { glob, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect } from 'playwright/test';
import sharp from 'sharp';
import { startDesktopServer } from '../../apps/e2e/src/desktop-server.mjs';
import { createHelpers } from '../../apps/e2e/src/harness/helpers.mjs';
import { filesIndex, filesRoots } from '../../apps/gateway/src/core/files-index.mjs';
import { startLoopback } from '../../apps/gateway/src/core/loopback.mjs';
import { screenHost } from '../../apps/gateway/src/core/screen-host.mjs';
import { createScreenShare } from '../../apps/gateway/src/core/screen-share.mjs';
import { p95 } from './lan-support.mjs';

/**
 * 远程窗口的真机验收（ADESK-US-220 阶段 A）：真实采集程序、真实测试窗口、本机 Chrome 与正式桌面构建，约一分钟。
 * 要求运行它的终端已有 macOS「屏幕录制」授权，不进 CI。画面里只有脚本自己打开的测试窗口。
 * 用法：node scripts/gateway-browser/remote-window.verify.mjs [存放截图与结果的目录]
 */
const NATIVE = resolve(import.meta.dirname, '../../apps/gateway/native');
const APP = 'io.aiao.screen-test';
const TITLE = 'AIAO-SCREEN-TEST-TITLE';
const BUDGET_MS = 100;
const GROUPS = 12;
const SLOW_MS = 30_000;

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${APP}</string>
<key>CFBundleName</key><string>AiaoScreenTest</string>
<key>CFBundleExecutable</key><string>TestWindow</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
`;

/** 编译采集程序与测试窗口到临时目录；测试窗口要有自己的 bundle id 才会出现在应用列表里。 */
async function build(directory) {
  const helper = join(directory, 'mica-screen');
  const contents = join(directory, 'TestWindow.app/Contents');
  await mkdir(join(contents, 'MacOS'), { recursive: true });
  await writeFile(join(contents, 'Info.plist'), PLIST);
  const window = join(contents, 'MacOS/TestWindow');
  const swiftc = (...args) => execFileSync('xcrun', ['swiftc', '-O', '-swift-version', '5', ...args]);
  swiftc(...(await Array.fromAsync(glob(join(NATIVE, 'screen/*.swift')))).sort(), '-o', helper);
  swiftc(join(NATIVE, 'screen/verify/TestWindow.swift'), '-o', window);
  execFileSync('codesign', ['--force', '--sign', '-', join(directory, 'TestWindow.app')], { stdio: 'ignore' });
  return { helper, window };
}

function testWindow(path) {
  const child = spawn(path, { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value);
  return {
    ready: next(),
    async send(command) {
      child.stdin.write(`${command}\n`);
      return command === 'quit' ? undefined : next();
    },
    close: () => child.kill()
  };
}

/** 在页面里旁听画面连接：记下每帧的取得时刻、画完（发出确认）与下一次绘制的时刻，不改产品代码。 */
function instrument() {
  const frames = new Map();
  const log = (window.screenLog = { drawn: [], received: 0, open: 0, closed: 0, last: 0 });
  const Native = window.WebSocket;
  window.WebSocket = class extends Native {
    constructor(url, ...rest) {
      super(url, ...rest);
      if (!String(url).endsWith('/screen')) return;
      log.open += 1;
      this.addEventListener('close', () => (log.closed += 1));
      this.addEventListener('message', ({ data }) => {
        if (!(data instanceof ArrayBuffer)) return;
        const view = new DataView(data);
        log.received += 1;
        log.first ||= Date.now();
        log.last = Date.now();
        frames.set(view.getUint32(4, true), view.getFloat64(8, true));
      });
    }
    send(data) {
      super.send(data);
      const message = JSON.parse(data);
      if (message.kind !== 'screen_ack') return;
      const row = { capturedAt: frames.get(message.sequence), drawnAt: Date.now(), paintedAt: 0 };
      frames.delete(message.sequence);
      log.drawn.push(row);
      requestAnimationFrame(() => setTimeout(() => (row.paintedAt = Date.now())));
    }
  };
}

const stats = values => {
  const sorted = values.toSorted((a, b) => a - b);
  return { count: values.length, median: Math.round(sorted[sorted.length >> 1]), max: Math.round(sorted.at(-1)) };
};

/** 静止画面补清晰度时会重发同一时刻的画面，只计每个时刻的第一次。 */
const firstDraws = rows =>
  rows.filter((row, index) => row.paintedAt && (index === 0 || rows[index - 1].capturedAt !== row.capturedAt));

async function main() {
  const output = resolve(process.argv[2] ?? join(tmpdir(), 'aiao-remote-window'));
  await mkdir(output, { recursive: true });
  const directory = await mkdtemp(join(tmpdir(), 'aiao-remote-window-'));
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => rm(directory, { recursive: true, force: true }));
  const paths = await build(directory);
  const host = screenHost(paths.helper);
  const share = createScreenShare(host);
  if (!(await host.check())) throw new Error('运行脚本的终端没有「屏幕录制」授权');
  const source = testWindow(paths.window);
  cleanup.defer(() => source.close());
  const initial = await source.ready;
  const folder = await mkdtemp(join(tmpdir(), 'aiao-remote-window-files-'));
  cleanup.defer(() => rm(folder, { recursive: true, force: true }));
  const files = await filesIndex(await filesRoots([folder]), { debounceMs: 100, pollMs: 1_000 });
  cleanup.defer(() => files.close());
  const desktop = await startDesktopServer();
  cleanup.defer(() => desktop.close());
  const gateway = await startLoopback(desktop.origin, { cwd: '.', env: {}, files, screen: share });
  cleanup.defer(() => gateway.close());
  const browser = await chromium.launch({ channel: 'chrome', headless: false });
  cleanup.defer(() => browser.close());
  const context = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block', viewport: null });
  const page = await context.newPage();
  await page.addInitScript(instrument);
  const { win, launch } = createHelpers(page);
  await page.goto(`${desktop.origin}/?boot=0`);
  await win('finder').waitFor({ timeout: 30_000 });

  /* 登记一个同时有文件与远程窗口能力的目标，先连「远程文件」，远程窗口沿用同一配对。 */
  await launch('系统设置');
  await win('settings').locator('[data-sec="remote-targets"]').click();
  const pane = win('settings').getByRole('region', { name: '远程目标' });
  await pane.getByRole('button', { name: '添加目标', exact: true }).click();
  await pane.getByLabel('目标名称').fill('Studio Mac');
  await pane.getByLabel('操作系统').fill('macOS');
  await pane.getByLabel('网关地址').fill(gateway.url);
  for (const name of ['文件管理', '远程窗口']) await pane.getByRole('checkbox', { name, exact: true }).check();
  await pane.getByLabel('我授权此目标和所选能力').check();
  await pane.getByRole('button', { name: '登记目标' }).click();
  await win('settings').locator('.tl .c').click();
  const connect = async (name, id, code) => {
    await launch(name);
    const window = win(id);
    await window
      .getByRole('combobox', { name: '目标', exact: true })
      .selectOption({ label: `Studio Mac · ${gateway.url}` });
    if (code) await window.getByLabel('配对码').fill(code);
    await window.getByRole('button', { name: '连接', exact: true }).click();
    return window;
  };
  const remoteFiles = await connect('远程文件', 'remote-files', gateway.issue());
  await expect(remoteFiles.locator('[data-remote-files-status]')).toContainText('已连接');
  await remoteFiles.getByRole('treeitem').first().press('ArrowRight');
  const window = await connect('远程窗口', 'remote-window');
  const off = window.locator('[data-remote-window-off]');
  await expect(off).toContainText('没有开启远程窗口');
  const enabled = await share.enable({ hours: 1, apps: [APP] });
  if (enabled.error) throw new Error(`开启失败：${enabled.error}`);
  const phase = window.locator('[data-remote-window-phase]');
  const picture = window.locator('[data-remote-window-picture]');
  const row = window.locator('[data-remote-window-row]');
  const size = () => picture.evaluate(canvas => [canvas.width, canvas.height]);
  const log = () => page.evaluate(() => window.screenLog);
  const listed = () => expect(window.locator('.rw-windows')).toHaveAttribute('aria-busy', 'false');
  /** 每 20 ms 查一次，计时不受断言自带的退避间隔影响。 */
  const shows = text => expect.poll(() => phase.textContent(), { intervals: [20], timeout: 10_000 }).toContain(text);
  const live = () => expect.poll(() => picture.isVisible(), { intervals: [20], timeout: 10_000 }).toBe(true);
  const timed = async run => {
    const from = performance.now();
    await run();
    return Math.round(performance.now() - from);
  };
  const result = { chrome: browser.version(), scale: initial.scale, dpr: await page.evaluate(() => devicePixelRatio) };
  /* 中途失败也留下已经测到的数字。 */
  cleanup.defer(async () => {
    await writeFile(join(output, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
    console.log(JSON.stringify(result, null, 2));
  });

  await expect(row).toHaveCount(1);
  await expect(row).toContainText(TITLE);
  /* Chrome 窗口后打开，会盖住测试窗口；被完全盖住的窗口系统不再重绘。 */
  await source.send('restore');
  await source.send('scroll');
  const clicked = Date.now();
  await row.click();
  try {
    await expect(picture).toBeVisible({ timeout: 20_000 });
  } finally {
    /* 从点击到收到第一帧、到画完第一帧：前者是被控端，后者还含浏览器建解码器的时间。 */
    const { first, received, drawn } = await log();
    result.open = { receivedMs: first - clicked, drawnMs: drawn[0]?.drawnAt - clicked, received, drawn: drawn.length };
  }
  await expect(phase).toHaveText('实时');
  await expect.poll(size).toEqual([initial.width, initial.height]);

  /* AC#10：从画面打开起连续滚动，取得画面到画完；连续 30 帧一组，不剔除离群值。测量期间不访问页面，免得干扰。 */
  await delay((GROUPS + 1) * 30 * 25);
  const all = firstDraws((await log()).drawn);
  /* 刚打开的 30 帧含编码器、解码器和界面第一次显示画面的时间，单独列出，不并进稳定阶段。 */
  const openingP95 = Math.round(p95(all.slice(0, 30).map(item => item.paintedAt - item.capturedAt)));
  const draws = all.slice(30, 30 + GROUPS * 30);
  const groupsOf = key =>
    Array.from({ length: GROUPS }, (_, group) =>
      Math.round(p95(draws.slice(group * 30, group * 30 + 30).map(item => item[key] - item.capturedAt)))
    );
  result.latency = {
    openingP95,
    drawn: stats(draws.map(item => item.drawnAt - item.capturedAt)),
    drawnP95: groupsOf('drawnAt'),
    painted: stats(draws.map(item => item.paintedAt - item.capturedAt)),
    paintedP95: groupsOf('paintedAt'),
    fps: Math.round((draws.length * 1000) / (draws.at(-1).capturedAt - draws[0].capturedAt))
  };

  /* AC#5：改变尺寸（含奇数），画布跟着变成新的实际像素。 */
  result.resizeMs = [];
  for (const [width, height] of [
    [903, 641],
    [556, 434],
    [701, 533]
  ]) {
    const next = await source.send(`resize ${width} ${height}`);
    result.resizeMs.push(await timed(() => expect.poll(size, { intervals: [20] }).toEqual([next.width, next.height])));
  }

  /* AC#6：静止一秒后，画布与系统截图比较；两张图都留档。 */
  await source.send('still');
  await delay(1_000);
  const canvasPath = join(output, 'canvas.png');
  const nativePath = join(output, 'native.png');
  const png = await picture.evaluate(canvas => canvas.toDataURL('image/png'));
  await writeFile(canvasPath, Buffer.from(png.split(',')[1], 'base64'));
  execFileSync('screencapture', ['-x', '-o', `-l${initial.window}`, nativePath]);
  await picture.screenshot({ path: join(output, 'browser.png') });
  const grey = path =>
    sharp(path).flatten({ background: 'black' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const [canvas, native] = await Promise.all([grey(canvasPath), grey(nativePath)]);
  const difference = canvas.data.map((value, index) => Math.abs(value - native.data[index]));
  result.still = {
    canvas: [canvas.info.width, canvas.info.height],
    native: [native.info.width, native.info.height],
    meanDifference: Number((difference.reduce((sum, value) => sum + value, 0) / difference.length).toFixed(2)),
    over32: Number(((difference.filter(value => value > 32).length / difference.length) * 100).toFixed(3))
  };

  /* AC#8：主线程连续 30 秒每秒卡住 0.9 秒；恢复后看多久追上，期间文件能力照常。 */
  await source.send('scroll');
  await delay(500);
  const slowFrom = await log();
  await page.evaluate(() => {
    window.slow = setInterval(() => {
      const until = performance.now() + 900;
      while (performance.now() < until);
    }, 1_000);
  });
  await delay(SLOW_MS);
  await writeFile(join(folder, 'while-slow.txt'), 'slow');
  const slowTo = await log();
  const resumedAt = await page.evaluate(() => {
    clearInterval(window.slow);
    return Date.now();
  });
  await delay(1_500);
  const recovered = await log();
  const caught = recovered.drawn.find(item => item.drawnAt >= resumedAt && item.drawnAt - item.capturedAt <= BUDGET_MS);
  result.slow = {
    drawn: slowTo.drawn.length - slowFrom.drawn.length,
    staleness: stats(slowTo.drawn.slice(slowFrom.drawn.length).map(item => item.drawnAt - item.capturedAt)),
    caughtUpMs: caught ? caught.drawnAt - resumedAt : null,
    connections: [recovered.open, recovered.closed]
  };
  /* 后台窗口对读屏隐藏，不能按角色找。 */
  await expect(remoteFiles.locator('[data-remote-files-row="r0/while-slow.txt"]')).toBeAttached();
  result.slow.filesAlive = true;

  /* AC#7：最小化、恢复、关闭、退出。 */
  await source.send('minimize');
  result.minimizedMs = await timed(() => shows('窗口已最小化或不在屏幕上'));
  await expect(picture).toBeHidden();
  await source.send('restore');
  result.restoredMs = await timed(live);
  await source.send('close');
  result.closedMs = await timed(() => shows('已停止查看：窗口已关闭'));
  await expect(picture).toBeHidden();
  await source.send('open');
  await window.getByRole('button', { name: '返回窗口列表' }).click();
  await listed();
  await row.click();
  await live();

  /* AC#3：被控端停止后一秒内断开，之后没有新画面。 */
  await source.send('scroll');
  await delay(300);
  share.disable();
  result.stoppedMs = await timed(() => shows('已停止查看：已在目标上停止'));
  const { received } = await log();
  await delay(1_000);
  result.framesAfterStop = (await log()).received - received;

  await share.enable({ hours: 1, apps: [APP] });
  await window.getByRole('button', { name: '返回窗口列表' }).click();
  await listed();
  await row.click();
  await live();
  await source.send('quit');
  result.quitMs = await timed(() => shows('已停止查看：应用已退出'));

  result.passed =
    [...result.latency.drawnP95, ...result.latency.paintedP95].every(value => value <= BUDGET_MS) &&
    result.still.canvas.join() === result.still.native.join() &&
    result.slow.caughtUpMs !== null &&
    result.slow.caughtUpMs <= 1_000 &&
    result.framesAfterStop === 0 &&
    [result.minimizedMs, result.closedMs, result.stoppedMs, result.quitMs].every(value => value <= 1_000);
  process.exitCode = result.passed ? 0 : 1;
}

await main();
