import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, realpath } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { failure, inside, realOf } from './shared-folders.mjs';

const run = promisify(execFile);
const windows = process.platform === 'win32';
/** 要用到 `check-attr --source`（2.40）。 */
const MINIMUM = [2, 40];
/** 从图形界面启动的网关拿到的 PATH 很短，常见的安装位置要自己补上。 */
const PROGRAMS = windows ? [] : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
const KILL_AFTER_MS = 2000;
const ERROR_LIMIT = 64 * 1024;
/** 只把这些环境变量交给 Git：账户位置、代理和 SSH 代理。`GIT_*` 一个都不带，免得从外面改变它的行为。 */
const KEPT = [
  'HOME',
  'USER',
  'LOGNAME',
  'TMPDIR',
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'SSH_AUTH_SOCK',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'all_proxy',
  ...(windows ?
    [
      'USERPROFILE',
      'HOMEDRIVE',
      'HOMEPATH',
      'APPDATA',
      'LOCALAPPDATA',
      'PROGRAMDATA',
      'SystemRoot',
      'TEMP',
      'TMP',
      'PATHEXT'
    ]
  : [])
];

const usable = path =>
  access(path, constants.X_OK).then(
    () => true,
    () => false
  );

/** 查找程序的位置。共享文件夹里的一概去掉：桌面能往那里放同名的程序。 */
async function searchPath(env, shared, programs) {
  const listed = (env.PATH ?? env.Path ?? '').split(delimiter);
  const kept = [];
  for (const directory of [...listed, ...programs]) {
    if (!isAbsolute(directory) || kept.includes(directory)) continue;
    const real = await realOf(directory);
    if (!shared.some(folder => inside(real, folder))) kept.push(directory);
  }
  return kept;
}

/**
 * macOS 的 `/usr/bin/git` 只是个引子，没装开发工具时一运行就弹出系统安装窗口。
 * 所以先问开发工具装在哪里（这一步不会弹窗），再直接用里面真正的 Git。
 */
async function developerGit({ DEVELOPER_DIR }) {
  try {
    const env = { PATH: '/usr/bin:/bin', ...(DEVELOPER_DIR && { DEVELOPER_DIR }) };
    const { stdout } = await run('/usr/bin/xcode-select', ['-p'], { timeout: 5000, env });
    const path = join(stdout.trim(), 'usr/bin/git');
    return isAbsolute(path) && (await usable(path)) ? path : null;
  } catch {
    return null;
  }
}

async function findGit(path, env) {
  for (const directory of path) {
    const candidate = join(directory, windows ? 'git.exe' : 'git');
    if (!(await usable(candidate))) continue;
    if (process.platform !== 'darwin' || (await realpath(candidate)) !== '/usr/bin/git') return candidate;
    const real = await developerGit(env);
    if (real) return real;
  }
  throw failure('git_missing');
}

async function checkVersion(git, env) {
  const { stdout } = await run(git, ['version'], { timeout: 5000, env }).catch(() => {
    throw failure('git_missing');
  });
  const [major, minor] = (/(\d+)\.(\d+)/u.exec(stdout) ?? []).slice(1).map(Number);
  if (!(major > MINIMUM[0] || (major === MINIMUM[0] && minor >= MINIMUM[1]))) throw failure('git_outdated');
}

/** 找到这台电脑上能用的 Git，并准备好它的环境。每次都重新找：装好之后不用重启网关。 */
export async function prepareGit(env, shared, programs = PROGRAMS) {
  const path = await searchPath(env, shared, programs);
  const kept = Object.fromEntries(KEPT.filter(name => env[name] !== undefined).map(name => [name, env[name]]));
  const clean = {
    ...kept,
    PATH: path.join(delimiter),
    /* 固定用英文输出，才能认出失败原因。 */
    LC_ALL: 'C',
    /* 不刷新索引：只读的共享不该因为看一眼状态就被写入。 */
    GIT_OPTIONAL_LOCKS: '0',
    /* 路径照字面用，`*` 和 `:(…)` 没有特殊含义。 */
    GIT_LITERAL_PATHSPECS: '1',
    /* 任何提问都直接失败，不在那台电脑上弹窗，也不停在后台等。 */
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    SSH_ASKPASS_REQUIRE: 'never',
    GCM_INTERACTIVE: 'never',
    GIT_EDITOR: ':',
    GIT_SEQUENCE_EDITOR: ':'
  };
  const git = await findGit(path, env);
  await checkVersion(git, clean);
  return { git, env: clean };
}

