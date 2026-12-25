import { createHash } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeOpfs } from '../testing/fake-opfs';
import {
  DATA_LOCATION_KEY,
  RESTORE_PENDING_KEY,
  commitDataLocation,
  dataLocation,
  readDataSelection
} from './desktop-data-location';
import {
  ERASE_PENDING_KEY,
  beginDesktopErase,
  browserEraseHost,
  pendingEraseGeneration,
  resumeDesktopErase,
  type DesktopEraseHost,
  type WorkspaceSelectionStorage
} from './desktop-erase';
import { DATA_WRITE_LOCK, DesktopLocationGuard } from './desktop-location-guard';
import {
  LOCATION_RECORD_FILE,
  browserLocationRecord,
  durableSelection,
  recordedGenerations,
  settleBrowserDataLocation,
  settleDataLocation,
  type DataLocationHost
} from './desktop-location-record';
import { RESTORE_LOCK, recoverPendingRestore, restoreDesktopData, type DesktopRestoreHost } from './desktop-restore';
import { STARTER_PENDING_KEY, installInitialWorkspace } from './desktop-starter';
import { prepareBrowserInitialWorkspace } from './desktop-starter-browser';
import { STARTUP_LOCK } from './tab-sync';

const base = 'https://desktop.example/';
const G1 = '111111111111';
const G2 = '222222222222';
const G3 = '333333333333';
const pointer = (active: string | null, previous: string | null = null) =>
  JSON.stringify({ version: 1, active, previous });
const record = (active: string, supersedes: (string | null)[], extra: object = {}) =>
  JSON.stringify({ version: 1, active, previous: null, supersedes, erasing: false, ...extra });
const databaseOf = (generation: string | null) => `${dataLocation(generation).databaseName}@0_1.sqlite`;
const generationName = () => crypto.randomUUID().replaceAll('-', '').slice(0, 12);

function volume() {
  const header = new TextEncoder().encode(JSON.stringify({ version: 1, databaseBytes: 512, blobs: [] }));
  const bytes = new Uint8Array(4 + header.length + 512);
  new DataView(bytes.buffer).setUint32(0, header.length, true);
  bytes.set(header, 4);
  bytes.set(new TextEncoder().encode('SQLite format 3\0'), 4 + header.length);
  return { bytes, checksum: createHash('sha256').update(bytes).digest('hex') };
}

/**
 * 一个浏览器配置：OPFS 写完即在盘上，localStorage 的改动要等 `flush()` 才写盘，`crash()` 之后只剩写过盘的那份。
 * 锁用 Node 自带的 Web Locks，嵌套次序不对会真的卡住。
 */
