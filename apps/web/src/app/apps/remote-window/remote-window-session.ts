import { computed, signal } from '@angular/core';

import type {
  GatewayConnection,
  GatewayConnections,
  GatewayFrame,
  GatewayLoss
} from '../../services/gateway-connections';
import type { RemoteTarget } from '../../services/remote-targets';
import { type ScreenPhase, ScreenViewer, type ScreenViewerEvents } from './remote-window-viewer';

export type RemoteWindowStatus =
  GatewayLoss | 'idle' | 'connecting' | 'connected' | 'unsupported' | 'targetDenied' | 'busy' | 'shutdown';

/** 被控端公布的状态：是否已由本人开启；没开启时带关闭的原因。 */
export type ScreenShareState =
  { readonly enabled: true; readonly expiresAt: number } | { readonly enabled: false; readonly reason: string };

export interface RemoteWindowRow {
  readonly id: number;
  readonly app: string;
  readonly bundleId?: string;
  readonly title: string;
  readonly width: number;
  readonly height: number;
}

export interface RemoteWindowView {
  readonly window: RemoteWindowRow;
  readonly phase: ScreenPhase;
  readonly reason?: string;
}

type OpenViewer = (address: string, token: string, events: ScreenViewerEvents) => { close(): void };

const REQUEST_TIMEOUT_MS = 10_000;
/** 没开启时的原因，与界面文案 `apps.remoteWindow.share.*` 一一对应。 */
const CLOSED_REASONS = ['off', 'stopped', 'expired', 'permission', 'shutdown'];
/** 列表、打开与画面结束的原因，与界面文案 `apps.remoteWindow.reason.*` 一一对应。 */
const REASONS = [
  'closed',
  'decode',
  'disconnected',
  'expired',
  'off',
  'pairing_expired',
  'permission',
  'quit',
  'refused',
  'replaced',
  'revoked',
  'shutdown',
  'stopped',
  'timeout',
  'unavailable'
];
/** 不认识的原因算协议错误，界面不显示原始代码。 */
const reasonOf = (value: unknown): string => (typeof value === 'string' && REASONS.includes(value) ? value : 'failed');

function readShare(frame: GatewayFrame): ScreenShareState | null {
  const { enabled, expiresAt, reason } = frame;
  if (enabled === true && typeof expiresAt === 'number') return { enabled, expiresAt };
  if (enabled === false && typeof reason === 'string' && CLOSED_REASONS.includes(reason)) return { enabled, reason };
  return null;
}

function isRow(value: unknown): value is RemoteWindowRow {
  if (!value || typeof value !== 'object') return false;
  const { id, app, bundleId, title, width, height } = value as Partial<RemoteWindowRow>;
  return (
    [id, width, height].every(Number.isSafeInteger) &&
    typeof app === 'string' &&
    (bundleId === undefined || typeof bundleId === 'string') &&
    typeof title === 'string'
  );
}

/**
 * 「远程窗口」与一个网关的会话（ADESK-US-220，D-36）：只看状态、列窗口、用一次性票据打开画面。
 * 开启、选应用和关闭只能在被控端的 Mica 里做，这里没有对应的请求。窗口标题只留在内存里。
 */
export class RemoteWindowSession {
  private connection?: GatewayConnection;
  private readonly pending = new Map<string, PromiseWithResolvers<GatewayFrame>>();
  private viewer?: { close(): void };
  readonly target = signal<RemoteTarget | null>(null);
  readonly status = signal<RemoteWindowStatus>('idle');
  readonly share = signal<ScreenShareState | null>(null);
  readonly windows = signal<readonly RemoteWindowRow[]>([]);
  readonly listing = signal(false);
  readonly listError = signal<string | null>(null);
  readonly view = signal<RemoteWindowView | null>(null);
  readonly connected = computed(() => this.status() === 'connected');

  constructor(
    private readonly gateways: Pick<GatewayConnections, 'join' | 'isPaired'>,
    private readonly openViewer: OpenViewer = (address, token, events) => new ScreenViewer(address, token, events),
    private readonly timeoutMs = REQUEST_TIMEOUT_MS
  ) {}

  async connect(target: RemoteTarget | undefined, code: string): Promise<void> {
    this.close();
    this.target.set(null);
    if (!target?.capabilities.includes('screen')) return this.status.set('targetDenied');
    this.target.set(target);
    this.status.set('connecting');
    const connection = this.gateways.join(target.address, code, 'screen', {
      receive: frame => this.receive(frame),
      lost: reason => this.lost(reason)
    });
    if (!connection) return this.stop(this.gateways.isPaired(target.address) || code ? 'busy' : 'rejected');
    this.connection = connection;
    await connection.opened;
  }

