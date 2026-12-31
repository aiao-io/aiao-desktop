import { shareable } from './screen-policy.mjs';

const MAX_APPS = 64;
/** 随应用清单一起给的小图标，和单独取的大图标（像素）。 */
const CATALOG_ICON = 48;
const LARGE_ICON = 128;
/** 一个桌面同时最多看这么多个窗口：每个都要占一路采集和一个编码器。 */
export const MAX_VIEWS = 8;

/** 桌面只会看到这几个原因，不带窗口标题或系统错误正文。 */
export class ScreenError extends Error {
  constructor(code) {
    super(`Screen sharing refused: ${code}`);
    this.name = 'ScreenError';
    this.code = code;
  }
}

/**
 * 被控端的远程窗口授权（ADESK-US-220，D-36）。只有本机操作者能开启、选应用和关闭。开启后没有时限；授权只在内存里，
 * 撤销配对、网关停止或电脑重启后都回到关闭。`host` 是采集端，它给出的应用和窗口在这里再按授权过滤一遍。
 */
export function createScreenShare(host) {
  const watchers = new Set();
  let grant;
  let reason = 'off';
  /** 正在看的窗口；都属于同一个桌面。 */
  const views = new Set();
  let closed = false;
  /** 被停止过几次；开启途中它变了，这次开启就作废。 */
  let stops = 0;

  const state = () =>
    grant ? { enabled: true, mode: grant.control ? 'control' : 'view' } : { enabled: false, reason };

  function notify() {
    const next = state();
    for (const watcher of watchers) watcher(next);
  }

  function revoke(cause) {
    if (!grant) return false;
    const { lifetime } = grant;
    grant = undefined;
    reason = cause;
    lifetime.abort(cause);
    return true;
  }

  function disable(cause = 'stopped') {
    stops += 1;
    if (revoke(cause)) notify();
  }

  const listed = rows => rows.filter(row => shareable(row.id)).map(({ id, name }) => ({ id, name }));
  const apps = async () => listed(await host.apps());
  /** 按应用标识或文件路径认应用，不能共享的不返回。没有运行的也认得，打开时再启动。 */
  const describe = async wanted => listed(await host.describe(wanted));

  const chosen = apps => Array.isArray(apps) && apps.length > 0 && apps.length <= MAX_APPS;
  /** 图标取不到不影响共享。 */
  const iconsOf = ids => host.icons(ids, CATALOG_ICON).catch(() => ({}));

  /** `control` 为真才允许鼠标和键盘，要另有 macOS「辅助功能」授权；缺了就不开启，不悄悄降成只看。 */
  async function enable({ apps: ids, control = false } = {}) {
    if (!chosen(ids) || typeof control !== 'boolean') return { error: 'invalid' };
    const before = stops;
    let known;
    let permitted;
    let controllable;
    try {
      [known, permitted, controllable] = await Promise.all([
        describe({ apps: ids }),
        host.check(),
        !control || host.checkInput()
      ]);
    } catch {
      return { error: 'unavailable' };
    }
    if (closed) return { error: 'unavailable' };
    if (stops !== before) return { error: 'stopped' };
    const names = new Map(known.map(({ id, name }) => [id, name]));
    if (!ids.every(id => names.has(id))) return { error: 'invalid' };
    if (!permitted) return { error: 'permission' };
    if (!controllable) return { error: 'accessibility' };
    const icons = await iconsOf([...new Set(ids)]);
    if (closed || stops !== before) return { error: closed ? 'unavailable' : 'stopped' };
    revoke('stopped');
    grant = {
      apps: new Map(ids.map(id => [id, names.get(id)])),
      icons,
      control,
      lifetime: new AbortController()
    };
    notify();
    return {};
  }

  /**
   * 开启期间本人增减应用：立即生效，正在看的窗口不断开；拿掉的应用的窗口当场结束。
   * 只看和可操作之间不能这样改，要重新开启。
   */
  async function adjust({ apps: ids } = {}) {
    const active = grant;
    if (!active) return { error: 'stopped' };
    if (!chosen(ids)) return { error: 'invalid' };
    /* 只核对新加的：拿掉一个应用不能因为名单里另一个已经卸载而失败。 */
    const added = ids.filter(id => !active.apps.has(id));
    const names = new Map(active.apps);
    try {
      if (added.length) for (const { id, name } of await describe({ apps: added })) names.set(id, name);
    } catch {
      return { error: 'unavailable' };
    }
    if (!ids.every(id => names.has(id))) return { error: 'invalid' };
    const icons = added.length ? { ...active.icons, ...(await iconsOf(added)) } : active.icons;
    if (grant !== active) return { error: 'stopped' };
    Object.assign(active, { apps: new Map(ids.map(id => [id, names.get(id)])), icons });
    for (const view of [...views]) if (!active.apps.has(view.bundleId)) view.end('refused');
    notify();
    return {};
  }

  /** 桌面点了一个没有窗口的应用：启动它，或请它打开窗口。这算操作，只看时不行。 */
  async function launch(id) {
    const active = grant;
    if (!active) throw new ScreenError('off');
    if (!active.control || !active.apps.has(id) || !shareable(id)) throw new ScreenError('refused');
    try {
      await host.open(id);
    } catch {
      throw new ScreenError('unavailable');
    }
  }

  /** 桌面显示大图标用；一次只给一个，不把连接堵住。 */
  async function icon(id) {
    const active = grant;
    if (!active) throw new ScreenError('off');
    if (!active.apps.has(id)) throw new ScreenError('refused');
    const icons = await host.icons([id], LARGE_ICON).catch(() => ({}));
    return icons[id];
  }

  /**
   * 采集端出错时先看是不是屏幕录制授权被撤了：是就关闭并写明原因，不留一个打不开的「已开启」。
   * 查不出授权时不下结论，本人的开启照旧。
   */
  async function failed() {
    const permitted = await host.check().catch(() => true);
    if (!permitted) disable('permission');
    return new ScreenError(grant ? 'unavailable' : 'off');
  }

  async function windows() {
    const active = grant;
    if (!active) throw new ScreenError('off');
    let rows;
    try {
      rows = await host.windows([...active.apps.keys()]);
    } catch {
      throw await failed();
    }
    if (grant !== active) throw new ScreenError('off');
    return rows.filter(row => active.apps.has(row.app) && shareable(row.app));
  }

  /** 打开前重新核对：窗口仍属于所选应用才放行，编号由采集端现查，不信桌面传来的应用名。 */
  async function find(id) {
    const window = (await windows()).find(row => row.id === id);
    if (!window) throw new ScreenError('refused');
    return { window, signal: grant.lifetime.signal };
  }

  /**
   * 开始向一个桌面送画面。同一时间只有一个桌面能看，由 `desktop`（它的配对）区分：换了桌面，或者同一个窗口再开一次，
   * 新的顶替旧的；同一个桌面可以同时看几个窗口，到上限时顶替最早的。
   * 只有开启为「可操作」时才给 `input` 和 `arrange`。
   */
  function view({ window, origin, desktop }, sink) {
    for (const other of [...views]) if (other.desktop !== desktop || other.id === window.id) other.end('replaced');
    if (views.size >= MAX_VIEWS) [...views][0].end('replaced');
    const finish = cause => {
      if (!views.delete(entry)) return;
      capture.close();
      sink.ended(cause);
    };
    const entry = { id: window.id, origin, desktop, app: window.appName, bundleId: window.app, end: finish };
    views.add(entry);
    const live =
      run =>
      (...values) =>
        views.has(entry) && run(...values);
    const capture = host.capture(
      { window: window.id, app: window.app, control: !!grant?.control },
      {
        frame: live(sink.frame),
        status: live(sink.status),
        blocked: live(sink.blocked),
        shape: live(sink.shape),
        ended: live(cause => {
          finish(cause);
          // 本人用 macOS 菜单栏停止了共享：不能让桌面马上又打开。
          if (cause === 'stopped') disable('stopped');
          if (cause === 'unavailable') void failed();
        })
      }
    );
    const operate = grant?.control ? { input: capture.input, arrange: capture.arrange } : {};
    return { ack: capture.ack, refresh: capture.refresh, ...operate, end: finish };
  }

  return {
    state,
    apps,
    installed: async () => listed(await host.installed()),
    describe,
    /** 给被控端界面用：应用图标，按标识取。 */
    icons: (ids, size) => host.icons(ids.filter(shareable), size),
    enable,
    adjust,
    disable,
    launch,
    icon,
    /** 换票据之后本人可能刚把这个应用拿掉，接入时再核对一次。 */
    permits: app => !!grant?.apps.has(app),
    windows,
    catalog: () => {
      const active = grant;
      return active ? [...active.apps].map(([id, name]) => ({ id, name, icon: active.icons[id] })) : [];
    },
    find,
    view,
    check: () => host.check(),
    checkInput: () => host.checkInput(),
    request: () => host.request(),
    requestInput: () => host.requestInput(),
    /** 给被控端界面用：谁在看，看的是哪些应用。 */
    viewer() {
      const [first] = views;
      return first ? { origin: first.origin, app: [...new Set([...views].map(({ app }) => app))].join('、') } : null;
    },
    watch(watcher) {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    /** 网关停止：授权当场结束，桌面收到单独的原因，再等采集端退出。 */
    async close() {
      closed = true;
      disable('shutdown');
      await host.close();
    }
  };
}
