import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

import { chromium } from 'playwright';

import {
  cancelUnsavedExit,
  createSampleData,
  discardUnsavedExit,
  enterDesktop,
  expectDesktopFiles,
  probeNetwork,
  readPageIdentity,
  readSampleData,
  SAMPLE,
  saveUnsavedExit,
  startImport,
  startUnsavedDraft
} from './windows-lifecycle-desktop.mjs';
import {
  blockOutbound,
  describeProcesses,
  enableWebviewDebugging,
  freePort,
  interruptInstaller,
  listProcesses,
  processesUsing,
  readInstallation,
  readMachine,
  readText,
  removeDirectory,
  requestClose,
  runningWebviews,
  runSilently,
  sha256File,
  snapshotDirectory,
  waitUntil,
  webviewExecutables,
  webviewsUsing
} from './windows-lifecycle-system.mjs';

/** 只接受隔离标识的候选（package.mjs 的 --isolated）：不碰正式安装版的程序、登记与数据。 */
export const PRODUCT = 'Aiao Desktop Workspace Test';
export const IDENTIFIER = 'io.aiao.desktop.workspace-test';
/** windows/setup.nsh 拒绝安装或卸载时的退出码。 */
const REFUSED = 1603;
const SAVED_ON_EXIT = Object.freeze({ file: 'Saved-On-Exit.txt', body: 'saved while quitting' });
const ORIGIN = 'http://tauri.localhost';
const USAGE =
  'Usage: windows-lifecycle-acceptance.mjs <older-setup.exe> <newer-setup.exe> <built-web-directory> <new-evidence-directory>';

/** 从 `<产品名>_<版本>_x64-setup.exe` 取版本；名字不对就不是隔离候选。 */
export function installerVersion(path) {
  const match = /^Aiao Desktop Workspace Test_(\d+\.\d+\.\d+)_x64-setup\.exe$/u.exec(basename(path));
  assert.ok(match, `Pass an isolated candidate installer, not ${basename(path)}.`);
  return match[1];
}

/** 一批互不相同的文件：第一份落盘后还有很多份没写，这时请求退出就是「写入进行中」。 */
export const importBatch = (count = 12, bytes = 8 * 1024 * 1024) =>
  Array.from({ length: count }, (_, index) => ({
    name: `Running-Write-${String(index + 1).padStart(2, '0')}.bin`,
    buffer: Buffer.alloc(bytes, index + 1)
  }));

const sizeOf = path => lstatSync(path, { throwIfNoEntry: false })?.size;

/** 失败说明里的一项；现场查不出来就写明原因，不盖住原来的失败。 */
function observed(read) {
  try {
    return read();
  } catch (error) {
    return `could not be read: ${error.message}`;
  }
}

const versionParts = version => version.split('.').map(Number);

export function assertUpgradeOrder(older, newer) {
  const [a, b] = [versionParts(older), versionParts(newer)];
  const index = a.findIndex((part, position) => part !== b[position]);
  assert.ok(index >= 0 && b[index] > a[index], `The second installer must be newer: ${older} → ${newer}.`);
}

/** 正式构建的入口脚本名；安装版运行的必须是它。 */
export function builtEntry(html) {
  const entries = [...html.matchAll(/<script\b[^>]*\ssrc="(main-[A-Z0-9]+\.js)"[^>]*>/gu)].map(match => match[1]);
  assert.equal(entries.length, 1, 'The built index.html must reference exactly one entry script.');
  return entries[0];
}

export function parseArguments(argv) {
  assert.equal(argv.length, 4, USAGE);
  const [older, newer, web, output] = argv.map(value => resolve(value));
  assertUpgradeOrder(installerVersion(older), installerVersion(newer));
  assert.ok(!existsSync(output), 'The evidence directory already exists.');
  return { older, newer, web, output };
}

function locations() {
  const local = process.env.LOCALAPPDATA;
  assert.ok(local, 'LOCALAPPDATA is not set.');
  const directory = join(local, PRODUCT);
  return {
    directory,
    executable: join(directory, 'aiao-desktop.exe'),
    uninstaller: join(directory, 'uninstall.exe'),
    data: join(local, IDENTIFIER),
    workspace: join(local, IDENTIFIER, 'workspace')
  };
}

/** 一次安装生命周期验收：步骤按顺序执行，共用同一台设备上的同一份工作区。 */
export class Lifecycle {
  steps = [];
  app = null;
  unblock = null;
  disableDebugging = null;

  constructor(options) {
    this.options = options;
    this.paths = locations();
    this.shots = 0;
  }

