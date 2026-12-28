import {
  DATA_LOCATION_KEY,
  dataLocation,
  isDataGeneration,
  readDataSelection,
  requireRestoreGeneration,
  serializeDataSelection,
  type DesktopDataSelection
} from './desktop-data-location';
import {
  ERASE_PENDING_KEY,
  beginDesktopErase,
  pendingEraseGeneration,
  type WorkspaceSelectionStorage
} from './desktop-erase';
import { DATA_WRITE_LOCK } from './desktop-location-guard';
import { isNotFound, removeOpfsEntry, writeOpfsFile } from './desktop-opfs';
import { RESTORE_LOCK } from './desktop-restore';
import { STARTUP_LOCK } from './tab-sync';

/** 记录放在 OPFS 根目录；名字不匹配抹除的删除规则，抹掉数据之后仍靠它认出旧指针。 */
export const LOCATION_RECORD_FILE = 'aiao-desktop-location.json';
/** 磁盘上的指针最多落后约一分钟，记住最近几个被取代的代际足够。 */
const MAX_SUPERSEDED = 8;

/**
 * 浏览器里当前数据位置的落盘副本。localStorage 的指针要隔几秒到一分钟才写盘，浏览器进程在那之前死掉，
 * 磁盘上留下的是旧指针；这份记录写完就在盘上，下一次启动凭 `supersedes` 认出旧指针并改正。
 */
export interface DataLocationRecord extends DesktopDataSelection {
  readonly active: string;
  /** 被取代过的活动代际，`null` 是默认库。代际随机生成，被取代的不会再成为当前。 */
  readonly supersedes: readonly (string | null)[];
  /** 抹除已经开始、还没有删完。 */
  readonly erasing: boolean;
}

export interface LocationRecordFile {
  /** 没有记录时返回 `null`。 */
  readonly read: () => Promise<string | null>;
  readonly write: (contents: string) => Promise<void>;
  readonly remove: () => Promise<void>;
}

export interface DataLocationHost {
  readonly storage: WorkspaceSelectionStorage;
  readonly record: LocationRecordFile;
  readonly exclusive: <T>(lock: string, task: () => Promise<T>) => Promise<T>;
  /** 这个代际（`null` 是默认库）的数据库文件在不在。 */
  readonly hasDatabase: (generation: string | null) => Promise<boolean>;
}

export interface DurableSelectionOptions {
  readonly record?: LocationRecordFile;
  /** 记录写不下时照样改 localStorage。只给抹除用：存储坏了，抹除是用户唯一的出路。 */
  readonly bestEffort?: boolean;
}

export function browserLocationRecord(): LocationRecordFile {
  const root = () => navigator.storage.getDirectory();
  return {
    read: async () => {
      const directory = await root();
      const handle = await directory.getFileHandle(LOCATION_RECORD_FILE).catch((error: unknown) => {
        if (isNotFound(error)) return null;
        throw error;
      });
      return handle && (await (await handle.getFile()).text());
    },
    write: async contents => writeOpfsFile(await root(), [LOCATION_RECORD_FILE], new TextEncoder().encode(contents)),
    remove: async () => removeOpfsEntry(await root(), LOCATION_RECORD_FILE)
  };
}

/** 切换活动代际时先把记录写到盘上，再改 localStorage；其余键原样透传。调用方持有恢复锁。 */
export function durableSelection(
  local: WorkspaceSelectionStorage,
  { record = browserLocationRecord(), bestEffort = false }: DurableSelectionOptions = {}
): WorkspaceSelectionStorage {
  /** 切走了、还没写进记录的代际：记录当时写不下的话，补写时仍要认得它们。 */
  let replaced: (string | null)[] = [];
  return {
    getItem: key => local.getItem(key),
    setItem: (key, value) => (key === DATA_LOCATION_KEY ? select(value) : local.setItem(key, value)),
    removeItem: key => (key === ERASE_PENDING_KEY ? finishErase() : local.removeItem(key))
  };

  async function select(value: string): Promise<void> {
    const selection = readDataSelection({ getItem: () => value });
    replaced.push(currentGeneration(local));
    const undo = await attempt(() => replaceRecord(selection, pendingEraseGeneration(local) === selection.active));
    try {
      await local.setItem(DATA_LOCATION_KEY, value);
    } catch (error) {
      /* 指针没有切过去，记录也要退回，否则下一次启动会打开这个没被采用的代际。 */
      await undo?.();
      throw error;
    }
  }

  async function replaceRecord(selection: DesktopDataSelection, erasing: boolean): Promise<() => Promise<void>> {
    const before = await readRecord(record);
    const active = requireRestoreGeneration(selection.active);
    const known = before ? [...before.supersedes, before.active] : [];
    const supersedes = supersededBy(active, [...known, ...replaced]);
    await record.write(serialize({ active, previous: selection.previous, supersedes, erasing }));
    replaced = [];
    return () => (before ? record.write(serialize(before)) : record.remove());
  }

  /** 存储满时开始的抹除写不下记录，删完才有空间：这里一并补上，否则崩溃后仍会打开已经删掉的库。 */
  async function finishErase(): Promise<void> {
    await attempt(async () => {
      const current = await readRecord(record);
      const selection = readDataSelection(local);
      if (current?.erasing || current?.active !== selection.active) await replaceRecord(selection, false);
    });
    await local.removeItem(ERASE_PENDING_KEY);
  }

  async function attempt<T>(task: () => Promise<T>): Promise<T | undefined> {
    try {
      return await task();
    } catch (error) {
      if (!bestEffort) throw error;
      console.warn('The desktop data location record could not be updated.', error);
      return undefined;
    }
  }
}

