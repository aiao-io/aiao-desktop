import type { TransactionExecutor } from '@aiao/rx';

import { DesktopFile } from '../disk/desktop-file.entity';
import { DATA_LOCATION_KEY, RESTORE_PENDING_KEY, commitDataLocation, dataLocation } from './desktop-data-location';
import { ERASE_PENDING_KEY, type WorkspaceSelectionStorage } from './desktop-erase';
import { DATA_WRITE_LOCK } from './desktop-location-guard';
import { RESTORE_LOCK, recoverPendingRestore, restoreDesktopData } from './desktop-restore';
import { SCHEMA_RECORD_KEY } from './schema-version';
import { SystemPreference } from './system-preference.entity';
import { STARTUP_LOCK } from './tab-sync';

export const STARTER_PENDING_KEY = 'aiao-desktop:starter-pending';
export const MAX_WORKSPACE_ARCHIVE_BYTES = 8 * 1024 * 1024;
const MAX_BLOBS = 512;
const STAGED_BATCH_SIZE = 24;
const BLOB_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const DATABASE_NAME = /^aiao-desktop(?:-([0-9a-f]{12}))?@0_1\.sqlite$/u;
const SQLITE_HEADER = new TextEncoder().encode('SQLite format 3\0');

type WorkspaceBytes = Uint8Array<ArrayBuffer>;

interface InitialWorkspaceArchive {
  readonly database: WorkspaceBytes;
  readonly blobs: readonly { readonly id: string; readonly contents: WorkspaceBytes }[];
}

export interface InitialWorkspaceHost {
  readonly storage: WorkspaceSelectionStorage;
  readonly exclusive: <T>(lock: string, task: () => Promise<T>) => Promise<T>;
  readonly isEmpty: () => Promise<boolean>;
  /** 存储根下有内容的数据库文件名；刚创建、还没写入的不算。 */
  readonly databases: () => Promise<readonly string[]>;
  readonly write: (path: readonly string[], contents: WorkspaceBytes) => Promise<void>;
  readonly discard: (name: string) => Promise<void>;
  readonly generation: () => string;
}

/** 校验内置工作区包的版本、文件名与字节边界，再切出 SQLite 和文件体。 */
export function readInitialWorkspaceArchive(buffer: ArrayBuffer): InitialWorkspaceArchive {
  if (buffer.byteLength < 4 || buffer.byteLength > MAX_WORKSPACE_ARCHIVE_BYTES)
    throw new Error('The built-in desktop volume size is invalid.');
  const length = new DataView(buffer).getUint32(0, true);
  if (length > buffer.byteLength - 4) throw new Error('The built-in desktop volume header is truncated.');
  const header: unknown = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, length)));
  const { databaseBytes, blobs } = readManifest(header);
  const bytes = new Uint8Array(buffer, 4 + length);
  if (databaseBytes > bytes.length || !SQLITE_HEADER.every((byte, index) => bytes[index] === byte))
    throw new Error('The built-in desktop database is invalid.');
  let offset = databaseBytes;
  const files = blobs.map(([id, size]) => {
    const end = offset + size;
    if (end > bytes.length) throw new Error('The built-in desktop file is truncated.');
    const contents = bytes.subarray(offset, end);
    offset = end;
    return { id, contents };
  });
  if (offset !== bytes.length) throw new Error('The built-in desktop volume has trailing data.');
  return { database: bytes.subarray(0, databaseBytes), blobs: files };
}