function browser() {
  const { locks } = navigator;
  const opfs = new FakeOpfs();
  let memory = new Map<string, string>();
  let disk = new Map<string, string>();
  const local = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => {
      memory.set(key, value);
    }),
    removeItem: (key: string) => {
      memory.delete(key);
    }
  };
  vi.stubGlobal('localStorage', local);
  vi.stubGlobal('navigator', { locks, storage: { getDirectory: opfs.getDirectory } });
  vi.stubGlobal('indexedDB', { databases: async () => [] });
  const { bytes, checksum } = volume();
  const download = vi.fn(
    async () => new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip')))
  );
  vi.stubGlobal('fetch', download);

  const drop = async (generation: string) => {
    opfs.remove(databaseOf(generation));
    opfs.remove(dataLocation(generation).filesRoot);
  };
  const exclusive = <T>(names: readonly string[], task: () => Promise<T>): Promise<T> =>
    names.length ? navigator.locks.request(names[0], () => exclusive(names.slice(1), task)) : task();

  /** 选好数据之后的启动：守卫定下代际，做完没完成的抹除，打开（没有就新建）库，再清理中断的恢复。 */
  async function mount(storage: WorkspaceSelectionStorage, recorded: DesktopRestoreHost['recorded']) {
    const guard = new DesktopLocationGuard(local);
    if (pendingEraseGeneration(local) !== null)
      await exclusive([RESTORE_LOCK, STARTUP_LOCK, DATA_WRITE_LOCK], () =>
        resumeDesktopErase(storage, browserEraseHost())
      );
    guard.assertCurrent();
    const { generation, filesRoot } = guard.location;
    if (!opfs.files.has(databaseOf(generation))) opfs.put(databaseOf(generation), 'created on start');
    await exclusive([RESTORE_LOCK], () => recoverPendingRestore({ storage, discard: drop, recorded }));
    const folder = `${filesRoot}/work/`;
    return {
      generation,
      save: (name: string) => opfs.put(folder + name, name),
      files: () => [...opfs.files.keys()].filter(path => path.startsWith(folder)).map(path => path.slice(folder.length))
    };
  }

  return {
    opfs,
    local,
    drop,
    download,
    waiting: async () => (await locks.query()).pending?.map(lock => lock.name),
    flush: () => {
      disk = new Map(memory);
    },
    crash: () => {
      memory = new Map(disk);
    },
    open: async () => {
      await prepareBrowserInitialWorkspace(checksum, base);
      return mount(durableSelection(local, { bestEffort: true }), recordedGenerations);
    },
    /** 不认这份记录的旧构建：只看 localStorage，清理未提交的首次工作区时也一样。 */
    openOlderBuild: async () => {
      await installInitialWorkspace(
        {
          storage: local,
          exclusive: (lock, task) => navigator.locks.request(lock, task),
          isEmpty: async () => opfs.names().length === 0,
          write: async (path, contents) => void opfs.files.set(path.join('/'), contents),
          discard: async name => void opfs.remove(name),
          generation: generationName
        },
        async () => ({ database: bytes, blobs: [] })
      );
      return mount(local, async () => []);
    },
    /** 恢复一份备份，完成后页面重新加载；`storage` 换成 `local` 就是旧构建。 */
    restore: async (storage: WorkspaceSelectionStorage = durableSelection(local)) => {
      const generation = generationName();
      await exclusive([RESTORE_LOCK], () =>
        restoreDesktopData(
          {
            storage,
            discard: drop,
            recorded: storage === local ? async () => [] : recordedGenerations,
            prepare: async target => {
              opfs.put(databaseOf(target), 'restored');
              opfs.put(`${dataLocation(target).filesRoot}/work/in-backup.txt`, '');
            },
            exclusiveWrite: task => exclusive([DATA_WRITE_LOCK], task),
            generation: () => generation
          },
          readDataSelection(local).active
        )
      );
      return generation;
    },
    erase: async (
      host: DesktopEraseHost = browserEraseHost(),
      storage: WorkspaceSelectionStorage = durableSelection(local, { bestEffort: true })
    ) => {
      const generation = generationName();
      await exclusive([RESTORE_LOCK, STARTUP_LOCK, DATA_WRITE_LOCK], async () => {
        await beginDesktopErase(storage, generation);
        await resumeDesktopErase(storage, host);
      });
      return generation;
    },
    /** 删掉第 `count` 个条目后进程就死了。 */
    dyingEraseHost: (count: number): DesktopEraseHost => {
      const host = browserEraseHost();
      let left = count;
      return {
        ...host,
        removeFile: async name => {
          if (left-- === 0) throw new Error('process died');
          await host.removeFile(name);
        }
      };
    }
  };
}

const warned = () => vi.mocked(console.warn);
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  return () => vi.restoreAllMocks();
});

