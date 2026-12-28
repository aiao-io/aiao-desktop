import { useI18n } from '@aiao/rx-i18n-angular';
import { Component, ViewEncapsulation, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';

import { DesktopData } from '../data/desktop-data';
import { DATA_LOCATION_KEY } from '../data/desktop-data-location';
import { DesktopCover } from '../services/desktop-cover';
import { FileImport } from '../services/file-import';
import { PageReload } from '../services/page-reload';
import { Session, SessionConfirm } from '../services/session';
import { Toast } from '../services/toast';
import { WindowManager } from '../services/window-manager';
import { fileTransfer } from '../shared/file-drop';
import { FocusTrap } from '../shared/focus-trap';
import { Icon } from '../shared/icon';
import { BootScreen } from './boot-screen';
import { DataProblemScreen } from './data-problem';
import { DesktopSurface } from './desktop-surface';
import { Dock } from './dock';
import { LockScreen } from './lock-screen';
import { Menubar } from './menubar';
import { OverlayLayer } from './overlay-layer';
import { Wallpaper } from './wallpaper';
import { WindowLayer } from './window-layer';

/**
 * 舞台：壁纸、菜单栏、窗口、Dock、桌面、浮层，再加锁屏、开机画面与重启/关机确认对话框。
 *
 * 无障碍（ADESK-US-108）：DOM 顺序就是 Tab 顺序——菜单栏 → 窗口 → Dock → 桌面图标 → 浮层（各层的前后靠 z-index，
 * 与 DOM 顺序无关）。锁屏、开机画面、睡眠、重启/关机确认、本地数据问题的阻断界面盖在上面时，下面的桌面层整体 `inert`：
 * Tab 到不了、读屏读不到、点不到。
 */
@Component({
  selector: 'app-desktop-shell',
  imports: [
    Wallpaper,
    DesktopSurface,
    WindowLayer,
    Menubar,
    Dock,
    OverlayLayer,
    LockScreen,
    BootScreen,
    DataProblemScreen,
    FocusTrap,
    Icon
  ],
  templateUrl: './desktop-shell.html',
  styleUrl: './desktop-shell.scss',
  encapsulation: ViewEncapsulation.None,
  host: {
    '[style.display]': '"contents"',
    '(document:dragover)': 'rejectFileDrop($event)',
    '(document:drop)': 'rejectFileDrop($event)',
    '(window:storage)': 'checkLocation($event)',
    '(window:focus)': 'checkLocation()'
  }
})
export class DesktopShell {
  private readonly data = inject(DesktopData);
  private readonly fileImport = inject(FileImport);
  private readonly windows = inject(WindowManager);
  private readonly page = inject(PageReload);
  protected readonly replaced = toSignal(this.data.locationGuard.replaced$, { initialValue: false });
  protected readonly problem = this.data.problem;
  protected readonly toast = inject(Toast);
  protected readonly session = inject(Session);
  protected readonly i18n = useI18n();
  protected readonly behind = inject(DesktopCover).covered;
  /** 桌面不能操作、又没有别的界面说明原因时，底部的一行说明。 */
  protected readonly status = computed(() => {
    if (this.windows.exitCommitting()) return this.i18n.t('shell.desktop.finishingExit');
    return this.data.erasing() && !this.problem() ? this.i18n.t('shell.dataProblem.erasing') : null;
  });
  /** 有窗口进入全屏空间时菜单栏与 Dock 让位（[FULLSCREEN]，`hasFullscreen` 由 impl:shell1 提供）。 */
  protected readonly fullscreen = computed(() => this.windows.hasFullscreen());

  /** 重启 / 关机确认面板的文案（两种模式共用正文）。 */
  protected prompt(request: SessionConfirm): { title: string; message: string; action: string } {
    const restart = request.mode === 'restart';
    return {
      title: this.i18n.t(restart ? 'shell.desktop.restartConfirmTitle' : 'shell.desktop.shutDownConfirmTitle'),
      message: this.i18n.t('shell.desktop.confirmMessage'),
      action: this.i18n.t(restart ? 'shell.desktop.restart' : 'shell.desktop.shutDown')
    };
  }

  /** Esc 取消重启 / 关机确认；确认与取消按钮在模板里直接给结论。 */
  protected confirmKey(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.session.resolveConfirm(false);
    }
  }

  protected checkLocation(event?: StorageEvent): void {
    if (event && event.key !== DATA_LOCATION_KEY && event.key !== null) return;
    try {
      this.data.locationGuard.assertCurrent();
    } catch (error) {
      this.toast.show(error instanceof Error ? error.message : String(error));
    }
  }

  protected rejectFileDrop(event: DragEvent): void {
    const data = fileTransfer(event);
    if (!data || event.defaultPrevented) return;
    event.preventDefault();
    data.dropEffect = 'none';
    this.fileImport.dropTarget.set(null);
  }

  protected async reloadRestored(): Promise<void> {
    if (!(await this.windows.closeAll())) return;
    /* 答复期间新开的窗口没有被问过：照普通方式重新载入，由它自己的离开确认来问。 */
    if (this.windows.windows().some(win => !win.closing())) location.reload();
    else this.page.withoutAsking();
  }
}
