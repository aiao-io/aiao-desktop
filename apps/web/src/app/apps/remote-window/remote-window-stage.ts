import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild
} from '@angular/core';

import { useRemoteWindowI18n } from '../../i18n/remote-window-catalog';
import { DesktopWindow } from '../../services/desktop-window';
import { PopoverService } from '../../services/popover';
import { WindowManager } from '../../services/window-manager';
import { TrafficLights } from '../../shared/traffic-lights';
import { COMMAND, type LocatedPoint, RemoteInput } from './remote-window-input';
import { RemotePopup } from './remote-window-popup';
import type { RemoteWindowSession } from './remote-window-session';
import { type Box, type Lights, type ScreenScene, type Size, lightsOf } from './remote-window-shape';
import { SizeSync } from './remote-window-size';

/** 用户能把远程窗口拖到多小；远程应用自己的最小尺寸更大时，以它为准。 */
const MIN_WIDTH = 160;
const MIN_HEIGHT = 120;
/** 不知道远程窗口圆角多大时按这个来，与现在的 macOS 接近。 */
const DEFAULT_RADIUS = 16;
/** 还不知道远程窗口的按钮在哪里时，按标准位置放。 */
const DEFAULT_LIGHTS: Lights = { left: 10, top: 10, size: 12, gap: 8, width: 52, height: 12, bar: 32 };
/** 远程窗口的按钮底衬比按钮大出多少（点）。 */
const LIGHTS_EDGE = 3;
/** 不知道输入光标多高时，输入法的候选框按这么高的一行字让开。 */
const LINE = 18;

/** 输入法组字时的字色和底色，照着画面里那一行取。 */
interface Ink {
  readonly text: string;
  readonly paper: string;
}

/**
 * 远程窗口的画面（ADESK-US-220）。知道远程窗口的按钮在哪里、本人又开启为「可操作」时，画面占满整个桌面窗口：
 * 桌面窗口的三颗按钮盖在远程窗口自己的上面，大小两边同步，弹出的菜单可以伸到窗口外面，输入法跟着远程的输入光标。
 */
@Component({
  selector: 'app-remote-window-stage',
  imports: [TrafficLights],
  templateUrl: './remote-window-stage.html',
  styleUrl: './remote-window-stage.scss'
})
export class RemoteWindowStage {
  private readonly wm = inject(WindowManager);
  private readonly window = inject(DesktopWindow);
  private readonly popover = inject(PopoverService);
  private readonly stage = viewChild.required<ElementRef<HTMLElement>>('stage');
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly popup = viewChild.required<ElementRef<HTMLCanvasElement>>('popup');
  private readonly strip = viewChild.required<ElementRef<HTMLElement>>('strip');
  private readonly keyboard = viewChild<ElementRef<HTMLTextAreaElement>>('keyboard');

  /** 最近画出的一帧拍了哪里；旧版 Mica 不说明取景，整张画面就是窗口，按本机的像素密度显示。 */
  private readonly shown = signal<{ readonly size: Size; readonly scene?: ScreenScene } | null>(null);
  private readonly density = signal(devicePixelRatio);
  private readonly room = signal<Size>({ width: 0, height: 0 });
  private readonly clicked = signal<Box>([0, 0, 1, LINE]);
  private readonly scene = computed((): ScreenScene | null => {
    const shown = this.shown();
    if (!shown) return null;
    const scale = this.density();
    const { width, height } = shown.size;
    return shown.scene ?? { scale, x: 0, y: 0, width: width / scale, height: height / scale, panes: [] };
  });
  private readonly sync = new SizeSync({
    ask: (size, asked) => this.session().arrange({ action: 'resize', ...size, asked }),
    apply: ({ width, height }) => this.window.frame?.resizeTo(width, height),
    limit: ({ width, height }) => {
      this.window.minWidth = Math.max(MIN_WIDTH, width);
      this.window.minHeight = Math.max(MIN_HEIGHT, height);
    }
  });
  private input?: RemoteInput;
  private overlay?: RemotePopup;

  protected readonly i18n = useRemoteWindowI18n();
  protected readonly keysId = `rw-keys-${this.window.id}`;
  protected readonly view = computed(() => this.session().view());
  protected readonly ink = signal<Ink | null>(null);