describe('浏览器进程在 localStorage 写盘之前死掉', () => {
  it('首次安装：磁盘上什么都没有，重开仍是同一份数据，不再装一次', async () => {
    const profile = browser();
    const first = await profile.open();
    first.save('mine.txt');
    profile.crash();
    const second = await profile.open();
    expect(second.generation).toBe(first.generation);
    expect(second.files()).toEqual(['mine.txt']);
    expect(profile.download).toHaveBeenCalledOnce();
    expect(profile.opfs.names()).not.toContain(databaseOf(null));
  });

  it('安装慢：磁盘上只有首次安装的日志，重开不清理写全了的那份数据', async () => {
    const profile = browser();
    profile.opfs.beforeWrite = path => {
      if (path.endsWith('.sqlite')) profile.flush();
    };
    const first = await profile.open();
    first.save('mine.txt');
    profile.crash();
    expect(profile.local.getItem(STARTER_PENDING_KEY)).toContain(first.generation);
    expect(profile.local.getItem(DATA_LOCATION_KEY)).toBeNull();
    const second = await profile.open();
    expect(second.generation).toBe(first.generation);
    expect(second.files()).toEqual(['mine.txt']);
    expect(profile.local.getItem(STARTER_PENDING_KEY)).toBeNull();
  });

  it('恢复备份之后：打开恢复出来的数据和之后存的内容，接连恢复两次也一样', async () => {
    const profile = browser();
    const first = await profile.open();
    first.save('before.txt');
    profile.flush();
    await profile.restore();
    const restored = await profile.open();
    restored.save('after.txt');
    profile.crash();
    expect(readDataSelection(profile.local).active).toBe(first.generation);
    const second = await profile.open();
    expect(second.generation).toBe(restored.generation);
    expect(second.files()).toEqual(['in-backup.txt', 'after.txt']);
    expect(readDataSelection(profile.local).previous).toBe(first.generation);

    const again = await profile.restore();
    profile.crash();
    expect((await profile.open()).generation).toBe(again);
  });

  it('恢复很慢：磁盘上只有恢复的日志，重开不清理写全了的那份数据', async () => {
    const profile = browser();
    await profile.open();
    profile.opfs.beforeWrite = path => {
      if (path === LOCATION_RECORD_FILE) profile.flush();
    };
    const generation = await profile.restore();
    (await profile.open()).save('after.txt');
    profile.crash();
    expect(profile.local.getItem(RESTORE_PENDING_KEY)).toContain(generation);
    const second = await profile.open();
    expect(second.generation).toBe(generation);
    expect(second.files()).toEqual(['in-backup.txt', 'after.txt']);
    expect(profile.local.getItem(RESTORE_PENDING_KEY)).toBeNull();
  });

  it('重开时记录读不出来：中断恢复的清理也停下，不删恢复出来的数据；读得出来之后照常打开它', async () => {
    const profile = browser();
    const first = await profile.open();
    profile.opfs.beforeWrite = path => {
      if (path === LOCATION_RECORD_FILE) profile.flush();
    };
    const generation = await profile.restore();
    (await profile.open()).save('after.txt');
    profile.crash();
    expect(readDataSelection(profile.local).active).toBe(first.generation);
    const recover = () =>
      recoverPendingRestore({
        storage: durableSelection(profile.local),
        discard: profile.drop,
        recorded: recordedGenerations
      });

    profile.opfs.failRead = path =>
      path === LOCATION_RECORD_FILE ? new DOMException('Storage is busy', 'InvalidStateError') : undefined;
    await expect(settleBrowserDataLocation()).rejects.toThrow('busy');
    await expect(recover()).rejects.toThrow('busy');
    expect(profile.local.getItem(RESTORE_PENDING_KEY)).toContain(generation);

    /* 启动时没读到、清理时又读到了：指针仍是旧的，也不删记录指向的那份。 */
    profile.opfs.failRead = () => undefined;
    await recover();
    expect(profile.local.getItem(RESTORE_PENDING_KEY)).toBeNull();
    const second = await profile.open();
    expect(second.generation).toBe(generation);
    expect(second.files()).toEqual(['in-backup.txt', 'after.txt']);
  });

  it('存储满时抹除：记录当时写不下，删完腾出空间后补上', async () => {
    const profile = browser();
    const first = await profile.open();
    first.save('before.txt');
    profile.flush();
    profile.opfs.failWrite = path =>
      path === LOCATION_RECORD_FILE && profile.opfs.files.has(databaseOf(first.generation)) ?
        new DOMException('No space left', 'QuotaExceededError')
      : undefined;
    const generation = await profile.erase();
    (await profile.open()).save('after.txt');
    profile.crash();
    expect(readDataSelection(profile.local).active).toBe(first.generation);
    const second = await profile.open();
    expect(second.generation).toBe(generation);
    expect(second.files()).toEqual(['after.txt']);
  });

  it('抹掉数据之后：打开新的那份，不回到已经删掉的库', async () => {
    const profile = browser();
    const first = await profile.open();
    first.save('before.txt');
    profile.flush();
    const generation = await profile.erase();
    const erased = await profile.open();
    erased.save('after.txt');
    profile.crash();
    const second = await profile.open();
    expect(second.generation).toBe(generation);
    expect(second.files()).toEqual(['after.txt']);
    expect(profile.opfs.names().some(name => name.includes(String(first.generation)))).toBe(false);
  });

  it('抹除只删了一部分、意图也没写盘：下一次启动接着删完', async () => {
    const profile = browser();
    const first = await profile.open();
    first.save('secret.txt');
    profile.flush();
    await expect(profile.erase(profile.dyingEraseHost(1))).rejects.toThrow('process died');
    profile.crash();
    expect(profile.local.getItem(ERASE_PENDING_KEY)).toBeNull();
    const second = await profile.open();
    expect(second.generation).not.toBe(first.generation);
    expect(profile.opfs.names().filter(name => name.includes(String(first.generation)))).toEqual([]);
    expect(profile.local.getItem(ERASE_PENDING_KEY)).toBeNull();
  });

  it('磁盘上留着已经执行完的抹除意图：不再删一遍新存的内容', async () => {
    const profile = browser();
    await profile.open();
    const host = browserEraseHost();
    const generation = await profile.erase({
      ...host,
      listFiles: () => {
        profile.flush();
        return host.listFiles();
      }
    });
    const erased = await profile.open();
    erased.save('after.txt');
    profile.crash();
    expect(pendingEraseGeneration(profile.local)).toBe(generation);
    expect((await profile.open()).files()).toEqual(['after.txt']);

    await profile.restore();
    const restored = await profile.open();
    restored.save('later.txt');
    profile.crash();
    expect(pendingEraseGeneration(profile.local)).toBe(generation);
    const last = await profile.open();
    expect(last.generation).toBe(restored.generation);
    expect(last.files()).toEqual(['in-backup.txt', 'later.txt']);
  });
});

