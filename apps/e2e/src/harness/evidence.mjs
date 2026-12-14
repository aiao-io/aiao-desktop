import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** 冒烟的界面证据截图目录：在 `apps/e2e/test-output/` 下，CI 上传这个目录。 */
const screenshots = resolve(import.meta.dirname, '../../test-output/screenshots');

/**
 * 界面证据截图的保存路径，目录不存在时先建好。
 *
 * @param name 只含文件名的截图名，如 `aiao-mail-failure.png`
 */
export function screenshotPath(name) {
  if (!/^[\w.-]+\.png$/u.test(name) || name.startsWith('.')) throw new Error(`截图文件名无效：${name}`);
  mkdirSync(screenshots, { recursive: true });
  return join(screenshots, name);
}
