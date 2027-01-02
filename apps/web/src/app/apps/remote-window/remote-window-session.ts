import { computed, signal } from '@angular/core';

import type {
  GatewayConnection,
  GatewayConnections,
  GatewayFrame,
  GatewayLoss
} from '../../services/gateway-connections';
import { type ScreenShareState, readShare } from '../../services/gateway-screen';
import type { RemoteTarget } from '../../services/remote-targets';
import type { ScreenInput } from './remote-window-input';
import type { Box, ScreenArrangement, ScreenShape } from './remote-window-shape';
import { type ScreenPhase, ScreenViewer, type ScreenViewerEvents } from './remote-window-viewer';

export type RemoteWindowStatus =
  GatewayLoss | 'idle' | 'connecting' | 'connected' | 'unsupported' | 'targetDenied' | 'busy' | 'shutdown';

export interface RemoteWindowRow {
  readonly id: number;
  readonly app: string;
  readonly bundleId?: string;
  readonly title: string;
  readonly width: number;
  readonly height: number;
  /** 现在在不在屏幕上；旧版 Mica 不说。 */
  readonly shown?: boolean;
}

export interface RemoteWindowView {
  readonly window: RemoteWindowRow;
  readonly phase: ScreenPhase;
  readonly reason?: string;
}

type Viewer = Pick<ScreenViewer, 'close' | 'frame' | 'input' | 'arrange'>;
export type RemoteWindowEvents = Pick<ScreenViewerEvents, 'draw' | 'opened'>;
type OpenViewer = (address: string, token: string, events: ScreenViewerEvents) => Viewer;

const REQUEST_TIMEOUT_MS = 10_000;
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
/** 输入被挡下的原因，与界面文案 `apps.remoteWindow.blocked.*` 一一对应。 */
const BLOCKED = ['accessibility', 'hidden'];
/** 不认识的原因算协议错误，界面不显示原始代码。 */
const reasonOf = (value: unknown): string => (typeof value === 'string' && REASONS.includes(value) ? value : 'failed');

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
 * 「远程窗口」与一个网关的会话（ADESK-US-220，D-36）：看状态、列窗口、用一次性票据打开画面，可操作时转发输入。
 * 开启、选应用和关闭只能在被控端的 Mica 里做，这里没有对应的请求。窗口标题只留在内存里。
 */
export class RemoteWindowSession {
  private connection?: GatewayConnection;
  private readonly pending = new Map<string, PromiseWithResolvers<GatewayFrame>>();
  private viewer?: Viewer;
  /** 这条连接连上过：之后断了就等着接回，连不上也不收掉。 */
  private joined = false;
  readonly target = signal<RemoteTarget | null>(null);
  readonly status = signal<RemoteWindowStatus>('idle');
  readonly share = signal<ScreenShareState | null>(null);
  readonly windows = signal<readonly RemoteWindowRow[]>([]);
  readonly listing = signal(false);
  readonly listError = signal<string | null>(null);
  readonly view = signal<RemoteWindowView | null>(null);
  /** 正在看的窗口能不能操作，以及输入现在为什么被挡下。 */
  readonly control = signal(false);
  readonly blocked = signal<string | null>(null);
  /** 正在看的窗口现在的样子和输入光标；旧版 Mica 不报告，一直是空。 */
  readonly shape = signal<ScreenShape | null>(null);
  readonly caret = signal<Box | null>(null);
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
    this.joined = false;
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

  /** 请被控端启动这个应用，或让它重新露出窗口；成功返回 null，不行就返回原因。只有「可操作」时才行。 */
  async launch(bundleId: string): Promise<string | null> {
    const answer = await this.request('screen_launch', { bundleId });
    if (answer.kind === 'screen_launched') return null;
    const error = answer['error'];
    // 旧版 Mica 不认识这个请求。
    if (error === 'invalid') return 'outdated';
    return error === 'refused' ? 'notShared' : reasonOf(error);
  }

  /** 打开一个窗口的画面：先换一次性票据，被控端核对通过才接画面。一个会话同一时间只看一个。 */
  async open(window: RemoteWindowRow, events: RemoteWindowEvents): Promise<void> {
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
      ...events,
      phase: (phase, reason) => {
        if (this.viewer !== viewer) return;
        this.view.set(phase === 'ended' ? { window, phase, reason: reasonOf(reason) } : { window, phase });
        if (phase === 'ended') this.quiet();
      },
      control: allowed => this.control.set(allowed),
      blocked: reason => this.blocked.set(reason === null || BLOCKED.includes(reason) ? reason : 'failed'),
      shape: shape => this.shape.set(shape),
      caret: caret => this.caret.set(caret)
    });
    this.viewer = viewer;
  }

  /** 停止查看，回到窗口列表；期间窗口可能已变，重新取一次，取完才算结束。 */
  closeView(): Promise<void> {
    this.closeViewer();
    this.view.set(null);
    return this.refresh();
  }

  /** 画布上现在是第几帧。 */
  frame(): number {
    return this.viewer?.frame() ?? 0;
  }

  send(input: ScreenInput): void {
    this.viewer?.input(input);
  }

  arrange(arrangement: ScreenArrangement): void {
    this.viewer?.arrange(arrangement);
  }

  private closeViewer(): void {
    const viewer = this.viewer;
    this.viewer = undefined;
    this.quiet();
    viewer?.close();
  }

  private quiet(): void {
    this.control.set(false);
    this.blocked.set(null);
    this.shape.set(null);
    this.caret.set(null);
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
      this.joined = true;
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
    // 同一条连接上开了另一个远程窗口，状态会原样再来一遍。
    if (JSON.stringify(share) === JSON.stringify(this.share())) return;
    // 断线或关闭之后又可以看了：之前因此结束的画面不再留着说明，让界面重新打开。
    if (share.enabled && !this.share()?.enabled && this.view()?.phase === 'ended') this.view.set(null);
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
    const waiting = reason === 'disconnected' || (reason === 'unreachable' && this.joined);
    if (!waiting || !this.connection) return this.stop(reason);
    this.closeViewer();
    this.view.update(view => view && { ...view, phase: 'ended', reason: view.reason ?? 'disconnected' });
    this.forget();
    this.status.set('disconnected');
  }
}
