import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import windowsPair from '../../requirements/evidence/2026-12-06/windows-cross-schema-current-startup-handoff.json' with { type: 'json' };
import previousWindowsPair from '../../requirements/evidence/2026-12-06/windows-cross-schema-maps-streamline-handoff.json' with { type: 'json' };
import schemaSnapshot from '../web/src/app/data/schema-fingerprint.snapshot.json' with { type: 'json' };
import { lofiLoopBytes } from '../web/src/app/disk/formats/lofi-loop.ts';
import { stubFile } from '../web/src/app/disk/formats/stubs.ts';
import {
  captureCrossSchemaSource,
  prepareMigrationFixtures,
  verifyCrossSchemaUpgrade,
  verifyMacCrossSchema,
  verifyMigrationWorkspace
} from './migration-fixture.mjs';

const generation = '0123456789ab';
const layout = (data, files) => ({
  data,
  files,
  dbName: `${data}/aiao-desktop.sqlite`,
  bodies: `${files}/aiao-desktop-files`,
  activeDb: `${data}/aiao-desktop-${generation}.sqlite`,
  activeBodies: `${files}/aiao-desktop-files-${generation}`
});
const current = layout('rx-data', 'rx-files');
/** 归档的 0.1.0 到 0.1.2 候选写的是改名之前的目录。 */
const archived = layout('rxdb-data', 'rxdb-files');

