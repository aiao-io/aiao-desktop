import { afterEach, describe, expect, it, vi } from 'vitest';
import { GatewayConnections } from '../../services/gateway-connections';
import type { RemoteTarget } from '../../services/remote-targets';
import { CodingSession } from '../coding/coding-session';
import { RemoteTerminalSession } from './remote-terminal-session';

class Socket extends EventTarget {
  static readonly OPEN = 1;
  static active: Socket;
  readonly readyState = Socket.OPEN;
  readonly bufferedAmount = 0;
  readonly send = vi.fn<(data: string) => void>();
  readonly close = vi.fn();

  constructor(readonly url: string) {
    super();
    Socket.active = this;
  }

  receive(frame: object) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }));
  }

  disconnect(code: number) {
    this.dispatchEvent(Object.assign(new Event('close'), { code }));
  }

  frames() {
    return this.send.mock.calls.map(([data]) => JSON.parse(data));
  }
}

const target: RemoteTarget = {
  id: 'desk',
  name: 'Build host',
  system: 'Linux',
  address: 'https://build.invalid',
  capabilities: ['terminal']
};
const size = { rows: 25, columns: 82 };
const start = { kind: 'shell_started', sessionId: 'shell' };
const ready = { kind: 'ready', isolatedShell: true };
const output = (sequence: number, data: string) => ({ kind: 'shell_output', sessionId: 'shell', sequence, data });

function fixture() {
  const fetcher = vi.fn(async (url: string) =>
    url === `${target.address}/session` ? new Response() : Response.json({ token: 'memory-token' })
  );
  vi.stubGlobal('fetch', fetcher);
  vi.stubGlobal('WebSocket', Socket);
  const gateways = new GatewayConnections();
  const write = vi.fn<(data: Uint8Array) => void>();
  const terminal = new RemoteTerminalSession(gateways, write);
  const pairingRequests = () => fetcher.mock.calls.filter(([url]) => url === `${target.address}/pair`);
  return { fetcher, gateways, terminal, write, pairingRequests };
}

afterEach(() => vi.unstubAllGlobals());

