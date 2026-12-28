import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright/test';
import { screenHost } from '../../apps/gateway/src/core/screen-host.mjs';
import {
  TEST_APP,
  buildHelper,
  buildTestWindow,
  decodeLuma,
  helperSources,
  psnr,
  testWindow
} from './remote-window-support.mjs';

/**
 * 采集程序的编码验收（ADESK-US-220），约一分钟：编码器丢帧、出错时能恢复；没有故障时，在同一个编码器上反复
 * 「快速翻页、停下」，看大部分画面是否送到、停下后是否清晰。系统重送的相同画面都滤掉，没有新画面替它补救。
 * 编译前把 Faults.swift 接进采集与编码的临时副本，产品代码里没有测试开关。
 * 要求运行它的终端已有 macOS「屏幕录制」授权，本机装有 Chrome（用来解码），不进 CI。
 * 用法：node scripts/gateway-browser/remote-window-faults.verify.mjs [存放结果的目录]
 */
const VERIFY = resolve(import.meta.dirname, '../../apps/gateway/native/screen/verify');
/** 同一份画面在第一次编码之后，最多还能再编几次。 */
const MOST_EXTRA = 5;
/** 每轮翻页的页数与间隔毫秒，以及停下多久之后比清晰度。第一次停下总是清晰的，要看后面几次。 */
const FLIPS = [
  [20, 100],
  [30, 33],
  [20, 100],
  [30, 33]
];
const SETTLED_MS = 1_500;
/** 每份新画面至少要送到的比例，以及停下后与原图的最低接近程度。 */
const ARRIVED = 0.9;
const SHARP_DB = 45;
/** 在哪个文件的哪一处之后接上测试代码。 */
const HOOKS = {
  'Encoder.swift': [
    'done: @escaping (Encoded) -> Void) {\n',
    '    if let fault = Fault.next(self, image, refine: refine) { return done(fault) }\n'
  ],
  'Capture.swift': ['let image = sample.imageBuffer\n    else { return }\n', '    if Fault.repeats(image) { return }\n']
};

async function faultyHelper(directory) {
  const hooked = async path => {
    const hook = HOOKS[basename(path)];
    if (!hook) return path;
    const code = await readFile(path, 'utf8');
    assert.equal(code.split(hook[0]).length, 2, `${basename(path)} 的入口变了，测试代码没有接进去`);
    const copy = join(directory, basename(path));
    await writeFile(copy, code.replace(hook[0], hook.join('')));
    return copy;
  };
  const sources = await Promise.all((await helperSources()).map(hooked));
  return buildHelper(directory, [...sources, join(VERIFY, 'Faults.swift')]);
}

/**
 * 编码记录：`attempts` 是总次数，`worst` 是同一份画面最多又编了几次（重送加补清晰）。
 * 标题栏上的录屏标记会动，静止的窗口也偶尔有新画面，所以按画面分段数，不按时间数。
 */
function encodings(lines) {
  const extra = lines
    .join(' ')
    .split('new')
    .map(part => part.trim().split(' ').filter(Boolean).length);
  return {
    attempts: lines.length,
    pictures: lines.filter(line => line === 'new').length,
    refinements: lines.filter(line => line === 'refine').length,
    worst: Math.max(...extra)
  };
}