  reconnect(): void {
    if (this.status() !== 'disconnected' || !this.connection) return;
    this.status.set('connecting');
    if (!this.connection.reconnect() && this.status() === 'connecting') this.status.set('disconnected');
  }

  /** 断开这次连接，回到选择目标与输入配对码。 */
  resetPairing(): void {
    this.stop('idle');
    this.target.set(null);
  }

  close(): void {
    this.closeViewer();
    this.view.set(null);
    this.connection?.close();
    this.connection = undefined;
    this.forget();
  }

  /** 重新取窗口列表；失败时保留连接，只显示原因。 */
  async refresh(): Promise<void> {
    const share = this.share();
    if (!share?.enabled) return;
    this.listing.set(true);
    const answer = await this.request('screen_windows', {});
    if (this.share() !== share) return;
    this.listing.set(false);
    const rows = answer['windows'];
    const listed = answer.kind === 'screen_windows' && Array.isArray(rows);
    this.listError.set(listed ? null : reasonOf(answer['error']));
    this.windows.set(listed ? rows.filter(isRow) : []);
  }

  /** 打开一个窗口的画面：先换一次性票据，被控端核对通过才接画面。同一时间只有一个。 */
  async open(window: RemoteWindowRow, draw: ScreenViewerEvents['draw']): Promise<void> {
    const target = this.target();
    if (!target) return;
    this.closeViewer();
    const opening: RemoteWindowView = { window, phase: 'opening' };
    this.view.set(opening);
    const answer = await this.request('screen_open', { window: window.id, bundleId: window.bundleId });
    if (this.view() !== opening) return;
    const token = answer['token'];
    if (answer.kind !== 'screen_ticket' || typeof token !== 'string')
      return this.view.set({ window, phase: 'ended', reason: reasonOf(answer['error']) });
    const viewer = this.openViewer(target.address, token, {
      draw,
      phase: (phase, reason) => {
        if (this.viewer !== viewer) return;
        this.view.set(phase === 'ended' ? { window, phase, reason: reasonOf(reason) } : { window, phase });
      }
    });
    this.viewer = viewer;
  }

  /** 停止查看，回到窗口列表；期间窗口可能已变，重新取一次，取完才算结束。 */
  closeView(): Promise<void> {
    this.closeViewer();
    this.view.set(null);
    return this.refresh();
  }

  private closeViewer(): void {
    const viewer = this.viewer;
    this.viewer = undefined;
    viewer?.close();
  }

  private request(kind: string, payload: object): Promise<GatewayFrame> {
    const requestId = crypto.randomUUID();
    const entry = Promise.withResolvers<GatewayFrame>();
    this.pending.set(requestId, entry);
    const timer = setTimeout(() => this.settle(requestId, 'timeout'), this.timeoutMs);
    if (!this.connection?.send({ kind, requestId, ...payload })) this.settle(requestId, 'disconnected');
    return entry.promise.finally(() => clearTimeout(timer));
  }

  private settle(requestId: string, error: string): void {
    this.pending.get(requestId)?.resolve({ kind: 'screen_error', error });
    this.pending.delete(requestId);
  }

  private receive(frame: GatewayFrame): void {
    if (frame.kind === 'ready') {
      if (frame['screen'] !== true) return this.stop('unsupported');
      this.status.set('connected');
      this.connection?.send({ kind: 'screen_watch' });
      return;
    }
    if (frame.kind === 'screen_state') return this.follow(readShare(frame));
    const requestId = frame['requestId'];
    if (typeof requestId !== 'string') return;
    this.pending.get(requestId)?.resolve(frame);
    this.pending.delete(requestId);
  }

  private follow(share: ScreenShareState | null): void {
    if (!share) return this.stop('failed');
    this.share.set(share);
    this.windows.set([]);
    this.listing.set(false);
    this.listError.set(null);
    void this.refresh();
  }

  private forget(): void {
    for (const requestId of [...this.pending.keys()]) this.settle(requestId, 'disconnected');
    this.share.set(null);
    this.windows.set([]);
    this.listing.set(false);
    this.listError.set(null);
  }

  private stop(status: RemoteWindowStatus): void {
    this.close();
    this.status.set(status);
  }

  /**
   * 断线后连接留着以便重连，画面不留：配对没了，被控端也会断开它。
   * 目标上的服务停止时先说明原因、再作废配对，这里沿用它说的原因。
   */
  private lost(reason: GatewayLoss): void {
    const share = this.share();
    if (reason === 'rejected' && share?.enabled === false && share.reason === 'shutdown') return this.stop('shutdown');
    if (reason !== 'disconnected' || !this.connection) return this.stop(reason);
    this.closeViewer();
    this.view.update(view => view && { ...view, phase: 'ended', reason: view.reason ?? 'disconnected' });
    this.forget();
    this.status.set('disconnected');
  }
}
