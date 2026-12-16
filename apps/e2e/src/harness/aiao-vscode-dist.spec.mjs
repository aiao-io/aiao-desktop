import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { aiaoVscodeDist } from './aiao-vscode-dist.mjs';

test('未设置 AIAO_VSCODE_DIST 时明确报错，不猜本仓库里的路径', () => {
  assert.throws(() => aiaoVscodeDist({}), /AIAO_VSCODE_DIST/);
});

test('AIAO_VSCODE_DIST 指向的目录没有 index.html 时报错', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'aiao-vscode-dist-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.throws(() => aiaoVscodeDist({ AIAO_VSCODE_DIST: dir }), /index\.html/);
});

test('AIAO_VSCODE_DIST 指向 aiao-vscode 的 dist/browser 时返回其绝对路径', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'aiao-vscode-dist-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'index.html'), '<!doctype html>');
  assert.equal(aiaoVscodeDist({ AIAO_VSCODE_DIST: `${dir}/` }), dir);
});
