import { execFile, spawn } from 'node:child_process';
import { glob, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const NATIVE = resolve(import.meta.dirname, '../../apps/gateway/native');
/** 测试窗口的应用标识与窗口标题。 */
export const TEST_APP = 'io.aiao.screen-test';
export const TEST_TITLE = 'AIAO-SCREEN-TEST-TITLE';

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${TEST_APP}</string>
<key>CFBundleName</key><string>AiaoScreenTest</string>
<key>CFBundleExecutable</key><string>TestWindow</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
`;

const run = promisify(execFile);
const swiftc = (...args) => run('xcrun', ['swiftc', '-O', '-swift-version', '5', ...args]);

/** 采集程序的源文件，不含只用于验收的部分。 */
export const helperSources = async () =>
  (await Array.fromAsync(glob('screen/*.swift', { cwd: NATIVE }))).sort().map(file => join(NATIVE, file));

/** 编译一份采集程序，返回可执行文件的路径。 */
export async function buildHelper(directory, sources) {
  const helper = join(directory, 'mica-screen');
  await swiftc(...sources, '-o', helper);
  return helper;
}

/** 编译测试窗口；要有自己的 bundle id 才会出现在应用列表里。 */
export async function buildTestWindow(directory) {
  const contents = join(directory, 'TestWindow.app/Contents');
  await mkdir(join(contents, 'MacOS'), { recursive: true });
  await writeFile(join(contents, 'Info.plist'), PLIST);
  const window = join(contents, 'MacOS/TestWindow');
  await swiftc(join(NATIVE, 'screen/verify/TestWindow.swift'), '-o', window);
  await run('codesign', ['--force', '--sign', '-', join(directory, 'TestWindow.app')]);
  return window;
}

/** 在页面里解码采集程序送出的码流，返回送出前 `counts` 帧时各自的亮度平面（0～255），尺寸为编码尺寸。 */
export async function decodeLuma(page, frames, counts) {
  /* WebCodecs 只在安全来源里可用。 */
  await page.route('https://decode.test/', route =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
  );
  await page.goto('https://decode.test/');
  const planes = await page.evaluate(
    async ({ frames, counts }) => {
      const pictures = new Map();
      const copies = [];
      let failure;
      const decoder = new VideoDecoder({
        error: error => (failure = error),
        output(picture) {
          if (!counts.includes(picture.timestamp)) return picture.close();
          copies.push(
            (async () => {
              const bytes = new Uint8Array(picture.allocationSize());
              const [{ offset, stride }] = await picture.copyTo(bytes);
              const { width, height } = picture.visibleRect;
              const luma = new Uint8ClampedArray(width * height);
              for (let row = 0; row < height; row += 1)
                luma.set(bytes.subarray(offset + row * stride, offset + row * stride + width), row * width);
              /* 硬件解码器给的是 16～235 的亮度，采集的原图是 0～255。 */
              const full = picture.colorSpace.fullRange ? luma : luma.map(value => ((value - 16) * 255) / 219);
              pictures.set(picture.timestamp, new Uint8Array(full.buffer).toBase64());
              picture.close();
            })()
          );
        }
      });
      for (const [index, { key, data }] of frames.entries()) {
        const bytes = Uint8Array.fromBase64(data);
        /* 每个关键帧以 00 00 00 01 和 SPS 开头，SPS 的第二到第四字节就是编码标识。 */
        if (!index) decoder.configure({ codec: `avc1.${bytes.subarray(5, 8).toHex()}`, optimizeForLatency: true });
        decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: index + 1, data: bytes }));
      }
      await decoder.flush();
      await Promise.all(copies);
      if (failure) throw failure;
      return counts.map(count => pictures.get(count));
    },
    { frames: frames.map(({ key, data }) => ({ key, data: data.toString('base64') })), counts }
  );
  return planes.map(plane => Buffer.from(plane, 'base64'));
}

/** 两份等长灰度数据的峰值信噪比（dB），越高越接近；40 以上肉眼看不出差别，30 以下小字开始看不清。 */
export function psnr(actual, expected) {
  if (actual.length !== expected.length) throw new Error(`长度不同：${actual.length} 与 ${expected.length}`);
  const total = actual.reduce((sum, value, index) => sum + (value - expected[index]) ** 2, 0);
  return Number((10 * Math.log10((255 ** 2 * actual.length) / Math.max(total, 1))).toFixed(1));
}

/** 打开测试窗口；命令见 TestWindow.swift，每条命令执行后回窗口编号与实际像素。 */
export function testWindow(path) {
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

/** 在网关面板的下拉框里选登记过的目标，用地址认。 */
export async function chooseTarget(panel, label, address) {
  await panel.getByRole('combobox', { name: label }).click();
  await panel.getByRole('option').filter({ hasText: address }).click();
  await panel.getByRole('listbox').waitFor({ state: 'hidden' });
}

/**
 * 在桌面登记被控端，从「远程窗口」工具栏的网关按钮配对（ADESK-US-227）。
 * 返回应用列表、测试应用的图标，和点开图标后显示它的窗口。
 */
export async function connectDesktop(page, { win, launch }, gateway, capabilities = ['远程窗口']) {
  await launch('系统设置');
  const settings = win('settings');
  await settings.locator('[data-sec="remote-targets"]').click();
  const pane = settings.getByRole('region', { name: '远程目标' });
  await pane.getByRole('button', { name: '添加目标', exact: true }).click();
  await pane.getByLabel('目标名称').fill('Studio Mac');
  await pane.getByLabel('操作系统').fill('macOS');
  await pane.getByLabel('网关地址').fill(gateway.url);
  for (const name of capabilities) await pane.getByRole('checkbox', { name, exact: true }).check();
  await pane.getByLabel('我授权此目标和所选能力').check();
  await pane.getByRole('button', { name: '登记目标' }).click();
  await settings.locator('.tl .c').click();
  await launch('远程窗口');
  const launcher = win('remote-window').filter({ has: page.locator('app-remote-launcher') });
  await launcher.locator('[data-remote-window-gateway]').press('Enter');
  const panel = page.getByRole('dialog', { name: '远程网关', exact: true });
  await chooseTarget(panel, '远程目标', gateway.url);
  await panel.getByLabel('配对码').fill(gateway.issue());
  await panel.getByRole('button', { name: '连接', exact: true }).click();
  await panel.locator('[data-gateway-latency]').waitFor();
  await page.keyboard.press('Escape');
  return {
    launcher,
    tile: launcher.locator(`[data-app-id="${TEST_APP}"]`),
    window: win('remote-window').filter({ has: page.locator('app-remote-app-window') })
  };
}