describe('远程终端', () => {
  it('仅允许已登记的终端目标，拒绝时不发起配对', async () => {
    const { fetcher, terminal } = fixture();
    await terminal.connect({ ...target, capabilities: ['coding'] }, 'code', size);
    expect(terminal.status()).toBe('targetDenied');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('发送当前尺寸和键盘输入，分块发送 UTF-8 粘贴，按序交给 xterm 原始字节', async () => {
    const { pairingRequests, terminal, write } = fixture();
    await terminal.connect(target, 'code', size);
    const socket = Socket.active;
    expect(socket.url).toBe('wss://build.invalid/chat');
    expect(pairingRequests()).toHaveLength(1);
    socket.dispatchEvent(new Event('open'));
    socket.receive(ready);
    terminal.resize({ rows: 31, columns: 95 });
    expect(socket.frames()).toEqual([
      { kind: 'auth', token: 'memory-token' },
      { kind: 'shell_open', ...size }
    ]);
    socket.receive(start);
    expect(terminal.status()).toBe('connected');
    expect(socket.frames().at(-1)).toEqual({ kind: 'shell_resize', sessionId: 'shell', rows: 31, columns: 95 });
    terminal.input('\x03');
    const pasted = 'a'.repeat(1023) + '🎯'.repeat(2200);
    terminal.input(pasted);
    const inputs = socket.frames().filter(frame => frame.kind === 'shell_input');
    expect(inputs[0]).toEqual({ kind: 'shell_input', sessionId: 'shell', data: '\x03' });
    expect(
      inputs
        .slice(1)
        .map(frame => frame.data)
        .join('')
    ).toBe(pasted);
    expect(
      inputs.every(frame => new TextEncoder().encode(frame.data).byteLength <= 4096 && frame.data.isWellFormed())
    ).toBe(true);
    socket.receive(output(1, '5Lk='));
    socket.receive(output(2, 'kA=='));
    socket.receive(output(2, 'kA=='));
    expect(write.mock.calls.map(([bytes]) => [...bytes])).toEqual([[228, 185], [144]]);
    terminal.close();
    expect(socket.frames().at(-1)).toEqual({ kind: 'shell_close', sessionId: 'shell' });
    expect(socket.close).toHaveBeenCalledTimes(1);
  });

  it('断线后用同一内存凭据续接，只追赶输出且绝不补发断线输入', async () => {
    const { pairingRequests, terminal, write } = fixture();
    await terminal.connect(target, 'code', size);
    const first = Socket.active;
    first.receive(ready);
    first.receive(start);
    first.receive(output(1, 'QQ=='));
    first.disconnect(1006);
    expect(terminal.status()).toBe('disconnected');
    terminal.input('stale input');
    terminal.resize({ rows: 31, columns: 97 });
    terminal.reconnect();
    const second = Socket.active;
    expect(second).not.toBe(first);
    second.dispatchEvent(new Event('open'));
    second.receive(ready);
    expect(second.frames()).toEqual([
      { kind: 'auth', token: 'memory-token' },
      { kind: 'shell_resume', sessionId: 'shell', sequence: 1 }
    ]);
    second.receive({ kind: 'shell_resumed', sessionId: 'shell' });
    second.receive(output(2, 'Qg=='));
    expect(terminal.status()).toBe('connected');
    expect(second.frames().at(-1)).toEqual({ kind: 'shell_resize', sessionId: 'shell', rows: 31, columns: 97 });
    expect(write.mock.calls.map(([bytes]) => [...bytes])).toEqual([[65], [66]]);
    expect(pairingRequests()).toHaveLength(1);
    second.disconnect(1006);
    terminal.reconnect();
    Socket.active.disconnect(1008);
    expect(terminal.status()).toBe('newPairing');
    expect(Socket.active.frames()).toHaveLength(0);
    terminal.close();
  });

  it('连接自己恢复时终端也自己接上；断得太久，那边已经结束，说明要重新打开，不说成配对码不对', async () => {
    const { gateways, terminal } = fixture();
    await terminal.connect(target, 'code', size);
    const dropped = Socket.active;
    dropped.receive(ready);
    dropped.receive(start);
    dropped.disconnect(1006);
    expect(terminal.status()).toBe('disconnected');
    /* 别的应用或桌面把连接恢复了。 */
    gateways.join(target.address, 'code', 'folders', { receive: () => undefined, lost: () => undefined });
    await vi.waitFor(() => expect(Socket.active).not.toBe(dropped));
    const restored = Socket.active;
    restored.receive(ready);
    expect(terminal.status()).toBe('reconnecting');
    expect(restored.frames().at(-1)).toEqual({ kind: 'shell_resume', sessionId: 'shell', sequence: 0 });
    restored.receive({ kind: 'shell_error', reason: 'unknown_shell', sessionId: 'shell' });
    expect(terminal.status()).toBe('expired');
  });

  it('缺失输出时显示会话不可恢复，不把不完整记录交给 xterm', async () => {
    const { terminal, write } = fixture();
    await terminal.connect(target, 'code', size);
    const socket = Socket.active;
    socket.receive(ready);
    socket.receive(start);
    socket.receive(output(2, 'Qg=='));
    expect(terminal.status()).toBe('outputLost');
    expect(write).not.toHaveBeenCalled();
    expect(socket.frames().at(-1)).toEqual({ kind: 'shell_close', sessionId: 'shell' });
  });

  it.each([
    [{ kind: 'ready', isolatedShell: true }, {}, 'isolated'],
    [{ kind: 'ready', hostShell: true }, { scope: 'folders' }, 'folders'],
    [{ kind: 'ready', hostShell: true }, { scope: 'mac' }, 'mac'],
    /* 认不出的范围按最大的说，不让人以为受着限制。 */
    [{ kind: 'ready', hostShell: true }, { scope: 'other' }, 'mac']
  ])('连接后说明能用的范围：%j %j', async (announced, started, reach) => {
    const { terminal } = fixture();
    await terminal.connect(target, 'code', size);
    Socket.active.receive(announced);
    Socket.active.receive({ ...start, ...started });
    expect(terminal.status()).toBe('connected');
    expect(terminal.reach()).toBe(reach);
    terminal.close();
  });

  it('那台 Mac 没有开启终端、中途关闭，与网关不提供终端分开说明；开启后能再连', async () => {
    const { terminal } = fixture();
    await terminal.connect(target, 'code', size);
    Socket.active.receive({ kind: 'ready' });
    expect(terminal.status()).toBe('disabled');

    await terminal.connect(target, 'code', size);
    Socket.active.receive({ kind: 'ready', hostShell: true });
    Socket.active.receive({ kind: 'shell_error', reason: 'disabled' });
    expect(terminal.status()).toBe('turnedOff');

    await terminal.connect(target, 'code', size);
    Socket.active.receive({ kind: 'ready', hostShell: true });
    Socket.active.receive({ ...start, scope: 'folders' });
    Socket.active.receive({ kind: 'shell_closed', sessionId: 'shell', exitCode: null, stopped: true });
    expect(terminal.status()).toBe('stopped');
    expect(terminal.exitCode()).toBeNull();
  });

  it('聊天与终端共用已配对的 WebSocket，分别释放通道', async () => {
    const { pairingRequests, gateways, terminal, write } = fixture();
    const shared: RemoteTarget = { ...target, capabilities: ['terminal', 'coding'] };
    const coding = new CodingSession(gateways);
    await coding.connectTarget({ entries: () => [shared] }, shared.id, 'code');
    const socket = Socket.active;
    socket.receive(ready);
    await terminal.connect(shared, '', size);
    expect(Socket.active).toBe(socket);
    expect(pairingRequests()).toHaveLength(1);
    socket.receive(start);
    socket.receive(output(1, 'QQ=='));
    expect(write).toHaveBeenCalledTimes(1);
    coding.submit('hello');
    expect(socket.frames().at(-1)).toEqual({ kind: 'prompt', text: 'hello' });
    coding.disconnect();
    expect(socket.frames().at(-1)).toEqual({ kind: 'coding_detach' });
    expect(socket.close).not.toHaveBeenCalled();
    expect(terminal.status()).toBe('connected');
    terminal.close();
    expect(socket.close).toHaveBeenCalledTimes(1);
  });
});