function fixture(
  t,
  { id = 'io.aiao.desktop.workspace-test', active = false, version = schemaSnapshot.version, paths = current } = {}
) {
  const root = mkdtempSync(join(tmpdir(), 'adesk-migration-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, id, 'workspace');
  mkdirSync(join(source, paths.data), { recursive: true });
  mkdirSync(join(source, paths.bodies), { recursive: true });
  writeFileSync(join(source, paths.bodies, 'fixture.bin'), 'Only synthetic content.');
  using registry = new DatabaseSync(join(source, 'workspace-state.sqlite'));
  registry.exec(`CREATE TABLE workspace_metadata(key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE retained_for_reinstall(id INTEGER PRIMARY KEY);`);
  if (active) registry.exec(`INSERT INTO workspace_metadata VALUES ('aiao-desktop:data-location', '{}');`);
  using db = new DatabaseSync(join(source, paths.dbName));
  db.exec(`CREATE TABLE "desktop$system_preference" (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO "desktop$system_preference" VALUES ('schema:desktop', '{"version":${version},"build":"fixture","upgradedAt":1}'),
      ('windows:layout:finder', '{"home":"stevejobs"}'), ('system:settings', '{"appearance":"dark"}');
    CREATE TABLE "desktop$desktop_file" (id TEXT PRIMARY KEY,name TEXT,type TEXT,parentId TEXT,content_id TEXT);
    INSERT INTO "desktop$desktop_file" VALUES ('users','Users','folder',NULL,NULL),
      ('home','stevejobs','folder','users',NULL),('probe','Native-Only.txt','file','home','body');
    CREATE TABLE "storage$storage_file_meta" (id TEXT PRIMARY KEY,opfs_path TEXT);
    INSERT INTO "storage$storage_file_meta" VALUES ('body','fixture.bin');`);
  return { source, root };
}

function migrationRecord(db) {
  return db
    .prepare(
      `SELECT json_extract(value, '$.version') AS version
    FROM "desktop$system_preference" WHERE key='schema:desktop'`
    )
    .get().version;
}

function checkFixtures(t, version, paths) {
  const { root, source } = fixture(t, { version, paths });
  const before = readFileSync(join(source, paths.dbName));
  const output = join(root, 'output');
  const report = prepareMigrationFixtures(source, output);
  assert.deepEqual(readFileSync(join(source, paths.dbName)), before);
  assert.equal(report.fromVersion, version);
  assert.equal(report.fixtureVersion, 2026112101);
  assert.equal(report.windowsRuntime, 'not-run');
  assert.notEqual(report.blockedDbSha256, report.retryDbSha256);
  for (const name of ['blocked', 'retry']) {
    using db = new DatabaseSync(join(output, name, paths.dbName));
    assert.equal(migrationRecord(db), 2026112101);
    assert.equal(db.prepare(`SELECT name FROM "desktop$desktop_file" WHERE id='home'`).get().name, 'prasenjit');
    assert.equal(readFileSync(join(output, name, paths.bodies, 'fixture.bin'), 'utf8'), 'Only synthetic content.');
    const bump = () =>
      db
        .prepare(
          `UPDATE "desktop$system_preference" SET value=json_set(value, '$.version', ?)
      WHERE key='schema:desktop'`
        )
        .run(version);
    if (name === 'blocked') assert.throws(bump, /block migration record/u);
    else assert.doesNotThrow(bump);
  }
  assert.throws(() => prepareMigrationFixtures(source, output), /exist/u);
}

test('当前 schema 生成两个旧库，不改原库且只有失败夹具阻断迁移记录', t => {
  checkFixtures(t, schemaSnapshot.version, current);
});

test('已归档候选的历史 schema 与旧目录名仍可复现', t => {
  checkFixtures(t, 2026120101, archived);
});

test('两套目录名只能有完整的一套：都在、都不在、各在一半都明说，不猜哪一套是活动的', t => {
  const rejects = (source, message) =>
    assert.throws(() => prepareMigrationFixtures(source, join(source, '..', '..', 'output')), message);
  const both = fixture(t).source;
  mkdirSync(join(both, archived.data));
  rejects(both, /Both rx-data\/rx-files and rxdb-data\/rxdb-files exist/u);
  const neither = fixture(t).source;
  rmSync(join(neither, current.data), { recursive: true });
  rmSync(join(neither, current.files), { recursive: true });
  rejects(neither, /Expected rx-data with rx-files, or rxdb-data with rxdb-files/u);
  const half = fixture(t, { paths: archived }).source;
  rmSync(join(half, archived.files), { recursive: true });
  rejects(half, /Expected rx-data with rx-files, or rxdb-data with rxdb-files/u);
});

test('旧目录名位置上的普通文件不是数据，照常读现名目录', t => {
  const { root, source } = fixture(t);
  for (const name of [archived.data, archived.files]) writeFileSync(join(source, name), 'marker');
  const output = join(root, 'output');
  assert.equal(prepareMigrationFixtures(source, output).fromVersion, schemaSnapshot.version);
  assert.equal(readFileSync(join(output, 'retry', archived.data), 'utf8'), 'marker');
});

test('即使版本号匹配也拒绝不完整的版本记录', t => {
  const { source, root } = fixture(t, { version: 2026120101 });
  {
    using db = new DatabaseSync(join(source, current.dbName));
    db.exec(`UPDATE "desktop$system_preference" SET value='{"version":2026120101}' WHERE key='schema:desktop'`);
  }
  assert.throws(() => prepareMigrationFixtures(source, join(root, 'output')), /schema/u);
});

test('拒绝正式标识、已迁移源、残留 WAL、目录链接以及把夹具写回源', t => {
  const { root, source } = fixture(t);
  const output = join(root, 'output');
  assert.throws(() => prepareMigrationFixtures(fixture(t, { id: 'io.aiao.desktop' }).source, output), /isolated/u);
  assert.throws(() => prepareMigrationFixtures(fixture(t, { active: true }).source, output), /registry/u);
  assert.throws(() => prepareMigrationFixtures(fixture(t, { version: 123 }).source, output), /schema/u);
  assert.throws(() => prepareMigrationFixtures(source, join(source, 'nested')), /outside/u);
  const wal = join(source, `${current.dbName}-wal`);
  writeFileSync(wal, 'pending');
  assert.throws(() => prepareMigrationFixtures(source, output), /WAL/u);
  rmSync(wal);
  symlinkSync(join(source, current.bodies, 'fixture.bin'), join(source, current.bodies, 'link.bin'));
  assert.throws(() => prepareMigrationFixtures(source, output), /regular/u);
});

function lifecycleFixture(t) {
  const { root, source } = fixture(t);
  const output = join(root, 'output');
  const report = prepareMigrationFixtures(source, output);
  const parent = join(root, 'scenario', report.candidateId);
  mkdirSync(parent, { recursive: true });
  return { report, output, workspace: join(parent, 'workspace') };
}

function activate(workspace, version, paths = current) {
  cpSync(join(workspace, paths.dbName), join(workspace, paths.activeDb));
  cpSync(join(workspace, paths.bodies), join(workspace, paths.activeBodies), { recursive: true });
  using data = new DatabaseSync(join(workspace, paths.activeDb));
  data.exec(`UPDATE "desktop$desktop_file" SET name='stevejobs' WHERE id='home'`);
  data
    .prepare(`UPDATE "desktop$system_preference" SET value=json_set(value, '$.version', ?) WHERE key='schema:desktop'`)
    .run(version);
  using registry = new DatabaseSync(join(workspace, 'workspace-state.sqlite'));
  registry
    .prepare('INSERT INTO workspace_metadata VALUES (?, ?)')
    .run('aiao-desktop:data-location', JSON.stringify({ version: 1, active: generation, previous: null }));
}

test('失败取证要求原库与文稿不变、登记为空、没有残留代际', t => {
  const { report, output, workspace } = lifecycleFixture(t);
  cpSync(join(output, 'blocked'), workspace, { recursive: true });
  const before = readFileSync(join(workspace, current.dbName));
  const evidence = verifyMigrationWorkspace(workspace, report, 'blocked');
  assert.equal(evidence.base.schema, report.fixtureVersion);
  assert.equal(evidence.base.dbSha256, report.blockedDbSha256);
  assert.equal(evidence.active, null);
  assert.equal(evidence.runtime, 'not-verified');
  assert.deepEqual(readFileSync(join(workspace, current.dbName)), before);
  writeFileSync(join(workspace, `${current.activeDb}-wal`), 'residual');
  assert.throws(() => verifyMigrationWorkspace(workspace, report, 'blocked'), /generation/u);
  rmSync(join(workspace, `${current.activeDb}-wal`));
  {
    using registry = new DatabaseSync(join(workspace, 'workspace-state.sqlite'));
    registry.exec(`INSERT INTO workspace_metadata VALUES ('aiao-desktop:restore-pending', '{}')`);
  }
  assert.throws(() => verifyMigrationWorkspace(workspace, report, 'blocked'), /registry/u);
});

test('成功取证要求登记切到唯一新代际，两个数据库与探针内容均符合预期', t => {
  const { report, output, workspace } = lifecycleFixture(t);
  cpSync(join(output, 'retry'), workspace, { recursive: true });
  assert.throws(() => verifyMigrationWorkspace(workspace, report, 'retry'), /registry/u);
  activate(workspace, report.fromVersion);
  const checked = verifyMigrationWorkspace(workspace, report, 'retry');
  assert.equal(checked.base.home, 'prasenjit');
  assert.equal(checked.active.home, 'stevejobs');
  assert.equal(checked.active.schema, report.fromVersion);
  assert.equal(checked.active.probeBodySha256, report.probeBodySha256);
  const body = join(workspace, current.activeBodies, 'fixture.bin');
  writeFileSync(body, 'Changed body.');
  assert.throws(() => verifyMigrationWorkspace(workspace, report, 'retry'), /probe body/u);
  rmSync(body);
  symlinkSync(join(workspace, current.bodies, 'fixture.bin'), body);
  assert.throws(() => verifyMigrationWorkspace(workspace, report, 'retry'), /regular/u);
});

test('原地移除触发器后，以重新启动前独立记录的基础库摘要为准', t => {
  const { report, output, workspace } = lifecycleFixture(t);
  cpSync(join(output, 'blocked'), workspace, { recursive: true });
  {
    using db = new DatabaseSync(join(workspace, current.dbName));
    db.exec('DROP TRIGGER aiao_qa_block_migration; PRAGMA wal_checkpoint(TRUNCATE)');
  }
  const afterRemoval = createHash('sha256')
    .update(readFileSync(join(workspace, current.dbName)))
    .digest('hex');
  activate(workspace, report.fromVersion);
  assert.throws(() => verifyMigrationWorkspace(workspace, report, 'same-workspace-retry'), /digest/u);
  assert.throws(
    () => verifyMigrationWorkspace(workspace, report, 'same-workspace-retry', report.blockedDbSha256),
    /digest/u
  );
  assert.equal(
    verifyMigrationWorkspace(workspace, report, 'same-workspace-retry', afterRemoval.toUpperCase()).base.dbSha256,
    afterRemoval
  );
  writeFileSync(join(workspace, `${current.dbName}-journal`), 'uncommitted');
  assert.throws(() => verifyMigrationWorkspace(workspace, report, 'same-workspace-retry', afterRemoval), /journal/u);
});

function crossSchemaFixture(t) {
  const { source } = fixture(t, { version: 2026120101, paths: archived });
  const pin = {
    identity: 'io.aiao.desktop.workspace-test',
    candidates: [
      { version: '0.1.1', schema: 2026120101, installer: { sha256: 'a'.repeat(64) } },
      { version: '0.1.2', schema: 2026120502, installer: { sha256: 'b'.repeat(64) } }
    ]
  };
  return { source, pin };
}

test('真实跨库验收按旧版关机时基线取证，再核对新版的独立代际、文稿和外观', t => {
  const { source, pin } = crossSchemaFixture(t);
  const bytes = readFileSync(join(source, archived.dbName));
  const baseline = captureCrossSchemaSource(source, pin);
  assert.equal(baseline.base.schema, 2026120101);
  assert.equal(baseline.base.appearance, 'dark');
  assert.equal(baseline.base.dbSha256, createHash('sha256').update(bytes).digest('hex'));
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, baseline), /registry/u);
  activate(source, 2026120502, archived);
  const result = verifyCrossSchemaUpgrade(source, pin, baseline);
  assert.deepEqual(result.base, baseline.base);
  assert.equal(result.active.schema, 2026120502);
  assert.equal(result.active.appearance, 'dark');
  assert.equal(result.active.probeBodySha256, result.base.probeBodySha256);
  assert.equal(result.generation, generation);
  assert.equal(result.runtime, 'not-verified');
  assert.deepEqual(readFileSync(join(source, archived.dbName)), bytes);
  assert.throws(() => captureCrossSchemaSource(source, pin), /registry/u);
});

