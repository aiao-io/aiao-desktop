import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'vite';

const root = join(import.meta.dirname, 'ui');
const outDir = join(import.meta.dirname, '../../../dist/apps/gateway-ui');

// Tauri 和离线 Chromium 用例加载同一份自包含脚本，不从 CDN 加载组件。
await build({
  root,
  configFile: false,
  publicDir: false,
  build: {
    outDir,
    emptyOutDir: true,
    target: 'safari16.5',
    lib: { name: 'Mica', entry: join(root, 'app.js'), formats: ['iife'], fileName: () => 'app.js' }
  }
});
for (const asset of ['index.html', 'style.css', 'mark.svg']) {
  await copyFile(join(root, asset), join(outDir, asset));
}