describe('旧构建留下的状态', () => {
  it('没有记录、没有指针、只有一个没写全的卷：不认它，照旧打开默认位置', async () => {
    const profile = browser();
    profile.opfs.put(databaseOf(G1), 'complete database, missing files');
    expect((await profile.open()).generation).toBeNull();
    expect(profile.download).not.toHaveBeenCalled();
  });

  it('回滚到旧构建再回来，用的都是同一份数据；旧构建期间的恢复和抹除以它为准', async () => {
    const profile = browser();
    const first = await profile.open();
    first.save('new-build.txt');
    profile.flush();
    const older = await profile.openOlderBuild();
    expect(older.generation).toBe(first.generation);
    older.save('older-build.txt');
    const back = await profile.open();
    expect(back.generation).toBe(first.generation);
    expect(back.files()).toEqual(['new-build.txt', 'older-build.txt']);

    const restored = await profile.restore(profile.local);
    (await profile.openOlderBuild()).save('restored-by-older.txt');
    const second = await profile.open();
    expect(second.generation).toBe(restored);
    expect(second.files()).toEqual(['in-backup.txt', 'restored-by-older.txt']);

    const erased = await profile.erase(browserEraseHost(), profile.local);
    (await profile.openOlderBuild()).save('erased-by-older.txt');
    const third = await profile.open();
    expect(third.generation).toBe(erased);
    expect(third.files()).toEqual(['erased-by-older.txt']);
  });

  it('旧构建清掉了记录指向的库、改用默认库：回来后仍打开默认库', async () => {
    const profile = browser();
    profile.opfs.beforeWrite = path => {
      if (path.endsWith('.sqlite')) profile.flush();
    };
    const lost = await profile.open();
    profile.crash();
    const older = await profile.openOlderBuild();
    expect(older.generation).toBeNull();
    older.save('older-build.txt');
    expect(profile.opfs.names()).not.toContain(databaseOf(lost.generation));
    const back = await profile.open();
    expect(back.generation).toBeNull();
    expect(back.files()).toEqual(['older-build.txt']);
  });
});

