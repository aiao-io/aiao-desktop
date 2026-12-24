import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { PRODUCT } from './windows-lifecycle-acceptance.mjs';
import {
  brokenArchives,
  databaseGenerations,
  parseArguments,
  readRegistry,
  rewriteManifest
} from './windows-recovery-acceptance.mjs';

const MAGIC = 'AIAO-DESKTOP-BACKUP/1\n';
const sha256 = bytes => createHash('sha256').update(bytes).digest();

function withDirectory(use) {
  const root = mkdtempSync(join(tmpdir(), 'recovery-spec-'));
  try {
    return use(root);
  } finally {
    rmSync(root, { recursive: true });
  }
}

function archiveOf(manifest, body) {
  const header = Buffer.from(JSON.stringify(manifest));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(header.length);
  return Buffer.concat([Buffer.from(MAGIC), length, header, body, sha256(header)]);
}

const manifest = {
  formatVersion: 1,
  entries: [{ path: ['database.rxdb'] }, { path: ['files', 'a', 'b.txt'] }]
};
const body = Buffer.alloc(4096, 7);

test('改写清单后长度与摘要都跟着变，正文不动', () => {
  const changed = rewriteManifest(archiveOf(manifest, body), value => (value.formatVersion = 2));
  assert.deepEqual(changed, archiveOf({ ...manifest, formatVersion: 2 }, body));
});

test('坏包各坏一处，原包不受影响', () => {
  const archive = archiveOf(manifest, body);
  const original = Buffer.from(archive);
  const broken = Object.fromEntries(brokenArchives(archive).map(({ name, bytes }) => [name, bytes]));
  assert.deepEqual(archive, original);
  assert.equal(broken.damaged.length, archive.length);
  assert.equal(broken.damaged.filter((byte, index) => byte !== archive[index]).length, 1);
  assert.equal(broken.truncated.length, Math.floor(archive.length / 2));
  assert.ok(broken.oversized.length > 256 * 1024 * 1024);
  assert.ok(broken['illegal-path'].includes('"path":["files","..","escape.txt"]'));
  assert.ok(broken.incompatible.includes('"formatVersion":2'));
});

test('数据库代际按文件名归并，不受 WAL 等附属文件影响', () => {
  assert.deepEqual(
    databaseGenerations([
      'aiao-desktop.sqlite-wal',
      'aiao-desktop.sqlite',
      'aiao-desktop-0a1b2c3d4e5f.sqlite-shm',
      'aiao-desktop-0a1b2c3d4e5f.sqlite'
    ]),
    ['aiao-desktop-0a1b2c3d4e5f.sqlite', 'aiao-desktop.sqlite']
  );
});

test('登记库读出全部记录与保留标记；没有登记库时为空', () => {
  withDirectory(root => {
    assert.deepEqual(readRegistry(root), { records: {}, retained: false });
    {
      using db = new DatabaseSync(join(root, 'workspace-state.sqlite'));
      db.exec(`CREATE TABLE workspace_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE retained_for_reinstall (id INTEGER PRIMARY KEY);
        INSERT INTO workspace_metadata VALUES ('location', '{"active":"abc"}');
        INSERT INTO retained_for_reinstall VALUES (1)`);
    }
    assert.deepEqual(readRegistry(root), { records: { location: { active: 'abc' } }, retained: true });
  });
});

test('参数：只收隔离候选、完整网页构建和不存在的证据目录', () => {
  withDirectory(root => {
    const setup = `/candidates/${PRODUCT}_0.1.1_x64-setup.exe`;
    const web = join(root, 'web');
    mkdirSync(web);
    assert.throws(() => parseArguments([setup, web, join(root, 'new')]), /complete production web build/u);
    writeFileSync(join(web, 'index.html'), '');
    assert.equal(parseArguments([setup, web, join(root, 'new')]).web, web);
    assert.throws(() => parseArguments([setup, web, web]), /already exists/u);
    assert.throws(() => parseArguments(['/candidates/other.exe', web, join(root, 'new')]), /isolated candidate/u);
    assert.throws(() => parseArguments([setup, web]), /Usage/u);
  });
});