  async step(id, covers, run) {
    const started = Date.now();
    const entry = { id, covers, passed: false };
    this.steps.push(entry);
    console.log(`▶ ${id}`);
    entry.detail = (await run()) ?? {};
    entry.passed = true;
    entry.durationMs = Date.now() - started;
    console.log(`✔ ${id} (${entry.durationMs} ms)`);
  }

  /** `ready` 等到界面进入期望状态；默认是登录后的桌面，启动故障的用例等故障卡片。 */
  async launch(ready = enterDesktop) {
    const log = openSync(join(this.options.output, `app-${++this.shots}.log`), 'wx');
    const child = spawn(this.paths.executable, [], {
      cwd: dirname(this.paths.executable),
      stdio: ['ignore', log, log]
    });
    this.app = { child, exited: once(child, 'exit') };
    const endpoint = `http://127.0.0.1:${this.port}`;
    await waitUntil(
      () => {
        assert.equal(child.exitCode, null, `The app exited during startup (${child.exitCode}).`);
        return fetch(`${endpoint}/json/version`).then(
          response => response.ok,
          () => false
        );
      },
      'WebView2 did not expose its debugging endpoint.',
      { timeout: 120_000 }
    );
    this.app.browser = await chromium.connectOverCDP(endpoint, { noDefaults: true, isLocal: true });
    const pages = () => this.app.browser.contexts().flatMap(context => context.pages());
    await waitUntil(() => pages().some(page => page.url().startsWith(ORIGIN)), 'The desktop page did not open.');
    this.app.page = pages().find(page => page.url().startsWith(ORIGIN));
    await ready(this.app.page);
    return this.app.page;
  }

  async prepareDebugging() {
    this.port = await freePort();
    this.disableDebugging = enableWebviewDebugging(this.paths.executable, this.port);
  }

