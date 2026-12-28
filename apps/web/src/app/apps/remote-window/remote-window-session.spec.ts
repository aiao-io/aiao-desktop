import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { GatewayFrame, GatewayLoss } from '../../services/gateway-connections';
import type { RemoteTarget } from '../../services/remote-targets';
import { RemoteWindowSession } from './remote-window-session';
import type { ScreenViewerEvents } from './remote-window-viewer';

const target: RemoteTarget = {
  id: 'target-1',
  name: 'Studio Mac',
  system: 'macOS',
  address: 'http://127.0.0.1:4414',
  capabilities: ['screen']
};
const row = { id: 11, app: 'TextEdit', title: 'Notes.txt', width: 600, height: 400 };

function fixture() {
  const sent: GatewayFrame[] = [];
  let listener!: { receive(frame: GatewayFrame): void; lost(reason: GatewayLoss): void };
  const connection = {
    opened: Promise.resolve(),
    send: vi.fn((frame: object) => {
      sent.push(frame as GatewayFrame);
      return true;
    }),
    reconnect: vi.fn(() => true),
    close: vi.fn()
  };
  const gateways = {
    join: vi.fn((_address: string, _code: string, _channel: string, next: typeof listener) => {
      listener = next;
      return connection as typeof connection | undefined;
    }),
    isPaired: vi.fn(() => false)
  };
  const viewers: { token: string; events: ScreenViewerEvents; close: ReturnType<typeof vi.fn> }[] = [];
  const session = new RemoteWindowSession(gateways, (_address, token, events) => {
    const viewer = { token, events, close: vi.fn() };
    viewers.push(viewer);
    return viewer;
  });
  const answer = (frame: Record<string, unknown> & { kind: string }) =>
    listener.receive({ ...frame, requestId: sent.at(-1)!['requestId'] });
  const settle = () => new Promise(resolve => setTimeout(resolve));
  return {
    session,
    sent,
    gateways,
    connection,
    viewers,
    answer,
    settle,
    receive: (frame: GatewayFrame) => listener.receive(frame),
    lost: (reason: GatewayLoss) => listener.lost(reason),
    async share() {
      await session.connect(target, 'code');
      listener.receive({ kind: 'ready', screen: true });
      listener.receive({ kind: 'screen_state', enabled: true, mode: 'view', expiresAt: 5000 });
      answer({ kind: 'screen_windows', windows: [row] });
      await settle();
    }
  };
}

