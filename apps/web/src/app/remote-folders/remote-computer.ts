import { signal } from '@angular/core';

import type { GatewayConnection, GatewayFrame, GatewayLoss } from '../services/gateway-connections';
import { RemoteFolderClient, type RemoteFolderAccess } from './remote-folder-client';
import { readShares, type RemoteShare } from './remote-folder-protocol';
import type { RemoteFolderStore, RemoteFolderView } from './remote-folder-store';

/** 等网关说「已经在看这个文件夹」最多等这么久；超过就先列出，之后收到时再比对一次。 */
const WATCH_READY_MS = 1000;
/** 远程连续变化时，两次比对之间至少隔这么久：每次比对都要取整个文件夹的标识。 */
const REFRESH_MS = 250;
/** 断线后隔多久再试；之后一直用最后一个。 */
const RETRY_MS = [1000, 2000, 5000, 15_000, 30_000];
/** 网关一次最多看这么多文件夹。 */
const MAX_WATCHED = 64;

/** `unsupported`：连上了，但网关没有共享文件夹的能力，要更新 Mica。 */
export type RemoteComputerState = 'offline' | 'online' | 'unsupported';

export interface RemoteComputerHost {
  join(listener: {
    receive(frame: GatewayFrame): void;
    lost(reason: GatewayLoss): void;
  }): GatewayConnection | undefined;
  openStore(access: RemoteFolderAccess): Promise<RemoteFolderStore>;
  /** 本人断开了这台电脑：不要自己连回去。 */
  held(): boolean;
  /** 连上并拿到共享清单之后。 */
  online(): void;
}

interface WatchedFolder {
  readonly share: string;
  readonly path: string;
  /** 已经开始查询；之后网关才说「在看了」，就要再比对一次。 */
  live: boolean;
  ready(): void;
}

const keyOf = (share: unknown, path: unknown): string => `${String(share)}\0${String(path)}`;

/** 一台电脑：它的连接、共享清单、本地缓存，和桌面正在看的文件夹。 */
export class RemoteComputer implements RemoteFolderAccess {
  private connection?: GatewayConnection;
  private opening?: Promise<RemoteFolderStore>;
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private refreshedAt = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retries = 0;
  private limit?: number;
  private readonly watched = new Map<string, WatchedFolder>();
  readonly client = new RemoteFolderClient(this);
  readonly state = signal<RemoteComputerState>('offline');
  /** 从没连上过时为 `null`；断线后保留上次的。 */
  readonly shares = signal<readonly RemoteShare[] | null>(null);

  constructor(
    readonly origin: string,
    private readonly host: RemoteComputerHost
  ) {}

  headers(): Record<string, string> | undefined {
    return this.connection?.headers();
  }

  uploadLimit(): number | undefined {
    return this.limit;
  }

  /** 网关已经连上时调用；重复调用没有影响。 */
  connect(): void {
    this.connection ??= this.host.join({
      receive: frame => this.receive(frame),
      lost: reason => {
        this.state.set('offline');
        /* 凭据失效后要重新配对；配对成功时，同一条连接会再收到「就绪」。 */
        if (reason === 'disconnected' || reason === 'unreachable') this.retry();
      }
    });
  }

  store(): Promise<RemoteFolderStore> {
    this.opening ??= this.host.openStore(this).catch((error: unknown) => {
      this.opening = undefined;
      throw error;
    });
    return this.opening;
  }

  /** 看着一个文件夹，直到调用返回的函数。同一个文件夹同时只能看一份。 */
  watch(share: string, path: string, next: (view: RemoteFolderView) => void): () => void {
    const key = keyOf(share, path);
    const started = Promise.withResolvers<void>();
    const folder: WatchedFolder = { share, path, live: false, ready: started.resolve };
    let closed = false;
    let stop: (() => void) | undefined;
    this.watched.set(key, folder);
    this.announce();
    const open = async (): Promise<void> => {
      if (this.state() === 'online')
        await Promise.race([started.promise, new Promise(resolve => setTimeout(resolve, WATCH_READY_MS))]);
      const store = await this.store();
      if (closed) return;
      folder.live = true;
      const subscription = store.folder(share, path).subscribe(next);
      stop = () => subscription.unsubscribe();
    };
    open().catch((error: unknown) => {
      console.warn('The remote folder cache could not be opened', error);
      if (!closed) next({ problem: 'unavailable' });
    });
    return () => {
      closed = true;
      stop?.();
      if (this.watched.get(key) !== folder) return;
      this.watched.delete(key);
      this.announce();
    };
  }

  /** 远程可能变了，让正在看的文件夹重新比对。 */
  refresh(): void {
    if (this.refreshTimer !== undefined) return;
    const wait = Math.max(0, this.refreshedAt + REFRESH_MS - Date.now());
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      this.refreshedAt = Date.now();
      this.opening?.then(
        store => store.invalidate(),
        () => undefined
      );
    }, wait);
  }

  async close(): Promise<void> {
    this.connection?.close();
    this.connection = undefined;
    this.state.set('offline');
    clearTimeout(this.retryTimer);
    clearTimeout(this.refreshTimer);
    this.watched.clear();
    const store = await this.opening?.catch(() => undefined);
    await store?.close();
  }

  private retry(): void {
    clearTimeout(this.retryTimer);
    const wait = RETRY_MS[Math.min(this.retries++, RETRY_MS.length - 1)];
    /* 别处正在重新连接，或者用户主动断开了：都不用这里动手，过一会儿再看。 */
    this.retryTimer = setTimeout(() => {
      if (this.host.held() || !this.connection?.reconnect()) this.retry();
    }, wait);
  }

  private receive(frame: GatewayFrame): void {
    if (frame.kind === 'ready') {
      clearTimeout(this.retryTimer);
      this.retries = 0;
      const limit = frame['uploadLimit'];
      this.limit = typeof limit === 'number' && limit > 0 ? limit : undefined;
      if (frame['folders'] === true) void this.begin();
      else this.state.set('unsupported');
    } else if (frame.kind === 'folders_changed') this.refresh();
    else if (frame.kind === 'folders_shares') {
      this.shares.set(readShares(frame['shares']) ?? []);
      this.refresh();
    } else if (frame.kind === 'folders_watching') {
      const folder = this.watched.get(keyOf(frame['share'], frame['path']));
      if (folder?.live) this.refresh();
      folder?.ready();
    }
  }

  private async begin(): Promise<void> {
    const { connection } = this;
    try {
      const shares = await this.client.shares();
      if (this.connection !== connection) return;
      this.shares.set(shares);
    } catch {
      // 又断了，等下一次连上；其他错误也只能等重连。
      return;
    }
    this.state.set('online');
    this.announce();
    this.refresh();
    this.host.online();
  }

  private announce(): void {
    const folders = [...this.watched.values()].slice(-MAX_WATCHED).map(({ share, path }) => ({ share, path }));
    this.connection?.send({ kind: 'folders_watch', folders });
  }
}