test('跨库验收认当前数据版本与归档候选的版本，基线取证后目录改了名也能复核，拒绝其他目标版本', t => {
  const { source, pin } = crossSchemaFixture(t);
  const pinTo = schema => ({ ...pin, candidates: [pin.candidates[0], { ...pin.candidates[1], schema }] });
  assert.throws(() => captureCrossSchemaSource(source, pinTo(schemaSnapshot.version + 1)), /schema/u);
  const latest = pinTo(schemaSnapshot.version);
  const baseline = captureCrossSchemaSource(source, latest);
  renameSync(join(source, archived.data), join(source, current.data));
  renameSync(join(source, archived.files), join(source, current.files));
  activate(source, schemaSnapshot.version);
  assert.equal(verifyCrossSchemaUpgrade(source, latest, baseline).active.schema, schemaSnapshot.version);
});

test('跨库验收允许已清空的备份暂存目录，拒绝残留归档、额外集合和链接', t => {
  const { source, pin } = crossSchemaFixture(t);
  const stage = join(source, archived.files, 'aiao-desktop-backup-export');
  mkdirSync(stage);
  const baseline = captureCrossSchemaSource(source, pin);
  const archive = join(stage, 'archive');
  writeFileSync(archive, 'Uncleared staged backup');
  assert.throws(() => captureCrossSchemaSource(source, pin), /backup export staging directory/u);
  rmSync(archive);
  activate(source, 2026120502, archived);
  assert.equal(verifyCrossSchemaUpgrade(source, pin, baseline).generation, generation);
  writeFileSync(archive, 'Uncleared staged backup');
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, baseline), /backup export staging directory/u);
  rmSync(stage, { recursive: true });
  writeFileSync(stage, 'Not a directory');
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, baseline), /backup export staging directory/u);
  rmSync(stage);
  const stray = join(source, archived.files, 'unexpected-collection');
  mkdirSync(stray);
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, baseline), /Unexpected file body generation/u);
  rmSync(stray, { recursive: true });
  symlinkSync(join(source, archived.bodies), stage, 'junction');
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, baseline), /regular files and directories/u);
});