function kill(child, signal) {
  try {
    if (windows) execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => undefined);
    else process.kill(-child.pid, signal);
  } catch {
    // 已经结束了。
  }
}

/**
 * 运行一次 Git，返回退出码和输出。到时间、输出太多或收到中止信号时，连同它启动的 SSH 等子进程一起结束；
 * Git 收到结束信号会清掉自己建的锁文件。
 */
export function runGit({ git, env }, args, { input, signal, timeoutMs, limit }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(failure('cancelled'));
    /* 自成一个进程组：没有终端可以提问，结束时也能整组结束。 */
    const child = spawn(git, args, { env, detached: !windows, windowsHide: true, stdio: 'pipe' });
    const output = [];
    let size = 0;
    let errors = '';
    let stopped;
    let forced;
    const stop = reason => {
      if (stopped) return;
      stopped = reason;
      kill(child, 'SIGTERM');
      forced = setTimeout(() => kill(child, 'SIGKILL'), KILL_AFTER_MS);
    };
    const timer = setTimeout(() => stop('timeout'), Math.max(0, timeoutMs));
    const abort = () => stop('cancelled');
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > limit) stop('too_large');
      else output.push(chunk);
    });
    child.stderr.setEncoding('utf8').on('data', text => (errors = (errors + text).slice(-ERROR_LIMIT)));
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
    const finish = work => {
      clearTimeout(timer);
      clearTimeout(forced);
      signal?.removeEventListener('abort', abort);
      work();
    };
    child.on('error', error => finish(() => reject(failure(error.code === 'ENOENT' ? 'git_missing' : 'unavailable'))));
    /* 凭据程序可能留下常驻进程、占着输出不放，所以 Git 退出后只再等一小会儿。 */
    child.on('exit', () => {
      const late = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, 500);
      child.on('close', () => clearTimeout(late));
    });
    child.on('close', code =>
      finish(() => {
        /* 领头的进程先走了，组里可能还有没结束的。 */
        if (stopped) kill(child, 'SIGKILL');
        if (stopped) reject(failure(stopped));
        else resolve({ code, stdout: Buffer.concat(output).toString('utf8'), stderr: errors });
      })
    );
  });
}

const NEVER = {
  'core.hooksPath': '/dev/null',
  'core.fsmonitor': 'false',
  'core.alternateRefsCommand': ':',
  'core.askPass': '',
  'commit.gpgSign': 'false',
  'tag.gpgSign': 'false',
  'push.gpgSign': 'false',
  'log.showSignature': 'false',
  'merge.verifySignatures': 'false',
  'rerere.enabled': 'false',
  /* 不留下在后台整理仓库的进程。 */
  'gc.auto': '0',
  'maintenance.auto': 'false',
  /* 子模块有自己的配置，进去就可能运行那里指定的程序。 */
  'submodule.recurse': 'false',
  'fetch.recurseSubmodules': 'false',
  'push.recurseSubmodules': 'no',
  'status.submoduleSummary': 'false',
  /* 没设置姓名和邮箱时拒绝提交，不用用户名和主机名拼一个作者。 */
  'user.useConfigOnly': 'true',
  /* 本机路径的远端会运行那个仓库里的钩子，`ext::` 直接就是命令。 */
  'protocol.allow': 'never',
  'protocol.https.allow': 'always',
  'protocol.http.allow': 'always',
  'protocol.ssh.allow': 'always',
  'credential.interactive': 'false'
};