describe('RemoteWindowSession', () => {
  let use: ReturnType<typeof fixture>;
  beforeEach(() => {
    use = fixture();
  });

  it('没登记「远程窗口」能力的目标不连接；网关不支持时说明，不伪装成没有窗口', async () => {
    await use.session.connect({ ...target, capabilities: ['files'] }, 'code');
    expect(use.session.status()).toBe('targetDenied');
    expect(use.gateways.join).not.toHaveBeenCalled();
    await use.session.connect(target, 'code');
    use.receive({ kind: 'ready' });
    expect(use.session.status()).toBe('unsupported');
    expect(use.connection.close).toHaveBeenCalled();
  });

  it('连上后只订阅状态；没开启时不请求列表，被控端开启后自动取列表', async () => {
    await use.session.connect(target, 'code');
    expect(use.gateways.join).toHaveBeenCalledWith(target.address, 'code', 'screen', expect.anything());
    use.receive({ kind: 'ready', screen: true });
    use.receive({ kind: 'screen_state', enabled: false, reason: 'off' });
    expect(use.sent.map(frame => frame.kind)).toEqual(['screen_watch']);
    expect(use.session.share()).toEqual({ enabled: false, reason: 'off' });
    use.receive({ kind: 'screen_state', enabled: true, mode: 'view', expiresAt: 5000 });
    expect(use.sent.at(-1)!.kind).toBe('screen_windows');
    use.answer({ kind: 'screen_windows', windows: [row, { id: 'bad' }, { ...row, id: 12, title: '' }] });
    await use.settle();
    expect(use.session.windows()).toEqual([row, { ...row, id: 12, title: '' }]);
    use.receive({ kind: 'screen_state', enabled: false, reason: 'expired' });
    expect(use.session.windows()).toEqual([]);
  });

  it('打开窗口先换票据再接画面；状态和结束原因跟着画面走，停止后回到列表', async () => {
    await use.share();
    const draw = vi.fn();
    const opening = use.session.open(row, draw);
    expect(use.sent.at(-1)).toMatchObject({ kind: 'screen_open', window: 11 });
    expect(use.session.view()).toEqual({ window: row, phase: 'opening' });
    use.answer({ kind: 'screen_ticket', token: 'once' });
    await opening;
    expect(use.viewers[0].token).toBe('once');
    use.viewers[0].events.phase('live');
    expect(use.session.view()?.phase).toBe('live');
    use.viewers[0].events.phase('ended', 'closed');
    expect(use.session.view()).toEqual({ window: row, phase: 'ended', reason: 'closed' });
    void use.session.closeView();
    expect(use.session.view()).toBeNull();
    expect(use.sent.at(-1)!.kind).toBe('screen_windows');
  });

  it('被拒绝的窗口显示原因；等票据时停止，迟到的票据不再接画面', async () => {
    await use.share();
    const refused = use.session.open(row, vi.fn());
    use.answer({ kind: 'screen_error', error: 'refused' });
    await refused;
    expect(use.session.view()).toEqual({ window: row, phase: 'ended', reason: 'refused' });
    const opening = use.session.open(row, vi.fn());
    const requestId = use.sent.at(-1)!['requestId'];
    void use.session.closeView();
    use.receive({ kind: 'screen_ticket', token: 'late', requestId });
    await opening;
    expect(use.viewers).toHaveLength(0);
    expect(use.session.view()).toBeNull();
  });

  it('同一时间只有一个画面；打开另一个会先关掉旧的，旧的消息不再影响界面', async () => {
    await use.share();
    const first = use.session.open(row, vi.fn());
    use.answer({ kind: 'screen_ticket', token: 'a' });
    await first;
    const second = use.session.open({ ...row, id: 12 }, vi.fn());
    expect(use.viewers[0].close).toHaveBeenCalled();
    use.viewers[0].events.phase('ended', 'replaced');
    expect(use.session.view()?.phase).toBe('opening');
    use.answer({ kind: 'screen_ticket', token: 'b' });
    await second;
    expect(use.viewers).toHaveLength(2);
  });

  it('断线后可重连并重新核对；配对被撤销或关闭应用时收掉连接和画面', async () => {
    await use.share();
    const opening = use.session.open(row, vi.fn());
    use.answer({ kind: 'screen_ticket', token: 'a' });
    await opening;
    use.lost('disconnected');
    expect(use.session.status()).toBe('disconnected');
    expect(use.session.share()).toBeNull();
    use.session.reconnect();
    expect(use.connection.reconnect).toHaveBeenCalled();
    use.receive({ kind: 'ready', screen: true });
    expect(use.session.status()).toBe('connected');
    use.lost('rejected');
    expect(use.session.status()).toBe('rejected');
    use.session.close();
    expect(use.viewers[0].close).toHaveBeenCalled();
  });

  it('目标上的服务停止时说清楚是停止了，不说成配对码被拒', async () => {
    await use.share();
    use.receive({ kind: 'screen_state', enabled: false, reason: 'shutdown' });
    use.lost('rejected');
    expect(use.session.status()).toBe('shutdown');
    expect(use.connection.close).toHaveBeenCalled();
    await use.session.connect(target, 'code');
    use.receive({ kind: 'ready', screen: true });
    expect(use.session.status()).toBe('connected');
    use.lost('rejected');
    expect(use.session.status()).toBe('rejected');
  });

  it('列表请求失败时保留连接并显示原因', async () => {
    await use.session.connect(target, 'code');
    use.receive({ kind: 'ready', screen: true });
    use.receive({ kind: 'screen_state', enabled: true, mode: 'view', expiresAt: 5000 });
    use.answer({ kind: 'screen_error', error: 'unavailable' });
    await use.settle();
    expect(use.session.listError()).toBe('unavailable');
    void use.session.refresh();
    use.answer({ kind: 'screen_windows', windows: [row] });
    await use.settle();
    expect(use.session.listError()).toBeNull();
  });
});
