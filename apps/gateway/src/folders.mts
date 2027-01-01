import { realpath } from 'node:fs/promises';
import { basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { inspectFolder, type FolderFailure, type FolderProblem } from './core/shared-folders.mjs';
import { createShared } from './core/shared.mjs';

/** 本人在 Mica 里共享的一个文件夹（ADESK-US-223）。`path` 是真实路径，不传给桌面。 */
export interface SharedFolder {
  path: string;
  name: string;
  writable: boolean;
}

/** `checking`：macOS 正在问本人能不能访问，还没有结果。 */
export type FolderState = 'checking' | 'ready' | FolderProblem;

export const MAX_FOLDERS = 32;
/** 每次最多等这么久；宿主 15 秒收不到回答就当作服务坏了，而 macOS 的授权询问没有时限。 */
const ANSWER_MS = 5000;

const REASONS = {
  root: '不能共享整个磁盘',
  home: '不能共享整个个人文件夹，请选里面的一个文件夹',
  library: '资源库里有其他应用的数据和密码，不能共享',
  system: '系统文件夹不能共享',
  locked: '这里可能放着密钥，不能共享'
};
const PROBLEMS: Partial<Record<FolderProblem, string>> = { not_directory: '不是文件夹', missing: '找不到' };

/** 名称给桌面看，也是它在「网络」里的文件夹名，所以不能有斜杠。 */
export const folderName = (value: unknown): value is string =>
  typeof value === 'string' &&
  value === value.trim() &&
  value.length > 0 &&
  value.length <= 100 &&
  !/[\p{Cc}/\\]/u.test(value);

const taken = (folders: readonly SharedFolder[], name: string) =>
  folders.some(folder => folder.name.toLowerCase() === name.toLowerCase());

function freeName(folders: readonly SharedFolder[], path: string) {
  const base =
    basename(path)
      .replace(/[\p{Cc}/\\]/gu, '_')
      .slice(0, 90)
      .trim() || '_';
  let name = base;
  for (let index = 2; taken(folders, name); index++) name = `${base} ${index}`;
  return name;
}

/**
 * 共享清单：核对每个文件夹现在能不能用，能用的才交给网关。
 * `list` 取本人的设置。放开权限用 `save`，写下来了才生效；收回权限用 `revoke`，先改好、让 `apply` 生效再写。
 * 能用的可能变了就叫 `changed`。
 */
export function folderDesk(
  list: () => readonly SharedFolder[],
  save: (folders: SharedFolder[]) => Promise<void>,
  revoke: (folders: SharedFolder[], apply: () => void) => Promise<void>,
  changed: () => void
) {
  const shared = createShared();
  const found = new Map<string, { state: FolderState; id?: string }>();
  const running = new Map<string, Promise<void>>();

  const usable = () =>
    list().flatMap(folder => {
      const { state, id } = found.get(folder.path) ?? {};
      return state === 'ready' && id ? [{ ...folder, id }] : [];
    });
  const isUnusable = ({ path }: SharedFolder) => found.get(path)?.state !== 'ready';

  /** 整份名单，给终端划范围：现在用不了的也要在里面，否则里层只读的会落到外层的可读写。 */
  const listed = () => list().map(folder => ({ ...folder, ...(isUnusable(folder) && { unusable: true }) }));

  /** 网络共享也一样：用不了的不给桌面，但要让网关知道它在哪里、能不能改。 */
  function apply() {
    shared.set(usable(), list().filter(isUnusable));
    changed();
  }

  async function examine(path: string) {
    try {
      const folder = await inspectFolder(path);
      /* 原来的位置换成了通往别处的链接：本人没有选过那里。 */
      return folder.path === path ? { state: 'ready' as const, id: folder.id } : { state: 'missing' as const };
    } catch (error) {
      return { state: (error as FolderFailure).code };
    }
  }

  /** 同一个文件夹同时只查一次：上一次可能还在等本人回答 macOS 的询问。 */
  function check(path: string): Promise<void> {
    const waiting = running.get(path);
    if (waiting) return waiting;
    if (!found.has(path)) found.set(path, { state: 'checking' });
    const task = examine(path).then(result => {
      running.delete(path);
      found.set(path, result);
      apply();
    });
    running.set(path, task);
    return task;
  }

  const checkAll = () =>
    Promise.race([Promise.all(list().map(({ path }) => check(path))), delay(ANSWER_MS, undefined, { ref: false })]);

  async function update(folders: SharedFolder[]) {
    await save(folders);
    apply();
  }

  /** 选中的都加进来，默认只读；不能共享的说明原因。没有授权的也加进来，本人给了授权就能用。 */
  async function add(paths: readonly string[]) {
    const wanted = await Promise.all(
      paths.slice(0, MAX_FOLDERS).map(async path => {
        const real = await realpath(path).catch(() => path);
        const late = delay(ANSWER_MS, undefined, { ref: false });
        return { name: basename(path) || path, path: real, reason: await Promise.race([refusal(real), late]) };
      })
    );
    const folders = [...list()];
    const added: string[] = [];
    const refused: { name: string; reason: string }[] = [];
    for (const { name, path, reason } of wanted) {
      const problem: string | undefined =
        reason ??
        (folders.some(folder => folder.path === path) ? '已经共享了'
        : folders.length >= MAX_FOLDERS ? `最多共享 ${MAX_FOLDERS} 个文件夹`
        : undefined);
      if (problem) {
        refused.push({ name, reason: problem });
        continue;
      }
      const folder = { path, name: freeName(folders, path), writable: false };
      folders.push(folder);
      added.push(folder.name);
    }
    if (added.length) {
      await update(folders);
      await checkAll();
    }
    return { added, refused };
  }

  /** 位置本身就不行的才拒绝；没有授权、还在询问的返回空。 */
  async function refusal(path: string) {
    if (/\.app$/iu.test(path)) return '应用请到「远程窗口」里添加';
    try {
      await inspectFolder(path);
      return undefined;
    } catch (error) {
      const { code, reason } = error as FolderFailure;
      return reason ? REASONS[reason] : PROBLEMS[code];
    }
  }

  async function change(path: unknown, { name, writable }: { name?: unknown; writable?: unknown }) {
    const folder = list().find(entry => entry.path === path);
    if (!folder) return '这个文件夹已经不在共享名单里。';
    const others = list().filter(entry => entry !== folder);
    if (name !== undefined && !folderName(name)) return '名称不能为空，不能有斜杠，最多 100 个字。';
    if (name !== undefined && taken(others, name)) return '已经有同名的共享文件夹。';
    if (writable !== undefined && typeof writable !== 'boolean') return '权限无效。';
    const next = { ...folder, name: name ?? folder.name, writable: writable ?? folder.writable };
    const folders = list().map(entry => (entry === folder ? next : entry));
    await (folder.writable && !next.writable ? revoke(folders, apply) : update(folders));
    return undefined;
  }

  return {
    shared,
    listed,
    add,
    change,
    check: checkAll,
    async remove(path: unknown) {
      const folders = list().filter(folder => folder.path !== path);
      found.delete(String(path));
      await revoke(folders, apply);
    },
    view: () => list().map(folder => ({ ...folder, state: found.get(folder.path)?.state ?? 'checking' }))
  };
}
