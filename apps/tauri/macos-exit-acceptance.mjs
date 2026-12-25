import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { assertNativeConsoleReady, bundleFingerprint } from './offline-acceptance.mjs';
import { waitUntil } from './windows-lifecycle-system.mjs';

/**
 * macOS 安装版从 Dock 退出时不丢未保存的文稿（US-012 AC#2）。
 *
 *   node apps/tauri/macos-exit-acceptance.mjs <隔离候选.app> <新建的回执目录>
 *
 * 退出请求是 AppKit 的 terminate，与 Dock 图标菜单的「退出」相同；界面经系统辅助功能接口操作，运行它的进程要有
 * 「辅助功能」权限。注销和关机走同一个回调，但要真的注销才能验，这里不覆盖。
 */
const EXECUTABLE = join('Contents', 'MacOS', 'aiao-desktop');
const DRAFT = 'unsaved dock quit draft';
const KEYS = Object.freeze({ enter: 36, space: 49 });
const EDITOR = Object.freeze(['AXTextArea', 'Document text']);
const DISCARD = Object.freeze(['AXButton', 'Don’t Save']);
const CANCEL = Object.freeze(['AXButton', 'Cancel']);
const SCOPE =
  'Isolated ad-hoc signed debug candidate with a temporary HOME. Quit is AppKit terminate, as from the Dock icon menu; the interface is driven through the macOS accessibility API. Logging out and shutting down are not covered.';

/** 与 Dock 图标菜单的「退出」相同；进程还没在系统里登记时抛错。 */
function quitFromDock(pid) {
  const script = `ObjC.import('AppKit');
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid});
    app.isNil() ? 'missing' : String(app.terminate)`;
  const sent = execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], { encoding: 'utf8' }).trim();
  assert.equal(sent, 'true', 'The quit request was not delivered.');
}

/** 用系统辅助功能接口操作一个进程的界面。 */
function interfaceOf(tool, pid) {
  const run = (...args) => spawnSync(tool, [String(pid), ...args.map(String)], { encoding: 'utf8', timeout: 60_000 });
  const done = (...args) => {
    const { status, stderr } = run(...args);
    assert.notEqual(status, 4, 'This process has no Accessibility permission.');
    assert(status === 0 || status === 3, `Interface action failed (${args.join(' ')}): ${status} ${stderr}`);
    return status === 0;
  };
  return {
    shows: (role, name) => done('value', role, name),
    value: (role, name) => run('value', role, name).stdout.replace(/\n$/u, ''),
    press: (role, name) => waitUntil(() => done('press', role, name), `“${name}” did not appear.`),
    front: () => done('front'),
    hide: () => done('hide'),
    /** 应用在不在前台、窗口看不看得见、键盘焦点在哪个元素上。 */
    state: () => JSON.parse(run('state').stdout),
    key: code => done('key', code),
    type: text => done('type', text),
    tree: () => run('tree').stdout
  };
}

function createDevice(app, output) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'adesk-macos-exit-')));
  const home = join(root, 'home');
  mkdirSync(home, { mode: 0o700 });
  const tool = join(root, 'accessibility');
  execFileSync('/usr/bin/xcrun', ['swiftc', join(import.meta.dirname, 'macos-accessibility.swift'), '-o', tool]);
  let runs = 0;
  let running;
  return {
    /** 启动并登录到桌面。 */
    async launch() {
      const log = openSync(join(output, `app-${++runs}.log`), 'wx');
      const child = spawn(join(app, EXECUTABLE), [], {
        cwd: home,
        env: { HOME: home, LANG: 'en_US.UTF-8', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
        stdio: ['ignore', log, log]
      });
      closeSync(log);
      const ui = interfaceOf(tool, child.pid);
      running = { child, ui };
      const exited = once(child, 'exit');
      await ui.press('AXButton', 'Log in as');
      await waitUntil(() => ui.shows('AXButton', 'Launchpad'), 'The desktop did not open.');
      ui.front();
      const alive = () => child.exitCode === null && child.signalCode === null;
      return {
        ui,
        alive,
        quit: () => quitFromDock(child.pid),
        async exitsNormally() {
          const timeout = AbortSignal.timeout(30_000);
          const late = once(timeout, 'abort').then(() => assert.fail('The app did not quit in time.'));
          const [code, signal] = await Promise.race([exited, late]);
          assert.deepEqual({ code, signal }, { code: 0, signal: null }, 'The app did not quit normally.');
          running = undefined;
        }
      };
    },
    /** 失败时留下现场：界面元素与截图。 */
    capture() {
      if (!running) return;
      writeFileSync(join(output, 'failure-interface.txt'), running.ui.tree());
      spawnSync('/usr/sbin/screencapture', ['-x', join(output, 'failure.png')]);
    },
    dispose() {
      running?.child.kill('SIGKILL');
      rmSync(root, { recursive: true, force: true });
    }
  };
}

