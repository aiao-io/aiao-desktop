import { describe, expect, it, vi } from 'vitest';

import {
  connectNativeExit,
  handleNativeQuitShortcut,
  type NativeExitIntent,
  type NativeExitRequest
} from './native-exit';

function setup(initial: NativeExitRequest | null = null) {
  let receive: (request: NativeExitRequest) => void = () => undefined;
  const detach = vi.fn();
  const host = {
    listen: vi.fn(async (listener: (request: NativeExitRequest) => void) => {
      receive = listener;
      return detach;
    }),
    pending: vi.fn(async () => initial),
    received: vi.fn<(request: number) => Promise<void>>(async () => undefined),
    asking: vi.fn<(request: number) => Promise<void>>(async () => undefined),
    resolve: vi.fn<(request: number, approved: boolean) => Promise<void>>(async () => undefined)
  };
  const report = vi.fn();
  return { host, detach, report, request: (id: number, intent: NativeExitIntent = 'quit') => receive({ id, intent }) };
}

describe('安装版退出快捷键', () => {
  it('macOS 安装版把 ⌘Q 交给宿主，按住不重复请求', async () => {
    const host = { request: vi.fn(async () => undefined) };
    const report = vi.fn();
    const key = {
      key: 'q',
      metaKey: true,
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      repeat: false,
      preventDefault: vi.fn()
    };
    expect(handleNativeQuitShortcut(key, host, report)).toBe(true);
    expect(handleNativeQuitShortcut({ ...key, repeat: true }, host, report)).toBe(true);
    expect(key.preventDefault).toHaveBeenCalledTimes(2);
    expect(host.request).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled();
  });

  it('浏览器和其他组合键继续走桌面的原有快捷键', () => {
    const host = { request: vi.fn(async () => undefined) };
    const report = vi.fn();
    const key = {
      key: 'q',
      metaKey: true,
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      repeat: false,
      preventDefault: vi.fn()
    };
    expect(handleNativeQuitShortcut(key, null, report)).toBe(false);
    expect(handleNativeQuitShortcut({ ...key, shiftKey: true }, host, report)).toBe(false);
    expect(handleNativeQuitShortcut({ ...key, ctrlKey: true, metaKey: false }, host, report)).toBe(false);
    expect(key.preventDefault).not.toHaveBeenCalled();
    expect(host.request).not.toHaveBeenCalled();
  });

  it('宿主不能发起退出时把原因交给桌面显示', async () => {
    const failure = new Error('app unavailable');
    const host = {
      request: vi.fn(async () => {
        throw failure;
      })
    };
    const report = vi.fn();
    const key = {
      key: 'q',
      metaKey: true,
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      repeat: false,
      preventDefault: vi.fn()
    };
    expect(handleNativeQuitShortcut(key, host, report)).toBe(true);
    await vi.waitFor(() => expect(report).toHaveBeenCalledExactlyOnceWith(failure));
  });
});

