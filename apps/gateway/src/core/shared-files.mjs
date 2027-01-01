import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  chmod,
  link,
  lstat,
  mkdir,
  open,
  opendir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  statfs,
  symlink
} from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { failure, inside } from './shared-folders.mjs';
import { lockedName, maybeKeyFile, newName, plainSegment, TEMPORARY, temporaryName } from './shared-names.mjs';

const BIG = { bigint: true };
const MAX_PATH = 4096;
const COPY_CHUNK = 1024 * 1024;
/** 网关被强行结束时会留下临时文件；这么久没有动过的才算残件，另一个网关正在写的不会被误删。 */
const ABANDONED_FILE_MS = 2 * 60_000;
const ABANDONED_FOLDER_MS = 60 * 60_000;
const LEFTOVER = new RegExp(`^${TEMPORARY.replaceAll('.', '\\.')}[\\da-f]{8}(?:-[\\da-f]{4}){3}-[\\da-f]{12}$`, 'u');
/** 同时查询属性的文件数；再多只是排队，不会更快。 */
const PARALLEL = 32;

const CODES = {
  ENOENT: 'missing',
  ENOTDIR: 'missing',
  ELOOP: 'missing',
  EEXIST: 'exists',
  ENOTEMPTY: 'exists',
  EACCES: 'permission',
  EPERM: 'permission',
  EROFS: 'permission',
  ENOSPC: 'full',
  EDQUOT: 'full',
  ENAMETOOLONG: 'invalid',
  EXDEV: 'unsupported'
};

/** 系统错误换成接口的原因码；说不清的一律是「暂时不可用」，不把远程路径带出去。 */
export function reasonOf(error) {
  if (typeof error?.code === 'string' && /^[a-z_]+$/u.test(error.code)) return error.code;
  return CODES[error?.code] ?? 'unavailable';
}

/** 内容或属性变了就不同。含变更时间（ctime），保留旧修改时间的覆盖也认得出来。 */
export const versionOf = info => [info.size, info.mtimeNs, info.ctimeNs, info.ino].map(n => n.toString(36)).join('-');

/** 标识带文件节点号：删掉一个文件夹、再把另一个改成同名，里面的条目不会被当成没变过。 */
function idOf(share, path, info) {
  const hash = createHash('sha256').update(`${share}\0${path}\0${info.dev}:${info.ino}`).digest();
  hash[6] = (hash[6] & 0x0f) | 0x80;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.toString('hex', 0, 16);
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

async function mapLimit(items, work) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await work(items[index]);
      }
    })
  );
  return results;
}

async function isPrivateKey(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => null);
  if (!handle) return true;
  try {
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(4), 0, 4, 0);
    /* Keynote 文稿是 ZIP，开头固定是 PK。 */
    return bytesRead < 4 || buffer.toString('latin1') !== 'PK\x03\x04';
  } finally {
    await handle.close();
  }
}

const joinPath = (parent, name) => (parent === '' ? name : `${parent}/${name}`);
const splitPath = path => {
  const cut = path.lastIndexOf('/');
  return { parent: path.slice(0, Math.max(0, cut)), name: path.slice(cut + 1) };
};

/**
 * 共享文件夹里的读写（ADESK-US-223）。每次操作都按真实路径重新核对范围、权限和版本，不相信调用方。
 * 路径一律是共享内的相对路径，用 `/` 分隔，空串表示共享文件夹本身。
 */
