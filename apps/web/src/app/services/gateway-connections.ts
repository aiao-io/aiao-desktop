import { Injectable, computed, signal } from '@angular/core';

export type GatewayFrame = Record<string, unknown> & { kind: string };
export type GatewayLoss = 'rejected' | 'unreachable' | 'disconnected' | 'failed';
type Channel = 'coding' | 'terminal' | 'files' | 'screen' | 'desktop';
export interface GatewayApp {
  readonly id: string;
  readonly name: string;
  readonly icon?: string;
}
interface Listener {
  receive(frame: GatewayFrame): void;
  lost(reason: GatewayLoss): void;
}
export interface GatewayConnection {
  readonly opened: Promise<void>;
  send(frame: object): boolean;
  reconnect(): boolean;
  close(): void;
}

/** 帧按前缀分派：`shell_` 给终端，`files_` 给远程文件（ADESK-US-219），`screen_` 给远程窗口（ADESK-US-220），其余给编码会话。 */
export function channelOf(kind: string): Channel {
  if (kind.startsWith('shell_')) return 'terminal';
  if (kind.startsWith('files_')) return 'files';
  if (kind.startsWith('screen_')) return 'screen';
  return 'coding';
}

function readFrame(value: unknown): value is GatewayFrame {
  return value !== null && typeof value === 'object' && 'kind' in value && typeof value.kind === 'string';
}

function appCatalog(value: unknown, origin: string): readonly GatewayApp[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 64).flatMap((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return [];
    const { id, name, icon } = entry as Partial<GatewayApp>;
    if (typeof id !== 'string' || !id || id.length > 256 || typeof name !== 'string' || !name || name.length > 256)
      return [];
    const png = (data: unknown): data is string =>
      typeof data === 'string' && data.length <= 22_000 && /^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/u.test(data);
    const key = `gateway-app-icon:${origin}:${id}`;
    let image = png(icon) ? icon : undefined;
    try {
      if (image) {
        if (localStorage.getItem(key) !== image) localStorage.setItem(key, image);
      } else {
        const cached = localStorage.getItem(key);
        if (png(cached)) image = cached;
      }
    } catch {
      // 储存不可用时仍显示本次收到的原生图标。
    }
    return [{ id, name, ...(image && { icon: `data:image/png;base64,${image}` }) }];
  });
}

class GatewayTransport {
  private readonly listeners = new Map<Channel, Listener>();
  private lifetime?: AbortController;
  private timeout?: ReturnType<typeof setTimeout>;
  private probeTimer?: ReturnType<typeof setTimeout>;
  private catalogRequest = '';
  private socket?: WebSocket;
  private token?: string;
  /** 断线后正在用新配对码重新配对时，等这次结果的应用；失败只告诉它们，其余应用的旧凭据还能重连。 */
  private trial?: Set<Listener>;
  readonly ready = signal<GatewayFrame | null>(null);
  readonly state = signal<'connecting' | 'connected' | GatewayLoss>('connecting');
  readonly latency = signal<number | null | undefined>(undefined);
  readonly apps = signal<readonly GatewayApp[]>([]);

  constructor(
    private readonly origin: string,
    private readonly release: () => void
  ) {}

