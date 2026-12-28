import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { chromium } from 'playwright';

import { createStaticServer } from '../web/tools/serve-static.mjs';
import { prepareMigrationFixtures, verifyMigrationWorkspace } from './migration-fixture.mjs';
import { describeInstaller, installerVersion, Lifecycle, runAcceptance } from './windows-lifecycle-acceptance.mjs';
import {
  createNote,
  expectDesktopFiles,
  expectNote,
  importTextFile,
  switchToDark
} from './windows-lifecycle-desktop.mjs';
import {
  denyAccess,
  freePort,
  readText,
  runSilently,
  sha256File,
  snapshotDirectory,
  waitUntil
} from './windows-lifecycle-system.mjs';
import {
  chooseBackup,
  confirmRestore,
  desktopDataInWebview,
  discardChosenBackup,
  exitThroughUninstallPanel,
  exportBackup,
  failToResume,
  openBrowserDesktop,
  problemCard,
  readProblem,
  refusedBackup,
  restoreError,
  resumeRetained,
  startRestore
} from './windows-recovery-desktop.mjs';

const USAGE = 'Usage: windows-recovery-acceptance.mjs <setup.exe> <built-web-directory> <new-evidence-directory>';
const NATIVE = Object.freeze({ file: 'Native-Only.txt', body: 'native workspace 🖥\r\n', note: 'native-only-note' });
const BROWSER = Object.freeze({ file: 'Browser-Only.txt', body: 'browser workspace 🌏\n', note: 'browser-only-note' });
const ARCHIVE = 'browser.aiao-backup';
const DATA_LOCATION = 'aiao-desktop:data-location';

export function parseArguments(argv) {
  assert.equal(argv.length, 3, USAGE);
  const [installer, web, output] = argv.map(value => resolve(value));
  installerVersion(installer);
  assert.ok(existsSync(join(web, 'index.html')), 'Pass the complete production web build.');
  assert.ok(!existsSync(output), 'The evidence directory already exists.');
  return { installer, web, output };
}

const MAGIC = Buffer.from('AIAO-DESKTOP-BACKUP/1\n');
const DIGEST_BYTES = 32;
const OVERSIZED_BYTES = 256 * 1024 * 1024 + 1;

/** 改写归档清单并重算清单摘要：清单本身有效，只有被改的那一处不合规。 */
export function rewriteManifest(archive, edit) {
  const start = MAGIC.length + 4;
  const end = start + archive.readUInt32LE(MAGIC.length);
  const manifest = JSON.parse(archive.subarray(start, end).toString());
  edit(manifest);
  const header = Buffer.from(JSON.stringify(manifest));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(header.length);
  const digest = createHash('sha256').update(header).digest();
  return Buffer.concat([MAGIC, length, header, archive.subarray(end, archive.length - DIGEST_BYTES), digest]);
}

/** 损坏、截断与非法路径对用户是同一件事，界面给同一句说明与下一步。 */
const DAMAGED = /invalid or damaged\. Export a new backup/u;

/** 从同一份有效备份派生的坏包，与界面必须给出的原因（US-011 AC#3 的五种情况，外加根本不是备份的文件）。 */
export function brokenArchives(archive) {
  const middle = Math.floor(archive.length / 2);
  const flipped = Buffer.from(archive);
  flipped[middle] ^= 0xff;
  return [
    { name: 'damaged', bytes: flipped, reason: DAMAGED },
    { name: 'truncated', bytes: archive.subarray(0, middle), reason: DAMAGED },
    {
      name: 'illegal-path',
      bytes: rewriteManifest(archive, manifest => (manifest.entries.at(-1).path = ['files', '..', 'escape.txt'])),
      reason: DAMAGED
    },
    { name: 'oversized', bytes: Buffer.alloc(OVERSIZED_BYTES), reason: /limited to 256 MiB\. Reduce the backup size/u },
    {
      name: 'incompatible',
      bytes: rewriteManifest(archive, manifest => (manifest.formatVersion = 2)),
      reason: /requires a matching version/u
    },
    { name: 'not-a-backup', bytes: Buffer.from('plain text, not a backup'), reason: DAMAGED }
  ];
}

