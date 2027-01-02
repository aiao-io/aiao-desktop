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

import { useRemoteWindowI18n } from '../../i18n/remote-window-catalog';
import { DesktopMenus } from '../../services/desktop-menus';
import { DesktopWindow } from '../../services/desktop-window';
import { GatewayConnections } from '../../services/gateway-connections';
import { GatewayPairings } from '../../services/gateway-pairings';
import { type MenuSection, section } from '../../services/menu';
import { RemoteTargets } from '../../services/remote-targets';
import { WindowManager } from '../../services/window-manager';
import { TrafficLights } from '../../shared/traffic-lights';
import { RemoteGatewayButton } from './remote-gateway-button';
import { type RemoteWindowRow, RemoteWindowSession } from './remote-window-session';
import { type ScreenOpened, type ScreenShape, lightsOf } from './remote-window-shape';
import { RemoteWindowStage } from './remote-window-stage';
import { warmUpDecoder } from './remote-window-viewer';
import { RemoteWindowViews } from './remote-window-views';

const WECHAT_BUNDLE_ID = 'com.tencent.xinWeChat';
/** 浏览器或 macOS 自己占用、按了到不了网页的快捷键，由菜单代发（AC#16）。 */
const MENU_KEYS = [
  ['⌘W', 'KeyW'],
  ['⌘N', 'KeyN'],
  ['⌘T', 'KeyT'],
  ['⌘M', 'KeyM'],
  ['⌘H', 'KeyH'],
  ['⌘Q', 'KeyQ']
] as const;
/** 关远程窗口等多久；还没关掉，多半是那个应用在问要不要保存。 */
const CLOSE_TIMEOUT_MS = 1500;
/** 不能改大小的窗口（登录、扫码）关掉后，多久之内出现的窗口算是接替它的。 */
const SUCCESSOR_TIMEOUT_MS = 4000;
const SUCCESSOR_POLL_MS = 500;
/** 请那边启动应用之后，最多等多久它的窗口。 */
const LAUNCH_TIMEOUT_MS = 20_000;
const LAUNCH_POLL_MS = 500;
/** 只是画面那条连接断了：隔这么久再打开一次。 */
const REOPEN_MS = 1000;
const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/**
 * 显示被控端一个应用的窗口（ADESK-US-220、ADESK-US-227，D-36）：网关连着就直接打开，断了等它恢复再接上；本人开启为
 * 「可操作」时，鼠标和键盘作用于这个窗口，用起来和本机应用一样，见 {@link RemoteWindowStage}。那个应用新开的窗口，
 * 在桌面上也是一个新窗口。开启只能在被控端的 Mica 里做；窗口标题、画面和按键只在内存里。
 */
@Component({
  selector: 'app-remote-app-window',
  imports: [TrafficLights, RemoteGatewayButton, RemoteWindowStage],
  providers: [RemoteTargets],
  templateUrl: './remote-app-window.html',
  styleUrl: './remote-window.scss'
})
export class RemoteAppWindow {
  private readonly registry = inject(RemoteTargets);
  private readonly gateways = inject(GatewayConnections);
  private readonly pairings = inject(GatewayPairings);
  private readonly wm = inject(WindowManager);
  private readonly window = inject(DesktopWindow);
  private readonly views = inject(RemoteWindowViews);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly stage = viewChild.required(RemoteWindowStage);
  private readonly stopButton = viewChild<ElementRef<HTMLButtonElement>>('stopButton');
  private readonly launchButton = viewChild<ElementRef<HTMLButtonElement>>('launchButton');
  private readonly rows = viewChildren<ElementRef<HTMLButtonElement>>('rowButton');
  /** 应用关闭后不再安排焦点。 */
  private readonly lifetime = new AbortController();