/** 直接摆出 localStorage 与记录的内容；锁只登记次序，`onLocked` 在全部拿到之后运行。 */
function settling(selection: string | null, saved: string | null, databases: (string | null)[] = []) {
  const values = new Map<string, string>();
  if (selection !== null) values.set(DATA_LOCATION_KEY, selection);
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key)
  };
  const acquired: string[] = [];
  const state = { contents: saved, onLocked: () => undefined as void };
  const host: DataLocationHost = {
    storage,
    record: {
      read: async () => state.contents,
      write: async contents => void (state.contents = contents),
      remove: async () => void (state.contents = null)
    },
    exclusive: async (lock, task) => {
      acquired.push(lock);
      if (lock === DATA_WRITE_LOCK) state.onLocked();
      return task();
    },
    hasDatabase: async generation => databases.includes(generation)
  };
  return { host, values, acquired, state };
}

const LOCKS = [RESTORE_LOCK, STARTUP_LOCK, DATA_WRITE_LOCK];
const intent = (generation: string) => JSON.stringify({ version: 1, generation });

describe('启动时对照 localStorage 与记录', () => {
  it.each([
    ['没有记录', pointer(G1), null],
    ['两边一致', pointer(G2), record(G2, [null, G1])],
    ['指针不在被取代之列：旧构建后来写的', pointer(G3), record(G2, [null, G1])]
  ])('%s：不拿锁，也不改动', async (_, selection, saved) => {
    const { host, values, acquired } = settling(selection, saved);
    await settleDataLocation(host);
    expect([...values]).toEqual([[DATA_LOCATION_KEY, selection]]);
    expect(acquired).toEqual([]);
  });

  it.each([
    ['默认位置', null],
    ['被取代的代际', pointer(G1)]
  ])('指针停在%s：按既定次序拿锁，再改成记录里的', async (_, selection) => {
    const { host, values, acquired } = settling(selection, record(G2, [null, G1], { previous: G1 }));
    await settleDataLocation(host);
    expect([...values]).toEqual([[DATA_LOCATION_KEY, pointer(G2, G1)]]);
    expect(acquired).toEqual(LOCKS);
  });

  it('别的标签页正切换到一半：等它放锁再读一次，已经一致就不动', async () => {
    const { host, values, acquired, state } = settling(pointer(G1), record(G2, [null, G1]));
    state.onLocked = () => {
      values.set(DATA_LOCATION_KEY, pointer(G3, G2));
      state.contents = record(G3, [null, G1, G2]);
    };
    await settleDataLocation(host);
    expect(acquired).toEqual(LOCKS);
    expect([...values]).toEqual([[DATA_LOCATION_KEY, pointer(G3, G2)]]);
  });

  it('坏指针不被记录盖掉，仍由启动检查报告', async () => {
    const { host, values } = settling('damaged', record(G2, [null, G1]));
    await settleDataLocation(host);
    expect(values.get(DATA_LOCATION_KEY)).toBe('damaged');
    expect(() => new DesktopLocationGuard(host.storage).assertCurrent()).toThrow('damaged');
  });

  it.each([
    '',
    'oops',
    'null',
    '[]',
    pointer(G2),
    record(G2, [null, G1], { version: 2 }),
    record('../escape', [null, G1]),
    record(G2, [G1, '../escape']),
    record(G2, [G1, G2]),
    record(G2, [null, G1], { supersedes: G1 }),
    record(G2, [null, G1], { erasing: 'yes' }),
    JSON.stringify({ version: 1, active: null, previous: null, supersedes: [G1], erasing: false })
  ])('读不懂的记录 %j：不采信，也不拦启动', async saved => {
    const { host, values } = settling(pointer(G1), saved);
    await expect(settleDataLocation(host)).resolves.toBeUndefined();
    expect([...values]).toEqual([[DATA_LOCATION_KEY, pointer(G1)]]);
    expect(warned()).toHaveBeenCalledOnce();
  });

  it('记录指向的库不在、指针指向的库还在：以有数据的那份为准', async () => {
    const { host, values } = settling(pointer(G1), record(G2, [null, G1]), [G1]);
    await settleDataLocation(host);
    expect([...values]).toEqual([[DATA_LOCATION_KEY, pointer(G1)]]);
  });

  it('抹除中断：旧库还在也按记录补回意图和新代际', async () => {
    const { host, values } = settling(pointer(G1), record(G2, [null, G1], { erasing: true }), [G1]);
    await settleDataLocation(host);
    expect(Object.fromEntries(values)).toEqual({ [ERASE_PENDING_KEY]: intent(G2), [DATA_LOCATION_KEY]: pointer(G2) });
  });

  it('标记「抹除完成」那次没写成：指针已是新代际、意图已删，不再抹一次', async () => {
    const { host, values, acquired } = settling(pointer(G2), record(G2, [null, G1], { erasing: true }));
    await settleDataLocation(host);
    expect([...values]).toEqual([[DATA_LOCATION_KEY, pointer(G2)]]);
    expect(acquired).toEqual([]);
  });

  it.each([
    ['已经做完的抹除', pointer(G2), G2, null],
    ['被后来的恢复取代的抹除', pointer(G1), G1, null],
    ['记录之后才发起的抹除', pointer(G2), G3, intent(G3)]
  ])('盘上留着的意图属于%s', async (_, selection, generation, expected) => {
    const { host, values } = settling(selection, record(G2, [null, G1]));
    values.set(ERASE_PENDING_KEY, intent(generation));
    await settleDataLocation(host);
    expect(values.get(ERASE_PENDING_KEY) ?? null).toBe(expected);
    expect(values.get(DATA_LOCATION_KEY)).toBe(pointer(G2));
  });
});

