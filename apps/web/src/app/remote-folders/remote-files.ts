import { DestroyRef, Service, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import { isWithin, parentOf, sameName, samePath, uniqueName, type DiskPath } from '../disk/disk-path';
import type { FsNode } from '../disk/disk-tree';
import { validateName, type RenameConflictMode, type TreeItem } from '../disk/file-operations';
import type { AppContextFiles, FileCreated, FileReplaced, FileSnapshot, FileStamp } from '../services/app-files';
import { Toast } from '../services/toast';
import { RemoteFolderError, RemoteTooLargeError, type RemoteSummary } from './remote-folder-client';
import { MAX_STORED_FILE, type RemoteEntry } from './remote-folder-protocol';
import type { RemoteFolderStore, StoredContent } from './remote-folder-store';
import { folderNodes, localIdOf, localVersion } from './remote-nodes';
import { RemoteDiskError, RemoteVolumes, type RemoteLocation } from './remote-volumes';

/** 编辑和预览要把整个文件读进网页，超过就不读；复制大文件不受它限制。 */
const MAX_OPENED = 64 * 1024 * 1024;
/** 交给浏览器以后，临时文件留多久：浏览器可能要先问存到哪里。 */
const STAGED_FOR_MS = 10 * 60_000;
/** 很快做完的传输不显示进度，免得一闪而过。 */
const SHOW_AFTER_MS = 500;
const REPORT_EVERY_MS = 100;

/** 一次跨磁盘的复制。失败后留在列表里，可以重试或去掉。 */
export interface RemoteTransfer {
  readonly id: string;
  readonly name: string;
  readonly loaded: number;
  readonly total: number;
  readonly shown: boolean;
  readonly error: string | null;
}

export interface TransferProgress {
  readonly signal: AbortSignal;
  /** 总共要传多少字节。 */
  expect(total: number): void;
  /** 开始传一个文件；返回的函数报告它已经传了多少。 */
  file(): (loaded: number) => void;
}

const problemOf = (error: unknown): string | null => (error instanceof RemoteFolderError ? error.problem : null);
const inFolder = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name);
const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/**
 * 读写远程文件夹里的文件（ADESK-US-219、ADESK-US-223）。每次写入都带着读到的版本，由网关核对。
 *
 * 断线时只有文件内容可以保存：先留在本地，重连后版本没变就上传，变了就标成冲突，等用户决定。
 * 新建文件夹、改名、移动和删除要连着才能做，也不会在重连后补做。
 */
@Service({ autoProvided: false })
export class RemoteFiles implements AppContextFiles {
  private readonly volumes = inject(RemoteVolumes);
  private readonly toast = inject(Toast);
  private readonly transferState = signal<readonly RemoteTransfer[]>([]);
  private readonly controls = new Map<string, { cancel?(): void; retry?(): void }>();
  /** 本机那一份传过去之后得到的版本：窗口里还拿着旧标识时，靠它继续保存。 */
  private readonly uploaded = new Map<string, string>();

  readonly transfers = this.transferState.asReadonly();

  constructor() {
    this.volumes.online$.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(target => {
      if (this.volumes.volumes().some(volume => volume.target === target))
        this.sendWaiting(target).catch((error: unknown) => console.warn('Unsent files could not be uploaded', error));
    });
  }

  async snapshot(path: DiskPath, maxBytes: number): Promise<FileSnapshot> {
    const at = this.volumes.locate(path);
    const limit = Math.min(maxBytes, MAX_OPENED);
    try {
      const { data, version, state } = await this.content(at, limit);
      const stamp = { modified: 0, size: data.size, remote: version };
      const bytes = new Uint8Array(await data.arrayBuffer());
      return { kind: 'ok', stamp, bytes, ...(state === 'conflict' && { conflict: true }) };
    } catch (error) {
      if (error instanceof RemoteTooLargeError) return { kind: 'too-large', size: error.size };
      if (problemOf(error) === 'missing') return { kind: 'missing' };
      throw this.volumes.describe(error, path);
    }
  }