test('真实跨库验收拒绝同 schema 套件、另一个安装器指纹、旧库变化、损坏正文和外观重置', t => {
  const { source, pin } = crossSchemaFixture(t);
  const baseline = captureCrossSchemaSource(source, pin);
  const base = join(source, archived.dbName);
  const body = join(source, archived.activeBodies, 'fixture.bin');
  const originalDb = readFileSync(base);
  const wrongPin = structuredClone(pin);
  wrongPin.candidates[1].schema = 2026120101;
  assert.throws(() => captureCrossSchemaSource(source, wrongPin), /schema/u);
  activate(source, 2026120502, archived);
  wrongPin.candidates[1].schema = 2026120502;
  wrongPin.candidates[1].installer.sha256 = 'c'.repeat(64);
  assert.throws(() => verifyCrossSchemaUpgrade(source, wrongPin, baseline), /candidate/u);
  {
    using db = new DatabaseSync(base);
    db.exec(`UPDATE "desktop$system_preference" SET value='{}' WHERE key='windows:layout:finder'`);
  }
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, baseline), /base.*digest/iu);
  writeFileSync(base, originalDb);
  const originalBody = readFileSync(body);
  writeFileSync(body, 'Changed probe');
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, baseline), /probe body/u);
  writeFileSync(body, originalBody);
  {
    using db = new DatabaseSync(join(source, archived.activeDb));
    db.exec(`UPDATE "desktop$system_preference" SET value='{"appearance":"auto"}' WHERE key='system:settings'`);
  }
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, baseline), /appearance/u);
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, { ...baseline, base: undefined }), /baseline/u);
});

function addWindowsDocuments(source) {
  const extra = join(source, archived.bodies, 'other.txt');
  writeFileSync(extra, 'Unrelated synthetic document');
  using db = new DatabaseSync(join(source, archived.dbName));
  db.exec(`INSERT INTO "desktop$desktop_file" VALUES ('docs','Documents','folder','home',NULL),
    ('extra','Other.txt','file','docs','extra-body');
    INSERT INTO "storage$storage_file_meta" VALUES ('extra-body','other.txt');`);
  return extra;
}