/** 登记库里的全部记录；没有登记库时为空。 */
export function readRegistry(workspace) {
  const path = join(workspace, 'workspace-state.sqlite');
  if (!existsSync(path)) return { records: {}, retained: false };
  using db = new DatabaseSync(path, { readOnly: true });
  const rows = db.prepare('SELECT key, value FROM workspace_metadata').all();
  const retained = db.prepare('SELECT count(*) AS n FROM retained_for_reinstall').get().n > 0;
  return { records: Object.fromEntries(rows.map(({ key, value }) => [key, JSON.parse(value)])), retained };
}

/** 磁盘上的数据库代际名（去掉 -wal / -shm / -journal）。 */
export const databaseGenerations = names =>
  [...new Set(names.map(name => name.replace(/-(wal|shm|journal)$/u, '')))].sort();

class Recovery extends Lifecycle {
  /** 浏览器 profile、备份、迁移夹具与工作区副本；不进证据目录。 */
  scratch = mkdtempSync(join(tmpdir(), 'aiao-recovery-'));
  allow = null;

  generations = () => databaseGenerations(readdirSync(join(this.paths.workspace, 'rx-data')));

  /** 撤销 denyAccess，恢复读写。 */
  restoreAccess() {
    this.allow?.();
    this.allow = null;
  }

  /** 文件体确实以给定字节落在工作区里。 */
  expectBody(text) {
    const root = join(this.paths.workspace, 'rx-files');
    const bytes = Buffer.from(text);
    const found = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .some(entry => readFileSync(join(entry.parentPath, entry.name)).equals(bytes));
    assert.ok(found, `No file body in the native workspace holds ${JSON.stringify(text)}.`);
  }

  async install() {
    assert.equal(runSilently(this.options.installer), 0, 'The installer failed.');
    return this.expectInstalled(installerVersion(this.options.installer));
  }

  async cleanUp() {
    this.restoreAccess();
    await this.browser?.close();
    this.server?.close();
    await super.cleanUp();
    rmSync(this.scratch, { recursive: true, force: true });
  }
}

/** 同一台机器上的浏览器版：正式网页由本机静态服务托管，用系统自带的 Edge 打开，数据在它自己的 profile 里。 */
async function browserWorkspace(run) {
  await run.step('browser.exportBackup', ['US-011 AC#2'], async () => {
    const port = await freePort();
    run.server = createStaticServer({ root: run.options.web }).listen(port, '127.0.0.1');
    await once(run.server, 'listening');
    run.browserOrigin = `http://127.0.0.1:${port}`;
    run.browser = await chromium.launchPersistentContext(join(run.scratch, 'edge-profile'), {
      channel: 'msedge',
      viewport: { width: 1440, height: 900 },
      locale: 'en-US'
    });
    const page = await openBrowserDesktop(run.browser, run.browserOrigin);
    await importTextFile(page, BROWSER.file, BROWSER.body);
    await createNote(page, BROWSER.note, 'On This Browser');
    await switchToDark(page);
    run.archive = join(run.scratch, ARCHIVE);
    await exportBackup(page, run.archive);
    await page.close();
    return {
      browser: run.browser.browser()?.version() ?? null,
      origin: run.browserOrigin,
      archiveSha256: await sha256File(run.archive)
    };
  });
}

async function nativeWorkspace(run) {
  await run.step('native.createWorkspace', ['US-011 AC#1'], async () => {
    const installed = await run.install();
    const page = await run.launch();
    await importTextFile(page, NATIVE.file, NATIVE.body);
    await createNote(page, NATIVE.note, 'On This Device');
    await run.close();
    run.expectBody(NATIVE.body);
    assert.deepEqual(readRegistry(run.paths.workspace), { records: {}, retained: false });
    return installed;
  });
}

const expectNative = async page => {
  await expectDesktopFiles(page, { present: [NATIVE.file], absent: [BROWSER.file] });
  await expectNote(page, NATIVE.note);
};

/** 去掉夹具里的故障触发器：同一个工作区原地重试。 */
function unblockMigration(workspace) {
  const path = join(workspace, 'rx-data', 'aiao-desktop.sqlite');
  using db = new DatabaseSync(path);
  db.exec('DROP TRIGGER aiao_qa_block_migration; PRAGMA wal_checkpoint(TRUNCATE)');
}

/** 登录后不等桌面就绪：迁移从这里开始。 */
const startLogin = page => page.locator('#lock .lk-pw').click({ timeout: 60_000 });