  async read(path: DiskPath): Promise<Uint8Array> {
    const found = await this.snapshot(path, MAX_OPENED);
    if (found.kind === 'ok') return found.bytes;
    throw this.volumes.error(found.kind === 'missing' ? 'missing' : 'too_large', path);
  }

  /** 不带 `expected` 时，不管远程现在是什么内容都换成这一份：用户在冲突里选了「覆盖」。 */
  async replace(
    path: DiskPath,
    bytes: Uint8Array,
    expected: FileStamp | undefined,
    beforeWrite?: () => void
  ): Promise<FileReplaced> {
    const at = this.volumes.locate(path);
    return this.exclusive(at, async store => {
      try {
        const base = expected ? await this.baseOf(at, store, expected.remote) : await this.current(at);
        if (base === undefined) return { kind: 'changed' };
        beforeWrite?.();
        return { kind: 'ok', stamp: await this.save(at, store, bytes, base) };
      } catch (error) {
        const problem = problemOf(error);
        if (problem === 'conflict' || problem === 'exists') return { kind: 'changed' };
        if (problem === 'missing') return { kind: 'missing' };
        throw this.volumes.describe(error, path);
      }
    });
  }

  async create(path: DiskPath, bytes: Uint8Array, overwrite: boolean, beforeWrite?: () => void): Promise<FileCreated> {
    const at = this.volumes.locate(path);
    return this.exclusive(at, async store => {
      try {
        const existing = await this.occupant(at, path);
        if (existing && (existing.folder || !overwrite)) return { kind: 'exists' };
        beforeWrite?.();
        return { kind: 'ok', stamp: await this.save(at, store, bytes, existing?.version ?? null) };
      } catch (error) {
        const problem = problemOf(error);
        if (problem === 'exists' || problem === 'conflict') return { kind: 'exists' };
        if (problem === 'missing') return { kind: 'missing-folder' };
        throw this.volumes.describe(error, path);
      }
    });
  }

  /** 不要本机那一份了，之后显示远程的内容。 */
  async discard(path: DiskPath): Promise<void> {
    const { machine, share, path: file, volume } = this.volumes.locate(path);
    await (await machine.store()).forget(share, file);
    await this.volumes.readUnsent(volume.target);
    machine.refresh();
  }

  async makeFolder(dir: DiskPath, name: string, requested: boolean): Promise<string> {
    const make = (at: RemoteLocation, path: string) => at.machine.client.makeDirectory(at.share, path);
    if (!requested) return (await this.unused(dir, name, make)).at(-1)!;
    validateName(name);
    await this.act(dir, at => make(at, inFolder(at.path, name)));
    return name;
  }

  async rename(path: DiskPath, name: string, mode: RenameConflictMode): Promise<DiskPath> {
    const dir = parentOf(path);
    const target = [...dir, validateName(name)];
    if (samePath(path, target)) return target;
    if (mode === 'keepBoth') return this.unused(dir, name, (at, to) => this.move(path, at, to));
    if (mode === 'replace' && !sameName(path.at(-1)!, name)) {
      const existing = await this.act(target, at => this.find(at));
      if (existing) await this.remove([...dir, existing.name], existing);
    }
    await this.act(target, at => this.move(path, at, at.path));
    return target;
  }

  /** 在同一个共享里移动；重名时加序号。 */
  moveTo(path: DiskPath, dir: DiskPath): Promise<DiskPath> {
    if (samePath(parentOf(path), dir)) return Promise.resolve(path);
    this.outside(path, dir);
    return this.unused(dir, path.at(-1)!, (at, to) => this.move(path, at, to));
  }

