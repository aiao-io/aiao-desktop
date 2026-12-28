import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  Lifecycle,
  parseArguments,
  PRODUCT
} from './windows-lifecycle-acceptance.mjs';
import {
  findPartialWrite,
  processesUsing,
  removeDirectory,
  snapshotDirectory,
  waitUntil,
  webviewsUsing
} from './windows-lifecycle-system.mjs';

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

const LOCAL = 'C:\\Users\\Runner\\AppData\\Local';
const DIRECTORY = `${LOCAL}\\${PRODUCT}`;
const DATA = `${LOCAL}\\${IDENTIFIER}`;
const WEBVIEW = 'C:\\Program Files (x86)\\Microsoft\\EdgeWebView\\Application\\143.0.0.0\\msedgewebview2.exe';
const webview = (id, data) => ({
  id,
  name: 'msedgewebview2.exe',
  path: WEBVIEW,
  command: `"${WEBVIEW}" --type=renderer --user-data-dir="${data}\\EBWebView"`
});
const app = { id: 1, name: 'aiao-desktop.exe', path: `${DIRECTORY}\\aiao-desktop.exe`, command: null };
const uninstaller = {
  id: 2,
  name: 'Un_A.exe',
  path: `${LOCAL}\\Temp\\~nsuA.tmp\\Un_A.exe`,
  command: `"${LOCAL}\\Temp\\~nsuA.tmp\\Un_A.exe" /S _?=${DIRECTORY}`
};
const others = [
  webview(3, `${LOCAL}\\Other App`),
  { id: 4, name: 'System', path: null, command: null },
  { id: 5, name: 'notepad.exe', path: 'C:\\Windows\\notepad.exe', command: 'notepad.exe' }
];

test('只认用着这份应用数据的 WebView2，路径不分大小写', () => {
  const own = webview(6, DATA.toUpperCase());
  assert.deepEqual(webviewsUsing([app, uninstaller, ...others, own], DATA), [own]);
  assert.deepEqual(webviewsUsing([app, uninstaller, ...others], DATA), []);
});

test('卸载不掉时列出从程序目录运行、提到它或用着应用数据的进程', () => {
  const own = webview(6, DATA);
  assert.deepEqual(processesUsing([app, uninstaller, ...others, own], [DIRECTORY, DATA]), [app, uninstaller, own]);
});

test('等待超时才计算失败说明，现场以超时那一刻为准', async () => {
  let described = 0;
  const message = () => `still ${++described}`;
  let checks = 0;
  await waitUntil(() => ++checks === 3, message, { interval: 1 });
  assert.equal(described, 0);
  await assert.rejects(
    waitUntil(() => false, message, { timeout: 5, interval: 1 }),
    /still 1/u
  );
  await assert.rejects(
    waitUntil(() => false, 'plain', { timeout: 0, interval: 1 }),
    /plain/u
  );
});

test('目录被占用时有限次重试，最后仍失败就报原错误；别的错误不重试', async () => {
  const failing = (code, times) => {
    const calls = [];
    const remove = path => {
      calls.push(path);
      if (calls.length <= times) throw Object.assign(new Error(`${code}: ${path}`), { code });
    };
    return { calls, remove };
  };
  const recovered = failing('EPERM', 2);
  await removeDirectory('data', { attempts: 4, interval: 1, remove: recovered.remove });
  assert.equal(recovered.calls.length, 3);
  const held = failing('EPERM', Infinity);
  await assert.rejects(removeDirectory('data', { attempts: 4, interval: 1, remove: held.remove }), /EPERM: data/u);
  assert.equal(held.calls.length, 4);
  const broken = failing('EINVAL', Infinity);
  await assert.rejects(removeDirectory('data', { attempts: 4, interval: 1, remove: broken.remove }), /EINVAL/u);
  assert.equal(broken.calls.length, 1);
});

/** 在本机跑得动的部分：系统查询由用例给出。 */
function lifecycle(t, local) {
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = local;
  t.after(() => {
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
  });
  return new Lifecycle({ output: local });
}

test('应用退出后等调试端口关闭，再等 WebView2 放开应用数据', async t => {
  const run = lifecycle(t, LOCAL);
  const seen = [];
  const endpoint = [true, false];
  const processes = [[webview(6, run.paths.data), ...others], others];
  run.debuggingAnswers = async () => {
    seen.push('endpoint');
    return endpoint.shift();
  };
  run.processes = () => {
    seen.push('processes');
    return processes.shift();
  };
  await run.webviewGone();
  assert.deepEqual(seen, ['endpoint', 'endpoint', 'processes', 'processes']);
});

test('程序目录没删掉时说明里有剩下的文件与相关进程，查不出进程也不盖住原来的失败', t => {
  const root = mkdtempSync(join(tmpdir(), 'lifecycle-spec-'));
  t.after(() => rmSync(root, { recursive: true }));
  const run = lifecycle(t, root);
  assert.match(run.leftovers(), /does not exist/u);
  mkdirSync(run.paths.directory);
  writeFileSync(join(run.paths.directory, 'uninstall.exe'), 'abc');
  run.processes = () => [webview(6, run.paths.data), ...others];
  const report = run.leftovers();
  assert.match(report, /uninstall\.exe/u);
  assert.match(report, /msedgewebview2\.exe \(6\)/u);
  assert.doesNotMatch(report, /notepad|Other App/u);
  run.processes = () => [];
  assert.match(run.leftovers(), /none/u);
  run.processes = () => assert.fail('PowerShell failed');
  assert.match(run.leftovers(), /uninstall\.exe.*PowerShell failed/su);
});

test('收尾时目录删不掉，错误里保留原因并附上现场', async t => {
  const run = lifecycle(t, LOCAL);
  run.processes = () => [webview(6, run.paths.data), ...others];
  const held = Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
  const options = { attempts: 2, interval: 1, remove: () => assert.fail(held) };
  await assert.rejects(run.remove(run.paths.data, options), error => {
    assert.equal(error.cause, held);
    assert.match(error.message, /EPERM: operation not permitted.*msedgewebview2\.exe \(6\)/su);
    return true;
  });
  await run.remove(run.paths.data, { remove: () => undefined });
});
