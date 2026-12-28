import type { DesktopData } from '../data/desktop-data';
import type { NativeExitIntent } from './native-exit';
import type { PageReload } from './page-reload';
import type { WindowLayoutStore } from './window-layout';
import type { WindowManager } from './window-manager';

/** 决定能不能退出时要用到的桌面部件。 */
export interface NativeExitDesktop {
  readonly data: Pick<
    DesktopData,
    'erasing' | 'erased' | 'eraseLocalData' | 'withWorkspaceIdle' | 'retainWorkspaceOnExit'
  >;
  readonly windows: Pick<WindowManager, 'windows' | 'confirmProcessExit'>;
  readonly layout: Pick<WindowLayoutStore, 'saveBeforeExit'>;
  readonly page: Pick<PageReload, 'withoutAsking'>;
  /** 锁屏、睡眠或确认框盖住了桌面，窗口里的询问点不到。 */
  readonly covered: () => boolean;
  /** 告诉用户先回到桌面。 */
  readonly unlockFirst: () => void;
}

export type NativeExitApproval = (
  exit: () => Promise<void>,
  intent: NativeExitIntent,
  asking: () => void
) => Promise<boolean>;

/** 安装版收到退出请求时怎么答复宿主：`false` 是不退出；退出由 `exit` 发出。 */
export function nativeExitApproval(desktop: NativeExitDesktop): NativeExitApproval {
  const { data, windows, layout, page } = desktop;

  const leave = async (exit: () => Promise<void>, intent: NativeExitIntent): Promise<void> => {
    if (intent === 'erase-workspace') {
      await data.eraseLocalData();
      /* 数据已经没了，退不出去也不能留在这个桌面上：换成一份新桌面。这次退出随后会答复「不退出」，用户要再退一次。 */
      await exit().catch((error: unknown) => {
        page.withoutAsking();
        throw error;
      });
      return;
    }
    await layout.saveBeforeExit();
    await data.withWorkspaceIdle(async () => {
      if (intent === 'retain-workspace') await data.retainWorkspaceOnExit();
      await exit();
    });
  };

  const negotiate: NativeExitApproval = (exit, intent, asking) => {
    if (desktop.covered() && windows.windows().some(win => win.hasUnsavedChanges())) {
      desktop.unlockFirst();
      return Promise.resolve(false);
    }
    return windows.confirmProcessExit(() => leave(exit, intent), asking);
  };

  /**
   * 正在抹除时窗口里的询问点不到，先等它结束。抹掉了就不答复：页面马上重新载入，请求还在宿主那里，
   * 由新页面读回来退出。失败了桌面恢复可用，再照常询问。
   */
  const afterErase: NativeExitApproval = async (exit, intent, asking) =>
    (await data.erased()) ? new Promise<boolean>(() => undefined) : negotiate(exit, intent, asking);

  return (exit, intent, asking) => (data.erasing() ? afterErase : negotiate)(exit, intent, asking);
}