/**
 * 启动时、任何人读指针之前调用：localStorage 里的指针若是记录取代过的，就改成记录里的。
 * 先不加锁比较，对得上（绝大多数启动）就不等别的标签页；对不上再拿锁重读——可能只是别的标签页正切换到一半。
 */
export async function settleDataLocation(host: DataLocationHost): Promise<void> {
  if (await settled(host)) return;
  await host.exclusive(RESTORE_LOCK, () =>
    host.exclusive(STARTUP_LOCK, () => host.exclusive(DATA_WRITE_LOCK, () => correctSelection(host)))
  );
}

/** 记录里仍在用的代际（当前与上一代），没有记录时为空。读不出来就抛错：拿不准时不能删任何一个。 */
export async function recordedGenerations(): Promise<readonly (string | null)[]> {
  const current = await readRecord(browserLocationRecord());
  return current ? [current.active, current.previous] : [];
}

/** 浏览器启动时的对照；没有 Web Locks 或 OPFS 的环境写不出记录，也就没有可对的。 */
export async function settleBrowserDataLocation(): Promise<void> {
  const { locks, storage } = navigator;
  if (!locks || !storage?.getDirectory) return;
  const root = await storage.getDirectory();
  await settleDataLocation({
    storage: localStorage,
    record: browserLocationRecord(),
    exclusive: (lock, task) => locks.request(lock, task),
    hasDatabase: generation => hasDatabase(root, generation)
  });
}

async function settled({ storage, record }: DataLocationHost): Promise<boolean> {
  try {
    const raw = await record.read();
    return raw === null || staleParts(storage, parseRecord(raw)) === null;
  } catch {
    /* 读不懂也可能是别的标签页正在写：拿到锁之后再读一次，那时才算数。 */
    return false;
  }
}

async function correctSelection(host: DataLocationHost): Promise<void> {
  const { storage } = host;
  const current = await readRecord(host.record);
  const stale = current && staleParts(storage, current);
  if (!stale) return;
  if (stale.selection && (await pointsNowhere(host, current))) return;
  /* 抹除意图没来得及写盘就断了：补回来，随后的启动照常接着删完。 */
  if (stale.selection && current.erasing) await beginDesktopErase(storage, current.active);
  else if (stale.eraseIntent) await storage.removeItem(ERASE_PENDING_KEY);
  if (stale.selection) await storage.setItem(DATA_LOCATION_KEY, serializeDataSelection(current));
}

/**
 * 记录指向的库不在、指针指向的库还在：不采信。旧构建不认这份记录，会清掉它指向的库、改用指针指向的那份；
 * 抹除没删完时新库本来就还没建，不算。
 */
async function pointsNowhere(host: DataLocationHost, record: DataLocationRecord): Promise<boolean> {
  if (record.erasing || (await host.hasDatabase(record.active))) return false;
  return host.hasDatabase(currentGeneration(host.storage));
}

interface StaleParts {
  readonly selection: boolean;
  /** 意图对应的抹除已经做完，只是删掉它的那次改动没写盘。 */
  readonly eraseIntent: boolean;
}

/** 都不旧时返回 `null`：与记录一致，或者是旧构建后来写的（以它为准），或者已经损坏（留给启动检查报告）。 */
function staleParts(storage: WorkspaceSelectionStorage, record: DataLocationRecord): StaleParts | null {
  let active: string | null;
  let intent: string | null;
  try {
    active = readDataSelection(storage).active;
    intent = pendingEraseGeneration(storage);
  } catch {
    return null;
  }
  const selection = record.supersedes.includes(active);
  if (!selection && active !== record.active) return null;
  const finished = record.supersedes.includes(intent) || (intent === record.active && !record.erasing);
  const eraseIntent = intent !== null && finished;
  return selection || eraseIntent ? { selection, eraseIntent } : null;
}

/** 坏指针不算一个代际：抹除正是从它恢复的办法，不能因为它读不懂就停下。 */
function currentGeneration(storage: WorkspaceSelectionStorage): string | null {
  try {
    return readDataSelection(storage).active;
  } catch {
    return null;
  }
}

/** 默认库只要被取代过一次就不会再是当前，始终保留；其余只留最近几个。 */
function supersededBy(active: string, replaced: readonly (string | null)[]): (string | null)[] {
  const generations = new Set(replaced.filter(generation => generation !== null && generation !== active));
  return [null, ...[...generations].slice(-MAX_SUPERSEDED)];
}

/** 读不懂的记录当作没有：不采信，也不拦住启动和恢复，下一次切换会重写它。 */
async function readRecord(file: LocationRecordFile): Promise<DataLocationRecord | null> {
  const raw = await file.read();
  if (raw === null) return null;
  try {
    return parseRecord(raw);
  } catch (error) {
    console.warn('The desktop data location record is ignored.', error);
    return null;
  }
}

function parseRecord(raw: string): DataLocationRecord {
  const { active, previous } = readDataSelection({ getItem: () => raw });
  const { supersedes, erasing } = JSON.parse(raw) as Record<string, unknown>;
  if (
    active === null ||
    !Array.isArray(supersedes) ||
    !supersedes.every(isDataGeneration) ||
    supersedes.includes(active) ||
    typeof erasing !== 'boolean'
  )
    throw new Error('The desktop data location record is damaged.');
  return { active, previous, supersedes, erasing };
}

const serialize = ({ active, previous, supersedes, erasing }: DataLocationRecord): string =>
  JSON.stringify({ version: 1, active, previous, supersedes, erasing });

async function hasDatabase(root: FileSystemDirectoryHandle, generation: string | null): Promise<boolean> {
  const prefix = `${dataLocation(generation).databaseName}@`;
  for await (const name of root.keys()) if (name.startsWith(prefix) && name.endsWith('.sqlite')) return true;
  return false;
}