test('Windows 升级拒绝基线之后两代同时遭篡改，以及非探针文件丢失或目录失联', t => {
  const { source, pin } = crossSchemaFixture(t);
  const original = addWindowsDocuments(source);
  const baseline = captureCrossSchemaSource(source, pin);
  assert.equal(baseline.base.bodyCount, 2);
  activate(source, 2026120502, archived);
  const migrated = join(source, archived.activeBodies, 'other.txt');
  const bytes = readFileSync(original);
  writeFileSync(original, 'Both generations changed after capture');
  writeFileSync(migrated, 'Both generations changed after capture');
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, baseline), /Base file body index/u);
  writeFileSync(original, bytes);
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, baseline), /original file body/u);
  rmSync(migrated);
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, baseline), /original file body/u);
  writeFileSync(migrated, bytes);
  using db = new DatabaseSync(join(source, archived.activeDb));
  db.exec(`UPDATE "storage$storage_file_meta" SET opfs_path='fixture.bin' WHERE id='extra-body'`);
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, baseline), /original desktop entry/u);
  db.exec(`UPDATE "storage$storage_file_meta" SET opfs_path='other.txt' WHERE id='extra-body';
    DELETE FROM "desktop$desktop_file" WHERE id='docs'`);
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, baseline), /original desktop entry/u);
});

test('Windows 重开必须使用同一升级的首轮回执，代际、文件体和目录索引都不得漂移', t => {
  const { source, pin } = crossSchemaFixture(t);
  addWindowsDocuments(source);
  const baseline = captureCrossSchemaSource(source, pin);
  activate(source, 2026120502, archived);
  const fresh = join(source, archived.activeBodies, 'fresh.txt');
  writeFileSync(fresh, 'May be added during upgrade');
  using db = new DatabaseSync(join(source, archived.activeDb));
  db.exec(`INSERT INTO "desktop$desktop_file" VALUES ('fresh','Fresh.txt','file','docs','fresh-body');
    INSERT INTO "storage$storage_file_meta" VALUES ('fresh-body','fresh.txt');`);
  const first = verifyCrossSchemaUpgrade(source, pin, baseline);
  assert.equal(first.phase, 'first');
  assert.equal(first.preservedDesktopFileRows, 5);
  const reopened = verifyCrossSchemaUpgrade(source, pin, baseline, first);
  assert.equal(reopened.phase, 'reopen');
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, baseline, reopened), /first receipt/u);
  assert.throws(
    () => verifyCrossSchemaUpgrade(source, pin, baseline, { ...first, generation: 'fedcba987654' }),
    /same generation/u
  );
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, baseline, { ...first, base: {} }), /first receipt/u);
  writeFileSync(fresh, 'Changed after first receipt');
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, baseline, first), /File bodies changed/u);
  writeFileSync(fresh, 'May be added during upgrade');
  db.exec(`UPDATE "desktop$desktop_file" SET name='RenamedFresh.txt' WHERE id='fresh'`);
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, baseline, first), /Desktop entries changed/u);
});

test('Windows CLI 将首次和重开回执绑定到独立保存的基线及安装器对原始字节', t => {
  const { root, source } = fixture(t, { version: 2026120101, paths: archived });
  const pinPath = join(root, 'pair.json');
  const beforePath = join(root, 'pre-upgrade.json');
  const firstPath = join(root, 'first.json');
  const run = (...args) =>
    spawnSync(process.execPath, [fileURLToPath(new URL('./migration-fixture.mjs', import.meta.url)), ...args], {
      encoding: 'utf8'
    });
  const writeReceipt = (path, runResult) => {
    assert.equal(runResult.status, 0, runResult.stderr);
    writeFileSync(path, runResult.stdout);
    return JSON.parse(runResult.stdout);
  };
  writeFileSync(pinPath, JSON.stringify(windowsPair));
  const before = writeReceipt(beforePath, run('capture-cross-schema', source, pinPath));
  activate(source, 2026120502, archived);
  const verify = (...args) => run('verify-cross-schema', source, pinPath, beforePath, ...args);
  const first = writeReceipt(firstPath, verify());
  const reopened = verify(firstPath);
  assert.equal(reopened.status, 0, reopened.stderr);
  const receipt = JSON.parse(reopened.stdout);
  assert.equal(receipt.phase, 'reopen');
  assert.equal(receipt.firstReceiptSha256, sha256(readFileSync(firstPath)));
  writeFileSync(beforePath, JSON.stringify(before));
  assert.match(verify(firstPath).stderr, /different installer pair or pre-upgrade baseline/u);
  writeFileSync(pinPath, JSON.stringify(windowsPair, null, 2));
  assert.match(verify(firstPath).stderr, /different installer-pair receipt/u);
  assert.equal(first.runtime, 'not-verified');
});