  /** 在远程电脑上复制，内容不经过网络；重名时加序号。 */
  copyTo(path: DiskPath, dir: DiskPath, name = path.at(-1)!): Promise<DiskPath> {
    this.outside(path, dir);
    const from = this.volumes.locate(path);
    return this.unused(dir, name, async (at, to) =>
      at.machine.client.copy(at.share, from.path, this.versionOf(path), to)
    );
  }

  /** 同一台电脑的同一个共享里，移动和复制由远程电脑自己做。 */
  together(path: DiskPath, dir: DiskPath): boolean {
    return path[1] === dir[1];
  }

  /** 删除前给用户看有多少东西。 */
  async summary(paths: readonly DiskPath[]): Promise<RemoteSummary> {
    let total: RemoteSummary = { items: 0, bytes: 0, locked: false };
    for (const path of paths) {
      const node = this.volumes.nodeAt(path);
      const found =
        node?.kind === 'file' ?
          { items: 1, bytes: node.bytes ?? 0, locked: false }
        : await this.act(path, at => at.machine.client.summary(at.share, at.path));
      total = {
        /* 网关只数文件夹里面的，文件夹自己也算一项。 */
        items: total.items + found.items + (node?.kind === 'file' ? 0 : 1),
        bytes: total.bytes + found.bytes,
        locked: total.locked || found.locked
      };
    }
    return total;
  }

  /** 立即删除，不进废纸篓。 */
  async remove(path: DiskPath, entry?: RemoteEntry): Promise<void> {
    await this.act(path, async at => {
      const store = await at.machine.store();
      const waiting = await this.waiting(at, store);
      const version =
        entry ? entry.version
        : waiting ? waiting.version
        : this.versionOf(path);
      const folder = entry ? entry.kind === 'directory' : this.volumes.nodeAt(path)?.kind === 'folder';
      /* 断线时新建、还没传过去的文件，远程没有可删的。 */
      if (!waiting || waiting.version !== null)
        await at.machine.client.remove(at.share, at.path, folder ? undefined : (version ?? undefined));
      await store.forget(at.share, at.path);
      if (waiting) await this.volumes.readUnsent(at.volume.target);
    });
  }

  /** 按名字在远程电脑上找。 */
  async search(path: DiskPath, query: string, signal: AbortSignal): Promise<readonly FsNode[]> {
    return this.act(path, async at => {
      const found = await at.machine.client.search(at.share, at.path, query, signal);
      const root = path.slice(0, 2);
      return found.flatMap(entry =>
        folderNodes([entry], [...root, ...entry.parent.split('/').filter(Boolean)], at.volume.writable, [])
      );
    });
  }

  /** 列出一个条目和它里面的全部内容；有读不到的就整个拒绝，免得复制出来缺东西。 */
  async walk(path: DiskPath, signal: AbortSignal): Promise<readonly TreeItem[]> {
    return this.act(path, async ({ machine, share, path: root }) => {
      const items: TreeItem[] = [];
      const add = async (entry: RemoteEntry, relative: DiskPath): Promise<void> => {
        if (entry.blocked) throw new RemoteFolderError(entry.blocked);
        const folder = entry.kind === 'directory';
        /* 指向文件夹的链接可以绕成圈，本地磁盘也没有链接。 */
        if (folder && entry.link) throw this.volumes.error('linked', path);
        items.push({ path: relative, folder, size: folder ? 0 : entry.size });
        if (!folder) return;
        for (const child of await machine.client.list(share, entry.path, signal))
          await add(child, [...relative, child.name]);
      };
      const entry = (await machine.client.list(share, folderOf(root), signal)).find(
        ({ name }) => name === nameOf(root)
      );
      if (!entry) throw new RemoteFolderError('missing');
      await add(entry, []);
      return items;
    });
  }

  async download(path: DiskPath, item: TreeItem, progress: TransferProgress): Promise<Blob> {
    return this.act([...path, ...item.path], async at => {
      const found = await at.machine.client.read(at.share, at.path, {
        signal: progress.signal,
        progress: progress.file()
      });
      return found!.data;
    });
  }