  /** 工作区里全部文件体的路径。 */
  fileBodies() {
    return readdirSync(join(this.paths.workspace, 'rx-files'), { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => join(entry.parentPath, entry.name));
  }

  /** 内容恰好是 `bytes` 的文件体有几份。 */
  copiesOf(bytes) {
    return this.fileBodies().filter(path => sizeOf(path) === bytes.length && readFileSync(path).equals(bytes)).length;
  }

  screenshot(name) {
    return this.app.page.screenshot({ path: join(this.options.output, `${name}.png`) });
  }

  async waitForExit() {
    const timer = AbortSignal.timeout(60_000);
    const [code, signal] = await Promise.race([
      this.app.exited,
      once(timer, 'abort').then(() => assert.fail('The app did not quit after the close request.'))
    ]);
    this.app = null;
    assert.deepEqual({ code, signal }, { code: 0, signal: null }, 'The app did not quit normally.');
    await this.webviewGone();
    return { exitCode: code };
  }

  close() {
    requestClose(this.app.child.pid);
    return this.waitForExit();
  }

  /** 不经退出流程，直接结束应用进程：模拟断电或被强制结束。 */
  async kill() {
    this.app.child.kill('SIGKILL');
    await this.app.exited;
    this.app = null;
    await this.webviewGone();
  }

  processes() {
    return listProcesses();
  }

  debuggingAnswers() {
    return fetch(`http://127.0.0.1:${this.port}/json/version`).then(
      () => true,
      () => false
    );
  }

  /**
   * WebView2 的进程随宿主退出，但要慢一拍；它还占着调试端口时，下一次启动会连到旧进程。
   * 端口关闭以后它的子进程还可能占着应用数据，影响接下来的删除、替换或卸载，所以两样都等。
   */
  async webviewGone() {
    await waitUntil(async () => !(await this.debuggingAnswers()), 'WebView2 outlived the app.');
    let using = [];
    await waitUntil(
      () => (using = webviewsUsing(this.processes(), this.paths.data)).length === 0,
      () => `WebView2 still uses the app data: ${describeProcesses(using)}`
    );
  }

  /** 程序目录或应用数据没删掉时的现场：剩下什么、哪些进程与它或应用数据有关。只列事实，不断言是谁造成的。 */
  leftovers() {
    const { directory, data } = this.paths;
    const files = observed(() =>
      existsSync(directory) ? readdirSync(directory, { recursive: true }).join(', ') || 'empty' : 'does not exist'
    );
    const processes = observed(() => describeProcesses(processesUsing(this.processes(), [directory, data])));
    return `Program directory: ${files}. Processes that run from it or refer to it or the app data: ${processes}.`;
  }

  /** 启动、读回三项数据、正常退出。 */
  async reopen(name) {
    const page = await this.launch();
    await readSampleData(page);
    await this.screenshot(name);
    return this.close();
  }

  async expectInstalled(version, sha256) {
    const { registration, shortcuts } = readInstallation(PRODUCT);
    assert.equal(registration?.version, version, 'Unexpected registered version.');
    assert.equal(registration.name, PRODUCT);
    const targets = shortcuts.map(({ folder, target }) => [folder, target.toLowerCase()]);
    const expected = this.paths.executable.toLowerCase();
    assert.deepEqual(
      targets,
      [
        ['Programs', expected],
        ['Desktop', expected]
      ],
      'Unexpected shortcuts.'
    );
    assert.deepEqual(
      readdirSync(this.paths.directory).sort(),
      ['aiao-desktop.exe', 'uninstall.exe'],
      'The installation directory has leftovers.'
    );
    const executable = await sha256File(this.paths.executable);
    if (sha256) assert.equal(executable, sha256, 'The installed executable changed.');
    return { version, executableSha256: executable, shortcuts: targets.map(([folder]) => folder) };
  }

  /** 删除自己建立的目录；重试后仍删不掉，就把现场一起报出来。 */
  async remove(path, options) {
    try {
      await removeDirectory(path, options);
    } catch (error) {
      throw new Error(`${error.message}. ${this.leftovers()}`, { cause: error });
    }
  }

  /** 与「设置 → 应用」一致：卸载器把自己复制到临时目录后立刻返回，等程序目录消失才算完成。 */
  async uninstall() {
    assert.equal(runSilently(this.paths.uninstaller), 0, 'The uninstaller failed to start.');
    await waitUntil(
      () => !existsSync(this.paths.directory),
      () => `The program directory was not removed. ${this.leftovers()}`
    );
    await waitUntil(() => readInstallation(PRODUCT).registration === null, 'The app is still registered.');
    this.expectNotInstalled();
  }

  expectNotInstalled() {
    assert.deepEqual(readInstallation(PRODUCT), { registration: null, shortcuts: [] });
    assert.ok(!existsSync(this.paths.executable), 'The app executable must not exist.');
  }

  /** 结束应用时等不到 WebView2 退出会抛错，防火墙规则与调试策略仍要撤掉。 */
  async cleanUp() {
    try {
      if (this.app) await this.kill();
    } finally {
      this.unblock?.();
      this.unblock = null;
      this.disableDebugging?.();
      this.disableDebugging = null;
    }
  }
}

async function firstInstall(run) {
  const { older } = run.options;
  await run.step('install.interruptedFirstInstallIsNotUsable', ['US-010 AC#5'], async () => {
    const interrupted = await interruptInstaller(older, run.paths.directory);
    run.expectNotInstalled();
    return interrupted;
  });
  await run.step('install.retryCompletes', ['US-010 AC#2', 'US-010 AC#5'], async () => {
    assert.equal(runSilently(older), 0, 'The installer failed.');
    const installed = await run.expectInstalled(installerVersion(older));
    run.olderSha256 = installed.executableSha256;
    return installed;
  });
}

async function offlineFirstLaunch(run) {
  await run.step('launch.offlineFirstLaunch', ['US-010 AC#3', 'US-011 AC#1'], async () => {
    assert.ok(!existsSync(run.paths.data), 'The first launch must start without application data.');
    const blocked = [run.paths.executable, ...webviewExecutables()];
    run.unblock = blockOutbound(blocked);
    const page = await run.launch();
    const network = await probeNetwork(page);
    assert.equal(network.reached, false, 'The app reached the network while it had to be offline.');
    const webviews = runningWebviews(run.app.child.pid);
    assert.ok(webviews.length > 0, 'No WebView2 process belongs to the app.');
    const lower = blocked.map(path => path.toLowerCase());
    assert.ok(
      webviews.every(path => lower.includes(path.toLowerCase())),
      `A WebView2 process was not blocked: ${webviews.join(', ')}`
    );
    const identity = await readPageIdentity(page);
    assert.equal(identity.origin, ORIGIN);
    const entry = builtEntry(readText(join(run.options.web, 'index.html')));
    assert.deepEqual(identity.scripts, [entry], 'The app does not run this build.');
    assert.equal(identity.entrySha256, await sha256File(join(run.options.web, entry)));
    await createSampleData(page);
    await run.screenshot('offline-first-launch');
    return { network, webviews: webviews.map(path => basename(dirname(path))), identity };
  });
}

async function refuseWhileRunning(run) {
  await run.step('guard.runningAppBlocksInstallerAndUninstaller', ['US-012 AC#2', 'US-012 AC#4'], async () => {
    const upgrade = runSilently(run.options.newer);
    const uninstall = runSilently(run.paths.uninstaller, { inPlace: run.paths.directory });
    assert.deepEqual({ upgrade, uninstall }, { upgrade: REFUSED, uninstall: REFUSED });
    await run.expectInstalled(installerVersion(run.options.older), run.olderSha256);
    await readSampleData(run.app.page);
    return { upgrade, uninstall };
  });
  await run.step('exit.unsavedDocumentAsksFirst', ['US-012 AC#2'], async () => {
    const draft = 'unsaved lifecycle draft';
    const { page, child } = run.app;
    await startUnsavedDraft(page, draft);
    requestClose(child.pid);
    await cancelUnsavedExit(page, draft);
    assert.equal(child.exitCode, null, 'Cancelling must keep the app running.');
    requestClose(child.pid);
    await discardUnsavedExit(page);
    return run.waitForExit();
  });
  await run.step('exit.savingUnsavedDocumentThenQuits', ['US-012 AC#2'], async () => {
    const page = await run.launch();
    await startUnsavedDraft(page, SAVED_ON_EXIT.body);
    requestClose(run.app.child.pid);
    await saveUnsavedExit(page, SAVED_ON_EXIT.file);
    const exit = await run.waitForExit();
    await expectDesktopFiles(await run.launch(), { present: [SAVED_ON_EXIT.file] });
    await run.screenshot('saved-on-exit');
    await run.close();
    assert.equal(run.copiesOf(Buffer.from(SAVED_ON_EXIT.body)), 1, 'The saved document is not in the workspace.');
    return exit;
  });
  await run.step('exit.waitsForRunningWrite', ['US-012 AC#2'], async () => {
    const batch = importBatch();
    // 只看大小，不打开应用正在写的文件。
    const written = () => run.fileBodies().filter(path => sizeOf(path) === batch[0].buffer.length).length;
    const page = await run.launch();
    assert.equal(written(), 0, 'The workspace already holds files of the batch size.');
    // 总量超过 Playwright 直接传内存数据的上限，先落到临时目录再选路径。
    const source = mkdtempSync(join(tmpdir(), 'aiao-running-write-'));
    for (const { name, buffer } of batch) writeFileSync(join(source, name), buffer);
    await startImport(
      page,
      batch.map(({ name }) => join(source, name))
    );
    let before = 0;
    await waitUntil(() => (before = written()) > 0, 'The import never started writing.', { interval: 5 });
    requestClose(run.app.child.pid);
    assert.ok(before < batch.length, 'The import finished before the app was asked to quit.');
    const exit = await run.waitForExit();
    rmSync(source, { recursive: true });
    for (const { name, buffer } of batch) assert.equal(run.copiesOf(buffer), 1, `Quitting cut ${name} short.`);
    await expectDesktopFiles(await run.launch(), { present: batch.map(({ name }) => name) });
    await run.screenshot('import-survived-exit');
    await run.close();
    return { ...exit, files: batch.length, writtenWhenAskedToQuit: before };
  });
}

async function relaunchOnline(run) {
  await run.step('launch.relaunchReadsBack', ['US-010 AC#4', 'US-011 AC#1'], async () => {
    run.unblock();
    run.unblock = null;
    const page = await run.launch();
    // 同一个探针此时必须能联网，否则断网那一步什么也没证明。
    const network = await probeNetwork(page);
    assert.equal(network.reached, true, `The network probe never works: ${network.error}`);
    await readSampleData(page);
    await run.screenshot('relaunch');
    return { network, ...(await run.close()) };
  });
  await run.step('workspace.fileBytesOnDisk', ['US-011 AC#1'], async () => {
    run.saved = await snapshotDirectory(run.paths.workspace);
    const bytes = Buffer.byteLength(SAMPLE.body);
    const bodies = Object.entries(run.saved).filter(([, file]) => file.bytes === bytes);
    assert.ok(
      bodies.some(([path]) => readText(join(run.paths.workspace, path)) === SAMPLE.body),
      'The sample file body is not in the native workspace.'
    );
    return { files: Object.keys(run.saved).length };
  });
}

async function upgrade(run) {
  const { older, newer } = run.options;
  await run.step('upgrade.interruptedKeepsPreviousVersion', ['US-010 AC#5', 'US-012 AC#4'], async () => {
    const interrupted = await interruptInstaller(newer, run.paths.directory);
    const { registration } = readInstallation(PRODUCT);
    assert.equal(registration?.version, installerVersion(older), 'An unfinished upgrade changed the version.');
    assert.equal(
      await sha256File(run.paths.executable),
      run.olderSha256,
      'An unfinished upgrade damaged the installed executable.'
    );
    assert.deepEqual(await snapshotDirectory(run.paths.workspace), run.saved);
    await run.reopen('after-interrupted-upgrade');
    return interrupted;
  });
  await run.step('upgrade.retryKeepsWorkspace', ['US-012 AC#1', 'US-012 AC#4'], async () => {
    run.saved = await snapshotDirectory(run.paths.workspace);
    assert.equal(runSilently(newer), 0, 'The upgrade failed.');
    const installed = await run.expectInstalled(installerVersion(newer));
    assert.notEqual(installed.executableSha256, run.olderSha256, 'The upgrade did not replace the executable.');
    assert.deepEqual(await snapshotDirectory(run.paths.workspace), run.saved);
    run.newerSha256 = installed.executableSha256;
    await run.reopen('after-upgrade');
    return installed;
  });
}

async function uninstallAndReinstall(run) {
  await run.step('uninstall.keepsWorkspace', ['US-012 AC#5'], async () => {
    run.saved = await snapshotDirectory(run.paths.workspace);
    await run.uninstall();
    assert.deepEqual(await snapshotDirectory(run.paths.workspace), run.saved, 'Uninstalling changed the workspace.');
    return { retainedFiles: Object.keys(run.saved).length };
  });
  await run.step('reinstall.readsRetainedWorkspace', ['US-012 AC#7'], async () => {
    assert.equal(runSilently(run.options.newer), 0, 'The reinstall failed.');
    const installed = await run.expectInstalled(installerVersion(run.options.newer), run.newerSha256);
    assert.deepEqual(await snapshotDirectory(run.paths.workspace), run.saved);
    await run.reopen('after-reinstall');
    return installed;
  });
}

async function removeOwnInstallation(run) {
  assert.equal(runSilently(run.paths.uninstaller, { inPlace: run.paths.directory }), 0);
  for (const path of [run.paths.directory, run.paths.data]) await run.remove(path);
}

export const describeInstaller = async path => ({
  name: basename(path),
  version: installerVersion(path),
  bytes: lstatSync(path).size,
  sha256: await sha256File(path)
});

/**
 * 在干净的 Windows 账户上按顺序跑完各阶段并写出回执；失败也写，附截图。结束时删除自己建立的安装与数据。
 *
 * @param {Lifecycle} run
 * @param {object} description 回执里说明本次验收的字段：stories、scope、installers
 * @param {readonly ((run: Lifecycle) => Promise<void>)[]} phases
 */
export async function runAcceptance(run, description, phases) {
  assert.equal(process.platform, 'win32', 'This acceptance runs on Windows.');
  const machine = readMachine();
  assert.ok(machine.administrator, 'Debugging policy and firewall rules need an administrator.');
  // 预检：已有同名安装或数据时拒绝，验收结束会删除自己建立的这两处。
  run.expectNotInstalled();
  for (const path of [run.paths.directory, run.paths.data])
    assert.ok(!existsSync(path), `Use a clean Windows account: ${path} already exists.`);
  mkdirSync(run.options.output, { recursive: true });
  const evidence = {
    ...description,
    date: new Date().toISOString(),
    machine: { ...machine, runnerImage: process.env.ImageVersion ?? null },
    steps: run.steps,
    passed: false
  };
  try {
    await run.prepareDebugging();
    for (const phase of phases) await phase(run);
    await removeOwnInstallation(run);
    evidence.passed = true;
  } catch (error) {
    evidence.failure = error.stack;
    if (run.app?.page) await run.screenshot('failure').catch(() => undefined);
    throw error;
  } finally {
    writeFileSync(join(run.options.output, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, { flag: 'wx' });
    await run.cleanUp();
  }
}

async function main(argv) {
  const options = parseArguments(argv);
  const description = {
    stories: ['ADESK-US-010', 'ADESK-US-011', 'ADESK-US-012'],
    scope:
      'Isolated unsigned debug candidates installed silently on this machine. Offline means outbound firewall blocks for the app and WebView2, not a disconnected device. Synthetic page input over CDP; window close is WM_CLOSE.',
    installers: [await describeInstaller(options.older), await describeInstaller(options.newer)]
  };
  await runAcceptance(new Lifecycle(options), description, [
    firstInstall,
    offlineFirstLaunch,
    refuseWhileRunning,
    relaunchOnline,
    upgrade,
    uninstallAndReinstall
  ]);
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.stack);
    process.exitCode = 1;
  }
}
