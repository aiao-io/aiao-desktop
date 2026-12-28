/**
 * 真实 VoiceOver 验收（ADESK-US-108 AC#6）：按 VOICEOVER.md 的 V01～V14 走一遍正式构建，按键经 System Events 发出，
 * 播报原文从 VoiceOver 取回，逐次核对名称与角色。由工具驱动，不是人按真实键盘。
 *
 *   node src/verify-voiceover.mjs <新的证据目录>
 *
 * 需要 macOS、Google Chrome，以及允许 AppleScript 控制 VoiceOver；会打开 VoiceOver 并接管前台，结束时关掉它。
 * 只在 macOS runner 上跑（.github/workflows/aiao-desktop-voiceover.yml），不要在正在使用的机器上运行。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { chromium } from 'playwright';

import { startDesktopServer } from './desktop-server.mjs';
import { VoiceOver } from './harness/voiceover.mjs';
import { LONG_LIST, runStep, STEPS } from './voiceover/checklist.mjs';

const read = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' }).trim();

function environment(browser) {
  const voiceOver = '/System/Library/CoreServices/VoiceOver.app/Contents/Info';
  return {
    commit: read('git', 'rev-parse', '--short', 'HEAD'),
    changes: read('git', 'status', '--porcelain', '--', 'apps').split('\n').filter(Boolean),
    macOS: `${read('/usr/bin/sw_vers', '-productVersion')} (${read('/usr/bin/sw_vers', '-buildVersion')})`,
    voiceOver: read('/usr/bin/defaults', 'read', voiceOver, 'CFBundleShortVersionString'),
    chrome: browser.version(),
    language: 'en-US',
    runnerImage: process.env.ImageVersion ?? null
  };
}

/** 准备数据（不是验收动作）：Downloads 里放多于一屏的文件，窗口停在用户主目录。 */
async function prepare(page, url) {
  await page.goto(url);
  const finder = page.locator('.win[data-app="finder"]');
  await finder.locator('[role="option"]').first().waitFor();
  await finder.locator('[data-place="Downloads"]').click();
  await finder.locator('input[type="file"]').setInputFiles(
    Array.from({ length: LONG_LIST }, (_, index) => ({
      name: `Item ${String(index + 1).padStart(2, '0')}.txt`,
      mimeType: 'text/plain',
      buffer: Buffer.from(`${index + 1}\n`)
    }))
  );
  await page.waitForFunction(
    total => document.querySelectorAll('.win[data-app="finder"] [role="option"]').length === total,
    LONG_LIST
  );
  await finder.locator('[data-place="Steve Jobs"]').click();
  await page.waitForFunction(
    () => document.querySelector('.win[data-app="finder"]')?.getAttribute('aria-label') === 'Steve Jobs'
  );
  await page.waitForTimeout(1_000);
  await page.goto(url);
  await finder.locator('[role="option"]').first().waitFor();
}

async function main([target]) {
  assert.equal(process.platform, 'darwin', 'VoiceOver 只在 macOS 上有');
  assert.ok(target, '用法：verify-voiceover.mjs <新的证据目录>');
  const output = resolve(target);
  assert.ok(!existsSync(output), `证据目录已存在：${output}`);
  assert.ok(!VoiceOver.isRunning(), 'VoiceOver 已经开着：这台机器有人在用它，不接管');
  mkdirSync(output, { recursive: true });

  const voice = new VoiceOver();
  const desktop = await startDesktopServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: false });
  const report = {
    story: 'ADESK-US-108 AC#6',
    date: new Date().toISOString(),
    driver: '工具驱动真实 VoiceOver：按键经 System Events 发出，播报取自 VoiceOver；不是人工操作，也不是真实物理键盘',
    environment: environment(browser),
    url: `${desktop.origin}/?boot=0`,
    steps: [],
    passed: false
  };
  try {
    const page = await (await browser.newContext({ viewport: null, locale: 'en-US' })).newPage();
    await prepare(page, report.url);
    await page.bringToFront();
    read('/usr/bin/osascript', '-e', 'tell application "Google Chrome" to activate');
    await voice.start();
    /* 开场白说完再开始，免得第一次按键收到的是它。 */
    await page.waitForTimeout(5_000);
    for (const step of STEPS) {
      const result = await runStep(step, page, voice);
      report.steps.push(result);
      console.log(`${result.passed ? '✓' : '✗'} ${step.id} ${step.title}（复读 ${result.rereads} 次）`);
      for (const problem of result.problems) console.log(`    ${problem}`);
      read('/usr/sbin/screencapture', '-x', join(output, `${step.id}.png`));
      /* 后面的步骤接着前一步的桌面往下走，中途断了再跑只会得到一串假失败。 */
      if (result.interrupted) break;
    }
    report.passed = report.steps.length === STEPS.length && report.steps.every(step => step.passed);
  } finally {
    await voice.stop();
    report.voiceOverStopped = !VoiceOver.isRunning();
    await browser.close();
    await desktop.close();
    writeFileSync(join(output, 'voiceover.json'), `${JSON.stringify(report, null, 2)}\n`);
  }
  if (!report.passed) process.exitCode = 1;
}

await main(process.argv.slice(2));