  /**
   * 加入这条连接；同一种通道已有人用时返回 undefined。
   * 已就绪的直接沿用，正在连接的等同一次结果，已断开的用 `code` 重新配对。
   * `reuse` 为 false 时只接受最后一种和首次配对：就绪必须证明 `code` 有效。
   */
  add(channel: Channel, listener: Listener, code: string, reuse: boolean): GatewayConnection | undefined {
    if (this.listeners.has(channel)) return;
    const existing = this.listeners.size > 0;
    const lost = existing && !this.lifetime;
    if (lost ? !code : existing && !reuse) return;
    this.listeners.set(channel, listener);
    if (lost) this.trial = new Set([listener]);
    else this.trial?.add(listener);
    const opened = existing && !lost ? this.replay(channel, listener) : this.pair(code);
    return {
      opened,
      send: frame => this.listeners.get(channel) === listener && this.send(frame),
      reconnect: () => this.listeners.get(channel) === listener && this.reconnect(channel, listener),
      close: () => {
        if (this.listeners.get(channel) !== listener) return;
        this.listeners.delete(channel);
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
  private async replay(channel: Channel, listener: Listener): Promise<void> {
    await Promise.resolve();
    const ready = this.ready();
    if (ready && this.listeners.get(channel) === listener) listener.receive(ready);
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

  private stop(reason?: GatewayLoss): void {
    const { trial } = this;
    this.trial = undefined;
    clearTimeout(this.timeout);
    clearTimeout(this.probeTimer);
    this.lifetime?.abort();
    this.lifetime = undefined;
    this.socket?.close();
    this.socket = undefined;
    this.ready.set(null);
    this.latency.set(undefined);
    this.apps.set([]);
    this.catalogRequest = '';
    if (reason) this.state.set(reason);
    if (reason === 'rejected' && !trial) this.token = undefined;
    if (reason) for (const listener of trial ?? [...this.listeners.values()]) listener.lost(reason);
  }

  private begin(): AbortSignal {
    this.state.set('connecting');
    const lifetime = (this.lifetime = new AbortController());
    this.timeout = setTimeout(() => this.stop('unreachable'), 8000);
    return lifetime.signal;
  }

  private async probe(token: string, lifetime: AbortSignal): Promise<void> {
    const started = performance.now();
    try {
      const response = await fetch(`${this.origin}/session`, {
        headers: { Authorization: `Bearer ${token}` },
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.any([lifetime, AbortSignal.timeout(3000)])
      });
      if (!lifetime.aborted) this.latency.set(response.ok ? Math.round(performance.now() - started) : null);
    } catch {
      if (!lifetime.aborted) this.latency.set(null);
    }
    if (!lifetime.aborted) this.probeTimer = setTimeout(() => void this.probe(token, lifetime), 8000);
  }

  private updateCatalog(frame: GatewayFrame): void {
    if (frame.kind === 'screen_state') {
      if (frame['enabled'] === true) {
        this.catalogRequest = crypto.randomUUID();
        this.send({ kind: 'screen_catalog', requestId: this.catalogRequest });
      } else {
        this.catalogRequest = '';
        this.apps.set([]);
      }
    }
    if (frame.kind === 'screen_catalog' && frame['requestId'] === this.catalogRequest)
      this.apps.set(appCatalog(frame['apps'], this.origin));
  }

  private async pair(code: string) {
    const signal = this.begin();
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
      if (!response.ok) return this.stop(response.status === 401 ? 'rejected' : 'unreachable');
      const payload: { token?: unknown } | null = await response.json();
      if (signal.aborted) return;
      if (!payload || typeof payload.token !== 'string' || !payload.token || payload.token.length > 128)
        return this.stop('rejected');
      this.token = payload.token;
      this.openSocket(payload.token, signal);
    } catch {
      await Promise.resolve();
      if (!signal.aborted) this.stop('unreachable');
    }
  }

  private reconnect(channel: Channel, listener: Listener): boolean {
    // 别的应用已经把连接恢复了。
    if (this.ready()) {
      void this.replay(channel, listener);
      return true;
    }
    if (!this.token || this.lifetime) return false;
    try {
      this.openSocket(this.token, this.begin());
      return true;
    } catch {
      this.stop('unreachable');
      return false;
    }
  }

  private openSocket(token: string, signal: AbortSignal): void {
    const url = new URL('/chat', this.origin);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = (this.socket = new WebSocket(url.href));
    socket.addEventListener('open', () => socket.send(JSON.stringify({ kind: 'auth', token })), { once: true, signal });
    socket.addEventListener(
      'close',
      event => {
        const reason =
          event.code === 1008 ? 'rejected'
          : this.ready() ? 'disconnected'
          : 'unreachable';
        this.stop(reason);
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
            for (const listener of this.listeners.values()) listener.receive(frame);
          } else if (this.ready()) {
            this.updateCatalog(frame);
            this.listeners.get(channelOf(frame.kind))?.receive(frame);
          }
        } catch {
          this.stop('failed');
        }
      },
      { signal }
    );
  }
}

/** 同一桌面实例内，同一网关的聊天、终端、远程文件与远程窗口共享一条已授权的连接。 */
@Injectable({ providedIn: 'root' })
export class GatewayConnections {
  private readonly transports = signal<ReadonlyMap<string, GatewayTransport>>(new Map());
  private readonly desktop = new Map<string, GatewayConnection>();
  readonly status = computed(() =>
    [...this.transports()].map(([address, transport]) => ({
      address,
      state: transport.state(),
      latency: transport.latency(),
      apps: transport.apps()
    }))
  );

  connectDesktop(address: string, code: string): boolean {
    this.desktop.get(address)?.close();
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
    const existing = this.transports().get(origin);
    if (existing) return existing.add(channel, listener, code, reuse);
    if (!code) return;
    const transport = new GatewayTransport(origin, () =>
      this.transports.update(previous => {
        const next = new Map(previous);
        next.delete(origin);
        return next;
      })
    );
    this.transports.update(previous => new Map(previous).set(origin, transport));
    return transport.add(channel, listener, code, reuse);
  }
}
