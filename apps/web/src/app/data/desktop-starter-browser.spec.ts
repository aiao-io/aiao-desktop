import { createHash } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { DATA_LOCATION_KEY } from './desktop-data-location';
import { LOCATION_RECORD_FILE } from './desktop-location-record';
import { STARTER_PENDING_KEY } from './desktop-starter';
import { prepareBrowserInitialWorkspace } from './desktop-starter-browser';

const base = 'https://desktop.example/';
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const storageState = () => vi.stubGlobal('localStorage', new MapStorage());

class MapStorage {
  private readonly entries = new Map<string, string>();
  getItem(key: string) {
    return this.entries.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.entries.set(key, value);
  }
  removeItem(key: string) {
    this.entries.delete(key);
  }
}

/** `files` 是存储根下已有的文件名与内容。 */
function environment(files: Readonly<Record<string, string>> = {}, existingDatabase = false) {
  const written = new Map<string, Uint8Array>();
  const close = vi.fn(async () => undefined);
  const abort = vi.fn(async (path: string) => {
    written.delete(path);
  });
  const removeEntry = vi.fn(async (name: string) => {
    if (!written.delete(name)) throw new DOMException('Entry does not exist', 'NotFoundError');
  });
  const write = vi.fn(async (path: string, buffer: ArrayBuffer) => {
    written.set(path, new Uint8Array(buffer));
  });
  const createWritable = (path: string) => ({
    write: (bytes: ArrayBuffer) => write(path, bytes),
    close,
    abort: () => abort(path)
  });
  const root = (path: string) => ({
    keys: async function* () {
      yield* Object.keys(files);
    },
    getDirectoryHandle: vi.fn(async (name: string) => root(`${path}${name}/`)),
    getFileHandle: async (name: string, options?: FileSystemGetFileOptions) => {
      const contents = files[name];
      if (contents === undefined && !options?.create) throw new DOMException('Entry does not exist', 'NotFoundError');
      return {
        createWritable: async () => createWritable(`${path}${name}`),
        getFile: async () => new Blob([contents])
      };
    },
    removeEntry
  });
  vi.stubGlobal('navigator', {
    locks: { request: async (_name: string, callback: () => Promise<unknown>) => callback() },
    storage: { getDirectory: async () => root('') }
  });
  vi.stubGlobal('indexedDB', { databases: async () => (existingDatabase ? [{ name: 'older-database' }] : []) });
  storageState();
  return { written, write, close, abort, removeEntry };
}

async function archive() {
  const header = new TextEncoder().encode(JSON.stringify({ version: 1, databaseBytes: 512, blobs: [] }));
  const data = new Uint8Array(4 + header.length + 512);
  new DataView(data.buffer).setUint32(0, header.length, true);
  data.set(header, 4);
  data.set(new TextEncoder().encode('SQLite format 3\0'), 4 + header.length);
  const hex = createHash('sha256').update(data).digest('hex');
  const body = new Blob([data]).stream().pipeThrough(new CompressionStream('gzip'));
  return { hex, body, database: data.subarray(4 + header.length) };
}

describe('浏览器首次工作区读取', () => {
  it('从同源构建资源读 gzip，并在校验摘要后写入', async () => {
    const { written, write } = environment();
    const { hex, body, database } = await archive();
    const fetch = vi.fn(async () => new Response(body));
    vi.stubGlobal('fetch', fetch);
    await expect(prepareBrowserInitialWorkspace(hex, base)).resolves.toBe(true);
    expect(fetch).toHaveBeenCalledWith(
      new URL(`initial-workspace/volume-${hex}.bin.gz`, base),
      expect.objectContaining({ mode: 'same-origin', redirect: 'error' })
    );
    const selection = JSON.parse(localStorage.getItem(DATA_LOCATION_KEY) ?? '');
    const path = `aiao-desktop-${selection.active}@0_1.sqlite`;
    expect(write).toHaveBeenCalledWith(path, database.slice().buffer);
    expect(written.get(path)).toEqual(database);
  });

  it.each([
    [{ 'someone-elses-file': '' }, false],
    [{}, true]
  ])('已有数据时保留，并且无需下载 %o %s', async (opfs, idb) => {
    environment(opfs, idb);
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(prepareBrowserInitialWorkspace('a'.repeat(64), base)).resolves.toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('首次安装断在写位置记录的半途：只剩它的残留时仍算全新，照常安装', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { written } = environment({ [LOCATION_RECORD_FILE]: '', [`${LOCATION_RECORD_FILE}.crswap`]: '{' });
    const { hex, body } = await archive();
    vi.stubGlobal('fetch', async () => new Response(body));
    await expect(prepareBrowserInitialWorkspace(hex, base)).resolves.toBe(true);
    const { active } = JSON.parse(localStorage.getItem(DATA_LOCATION_KEY) ?? '');
    expect(JSON.parse(new TextDecoder().decode(written.get(LOCATION_RECORD_FILE)))).toMatchObject({ active });
  });

  it('只剩有效的位置记录（刚抹掉、还没建新库）：指针改回它，不再装一次', async () => {
    const generation = '0123456789ab';
    const selection = { version: 1, active: generation, previous: null };
    environment({ [LOCATION_RECORD_FILE]: JSON.stringify({ ...selection, supersedes: [null], erasing: false }) });
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(prepareBrowserInitialWorkspace('a'.repeat(64), base)).resolves.toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(DATA_LOCATION_KEY) ?? '')).toEqual(selection);
  });

  it('资源下载失败或摘要不符时继续保留空工作区', async () => {
    environment();
    const { body, hex } = await archive();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(body));
    vi.stubGlobal('fetch', fetch);
    await expect(prepareBrowserInitialWorkspace(hex, base)).rejects.toThrow('503');
    await expect(prepareBrowserInitialWorkspace('0'.repeat(64), base)).rejects.toThrow(/checksum/u);
    expect(localStorage.getItem(DATA_LOCATION_KEY)).toBeNull();
  });

  it('写入未能提交时中止流并清理暂存代际，重试才激活初始卷', async () => {
    const { written, close, abort, removeEntry } = environment();
    const initial = await archive();
    const retry = await archive();
    const failure = new DOMException('No space left', 'QuotaExceededError');
    close.mockRejectedValueOnce(failure);
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(initial.body))
      .mockResolvedValueOnce(new Response(retry.body));
    vi.stubGlobal('fetch', fetch);

    await expect(prepareBrowserInitialWorkspace(initial.hex, base)).rejects.toBe(failure);
    expect(abort).toHaveBeenCalledOnce();
    expect(removeEntry).toHaveBeenCalledTimes(2);
    expect(written.size).toBe(0);
    expect(localStorage.getItem(DATA_LOCATION_KEY)).toBeNull();
    expect(localStorage.getItem(STARTER_PENDING_KEY)).toBeNull();

    await expect(prepareBrowserInitialWorkspace(retry.hex, base)).resolves.toBe(true);
    const { active } = JSON.parse(localStorage.getItem(DATA_LOCATION_KEY) ?? '');
    const path = `aiao-desktop-${active}@0_1.sqlite`;
    expect([...written.keys()]).toEqual([path, LOCATION_RECORD_FILE]);
    expect(written.get(path)).toEqual(retry.database);
  });

  it('拒绝非摘要值，在缺少跨标签锁的环境跳过', async () => {
    vi.stubGlobal('navigator', {});
    await expect(prepareBrowserInitialWorkspace('../other-site', base)).rejects.toThrow();
    await expect(prepareBrowserInitialWorkspace('a'.repeat(64), base)).resolves.toBe(false);
  });
});