  /** 只看这个应用的窗口；没有指定的就是「远程微信」。 */
  private readonly bundleId = computed(() => this.window.remoteWindowRequest()?.bundleId ?? WECHAT_BUNDLE_ID);
  /** 在另一个远程窗口里操作时新开出来的：只显示这一个窗口，它关了自己也关。 */
  private readonly only = this.window.remoteWindowRequest()?.window;
  /** 连上就直接打开应用的窗口，和打开本机应用一样；用户回到窗口列表后不再自动打开。 */
  private readonly direct = signal(true);
  /** 正在看的是哪一个窗口：断线、那边重新开启后接着看它；用户回到列表，或它没有了，就不算了。 */
  private watching?: number;
  /** 这一次打开已经请那边启动过应用，不反复请。 */
  private launched = false;
  /** 正在直接打开：还没到要用户做选择或看说明的时候，先不显示工具栏和列表。 */
  private readonly arriving = computed(() => {
    if (!this.direct() || this.launching()) return false;
    const status = this.session.status();
    if (status === 'connecting') return true;
    const [share, view] = [this.session.share(), this.session.view()];
    if (status !== 'connected' || view?.phase === 'ended' || share?.enabled === false) return false;
    if (view) return !!share && share.enabled && share.control && !this.settled();
    return !this.session.listError() && (this.session.listing() || !share || !!this.next(this.visibleWindows()));
  });
  /** 这个窗口已经出过画面：之后有没有工具栏只看知不知道窗口按钮在哪里。 */
  private readonly settled = signal(false);
  /** 正在看的窗口最近的样子；知道它的按钮在哪里之后才有。 */
  private shape: ScreenShape | null = null;
  /** 已经请远程窗口关闭过一次。 */
  private asked = false;

  protected readonly i18n = useRemoteWindowI18n();
  protected readonly session = new RemoteWindowSession(this.gateways);
  protected readonly wechat = this.window.appId === 'remote-wechat';
  protected readonly visibleWindows = computed(() =>
    this.session.windows().filter(row => row.bundleId === this.bundleId())
  );
  protected readonly appName = computed(
    () => this.window.remoteWindowRequest()?.name ?? this.i18n.t('apps.remoteWechat.name')
  );
  /** 应用的图标，和应用列表里的一样。 */
  protected readonly icon = computed(() => {
    const address = this.target()?.address;
    const apps = this.gateways.status().find(row => row.address === address)?.apps;
    return apps?.find(app => app.id === this.bundleId())?.icon;
  });
  protected readonly launching = signal(false);
  protected readonly launchError = signal<string | null>(null);
  /** 旧版 Mica 不说窗口属于哪个应用。 */
  protected readonly outdated = computed(() => this.session.windows().some(row => !row.bundleId));

  /** 要看哪台 Mac。「远程微信」自己找：先找开放了微信的，再找连着的。 */
  protected readonly target = computed(() => {
    const screens = this.registry.entries().filter(item => item.capabilities.includes('screen'));
    const request = this.window.remoteWindowRequest();
    if (request) return screens.find(item => item.id === request.targetId);
    const status = this.gateways.status();
    const live = screens.filter(item => status.some(row => row.address === item.address && row.state === 'connected'));
    const shares = (address: string) =>
      status.some(row => row.address === address && row.apps.some(app => app.id === WECHAT_BUNDLE_ID));
    return live.find(item => shares(item.address)) ?? live[0] ?? screens[0];
  });
  /** 网关没连上时说明是什么情况；连着时为 null。 */
  protected readonly offline = computed(() => {
    const target = this.target();
    if (!target) return null;
    const presence = this.pairings.presence(target.address);
    return presence === 'connected' ? null : presence;
  });
  /** 断线了，桌面自己在重试：不用用户做什么。 */
  protected readonly retrying = computed(() => {
    const address = this.target()?.address ?? '';
    const waiting = ['connecting', 'disconnected', 'unreachable'].includes(this.offline() ?? '');
    return waiting && this.pairings.remembers(address) && !this.pairings.held(address);
  });
  protected readonly targetName = computed(() => this.session.target()?.name ?? this.target()?.name ?? '');
  /** 窗口关了或应用退出就没有原来那个窗口了：能操作时可以请那边重新打开，只看时只能回列表。 */
  protected readonly reopenable = computed(() => {
    const [view, share] = [this.session.view(), this.session.share()];
    return view?.phase === 'ended' && !!share?.enabled && (share.control || !this.gone(view.reason));
  });
  /** 画面占满整个桌面窗口，没有工具栏：可以操作，并且知道远程窗口的按钮在哪里，能把桌面窗口的按钮盖上去。 */
  protected readonly bare = computed(
    () => this.arriving() || (this.session.control() && !!lightsOf(this.session.shape()?.buttons ?? []))
  );