/** `filter.lfs.clean` → `lfs`。中间一段可以带点。 */
const middle = (key, section) =>
  key.startsWith(`${section}.`) && key.indexOf('.') !== key.lastIndexOf('.') ?
    key.slice(section.length + 1, key.lastIndexOf('.'))
  : null;

const OWN = new Set(['local', 'worktree', 'command']);
const SSH_OPTIONS = '-o BatchMode=yes -o ControlMaster=no -o ConnectTimeout=20';

/** 读出这个仓库实际生效的全部设置，含包含进来的文件。读取本身不会运行任何程序。 */
export async function readConfig(runtime, args, options) {
  const result = await runGit(runtime, [...args, 'config', '--list', '--show-origin', '--show-scope', '-z'], options);
  if (result.code !== 0) throw failure('unavailable');
  const fields = result.stdout.split('\0');
  const entries = [];
  for (let index = 0; index + 2 < fields.length; index += 3) {
    const [scope, origin, pair] = fields.slice(index, index + 3);
    const cut = pair.indexOf('\n');
    const key = cut < 0 ? pair : pair.slice(0, cut);
    entries.push({ scope, origin: origin.replace(/^file:/u, ''), key, value: cut < 0 ? 'true' : pair.slice(cut + 1) });
  }
  return entries;
}

/** 设置文件要是放在桌面能改的地方，桌面就能借它让 Git 运行程序，这种仓库一律不操作。 */
export async function assertOwnConfig(entries, shared, gitDir, home) {
  const files = new Set();
  for (const { origin, key, value } of entries) {
    if (isAbsolute(origin)) files.add(origin);
    if (key !== 'include.path' && !(key.startsWith('includeif.') && key.endsWith('.path'))) continue;
    if (/^~[/\\]/u.test(value)) files.add(join(home ?? '/', value.slice(2)));
    else files.add(resolve(dirname(origin), value));
  }
  for (const file of files) {
    const real = await realOf(file);
    if (!inside(real, gitDir) && shared.some(folder => inside(real, folder))) throw failure('git_config_shared');
  }
}

/**
 * 仓库可以指定很多由 Git 代为运行的程序；能改共享文件夹的人改得到那些程序，等于能在这台电脑上执行命令。
 * 这里把它们逐一关掉，只留下本人在用户级设置里登记的凭据程序和 SSH 命令。
 */
export function guarded({ git, env }, entries) {
  const values = Object.entries(NEVER);
  const filters = new Set(entries.map(({ key }) => middle(key, 'filter')).filter(Boolean));
  for (const name of filters)
    values.push(
      [`filter.${name}.clean`, ''],
      [`filter.${name}.smudge`, ''],
      [`filter.${name}.process`, ''],
      [`filter.${name}.required`, 'false']
    );
  /* Git 2.54 起钩子也能写在设置里，不受 core.hooksPath 影响。 */
  const hooks = new Set(entries.map(({ key }) => middle(key, 'hook')).filter(Boolean));
  for (const name of hooks) values.push([`hook.${name}.enabled`, 'false']);
  const trusted = entries.filter(({ scope }) => !OWN.has(scope));
  /* 空值清空前面登记的全部凭据程序，再只加回本人登记的。 */
  values.push(['credential.helper', '']);
  for (const { key, value } of trusted) if (/^credential\.(?:.+\.)?helper$/u.test(key)) values.push([key, value]);
  const ssh = trusted.findLast(({ key }) => key === 'core.sshcommand')?.value ?? 'ssh';
  const plain = /^(?:\S*[/\\])?ssh(?:\.exe)?(?=\s|$)/iu.test(ssh);
  return {
    git,
    env: {
      ...env,
      GIT_SSH_COMMAND: plain ? `${ssh} ${SSH_OPTIONS}` : ssh,
      GIT_CONFIG_COUNT: String(values.length),
      ...Object.fromEntries(
        values.flatMap(([key, value], index) => [
          [`GIT_CONFIG_KEY_${index}`, key],
          [`GIT_CONFIG_VALUE_${index}`, value]
        ])
      )
    }
  };
}