  /** 取一个文件交给浏览器下载。大文件边收边写进文件存储，不占网页内存；显示进度，可以取消和重试。 */
  async export(path: DiskPath, deliver: (data: Blob) => void): Promise<void> {
    const size = this.volumes.nodeAt(path)?.bytes ?? 0;
    /* 更大的文件本来就不留本地副本，所以没有等着上传的内容。 */
    if (size <= MAX_STORED_FILE) return deliver(new Blob([(await this.read(path)) as Uint8Array<ArrayBuffer>]));
    await this.transfer(path.at(-1)!, progress =>
      this.act(path, async ({ machine, share, path: file }) => {
        progress.expect(size);
        const options = { signal: progress.signal, progress: progress.file() };
        const staged = await (await machine.store()).stage();
        if (!staged) return deliver((await machine.client.read(share, file, options))!.data);
        try {
          await machine.client.save(share, file, staged.into, options);
          deliver(await staged.file());
          setTimeout(() => void staged.remove(), STAGED_FOR_MS);
        } catch (error) {
          await staged.remove();
          throw error;
        }
      })
    );
  }

  /** 把一棵树传进远程文件夹；重名时加序号。中途失败时删掉已经传过去的部分。 */
  async upload(
    dir: DiskPath,
    name: string,
    items: readonly TreeItem[],
    read: (item: TreeItem) => Promise<Blob>,
    progress: TransferProgress
  ): Promise<DiskPath> {
    const send = async ({ machine, share }: RemoteLocation, item: TreeItem, path: string): Promise<void> => {
      if (item.folder) await machine.client.makeDirectory(share, path);
      else
        await machine.client.write(share, path, await read(item), null, {
          signal: progress.signal,
          progress: progress.file()
        });
    };
    const [root, ...rest] = items;
    const target = await this.unused(dir, name, (at, path) => send(at, root, path));
    try {
      for (const item of rest) {
        progress.signal.throwIfAborted();
        await this.act([...target, ...item.path], at => send(at, item, at.path));
      }
      return target;
    } catch (error) {
      await this.act(target, at => at.machine.client.remove(at.share, at.path, undefined)).catch(() => undefined);
      throw error;
    }
  }

