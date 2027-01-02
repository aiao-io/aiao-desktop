import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GatewayConnections, type GatewayFrame, type PairingMemory } from './gateway-connections';

class Socket extends EventTarget {
  static readonly OPEN = 1;
  static opened: Socket[] = [];
  readonly readyState = Socket.OPEN;
  readonly bufferedAmount = 0;
  readonly send = vi.fn<(data: string) => void>();
  readonly close = vi.fn();

  constructor(readonly url: string) {
    super();
    Socket.opened.push(this);
  }

  /** 网关接受认证。 */
  ready(capabilities: { screen?: boolean } = {}) {
    this.dispatchEvent(new Event('open'));
    this.frame({ kind: 'ready', ...capabilities });
  }

  frame(frame: GatewayFrame) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }));
  }

  drop(code = 1006, reason = '') {
    this.dispatchEvent(Object.assign(new Event('close'), { code, reason }));
  }

  token() {
    return JSON.parse(this.send.mock.calls[0][0]).token;
  }
}

const origin = 'https://studio.invalid';

function listener() {
  const seen: string[] = [];
  return {
    seen,
    receive: (frame: GatewayFrame) => void seen.push(frame.kind),
    lost: (reason: string) => void seen.push(`lost:${reason}`)
  };
}

describe('同一网关共用一条连接', () => {
  let gateways: GatewayConnections;
  let codes: string[];
  let answer: (code: string) => Response | Promise<Response>;
  let probe: (options: RequestInit) => Promise<Response>;

  beforeEach(() => {
    codes = [];
    Socket.opened = [];
    answer = code => Response.json({ token: `token-${code}` });
    probe = async () => new Response();
    vi.stubGlobal('WebSocket', Socket);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, options: RequestInit & { headers: { Authorization: string } }) => {
        if (url === `${origin}/session`) return probe(options);
        const { headers } = options;
        const code = headers.Authorization.replace('Bearer ', '');
        codes.push(code);
        return answer(code);
      })
    );
    gateways = new GatewayConnections();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const settle = () => new Promise(resolve => setTimeout(resolve));

  /** 终端先配对并连上，再断线：Mica 重启后就是这个样子。 */
  async function dropped() {
    const terminal = listener();
    const connection = gateways.join(origin, 'one', 'terminal', terminal)!;
    await connection.opened;
    Socket.opened[0].ready();
    Socket.opened[0].drop();
    expect(terminal.seen).toEqual(['ready', 'lost:disconnected']);
    terminal.seen.length = 0;
    return { terminal, connection };
  }

  it('断线后另一个应用输入新配对码，用新码重新配对，原来的应用也恢复', async () => {
    const { terminal, connection } = await dropped();
    const screen = listener();
    const joined = gateways.join(origin, 'two', 'screen', screen);
    expect(joined).toBeDefined();
    await joined!.opened;
    expect(codes).toEqual(['one', 'two']);
    const socket = Socket.opened.at(-1)!;
    socket.ready();
    expect(socket.token()).toBe('token-two');
    expect([screen.seen, terminal.seen]).toEqual([['ready'], ['ready']]);
    expect(gateways.isPaired(origin)).toBe(true);

    /* 原来的应用这时才按「重连」：连接已经好了，直接给它就绪，不再说连不上。 */
    terminal.seen.length = 0;
    expect(connection.reconnect()).toBe(true);
    await settle();
    expect(terminal.seen).toEqual(['ready']);
    expect(Socket.opened).toHaveLength(2);
  });

  it('新配对码是错的，只告诉输入它的应用；原来的应用仍能用旧凭据重连', async () => {
    const { terminal, connection } = await dropped();
    answer = () => new Response(null, { status: 401 });
    const screen = listener();
    await gateways.join(origin, 'wrong', 'screen', screen)!.opened;
    expect(screen.seen).toEqual(['lost:rejected']);
    expect(terminal.seen).toEqual([]);
    expect(connection.reconnect()).toBe(true);
    Socket.opened.at(-1)!.ready();
    expect(Socket.opened.at(-1)!.token()).toBe('token-one');
    expect(terminal.seen).toEqual(['ready']);
  });

  it('试新码期间关掉应用，失败不再通知它', async () => {
    await dropped();
    const response = Promise.withResolvers<Response>();
    answer = () => response.promise;
    const screen = listener();
    const joined = gateways.join(origin, 'wrong', 'screen', screen)!;
    joined.close();
    response.resolve(new Response(null, { status: 401 }));
    await joined.opened;
    expect(screen.seen).toEqual([]);
  });

  it('另一个应用正在连接时，加入并等同一次结果，不说成被占用', async () => {
    const terminal = listener();
    const first = gateways.join(origin, 'one', 'terminal', terminal)!;
    const screen = listener();
    const second = gateways.join(origin, 'one', 'screen', screen);
    expect(second).toBeDefined();
    await Promise.all([first.opened, second!.opened]);
    Socket.opened[0].ready();
    expect(codes).toEqual(['one']);
    expect([terminal.seen, screen.seen]).toEqual([['ready'], ['ready']]);
  });

  it('连不上时，本人拒绝过本地网络授权的说明是浏览器拦下的；应用仍只当作连不上', async () => {
    const attempt = async (state: string) => {
      vi.stubGlobal('navigator', { permissions: { query: async () => ({ state }) } });
      answer = () => Promise.reject(new TypeError('Failed to fetch'));
      const terminal = listener();
      const connection = gateways.join(origin, 'one', 'terminal', terminal)!;
      await settle();
      expect(terminal.seen).toEqual(['lost:unreachable']);
      const [{ state: shown }] = gateways.status();
      connection.close();
      return shown;
    };
    expect(await attempt('denied')).toBe('blocked');
    expect(await attempt('prompt')).toBe('unreachable');
  });

  it('断线后没有配对码时不能加入；同一种通道同一时间只有一个', async () => {
    await dropped();
    expect(gateways.join(origin, '', 'screen', listener())).toBeUndefined();
    expect(gateways.join(origin, 'two', 'terminal', listener())).toBeUndefined();
    expect(codes).toEqual(['one']);
  });

  it('要验证配对码的连接不沿用已就绪的连接；断线后用这个码重新配对，算验证过', async () => {
    const terminal = listener();
    await gateways.join(origin, 'one', 'terminal', terminal)!.opened;
    expect(gateways.join(origin, 'two', 'coding', listener(), false)).toBeUndefined();
    Socket.opened[0].ready();
    expect(gateways.join(origin, 'two', 'coding', listener(), false)).toBeUndefined();
    const same = gateways.join(origin, 'one', 'coding', listener(), false);
    expect(same).toBeDefined();
    same!.close();
    Socket.opened[0].drop();
    const coding = listener();
    await gateways.join(origin, 'two', 'coding', coding, false)!.opened;
    Socket.opened.at(-1)!.ready();
    expect(codes).toEqual(['one', 'two']);
    expect(coding.seen).toEqual(['ready']);
  });

  it('共享连接用会话凭据探测延迟，顶栏断开后停止探测和重连', async () => {
    vi.useFakeTimers();
    const session = vi
      .fn<(options: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(new Response())
      .mockRejectedValueOnce(new TypeError('offline'));
    probe = session;
    const terminal = listener();
    const connection = gateways.join(origin, 'one', 'terminal', terminal)!;
    expect(gateways.connectDesktop(origin, '')).toBe(true);
    expect(gateways.status()).toEqual([
      { address: origin, state: 'connecting', latency: undefined, apps: [], screen: null }
    ]);
    await connection.opened;
    expect(session).not.toHaveBeenCalled();
    Socket.opened[0].ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(gateways.status()[0]).toMatchObject({ state: 'connected', latency: expect.any(Number) });
    expect(session).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ headers: { Authorization: 'Bearer token-one' } })
    );

    await vi.advanceTimersByTimeAsync(8_000);
    expect(gateways.status()[0]).toMatchObject({ state: 'connected', latency: null });
    gateways.disconnectDesktop(origin);
    expect(terminal.seen).toEqual(['ready', 'lost:disconnected']);
    expect(gateways.status()[0]).toMatchObject({ state: 'disconnected', latency: undefined });
    expect(connection.reconnect()).toBe(false);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(session).toHaveBeenCalledTimes(2);
    expect(codes).toEqual(['one']);
    connection.close();
    expect(gateways.status()).toEqual([]);
  });

  it('连续几次没有回音就当作断了，之后用旧凭据接回；偶尔一次不算，又通了就发点东西，看连接还在不在', async () => {
    vi.useFakeTimers();
    /* 假时钟管不到浏览器自己的时限。 */
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
      const limit = new AbortController();
      setTimeout(() => limit.abort(), ms);
      return limit.signal;
    });
    let online = true;
    probe = async ({ signal }) =>
      online ?
        new Response()
      : new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason)));
    const terminal = listener();
    const connection = gateways.join(origin, 'one', 'terminal', terminal)!;
    await connection.opened;
    const [socket] = Socket.opened;
    socket.ready({ screen: true });
    const watches = () => socket.send.mock.calls.filter(([data]) => data.includes('screen_watch')).length;
    await vi.advanceTimersByTimeAsync(0);
    expect(watches()).toBe(1);

    online = false;
    await vi.advanceTimersByTimeAsync(8000 + 3000);
    expect(gateways.status()[0]).toMatchObject({ state: 'connected', latency: null });
    online = true;
    await vi.advanceTimersByTimeAsync(2000);
    expect(gateways.status()[0]).toMatchObject({ state: 'connected', latency: expect.any(Number) });
    expect(watches()).toBe(2);

    online = false;
    await vi.advanceTimersByTimeAsync(8000 + 3000 + 2000 + 8000 + 2000 + 7999);
    expect(terminal.seen).toEqual(['ready']);
    await vi.advanceTimersByTimeAsync(1);
    expect(terminal.seen).toEqual(['ready', 'lost:disconnected']);
    expect([gateways.status()[0].state, socket.close.mock.calls.length]).toEqual(['disconnected', 1]);
    expect(connection.reconnect()).toBe(true);
    Socket.opened[1].ready();
    expect(Socket.opened[1].token()).toBe('token-one');
    expect(terminal.seen).toEqual(['ready', 'lost:disconnected', 'ready']);
    expect(codes).toEqual(['one']);
    connection.close();
  });

  it('顶栏显示授权应用、复用缓存图标，撤回授权后忽略迟到的目录', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
    const app = { id: 'com.example.editor', name: 'Editor' };
    const icon = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADElEQVR42mNg+A8AAwIB/3sTTosAAAAASUVORK5CYII=';
    const catalog = [{ ...app, icon: `data:image/png;base64,${icon}` }];

    expect(gateways.connectDesktop(origin, 'one')).toBe(true);
    await vi.waitFor(() => expect(Socket.opened).toHaveLength(1));
    const socket = Socket.opened[0];
    socket.ready({ screen: true });
    expect(socket.send).toHaveBeenLastCalledWith(JSON.stringify({ kind: 'screen_watch' }));
    socket.frame({ kind: 'screen_state', enabled: true });
    const first: GatewayFrame = JSON.parse(socket.send.mock.lastCall![0]);
    expect(first).toEqual({ kind: 'screen_catalog', requestId: expect.any(String) });
    socket.frame({ ...first, apps: [null, { id: '' }, { ...app, icon }] });
    expect(gateways.status()[0].apps).toEqual(catalog);
    expect(storage.get(`gateway-app-icon:${origin}:${app.id}`)).toBe(icon);

    socket.frame({ kind: 'screen_state', enabled: true });
    const second: GatewayFrame = JSON.parse(socket.send.mock.lastCall![0]);
    expect(second['requestId']).not.toBe(first['requestId']);
    socket.frame({ ...second, apps: [app] });
    expect(gateways.status()[0].apps).toEqual(catalog);

    socket.frame({ kind: 'screen_state', enabled: false });
    socket.frame({ ...second, apps: [app] });
    expect(gateways.status()[0].apps).toEqual([]);
    gateways.disconnectDesktop(origin);
  });

  it('远程窗口的状态和大图标跟着连接走：旧版 Mica 带到期时间，新版没有时限；小图标先用着，大的逐个取；旧版 Mica 不认识就不再要', async () => {
    const [small, large] = ['iVBORw0KGgoSMALL=', 'iVBORw0KGgoLARGE='];
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
    gateways.connectDesktop(origin, 'one');
    await vi.waitFor(() => expect(Socket.opened).toHaveLength(1));
    const socket = Socket.opened[0];
    socket.ready({ screen: true });
    const last = (): GatewayFrame => JSON.parse(socket.send.mock.lastCall![0]);
    const icons = () => gateways.status()[0].apps.map(app => app.icon?.replace('data:image/png;base64,', ''));
    const state = { kind: 'screen_state', enabled: true, mode: 'control', expiresAt: 5000 };
    const apps = ['a', 'b'].map(id => ({ id, name: id, icon: small }));
    socket.frame(state);
    expect(gateways.status()[0].screen).toEqual({ enabled: true, control: true, expiresAt: 5000 });
    socket.frame({ ...state, expiresAt: undefined });
    expect(gateways.status()[0].screen).toEqual({ enabled: true, control: true });
    socket.frame({ ...last(), apps });
    expect(last()).toEqual({ kind: 'screen_icon', requestId: expect.any(String), bundleId: 'a' });
    expect(icons()).toEqual([small, small]);
    socket.frame({ ...last(), icon: large });
    expect(icons()).toEqual([large, small]);
    expect(last()).toMatchObject({ kind: 'screen_icon', bundleId: 'b' });
    socket.frame({ kind: 'screen_error', requestId: last()['requestId'], error: 'invalid' });
    const sent = socket.send.mock.calls.length;
    expect(icons()).toEqual([large, small]);
    expect(socket.send).toHaveBeenCalledTimes(sent);
    socket.frame({ kind: 'screen_state', enabled: false, reason: 'stopped' });
    expect(gateways.status()[0].screen).toEqual({ enabled: false, reason: 'stopped' });
    socket.drop();
    expect(gateways.status()[0].screen).toBeNull();
    gateways.disconnectDesktop(origin);

    gateways.connectDesktop(origin, 'one');
    await vi.waitFor(() => expect(Socket.opened).toHaveLength(2));
    Socket.opened[1].ready();
    expect(gateways.status()[0].screen).toBe('unsupported');
    gateways.disconnectDesktop(origin);
  });

  describe('记住的配对码', () => {
    let codesKept: Map<string, string>;
    let detach: () => void;
    const memory = (): PairingMemory => ({
      recall: address => codesKept.get(address),
      remember: (address, code) => void codesKept.set(address, code),
      forget: (address, code) => {
        if (codesKept.get(address) === code) codesKept.delete(address);
      }
    });
    beforeEach(() => {
      codesKept = new Map();
      detach = gateways.attachMemory(memory());
    });
    const opened = (count: number) => vi.waitFor(() => expect(Socket.opened).toHaveLength(count));

    it('网关说可以重复使用才记；之后不带码也能连，网关不认了就忘掉', async () => {
      await gateways.join(origin, 'once', 'terminal', listener())!.opened;
      expect(codesKept.size).toBe(0);
      gateways = new GatewayConnections();
      gateways.attachMemory(memory());
      expect(gateways.connectDesktop(origin)).toBe(false);

      answer = code => Response.json({ token: `token-${code}`, reusable: true });
      expect(gateways.connectDesktop(origin, 'fixed')).toBe(true);
      await opened(2);
      expect(codesKept.get(origin)).toBe('fixed');
      gateways.disconnectDesktop(origin);
      const screen = listener();
      await gateways.join(origin, '', 'screen', screen)!.opened;
      Socket.opened.at(-1)!.ready();
      expect(codes).toEqual(['once', 'fixed', 'fixed']);
      expect(screen.seen).toEqual(['ready']);

      Socket.opened.at(-1)!.drop(1008, 'revoked');
      expect(screen.seen).toEqual(['ready', 'lost:rejected']);
      answer = () => new Response(null, { status: 401 });
      gateways.connectDesktop(origin);
      await vi.waitFor(() => expect(codesKept.size).toBe(0));
      expect(gateways.status()[0].state).toBe('rejected');
    });

    it('重连先用旧凭据，网关不认它就当场用记住的码重新配对，应用只看到恢复', async () => {
      answer = code => Response.json({ token: `token-${codes.length}-${code}`, reusable: true });
      gateways.connectDesktop(origin, 'fixed');
      const terminal = listener();
      gateways.join(origin, '', 'terminal', terminal);
      await opened(1);
      Socket.opened[0].ready();
      Socket.opened[0].drop();
      expect(gateways.connectDesktop(origin)).toBe(true);
      await opened(2);
      Socket.opened[1].dispatchEvent(new Event('open'));
      expect(Socket.opened[1].token()).toBe('token-1-fixed');
      Socket.opened[1].drop(1008);
      await opened(3);
      Socket.opened[2].ready();
      expect(Socket.opened[2].token()).toBe('token-2-fixed');
      expect(terminal.seen).toEqual(['ready', 'lost:disconnected', 'ready']);
    });

    it('应用自己配对的连接断了，桌面来接时也先用旧凭据，不顶替还在等着的终端', async () => {
      answer = code => Response.json({ token: `token-${code}`, reusable: true });
      const terminal = listener();
      await gateways.join(origin, 'fixed', 'terminal', terminal)!.opened;
      Socket.opened[0].ready();
      Socket.opened[0].drop();
      expect(gateways.connectDesktop(origin)).toBe(true);
      Socket.opened[1].ready();
      expect(Socket.opened[1].token()).toBe('token-fixed');
      expect(codes).toEqual(['fixed']);
      expect(terminal.seen).toEqual(['ready', 'lost:disconnected', 'ready']);
    });

    it('断着的时候被另一个桌面接手，回来时不用记住的码抢回去', async () => {
      answer = code => Response.json({ token: `token-${code}`, reusable: true });
      gateways.connectDesktop(origin, 'fixed');
      await opened(1);
      Socket.opened[0].ready();
      Socket.opened[0].drop();
      gateways.connectDesktop(origin);
      Socket.opened[1].drop(1008, 'replaced');
      await settle();
      expect(gateways.status()[0].state).toBe('replaced');
      expect(codes).toEqual(['fixed']);
      /* 本人点了「在这里继续」。 */
      expect(gateways.connectDesktop(origin)).toBe(true);
      await opened(3);
      expect(codes).toEqual(['fixed', 'fixed']);
    });

    it('桌面自己在后台重试失败，不打扰等着重连的应用', async () => {
      answer = code => Response.json({ token: `token-${code}`, reusable: true });
      gateways.connectDesktop(origin, 'fixed');
      const terminal = listener();
      gateways.join(origin, '', 'terminal', terminal);
      await opened(1);
      Socket.opened[0].ready();
      Socket.opened[0].drop();
      gateways.connectDesktop(origin);
      await opened(2);
      Socket.opened[1].drop();
      expect(gateways.status()[0].state).toBe('unreachable');
      expect(terminal.seen).toEqual(['ready', 'lost:disconnected']);
    });

    it('另一个桌面接手后说明是被接手，凭据作废；摘下记忆后不再用它', async () => {
      answer = code => Response.json({ token: `token-${code}`, reusable: true });
      gateways.connectDesktop(origin, 'fixed');
      await opened(1);
      Socket.opened[0].ready();
      Socket.opened[0].drop(1008, 'replaced');
      expect(gateways.status()[0].state).toBe('replaced');
      expect(gateways.connectDesktop(origin)).toBe(true);
      await opened(2);
      Socket.opened[1].drop();
      gateways.disconnectDesktop(origin);
      detach();
      expect(gateways.connectDesktop(origin)).toBe(false);
    });
  });
});