/** 新建一篇文稿，写上内容，不保存。 */
async function startDraft(ui) {
  await ui.press('AXButton', 'Launchpad');
  await waitUntil(() => ui.shows('AXTextField', 'Search'), 'Launchpad did not open.');
  ui.type('TextEdit');
  await delay(500);
  ui.key(KEYS.enter);
  await waitUntil(() => ui.shows(...EDITOR), 'TextEdit did not open.');
  await delay(1_000);
  ui.type(DRAFT);
  await waitUntil(() => ui.value(...EDITOR).includes(DRAFT), 'The draft was not typed.');
}

/** 等界面变成某个样子；等不到时把应用的状态写进原因，分得清是不在前台、焦点不对，还是没有反应。 */
async function waitForInterface(ui, check, message, before) {
  await waitUntil(check, message).catch(cause => {
    const states = { ...(before && { before }), now: ui.state() };
    throw new Error(`${message} ${JSON.stringify(states)}`, { cause });
  });
}

async function runExit({ launch }, step) {
  await step('exit.dockQuitWithoutDraftQuits', async () => {
    const app = await launch();
    app.quit();
    await app.exitsNormally();
  });
  let app;
  await step('exit.dockQuitAsksAboutTheDraft', async () => {
    app = await launch();
    await startDraft(app.ui);
    app.quit();
    await waitUntil(() => !app.alive() || app.ui.shows(...DISCARD), 'Neither a prompt nor an exit followed.');
    assert(app.alive(), 'The app quit without asking about the unsaved document.');
  });
  await step('exit.secondDockQuitKeepsTheSamePrompt', async () => {
    app.quit();
    await delay(3_000);
    assert(app.alive(), 'A second quit request bypassed the prompt.');
    assert(app.ui.shows(...DISCARD), 'A second quit request closed the prompt.');
  });
  /* 焦点一开始就在「取消」上，按空格走真实的键盘事件：证明系统等答复时界面仍能操作。 */
  await step('exit.cancelKeepsTheDraft', async () => {
    app.ui.front();
    await waitForInterface(app.ui, () => app.ui.state().front, 'The app did not come to the front.');
    const before = app.ui.state();
    app.ui.key(KEYS.space);
    await waitForInterface(app.ui, () => !app.ui.shows(...DISCARD), 'The prompt did not close.', before);
    await delay(3_000);
    assert(app.alive(), 'The app quit after the user cancelled.');
    assert(app.ui.value(...EDITOR).includes(DRAFT), 'The draft is gone after cancelling.');
  });
  /* 应用被隐藏时，询问会开在看不见的窗口里：宿主要先把窗口带到前台，用户才知道为什么没有退出。 */
  await step('exit.dockQuitWhileHiddenShowsThePrompt', async () => {
    app.ui.hide();
    await waitForInterface(app.ui, () => !app.ui.state().visible, 'The app did not hide.');
    app.quit();
    const answered = () => !app.alive() || app.ui.shows(...DISCARD);
    await waitForInterface(app.ui, answered, 'Neither a prompt nor an exit followed.');
    assert(app.alive(), 'The app quit without asking about the unsaved document.');
    const seen = () => {
      const { front, visible } = app.ui.state();
      return front && visible && app.ui.shows(...DISCARD);
    };
    await waitForInterface(app.ui, seen, 'The prompt is open where the user cannot see it.');
    await app.ui.press(...CANCEL);
    await waitForInterface(app.ui, () => !app.ui.shows(...DISCARD), 'The prompt did not close.');
    await delay(3_000);
    assert(app.alive(), 'The app quit after the user cancelled.');
    assert(app.ui.value(...EDITOR).includes(DRAFT), 'The draft is gone after cancelling.');
  });
  await step('exit.discardingAfterAnotherDockQuitQuits', async () => {
    app.quit();
    await app.ui.press(...DISCARD);
    await app.exitsNormally();
  });
}

async function main(argv) {
  assert.equal(process.platform, 'darwin', 'This acceptance runs on macOS.');
  assert.equal(argv.length, 2, 'Usage: macos-exit-acceptance.mjs <candidate.app> <new-evidence-directory>');
  const [app, output] = argv.map(path => resolve(path));
  assertNativeConsoleReady();
  mkdirSync(output);
  const steps = [];
  const evidence = {
    stories: ['ADESK-US-012'],
    covers: ['US-012 AC#2'],
    scope: SCOPE,
    date: new Date().toISOString(),
    machine: {
      macos: execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim(),
      architecture: process.arch,
      runnerImage: process.env.ImageVersion ?? null
    },
    candidate: bundleFingerprint(app),
    steps,
    passed: false
  };
  const device = createDevice(app, output);
  try {
    await runExit(device, async (id, run) => {
      const entry = { id, passed: false };
      steps.push(entry);
      const started = Date.now();
      await run();
      Object.assign(entry, { passed: true, durationMs: Date.now() - started });
      console.log(`✔ ${id} (${entry.durationMs} ms)`);
    });
    evidence.passed = true;
  } catch (error) {
    evidence.failure = error.stack;
    device.capture();
    throw error;
  } finally {
    writeFileSync(join(output, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, { flag: 'wx' });
    device.dispose();
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error.stack);
  process.exitCode = 1;
}
