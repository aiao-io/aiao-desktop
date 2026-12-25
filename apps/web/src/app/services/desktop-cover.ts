import { Service, computed, inject } from '@angular/core';

import { DesktopData } from '../data/desktop-data';
import { Session } from './session';
import { WindowManager } from './window-manager';

/**
 * 桌面此刻是否被盖住、不能操作：锁屏、开机画面、睡眠、重启或关机确认、本地数据问题、正在抹除数据、正在退出。
 * 桌面层的 `inert` 与全局快捷键都只看这里：`inert` 挡得住鼠标和焦点，挡不住登记在 `document` 上的快捷键。
 */
@Service({ autoProvided: false })
export class DesktopCover {
  private readonly data = inject(DesktopData);
  private readonly session = inject(Session);
  private readonly windows = inject(WindowManager);

  readonly covered = computed(
    () =>
      this.windows.exitCommitting() ||
      this.session.locked() ||
      this.session.boot() !== null ||
      this.session.sleep() !== 'awake' ||
      this.session.confirm() !== null ||
      this.data.problem() !== null ||
      this.data.erasing()
  );
}