function addWindowsFactorySample(source, edited) {
  const old = stubFile('mp3');
  if (edited) old[old.length - 1] ^= 1;
  writeFileSync(join(source, archived.bodies, 'factory.mp3'), old);
  using db = new DatabaseSync(join(source, archived.dbName));
  db.exec(`INSERT INTO "desktop$desktop_file" VALUES ('music','Music','folder','home',NULL),
    ('factory','lofi-loop.mp3','file','music','sample');
    INSERT INTO "storage$storage_file_meta" VALUES ('sample','factory.mp3');`);
}

function replaceWindowsFactorySample(source, bytes) {
  rmSync(join(source, archived.activeBodies, 'factory.mp3'));
  writeFileSync(join(source, archived.activeBodies, 'replacement.mp3'), bytes);
  using db = new DatabaseSync(join(source, archived.activeDb));
  db.exec(`UPDATE "storage$storage_file_meta" SET opfs_path='replacement.mp3' WHERE id='sample'`);
}

function checkFactorySampleReplacement(t, approvedPair) {
  const { source, pin } = crossSchemaFixture(t);
  addWindowsFactorySample(source, false);
  const baseline = captureCrossSchemaSource(source, approvedPair);
  const otherBaseline = captureCrossSchemaSource(source, pin);
  activate(source, 2026120502, archived);
  assert.throws(() => verifyCrossSchemaUpgrade(source, approvedPair, baseline), /factory sample digest/u);
  replaceWindowsFactorySample(source, Buffer.from('Not the official sample'));
  assert.throws(() => verifyCrossSchemaUpgrade(source, approvedPair, baseline), /factory sample digest/u);
  writeFileSync(join(source, archived.activeBodies, 'replacement.mp3'), lofiLoopBytes());
  assert.equal(verifyCrossSchemaUpgrade(source, approvedPair, baseline).preservedDesktopFileRows, 5);
  assert.throws(() => verifyCrossSchemaUpgrade(source, pin, otherBaseline), /original file body/u);
  using db = new DatabaseSync(join(source, archived.activeDb));
  db.exec(`UPDATE "desktop$desktop_file" SET id='different-factory' WHERE id='factory'`);
  assert.throws(() => verifyCrossSchemaUpgrade(source, approvedPair, baseline), /original desktop entry/u);
}

test('当前 Windows 仅为锁定安装器对允许 D-28 替换样例，内容和原目录身份必须正确', t => {
  checkFactorySampleReplacement(t, windowsPair);
});

test('保留历史 Windows 安装器对的 D-28 取证能力', t => {
  checkFactorySampleReplacement(t, previousWindowsPair);
});

test('当前 Windows D-28 不接纳单独替换任一安装器的组合', t => {
  const { source } = crossSchemaFixture(t);
  addWindowsFactorySample(source, false);
  const mismatched = windowsPair.candidates.map((_, index) => {
    const pair = structuredClone(windowsPair);
    pair.candidates[index].installer.sha256 = sha256(`different installer ${index}`);
    return { pair, baseline: captureCrossSchemaSource(source, pair) };
  });
  activate(source, 2026120502, archived);
  replaceWindowsFactorySample(source, lofiLoopBytes());
  for (const { pair, baseline } of mismatched) {
    assert.throws(() => verifyCrossSchemaUpgrade(source, pair, baseline), /original file body/u);
  }
});

test('Windows 不允许 D-28 覆盖同长度但已编辑的用户音乐', t => {
  const { source } = crossSchemaFixture(t);
  addWindowsFactorySample(source, true);
  const baseline = captureCrossSchemaSource(source, windowsPair);
  activate(source, 2026120502, archived);
  assert.equal(verifyCrossSchemaUpgrade(source, windowsPair, baseline).preservedDesktopFileRows, 5);
  replaceWindowsFactorySample(source, lofiLoopBytes());
  assert.throws(() => verifyCrossSchemaUpgrade(source, windowsPair, baseline), /original file body/u);
});

