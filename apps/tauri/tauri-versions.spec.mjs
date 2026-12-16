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

/**
 * windows/setup.nsh 用 `!macroundef CheckIfAppIsRunning` 换掉模板里的同名宏：2.12 的 NSIS 模板先引入定义它的
 * utils.nsh 再引入安装钩子；2.13 起改为先引入钩子、后在 process.nsh 里定义，钩子就无宏可删，makensis 直接失败。
 * 所以打包用的 Tauri CLI 也要停在与 crate 相同的 2.12。
 */
test('@tauri-apps/cli 与 Rust tauri crate 的主次版本一致', async () => {
  const cargo = await readFile(new URL('./src-tauri/Cargo.toml', import.meta.url), 'utf8');
  const crate = /^tauri = \{ version = "=(\d+\.\d+)\.\d+"/m.exec(cargo)?.[1];
  const require = createRequire(import.meta.url);
  const { version } = require('@tauri-apps/cli/package.json');
  assert.equal(
    version.split('.').slice(0, 2).join('.'),
    crate,
    `@tauri-apps/cli ${version} 与 tauri =${crate}.x 不一致`
  );
});
