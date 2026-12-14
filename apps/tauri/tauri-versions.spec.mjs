import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';

/**
 * Tauri CLI 打包前会核对 `@tauri-apps/api` 与 Rust `tauri` crate 的主次版本，不一致直接拒绝构建
 * （「Found version mismatched Tauri packages」）。这条只在 macOS / Windows 的 engine-check 才打包得到，
 * 在这里提前核对，免得要等慢的桌面 runner 才发现。
 */
test('@tauri-apps/api 与 Rust tauri crate 的主次版本一致', async () => {
  const cargo = await readFile(new URL('./src-tauri/Cargo.toml', import.meta.url), 'utf8');
  const crate = /^tauri = \{ version = "=(\d+\.\d+)\.\d+"/m.exec(cargo)?.[1];
  assert.ok(crate, 'Cargo.toml 里要把 tauri 钉成 =X.Y.Z');
  const require = createRequire(import.meta.url);
  const { version } = require('@tauri-apps/api/package.json');
  assert.equal(
    version.split('.').slice(0, 2).join('.'),
    crate,
    `@tauri-apps/api ${version} 与 tauri =${crate}.x 不一致`
  );
});