  constructor() {
    const menus = inject(DesktopMenus);
    this.window.setMenus(computed(() => this.menus(menus)));
    inject(DestroyRef).onDestroy(() => {
      this.lifetime.abort();
      this.views.forget(this.window.id);
      this.session.close();
    });
    if (this.only !== undefined) this.window.confirmClose = () => this.closeRemote();
    effect(() => {
      if (this.session.connected()) warmUpDecoder();
    });
    this.arrive();
    effect(() => {
      const shape = this.session.shape();
      if (shape && lightsOf(shape.buttons)) this.shape = shape;
    });
    effect(() => {
      const view = this.session.view();
      untracked(() => {
        if (view?.phase === 'live') this.settled.set(true);
        if (view?.phase === 'ended') this.departed(view.reason ?? '');
      });
    });
    this.registry.onRemoved(
      () => this.session.target()?.id,
      () => this.session.resetPairing()
    );
  }

  protected reason(code: string): string {
    return this.i18n.t(`apps.remoteWindow.reason.${code}`);
  }

  protected titleOf(row: RemoteWindowRow): string {
    return row.title || this.i18n.t('apps.remoteWindow.untitled');
  }

  /** 能操作时焦点随后直接进入画面；只看时交给「停止查看」：键盘用户随时能停，读屏也会念到当前是什么状态。 */
  protected open(row: RemoteWindowRow): void {
    const target = this.session.target();
    if (!target) return;
    this.settled.set(false);
    this.shape = null;
    this.asked = false;
    this.watching = row.id;
    this.views.show(this.window.id, target.id, row.id);
    void this.session.open(row, {
      draw: (frame, width, height, scene) => this.stage().draw(frame, width, height, scene),
      opened: opened => this.reveal(opened)
    });
    const share = this.session.share();
    if (!share?.enabled || !share.control) this.focusNext(() => this.stopButton());
  }

  protected reopen(): void {
    const view = this.session.view();
    if (!view) return;
    if (this.gone(view.reason)) this.begin();
    else this.open(view.window);
  }

  /** 从头打开这个应用：有窗口就显示窗口，没有就请那边启动它。 */
  protected begin(): void {
    this.launched = false;
    this.launchError.set(null);
    this.direct.set(true);
    void this.session.closeView();
  }

  /** 焦点先回到原来那一行；重新取的列表里没有它了，再交给第一行或「打开」，不让焦点丢到桌面上。 */
  protected async stop(): Promise<void> {
    const id = this.session.view()?.window.id;
    this.direct.set(false);
    this.watching = undefined;
    this.views.forget(this.window.id);
    const refreshed = this.session.closeView();
    const target = () =>
      this.rows()[this.visibleWindows().findIndex(row => row.id === id)] ?? this.rows()[0] ?? this.launchButton();
    this.focusNext(target);
    await refreshed;
    if (this.lifetime.signal.aborted) return;
    this.focusNext(() => (document.activeElement === document.body ? target() : undefined));
  }

  /** 键盘交还桌面：有工具栏时到「停止查看」，没有时到窗口本身，再按 Tab 就是窗口的三颗按钮。 */
  protected leave(): void {
    (this.stopButton()?.nativeElement ?? this.host.closest<HTMLElement>('.win'))?.focus();
  }