const macProbes = [
  { name: 'Native Isolation 20261205.txt', parent: 'Desktop', sha256: null },
  { name: 'Update Rehearsal.txt', parent: 'Documents', sha256: null }
];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function macCrossSchemaFixture(t) {
  const { source } = fixture(t, { version: 2026120101, paths: archived });
  const bodyFiles = [
    ['desktop.txt', 'Desktop probe'],
    ['documents.txt', 'Documents probe'],
    ['factory.mp3', 'Old factory sample'],
    ['unrelated.txt', 'Other document']
  ];
  {
    using data = new DatabaseSync(join(source, archived.dbName));
    data.exec(`DELETE FROM "desktop$desktop_file" WHERE id='probe'; DELETE FROM "storage$storage_file_meta";
      UPDATE "desktop$system_preference" SET value='{"appearance":"light"}' WHERE key='system:settings';
      INSERT INTO "desktop$desktop_file" VALUES ('desktop','Desktop','folder','home',NULL),
        ('documents','Documents','folder','home',NULL),
        ('music','Music','folder','home',NULL),
        ('factory','lofi-loop.mp3','file','music','sample'),
        ('probe1','Native Isolation 20261205.txt','file','desktop','body1'),
        ('probe2','Update Rehearsal.txt','file','documents','body2'),
        ('unrelated','Other.txt','file','documents','extra');
      INSERT INTO "storage$storage_file_meta" VALUES ('body1','desktop.txt'), ('body2','documents.txt'),
        ('sample','factory.mp3'), ('extra','unrelated.txt');`);
  }
  rmSync(join(source, archived.bodies, 'fixture.bin'));
  for (const [name, text] of bodyFiles) writeFileSync(join(source, archived.bodies, name), text);
  mkdirSync(join(source, archived.files, 'aiao-desktop-backup-export'));
  const bodyIndex = bodyFiles.map(([name, text]) => [name, sha256(text)]);
  const evidence = {
    source: {
      appVersion: '0.1.0',
      registryQuickCheck: 'ok',
      active: null,
      base: {
        schema: 2026120101,
        appearance: 'light',
        databaseQuickCheck: 'ok',
        sha256: sha256(readFileSync(join(source, archived.dbName))),
        bodyCount: bodyIndex.length,
        bodyIndexSha256: sha256(JSON.stringify(bodyIndex)),
        probes: macProbes.map((probe, index) => ({ ...probe, sha256: bodyIndex[index][1] }))
      }
    },
    destinationCandidate: {
      appVersion: '0.1.2',
      bundleIdentifier: 'io.aiao.desktop.workspace-test',
      binarySha256: 'a'.repeat(64)
    },
    firstLaunchOnPriorWorkspace: { active: { schema: 2026120502 } },
    fileBodies: {
      replacedFactorySample: {
        path: 'Music/lofi-loop.mp3',
        oldSha256: sha256('Old factory sample'),
        currentSha256: sha256('New factory sample')
      }
    }
  };
  return { source, pin: Buffer.from(JSON.stringify(evidence)), evidence };
}

function activateMac(source) {
  activate(source, 2026120502, archived);
  rmSync(join(source, archived.activeBodies, 'factory.mp3'));
  writeFileSync(join(source, archived.activeBodies, 'current-factory.mp3'), 'New factory sample');
  using data = new DatabaseSync(join(source, archived.activeDb));
  data.exec(`UPDATE "storage$storage_file_meta" SET opfs_path='current-factory.mp3' WHERE id='sample'`);
}

test('Mac 真实旧库按独立回执核对空登记、迁移与重开，不依赖 Windows 夹具或暗色偏好', t => {
  const { source, pin, evidence } = macCrossSchemaFixture(t);
  const before = verifyMacCrossSchema(source, pin, 'before');
  assert.equal(before.active, null);
  assert.deepEqual(before.base, evidence.source.base);
  assert.equal(before.historicalEvidenceSha256, sha256(pin));
  assert.equal(before.runtime, 'not-verified');
  assert.throws(() => verifyMacCrossSchema(source, pin, 'first'), /registry/u);
  activateMac(source);
  const first = verifyMacCrossSchema(source, pin, 'first');
  assert.equal(first.active.generation, generation);
  assert.equal(first.active.schema, 2026120502);
  assert.deepEqual(first.active.probes, before.base.probes);
  assert.throws(() => verifyMacCrossSchema(source, pin, 'before'), /registry/u);
  {
    using data = new DatabaseSync(join(source, archived.activeDb));
    data.exec(`UPDATE "desktop$system_preference" SET value='{}' WHERE key='windows:layout:finder'`);
  }
  const reopened = verifyMacCrossSchema(source, pin, 'reopen', first);
  assert.equal(reopened.active.generation, first.active.generation);
  assert.notEqual(reopened.active.sha256, first.active.sha256);
  assert.equal(reopened.active.bodyIndexSha256, first.active.bodyIndexSha256);
  assert.equal(reopened.runtime, 'not-verified');
});

