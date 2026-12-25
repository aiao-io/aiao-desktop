import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { installStaged, interruptedCopy } from './macos-lifecycle-acceptance.mjs';

const EXECUTABLE = 'Contents/MacOS/aiao-desktop';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'adesk-macos-lifecycle-spec-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bundle = (name, body) => {
    const path = join(root, name);
    mkdirSync(join(path, 'Contents/MacOS'), { recursive: true });
    writeFileSync(join(path, EXECUTABLE), body);
    return path;
  };
  return { root, bundle, read: path => readFileSync(join(path, EXECUTABLE), 'utf8') };
}

test('中断的复制只写了半个可执行文件，来源不受影响', t => {
  const { root, bundle, read } = fixture(t);
  const source = bundle('source.app', 'complete');
  const target = join(root, 'target.app');
  interruptedCopy(source, target);
  assert.equal(statSync(join(target, EXECUTABLE)).size, 4);
  assert.equal(read(source), 'complete');
});

test('暂存的包校验不过时，已安装的版本原样保留', t => {
  const { root, bundle, read } = fixture(t);
  const installed = bundle('installed.app', 'old');
  const staged = bundle('staged.app', 'broken');
  const reject = () => {
    throw new Error('codesign failed');
  };
  assert.throws(() => installStaged(staged, installed, reject), /codesign/u);
  assert.equal(read(installed), 'old');
  assert.deepEqual(readdirSync(root).sort(), ['installed.app', 'staged.app']);
});

test('校验通过才换上新版，不留暂存与旧版副本；没有旧版时等于首次安装', t => {
  const { root, bundle, read } = fixture(t);
  const installed = join(root, 'installed.app');
  for (const body of ['old', 'new']) {
    const staged = bundle('staged.app', body);
    installStaged(staged, installed, path => assert.equal(path, staged));
    assert.equal(read(installed), body);
    assert.ok(!existsSync(staged));
  }
  assert.deepEqual(readdirSync(root), ['installed.app']);
});