  /** 网关连着就接上，连上就直接打开窗口；没有连、没有开放，或那边没有窗口，就停下来让用户看到。 */
  private arrive(): void {
    let served = this.window.remoteWindowRequest();
    effect(() => {
      const request = this.window.remoteWindowRequest();
      if (request) this.window.title.set(request.name);
      const target = this.target();
      const paired = !!target && this.gateways.isPaired(target.address);
      untracked(() => {
        // 已经开着这个应用的窗口，又点了一次它的图标。
        const view = this.session.view();
        const again = served !== request && !this.launching() && (!view || view.phase === 'ended');
        served = request;
        if (again && this.session.connected()) this.begin();
        if (!target || !paired) return;
        const current = this.session.target()?.id === target.id;
        if (current && ['connecting', 'connected'].includes(this.session.status())) return;
        // 「远程微信」已经在看一台了，不因为又连上一台就换过去。
        if (!request && !current && this.session.connected()) return;
        this.launched = false;
        void this.session.connect(target, '');
      });
    });
    effect(() => {
      const share = this.session.share();
      const rows = this.visibleWindows();
      const listed = !this.session.listing() && !this.session.listError();
      if (!share?.enabled || this.session.view()) return;
      // 重新取列表时，旧列表里的窗口可能已经没有了；指定了是哪一个窗口的不用等。
      if (!listed && this.only === undefined) return;
      const watched = rows.find(row => row.id === this.watching);
      if (!this.direct() && !watched) return;
      untracked(() => {
        const row = watched ?? this.next(rows);
        if (row) this.open(row);
        else if (rows.length) this.surface(rows[0]);
        else if (share.control && !this.launched && !this.outdated()) void this.launch();
      });
    });
  }

  /** 应用的窗口都已经在桌面上开着：调出那一个，这个窗口就不需要了。 */
  private surface(row: RemoteWindowRow): void {
    const shown = this.views.find(this.session.target()?.id ?? '', row.id);
    if (!shown) return;
    this.focusView(shown);
    this.wm.close(this.window.id);
  }

  /** 那边没有这个应用的窗口：请它启动应用，再等窗口出现；出现后由 {@link arrive} 打开。 */
  private async launch(): Promise<void> {
    this.launched = true;
    this.launching.set(true);
    this.launchError.set(await this.session.launch(this.bundleId()));
    const deadline = performance.now() + LAUNCH_TIMEOUT_MS;
    const waiting = () =>
      !this.lifetime.signal.aborted && this.session.connected() && !this.session.view() && !this.launchError();
    while (waiting() && performance.now() < deadline) {
      await pause(LAUNCH_POLL_MS);
      if (waiting()) await this.session.refresh();
    }
    this.launching.set(false);
  }

  /**
   * 该直接打开哪个窗口：列表里第一个还没有在桌面上打开的，在屏幕上的排在前面。
   * 新开出来的窗口已经指定了是哪一个，不等列表就打开。
   */
  private next(rows: readonly RemoteWindowRow[]): RemoteWindowRow | undefined {
    const { only: id } = this;
    if (id === undefined) {
      const target = this.session.target()?.id ?? '';
      return rows.find(row => [undefined, this.window.id].includes(this.views.find(target, row.id)));
    }
    const { w: width = 0, h: height = 0 } = this.window.options;
    const known = rows.find(row => row.id === id);
    return known ?? { id, app: this.appName(), bundleId: this.bundleId(), title: '', width, height };
  }

  /** 在远程窗口里操作时，那个应用新开了窗口：桌面上也开一个，位置和它在那边的相对位置一样。已经开着的调到前面。 */
  private reveal({ window, x, y, width, height }: ScreenOpened): void {
    const target = this.session.target();
    const bundleId = this.session.view()?.window.bundleId;
    if (!target || !bundleId) return;
    const shown = this.views.find(target.id, window);
    if (shown) return this.focusView(shown);
    const { left, top } = this.host.getBoundingClientRect();
    this.wm.open(this.window.appId, {
      force: true,
      w: width,
      h: height,
      at: { left: left + x, top: top + y },
      remoteWindow: { targetId: target.id, bundleId, name: this.session.view()!.window.app, window }
    });
  }