  /** 跑一次跨磁盘的复制：显示进度，可以取消；失败后可以重试整次复制。 */
  async transfer<T>(name: string, work: (progress: TransferProgress) => Promise<T>): Promise<T> {
    const id = crypto.randomUUID();
    const abort = new AbortController();
    const update = (change: Partial<RemoteTransfer>) =>
      this.transferState.update(all => all.map(item => (item.id === id ? { ...item, ...change } : item)));
    let done = 0;
    let reported = 0;
    this.transferState.update(all => [...all, { id, name, loaded: 0, total: 0, shown: false, error: null }]);
    this.controls.set(id, { cancel: () => abort.abort() });
    const timer = setTimeout(() => update({ shown: true }), SHOW_AFTER_MS);
    try {
      const result = await work({
        signal: abort.signal,
        expect: total => update({ total }),
        file: () => {
          let previous = 0;
          return loaded => {
            done += loaded - previous;
            previous = loaded;
            if (Date.now() - reported < REPORT_EVERY_MS) return;
            reported = Date.now();
            update({ loaded: done });
          };
        }
      });
      this.dismiss(id);
      return result;
    } catch (error) {
      if (abort.signal.aborted) {
        this.dismiss(id);
        throw this.volumes.error('cancelled', []);
      }
      update({ shown: true, error: error instanceof Error ? error.message : String(error) });
      this.controls.set(id, {
        retry: () => {
          this.dismiss(id);
          this.transfer(name, work).catch(() => undefined);
        }
      });
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  cancel(id: string): void {
    this.controls.get(id)?.cancel?.();
  }

  retry(id: string): void {
    this.controls.get(id)?.retry?.();
  }

  dismiss(id: string): void {
    this.controls.delete(id);
    this.transferState.update(all => all.filter(item => item.id !== id));
  }

  /** 重连之后，把断线时保存的内容传过去。几个标签页一起重连时只传一次。 */
  private async sendWaiting(target: string): Promise<void> {
    const machine = this.volumes.machine(target);
    if (!machine) return;
    let sent = 0;
    let conflicts = 0;
    await this.locked(machine.origin, async () => {
      const store = await machine.store();
      for (const { id, ...content } of await store.unsent()) {
        if (content.state !== 'pending') continue;
        try {
          const { version } = await machine.client.write(content.share, content.path, content.data, content.version);
          this.uploaded.set(id, version);
          await store.keep({ ...content, state: 'cached', version });
          sent++;
        } catch (error) {
          const problem = problemOf(error);
          if (!problem || problem === 'offline' || problem === 'unavailable') break;
          /* 换一条路连上时也许能传，先留着，不挡着后面的。 */
          if (problem === 'upload_limit') continue;
          await store.keep({ ...content, state: 'conflict' });
          conflicts++;
        }
      }
    });
    await this.volumes.readUnsent(target);
    if (conflicts) this.toast.show('apps.finder.remote.uploadConflicts', { count: conflicts });
    else if (sent) this.toast.show('apps.finder.remote.uploaded', { count: sent });
    if (sent) machine.refresh();
  }

  private async content(
    { machine, share, path }: RemoteLocation,
    limit: number
  ): Promise<{ readonly data: Blob; readonly version: string; readonly state: StoredContent['state'] }> {
    const store = await machine.store();
    const stored = await store.content(share, path);
    if (stored && stored.state !== 'cached') return { ...stored, version: localVersion(stored.id) };
    try {
      const fresh = await machine.client.read(share, path, { known: stored?.version, limit });
      if (!fresh) return { ...stored!, version: stored!.version! };
      await store.keep({ share, path, state: 'cached', ...fresh });
      return { ...fresh, state: 'cached' };
    } catch (error) {
      if (problemOf(error) === 'offline' && stored) return { ...stored, version: stored.version! };
      throw error;
    }
  }

  /** 这次保存要核对的远程版本；手里的内容已经不是最新的，返回 `undefined`。 */
  private async baseOf(
    at: RemoteLocation,
    store: RemoteFolderStore,
    expected: string | undefined
  ): Promise<string | null | undefined> {
    if (!expected) return undefined;
    const waiting = await this.waiting(at, store);
    const id = localIdOf(expected);
    if (id === null) return waiting ? undefined : expected;
    if (waiting?.id === id) return waiting.state === 'pending' ? waiting.version : undefined;
    return waiting ? undefined : this.uploaded.get(id);
  }

  private async waiting({ share, path }: RemoteLocation, store: RemoteFolderStore): Promise<StoredContent | null> {
    const stored = await store.content(share, path);
    return stored && stored.state !== 'cached' ? stored : null;
  }

  /** 远程现在的版本；没有这个文件时为 `null`。 */
  private async current(at: RemoteLocation): Promise<string | null> {
    return (await this.find(at))?.version ?? null;
  }

  private async find({ machine, share, path }: RemoteLocation): Promise<RemoteEntry | undefined> {
    const name = nameOf(path);
    const entries = await machine.client.list(share, folderOf(path));
    return entries.find(entry => entry.name === name) ?? entries.find(entry => sameName(entry.name, name));
  }

  /** 要存的位置上已经有什么；断线时按上次看到的算，没看过这个文件夹就不能存。 */
  private async occupant(
    at: RemoteLocation,
    path: DiskPath
  ): Promise<{ readonly folder: boolean; readonly version: string } | undefined> {
    try {
      const entry = await this.find(at);
      return entry && { folder: entry.kind !== 'file', version: entry.version };
    } catch (error) {
      const known = this.volumes.nodeAt(parentOf(path));
      if (problemOf(error) !== 'offline' || !known || this.volumes.status(parentOf(path)) !== null) throw error;
      const node = known.children?.find(({ name }) => sameName(name, path.at(-1)!));
      return node && { folder: node.kind === 'folder', version: node.remote?.version ?? '' };
    }
  }

  private async save(
    { machine, share, path, volume }: RemoteLocation,
    store: RemoteFolderStore,
    bytes: Uint8Array,
    base: string | null
  ): Promise<FileStamp> {
    const data = new Blob([bytes as Uint8Array<ArrayBuffer>]);
    try {
      const entry = await machine.client.write(share, path, data, base);
      if ((await store.keep({ share, path, version: entry.version, state: 'cached', data })) === null)
        await store.forget(share, path);
      machine.refresh();
      if (this.volumes.unsentOn(volume.target)) await this.volumes.readUnsent(volume.target);
      return { modified: 0, size: entry.size, remote: entry.version };
    } catch (error) {
      if (problemOf(error) !== 'offline' || !volume.writable) throw error;
      const id = await store.keep({ share, path, version: base, state: 'pending', data });
      if (id === null) throw error;
      await this.volumes.readUnsent(volume.target);
      return { modified: 0, size: data.size, remote: localVersion(id) };
    }
  }

  private async move(path: DiskPath, at: RemoteLocation, to: string): Promise<void> {
    await at.machine.client.move(at.share, this.volumes.locate(path).path, this.versionOf(path), to);
  }

  /** 按用户看到的版本操作；文件夹不带版本。 */
  private versionOf(path: DiskPath): string | undefined {
    const node = this.volumes.nodeAt(path);
    if (node?.remote?.unsent) throw this.volumes.error('unsent', path);
    return node?.kind === 'folder' ? undefined : node?.remote?.version;
  }

  private outside(path: DiskPath, dir: DiskPath): void {
    if (isWithin(dir, path)) throw this.volumes.error('invalid', dir);
  }

  /** 找一个没被占用的名字去做；撞上远程刚出现的同名条目，就换下一个名字。 */
  private async unused(
    dir: DiskPath,
    name: string,
    work: (at: RemoteLocation, path: string) => Promise<unknown>
  ): Promise<DiskPath> {
    const names = await this.act(dir, async at => {
      const known = this.volumes.status(dir) === null ? this.volumes.nodeAt(dir)?.children : undefined;
      return (known ?? (await at.machine.client.list(at.share, at.path))).map(entry => entry.name);
    });
    for (let attempt = 0; ; attempt++) {
      const free = uniqueName(names, name);
      try {
        await this.act(dir, at => work(at, inFolder(at.path, free)));
        return [...dir, free];
      } catch (error) {
        if (!(error instanceof RemoteDiskError) || error.problem !== 'exists' || attempt === 4) throw error;
        names.push(free);
      }
    }
  }

  /** 做一件事，把错误换成给人看的说明；做完让列表马上更新，不等远程通知。 */
  private async act<T>(path: DiskPath, work: (at: RemoteLocation) => Promise<T>): Promise<T> {
    const at = this.volumes.locate(path);
    try {
      return await work(at);
    } catch (error) {
      throw this.volumes.describe(error, path);
    } finally {
      at.machine.refresh();
    }
  }

  /** 同一台电脑的保存和补传排成一队：否则刚传上去的新版本会让正在进行的保存误判成冲突。 */
  private async exclusive<T>(at: RemoteLocation, work: (store: RemoteFolderStore) => Promise<T>): Promise<T> {
    return this.locked(at.machine.origin, async () => work(await at.machine.store()));
  }

  private locked<T>(origin: string, work: () => Promise<T>): Promise<T> {
    return navigator.locks.request(`aiao-desktop-remote-folder:${origin}`, work) as Promise<T>;
  }
}
