import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
  viewChildren
} from '@angular/core';

import { Preferences } from '../../data/preferences';
import { useRemoteWindowI18n } from '../../i18n/remote-window-catalog';
import { DesktopMenus } from '../../services/desktop-menus';
import { DesktopWindow } from '../../services/desktop-window';
import { GatewayConnections } from '../../services/gateway-connections';
import { RemoteTargets } from '../../services/remote-targets';
import { WindowManager } from '../../services/window-manager';
import { TrafficLights } from '../../shared/traffic-lights';
import { type RemoteWindowRow, RemoteWindowSession } from './remote-window-session';
import { warmUpDecoder } from './remote-window-viewer';

const TARGET_KEY = 'remote-window:target';
const WECHAT_BUNDLE_ID = 'com.tencent.xinWeChat';
const isText = (value: unknown): value is string => typeof value === 'string';

/**
 * 「远程窗口」内置应用（ADESK-US-220 阶段 A，D-36）：查看被控端本人开放的单个应用窗口，只看不操作。
 * 开启只能在被控端的 Mica 里做；窗口标题和画面只在内存里，本地只记上次选的目标。
 */
@Component({
  selector: 'app-remote-window',
  imports: [TrafficLights],
  providers: [RemoteTargets],
  templateUrl: './remote-window.html',
  styleUrl: './remote-window.scss',
  host: { '(window:resize)': 'fit()' }
})
export class RemoteWindowApp {
  private readonly registry = inject(RemoteTargets);
  private readonly gateways = inject(GatewayConnections);
  private readonly wm = inject(WindowManager);
  private readonly window = inject(DesktopWindow);
  private readonly preferences = inject(Preferences);
  private readonly injector = inject(Injector);
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly stopButton = viewChild<ElementRef<HTMLButtonElement>>('stopButton');
  private readonly rows = viewChildren<ElementRef<HTMLButtonElement>>('rowButton');

  /** 应用关闭后不再安排焦点，也不再听显示器的变化。 */
  private readonly lifetime = new AbortController();

  private readonly connectionButton = viewChild<ElementRef<HTMLButtonElement>>('connectionButton');

  protected readonly i18n = useRemoteWindowI18n();
  protected readonly session = new RemoteWindowSession(this.gateways);
  protected readonly wechat = this.window.appId === 'remote-wechat';
  protected readonly windowTitleKey = this.wechat ? 'apps.remoteWechat.name' : 'apps.remoteWindow.name';
  protected readonly visibleWindows = computed(() => {
    const windows = this.session.windows();
    const bundleId = this.window.remoteWindowRequest()?.bundleId ?? (this.wechat ? WECHAT_BUNDLE_ID : undefined);
    return bundleId ? windows.filter(row => row.bundleId === bundleId) : windows;
  });
  protected readonly appName = computed(
    () => this.window.remoteWindowRequest()?.name ?? this.i18n.t(this.windowTitleKey)
  );
  protected readonly emptyMessage = computed(() => {
    if (this.session.listing()) return 'apps.remoteWindow.loading';
    if (!this.wechat) return 'apps.remoteWindow.empty';
    return this.session.windows().some(row => !row.bundleId) ? 'apps.remoteWechat.update' : 'apps.remoteWechat.empty';
  });

  /** 全部登记目标；没登记「远程窗口」能力的列出来但不可选，并给出去登记的入口。 */
  protected readonly registered = this.registry.entries;
  protected readonly selectedTarget = signal('');
  protected readonly target = computed(() =>
    this.registry.entries().find(item => item.id === this.selectedTarget() && item.capabilities.includes('screen'))
  );
  /** 有目标没登记「远程窗口」能力：能力只能在登记时选，要说清楚得删了重来。 */
  protected readonly lacksAccess = computed(() =>
    this.registry.entries().some(item => !item.capabilities.includes('screen'))
  );
  protected readonly existingPairing = computed(() => {
    const target = this.target();
    return !!target && this.gateways.isPaired(target.address);
  });
  protected readonly showPairing = computed(
    () => !['connecting', 'connected', 'disconnected'].includes(this.session.status())
  );
  protected readonly targetName = computed(() => this.session.target()?.name ?? '');
  protected readonly until = computed(() => {
    const share = this.session.share();
    if (!share?.enabled) return null;
    const time = new Intl.DateTimeFormat(this.i18n.locale(), { timeStyle: 'short' }).format(share.expiresAt);
    return this.i18n.t('apps.remoteWindow.share.until', { time });
  });
  protected readonly phaseText = computed(() => {
    const view = this.session.view();
    if (!view) return '';
    const reason = view.reason ? this.reason(view.reason) : '';
    return this.i18n.t(`apps.remoteWindow.phase.${view.phase}`, { target: this.targetName(), reason });
  });
  /** 窗口关了或应用退出就没有可重新打开的窗口，只能回列表。 */
  protected readonly reopenable = computed(() => {
    const view = this.session.view();
    return (
      view?.phase === 'ended' && !!this.session.share()?.enabled && !['closed', 'quit'].includes(view.reason ?? '')
    );
  });

