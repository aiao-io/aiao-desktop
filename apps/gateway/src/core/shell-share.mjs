import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { sandboxArguments } from './shell-sandbox.mjs';

const execute = promisify(execFile);
/** 临时主目录的名字里有创建它的进程，好认出哪些是上次没来得及清的；后六位由 `mkdtemp` 生成。 */
const TEMPORARY = 'mica-terminal-';
const LEFTOVER = /^mica-terminal-(\d+)-[A-Za-z0-9]{6}$/u;
const VOLUME = 'home';
const IMAGE = 'home.sparseimage';
const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

/** 只给终端该有的环境变量：Mica 自己的路径和设置不传给命令。 */
function environment(home, shell, extra) {
  const { username } = userInfo();
  return {
    HOME: home,
    USER: username,
    LOGNAME: username,
    SHELL: shell,
    PATH: SYSTEM_PATH,
    TERM: 'xterm-256color',
    LC_CTYPE: 'UTF-8',
    ...extra
  };
}

/**
 * `/usr/bin` 里的 `git` 和 `cc` 是转接程序，要往系统临时目录写缓存，沙盒里做不到。
 * 直接用它们转接到的那一份；没有装开发工具时返回空。
 */
async function developerTools() {
  const root = await readlink('/var/db/xcode_select_link').catch(() => '/Library/Developer/CommandLineTools');
  const existing = paths => paths.map(path => join(root, path)).filter(existsSync);
  const [sdk] = existing(['Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk', 'SDKs/MacOSX.sdk']);
  return {
    path: existing(['usr/bin', 'Toolchains/XcodeDefault.xctoolchain/usr/bin']),
    environment: sdk ? { SDKROOT: sdk } : {}
  };
}

function wholeMac() {
  const home = homedir();
  const shell = userInfo().shell || '/bin/zsh';
  /* 本人用密钥代理登录 Git 和 SSH 时，终端里也要能用。 */
  const { SSH_AUTH_SOCK } = process.env;
  const env = environment(home, shell, SSH_AUTH_SOCK ? { SSH_AUTH_SOCK } : {});
  return { home, command: [shell, '-l'], env, dispose: async () => undefined };
}

/** 共享时核对过的位置，打开终端前再核对一次：期间换成了通往别处的链接，或已经没有了，就不放行。 */
const recheck = folders =>
  Promise.all(
    folders.map(async folder => {
      const found = await realpath(folder.path).catch(() => undefined);
      return found === folder.path ? folder : { ...folder, unusable: true };
    })
  );

/** 整卷丢掉，不逐个删：里面有只读的文件夹或锁住的文件也清得掉。没有挂上的不用卸。 */
async function discard(helper, base) {
  await execute(helper, ['unmount', join(base, VOLUME)]).catch(() => undefined);
  await rm(base, { recursive: true, force: true });
}