describe('安装版原生退出桥', () => {
  it('先监听再读取启动期间的请求，事件和读回不会重复协商', async () => {
    const { host, detach, report, request } = setup({ id: 1, intent: 'quit' });
    const choice = Promise.withResolvers<boolean>();
    const approve = vi.fn(() => choice.promise);
    const stop = connectNativeExit(host, approve, report);
    await vi.waitFor(() => expect(approve).toHaveBeenCalledOnce());
    expect(host.listen).toHaveBeenCalledBefore(host.pending);
    request(1);
    expect(approve).toHaveBeenCalledOnce();
    choice.resolve(false);
    await vi.waitFor(() => expect(host.resolve).toHaveBeenCalledExactlyOnceWith(1, false));
    request(1);
    expect(approve).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled();
    stop();
    expect(detach).toHaveBeenCalledOnce();
  });

  it('页面重载后读回卸载选项，可取消本次删除再发起一次普通退出', async () => {
    const { host, report, request } = setup({ id: 4, intent: 'erase-workspace' });
    const approve = vi.fn(async (exit: () => Promise<void>, intent: NativeExitIntent) => {
      if (intent === 'erase-workspace') return false;
      await exit();
      return true;
    });
    connectNativeExit(host, approve, report);
    await vi.waitFor(() => expect(host.resolve).toHaveBeenCalledExactlyOnceWith(4, false));
    expect(approve).toHaveBeenLastCalledWith(expect.any(Function), 'erase-workspace', expect.any(Function));
    request(5);
    await vi.waitFor(() => expect(host.resolve).toHaveBeenLastCalledWith(5, true));
    expect(approve).toHaveBeenLastCalledWith(expect.any(Function), 'quit', expect.any(Function));
    expect(report).not.toHaveBeenCalled();
  });

  it('取消后只批准新请求，过期通知不能再次退出', async () => {
    const { host, report, request } = setup();
    const approve = vi.fn(async (exit: () => Promise<void>) => {
      if (approve.mock.calls.length === 1) return false;
      await exit();
      return true;
    });
    connectNativeExit(host, approve, report);
    await vi.waitFor(() => expect(host.pending).toHaveBeenCalledOnce());
    request(2);
    await vi.waitFor(() => expect(host.resolve).toHaveBeenCalledWith(2, false));
    request(3);
    request(2);
    await vi.waitFor(() => expect(host.resolve).toHaveBeenCalledWith(3, true));
    expect(approve).toHaveBeenCalledTimes(2);
    expect(report).not.toHaveBeenCalled();
  });

  it('发送回应失败会报告，并允许同一个原生请求再次协商', async () => {
    const { host, report, request } = setup();
    const failure = new Error('host unavailable');
    host.resolve.mockRejectedValueOnce(failure);
    const approve = vi.fn(async () => false);
    connectNativeExit(host, approve, report);
    await vi.waitFor(() => expect(host.pending).toHaveBeenCalledOnce());
    request(1);
    await vi.waitFor(() => expect(report).toHaveBeenCalledExactlyOnceWith(failure));
    request(1);
    await vi.waitFor(() => expect(host.resolve).toHaveBeenCalledTimes(2));
    expect(approve).toHaveBeenCalledTimes(2);
  });

  it('监听失败报告错误，不通知宿主已接通', async () => {
    const { host, report } = setup();
    const failure = new Error('listener unavailable');
    host.listen.mockRejectedValueOnce(failure);
    connectNativeExit(host, async () => false, report);
    await vi.waitFor(() => expect(report).toHaveBeenCalledExactlyOnceWith(failure));
    expect(host.pending).not.toHaveBeenCalled();
  });

  it('页面在监听完成前销毁也解除监听，不再回应旧页面请求', async () => {
    const { host, detach, report, request } = setup({ id: 1, intent: 'quit' });
    const approve = vi.fn(async () => false);
    connectNativeExit(host, approve, report)();
    await vi.waitFor(() => expect(detach).toHaveBeenCalledOnce());
    expect(host.pending).not.toHaveBeenCalled();
    request(1);
    expect(approve).not.toHaveBeenCalled();
  });

  it.each([true, false])('页面在等用户作答时销毁，之后不再答复宿主（%s）', async approved => {
    const { host, report, request } = setup();
    const choice = Promise.withResolvers<void>();
    const approve = vi.fn(async (exit: () => Promise<void>) => {
      await choice.promise;
      if (approved) await exit();
      return approved;
    });
    const stop = connectNativeExit(host, approve, report);
    await vi.waitFor(() => expect(host.pending).toHaveBeenCalled());
    request(3);
    expect(approve).toHaveBeenCalledOnce();
    stop();
    choice.resolve();
    await new Promise(resolve => setTimeout(resolve));
    expect(host.resolve).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it('一收到请求就确认，与答复分开；重复送达和重载后读回也各确认一次', async () => {
    const { host, report, request } = setup({ id: 1, intent: 'quit' });
    const choice = Promise.withResolvers<boolean>();
    connectNativeExit(host, () => choice.promise, report);
    await vi.waitFor(() => expect(host.received).toHaveBeenCalledExactlyOnceWith(1));
    expect(host.resolve).not.toHaveBeenCalled();
    request(1);
    expect(host.received.mock.calls).toEqual([[1], [1]]);
    choice.resolve(false);
    await vi.waitFor(() => expect(host.resolve).toHaveBeenCalledExactlyOnceWith(1, false));
    request(2);
    request(1);
    expect(host.received).toHaveBeenLastCalledWith(2);
    expect(host.asking).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it('只有要询问用户时才让宿主显示窗口；询问还开着时再次请求，再显示一次', async () => {
    const { host, report, request } = setup();
    const choice = Promise.withResolvers<boolean>();
    let ask: () => void = () => undefined;
    const approve = vi.fn((_exit: () => Promise<void>, _intent: NativeExitIntent, asking: () => void) => {
      ask = asking;
      return choice.promise;
    });
    connectNativeExit(host, approve, report);
    await vi.waitFor(() => expect(host.pending).toHaveBeenCalledOnce());
    request(7);
    request(7);
    expect(host.asking).not.toHaveBeenCalled();
    ask();
    expect(host.asking).toHaveBeenCalledExactlyOnceWith(7);
    request(7);
    expect(host.asking.mock.calls).toEqual([[7], [7]]);
    expect(approve).toHaveBeenCalledOnce();
    choice.resolve(false);
    await vi.waitFor(() => expect(host.resolve).toHaveBeenCalledExactlyOnceWith(7, false));
    request(7);
    expect(host.asking).toHaveBeenCalledTimes(2);
  });

  it('确认收到或显示窗口失败会报告，不影响询问与答复', async () => {
    const { host, report, request } = setup();
    const lost = new Error('receipt lost');
    const covered = new Error('window missing');
    host.received.mockRejectedValueOnce(lost);
    host.asking.mockRejectedValueOnce(covered);
    connectNativeExit(
      host,
      async (exit, _, asking) => {
        asking();
        await exit();
        return true;
      },
      report
    );
    await vi.waitFor(() => expect(host.pending).toHaveBeenCalledOnce());
    request(1);
    await vi.waitFor(() => expect(host.resolve).toHaveBeenCalledExactlyOnceWith(1, true));
    await vi.waitFor(() => expect(report.mock.calls).toEqual([[lost], [covered]]));
  });
});
