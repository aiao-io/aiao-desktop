import { DATA_LOCATION_KEY } from './desktop-data-location';
import { durableSelection, LOCATION_RECORD_FILE, settleBrowserDataLocation } from './desktop-location-record';
import { removeOpfsEntry, writeOpfsFile } from './desktop-opfs';
import {
  installInitialWorkspace,
  MAX_WORKSPACE_ARCHIVE_BYTES,
  readInitialWorkspaceArchive,
  STARTER_PENDING_KEY
} from './desktop-starter';

const SHA256_HEX = /^[0-9a-f]{64}$/u;
const FETCH_TIMEOUT_MS = 10_000;

/** 先对照盘上的记录改正过时的指针，再只在支持跨标签互斥的空浏览器存储中安装同源内置卷。 */
export async function prepareBrowserInitialWorkspace(checksum: string, base: string): Promise<boolean> {
  if (!SHA256_HEX.test(checksum)) throw new Error('The built-in desktop volume checksum is invalid.');
  await settleBrowserDataLocation();
  const { locks, storage } = navigator;
  if (
    !locks ||
    !storage?.getDirectory ||
    !globalThis.indexedDB?.databases ||
    !globalThis.crypto?.subtle ||
    typeof DecompressionStream !== 'function'
  )
    return false;
  const selection = durableSelection(localStorage);
  if (selection.getItem(DATA_LOCATION_KEY) !== null && selection.getItem(STARTER_PENDING_KEY) === null) return false;
  const root = await storage.getDirectory();
  return installInitialWorkspace(
    {
      storage: selection,
      exclusive: (lock, task) => locks.request(lock, task),
      isEmpty: async () => (await holdsNoData(root)) && (await indexedDB.databases()).length === 0,
      write: (path, contents) => writeOpfsFile(root, path, contents),
      discard: name => removeOpfsEntry(root, name),
      generation: () => hex(crypto.getRandomValues(new Uint8Array(6)))
    },
    async () => readInitialWorkspaceArchive(await fetchArchive(checksum, base))
  );
}

/** 位置记录（含浏览器写它时的临时文件）不是用户数据：首次安装断在写记录时，重开仍要能装。 */
async function holdsNoData(root: FileSystemDirectoryHandle): Promise<boolean> {
  for await (const name of root.keys()) if (!name.startsWith(LOCATION_RECORD_FILE)) return false;
  return true;
}

async function fetchArchive(checksum: string, base: string): Promise<ArrayBuffer> {
  const url = new URL(`initial-workspace/volume-${checksum}.bin.gz`, base);
  const response = await fetch(url, {
    mode: 'same-origin',
    redirect: 'error',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  });
  if (!response.ok || !response.body) throw new Error(`Built-in desktop volume request failed (${response.status}).`);
  let received = 0;
  const limit = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > MAX_WORKSPACE_ARCHIVE_BYTES) throw new Error('The built-in desktop volume size is invalid.');
      controller.enqueue(chunk);
    }
  });
  const gzip = response.body.pipeThrough(new DecompressionStream('gzip')).pipeThrough(limit);
  const bytes = await new Response(gzip).arrayBuffer();
  if (hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))) !== checksum)
    throw new Error('The built-in desktop volume checksum does not match.');
  return bytes;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}