describe('切换时写记录', () => {
  it('先写完记录再改指针；其余键原样透传，不碰记录', async () => {
    const { host, values, state } = settling(pointer(G1), null);
    const written = Promise.withResolvers<void>();
    const write = vi.fn(async (contents: string) => {
      await written.promise;
      state.contents = contents;
    });
    const storage = durableSelection(host.storage, { record: { ...host.record, write } });
    const committed = commitDataLocation(storage, G1, G2);
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(values.get(DATA_LOCATION_KEY)).toBe(pointer(G1));
    written.resolve();
    await committed;
    expect(values.get(DATA_LOCATION_KEY)).toBe(pointer(G2, G1));
    expect(state.contents).toBe(record(G2, [null, G1], { previous: G1 }));

    await storage.setItem(RESTORE_PENDING_KEY, 'journal');
    expect(storage.getItem(RESTORE_PENDING_KEY)).toBe('journal');
    await storage.removeItem(RESTORE_PENDING_KEY);
    expect(values.has(RESTORE_PENDING_KEY)).toBe(false);
    expect(write).toHaveBeenCalledOnce();
  });

  it('被取代的代际累计下来，包括旧构建切换过的；默认库始终在列，其余只留最近几个', async () => {
    const { host, state } = settling(pointer(G3), record(G2, [null, G1]));
    const storage = durableSelection(host.storage, { record: host.record });
    const generation = (index: number) => index.toString(16).padStart(12, '0');
    const superseded = () => JSON.parse(state.contents ?? '').supersedes;
    await commitDataLocation(storage, G3, generation(1));
    expect(superseded()).toEqual([null, G1, G2, G3]);
    for (let index = 2; index <= 9; index++)
      await commitDataLocation(storage, generation(index - 1), generation(index));
    expect(superseded()).toEqual([null, ...[1, 2, 3, 4, 5, 6, 7, 8].map(generation)]);
  });

  it('记录写不下：恢复失败、指针不动；抹除照常切换，留下的旧记录不会再盖过它', async () => {
    const { host, values, state } = settling(pointer(G1), record(G1, [null]));
    const full = { ...host.record, write: async () => Promise.reject(new Error('disk full')) };
    await expect(commitDataLocation(durableSelection(host.storage, { record: full }), G1, G2)).rejects.toThrow('full');
    expect(values.get(DATA_LOCATION_KEY)).toBe(pointer(G1));

    const storage = durableSelection(host.storage, { record: full, bestEffort: true });
    await beginDesktopErase(storage, G2);
    const eraseEverything = { listFiles: async () => [], listDatabases: async () => [] };
    await resumeDesktopErase(storage, eraseEverything as unknown as DesktopEraseHost);
    expect([...values]).toEqual([[DATA_LOCATION_KEY, pointer(G2)]]);
    expect(state.contents).toBe(record(G1, [null]));
    await settleDataLocation(host);
    expect(values.get(DATA_LOCATION_KEY)).toBe(pointer(G2));
  });

  it.each([
    ['退回原来的记录', record(G1, [null])],
    ['原来没有记录就删掉', null]
  ])('指针写不进 localStorage：%s', async (_, saved) => {
    const { host, state } = settling(pointer(G1), saved);
    const denied = {
      ...host.storage,
      setItem: () => {
        throw new Error('pointer denied');
      }
    };
    const storage = durableSelection(denied, { record: host.record });
    await expect(commitDataLocation(storage, G1, G2)).rejects.toThrow('pointer denied');
    expect(state.contents).toBe(saved);
  });

  it('从坏指针开始抹除也能写下记录', async () => {
    const { host, values, state } = settling('damaged', null);
    const storage = durableSelection(host.storage, { record: host.record, bestEffort: true });
    await beginDesktopErase(storage, G2);
    await storage.setItem(DATA_LOCATION_KEY, pointer(G2));
    expect(state.contents).toBe(record(G2, [null], { erasing: true }));
    await storage.removeItem(ERASE_PENDING_KEY);
    expect(state.contents).toBe(record(G2, [null]));
    expect([...values]).toEqual([[DATA_LOCATION_KEY, pointer(G2)]]);
    expect(warned()).not.toHaveBeenCalled();
  });
});