  constructor() {
    const menus = inject(DesktopMenus);
    this.window.setMenus(computed(() => menus.standard(this.window.appId)));
    inject(DestroyRef).onDestroy(() => {
      this.lifetime.abort();
      this.session.close();
    });
    this.followDensity();
    effect(() => {
      if (this.session.connected()) warmUpDecoder();
    });
    const saved = this.preferences.get(TARGET_KEY, isText);
    if (saved) this.selectedTarget.set(saved);
    effect(() => {
      const request = this.window.remoteWindowRequest();
      if (!request) return;
      untracked(() => {
        this.window.title.set(request.name);
        this.selectedTarget.set(request.targetId);
        const target = this.target();
        if (target && this.gateways.isPaired(target.address)) void this.session.connect(target, '');
      });
    });
    this.registry.onRemoved(
      () => this.session.target()?.id,
      () => {
        this.selectedTarget.set('');
        this.session.resetPairing();
      }
    );
  }

  protected choose(id: string): void {
    this.selectedTarget.set(id);
    if (this.target()) void this.preferences.set(TARGET_KEY, id);
  }

  protected connect(code: HTMLInputElement): void {
    const value = code.value;
    code.value = '';
    void this.session.connect(this.target(), value);
  }

  protected openSettings(): void {
    this.wm.open('settings', { section: 'remote-targets' });
  }

  protected reason(code: string): string {
    return this.i18n.t(`apps.remoteWindow.reason.${code}`);
  }

  protected titleOf(row: RemoteWindowRow): string {
    return row.title || this.i18n.t('apps.remoteWindow.untitled');
  }

  /** 打开后焦点交给「停止查看」：键盘用户随时能停，读屏也会念到当前是什么状态。 */
  protected open(row: RemoteWindowRow): void {
    void this.session.open(row, (frame, width, height) => this.draw(frame, width, height));
    this.focusNext(() => this.stopButton());
  }

  /** 焦点先回到原来那一行；重新取的列表里没有它了，再交给第一行或连接按钮，不让焦点丢到桌面上。 */
  protected async stop(): Promise<void> {
    const id = this.session.view()?.window.id;
    const refreshed = this.session.closeView();
    const target = () =>
      this.rows()[this.visibleWindows().findIndex(row => row.id === id)] ?? this.rows()[0] ?? this.connectionButton();
    this.focusNext(target);
    await refreshed;
    if (this.lifetime.signal.aborted) return;
    this.focusNext(() => (document.activeElement === document.body ? target() : undefined));
  }

  /** 画面按窗口的实际像素显示：一个画面像素对一个屏幕像素；放不下时才等比缩小。 */
  protected fit(): void {
    const canvas = this.canvas().nativeElement;
    canvas.style.setProperty('--rw-width', `${canvas.width / devicePixelRatio}px`);
    canvas.style.setProperty('--rw-height', `${canvas.height / devicePixelRatio}px`);
  }

  /** 浏览器移到像素密度不同的显示器时不一定触发 resize；每次变化后换成新的密度继续听。 */
  private followDensity(): void {
    const query = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
    const { signal } = this.lifetime;
    query.addEventListener(
      'change',
      () => {
        this.fit();
        this.followDensity();
      },
      { once: true, signal }
    );
  }

  private draw(frame: VideoFrame, width: number, height: number): void {
    const canvas = this.canvas().nativeElement;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      this.fit();
    }
    canvas.getContext('2d', { alpha: false })?.drawImage(frame, 0, 0, width, height, 0, 0, width, height);
  }

  private focusNext(find: () => ElementRef<HTMLElement> | undefined): void {
    afterNextRender(() => find()?.nativeElement.focus(), { injector: this.injector });
  }
}