/**
 * 从旧 schema 的工作区启动，新代际的库一出现就结束进程。迁移可能抢先完成，那一次不算数，换一份新的副本再来。
 * 返回用了几次，以及被中断的是哪个代际。
 */
async function killDuringMigration(run) {
  const { workspace } = run.paths;
  for (let attempt = 1; attempt <= 5; attempt++) {
    rmSync(workspace, { recursive: true });
    cpSync(join(run.scratch, 'migration-fixtures', 'retry'), workspace, { recursive: true });
    const before = run.generations();
    await run.launch(startLogin);
    await waitUntil(() => run.generations().length > before.length, 'The migration never started.', { interval: 2 });
    await run.kill();
    const finished = readRegistry(workspace).records[DATA_LOCATION]?.active;
    if (!finished) return { attempt, partial: run.generations().filter(name => !before.includes(name)) };
    console.log(`  the migration finished before attempt ${attempt} was killed`);
  }
  return assert.fail('The migration always finished before it could be killed.');
}

async function migration(run) {
  const { workspace } = run.paths;
  const kept = join(run.scratch, 'workspace-before-migration');
  await run.step('migration.failureKeepsOldWorkspace', ['US-012 AC#3'], async () => {
    const fixtures = join(run.scratch, 'migration-fixtures');
    run.fixture = prepareMigrationFixtures(workspace, fixtures);
    cpSync(workspace, kept, { recursive: true });
    rmSync(workspace, { recursive: true });
    cpSync(join(fixtures, 'blocked'), workspace, { recursive: true });
    const page = await run.launch(problemCard);
    const problem = await readProblem(page);
    assert.equal(problem.title, 'The workspace upgrade could not finish');
    assert.match(problem.advice, /Free up disk space, then reload/u);
    await run.screenshot('migration-failed');
    await run.close();
    return { problem, disk: verifyMigrationWorkspace(workspace, run.fixture, 'blocked') };
  });
  await run.step('migration.retryInPlaceSucceeds', ['US-012 AC#3', 'US-012 AC#4'], async () => {
    unblockMigration(workspace);
    const base = await sha256File(join(workspace, 'rx-data', 'aiao-desktop.sqlite'));
    const page = await run.launch();
    await expectNative(page);
    await run.screenshot('migration-retried');
    await run.close();
    return verifyMigrationWorkspace(workspace, run.fixture, 'same-workspace-retry', base);
  });
  await run.step('migration.killedHalfwayRecovers', ['US-012 AC#4'], async () => {
    const killed = await killDuringMigration(run);
    assert.equal(killed.partial.length, 1, 'The killed migration left no unfinished generation.');
    const page = await run.launch();
    await expectNative(page);
    await run.screenshot('after-killed-migration');
    await run.close();
    // 只剩原库与一个新代际，原库字节不变；被中断的那一份已经清掉。
    const disk = verifyMigrationWorkspace(workspace, run.fixture, 'retry');
    assert.ok(!run.generations().includes(killed.partial[0]), 'The unfinished generation was not cleaned up.');
    return { ...killed, disk };
  });
  // 后面的步骤回到迁移前的工作区，不建立在夹具之上。
  rmSync(workspace, { recursive: true });
  cpSync(kept, workspace, { recursive: true });
}

async function brokenBackups(run) {
  await run.step('import.brokenPackagesAreRefused', ['US-011 AC#3'], async () => {
    const before = { registry: readRegistry(run.paths.workspace), generations: run.generations() };
    const page = await run.launch();
    const refused = {};
    for (const { name, bytes, reason } of brokenArchives(readFileSync(run.archive))) {
      const path = join(run.scratch, `${name}.aiao-backup`);
      writeFileSync(path, bytes, { flag: 'wx' });
      refused[name] = await refusedBackup(page, path);
      assert.match(refused[name], reason, `Unexpected reason for the ${name} backup.`);
      rmSync(path);
    }
    await run.screenshot('broken-backup');
    await expectNative(page);
    await run.close();
    assert.deepEqual({ registry: readRegistry(run.paths.workspace), generations: run.generations() }, before);
    return { refused };
  });
}

