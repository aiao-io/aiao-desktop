import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { basename, join, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const POWERSHELL_TIMEOUT_MS = 120_000;
/** 全部进程的命令行加起来会超过默认的 1 MiB。 */
const POWERSHELL_OUTPUT_BYTES = 16 * 1024 * 1024;
const INSTALLER_TIMEOUT_MS = 5 * 60_000;
/** 文件或目录还被别的进程占着时，Windows 上删除会得到的错误码。 */
const IN_USE = ['EACCES', 'EBUSY', 'ENOTEMPTY', 'EPERM'];

export const sha256File = async path => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
};

/** 参数经环境变量以 JSON 传入，不拼进脚本；脚本用 ConvertTo-Json 回结果。 */
export function powershell(script, input = {}) {
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; $in = $env:AIAO_LIFECYCLE_INPUT | ConvertFrom-Json; ${script}`
    ],
    {
      encoding: 'utf8',
      timeout: POWERSHELL_TIMEOUT_MS,
      maxBuffer: POWERSHELL_OUTPUT_BYTES,
      env: { ...process.env, AIAO_LIFECYCLE_INPUT: JSON.stringify(input) }
    }
  );
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `PowerShell failed: ${result.stderr}`);
  const output = result.stdout.trim();
  return output ? JSON.parse(output) : null;
}

export function readMachine() {
  return powershell(`
    $os = Get-CimInstance Win32_OperatingSystem
    $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    [ordered]@{ caption = $os.Caption; version = $os.Version; architecture = $os.OSArchitecture; administrator = $admin } | ConvertTo-Json -Compress
  `);
}

/** 控制面板里的卸载登记与指向本应用的快捷方式；没有登记时 registration 为 null。 */
export function readInstallation(product) {
  const state = powershell(
    `
    $key = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\' + $in.product
    $registration = $null
    if (Test-Path -LiteralPath $key) {
      $entry = Get-ItemProperty -LiteralPath $key
      $registration = [ordered]@{ name = $entry.DisplayName; version = $entry.DisplayVersion; location = $entry.InstallLocation; uninstall = $entry.UninstallString }
    }
    $shell = New-Object -ComObject WScript.Shell
    $shortcuts = @(foreach ($folder in 'Programs', 'Desktop') {
      Get-ChildItem -LiteralPath ([Environment]::GetFolderPath($folder)) -Recurse -Filter ($in.product + '.lnk') |
        ForEach-Object { [ordered]@{ folder = $folder; target = $shell.CreateShortcut($_.FullName).TargetPath } }
    })
    [ordered]@{ registration = $registration; shortcuts = $shortcuts } | ConvertTo-Json -Compress -Depth 4
  `,
    { product }
  );
  return { registration: state.registration, shortcuts: [state.shortcuts].flat() };
}

/** 本机所有 WebView2 运行时：断网规则要同时拦住应用和真正发请求的 WebView2 进程。 */
export function webviewExecutables() {
  const root = join(process.env['ProgramFiles(x86)'], 'Microsoft', 'EdgeWebView', 'Application');
  return readdirSync(root)
    .map(version => join(root, version, 'msedgewebview2.exe'))
    .filter(existsSync);
}

/** 应用的 WebView2 子进程实际使用的可执行文件，用来确认断网规则没有拦错对象。 */
export function runningWebviews(pid) {
  return [
    powershell(
      `
      $all = Get-CimInstance Win32_Process
      $family = @($in.pid)
      do { $before = $family.Count; $family = @($family) + @($all | Where-Object { $family -contains $_.ParentProcessId -and $family -notcontains $_.ProcessId } | ForEach-Object ProcessId) } while ($family.Count -gt $before)
      ConvertTo-Json -Compress @($all | Where-Object { $family -contains $_.ProcessId -and $_.Name -eq 'msedgewebview2.exe' } | ForEach-Object ExecutablePath | Sort-Object -Unique)
    `,
      { pid }
    )
  ].flat();
}

/** 本机全部进程；别的账户的进程读不到路径和命令行，这两项为 null。 */
export function listProcesses() {
  return [
    powershell(
      `ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | ForEach-Object { [ordered]@{ id = $_.ProcessId; name = $_.Name; path = $_.ExecutablePath; command = $_.CommandLine } })`
    )
  ].flat();
}

/** 程序在这些目录里、或命令行提到它们的进程。Windows 路径不分大小写。 */
export function processesUsing(processes, directories) {
  const wanted = directories.map(directory => directory.toLowerCase());
  const mentions = text => wanted.some(directory => text?.toLowerCase().includes(directory));
  return processes.filter(({ path, command }) => mentions(path) || mentions(command));
}

/** 用着这份应用数据的 WebView2：每个子进程的命令行都带 `--user-data-dir`。 */
export const webviewsUsing = (processes, data) =>
  processesUsing(processes, [data]).filter(({ name }) => name.toLowerCase() === 'msedgewebview2.exe');

export const describeProcesses = processes =>
  processes.map(({ id, name, path }) => `${name} (${id}) ${path ?? 'unknown path'}`).join('; ') || 'none';

/** 只对给定程序加出站阻断规则；返回撤销函数。防火墙没开时规则不生效，直接报错。 */
export function blockOutbound(programs) {
  const group = `aiao-desktop-lifecycle-${process.pid}`;
  const disabled = powershell(
    `ConvertTo-Json -Compress @(Get-NetFirewallProfile | Where-Object { -not $_.Enabled } | ForEach-Object Name)`
  );
  assert.deepEqual([disabled].flat(), [], 'Enable every Windows Firewall profile before the offline check.');
  powershell(
    `foreach ($program in $in.programs) { New-NetFirewallRule -DisplayName ($in.group + ' ' + $program) -Group $in.group -Direction Outbound -Action Block -Program $program | Out-Null }`,
    { group, programs }
  );
  return () => powershell(`Remove-NetFirewallRule -Group $in.group`, { group });
}

/**
 * 让指定程序的 WebView2 打开调试端口；返回撤销函数。提权进程里的 WebView2 会忽略环境变量
 * WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS，只认机器级策略，所以写 HKLM，值名限定为这一个程序。
 */
export function enableWebviewDebugging(executable, port) {
  const input = { name: basename(executable), value: `--remote-debugging-port=${port}` };
  const key = 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments';
  powershell(
    `if (-not (Test-Path '${key}')) { New-Item -Path '${key}' -Force | Out-Null }; New-ItemProperty -Path '${key}' -Name $in.name -Value $in.value | Out-Null`,
    input
  );
  return () => powershell(`Remove-ItemProperty -Path '${key}' -Name $in.name`, input);
}

/** 与用户点窗口的关闭按钮等价（WM_CLOSE），不是结束进程。 */
export function requestClose(pid) {
  const sent = powershell(`ConvertTo-Json -Compress ((Get-Process -Id $in.pid).CloseMainWindow())`, { pid });
  assert.equal(sent, true, 'The main window did not accept the close request.');
}

/**
 * 静默运行安装器或卸载器并取回退出码。`_?=` 让卸载器原地运行、不复制到临时目录，才拿得到它自己的退出码；
 * NSIS 要求它是最后一个参数且不带引号，所以命令行按原样传递。
 */
export function runSilently(executable, { inPlace } = {}) {
  const result = spawnSync(executable, ['/S', ...(inPlace ? [`_?=${inPlace}`] : [])], {
    argv0: `"${executable}"`,
    windowsVerbatimArguments: true,
    timeout: INSTALLER_TIMEOUT_MS,
    stdio: 'ignore'
  });
  if (result.error) throw result.error;
  return result.status;
}

/** 目录里每个文件的字节数与摘要，键用相对路径。目录不存在时为 null。 */
export async function snapshotDirectory(root) {
  if (!existsSync(root)) return null;
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name))
    .sort();
  const snapshot = {};
  for (const file of files) {
    snapshot[relative(root, file).split(sep).join('/')] = {
      bytes: statSync(file).size,
      sha256: await sha256File(file)
    };
  }
  return snapshot;
}

const fileSizes = root =>
  existsSync(root) ?
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => join(entry.parentPath, entry.name))
      .map(path => [relative(root, path), statSync(path, { throwIfNoEntry: false })?.size ?? 0])
  : [];

/** 安装目录里第一个正在写入（新出现或大小变了）的非空文件。 */
export function findPartialWrite(before, after) {
  const known = new Map(before);
  return after.find(([path, size]) => size > 0 && known.get(path) !== size) ?? null;
}

/** 安装器开始写程序文件时立刻结束它。安装器先跑完就抛错：那样没有测到中断。 */
export async function interruptInstaller(installer, directory) {
  const before = fileSizes(directory);
  const child = spawn(installer, ['/S'], { stdio: 'ignore' });
  const exited = once(child, 'exit');
  const deadline = Date.now() + INSTALLER_TIMEOUT_MS;
  let partial = null;
  while (!partial && child.exitCode === null) {
    assert.ok(Date.now() < deadline, 'The installer never started writing program files.');
    partial = findPartialWrite(before, fileSizes(directory));
    if (!partial) await delay(1);
  }
  const killed = child.kill('SIGKILL');
  const [code, signal] = await exited;
  assert.ok(partial && killed && signal, `The installer finished before it could be interrupted (exit ${code}).`);
  return { path: partial[0], bytesWhenInterrupted: partial[1], signal };
}

export async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

/** `message` 可以是函数：只在超时那一刻调用，用来写清当时的现场。 */
export async function waitUntil(check, message, { timeout = 60_000, interval = 250 } = {}) {
  const deadline = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() >= deadline) assert.fail(typeof message === 'function' ? message() : message);
    await delay(interval);
  }
}

/** 进程退出后系统释放句柄还可能晚一点：只对「被占用」重试，次数用完就抛最后一次的错误。 */
export async function removeDirectory(path, { attempts = 20, interval = 500, remove = rmSync } = {}) {
  for (let left = attempts - 1; ; left--) {
    try {
      return remove(path, { recursive: true, force: true });
    } catch (error) {
      if (left === 0 || !IN_USE.includes(error.code)) throw error;
    }
    await delay(interval);
  }
}

/**
 * 对当前账户拒绝目录及其全部内容的指定权限（icacls 的缩写，如 `WD,AD` 是写文件与建目录）；返回撤销函数。
 * 拒绝项优先于允许项，管理员账户同样受限；只加、只删这一条，不动原有权限。
 */
export function denyAccess(directory, rights) {
  const account = `*${powershell('ConvertTo-Json -Compress ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value)')}`;
  const icacls = args => {
    const result = spawnSync('icacls.exe', [directory, ...args, '/Q'], { encoding: 'utf8' });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `icacls failed: ${result.stdout}${result.stderr}`);
  };
  icacls(['/deny', `${account}:(OI)(CI)(${rights})`]);
  return () => icacls(['/remove:d', account]);
}

export const readText = path => readFileSync(path, 'utf8');
