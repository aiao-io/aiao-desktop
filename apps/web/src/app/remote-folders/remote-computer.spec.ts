import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { GatewayFrame, GatewayLoss } from '../services/gateway-connections';
import { RemoteComputer } from './remote-computer';
import type { RemoteFolderStore, RemoteFolderView } from './remote-folder-store';

const SHARES = [{ id: 's', name: 'web', writable: true }];

function setup() {
  let listener: { receive(frame: GatewayFrame): void; lost(reason: GatewayLoss): void } | undefined;
  const connection = {
    opened: Promise.resolve(),
    send: vi.fn(() => true),
    reconnect: vi.fn(() => true),
    close: vi.fn(),
    headers: vi.fn(() => ({ Authorization: 'Bearer t' }))
  };
  const view = new Subject<RemoteFolderView>();
  const store = {
    folder: vi.fn(() => view),
    invalidate: vi.fn(),
    close: vi.fn(async () => undefined)
  };
  const host = {
    join: vi.fn((next: typeof listener) => {
      listener = next;
      return connection;
    }),
    openStore: vi.fn(async () => store as unknown as RemoteFolderStore),
    held: vi.fn(() => false),
    online: vi.fn()
  };
  const computer = new RemoteComputer('http://127.0.0.1:4400', host);
  const shares = vi.spyOn(computer.client, 'shares').mockResolvedValue(SHARES);
  return {
    computer,
    connection,
    host,
    store,
    view,
    shares,
    receive: (frame: GatewayFrame) => listener!.receive(frame),
    lose: (reason: GatewayLoss) => listener!.lost(reason),
    async online() {
      computer.connect();
      listener!.receive({ kind: 'ready', folders: true });
      await vi.advanceTimersByTimeAsync(0);
    }
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('一台电脑的连接', () => {
  it('连上后取共享清单，再告诉外面；重复调用只连一次', async () => {
    const { computer, host, online } = setup();
    expect(computer.headers()).toBeUndefined();
    await online();
    computer.connect();
    expect(host.join).toHaveBeenCalledTimes(1);
    expect(computer.state()).toBe('online');
    expect(computer.shares()).toEqual(SHARES);
    expect(computer.headers()).toEqual({ Authorization: 'Bearer t' });
    expect(host.online).toHaveBeenCalledTimes(1);
  });

  it('记着这条路的上传上限；换一条路重连后以新的为准', async () => {
    const { computer, receive, online } = setup();
    await online();
    expect(computer.uploadLimit()).toBeUndefined();
    receive({ kind: 'ready', folders: true, uploadLimit: 100 });
    expect(computer.uploadLimit()).toBe(100);
    receive({ kind: 'ready', folders: true, uploadLimit: 'x' });
    expect(computer.uploadLimit()).toBeUndefined();
  });

  it('网关没有共享文件夹的能力时说明要更新', () => {
    const { computer, receive } = setup();
    computer.connect();
    receive({ kind: 'ready' });
    expect(computer.state()).toBe('unsupported');
  });

  it('取清单时又断了，等下一次连上', async () => {
    const { computer, shares, online } = setup();
    shares.mockRejectedValueOnce(new Error('offline'));
    await online();
    expect(computer.state()).toBe('offline');
  });

  it('断线后自己重试，间隔逐渐拉长；连上后从头计', async () => {
    const { computer, connection, lose, receive, online } = setup();
    await online();
    lose('disconnected');
    expect(computer.state()).toBe('offline');
    expect(computer.shares()).toEqual(SHARES);
    await vi.advanceTimersByTimeAsync(1000);
    expect(connection.reconnect).toHaveBeenCalledTimes(1);
    lose('unreachable');
    await vi.advanceTimersByTimeAsync(1999);
    expect(connection.reconnect).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(connection.reconnect).toHaveBeenCalledTimes(2);
    receive({ kind: 'ready', folders: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(computer.state()).toBe('online');
    lose('disconnected');
    await vi.advanceTimersByTimeAsync(1000);
    expect(connection.reconnect).toHaveBeenCalledTimes(3);
  });

  it('暂时不能重连时接着等；凭据失效后等重新配对', async () => {
    const { connection, lose, online } = setup();
    await online();
    connection.reconnect.mockReturnValueOnce(false);
    lose('disconnected');
    await vi.advanceTimersByTimeAsync(3000);
    expect(connection.reconnect).toHaveBeenCalledTimes(2);
    lose('rejected');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(connection.reconnect).toHaveBeenCalledTimes(2);
  });

  it('本人断开后不自己连回去；本人要求连接之后才接着重试', async () => {
    const { connection, host, lose, online } = setup();
    await online();
    host.held.mockReturnValue(true);
    lose('disconnected');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(connection.reconnect).not.toHaveBeenCalled();
    host.held.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(connection.reconnect).toHaveBeenCalledTimes(1);
  });
});

describe('看着的文件夹', () => {
  it('等网关说在看了再查询，免得漏掉中间的变化', async () => {
    const { computer, connection, receive, store, view, online } = setup();
    await online();
    const next = vi.fn();
    const stop = computer.watch('s', 'src', next);
    expect(connection.send).toHaveBeenLastCalledWith({ kind: 'folders_watch', folders: [{ share: 's', path: 'src' }] });
    await vi.advanceTimersByTimeAsync(10);
    expect(store.folder).not.toHaveBeenCalled();
    receive({ kind: 'folders_watching', share: 's', path: 'src' });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.folder).toHaveBeenCalledWith('s', 'src');
    view.next({ entries: [] });
    expect(next).toHaveBeenCalledWith({ entries: [] });
    stop();
    expect(view.observed).toBe(false);
    expect(connection.send).toHaveBeenLastCalledWith({ kind: 'folders_watch', folders: [] });
  });

  it('网关迟迟不回答就先列出，回答之后再比对一次', async () => {
    const { computer, receive, store, online } = setup();
    await online();
    computer.watch('s', '', vi.fn());
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.folder).toHaveBeenCalledTimes(1);
    store.invalidate.mockClear();
    receive({ kind: 'folders_watching', share: 's', path: '' });
    await vi.advanceTimersByTimeAsync(250);
    expect(store.invalidate).toHaveBeenCalledTimes(1);
  });

  it('远程连续变化时，隔一段时间才比对一次', async () => {
    const { computer, receive, store, online } = setup();
    await computer.store();
    await online();
    await vi.advanceTimersByTimeAsync(300);
    store.invalidate.mockClear();
    for (let i = 0; i < 20; i++) {
      receive({ kind: 'folders_changed', share: 's', path: '' });
      await vi.advanceTimersByTimeAsync(20);
    }
    expect(store.invalidate.mock.calls.length).toBeLessThanOrEqual(2);
    receive({ kind: 'folders_shares', shares: [] });
    expect(computer.shares()).toEqual([]);
  });

  it('本地缓存打不开时说明读不到，下次再试', async () => {
    const { computer, host } = setup();
    host.openStore.mockRejectedValueOnce(new Error('disk'));
    const next = vi.fn();
    computer.watch('s', '', next);
    await vi.advanceTimersByTimeAsync(0);
    expect(next).toHaveBeenCalledWith({ problem: 'unavailable' });
    await computer.store();
    expect(host.openStore).toHaveBeenCalledTimes(2);
  });

  it('关闭后断开连接、关掉本地缓存，也不再重试', async () => {
    const { computer, connection, lose, receive, store, online } = setup();
    await computer.store();
    await online();
    store.invalidate.mockClear();
    receive({ kind: 'folders_changed', share: 's', path: '' });
    lose('disconnected');
    await computer.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(connection.close).toHaveBeenCalled();
    expect(connection.reconnect).not.toHaveBeenCalled();
    expect(store.close).toHaveBeenCalled();
    expect(store.invalidate).not.toHaveBeenCalled();
  });
});