test('Mac 迁移取证拒绝基准被改、错误目录、未落盘回滚和不同轮次基线', t => {
  const { source, pin } = macCrossSchemaFixture(t);
  const oldBody = join(source, archived.bodies, 'desktop.txt');
  const original = readFileSync(oldBody);
  writeFileSync(oldBody, 'Changed probe');
  assert.throws(() => verifyMacCrossSchema(source, pin, 'before'), /historical baseline/u);
  writeFileSync(oldBody, original);
  activateMac(source);
  const first = verifyMacCrossSchema(source, pin, 'first');
  assert.throws(() => verifyMacCrossSchema(source, pin, 'reopen', { ...first, phase: 'before' }), /first receipt/u);
  assert.throws(
    () =>
      verifyMacCrossSchema(source, pin, 'reopen', {
        ...first,
        active: { ...first.active, generation: 'f'.repeat(12) }
      }),
    /stayed on the same generation/u
  );
  writeFileSync(join(source, archived.activeBodies, 'extra.txt'), 'Different body index');
  assert.throws(() => verifyMacCrossSchema(source, pin, 'reopen', first), /file bodies changed/iu);
  rmSync(join(source, archived.activeBodies, 'extra.txt'));
  {
    using data = new DatabaseSync(join(source, archived.activeDb));
    data.exec(`UPDATE "desktop$desktop_file" SET "parentId"='desktop' WHERE id='probe2'`);
  }
  assert.throws(() => verifyMacCrossSchema(source, pin, 'first'), /probe.*directory/u);
  writeFileSync(join(source, `${archived.activeDb}-journal`), 'uncommitted');
  assert.throws(() => verifyMacCrossSchema(source, pin, 'first'), /journal/u);
});

test('Mac 跨版本首次验收拒绝非探针文件体丢失或变化，允许指定的出厂样例换体', t => {
  const { source, pin } = macCrossSchemaFixture(t);
  activateMac(source);
  assert.equal(verifyMacCrossSchema(source, pin, 'first').active.schema, 2026120502);
  const body = join(source, archived.activeBodies, 'unrelated.txt');
  writeFileSync(body, 'Changed other document');
  assert.throws(() => verifyMacCrossSchema(source, pin, 'first'), /original file body/u);
  rmSync(body);
  assert.throws(() => verifyMacCrossSchema(source, pin, 'first'), /original file body/u);
});

test('Mac 跨版本取证拒绝错误的出厂样例字节或将样例放错目录', t => {
  const { source, pin } = macCrossSchemaFixture(t);
  activateMac(source);
  const sample = join(source, archived.activeBodies, 'current-factory.mp3');
  writeFileSync(sample, 'Wrong factory sample');
  assert.throws(() => verifyMacCrossSchema(source, pin, 'first'), /factory sample digest/u);
  writeFileSync(sample, 'New factory sample');
  {
    using data = new DatabaseSync(join(source, archived.activeDb));
    data.exec(`UPDATE "desktop$desktop_file" SET parentId='documents' WHERE id='factory'`);
  }
  assert.throws(() => verifyMacCrossSchema(source, pin, 'first'), /lofi-loop.mp3 type or directory/u);
});

test('Mac 旧文件体都在时仍拒绝改名、错误内容引用或丢失的非探针目录项', t => {
  const { source, pin } = macCrossSchemaFixture(t);
  activateMac(source);
  assert.equal(verifyMacCrossSchema(source, pin, 'first').preservedDesktopFileRows, 9);
  const edit = sql => {
    using data = new DatabaseSync(join(source, archived.activeDb));
    data.exec(sql);
  };
  edit(`UPDATE "desktop$desktop_file" SET name='Renamed.txt' WHERE id='unrelated'`);
  assert.throws(() => verifyMacCrossSchema(source, pin, 'first'), /original desktop entry/u);
  edit(`UPDATE "desktop$desktop_file" SET name='Other.txt', content_id='body2' WHERE id='unrelated'`);
  assert.throws(() => verifyMacCrossSchema(source, pin, 'first'), /original desktop entry/u);
  edit(`UPDATE "desktop$desktop_file" SET content_id='extra' WHERE id='unrelated';
    UPDATE "storage$storage_file_meta" SET opfs_path='documents.txt' WHERE id='extra'`);
  assert.throws(() => verifyMacCrossSchema(source, pin, 'first'), /original desktop entry/u);
  edit(`DELETE FROM "desktop$desktop_file" WHERE id='unrelated'`);
  assert.throws(() => verifyMacCrossSchema(source, pin, 'first'), /original desktop entry/u);
});