function running(pid) {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/**
 * 上次留下的临时主目录：创建它的进程已经不在，是本人的真实文件夹，里面只有自己放的两样。
 * 系统临时目录里谁都能放东西，只看名字会删错，跟着链接走会卸载别的卷。
 */
async function abandoned(name) {
  const [, pid] = LEFTOVER.exec(name) ?? [];
  if (!pid || running(Number(pid))) return false;
  const base = join(tmpdir(), name);
  const { uid } = userInfo();
  const info = await lstat(base);
  if (!info.isDirectory() || info.uid !== uid) return false;
  const entries = await readdir(base, { withFileTypes: true });
  return entries.every(entry => (entry.name === VOLUME ? entry.isDirectory() : entry.name === IMAGE && entry.isFile()));
}

/** 网关上次被强行结束时，临时主目录会留下来；这次也清不掉的不影响使用，下次再清。 */
async function sweep(helper) {
  const names = await readdir(tmpdir()).catch(() => []);
  const clear = async name => (await abandoned(name)) && discard(helper, join(tmpdir(), name));
  await Promise.allSettled(names.map(clear));
}

/** 临时主目录单独占一个卷，里面有各个文件夹的入口；终端关掉就丢掉，不碰文件夹里的内容。 */
async function sharedOnly(helper, folders) {
  const base = await realpath(await mkdtemp(join(tmpdir(), `${TEMPORARY}${process.pid}-`)));
  const home = join(base, VOLUME);
  const dispose = () => discard(helper, base);
  try {
    await mkdir(home);
    await execute(helper, ['mount', join(base, IMAGE), home]);
    const temporary = join(home, '.tmp');
    await mkdir(temporary);
    /* 没有这个文件，zsh 会先问新用户一串问题。 */
    await writeFile(join(home, '.zshrc'), '');
    const checked = await recheck(folders);
    for (const { name, path } of checked.filter(({ unusable }) => !unusable)) await symlink(path, join(home, name));
    const tools = await developerTools();
    const env = environment(home, '/bin/zsh', {
      PATH: ['/opt/homebrew/bin', '/usr/local/bin', ...tools.path, SYSTEM_PATH].join(':'),
      TMPDIR: temporary,
      TMPPREFIX: join(temporary, 'zsh'),
      ...tools.environment
    });
    return {
      home,
      command: ['/usr/bin/sandbox-exec', ...sandboxArguments(home, checked), '/bin/zsh', '-i'],
      env,
      dispose
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

/** 授权在某个位置给到什么程度：0 用不了，1 只读，2 可读写。里层文件夹以它自己的为准，用不了的最多跟着外层只读。 */
function reach({ scope, folders }, path) {
  if (scope === 'mac') return 2;
  const around = folders
    .filter(folder => path === folder.path || path.startsWith(`${folder.path}/`))
    .sort((left, right) => right.path.length - left.path.length);
  const nearest = around.find(({ unusable }) => !unusable);
  if (!nearest) return 0;
  return nearest.writable && nearest === around[0] ? 2 : 1;
}

/** 正在用的终端拿到的每一样，新的授权是不是都还给。沙盒开始后改不了，所以收窄时只能结束它。 */
function covers(next, current) {
  if (next?.scope === 'mac') return true;
  if (!next || current.scope === 'mac') return false;
  /* 新的授权里多出来的也要看：在可读写的文件夹里加一个只读的，也是收窄。 */
  return [...current.folders, ...next.folders].every(({ path }) => reach(next, path) >= reach(current, path));
}

/**
 * 这台 Mac 自己的终端（ADESK-US-229，D-40）。只有本人能在 Mica 里开启和选范围，网络侧没有对应的接口：
 * `mac` 是整台 Mac，与本人打开终端一样；`folders` 只能用共享的文件夹，由 macOS 沙盒强制。
 * `helper` 是 Mica 随附的终端程序，它保证网关无论怎样结束，终端里的进程都跟着结束。
 */
export function createShellShare(helper) {
  let grant;
  let active;
  const swept = sweep(helper);

  async function prepare({ scope, folders }) {
    if (scope === 'mac') return wholeMac();
    await swept;
    return sharedOnly(helper, folders);
  }

  async function launch(session, size) {
    const plan = await prepare(session.grant);
    if (session.ending) {
      await plan.dispose();
      throw new Error('The terminal was turned off');
    }
    const child = spawn(helper, [String(size.rows), String(size.columns), ...plan.command], {
      cwd: plan.home,
      env: plan.env,
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore', 'pipe']
    });
    const closed = once(child, 'close');
    const control = child.stdio[3];
    /* 进程先退出时写入会报错，结果以退出为准。 */
    for (const stream of [child.stdin, control]) stream.on('error', () => undefined);
    session.end = () => {
      control.end();
      child.stdout.resume();
    };
    session.finished = closed
      .catch(() => [null])
      .then(async ([exitCode]) => {
        /* 清不掉不影响终端已经结束，留给下次启动。 */
        await plan.dispose().catch(() => undefined);
        return session.ending ?? { exitCode };
      });
    await once(child, 'spawn');
    return { child, control };
  }

  function stop(session, result) {
    session.ending ??= result;
    session.end?.();
  }

  function release(session) {
    if (active === session) active = undefined;
  }

  async function open(size) {
    if (!grant) throw new Error('The terminal is turned off');
    if (active) throw new Error('The terminal is already in use');
    const session = { grant };
    active = session;
    try {
      const { child, control } = await launch(session, size);
      void session.finished.then(() => release(session));
      if (session.ending) {
        session.end();
        throw new Error('The terminal was turned off');
      }
      return {
        scope: session.grant.scope,
        output: child.stdout,
        finished: session.finished,
        write: data => child.stdin.write(data),
        resize: async ({ rows, columns }) => void control.write(`${rows} ${columns}\n`),
        async close() {
          stop(session, { exitCode: null });
          await session.finished;
        }
      };
    } catch (error) {
      await session.finished;
      release(session);
      throw new Error('The terminal could not start', { cause: error });
    }
  }

  return {
    available: () => grant !== undefined,
    state: () => ({ enabled: grant !== undefined, ...(grant && { scope: grant.scope }), active: active !== undefined }),
    /** 换成新的授权，空的表示关闭。`folders` 是整份名单，经 `inspectFolder` 核对后用不了的带上 `unusable`。 */
    set(next) {
      grant = next;
      if (active && !covers(next, active.grant)) stop(active, { exitCode: null, stopped: true });
    },
    open
  };
}