export function sharedFiles(folders) {
  function share(id, { write = false } = {}) {
    const folder = folders.get(id);
    if (!folder) throw failure('missing');
    if (write && !folder.writable) throw failure('read_only');
    return folder;
  }

  function partsOf(path) {
    if (typeof path !== 'string' || path.length > MAX_PATH) throw failure('invalid');
    if (path === '') return [];
    const parts = path.split('/');
    if (!parts.every(plainSegment)) throw failure('invalid');
    if (parts.some(lockedName)) throw failure('locked');
    return parts;
  }

  /** 真实路径要仍在共享里，而且不能绕到锁定的文件夹去（例如指向 `.git` 的链接）。 */
  function contained(folder, real) {
    if (!inside(real, folder.path)) throw failure('outside');
    if (real.slice(folder.path.length).split(sep).some(lockedName)) throw failure('locked');
    return real;
  }

  /** 找到一个已有条目。`follow` 为假时停在链接本身，用于改名、移动和删除；名字按磁盘上的写法核对。 */
  async function locate(folder, path, { follow = true } = {}) {
    const parts = partsOf(path);
    if (!parts.length) return folder.path;
    if (follow) return contained(folder, await realpath(join(folder.path, ...parts)));
    const parent = contained(folder, await realpath(join(folder.path, ...parts.slice(0, -1))));
    const place = join(parent, parts.at(-1));
    return (await lstat(place)).isSymbolicLink() ? place : contained(folder, await realpath(place));
  }

  /** 新建、改写、搬走或删掉这一处之前核对：它所在的文件夹要能改，它自己和它里面也没有只读的共享。 */
  async function assertChange(place) {
    const { writable, holds } = await folders.permissions();
    if (!writable(dirname(place)) || holds(place)) throw failure('read_only');
  }

  /** 已有的内容现在能不能改，链接看它指向的地方。给上锁这类不写磁盘的操作用。 */
  async function assertWritable(shareId, path) {
    const real = await locate(share(shareId, { write: true }), path);
    if (!(await folders.permissions()).writable(real)) throw failure('read_only');
  }

  async function directoryAt(folder, path) {
    const real = await locate(folder, path);
    if (!(await stat(real)).isDirectory()) throw failure('not_directory');
    return real;
  }

  /** 一个条目的说明。读不到内容的条目写明原因：锁定、指向共享之外，或不是普通文件。 */
  async function describe(folder, parent, name, absolute) {
    const own = await lstat(absolute, BIG);
    const path = joinPath(parent, name);
    const row = { id: idOf(folder.id, path, own), share: folder.id, parent, name, path };
    let info = own;
    let real = absolute;
    let blocked = lockedName(name) ? 'locked' : undefined;
    if (own.isSymbolicLink()) {
      row.link = true;
      if (!blocked) {
        try {
          real = contained(folder, await realpath(absolute));
          info = await stat(real, BIG);
        } catch (error) {
          blocked = ['outside', 'locked'].includes(error.code) ? error.code : 'missing';
        }
      }
    }
    const kind =
      info.isDirectory() ? 'directory'
      : info.isFile() ? 'file'
      : 'other';
    if (kind === 'other') blocked ??= 'special';
    if (!blocked && kind === 'file' && maybeKeyFile(real) && (await isPrivateKey(real))) blocked = 'locked';
    const changed = info.ctimeMs > own.ctimeMs ? info.ctimeMs : own.ctimeMs;
    return {
      ...row,
      kind,
      size: kind === 'file' && !blocked ? Number(info.size) : 0,
      created: Number(info.birthtimeMs),
      modified: Number(info.mtimeMs),
      updatedAt: new Date(Number(changed)).toISOString(),
      version: versionOf(info),
      ...(blocked && { blocked })
    };
  }

  async function entry(shareId, path) {
    const folder = share(shareId);
    if (path === '') {
      const info = await stat(folder.path, BIG);
      return {
        id: idOf(folder.id, '', info),
        share: folder.id,
        parent: null,
        name: folder.name,
        path: '',
        kind: 'directory',
        size: 0,
        created: Number(info.birthtimeMs),
        modified: Number(info.mtimeMs),
        updatedAt: new Date(Number(info.ctimeMs)).toISOString(),
        version: versionOf(info)
      };
    }
    if (typeof path !== 'string' || path.length > MAX_PATH) throw failure('invalid');
    const { parent, name } = splitPath(path);
    if (!plainSegment(name)) throw failure('invalid');
    /* 锁定的条目也给出说明，和列表一致：桌面按标识取时少了它，就会当成已经删除。 */
    return describe(folder, parent, name, join(await directoryAt(folder, parent), name));
  }

  async function clearLeftover(path) {
    await assertChange(path);
    const info = await lstat(path);
    const limit = info.isDirectory() ? ABANDONED_FOLDER_MS : ABANDONED_FILE_MS;
    if (Date.now() - info.mtimeMs > limit) await rm(path, { recursive: info.isDirectory(), force: true });
  }

  /** 一层文件夹里的名字，按编码顺序排好，翻页才不会重复或漏掉。顺带清掉上次没写完就被结束的残件。 */
  async function namesIn(folder, absolute) {
    const names = [];
    for await (const { name } of await opendir(absolute)) {
      if (!temporaryName(name)) names.push(name);
      else if (folder.writable && LEFTOVER.test(name)) await clearLeftover(join(absolute, name)).catch(() => undefined);
    }
    return names.sort((a, b) => (a < b ? -1 : 1));
  }

  /** 只读这一层，不进子文件夹。读的途中消失的条目直接略过。 */
  async function list(shareId, path, { after, limit = 10_000 } = {}) {
    const folder = share(shareId);
    const absolute = await directoryAt(folder, path);
    const names = await namesIn(folder, absolute);
    const start = after === undefined ? 0 : names.findIndex(name => name > after);
    const page = start < 0 ? [] : names.slice(start, start + limit);
    const rows = await mapLimit(page, name =>
      describe(folder, path, name, join(absolute, name)).catch(error => {
        if (reasonOf(error) === 'missing') return null;
        throw error;
      })
    );
    const more = start >= 0 && start + limit < names.length;
    return { entries: rows.filter(Boolean), ...(more && { next: page.at(-1) }) };
  }

  async function fileAt(folder, path) {
    const absolute = await locate(folder, path);
    const info = await stat(absolute, BIG);
    if (info.isDirectory()) throw failure('is_directory');
    if (!info.isFile()) throw failure('special');
    if (maybeKeyFile(absolute) && (await isPrivateKey(absolute))) throw failure('locked');
    return { absolute, info };
  }

  /** 打开一个文件读取；调用方负责关闭。属性取自打开后的句柄，与读到的内容是同一份。 */
  async function openFile(shareId, path) {
    const folder = share(shareId);
    const { absolute } = await fileAt(folder, path);
    const handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await handle.stat(BIG);
    return { handle, size: Number(info.size), version: versionOf(info), signal: folder.removed.signal };
  }

  async function absent(target) {
    const found = await lstat(target, BIG).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    return found;
  }

  /** 不覆盖地放到新名字：普通文件用硬链接占名字，名字已存在时系统会拒绝，中间没有空档。 */
  async function placeNew(source, target, { directory = false, keep = false } = {}) {
    if (!directory) {
      try {
        await link(source, target);
        if (!keep) await rm(source);
        return;
      } catch (error) {
        if (!['ENOTSUP', 'EPERM', 'EOPNOTSUPP', 'EMLINK'].includes(error.code)) throw error;
      }
    }
    /* 文件夹和不支持硬链接的磁盘只能先看再改名，中间有极短的空档。 */
    if (await absent(target)) throw failure('exists');
    await rename(source, target);
  }

  /**
   * 开始写一个文件。内容先进同一文件夹里的临时文件，`commit` 时再核对一次才换上去，
   * 所以中断不会留下半个文件，另一处硬链接的内容也不受影响。
   * `version` 是读到的版本；`null` 表示新建，同名已存在就拒绝。
   */
  async function writeFile(shareId, path, version) {
    const folder = share(shareId, { write: true });
    if (!partsOf(path).length) throw failure('invalid');
    const { parent, name } = splitPath(path);
    let target;
    let mode = 0o644;
    if (version === null) {
      if (!newName(name)) throw failure(lockedName(name) ? 'locked' : 'invalid');
      target = join(await directoryAt(folder, parent), name);
      if (await absent(target)) throw failure('exists');
    } else {
      const found = await fileAt(folder, path);
      if (versionOf(found.info) !== version) throw failure('conflict');
      target = found.absolute;
      mode = Number(found.info.mode) & 0o777;
    }
    await assertChange(target);
    const temporary = join(dirname(target), `${TEMPORARY}${randomUUID()}`);
    const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    let open_ = true;
    const close = async () => {
      if (!open_) return;
      open_ = false;
      await handle.close();
    };
    return {
      signal: folder.locked.signal,
      write: chunk => handle.writeFile(chunk),
      async commit() {
        await handle.chmod(mode);
        await handle.sync();
        await close();
        /* 内容传输可能很久，换上去之前重新核对权限和版本。 */
        if (folder.locked.signal.aborted) throw failure('read_only');
        await assertChange(target);
        if (version === null) await placeNew(temporary, target);
        else {
          const current = await absent(target);
          if (!current || versionOf(current) !== version) throw failure('conflict');
          await rename(temporary, target);
        }
        return entry(shareId, path);
      },
      async discard() {
        await close();
        await rm(temporary, { force: true });
      }
    };
  }

  async function makeDirectory(shareId, path) {
    const folder = share(shareId, { write: true });
    await mkdir(await destination(folder, path));
    return entry(shareId, path);
  }

  /** 改名、移动、复制和删除的来源：停在链接本身；文件和链接要核对版本，文件夹的版本随内容变，不核对。 */
  async function source(folder, path, version) {
    if (path === '') throw failure('invalid');
    const absolute = await locate(folder, path, { follow: false });
    const info = await lstat(absolute, BIG);
    const directory = info.isDirectory();
    if (!directory) {
      const { parent, name } = splitPath(path);
      const row = await describe(folder, parent, name, absolute);
      if (row.blocked === 'locked') throw failure('locked');
      if (row.version !== version) throw failure('conflict');
    }
    return { absolute, info, directory, link: info.isSymbolicLink() };
  }

  async function destination(folder, path) {
    if (!partsOf(path).length) throw failure('invalid');
    const { parent, name } = splitPath(path);
    if (!newName(name)) throw failure(lockedName(name) ? 'locked' : 'invalid');
    const target = join(await directoryAt(folder, parent), name);
    await assertChange(target);
    return target;
  }

  /** `replace` 是目标上那个文件的版本，给了才能替换它；替换后权限位不变。 */
  async function move(shareId, path, version, to, { replace } = {}) {
    const folder = share(shareId, { write: true });
    const from = await source(folder, path, version);
    await assertChange(from.absolute);
    const target = await destination(folder, to);
    if (from.directory && inside(target, from.absolute) && target !== from.absolute) throw failure('invalid');
    const there = await absent(target);
    /* 不区分大小写的磁盘上只改大小写时，新名字指向自己。 */
    if (there && there.ino === from.info.ino && there.dev === from.info.dev) await rename(from.absolute, target);
    else if (there) {
      if (replace === undefined || !there.isFile() || from.directory || from.link) throw failure('exists');
      if (versionOf(there) !== replace) throw failure('conflict');
      if (maybeKeyFile(target) && (await isPrivateKey(target))) throw failure('locked');
      await chmod(from.absolute, Number(there.mode) & 0o777);
      await rename(from.absolute, target);
    } else await placeNew(from.absolute, target, { directory: from.directory || from.link });
    return entry(shareId, to);
  }

  /** 共享所在磁盘的空间，单位是字节。 */
  async function space(shareId) {
    const { bsize, blocks, bfree, bavail } = await statfs(share(shareId).path);
    return { available: bavail * bsize, used: (blocks - bfree) * bsize };
  }

  /** 走遍一个文件夹，不跟随链接。里面有锁定的条目时由调用方决定怎么办；`tolerant` 时跳过打不开的子文件夹。 */
  async function* walk(absolute, { tolerant = false, relative = '' } = {}) {
    const directory = await opendir(absolute).catch(error => {
      if (tolerant && relative) return null;
      throw error;
    });
    if (!directory) return;
    for await (const item of directory) {
      if (temporaryName(item.name)) continue;
      const path = joinPath(relative, item.name);
      const locked =
        lockedName(item.name) ||
        (item.isFile() && maybeKeyFile(item.name) && (await isPrivateKey(join(absolute, item.name))));
      yield { path, absolute: join(absolute, item.name), item, locked };
      if (item.isDirectory() && !locked) yield* walk(join(absolute, item.name), { tolerant, relative: path });
    }
  }

  async function copyBytes(from, to, signal) {
    const input = await open(from, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const { mode } = await input.stat();
      const output = await open(to, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
      try {
        const buffer = Buffer.allocUnsafe(COPY_CHUNK);
        for (;;) {
          if (signal.aborted) throw failure('cancelled');
          const { bytesRead } = await input.read(buffer, 0, buffer.length);
          if (!bytesRead) break;
          await output.writeFile(buffer.subarray(0, bytesRead));
        }
        await output.chmod(mode & 0o777);
      } finally {
        await output.close();
      }
    } finally {
      await input.close();
    }
  }

  async function copyTree(from, to, signal) {
    await mkdir(to, { mode: 0o755 });
    for await (const { path, absolute, item, locked } of walk(from)) {
      if (signal.aborted) throw failure('cancelled');
      if (locked) throw failure('locked');
      const target = join(to, ...path.split('/'));
      if (item.isDirectory()) await mkdir(target);
      else if (item.isSymbolicLink()) await symlink(await readlink(absolute), target);
      else if (item.isFile()) await copyBytes(absolute, target, signal);
      else throw failure('special');
    }
  }

  /**
   * 在同一个共享里复制，内容不经过桌面。先做成临时条目，完整了才出现在目标名字上。
   * 来源在里层只读的共享里时也拒绝，和直接打开那个共享时一样。
   */
  async function copy(shareId, path, version, to, signal) {
    const folder = share(shareId, { write: true });
    const from = await source(folder, path, version);
    if (!(await folders.permissions()).writable(from.absolute)) throw failure('read_only');
    const target = await destination(folder, to);
    if (from.directory && inside(target, from.absolute)) throw failure('invalid');
    if (await absent(target)) throw failure('exists');
    const temporary = join(dirname(target), `${TEMPORARY}${randomUUID()}`);
    const stop = AbortSignal.any([folder.locked.signal, ...(signal ? [signal] : [])]);
    try {
      if (from.directory) await copyTree(from.absolute, temporary, stop);
      else if (from.link) await symlink(await readlink(from.absolute), temporary);
      else await copyBytes(from.absolute, temporary, stop);
      if (stop.aborted) throw failure('cancelled');
      await assertChange(target);
      await placeNew(temporary, target, { directory: from.directory || from.link });
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
    return entry(shareId, to);
  }

  /** 删除前给用户看的数目。含锁定内容的文件夹不能删，也不能靠数目猜出里面是什么。 */
  async function summary(shareId, path) {
    const folder = share(shareId);
    const absolute = await locate(folder, path, { follow: false });
    const info = await lstat(absolute);
    if (!info.isDirectory()) return { items: 1, bytes: info.size, locked: false };
    let items = 0;
    let bytes = 0;
    let locked = false;
    for await (const found of walk(absolute, { tolerant: true })) {
      items++;
      locked ||= found.locked;
      if (found.item.isFile() && !found.locked) bytes += (await lstat(found.absolute).catch(() => ({ size: 0 }))).size;
    }
    return { items, bytes, locked };
  }

  /** 立即删除，不进废纸篓；链接只删链接本身。 */
  async function remove(shareId, path, version) {
    const folder = share(shareId, { write: true });
    const from = await source(folder, path, version);
    if (from.directory) for await (const { locked } of walk(from.absolute)) if (locked) throw failure('locked');
    if (folder.locked.signal.aborted) throw failure('read_only');
    await assertChange(from.absolute);
    await rm(from.absolute, { recursive: from.directory });
  }

  /** 按名字查找，不看内容。到时间或数量上限就停下，并说明结果不完整。 */
  async function search(shareId, path, query, { limit = 200, timeoutMs = 5000, signal } = {}) {
    if (typeof query !== 'string' || !query.trim() || query.length > 256) throw failure('invalid');
    const folder = share(shareId);
    const absolute = await directoryAt(folder, path);
    const needle = query.trim().toLowerCase();
    const deadline = Date.now() + timeoutMs;
    const entries = [];
    for await (const found of walk(absolute, { tolerant: true })) {
      if (signal?.aborted) throw failure('cancelled');
      if (entries.length >= limit || Date.now() > deadline) return { entries, partial: true };
      const { name } = found.item;
      if (!name.toLowerCase().includes(needle)) continue;
      const parent = joinPath(path, splitPath(found.path).parent).replace(/\/$/u, '');
      entries.push(await describe(folder, parent, name, found.absolute).catch(() => null));
    }
    return { entries: entries.filter(Boolean), partial: false };
  }

  /**
   * 编辑器一次要载入的全部文件（ADESK-US-224）。`listed` 是 Git 给出的清单，没有时走遍整个文件夹。
   * 链接和读不到的只数个数。多于 `limit` 个时不带清单，只说明实际有多少、多大。
   */
  async function inventory(shareId, path, { listed, limit, timeoutMs = 20_000, signal }) {
    const absolute = await directoryAt(share(shareId), path);
    const deadline = Date.now() + timeoutMs;
    const total = { count: 0, bytes: 0, largest: null, skipped: 0, partial: false };
    const late = () => {
      if (signal?.aborted) throw failure('cancelled');
      return (total.partial ||= Date.now() > deadline);
    };
    const names = listed ?? [];
    if (!listed)
      for await (const { path: name, item, locked } of walk(absolute, { tolerant: true })) {
        if (late()) break;
        if (item.name !== '.git' && (locked || !item.isDirectory())) names.push(name);
      }
    const rows = await mapLimit(names, async name => {
      if (late()) return null;
      const place = join(absolute, ...name.split('/'));
      const info = await lstat(place, BIG).catch(() => null);
      /* 暂存区里还有、磁盘上已经删掉的。 */
      if (!info) return null;
      const locked = name.split('/').some(lockedName) || (maybeKeyFile(name) && (await isPrivateKey(place)));
      if (locked || !info.isFile()) return void total.skipped++;
      const size = Number(info.size);
      total.count++;
      total.bytes += size;
      if (!total.largest || size > total.largest.size) total.largest = { path: name, size };
      return { path: name, size, version: versionOf(info) };
    });
    const files = total.partial || total.count > limit ? [] : rows.filter(Boolean);
    return { ...total, files };
  }

  return {
    assertWritable,
    entry,
    list,
    inventory,
    openFile,
    writeFile,
    makeDirectory,
    move,
    copy,
    summary,
    space,
    remove,
    search,
    /** 给变化通知和 Git 用：核对过的文件夹真实路径。 */
    directory: async (shareId, path, options) => {
      const folder = share(shareId, options);
      return { folder, absolute: await directoryAt(folder, path) };
    }
  };
}
