import { createHash } from 'node:crypto';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, sep } from 'node:path';
import { lockedName } from './shared-names.mjs';

const SYSTEM = {
  darwin: ['/System', '/Library', '/usr', '/bin', '/sbin', '/dev', '/cores', '/private/etc', '/Applications'],
  win32: [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData]
}[process.platform] ?? ['/usr', '/bin', '/sbin', '/lib', '/etc', '/dev', '/proc', '/sys', '/boot', '/run'];

export const failure = (code, message = `Shared folder request failed: ${code}`) =>
  Object.assign(new Error(message), { code });

/** `path` 是不是 `directory` 本身或在它里面。两个都要是真实路径。 */
export const inside = (path, directory) =>
  path === directory || path.startsWith(directory.endsWith(sep) ? directory : directory + sep);

/** 真实位置；路径后半段还不存在时，按已有的部分算。大小写和 Unicode 写法也换成磁盘上的。 */
export async function realOf(path) {
  try {
    return await realpath(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(await realOf(parent), path.slice(parent.length));
  }
}

/** 不分大小写的磁盘把哪些写法当成同一个名字，这里就得到同一个结果。先转小写再转大写，单转一次会漏掉 `ſ`、`ß` 这类字母。 */
const folded = name => name.normalize('NFD').toLowerCase().toUpperCase().normalize('NFD');

const namesIn = path => path.split(sep).filter(Boolean);

/**
 * 只读的位置拆成两段：`at` 在磁盘上，按磁盘上的写法；`rest` 现在不存在，或要经过链接才到，没有可以对照的写法，
 * 所以比较时不分大小写和 Unicode 写法。区分大小写的磁盘上会多拦一点，不会少拦。
 */
async function placeOf(path) {
  const real = await realpath(path).catch(() => null);
  const parent = dirname(path);
  if (parent === path || (real && folded(real) === folded(path))) return { at: real ?? path, rest: [] };
  const { at, rest } = await placeOf(parent);
  return { at, rest: [...rest, folded(basename(path))] };
}

/** `path` 是不是这个只读的位置，或在它里面。 */
const within = (path, { at, rest }) => {
  if (!inside(path, at)) return false;
  const names = namesIn(path.slice(at.length));
  return rest.every((name, index) => index < names.length && folded(names[index]) === name);
};

/** `path` 是不是这个只读的位置，或它的上级。 */
const above = (path, { at, rest }) => {
  if (inside(at, path)) return true;
  const names = inside(path, at) ? namesIn(path.slice(at.length)) : [];
  return names.length > 0 && names.every((name, index) => folded(name) === rest[index]);
};

/** 不能共享的位置：磁盘根目录、主目录本身和它的上级、资源库、系统目录，以及放凭据的文件夹。 */
export function forbiddenFolder(path, home = homedir()) {
  if (path === parse(path).root || path === '/Volumes') return 'root';
  if (inside(home, path)) return 'home';
  if (inside(path, join(home, 'Library'))) return 'library';
  if (SYSTEM.some(directory => directory && inside(path, directory))) return 'system';
  if (path.split(sep).some(lockedName)) return 'locked';
  return null;
}

/** 标识只由位置决定，重启后不变，桌面的缓存才接得上；网络上只出现摘要，不出现路径。 */
const idOf = path => createHash('sha256').update(`aiao-shared-folder\0${path}`).digest('hex').slice(0, 16);

/**
 * 检查一个文件夹能不能共享；能读到内容才算数。读不到时分清两种：
 * `privacy` 是 macOS 没给隐私授权，要去系统设置里允许；`permission` 是这个账户本来就没有权限。
 */
export async function inspectFolder(path, home = homedir()) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw failure('invalid');
  const real = await realpath(path).catch(() => {
    throw failure('missing');
  });
  if (!(await lstat(real)).isDirectory()) throw failure('not_directory');
  /* 主目录自己也可能是链接，要和真实路径比。 */
  const reason = forbiddenFolder(real, await realpath(home).catch(() => home));
  if (reason) throw Object.assign(failure('forbidden'), { reason });
  await readdir(real).catch(error => {
    const code = error.code === 'EPERM' && process.platform === 'darwin' ? 'privacy' : 'permission';
    throw Object.assign(failure(code), { path: real });
  });
  return { id: idOf(real), path: real, name: basename(real) };
}

/**
 * 本人选定的共享文件夹。只有被控端能改这份清单，网络侧没有对应的接口。
 * 移除或改成只读时，正在进行的读写立刻收到中止信号。
 */
export function sharedFolders() {
  let folders = new Map();
  let idle = [];
  const listeners = new Set();
  const view = ({ id, name, writable }) => ({ id, name, writable });

  function retire(folder, next) {
    if (!next) folder.removed.abort();
    if (!next?.writable) folder.locked.abort();
  }

  return {
    list: () => [...folders.values()].map(view),
    get: id => folders.get(id),
    /**
     * 各个位置现在能不能改。给的都要是真实路径，最后一段可以还不存在。
     * `writable` 以最里面的共享为准；`holds` 看它自己或它里面有没有只读的共享，搬走、删掉它就会动到那里。
     */
    async permissions() {
      const all = [...folders.values(), ...idle];
      const open = all.filter(({ writable }) => writable).map(({ path }) => path);
      const fixed = all.filter(({ writable }) => !writable).map(({ path }) => path);
      /* 本人给只读的文件夹改了大小写，或把上级换成链接以后，现在的位置和原来的都算；可读写的只认原来的位置。 */
      const closed = await Promise.all([...fixed, ...(await Promise.all(fixed.map(realOf)))].map(placeOf));
      const deepest = depths => Math.max(-1, ...depths);
      const opened = path => deepest(open.filter(at => inside(path, at)).map(at => namesIn(at).length));
      const shut = path =>
        deepest(closed.filter(place => within(path, place)).map(({ at, rest }) => namesIn(at).length + rest.length));
      return {
        writable: path => opened(path) > shut(path),
        holds: path => closed.some(place => above(path, place))
      };
    },
    /**
     * 整份换掉清单。`entries` 来自 {@link inspectFolder}，另加名称与权限；没变的文件夹不受影响。
     * `unusable` 是本人也选了、但现在用不了的：不给桌面看，原来的位置仍按它自己的权限。
     */
    set(entries, unusable = []) {
      idle = unusable.map(({ path, writable }) => ({ path, writable: Boolean(writable) }));
      const next = new Map();
      const names = new Set();
      for (const { id, path, name, writable = false } of entries) {
        if (next.has(id)) continue;
        let label = name;
        for (let index = 2; names.has(label.toLowerCase()); index++) label = `${name} ${index}`;
        names.add(label.toLowerCase());
        const previous = folders.get(id);
        const kept = previous && previous.writable === Boolean(writable);
        next.set(id, {
          id,
          path,
          name: label,
          writable: Boolean(writable),
          removed: previous?.removed ?? new AbortController(),
          locked: kept ? previous.locked : new AbortController()
        });
      }
      const previous = folders;
      folders = next;
      for (const folder of previous.values()) retire(folder, next.get(folder.id));
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}
