import { Injectable, signal } from '@angular/core';

export type GatewayFrame = Record<string, unknown> & { kind: string };
export type GatewayLoss = 'rejected' | 'unreachable' | 'disconnected' | 'failed';
type Channel = 'coding' | 'terminal' | 'files' | 'screen';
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

class GatewayTransport {
  private readonly listeners = new Map<Channel, Listener>();
  private lifetime?: AbortController;
  private timeout?: ReturnType<typeof setTimeout>;
  private socket?: WebSocket;
  private token?: string;
  /** 断线后正在用新配对码重新配对时，等这次结果的应用；失败只告诉它们，其余应用的旧凭据还能重连。 */
  private trial?: Set<Listener>;
  readonly ready = signal<GatewayFrame | null>(null);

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
    this.lifetime?.abort();
    this.lifetime = undefined;
    this.socket?.close();
    this.socket = undefined;
    this.ready.set(null);
    if (reason === 'rejected' && !trial) this.token = undefined;
    if (reason) for (const listener of trial ?? [...this.listeners.values()]) listener.lost(reason);
  }

  private begin(): AbortSignal {
    const lifetime = (this.lifetime = new AbortController());
    this.timeout = setTimeout(() => this.stop('unreachable'), 8000);
    return lifetime.signal;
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
            for (const listener of this.listeners.values()) listener.receive(frame);
          } else if (this.ready()) {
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
