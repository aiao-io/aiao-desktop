import { Injectable, computed, signal } from '@angular/core';

import { type ScreenShareState, readShare } from './gateway-screen';
import { localNetworkDenied } from './local-network';

export type GatewayFrame = Record<string, unknown> & { kind: string };
export type GatewayLoss = 'rejected' | 'unreachable' | 'disconnected' | 'failed';
/**
 * `replaced`：另一个桌面用同一个配对码接手了。它不能自动重连，否则两边会来回抢。
 * `blocked`：本人拒绝过让浏览器访问本地网络，要先到浏览器里允许。
 */
export type GatewayState = 'connecting' | 'connected' | 'replaced' | 'blocked' | GatewayLoss;
type Channel = 'coding' | 'terminal' | 'folders' | 'screen' | 'desktop';
export interface GatewayApp {
  readonly id: string;
  readonly name: string;
  readonly icon?: string;
}
interface Listener {
  receive(frame: GatewayFrame): void;
  lost(reason: GatewayLoss): void;
}
/** 记住的配对码（ADESK-US-227）：网关说明这个码可以重复使用时才记，网关不认它了就忘掉。 */
export interface PairingMemory {
  recall(origin: string): string | undefined;
  remember(origin: string, code: string): void;
  forget(origin: string, code: string): void;
}
export interface GatewayConnection {
  readonly opened: Promise<void>;
  send(frame: object): boolean;
  reconnect(): boolean;
  close(): void;
  /** 现在能用的会话凭据，只给走 HTTP 的接口放进请求头；没连上时为空。 */
  headers(): Record<string, string> | undefined;
}

/** 帧按前缀分派：`shell_` 给终端，`folders_` 给远程文件夹（ADESK-US-223），`screen_` 给远程窗口（ADESK-US-220），其余给编码会话。 */
export function channelOf(kind: string): Channel {
  if (kind.startsWith('shell_')) return 'terminal';
  if (kind.startsWith('folders_')) return 'folders';
  if (kind.startsWith('screen_')) return 'screen';
  return 'coding';
}

function readFrame(value: unknown): value is GatewayFrame {
  return value !== null && typeof value === 'object' && 'kind' in value && typeof value.kind === 'string';
}

/** 隔多久探测一次；有一次没有回音，就很快再问。 */
const PROBE_MS = 8000;
const PROBE_AGAIN_MS = 2000;
/** 第一次只等这么久，好说明量不到延迟；再问时多等一会儿，网络慢不等于断了。 */
const PROBE_WAIT_MS = 3000;
const PROBE_LONG_WAIT_MS = 8000;
/** 连续这么多次没有回音，就当作断了：对方关掉 Tailscale 时来不及说，浏览器自己要很久才发现。 */
const MAX_MISSED = 3;

const MAX_CACHED_ICON = 22_000;
/** 128 像素的图标只留在内存里，不占本地储存。 */
const MAX_LARGE_ICON = 200_000;
const png = (data: unknown, limit: number): data is string =>
  typeof data === 'string' && data.length <= limit && /^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/u.test(data);
const dataUrl = (image: string): string => `data:image/png;base64,${image}`;

function appCatalog(value: unknown, origin: string): readonly GatewayApp[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 64).flatMap((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return [];
    const { id, name, icon } = entry as Partial<GatewayApp>;
    if (typeof id !== 'string' || !id || id.length > 256 || typeof name !== 'string' || !name || name.length > 256)
      return [];
    const key = `gateway-app-icon:${origin}:${id}`;
    let image = png(icon, MAX_CACHED_ICON) ? icon : undefined;
    try {
      if (image) {
        if (localStorage.getItem(key) !== image) localStorage.setItem(key, image);
      } else {
        const cached = localStorage.getItem(key);
        if (png(cached, MAX_CACHED_ICON)) image = cached;
      }
    } catch {
      // 储存不可用时仍显示本次收到的原生图标。
    }
    return [{ id, name, ...(image && { icon: dataUrl(image) }) }];
  });
}

