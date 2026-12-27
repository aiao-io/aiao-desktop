import { shareable } from './screen-policy.mjs';

/** 本人可选的开启时长（小时，D-36）。 */
export const SCREEN_HOURS = [1, 4, 8];
const HOUR_MS = 3_600_000;
const EXPIRY_CHECK_MS = 500;
/** 两个时钟的正常误差；超过它就当作有人把电脑的时间往回拨了。 */
const CLOCK_DRIFT_MS = 1000;
const MAX_APPS = 64;

/** 桌面只会看到这几个原因，不带窗口标题或系统错误正文。 */
export class ScreenError extends Error {
  constructor(code) {
    super(`Screen sharing refused: ${code}`);
    this.name = 'ScreenError';
    this.code = code;
  }
}

/**
 * 被控端的远程窗口授权（ADESK-US-220，D-36）。只有本机操作者能开启、选应用和关闭；授权只在内存里，
 * 撤销配对、网关停止或电脑重启后都回到关闭。`host` 是采集端，它给出的应用和窗口在这里再按授权过滤一遍。
 * `uptime` 是不会倒退的时钟（毫秒），只用来发现墙上时钟被往回拨。
 */
export function createScreenShare(host, now = Date.now, uptime = () => performance.now()) {
  const watchers = new Set();
  let grant;
  let reason = 'off';
  let viewer;
  let closed = false;
  /** 被停止过几次；开启途中它变了，这次开启就作废。到期不算：那是上一次开启自己结束。 */
  let stops = 0;

  /**
   * 到期按墙上时钟判断：电脑睡眠期间计时器会停，醒来后不能多给时间。
   * 墙上时钟被往回拨时，按另一个时钟算出的剩余时间提前到期时刻，同样不能多给。
   */
  function current() {
    if (!grant) return undefined;
    const latest = Math.round(now() + grant.until - uptime());
    if (latest < grant.expiresAt - CLOCK_DRIFT_MS) grant.expiresAt = latest;
    if (now() >= grant.expiresAt) disable('expired');
    return grant;
  }

  function state() {
    const active = current();
    return active ? { enabled: true, mode: 'view', expiresAt: active.expiresAt } : { enabled: false, reason };
  }

  function notify() {
    const next = state();
    for (const watcher of watchers) watcher(next);
  }

  function revoke(cause) {
    if (!grant) return false;
    const { lifetime, timer } = grant;
    grant = undefined;
    reason = cause;
    clearInterval(timer);
    lifetime.abort(cause);
    return true;
  }

  function disable(cause = 'stopped') {
    if (cause !== 'expired') stops += 1;
    if (revoke(cause)) notify();
  }

  async function apps() {
    return (await host.apps()).filter(row => shareable(row.id)).map(({ id, name }) => ({ id, name }));
  }

  async function enable({ hours, apps: chosen } = {}) {
    if (!SCREEN_HOURS.includes(hours) || !Array.isArray(chosen) || !chosen.length || chosen.length > MAX_APPS)
      return { error: 'invalid' };
    const before = stops;
    let listed;
    let permitted;
    try {
      [listed, permitted] = await Promise.all([apps(), host.check()]);
    } catch {
      return { error: 'unavailable' };
    }
    if (closed) return { error: 'unavailable' };
    if (stops !== before) return { error: 'stopped' };
    const names = new Map(listed.map(({ id, name }) => [id, name]));
    if (!chosen.every(id => names.has(id))) return { error: 'invalid' };
    if (!permitted) return { error: 'permission' };
    const icons = (await host.icons?.([...new Set(chosen)]).catch(() => ({}))) ?? {};
    if (closed || stops !== before) return { error: closed ? 'unavailable' : 'stopped' };
    revoke('stopped');
    grant = {
      apps: new Map(chosen.map(id => [id, names.get(id)])),
      icons,
      expiresAt: now() + hours * HOUR_MS,
      until: uptime() + hours * HOUR_MS,
      lifetime: new AbortController(),
      timer: setInterval(current, EXPIRY_CHECK_MS).unref()
    };
    notify();
    return {};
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
    const active = current();
    if (!active) throw new ScreenError('off');
    let rows;
    try {
      rows = await host.windows([...active.apps.keys()]);
    } catch {
      throw await failed();
    }
    if (current() !== active) throw new ScreenError('off');
    return rows.filter(row => active.apps.has(row.app) && shareable(row.app));
  }

  /** 打开前重新核对：窗口仍属于所选应用才放行，编号由采集端现查，不信桌面传来的应用名。 */
  async function find(id) {
    const window = (await windows()).find(row => row.id === id);
    if (!window) throw new ScreenError('refused');
    return { window, signal: grant.lifetime.signal };
  }

  /** 开始向一个桌面送画面；同一时间只有一个，新的顶替旧的。 */
  function view({ window, origin }, sink) {
    viewer?.end('replaced');
    const finish = cause => {
      if (viewer !== entry) return;
      viewer = undefined;
      capture.close();
      sink.ended(cause);
    };
    const entry = { origin, app: window.appName, end: finish };
    viewer = entry;
    const live = run => value => viewer === entry && run(value);
    const capture = host.capture(
      { window: window.id, app: window.app },
      {
        frame: live(sink.frame),
        status: live(sink.status),
        ended: live(cause => {
          finish(cause);
          // 本人用 macOS 菜单栏停止了共享：不能让桌面马上又打开。
          if (cause === 'stopped') disable('stopped');
          if (cause === 'unavailable') void failed();
        })
      }
    );
    return { ack: capture.ack, refresh: capture.refresh, end: finish };
  }

  return {
    state,
    apps,
    enable,
    disable,
    windows,
    catalog: () => {
      const active = current();
      return active ? [...active.apps].map(([id, name]) => ({ id, name, icon: active.icons[id] })) : [];
    },
    find,
    view,
    check: () => host.check(),
    request: () => host.request(),
    /** 给被控端界面用：已开启的应用名称。 */
    shared: () => (current() ? [...grant.apps.values()] : []),
    viewer: () => (viewer ? { origin: viewer.origin, app: viewer.app } : null),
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