  protected readonly lights = computed(() => lightsOf(this.session().shape()?.buttons ?? []) ?? DEFAULT_LIGHTS);
  /** 比远程窗口自己的圆角大一些：macOS 的圆角比圆弧起得早，角上没有内容的地方是黑的，不能露出来。 */
  protected readonly corner = computed(() => Math.ceil((this.session().shape()?.radius ?? DEFAULT_RADIUS) * 1.25));
  /** 画面放在哪里。平时和桌面窗口正好一样大；放不下就等比缩小，有富余就居中；正在同步大小时先靠左上角原样显示。 */
  protected readonly place = computed(() => {
    const room = this.room();
    const scene = this.scene();
    if (!scene) return { ...room, left: 0, top: 0, zoom: 1 };
    const { width, height } = scene;
    if (this.bare() && this.sync.busy()) return { width, height, left: 0, top: 0, zoom: 1 };
    const zoom = Math.min(1, room.width / width, room.height / height) || 1;
    return {
      width: width * zoom,
      height: height * zoom,
      left: Math.max(0, Math.floor((room.width - width * zoom) / 2)),
      top: Math.max(0, Math.floor((room.height - height * zoom) / 2)),
      zoom
    };
  });
  /** 接收键盘的输入框：正好叠在远程的输入光标上，本机输入法的候选框就出现在那一行下面。 */
  protected readonly typing = computed(() => {
    const { zoom, width } = this.place();
    const [x, y, , height] = this.session().caret() ?? this.clicked();
    return { left: x * zoom, top: y * zoom, height: height * zoom, room: Math.max(LINE, width - x * zoom) };
  });
  protected readonly phaseText = computed(() => {
    const view = this.view();
    if (!view) return this.i18n.t('apps.remoteWindow.phase.opening');
    if (view.phase === 'ended' && this.retrying())
      return this.i18n.t('apps.remoteWindow.phase.retrying', { target: this.targetName() });
    const reason = view.reason ? this.i18n.t(`apps.remoteWindow.reason.${view.reason}`) : '';
    return this.i18n.t(`apps.remoteWindow.phase.${view.phase}`, { target: this.targetName(), reason });
  });
  protected readonly restorable = computed(() => this.view()?.phase === 'offscreen' && !!this.session().shape());

  readonly session = input.required<RemoteWindowSession>();
  readonly targetName = input.required<string>();
  /** 没有工具栏，画面就是整个窗口。 */
  readonly bare = input.required<boolean>();
  readonly reopenable = input.required<boolean>();
  /** 和那台 Mac 断线了，桌面正在自己重试。 */
  readonly retrying = input.required<boolean>();
  readonly reopen = output();
  /** 用户按了退出键，要把键盘交还桌面。 */
  readonly exit = output();

  constructor() {
    const lifetime = new AbortController();
    const observer = new ResizeObserver(() => this.measure());
    afterNextRender(() => observer.observe(this.stage().nativeElement));
    effect(onCleanup => {
      const field = this.keyboard()?.nativeElement;
      if (!field) return;
      const input = untracked(() => this.listen(field));
      this.input = input;
      const shown = new AbortController();
      onCleanup(() => {
        shown.abort();
        input.close();
        this.input = undefined;
        this.ink.set(null);
      });
      untracked(() => this.takeKeyboard(field, shown.signal));
    });
    effect(() => {
      if (this.view()?.phase !== 'live') untracked(() => this.overlay?.close());
    });
    this.followShape();
    this.followDesktopWindow();
    this.followDensity(lifetime.signal);
    inject(DestroyRef).onDestroy(() => {
      lifetime.abort();
      observer.disconnect();
      this.input?.close();
      this.overlay?.close();
      this.sync.close();
    });
  }