async function main() {
  const output = resolve(process.argv[2] ?? join(tmpdir(), 'aiao-remote-window'));
  await mkdir(output, { recursive: true });
  const directory = await mkdtemp(join(tmpdir(), 'aiao-remote-window-faults-'));
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => rm(directory, { recursive: true, force: true }));
  const [helper, testApp] = await Promise.all([faultyHelper(directory), buildTestWindow(directory)]);
  const source = testWindow(testApp);
  cleanup.defer(() => source.close());
  const { window } = await source.ready;
  await source.send('still');

  /** 用一种故障从采集开始看 `ms` 毫秒，返回收到的画面、结束原因与编码次数；收到就确认，和浏览器一样。 */
  async function watch(fault, ms, during) {
    const path = join(directory, fault);
    const log = `${path}.log`;
    await writeFile(path, `#!/bin/sh\nFAULT='${fault}' FAULT_LOG='${log}' exec '${helper}' "$@"\n`);
    await chmod(path, 0o755);
    const host = screenHost(path);
    if (!(await host.check())) throw new Error('运行脚本的终端没有「屏幕录制」授权');
    const seen = { frames: [], ended: null };
    const started = Promise.withResolvers();
    let live;
    const since = () => Math.round(performance.now() - live);
    const capture = host.capture(
      { window, app: TEST_APP },
      {
        status() {
          live ??= performance.now();
          started.resolve();
        },
        frame(frame) {
          seen.frames.push({ ...frame, at: since() });
          capture.ack(1);
        },
        ended(reason) {
          seen.ended = { at: since(), reason };
          started.resolve();
        }
      }
    );
    try {
      await started.promise;
      await during?.(seen.frames, () => readFile(`${log}.luma`));
      await delay(ms);
      return { ...seen, ...encodings((await readFile(log, 'utf8')).trim().split('\n')) };
    } finally {
      await host.close();
    }
  }

  const result = {
    dropNew: await watch('drop-new', 2_500),
    brokenEncoder: await watch('broken-encoder', 3_000),
    alwaysFailing: await watch('always-failing', 5_500),
    dropRefine: await watch('drop-refine', 3_000),
    /* 采集刚开始、系统还不接受更新配置时就改尺寸，也要跟上。 */
    resizeAtStart: await watch('none', 1_500, () => source.send('resize 601 401')),
    /* 只差一个像素：补齐后的编码尺寸不变，静止的窗口也要用新的宽高重送。 */
    onePixel: await watch('none', 1_500, async () => {
      await delay(1_000);
      await source.send('resize 602 401');
    })
  };
  /* 没有故障，同一个编码器上反复翻页再停下：停下时补清晰的帧常被码控丢掉，不能连累后面的画面。 */
  await source.send('resize 1440 900');
  const stops = [];
  result.motion = await watch('none', 0, async (frames, luma) => {
    await delay(SETTLED_MS);
    for (const [pages, every] of FLIPS) {
      await source.send(`flip ${pages} ${every}`);
      await delay(SETTLED_MS);
      stops.push({ pages, every, count: frames.length, luma: await luma() });
    }
  });
  const { frames } = result.motion;
  const browser = await chromium.launch({ channel: 'chrome' });
  cleanup.defer(() => browser.close());
  const counts = stops.map(stop => stop.count);
  const decoded = await decodeLuma(await browser.newPage(), frames, counts);
  result.motion.arrived = new Set(frames.map(frame => frame.capturedAt)).size;
  result.motion.stops = stops.map(({ pages, every, luma }, index) => ({
    pages,
    every,
    psnr: psnr(decoded[index], luma)
  }));
  for (const entry of Object.values(result))
    entry.frames = entry.frames.map(({ at, key, width, height }) => ({ at, key, width, height }));
  await writeFile(join(output, 'faults.json'), `${JSON.stringify(result, null, 2)}\n`);
  for (const [name, { frames, ...rest }] of Object.entries(result))
    console.log(name, JSON.stringify({ frames: frames.length, first: frames[0], last: frames.at(-1), ...rest }));

  const { dropNew, brokenEncoder, alwaysFailing, dropRefine, resizeAtStart, onePixel, motion } = result;
  assert.ok(dropNew.frames[0]?.key, '静止窗口丢掉的那一帧没有补上');
  assert.ok(brokenEncoder.frames[0]?.key && brokenEncoder.frames[0].at < 2_000, '编码器坏了没有换新的');
  assert.equal(alwaysFailing.ended?.reason, 'unavailable');
  assert.ok(alwaysFailing.ended.at < 5_000 && !alwaysFailing.frames.length, '一直编不出画面时没有及时结束');
  assert.equal(dropRefine.ended, null);
  assert.ok(dropRefine.frames.length && dropRefine.worst >= 3, '补清晰的帧丢了两次之后没有再试');
  assert.ok(dropRefine.worst <= MOST_EXTRA, `补清晰的帧反复重编：同一份画面又编了 ${dropRefine.worst} 次`);
  const sizeOf = ({ frames }) => [frames.at(-1).width, frames.at(-1).height];
  assert.deepEqual(sizeOf(resizeAtStart), [601, 401]);
  assert.deepEqual([onePixel.frames[0].width, ...sizeOf(onePixel)], [601, 602, 401]);
  assert.ok(
    motion.arrived >= ARRIVED * motion.pictures,
    `没有故障时丢掉了大量画面：取得 ${motion.pictures} 份，只送到 ${motion.arrived} 份`
  );
  for (const { pages, every, psnr } of motion.stops)
    assert.ok(psnr >= SHARP_DB, `每 ${every} 毫秒翻 ${pages} 页后停下，画面仍然模糊：${psnr} dB`);
}

await main();
