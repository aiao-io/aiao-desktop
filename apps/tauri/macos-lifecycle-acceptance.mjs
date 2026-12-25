import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { assertNativeConsoleReady, bundleFingerprint, database, quickCheck } from './offline-acceptance.mjs';
import { snapshotDirectory, waitUntil } from './windows-lifecycle-system.mjs';

/**
 * macOS 安装版的生命周期验收（US-010 AC#2/#4/#5、US-011 AC#1、US-012 AC#1/#4/#5/#7 的 macOS 自动化层）。
 *
 *   node apps/tauri/macos-lifecycle-acceptance.mjs <旧版.app> <新版.app> <新建的回执目录>
 *
 * 安装目录与 HOME 都是临时的，不碰 /Applications 与正式安装版。WKWebView 没有远程调试口，
 * 这里只核对进程、应用包签名与磁盘上的工作区，不核对界面，也不代替真实设备上的人工安装。
 */
const BUNDLE = 'Aiao Desktop Workspace Test.app';
const EXECUTABLE = join('Contents', 'MacOS', 'aiao-desktop');
const WORKSPACE = join('Library', 'Application Support', 'io.aiao.desktop.workspace-test', 'workspace');
const SCOPE =
  'Isolated ad-hoc signed debug candidates copied into a temporary folder with a temporary HOME. Process, bundle signature and on-disk workspace only; quit is AppKit terminate, as from the Dock. No UI, Gatekeeper, notarization, disk image or offline check.';

/** 模拟复制到一半被打断：文件都在，可执行文件只写了一半。 */
export function interruptedCopy(source, target) {
  cpSync(source, target, { recursive: true, verbatimSymlinks: true });
  const binary = join(target, EXECUTABLE);
  truncateSync(binary, Math.floor(statSync(binary).size / 2));
}

/** 新包先放在旁边，校验通过才换上；校验不过时已安装的版本原样保留。 */
export function installStaged(staged, installed, verify) {
  verify(staged);
  const previous = `${installed}.previous`;
  if (existsSync(installed)) renameSync(installed, previous);
  renameSync(staged, installed);
  rmSync(previous, { recursive: true, force: true });
}

/** 工作区的身份：首次启动时写下的种子时间与文件行。重建过的工作区对不上。 */
function workspaceIdentity(workspace) {
  using registry = database(join(workspace, 'workspace-state.sqlite'));
  quickCheck(registry);
  using db = database(join(workspace, 'rx-data', 'aiao-desktop.sqlite'));
  quickCheck(db);
  const [seed] = db.prepare('select value from "desktop$system_preference" where "key"=?').all('seed:disk');
  const files = db.prepare('select id, name, type, parentId, content_id from "desktop$desktop_file" order by id').all();
  assert(files.length > 0, 'The workspace has no files.');
  return { seed: JSON.parse(seed.value), files: files.map(row => ({ ...row })) };
}

/** 应用还在运行时只读地看一眼：初始数据写完才算启动好。 */
function seeded(workspace) {
  const path = join(workspace, 'rx-data', 'aiao-desktop.sqlite');
  if (!existsSync(path)) return false;
  try {
    using db = new DatabaseSync(path, { readOnly: true });
    return db.prepare('select 1 from "desktop$system_preference" where "key"=?').all('seed:disk').length === 1;
  } catch {
    /* 建表途中或正被独占，下一轮再看。 */
    return false;
  }
}

/** 对运行中的应用取一个属性或发一个动作；进程还没在系统里登记时返回 `missing`。 */
function runningApplication(pid, member) {
  const script = `ObjC.import('AppKit');
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid});
    app.isNil() ? 'missing' : String(app.${member})`;
  return execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], { encoding: 'utf8' }).trim();
}

/** 工作区可能是上次留下的，所以要看这个进程自己有没有打开它。 */
function holdsWorkspace(pid, workspace) {
  const { stdout } = spawnSync('/usr/sbin/lsof', ['-a', '-p', String(pid), '-F', 'n'], { encoding: 'utf8' });
  return stdout.split('\n').includes(`n${join(workspace, 'rx-data', 'aiao-desktop.sqlite')}`);
}

/** 等同从 Dock 的图标菜单退出（AppKit terminate）；菜单栏的「退出」另走应用自己的确认，这里不覆盖。 */
function requestQuit(pid) {
  assert.equal(runningApplication(pid, 'terminate'), 'true', 'The quit request was not delivered.');
}