class GatewayTransport {
  /** 正在用这条连接的应用和它用的通道。除了远程窗口，同一种通道同一时间只有一个。 */
  private readonly listeners = new Map<Listener, Channel>();
  private lifetime?: AbortController;
  private timeout?: ReturnType<typeof setTimeout>;
  private probeTimer?: ReturnType<typeof setTimeout>;
  private catalogRequest = '';
  private readonly largeIcons = new Map<string, string>();
  /** 正在取大图标的应用；一次取一个。 */
  private iconRequest?: { readonly requestId: string; readonly id: string };
  private socket?: WebSocket;
  private token?: string;
  /** 最近一次配对用的码：再拿它来连接，就绪的连接已经证明它有效。 */
  private code = '';
  /** 断线后正在用新配对码重新配对时，等这次结果的应用；失败只告诉它们，其余应用的旧凭据还能重连。 */
  private trial?: Set<Listener>;
  readonly ready = signal<GatewayFrame | null>(null);
  readonly state = signal<GatewayState>('connecting');
  readonly latency = signal<number | null | undefined>(undefined);
  readonly apps = signal<readonly GatewayApp[]>([]);
  /** 远程窗口有没有开启；连上后等网关说明，不提供这项能力的说 `unsupported`。 */
  readonly screen = signal<ScreenShareState | 'unsupported' | null>(null);

  constructor(
    private readonly origin: string,
    private readonly memory: () => PairingMemory | undefined,
    private readonly release: () => void
  ) {}

  /**
   * 加入这条连接；同一种通道已有人用时返回 undefined。远程窗口每个窗口各用各的画面连接，这里可以同时有几个。
   * 已就绪的直接沿用，正在连接的等同一次结果，已断开的用 `code` 重新配对。
   * `recalled` 表示 `code` 是记住的，不是本人刚输入的：断开的先用旧凭据接上，不顶替还在等着的会话。
   * `reuse` 为 false 时就绪必须证明 `code` 有效：只接受首次配对、重新配对，以及正是用它配对的连接。
   */
  add(
    channel: Channel,
    listener: Listener,
    code: string,
    recalled: boolean,
    reuse: boolean
  ): GatewayConnection | undefined {
    if (channel !== 'screen' && [...this.listeners.values()].includes(channel)) return;
    const existing = this.listeners.size > 0;
    const lost = existing && !this.lifetime;
    if (lost ? !code : existing && !reuse && code !== this.code) return;
    this.listeners.set(listener, channel);
    if (lost) this.trial = new Set([listener]);
    else this.trial?.add(listener);
    const opened =
      existing && !lost ? this.replay(listener)
      : recalled && this.resume() ? Promise.resolve()
      : this.pair(code);
    return {
      opened,
      send: frame => this.listeners.has(listener) && this.send(frame),
      reconnect: () => this.listeners.has(listener) && this.reconnect(listener),
      headers: () =>
        this.token && this.ready() && this.listeners.has(listener) ?
          { Authorization: `Bearer ${this.token}` }
        : undefined,
      close: () => {
        if (!this.listeners.delete(listener)) return;
        this.trial?.delete(listener);
        if (!this.listeners.size) {
          this.token = undefined;
          this.release();
          this.stop();
        } else if (channel === 'coding') this.send({ kind: 'coding_detach' });
      }
    };
  }

  disconnect(): void {
    this.token = undefined;
    this.trial = undefined;
    this.stop('disconnected');
  }

  /** 连接已经就绪时，把就绪消息补给后来的应用。 */
  private async replay(listener: Listener): Promise<void> {
    await Promise.resolve();
    const ready = this.ready();
    if (ready && this.listeners.has(listener)) listener.receive(ready);
  }

