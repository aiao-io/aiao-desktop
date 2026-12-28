import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GatewayConnections, type GatewayFrame } from './gateway-connections';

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

  drop(code = 1006) {
    this.dispatchEvent(Object.assign(new Event('close'), { code }));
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
    expect(gateways.status()).toEqual([{ address: origin, state: 'connecting', latency: undefined, apps: [] }]);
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
});