describe('浏览器里的记录文件', () => {
  it('第二个标签页在恢复切换到一半时启动：等恢复结束，用新的那份', async () => {
    const profile = browser();
    const first = await profile.open();
    let second: ReturnType<typeof profile.open> | undefined;
    /* 记录已写、指针还没改的那一刻：第二个标签页开始启动，看见两边对不上，排在恢复后面。 */
    profile.opfs.afterWrite = async path => {
      if (path !== LOCATION_RECORD_FILE || second) return;
      expect(readDataSelection(profile.local).active).toBe(first.generation);
      second = profile.open();
      await vi.waitFor(async () => expect(await profile.waiting()).toContain(RESTORE_LOCK));
    };
    const generation = await profile.restore();
    expect((await second)?.generation).toBe(generation);
    expect(readDataSelection(profile.local)).toEqual({ active: generation, previous: first.generation });
  });

  it('没有 Web Locks 或 OPFS 的环境跳过对照', async () => {
    vi.stubGlobal('navigator', {});
    await expect(settleBrowserDataLocation()).resolves.toBeUndefined();
  });

  it('读记录失败不当作「没有记录」', async () => {
    const broken = new DOMException('Storage is busy', 'InvalidStateError');
    vi.stubGlobal('navigator', {
      storage: { getDirectory: async () => ({ getFileHandle: async () => Promise.reject(broken) }) }
    });
    await expect(browserLocationRecord().read()).rejects.toBe(broken);
  });
});