  /** 画一帧。窗口本身画在画布上；菜单画在单独的一层，可以伸到桌面窗口外面。 */
  draw(frame: VideoFrame, width: number, height: number, scene?: ScreenScene): void {
    const canvas = this.canvas().nativeElement;
    const before = this.shown();
    if (before?.scene !== scene || before?.size.width !== width || before.size.height !== height)
      this.shown.set({ size: { width, height }, ...(scene && { scene }) });
    const { scale, x, y, ...size } = scene ?? { scale: 1, x: 0, y: 0, width, height };
    const [w, h] = [Math.round(size.width * scale), Math.round(size.height * scale)];
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) return;
    context.drawImage(frame, Math.round(-x * scale), Math.round(-y * scale), w, h, 0, 0, w, h);
    if (this.bare() && scene) this.coverLights(context, scale);
    if (!scene) return;
    this.overlay ??= new RemotePopup(this.popup().nativeElement, () => this.origin());
    this.overlay.draw(frame, scene);
  }

  /** 菜单里的「发送按键」。 */
  sendCommand(code: string): void {
    this.input?.pressKey(code, COMMAND);
  }

  focusKeyboard(): boolean {
    const field = this.keyboard()?.nativeElement;
    field?.focus({ preventScroll: true });
    return !!field;
  }

  private listen(field: HTMLTextAreaElement): RemoteInput {
    const surfaces = [this.canvas().nativeElement, this.popup().nativeElement];
    return new RemoteInput(
      { surfaces, strip: this.strip().nativeElement, field },
      {
        locate: event => this.locate(event),
        send: message => this.session().send(message),
        pressed: event => this.remember(event),
        composing: active => this.ink.set(active ? this.sample() : null),
        exit: () => this.exit.emit()
      }
    );
  }

  /**
   * 可以操作了：键盘直接交给它，和点开一个本机应用一样。用户这时在别的窗口或开着的面板里就不抢，
   * 等焦点回到这个窗口本身再交。
   */
  private takeKeyboard(field: HTMLTextAreaElement, signal: AbortSignal): void {
    const frame = field.closest<HTMLElement>('.win');
    const active = document.activeElement ?? document.body;
    // 面板里的按钮被禁用时，焦点会暂时不在任何元素上，用户其实还在面板里。
    const free = active === document.body ? !this.popover.isOpen() : frame?.contains(active);
    if (free && this.wm.focused() === this.window) return field.focus({ preventScroll: true });
    frame?.addEventListener('focusin', ({ target }) => target === frame && field.focus({ preventScroll: true }), {
      once: true,
      signal
    });
  }

  private origin(): { left: number; top: number; zoom: number } {
    const { left, top } = this.canvas().nativeElement.getBoundingClientRect();
    return { left, top, zoom: this.place().zoom };
  }

  /** 页面上的一点在远程窗口的哪里（点，从窗口左上角算）。菜单可能为了放得下而挪过。 */
  private pointAt({ clientX, clientY, target }: MouseEvent): { readonly x: number; readonly y: number } {
    if (this.overlay && target === this.popup().nativeElement) return this.overlay.pointAt(clientX, clientY);
    const { left, top, zoom } = this.origin();
    return { x: (clientX - left) / zoom, y: (clientY - top) / zoom };
  }

  private locate(event: MouseEvent): LocatedPoint {
    const { x, y } = this.pointAt(event);
    const scene = this.scene();
    if (!scene) return { frame: 0, x: 0, y: 0, inside: false };
    const inside =
      event.target === this.popup().nativeElement || (x >= 0 && y >= 0 && x < scene.width && y < scene.height);
    return {
      frame: this.session().frame(),
      x: (x - scene.x) * scene.scale,
      y: (y - scene.y) * scene.scale,
      inside
    };
  }

  private remember(event: MouseEvent): void {
    const { x, y } = this.pointAt(event);
    this.clicked.set([Math.max(0, x), Math.max(0, y - LINE / 2), 1, LINE]);
  }

  /** 远程窗口自己的三颗按钮和它们的底衬被桌面窗口的盖住；先用正下方那一行的颜色把它们抹掉，免得从边上露出来。 */
  private coverLights(context: CanvasRenderingContext2D, scale: number): void {
    const [first] =
      this.session()
        .shape()
        ?.buttons.filter(button => button !== null) ?? [];
    if (!first) return;
    const { width, height } = this.lights();
    const [x, y] = [(first[0] - LIGHTS_EDGE) * scale, (first[1] - LIGHTS_EDGE) * scale];
    const [w, h] = [(width + LIGHTS_EDGE * 2) * scale, (height + LIGHTS_EDGE * 2) * scale];
    context.drawImage(context.canvas, x, y + h + 1, w, 1, x, y, w, h);
  }

  /** 光标右边那一竖条里最多的颜色就是底色；字色按底色的深浅取黑或白。 */
  private sample(): Ink {
    const canvas = this.canvas().nativeElement;
    const scene = this.scene();
    const caret = this.session().caret();
    const pixels =
      scene && caret ?
        canvas
          .getContext('2d', { alpha: false })
          ?.getImageData(
            Math.min(canvas.width - 1, Math.round((caret[0] + caret[2] + 1) * scene.scale)),
            Math.round(caret[1] * scene.scale),
            1,
            Math.max(1, Math.round(caret[3] * scene.scale))
          ).data
      : undefined;
    if (!pixels) return { text: 'var(--txt)', paper: 'var(--win)' };
    const counts = new Map<string, number>();
    for (let index = 0; index < pixels.length; index += 4) {
      const color = pixels.slice(index, index + 3).join(' ');
      counts.set(color, (counts.get(color) ?? 0) + 1);
    }
    const [paper] = [...counts].reduce((best, next) => (next[1] > best[1] ? next : best));
    const [red, green, blue] = paper.split(' ').map(Number);
    const bright = red * 0.299 + green * 0.587 + blue * 0.114 > 140;
    return { text: bright ? '#111' : '#f5f5f5', paper: `rgb(${paper})` };
  }

  private measure(): void {
    const { clientWidth: width, clientHeight: height } = this.stage().nativeElement;
    if (!width || !height) return;
    this.room.set({ width, height });
    if (this.bare()) this.sync.resized({ width, height });
  }

  /** 没有工具栏时两边的大小保持一致；换回工具栏就恢复成普通窗口。 */
  private followShape(): void {
    const { minWidth, minHeight } = this.window;
    let following = false;
    effect(() => {
      const shape = this.bare() ? this.session().shape() : null;
      untracked(() => {
        if (shape) {
          if (!following) {
            this.window.minWidth = MIN_WIDTH;
            this.window.minHeight = MIN_HEIGHT;
          }
          following = true;
          this.window.radius.set(this.corner());
          this.sync.reported(shape, shape.resizable, shape.asked);
        } else if (following && !this.window.closing()) {
          following = false;
          this.sync.close();
          this.window.radius.set(null);
          Object.assign(this.window, { minWidth, minHeight });
          const { width, height } = this.window.box();
          if (width < minWidth || height < minHeight)
            this.window.frame?.resizeTo(Math.max(width, minWidth), Math.max(height, minHeight));
        }
      });
    });
  }

  /** 桌面窗口最小化、还原时，远程窗口跟着做；拖动缩放把手时，等松手再对齐。 */
  private followDesktopWindow(): void {
    let minimized = this.window.minimized();
    effect(() => {
      const next = this.window.minimized();
      untracked(() => {
        if (next === minimized) return;
        minimized = next;
        const shape = this.session().shape();
        if (shape?.minimizable) this.session().arrange({ action: next ? 'minimize' : 'restore' });
      });
    });
    effect(() => {
      const resizing = this.window.resizing();
      untracked(() => this.sync.hold(resizing));
    });
    let opened: unknown;
    effect(() => {
      const view = this.view();
      const ready = this.session().shape();
      untracked(() => {
        // 打开的窗口本来就收着（微信关掉主窗口也是这样）：替用户还原一次，之后再收起就是有意的了。
        if (!view || !ready || opened === view.window) return;
        opened = view.window;
        if (view.phase === 'offscreen') this.session().arrange({ action: 'restore' });
      });
    });
  }

  /** 浏览器移到像素密度不同的显示器时不一定触发 resize；每次变化后换成新的密度继续听。 */
  private followDensity(signal: AbortSignal): void {
    this.density.set(devicePixelRatio);
    const query = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
    query.addEventListener('change', () => this.followDensity(signal), { once: true, signal });
  }
}