async function interruptedImport(run) {
  await run.step('import.permissionDeniedKeepsWorkspace', ['US-011 AC#5', 'US-011 AC#6'], async () => {
    const before = run.generations();
    const page = await run.launch();
    await chooseBackup(page, run.archive, run.browserOrigin);
    run.allow = denyAccess(run.paths.workspace, 'WD,AD');
    await startRestore(page);
    const error = await restoreError(page);
    await run.screenshot('import-denied');
    run.restoreAccess();
    await expectNative(page);
    await run.close();
    // 重开后仍是原工作区，没有留下半成品代际。
    await expectNative(await run.launch());
    await run.close();
    const { records } = readRegistry(run.paths.workspace);
    assert.equal(records[DATA_LOCATION]?.active ?? null, null, 'The failed import switched the workspace.');
    assert.deepEqual(run.generations(), before, 'The failed import left a generation behind.');
    return { error };
  });
  await run.step('import.killedHalfwayKeepsWorkspace', ['US-011 AC#5'], async () => {
    const before = run.generations();
    const page = await run.launch();
    await chooseBackup(page, run.archive, run.browserOrigin);
    await startRestore(page);
    let partial = [];
    await waitUntil(
      () => (partial = run.generations().filter(name => !before.includes(name))).length > 0,
      'The import never started writing a new generation.',
      { interval: 5 }
    );
    await run.kill();
    const registry = readRegistry(run.paths.workspace);
    assert.equal(registry.records[DATA_LOCATION]?.active ?? null, null, 'The import finished before it was killed.');
    const reopened = await run.launch();
    await expectNative(reopened);
    await run.screenshot('after-killed-import');
    await run.close();
    assert.deepEqual(run.generations(), before, 'The unfinished generation was not cleaned up.');
    return { partial, pending: registry.records };
  });
}

async function importBackup(run) {
  await run.step('import.replacesWorkspaceAfterConfirmation', ['US-011 AC#2'], async () => {
    const page = await run.launch();
    await chooseBackup(page, run.archive, run.browserOrigin);
    await discardChosenBackup(page);
    await expectNative(page);
    await chooseBackup(page, run.archive, run.browserOrigin);
    await confirmRestore(page);
    await expectDesktopFiles(page, { present: [BROWSER.file], absent: [NATIVE.file] });
    await run.screenshot('imported');
    await run.close();
    run.expectBody(BROWSER.body);
    const reopened = await run.launch();
    await expectDesktopFiles(reopened, { present: [BROWSER.file], absent: [NATIVE.file] });
    await expectNote(reopened, BROWSER.note);
    assert.equal(await reopened.locator('html').getAttribute('data-theme'), 'dark');
    await run.close();
    return { location: readRegistry(run.paths.workspace).records[DATA_LOCATION] };
  });
  await run.step('isolation.bothWorkspacesStaySeparate', ['US-011 AC#4'], async () => {
    const [browserFile, nativeFile] = ['Browser-Later.txt', 'Native-Later.txt'];
    let web = await openBrowserDesktop(run.browser, run.browserOrigin);
    await importTextFile(web, browserFile, 'later in the browser\n');
    await web.close();
    await importTextFile(await run.launch(), nativeFile, 'later in the app\n');
    await run.close();
    const app = await run.launch();
    await expectDesktopFiles(app, { present: [BROWSER.file, nativeFile], absent: [browserFile] });
    await run.close();
    web = await openBrowserDesktop(run.browser, run.browserOrigin);
    await expectDesktopFiles(web, { present: [BROWSER.file, browserFile], absent: [nativeFile] });
    await web.close();
  });
}

async function unavailableDirectory(run) {
  await run.step('workspace.deniedDirectoryIsReported', ['US-011 AC#6'], async () => {
    const before = await snapshotDirectory(run.paths.workspace);
    run.allow = denyAccess(run.paths.workspace, 'RD,WD,AD');
    const page = await run.launch(problemCard);
    const problem = await readProblem(page);
    assert.equal(problem.title, 'The installed workspace is unavailable');
    assert.deepEqual(await desktopDataInWebview(page), [], 'The app fell back to browser storage.');
    await run.screenshot('workspace-denied');
    await run.close();
    run.restoreAccess();
    assert.deepEqual(await snapshotDirectory(run.paths.workspace), before, 'The denied workspace changed.');
    await expectDesktopFiles(await run.launch(), { present: [BROWSER.file] });
    await run.close();
    return { problem };
  });
}

