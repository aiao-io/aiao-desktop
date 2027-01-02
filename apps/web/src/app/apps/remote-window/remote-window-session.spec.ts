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
const hooks = () => ({ draw: vi.fn(), opened: vi.fn() });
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
    headers: () => undefined,
    close: vi.fn()
  };
  const gateways = {
    join: vi.fn((_address: string, _code: string, _channel: string, next: typeof listener) => {
      listener = next;
      return connection as typeof connection | undefined;
    }),
    isPaired: vi.fn(() => false)
  };
  const viewers: {
    token: string;
    events: ScreenViewerEvents;
    close: ReturnType<typeof vi.fn>;
    input: ReturnType<typeof vi.fn>;
    arrange: ReturnType<typeof vi.fn>;
    frame(): number;
  }[] = [];
  const session = new RemoteWindowSession(gateways, (_address, token, events) => {
    const viewer = { token, events, close: vi.fn(), input: vi.fn(), arrange: vi.fn(), frame: () => 7 };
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
      listener.receive({ kind: 'screen_state', enabled: true, mode: 'view' });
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
    const opening = use.session.open(row, hooks());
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

  it('能不能操作以被控端为准；输入交给当前画面，结束或停止后不再可操作', async () => {
    await use.share();
    expect(use.session.share()).toMatchObject({ enabled: true, control: false });
    use.receive({ kind: 'screen_state', enabled: true, mode: 'control', expiresAt: 5000 });
    expect(use.session.share()).toMatchObject({ enabled: true, control: true });
    expect(use.session.frame()).toBe(0);
    use.session.send({ type: 'release' });
    const opening = use.session.open(row, hooks());
    use.answer({ kind: 'screen_ticket', token: 'once' });
    await opening;
    expect(use.session.control()).toBe(false);
    const [viewer] = use.viewers;
    viewer.events.control(true);
    expect(use.session.control()).toBe(true);
    expect(use.session.frame()).toBe(7);
    use.session.send({ type: 'text', text: '你好' });
    expect(viewer.input).toHaveBeenCalledExactlyOnceWith({ type: 'text', text: '你好' });
    viewer.events.blocked('accessibility');
    expect(use.session.blocked()).toBe('accessibility');
    viewer.events.blocked('<b>raw</b>');
    expect(use.session.blocked()).toBe('failed');
    viewer.events.blocked(null);
    expect(use.session.blocked()).toBeNull();
    viewer.events.phase('ended', 'stopped');
    expect(use.session.control()).toBe(false);
    viewer.events.control(true);
    void use.session.closeView();
    expect(use.session.control()).toBe(false);
  });

  it('窗口的样子和输入光标跟着当前画面，结束后清空；对窗口的操作交给当前画面', async () => {
    await use.share();
    const events = hooks();
    const opening = use.session.open(row, events);
    use.answer({ kind: 'screen_ticket', token: 'once' });
    await opening;
    const [viewer] = use.viewers;
    const shape = { width: 600, height: 400, buttons: [], resizable: true, minimizable: true, radius: 16 };
    viewer.events.shape(shape);
    viewer.events.caret([10, 20, 1, 16]);
    expect([use.session.shape(), use.session.caret()]).toEqual([shape, [10, 20, 1, 16]]);
    const opened = { window: 12, x: 1, y: 2, width: 300, height: 200 };
    viewer.events.opened(opened);
    expect(events.opened).toHaveBeenCalledExactlyOnceWith(opened);
    use.session.arrange({ action: 'minimize' });
    expect(viewer.arrange).toHaveBeenCalledExactlyOnceWith({ action: 'minimize' });
    viewer.events.phase('ended', 'closed');
    expect([use.session.shape(), use.session.caret()]).toEqual([null, null]);
  });

  it('同一条连接上又开了一个远程窗口，原样再来一遍的状态不重取列表', async () => {
    await use.share();
    const before = use.sent.length;
    use.receive({ kind: 'screen_state', enabled: true, mode: 'view' });
    expect(use.sent).toHaveLength(before);
    expect(use.session.windows()).toEqual([row]);
    use.receive({ kind: 'screen_state', enabled: true, mode: 'view', expiresAt: 6000 });
    expect(use.sent.at(-1)!.kind).toBe('screen_windows');
  });

  it('被拒绝的窗口显示原因；等票据时停止，迟到的票据不再接画面', async () => {
    await use.share();
    const refused = use.session.open(row, hooks());
    use.answer({ kind: 'screen_error', error: 'refused' });
    await refused;
    expect(use.session.view()).toEqual({ window: row, phase: 'ended', reason: 'refused' });
    const opening = use.session.open(row, hooks());
    const requestId = use.sent.at(-1)!['requestId'];
    void use.session.closeView();
    use.receive({ kind: 'screen_ticket', token: 'late', requestId });
    await opening;
    expect(use.viewers).toHaveLength(0);
    expect(use.session.view()).toBeNull();
  });

  it('同一时间只有一个画面；打开另一个会先关掉旧的，旧的消息不再影响界面', async () => {
    await use.share();
    const first = use.session.open(row, hooks());
    use.answer({ kind: 'screen_ticket', token: 'a' });
    await first;
    const second = use.session.open({ ...row, id: 12 }, hooks());
    expect(use.viewers[0].close).toHaveBeenCalled();
    use.viewers[0].events.phase('ended', 'replaced');
    expect(use.session.view()?.phase).toBe('opening');
    use.answer({ kind: 'screen_ticket', token: 'b' });
    await second;
    expect(use.viewers).toHaveLength(2);
  });

  it('断线后可重连并重新核对；配对被撤销或关闭应用时收掉连接和画面', async () => {
    await use.share();
    const opening = use.session.open(row, hooks());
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

  it('连上过以后，重试时连不上仍留着连接和窗口的说明；一开始就连不上的直接说明', async () => {
    await use.share();
    const opening = use.session.open(row, hooks());
    use.answer({ kind: 'screen_ticket', token: 'a' });
    await opening;
    use.lost('disconnected');
    use.lost('unreachable');
    expect(use.session.status()).toBe('disconnected');
    expect(use.session.view()).toMatchObject({ window: row, phase: 'ended', reason: 'disconnected' });
    expect(use.connection.close).not.toHaveBeenCalled();
    use.receive({ kind: 'ready', screen: true });
    expect(use.session.status()).toBe('connected');
    await use.session.connect(target, 'code');
    use.lost('unreachable');
    expect([use.session.status(), use.session.view()]).toEqual(['unreachable', null]);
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

  it('断线恢复或重新开启后，因此结束的画面撤下，由界面重新打开；还开着时因别的原因结束的留着说明', async () => {
    await use.share();
    const show = async () => {
      const opening = use.session.open(row, hooks());
      use.answer({ kind: 'screen_ticket', token: 'a' });
      await opening;
    };
    await show();
    use.lost('disconnected');
    expect(use.session.view()).toMatchObject({ phase: 'ended', reason: 'disconnected' });
    use.receive({ kind: 'ready', screen: true });
    use.receive({ kind: 'screen_state', enabled: true, mode: 'view', expiresAt: 5000 });
    expect(use.session.view()).toBeNull();
    await show();
    use.viewers.at(-1)!.events.phase('ended', 'quit');
    use.receive({ kind: 'screen_state', enabled: true, mode: 'view', expiresAt: 9000 });
    expect(use.session.view()).toMatchObject({ reason: 'quit' });
    use.receive({ kind: 'screen_state', enabled: false, reason: 'expired' });
    use.receive({ kind: 'screen_state', enabled: true, mode: 'view', expiresAt: 9000 });
    expect(use.session.view()).toBeNull();
  });

  it('请被控端启动应用：成功没有话说，被拒、旧版 Mica 和连不上各说各的原因', async () => {
    await use.share();
    const launch = async (reply: Record<string, unknown> & { kind: string }) => {
      const launching = use.session.launch('com.tencent.xinWeChat');
      expect(use.sent.at(-1)).toMatchObject({ kind: 'screen_launch', bundleId: 'com.tencent.xinWeChat' });
      use.answer(reply);
      return launching;
    };
    expect(await launch({ kind: 'screen_launched' })).toBeNull();
    expect(await launch({ kind: 'screen_error', error: 'refused' })).toBe('notShared');
    expect(await launch({ kind: 'screen_error', error: 'invalid' })).toBe('outdated');
    expect(await launch({ kind: 'screen_error', error: 'unavailable' })).toBe('unavailable');
    use.connection.send.mockReturnValueOnce(false);
    expect(await use.session.launch('com.tencent.xinWeChat')).toBe('disconnected');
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
