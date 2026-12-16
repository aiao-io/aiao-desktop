import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';

import { screenshotPath } from './evidence.mjs';

test('界面证据截图落在 apps/e2e/test-output/screenshots 下（CI 会上传这个目录），目录按需建好', () => {
  const path = screenshotPath('aiao-sample.png');
  assert.equal(path, resolve(import.meta.dirname, '../../test-output/screenshots/aiao-sample.png'));
  assert.ok(existsSync(dirname(path)));
  assert.throws(() => screenshotPath('../escape.png'), /文件名/);
});