/** 让「打开保留的工作区」写登记失败；返回撤销函数。应用开着时也能从外部改登记库。 */
function blockResume(workspace) {
  const execute = sql => {
    using db = new DatabaseSync(join(workspace, 'workspace-state.sqlite'), { timeout: 5_000 });
    db.exec(sql);
  };
  execute(`CREATE TRIGGER aiao_qa_deny_resume BEFORE DELETE ON retained_for_reinstall
    BEGIN SELECT RAISE(ABORT, 'Aiao QA: deny resume'); END`);
  return () => execute('DROP TRIGGER aiao_qa_deny_resume');
}

async function retainAndResume(run) {
  await run.step('uninstall.retainedWorkspaceNeedsConfirmation', ['US-012 AC#5', 'US-012 AC#7'], async () => {
    const choices = await exitThroughUninstallPanel(await run.launch(), 'keep');
    await run.waitForExit();
    assert.equal(readRegistry(run.paths.workspace).retained, true, 'The workspace was not marked as retained.');
    assert.ok(
      choices.some(text => text.endsWith(` ${run.paths.workspace}`)),
      `The panel must show the folder as Explorer does: ${choices}`
    );
    await run.uninstall();
    const kept = await snapshotDirectory(run.paths.workspace);
    await run.install();
    assert.deepEqual(await snapshotDirectory(run.paths.workspace), kept);
    const allowResume = blockResume(run.paths.workspace);
    const page = await run.launch(problemCard);
    const problem = await readProblem(page);
    assert.equal(problem.title, 'Retained Workspace');
    const firstAttempt = await failToResume(page);
    assert.equal(readRegistry(run.paths.workspace).retained, true);
    await run.screenshot('resume-failed');
    allowResume();
    await resumeRetained(page);
    await expectDesktopFiles(page, { present: [BROWSER.file] });
    await expectNote(page, BROWSER.note);
    await run.close();
    assert.equal(readRegistry(run.paths.workspace).retained, false);
    return { choices, firstAttempt };
  });
}

async function eraseWorkspace(run) {
  await run.step('uninstall.confirmedDeletionOnlyRemovesWorkspace', ['US-012 AC#6'], async () => {
    // 不属于安装版工作区的两个文件：用户导出的备份，和应用数据目录旁边的其他文件。
    const outside = join(run.paths.data, '..', 'aiao-lifecycle-neighbour.txt');
    writeFileSync(outside, 'not ours\n', { flag: 'wx' });
    try {
      const archive = await sha256File(run.archive);
      await exitThroughUninstallPanel(await run.launch(), 'erase');
      await run.waitForExit();
      const left = Object.keys((await snapshotDirectory(run.paths.workspace)) ?? {});
      assert.ok(!left.some(path => /^rx-(data|files)\//u.test(path)), `Workspace data was left behind: ${left}`);
      await run.uninstall();
      assert.equal(await sha256File(run.archive), archive, 'The exported backup changed.');
      assert.equal(readText(outside), 'not ours\n');
      await run.install();
      const page = await run.launch();
      assert.deepEqual(await desktopDataInWebview(page), [], 'Desktop data outlived the deletion.');
      await expectDesktopFiles(page, { absent: [BROWSER.file, NATIVE.file] });
      // 删除之后，外部备份仍能在重装的应用里恢复。
      await chooseBackup(page, run.archive, run.browserOrigin);
      await confirmRestore(page);
      await expectDesktopFiles(page, { present: [BROWSER.file] });
      await run.close();
      return { left };
    } finally {
      rmSync(outside);
    }
  });
}

async function main(argv) {
  const options = parseArguments(argv);
  const description = {
    stories: ['ADESK-US-011', 'ADESK-US-012'],
    scope:
      'Isolated unsigned debug candidate installed silently on this machine. Backups come from the production web build in Microsoft Edge on the same machine and are chosen through the file input over CDP, not the system file dialog. The old-schema workspace is a downgraded copy (migration-fixture.mjs), not data written by an old release. Failures are injected with ACLs, SQLite triggers and process termination.',
    installers: [await describeInstaller(options.installer)]
  };
  await runAcceptance(new Recovery(options), description, [
    browserWorkspace,
    nativeWorkspace,
    migration,
    brokenBackups,
    interruptedImport,
    importBackup,
    unavailableDirectory,
    retainAndResume,
    eraseWorkspace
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