function createDevice(output) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'adesk-macos-lifecycle-')));
  const home = join(root, 'home');
  const applications = join(root, 'Applications');
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(applications);
  const installed = join(applications, BUNDLE);
  const workspace = join(home, WORKSPACE);
  let runs = 0;
  let running;
  return {
    installed,
    staged: join(applications, `${BUNDLE}.staged`),
    workspace,
    /** 启动、等工作区就绪、正常退出，返回退出后落盘的工作区身份。 */
    async session() {
      const log = openSync(join(output, `app-${++runs}.log`), 'wx');
      const child = spawn(join(installed, EXECUTABLE), [], {
        cwd: home,
        env: { HOME: home, LANG: 'en_US.UTF-8', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
        stdio: ['ignore', log, log]
      });
      closeSync(log);
      running = child;
      const exited = once(child, 'exit');
      await waitUntil(
        () => {
          assert.equal(child.exitCode, null, `The app exited during startup (${child.exitCode}).`);
          return (
            seeded(workspace) &&
            holdsWorkspace(child.pid, workspace) &&
            runningApplication(child.pid, 'finishedLaunching') === 'true'
          );
        },
        'The workspace was not ready in time.',
        { timeout: 120_000 }
      );
      requestQuit(child.pid);
      const timeout = AbortSignal.timeout(30_000);
      const late = once(timeout, 'abort').then(() => assert.fail('The app did not quit in time.'));
      const [code, signal] = await Promise.race([exited, late]);
      running = undefined;
      assert.deepEqual({ code, signal }, { code: 0, signal: null }, 'The app did not quit normally.');
      return workspaceIdentity(workspace);
    },
    dispose() {
      running?.kill('SIGKILL');
      rmSync(root, { recursive: true, force: true });
    }
  };
}

async function runLifecycle({ installed, staged, workspace, session }, { older, newer }, step) {
  const copy = source => cpSync(source, staged, { recursive: true, verbatimSymlinks: true });
  const install = expected => {
    installStaged(staged, installed, bundleFingerprint);
    assert.deepEqual(bundleFingerprint(installed), expected);
    return { version: expected.version };
  };
  const oldBundle = bundleFingerprint(older);
  const newBundle = bundleFingerprint(newer);
  assert.notEqual(oldBundle.version, newBundle.version, 'The upgrade needs two different versions.');
  const rejectInterrupted = source => {
    interruptedCopy(source, staged);
    assert.throws(() => installStaged(staged, installed, bundleFingerprint), /codesign/u);
    rmSync(staged, { recursive: true });
  };

  await step('install.interruptedCopyIsNotInstalled', ['US-010 AC#5'], () => {
    rejectInterrupted(older);
    assert(!existsSync(installed), 'An unfinished copy must not count as installed.');
  });
  await step('install.retryCompletes', ['US-010 AC#2', 'US-010 AC#5'], () => {
    copy(older);
    return install(oldBundle);
  });
  let identity;
  await step('launch.firstLaunchCreatesWorkspace', ['US-010 AC#2', 'US-011 AC#1'], async () => {
    assert(!existsSync(workspace), 'The first launch needs an empty HOME.');
    identity = await session();
    return { files: identity.files.length, seed: identity.seed };
  });
  await step('launch.relaunchKeepsWorkspace', ['US-010 AC#4', 'US-011 AC#1'], async () => {
    assert.deepEqual(await session(), identity);
  });
  await step('upgrade.interruptedKeepsPreviousVersion', ['US-010 AC#5', 'US-012 AC#4'], async () => {
    rejectInterrupted(newer);
    assert.deepEqual(bundleFingerprint(installed), oldBundle);
    assert.deepEqual(await session(), identity);
  });
  await step('upgrade.retryKeepsWorkspace', ['US-012 AC#1', 'US-012 AC#4'], async () => {
    copy(newer);
    const result = install(newBundle);
    assert.deepEqual(await session(), identity);
    return result;
  });
  await step('uninstall.keepsWorkspace', ['US-012 AC#5'], async () => {
    const before = await snapshotDirectory(workspace);
    rmSync(installed, { recursive: true });
    assert.deepEqual(await snapshotDirectory(workspace), before);
    return { retainedFiles: Object.keys(before).length };
  });
  await step('reinstall.readsRetainedWorkspace', ['US-012 AC#7'], async () => {
    copy(newer);
    const result = install(newBundle);
    assert.deepEqual(await session(), identity);
    return result;
  });
}

async function main(argv) {
  assert.equal(process.platform, 'darwin', 'This acceptance runs on macOS.');
  assert.equal(
    argv.length,
    3,
    'Usage: macos-lifecycle-acceptance.mjs <older.app> <newer.app> <new-evidence-directory>'
  );
  const [older, newer, output] = argv.map(path => resolve(path));
  assertNativeConsoleReady();
  mkdirSync(output);
  const steps = [];
  const evidence = {
    stories: ['ADESK-US-010', 'ADESK-US-011', 'ADESK-US-012'],
    scope: SCOPE,
    date: new Date().toISOString(),
    machine: {
      macos: execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim(),
      architecture: process.arch,
      runnerImage: process.env.ImageVersion ?? null
    },
    candidates: [bundleFingerprint(older), bundleFingerprint(newer)],
    steps,
    passed: false
  };
  const device = createDevice(output);
  try {
    await runLifecycle(device, { older, newer }, async (id, covers, run) => {
      const entry = { id, covers, passed: false };
      steps.push(entry);
      const started = Date.now();
      entry.detail = (await run()) ?? {};
      Object.assign(entry, { passed: true, durationMs: Date.now() - started });
      console.log(`✔ ${id} (${entry.durationMs} ms)`);
    });
    evidence.passed = true;
  } catch (error) {
    evidence.failure = error.stack;
    throw error;
  } finally {
    writeFileSync(join(output, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, { flag: 'wx' });
    device.dispose();
  }
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.stack);
    process.exitCode = 1;
  }
}
