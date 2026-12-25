import { describe, expect, it, vi } from 'vitest';

import { connectNativeExit, type NativeExitHost } from './native-exit';
import { nativeExitApproval, type NativeExitDesktop } from './native-exit-approval';

function setup({ erasing = false, covered = false, unsaved = false } = {}) {
  const erased = Promise.withResolvers<boolean>();
  const steps: string[] = [];
  const windows = [{ hasUnsavedChanges: () => unsaved }] as unknown as ReturnType<
    NativeExitDesktop['windows']['windows']
  >;
  const step = (name: string) => vi.fn(async () => void steps.push(name));
  const desktop = {
    data: {
      erasing: vi.fn(() => erasing) as unknown as NativeExitDesktop['data']['erasing'],
      erased: vi.fn(() => erased.promise),
      eraseLocalData: step('erase'),
      retainWorkspaceOnExit: step('retain'),
      withWorkspaceIdle: vi.fn(async <T>(task: () => Promise<T>): Promise<T> => {
        steps.push('idle');
        return task();
      }) as NativeExitDesktop['data']['withWorkspaceIdle']
    },
    windows: {
      windows: (() => windows) as NativeExitDesktop['windows']['windows'],
      confirmProcessExit: vi.fn(async (exit: () => Promise<void>) =>
        exit().then(
          () => true,
          () => false
        )
      )
    },
    layout: { saveBeforeExit: step('layout') },
    page: { withoutAsking: vi.fn(() => void steps.push('reload')) },
    covered: () => covered,
    unlockFirst: vi.fn()
  } satisfies NativeExitDesktop;
  const exit = step('exit');
  const asking = vi.fn();
  return { approve: nativeExitApproval(desktop), asking, desktop, erased, exit, steps };
}

const turn = () => new Promise(resolve => setTimeout(resolve));

describe('安装版退出的答复', () => {
  it('普通退出先存布局，等本地操作结束再退出', async () => {
    const { approve, asking, desktop, exit, steps } = setup();
    expect(await approve(exit, 'quit', asking)).toBe(true);
    expect(steps).toEqual(['layout', 'idle', 'exit']);
    expect(desktop.windows.confirmProcessExit).toHaveBeenCalledExactlyOnceWith(expect.any(Function), asking);
  });

  it('保留工作区在退出之前登记；抹掉工作区不再写布局', async () => {
    const retain = setup();
    expect(await retain.approve(retain.exit, 'retain-workspace', retain.asking)).toBe(true);
    expect(retain.steps).toEqual(['layout', 'idle', 'retain', 'exit']);
    const erase = setup();
    expect(await erase.approve(erase.exit, 'erase-workspace', erase.asking)).toBe(true);
    expect(erase.steps).toEqual(['erase', 'exit']);
  });

  it('桌面被盖住又有没存的内容时不退出，请用户先回到桌面', async () => {
    const { approve, asking, desktop, exit } = setup({ covered: true, unsaved: true });
    expect(await approve(exit, 'quit', asking)).toBe(false);
    expect(desktop.unlockFirst).toHaveBeenCalledOnce();
    expect(desktop.windows.confirmProcessExit).not.toHaveBeenCalled();
    const saved = setup({ covered: true });
    expect(await saved.approve(saved.exit, 'quit', saved.asking)).toBe(true);
  });

  it('正在抹除时先不询问也不答复；抹掉了由重新载入的页面接着退出', async () => {
    const { approve, asking, desktop, erased, exit } = setup({ erasing: true, unsaved: true });
    const answered = vi.fn();
    void approve(exit, 'quit', asking).then(answered, answered);
    await turn();
    expect(desktop.windows.confirmProcessExit).not.toHaveBeenCalled();
    erased.resolve(true);
    await turn();
    expect(desktop.windows.confirmProcessExit).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
    expect(answered).not.toHaveBeenCalled();
  });

  it('抹除失败后照常询问，不丢掉这次退出', async () => {
    const { approve, asking, desktop, erased, exit } = setup({ erasing: true, unsaved: true });
    const answer = approve(exit, 'quit', asking);
    erased.resolve(false);
    expect(await answer).toBe(true);
    expect(desktop.windows.confirmProcessExit).toHaveBeenCalledExactlyOnceWith(expect.any(Function), asking);
    expect(exit).toHaveBeenCalledOnce();
  });

  it('抹掉之后退不出去就重新载入；抹除本身失败则留在桌面上', async () => {
    const stuck = setup();
    stuck.exit.mockRejectedValueOnce(new Error('host is gone'));
    expect(await stuck.approve(stuck.exit, 'erase-workspace', stuck.asking)).toBe(false);
    expect(stuck.steps).toEqual(['erase', 'reload']);
    const failed = setup();
    failed.desktop.data.eraseLocalData.mockRejectedValueOnce(new Error('busy'));
    expect(await failed.approve(failed.exit, 'erase-workspace', failed.asking)).toBe(false);
    expect(failed.steps).toEqual([]);
  });

  it('抹掉之后第一次答复没送到：撤回这次退出，不让新页面再抹一次', async () => {
    const { approve, steps } = setup();
    const resolve = vi.fn<NativeExitHost['resolve']>().mockRejectedValueOnce(new Error('host is gone'));
    resolve.mockResolvedValue(undefined);
    const host: NativeExitHost = {
      listen: async () => () => undefined,
      pending: async () => ({ id: 7, intent: 'erase-workspace' }),
      received: async () => undefined,
      asking: async () => undefined,
      resolve
    };
    connectNativeExit(host, approve, vi.fn());
    await vi.waitFor(() => expect(resolve).toHaveBeenCalledTimes(2));
    expect(resolve.mock.calls).toEqual([
      [7, true],
      [7, false]
    ]);
    expect(steps).toEqual(['erase', 'reload']);
  });
});