  private send(frame: object): boolean {
    const socket = this.socket;
    if (!socket || !this.ready() || socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 128 * 1024)
      return false;
    try {
      socket.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  /** 收掉这一次尝试或连接，不改状态。 */
  private drop(): void {
    clearTimeout(this.timeout);
    clearTimeout(this.probeTimer);
    this.lifetime?.abort();
    this.lifetime = undefined;
    this.socket?.close();
    this.socket = undefined;
    this.ready.set(null);
    this.latency.set(undefined);
    this.apps.set([]);
    this.screen.set(null);
    this.catalogRequest = '';
    this.iconRequest = undefined;
  }

  private stop(reason?: GatewayLoss, state: GatewayState | undefined = reason): void {
    const { trial } = this;
    this.trial = undefined;
    this.drop();
    if (state) this.state.set(state);
    if (reason === 'rejected' && !trial) this.token = undefined;
    if (reason) for (const listener of trial ?? [...this.listeners.keys()]) listener.lost(reason);
  }

  private begin(): AbortSignal {
    this.state.set('connecting');
    const lifetime = (this.lifetime = new AbortController());
    this.timeout = setTimeout(() => this.stop('unreachable'), 8000);
    return lifetime.signal;
  }

  private async probe(token: string, lifetime: AbortSignal, missed = 0): Promise<void> {
    const started = performance.now();
    let answered = false;
    try {
      const response = await fetch(`${this.origin}/session`, {
        headers: { Authorization: `Bearer ${token}` },
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.any([lifetime, AbortSignal.timeout(missed ? PROBE_LONG_WAIT_MS : PROBE_WAIT_MS)])
      });
      answered = response.ok;
    } catch {
      // 没有回音，下面计数。
    }
    if (lifetime.aborted) return;
    this.latency.set(answered ? Math.round(performance.now() - started) : null);
    const misses = answered ? 0 : missed + 1;
    if (misses === MAX_MISSED) return this.stop('disconnected');
    // 又通了，但这条连接可能已经在对方那边没有了：发一点东西，浏览器才会发现。
    if (answered && missed && this.ready()?.['screen'] === true) this.send({ kind: 'screen_watch' });
    this.probeTimer = setTimeout(() => void this.probe(token, lifetime, misses), answered ? PROBE_MS : PROBE_AGAIN_MS);
  }

  private updateCatalog(frame: GatewayFrame): void {
    if (frame.kind === 'screen_state') {
      this.screen.set(readShare(frame));
      if (frame['enabled'] === true) {
        this.catalogRequest = crypto.randomUUID();
        this.send({ kind: 'screen_catalog', requestId: this.catalogRequest });
      } else {
        this.catalogRequest = '';
        this.apps.set([]);
      }
    }
    if (frame.kind === 'screen_catalog' && frame['requestId'] === this.catalogRequest) {
      const apps = appCatalog(frame['apps'], this.origin);
      this.apps.set(apps.map(app => ({ ...app, icon: this.largeIcons.get(app.id) ?? app.icon })));
      this.requestIcon();
    }
    if (this.iconRequest && frame['requestId'] === this.iconRequest.requestId)
      this.takeIcon(this.iconRequest.id, frame);
  }

  /** 名单里带的图标只够小处用；放大显示的，逐个向网关要。 */
  private requestIcon(): void {
    const next = this.apps().find(app => !this.largeIcons.has(app.id));
    if (!next || this.iconRequest) return;
    this.iconRequest = { requestId: crypto.randomUUID(), id: next.id };
    this.send({ kind: 'screen_icon', requestId: this.iconRequest.requestId, bundleId: next.id });
  }

  /** 旧版 Mica 不认识这个请求，就不再往下要，继续用小图标。 */
  private takeIcon(id: string, frame: GatewayFrame): void {
    this.iconRequest = undefined;
    if (frame.kind !== 'screen_icon') return;
    const { icon } = frame;
    const image = png(icon, MAX_LARGE_ICON) ? dataUrl(icon) : (this.apps().find(app => app.id === id)?.icon ?? '');
    this.largeIcons.set(id, image);
    if (image) this.apps.update(apps => apps.map(app => (app.id === id ? { ...app, icon: image } : app)));
    this.requestIcon();
  }

  private async pair(code: string) {
    const signal = this.begin();
    this.code = code;
    try {
      const response = await fetch(`${this.origin}/pair`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${code}` },
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal
      });
      if (signal.aborted) return;
      if (response.status === 401) this.memory()?.forget(this.origin, code);
      if (!response.ok) return this.stop(response.status === 401 ? 'rejected' : 'unreachable');
      const payload: { token?: unknown; reusable?: unknown } | null = await response.json();
      if (signal.aborted) return;
      if (!payload || typeof payload.token !== 'string' || !payload.token || payload.token.length > 128)
        return this.stop('rejected');
      this.token = payload.token;
      if (payload.reusable === true) this.memory()?.remember(this.origin, code);
      this.openSocket(payload.token, signal);
    } catch {
      const blocked = await localNetworkDenied(this.origin);
      if (!signal.aborted) this.stop('unreachable', blocked ? 'blocked' : 'unreachable');
    }
  }

  /** 用旧凭据接上，终端里的会话还在；没有旧凭据时返回 false。 */
  private resume(): boolean {
    if (!this.token) return false;
    try {
      this.openSocket(this.token, this.begin(), true);
      return true;
    } catch {
      this.stop('unreachable');
      return false;
    }
  }

  /** 先用旧凭据；旧凭据没有了或不再有效，就用记住的配对码重新配对。 */
  private reconnect(listener: Listener): boolean {
    // 别的应用已经把连接恢复了。
    if (this.ready()) {
      void this.replay(listener);
      return true;
    }
    if (this.lifetime) return false;
    const code = this.memory()?.recall(this.origin);
    if (!this.token && !code) return false;
    // 桌面自己在后台反复重试，连不上不打扰正等着重连的应用。
    if (this.listeners.get(listener) === 'desktop') this.trial = new Set([listener]);
    if (this.token) return this.resume();
    void this.pair(code!);
    return true;
  }

  /** 网关不认这次的凭据，或收回了配对。断着的时候被别的桌面接手了，也不自己抢回来。 */
  private refused(reason: string, resumed: boolean): void {
    const code = resumed && reason !== 'replaced' && !this.ready() && this.memory()?.recall(this.origin);
    this.token = undefined;
    if (!code) return this.stop('rejected', reason === 'replaced' ? 'replaced' : 'rejected');
    this.drop();
    void this.pair(code);
  }

  private openSocket(token: string, signal: AbortSignal, resumed = false): void {
    const url = new URL('/chat', this.origin);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = (this.socket = new WebSocket(url.href));
    socket.addEventListener('open', () => socket.send(JSON.stringify({ kind: 'auth', token })), { once: true, signal });
    socket.addEventListener(
      'close',
      event => {
        if (event.code === 1008) this.refused(event.reason, resumed);
        else this.stop(this.ready() ? 'disconnected' : 'unreachable');
      },
      { once: true, signal }
    );
    socket.addEventListener(
      'message',
      event => {
        try {
          const frame: unknown = JSON.parse(event.data);
          if (!readFrame(frame)) return this.stop('failed');
          if (frame.kind === 'ready') {
            clearTimeout(this.timeout);
            this.trial = undefined;
            this.ready.set(frame);
            this.state.set('connected');
            void this.probe(token, signal);
            if (frame['screen'] === true) this.send({ kind: 'screen_watch' });
            else this.screen.set('unsupported');
            for (const listener of [...this.listeners.keys()]) listener.receive(frame);
          } else if (this.ready()) {
            this.updateCatalog(frame);
            const target = channelOf(frame.kind);
            for (const [listener, channel] of [...this.listeners]) if (channel === target) listener.receive(frame);
          }
        } catch {
          this.stop('failed');
        }
      },
      { signal }
    );
  }
}

/** 同一桌面实例内，同一网关的聊天、终端、远程文件夹与远程窗口共享一条已授权的连接。 */
@Injectable({ providedIn: 'root' })
export class GatewayConnections {
  private readonly transports = signal<ReadonlyMap<string, GatewayTransport>>(new Map());
  private readonly desktop = new Map<string, GatewayConnection>();
  private memory?: PairingMemory;
  readonly status = computed(() =>
    [...this.transports()].map(([address, transport]) => ({
      address,
      state: transport.state(),
      latency: transport.latency(),
      apps: transport.apps(),
      screen: transport.screen()
    }))
  );

  /** 桌面在的时候由它记住配对码；返回的函数把它摘下来。 */
  attachMemory(memory: PairingMemory): () => void {
    this.memory = memory;
    return () => {
      if (this.memory === memory) this.memory = undefined;
    };
  }

  /** 桌面自己占住这条连接，没有应用在用时也不断开。不带配对码就是接着上次的来。 */
  connectDesktop(address: string, code = ''): boolean {
    const held = this.desktop.get(address);
    if (held && !code && held.reconnect()) return true;
    held?.close();
    const connection = this.join(address, code, 'desktop', { receive: () => undefined, lost: () => undefined });
    if (!connection) return false;
    this.desktop.set(address, connection);
    return true;
  }

  disconnectDesktop(address: string): void {
    this.desktop.get(address)?.close();
    this.desktop.delete(address);
    this.transports().get(address)?.disconnect();
  }

  isPaired(origin: string): boolean {
    return !!this.transports().get(origin)?.ready();
  }

  join(
    origin: string,
    code: string,
    channel: Channel,
    listener: Listener,
    reuse = true
  ): GatewayConnection | undefined {
    const credential = code || this.memory?.recall(origin) || '';
    const existing = this.transports().get(origin);
    if (existing) return existing.add(channel, listener, credential, !code, reuse);
    if (!credential) return;
    const transport = new GatewayTransport(
      origin,
      () => this.memory,
      () =>
        this.transports.update(previous => {
          const next = new Map(previous);
          next.delete(origin);
          return next;
        })
    );
    this.transports.update(previous => new Map(previous).set(origin, transport));
    return transport.add(channel, listener, credential, !code, reuse);
  }
}