function readManifest(value: unknown): { databaseBytes: number; blobs: [string, number][] } {
  if (!value || typeof value !== 'object') throw new Error('The built-in desktop volume header is invalid.');
  const { version, databaseBytes, blobs } = value as Record<string, unknown>;
  if (
    version !== 1 ||
    !nonNegativeInteger(databaseBytes) ||
    databaseBytes < SQLITE_HEADER.length ||
    !Array.isArray(blobs) ||
    blobs.length > MAX_BLOBS
  )
    throw new Error('The built-in desktop volume header is invalid.');
  const ids = new Set<string>();
  return { databaseBytes, blobs: blobs.map((entry: unknown) => readEntry(entry, ids)) };
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function readEntry(entry: unknown, ids: Set<string>): [string, number] {
  if (!Array.isArray(entry) || entry.length !== 2) throw new Error('The built-in desktop file entry is invalid.');
  const [id, size] = entry as [unknown, unknown];
  if (typeof id !== 'string' || !BLOB_ID.test(id) || ids.has(id) || !nonNegativeInteger(size))
    throw new Error('The built-in desktop file entry is invalid.');
  ids.add(id);
  return [id, size];
}

function starterStorage(storage: WorkspaceSelectionStorage): WorkspaceSelectionStorage {
  const keyFor = (key: string) => (key === RESTORE_PENDING_KEY ? STARTER_PENDING_KEY : key);
  return {
    getItem: key => storage.getItem(keyFor(key)),
    setItem: (key, value) => storage.setItem(keyFor(key), value),
    removeItem: key => storage.removeItem(keyFor(key))
  };
}

function pathsFor(generation: string): { database: string; files: string } {
  const location = dataLocation(generation);
  return { database: `${location.databaseName}@0_1.sqlite`, files: location.filesRoot };
}

async function writeVolume(
  host: InitialWorkspaceHost,
  paths: ReturnType<typeof pathsFor>,
  volume: InitialWorkspaceArchive
) {
  const files = volume.blobs.map(blob => ({ path: [paths.files, 'blobs', blob.id], contents: blob.contents }));
  for (let offset = 0; offset < files.length; offset += STAGED_BATCH_SIZE) {
    const batch = files.slice(offset, offset + STAGED_BATCH_SIZE);
    const writes = await Promise.allSettled(batch.map(file => host.write(file.path, file.contents)));
    const failure = writes.find(write => write.status === 'rejected');
    if (failure) throw failure.reason;
  }
  /* 数据库最后写：{@link strandedGeneration} 凭它在不在判断这个代际写全了没有。 */
  await host.write([paths.database], volume.database);
}

/**
 * 指针在 localStorage 里，浏览器隔几秒才写盘；进程在那之前死掉，库还在，却没有东西指向它。
 * 没有默认库、又只有一个代际时，它就是原来那个；其余情况分不清哪个是当前的，返回 `null`，不猜。
 */
function strandedGeneration(databases: readonly string[]): string | null {
  const found = databases.map(name => DATABASE_NAME.exec(name)).filter(match => match !== null);
  return found.length === 1 ? (found[0][1] ?? null) : null;
}

/** 空工作区先准备新代际，再以同一恢复协议提交指针；指针丢失的唯一代际直接认回。已有卷和主动恢复任务仍使用各自的入口。 */
export function installInitialWorkspace(
  host: InitialWorkspaceHost,
  load: () => Promise<InitialWorkspaceArchive>
): Promise<boolean> {
  return host.exclusive(RESTORE_LOCK, () => host.exclusive(STARTUP_LOCK, install));

  async function install(): Promise<boolean> {
    const { storage } = host;
    if (storage.getItem(RESTORE_PENDING_KEY) !== null || storage.getItem(ERASE_PENDING_KEY) !== null) return false;
    const stagingStorage = starterStorage(storage);
    const discard = async (generation: string) => {
      const paths = pathsFor(generation);
      await host.discard(paths.database);
      await host.discard(paths.files);
    };
    await recoverPendingRestore({ storage: stagingStorage, discard });
    if (storage.getItem(DATA_LOCATION_KEY) !== null) return false;
    if (!(await host.isEmpty())) {
      const stranded = strandedGeneration(await host.databases());
      if (stranded === null) return false;
      await host.exclusive(DATA_WRITE_LOCK, async () => commitDataLocation(storage, null, stranded));
      return true;
    }
    const volume = await load();
    await restoreDesktopData(
      {
        storage: stagingStorage,
        discard,
        prepare: generation => writeVolume(host, pathsFor(generation), volume),
        exclusiveWrite: task => host.exclusive(DATA_WRITE_LOCK, task),
        generation: host.generation
      },
      null
    );
    return true;
  }
}

/** 只有构建生成的初始库带这一标记。 */
export function isInitialWorkspaceSchema(record: unknown): boolean {
  return typeof record === 'object' && record !== null && 'starterVolume' in record && record.starterVolume === 1;
}

/** 首次挂载之前在同一事务写入复制时刻并清除标记。 */
export async function stampInitialWorkspace(
  executor: Pick<TransactionExecutor, 'query' | 'tableRef'>,
  now: Date
): Promise<void> {
  const date = now.toISOString();
  const files = executor.tableRef(DesktopFile);
  const preferences = executor.tableRef(SystemPreference);
  await executor.query(`UPDATE ${files} SET "createdAt" = ?, "updatedAt" = ?, "modified_at" = ?`, [date, date, date]);
  await executor.query(
    `UPDATE ${preferences} SET "value" = json_set("value", '$.seededAt', ?) WHERE "key" = 'seed:disk'`,
    [now.getTime()]
  );
  await executor.query(`UPDATE ${preferences} SET "value" = json_remove("value", '$.starterVolume') WHERE "key" = ?`, [
    SCHEMA_RECORD_KEY
  ]);
}