  private focusView(id: string): void {
    if (this.wm.get(id)?.minimized()) this.wm.unminimize(id);
    else this.wm.focus(id);
  }

  /** 原来那个窗口已经没有了，再要它也只会被拒绝。 */
  private gone(reason = ''): boolean {
    return ['closed', 'quit', 'refused'].includes(reason);
  }

  /** 远程窗口没有了。像本机应用一样用的窗口跟着关掉；只看的，或从列表里挑的，留着说明等用户决定。 */
  private departed(reason: string): void {
    this.views.forget(this.window.id);
    if (this.gone(reason)) this.watching = undefined;
    if (reason === 'disconnected' && this.settled() && this.session.connected()) void this.resume();
    const over = reason === 'closed' || (this.only !== undefined && reason === 'quit');
    if (!over || !this.direct() || !this.shape) return;
    if (this.only === undefined && !this.shape.resizable) void this.succeed();
    else this.wm.close(this.window.id);
  }

  /** 只有画面那条连接断了，网关还连着：自己再打开一次。这次还没出画面就又断，就留着说明等用户决定。 */
  private async resume(): Promise<void> {
    const ended = this.session.view();
    await pause(REOPEN_MS);
    if (!this.lifetime.signal.aborted && this.session.connected() && this.session.view() === ended) this.reopen();
  }

  /** 不能改大小的窗口多半是登录或扫码，关掉之后主窗口才出来：等一等，接着显示它。 */
  private async succeed(): Promise<void> {
    const deadline = performance.now() + SUCCESSOR_TIMEOUT_MS;
    const ended = this.session.view();
    while (performance.now() < deadline) {
      await pause(SUCCESSOR_POLL_MS);
      await this.session.refresh();
      if (this.lifetime.signal.aborted || this.session.view() !== ended) return;
      const next = this.next(this.visibleWindows().filter(row => row.shown !== false));
      if (next) return this.open(next);
    }
    this.wm.close(this.window.id);
  }

  /** 关掉桌面上的窗口就是关掉那边的窗口。那边还没关（例如在问要不要保存）就先留着；再关一次就只关这边。 */
  private async closeRemote(): Promise<boolean> {
    if (this.asked || !this.session.shape()) return true;
    this.asked = true;
    this.session.arrange({ action: 'close' });
    const deadline = performance.now() + CLOSE_TIMEOUT_MS;
    while (performance.now() < deadline) {
      if (!this.session.shape()) return true;
      await pause(50);
    }
    return false;
  }

  /** 看着画面时多一个以应用命名的菜单：在看谁、能不能操作、怎么回列表；可操作时再加「发送按键」。放在「窗口」之前。 */
  private menus(menus: DesktopMenus): MenuSection[] {
    const sections = menus.standard(this.window.appId);
    const view = this.session.view();
    if (!view) return sections;
    const control = this.session.control();
    const t = this.i18n.t;
    const mode = t(control ? 'apps.remoteWindow.control' : 'apps.remoteWindow.viewOnly');
    const remote = section(t('apps.remoteWindow.menu'), [
      { head: `${this.targetName()} · ${mode}` },
      ...(control ? [{ id: 'exit', label: t('apps.remoteWindow.leave'), key: '⇧⎋', run: () => this.leave() }] : []),
      ...(this.only === undefined ?
        [{ id: 'back', label: t('apps.remoteWindow.back'), run: () => void this.stop() }]
      : [])
    ]);
    const keys = MENU_KEYS.map(([label, code]) => ({ id: code, label, run: () => this.stage().sendCommand(code) }));
    return sections.toSpliced(-2, 0, remote, ...(control ? [section(t('apps.remoteWindow.sendKeys'), keys)] : []));
  }

  private focusNext(find: () => ElementRef<HTMLElement> | undefined): void {
    afterNextRender(() => find()?.nativeElement.focus(), { injector: this.injector });
  }
}
