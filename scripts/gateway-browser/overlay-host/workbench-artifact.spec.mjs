import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { localVscodeRoute, workbenchDist } from './workbench-artifact.mjs';

test('未设置 AIAO_VSCODE_DIST 时明确报错，不退回本仓库里并不存在的 apps/aiao-vscode', () => {
  assert.throws(() => workbenchDist({}), /AIAO_VSCODE_DIST/);
});

test('AIAO_VSCODE_DIST 指向的目录要有 index.html', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'overlay-workbench-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.throws(() => workbenchDist({ AIAO_VSCODE_DIST: dir }), /index\.html/);
  await writeFile(join(dir, 'index.html'), '<!doctype html>');
  assert.equal(workbenchDist({ AIAO_VSCODE_DIST: dir }), dir);
});

test('用例开头取路由处理器时就校验产物，不等到第一个请求', () => {
  assert.throws(() => localVscodeRoute({}), /AIAO_VSCODE_DIST/);
});
