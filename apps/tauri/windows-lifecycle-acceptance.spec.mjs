import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { tauriBuildArgs } from './package.mjs';
import {
  assertUpgradeOrder,
  builtEntry,
  IDENTIFIER,
  importBatch,
  installerVersion,
  parseArguments,
  PRODUCT
} from './windows-lifecycle-acceptance.mjs';
import { findPartialWrite, snapshotDirectory } from './windows-lifecycle-system.mjs';

const setup = version => `/candidates/${PRODUCT}_${version}_x64-setup.exe`;

test('只接受隔离候选的安装器，标识与打包工具一致', () => {
  assert.equal(installerVersion(setup('0.1.1')), '0.1.1');
  assert.throws(() => installerVersion('/candidates/Aiao Desktop_0.1.1_x64-setup.exe'), /isolated candidate/u);
  const config = JSON.parse(tauriBuildArgs('win32', 'candidate', '--isolated').at(-3));
  assert.deepEqual([config.productName, config.identifier], [PRODUCT, IDENTIFIER]);
});

test('第二个安装器必须更新，按数字而不是字符串比较', () => {
  assertUpgradeOrder('0.1.9', '0.1.10');
  assertUpgradeOrder('0.9.9', '1.0.0');
  for (const [older, newer] of [
    ['0.1.0', '0.1.0'],
    ['0.1.10', '0.1.9'],
    ['1.0.0', '0.9.9']
  ])
    assert.throws(() => assertUpgradeOrder(older, newer), /must be newer/u);
});

test('证据目录已存在时拒绝运行', () => {
  const root = mkdtempSync(join(tmpdir(), 'lifecycle-spec-'));
  try {
    const argv = [setup('0.1.0'), setup('0.1.1'), root];
    assert.throws(() => parseArguments([...argv, root]), /already exists/u);
    assert.equal(parseArguments([...argv, join(root, 'new')]).output, join(root, 'new'));
    assert.throws(() => parseArguments(argv), /Usage/u);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('写入中退出用的一批文件互不相同，总量在单次导入上限之内', () => {
  const batch = importBatch();
  assert.equal(new Set(batch.map(({ name }) => name)).size, batch.length);
  assert.equal(new Set(batch.map(({ buffer }) => buffer[0])).size, batch.length);
  assert.ok(batch.every(({ buffer }) => buffer.length === batch[0].buffer.length));
  assert.ok(batch.reduce((sum, { buffer }) => sum + buffer.length, 0) < 256 * 1024 * 1024);
});

test('入口脚本只能有一个', () => {
  const script = '<script src="main-AB12.js" type="module"></script>';
  assert.equal(builtEntry(`<html>${script}</html>`), 'main-AB12.js');
  assert.throws(() => builtEntry('<html></html>'), /exactly one/u);
  assert.throws(() => builtEntry(script + script), /exactly one/u);
});

test('中断点是第一个新出现或大小变了的非空文件', () => {
  const before = [
    ['aiao-desktop.exe', 900],
    ['uninstall.exe', 10]
  ];
  assert.equal(findPartialWrite(before, before), null);
  assert.equal(findPartialWrite(before, [...before, ['new.exe', 0]]), null);
  assert.deepEqual(findPartialWrite(before, [['aiao-desktop.exe', 300], before[1]]), ['aiao-desktop.exe', 300]);
  assert.deepEqual(findPartialWrite([], [['aiao-desktop.exe', 5]]), ['aiao-desktop.exe', 5]);
});

test('目录快照记下相对路径、字节数与摘要；目录不存在时为 null', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lifecycle-spec-'));
  try {
    writeFileSync(join(root, 'a.txt'), 'abc');
    assert.deepEqual(await snapshotDirectory(root), {
      'a.txt': { bytes: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }
    });
    assert.equal(await snapshotDirectory(join(root, 'missing')), null);
  } finally {
    rmSync(root, { recursive: true });
  }
});
