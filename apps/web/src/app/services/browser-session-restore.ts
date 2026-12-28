import { type IRepository } from '@aiao/rx';
import { DestroyRef, InjectionToken, Service, inject, signal } from '@angular/core';

import { DesktopData, keyIs } from '../data/desktop-data';
import { Preferences } from '../data/preferences';
import { SystemPreference } from '../data/system-preference.entity';
import { LifecycleSource, browserLifecycle } from '../data/tab-sync';
import type { ActiveTabLease, TabStorage, WindowRecord } from './window-layout-model';
import {
  ACTIVE_TAB_LEASE_VERSION,
  ResumeLayout,
  WINDOW_ACTIVE_PREFIX,
  WINDOW_RESUME_KEY,
  WINDOW_RESUME_VERSION,
  activeTabKey,
  parseActiveTabLease,
  tabSessionId
} from './window-layout-model';

/** 浏览器会话恢复使用的会话存储；取不到时不使用共享的标签页标识。 */
export const TAB_STORAGE = new InjectionToken<TabStorage | null>('TAB_STORAGE', {
  providedIn: 'root',
  factory: () => {
    try {
      return sessionStorage;
    } catch {
      return null;
    }
  }
});

/** 原生宿主只有一个桌面会话，标识独立于 WebView 的临时存储。 */
export const DESKTOP_LAYOUT_SESSION_ID = new InjectionToken<string>('DESKTOP_LAYOUT_SESSION_ID');

/** 浏览器页面生命周期，单测用替身注入。 */
export const BROWSER_SESSION_LIFECYCLE = new InjectionToken<LifecycleSource | undefined>('BROWSER_SESSION_LIFECYCLE', {
  providedIn: 'root',
  factory: browserLifecycle
});

/** 用户在页面里的操作：打开标签页时焦点事件可能早于监听，不能只靠它判断用户在用哪个标签页。 */
const INPUT_EVENTS = ['pointerdown', 'keydown'] as const;

/** 连续操作时隔多久重新标记一次活跃（毫秒）：一直在用的标签页被别的标签页抢先后，靠它拿回来。 */
const INPUT_ACTIVE_INTERVAL = 10_000;

/** 隔多久看一次焦点有没有回到本页（毫秒）。 */
const FOCUS_CHECK_INTERVAL = 1000;

const ALL = { combinator: 'and' as const, rules: [] };

type PreferenceRow = InstanceType<typeof SystemPreference>;
type PreferenceRepository = IRepository<typeof SystemPreference>;

/** 桌面启动时决定恢复来源和是否能更新浏览器会话快照。 */
export interface BrowserSessionRestorePlan {
  readonly available: boolean;
  readonly tabId: string | null;
  readonly resume: unknown | undefined;
  readonly canPublish: boolean;
}

/**
 * 浏览器级最近工作区快照和活跃标签页租约的协调器。
 *
 * 租约算不算数，只看那个标签页的页面还在不在（{@link TabSync.openTabs}）。关闭时不写「已释放」：浏览器退出时页面随即消失，
 * 这次写库多半来不及完成；复制出来的标签页与原页共用一份租约，写成了反而会把还开着的原页当成已关闭。
 * 也不靠定时续期：后台页面的定时器会被浏览器放慢，开着的标签页会被当成已关闭。
 */
@Service({ autoProvided: false })
export class BrowserSessionRestore {
  private readonly data = inject(DesktopData);
  private readonly preferences = inject(Preferences);
  private readonly storage = inject(TAB_STORAGE);
  private readonly lifecycle = inject(BROWSER_SESSION_LIFECYCLE);
  private readonly tabIdValue = inject(DESKTOP_LAYOUT_SESSION_ID, { optional: true }) ?? this.openTab();
  private readonly destroyRef = inject(DestroyRef);
  private prepared: Promise<BrowserSessionRestorePlan> | null = null;
  private queue: Promise<void> = Promise.resolve();
  /** 本页「还开着」的登记，创建时就发起：数据库要排队启动，别的标签页可能先准备好，不能让它以为本页已经关了。 */
  private readonly registered: Promise<void>;
  private readonly activationsState = signal(0);
  private closing = false;
  private closed = false;
  /** 准备失败：不知道库里有什么，本页不恢复，也不写租约和快照，免得默认窗口盖掉没读到的旧快照。 */
  private failed = false;
  private publishAllowed = false;
  private activeAt = 0;
  /** 排队中、还没轮到写的快照：再有新的就直接换掉它，磁盘锁被占得久也不逐份写已经过时的。 */
  private pendingResume: { windows: readonly WindowRecord[]; readonly written: Promise<void> } | null = null;

  /** 本页成为活跃来源的次数；每次变化后，保存方把当前窗口发布成最近工作区（窗口可能一直没变）。 */
  readonly activations = this.activationsState.asReadonly();

  /** 本标签页的会话标识；会话存储不可用时为 `null`。 */
  get tabId(): string | null {
    return this.tabIdValue;
  }

  constructor() {
    this.registered = this.tabIdValue === null ? Promise.resolve() : this.data.tabs.markOpen(this.tabIdValue);
    /* 登记失败由 prepare 处理（不恢复、也不发布），这里只避免它成为未处理的拒绝。 */
    this.registered.catch(() => undefined);
    this.listenLifecycle();
    this.destroyRef.onDestroy(() => void this.close());
  }

  /** 页面是否已经收到不可恢复的 `pagehide`。 */
  isClosing(): boolean {
    return this.closing;
  }

  /**
   * 登记本标签页并领取一次浏览器恢复权。
   * 当前标签页已有布局时永远优先使用它；没有布局时只有没有其他活跃标签页才会拿到共享快照。
   */
  prepare(hasOwnLayout: boolean): Promise<BrowserSessionRestorePlan> {
    return (this.prepared ??= this.prepareOnce(hasOwnLayout));
  }

  /** 用户用到了本页（页面获得焦点、带着焦点变为可见，或有了操作）：更新活跃来源，之后的保存可以成为最近工作区。 */
  markActive(): void {
    if (this.closing || this.tabIdValue === null) return;
    this.activeAt = Date.now();
    this.publishAllowed = true;
    /* 更早排队的快照写在这次租约之前，可能因为本页还不是最近活跃的而放弃；之后的快照不能并进它。 */
    this.pendingResume = null;
    /* 准备开始之前不写库，`prepare` 会把活跃时间写进租约；准备途中的排在它后面再写一次。 */
    if (this.prepared) void this.enqueue(() => this.touchLease());
    this.activationsState.update(count => count + 1);
  }

  /** 保存完整窗口快照；单行偏好更新保证不会出现半条窗口列表。 */
  saveResume(windows: readonly WindowRecord[]): Promise<void> {
    if (!this.prepared || this.failed || this.tabIdValue === null || !this.publishAllowed) return Promise.resolve();
    if (this.pendingResume) {
      this.pendingResume.windows = windows;
      return this.pendingResume.written;
    }
    /* 轮到写的时候才取内容，取走之后的新快照另排一份；没轮到写就出错的也要让出位置。 */
    const take = (): readonly WindowRecord[] => {
      if (this.pendingResume === pending) this.pendingResume = null;
      return pending.windows;
    };
    const written = this.enqueue(() => this.writeResume(take).finally(take));
    const pending = { windows, written };
    this.pendingResume = pending;
    return written;
  }

  /** 页面关闭：不再接受新的保存，已排队的写完为止。 */
  close(): Promise<void> {
    this.closed = true;
    this.closing = true;
    this.publishAllowed = false;
    return this.queue;
  }

  private async prepareOnce(hasOwnLayout: boolean): Promise<BrowserSessionRestorePlan> {
    const tabId = this.tabIdValue;
    if (tabId === null) return { available: false, tabId: null, resume: undefined, canPublish: false };
    try {
      await this.preferences.ready;
      /* 登记生效后才写租约：别的标签页看到本页写的租约时，一定也看得到本页还开着。 */
      await this.registered;
      const result = await this.data.tabs.exclusive(async () => {
        const repository = await this.data.repository(SystemPreference);
        const rows = (await repository.find({ where: ALL })) as PreferenceRow[];
        const now = Date.now();
        const leases = await this.activeLeases(rows);
        const own = leases.find(lease => lease.tabId === tabId);
        const otherActive = leases.some(lease => lease.tabId !== tabId);
        /* 旁边有别的标签页时，刚打开还没用过的本页不算最近活跃，否则原来的标签页不能再保存，本页又没有可保存的。 */
        const activated = this.publishAllowed;
        this.publishAllowed ||= hasOwnLayout || !otherActive;
        const resume =
          !hasOwnLayout && !otherActive ? rows.find(row => row.key === WINDOW_RESUME_KEY)?.value : undefined;
        /* 没人用过的本页只沿用已有的活跃时间：用当前时间会排到用户正在用的标签页前面。 */
        if (!activated) this.activeAt = own?.lastActiveAt ?? resumeActiveAt(resume) ?? 0;
        await this.writeLease(repository, {
          version: ACTIVE_TAB_LEASE_VERSION,
          tabId,
          updatedAt: now,
          lastActiveAt: this.activeAt
        });
        return { resume, canPublish: this.publishAllowed };
      });
      return { available: true, tabId, resume: result.resume, canPublish: result.canPublish };
    } catch {
      this.failed = true;
      return { available: false, tabId: this.tabIdValue, resume: undefined, canPublish: false };
    }
  }

  private listenLifecycle(): void {
    const source = this.lifecycle;
    if (!source) return;
    let focused = source.hasFocus();
    const onFocus = (): void => {
      focused = true;
      this.markActive();
    };
    /*
     * 焦点回到内嵌应用的 iframe 里时，桌面页收不到 focus，iframe 里的点击和按键也传不过来，变为可见的那一刻又还没有焦点，
     * 所以定时看一次。别的浏览器窗口移开、本页只是露出来时一直没有焦点，不会算成活跃。
     */
    const checkFocus = (): void => {
      const now = source.visibilityState === 'visible' && source.hasFocus();
      if (now && !focused) this.markActive();
      focused = now;
    };
    const focusTimer = setInterval(checkFocus, FOCUS_CHECK_INTERVAL);
    /* 普通加载也有 pageshow，在后台打开的标签页同样收到，不能当成用户在用；只认从往返缓存回来的。 */
    const onPageShow = (event: { readonly persisted?: boolean }): void => {
      if (event.persisted) this.markActive();
    };
    const onPageHide = (event: { readonly persisted?: boolean }): void => {
      if (!event.persisted) this.closing = true;
    };
    source.addEventListener('focus', onFocus);
    source.addEventListener('visibilitychange', checkFocus);
    source.addEventListener('pageshow', onPageShow);
    source.addEventListener('pagehide', onPageHide);
    let inputAt = Number.NEGATIVE_INFINITY;
    const onInput = (): void => {
      const now = Date.now();
      if (now - inputAt < INPUT_ACTIVE_INTERVAL) return;
      inputAt = now;
      this.markActive();
    };
    INPUT_EVENTS.forEach(type => source.addEventListener(type, onInput));
    this.destroyRef.onDestroy(() => {
      INPUT_EVENTS.forEach(type => source.removeEventListener(type, onInput));
      source.removeEventListener('focus', onFocus);
      clearInterval(focusTimer);
      source.removeEventListener('visibilitychange', checkFocus);
      source.removeEventListener('pageshow', onPageShow);
      source.removeEventListener('pagehide', onPageHide);
    });
  }

  private async touchLease(): Promise<void> {
    /* 准备途中的活跃要等准备有了结果：准备失败的本页不能留下租约，否则它自己不发布，还挡住别的标签页。 */
    await this.prepared;
    const tabId = this.tabIdValue;
    if (tabId === null || this.closed || this.failed) return;
    await this.data.tabs.exclusive(async () => {
      const repository = await this.data.repository(SystemPreference);
      await this.writeLease(repository, {
        version: ACTIVE_TAB_LEASE_VERSION,
        tabId,
        updatedAt: Date.now(),
        lastActiveAt: this.activeAt
      });
    });
  }

  private async writeResume(take: () => readonly WindowRecord[]): Promise<void> {
    const tabId = this.tabIdValue;
    if (tabId === null) return;
    await this.data.tabs.exclusive(async () => {
      const windows = take();
      const repository = await this.data.repository(SystemPreference);
      const rows = (await repository.find({ where: ALL })) as PreferenceRow[];
      const now = Date.now();
      const winner = (await this.activeLeases(rows)).sort(compareLeases).at(-1);
      if (winner && winner.tabId !== tabId) return;
      const existing = rows.find(row => row.key === WINDOW_RESUME_KEY)?.value;
      if (isResumeNewer(existing, this.activeAt, tabId)) return;
      const resume: ResumeLayout = {
        version: WINDOW_RESUME_VERSION,
        updatedAt: now,
        activeAt: this.activeAt,
        sourceTabId: tabId,
        windows
      };
      await this.writePreference(repository, WINDOW_RESUME_KEY, resume);
      this.data.tabs.notify('preferences');
    });
  }

  private writeLease(repository: PreferenceRepository, lease: ActiveTabLease): Promise<void> {
    return this.writePreference(repository, activeTabKey(lease.tabId), lease);
  }

  private async writePreference(repository: PreferenceRepository, key: string, value: unknown): Promise<void> {
    const [existing] = await repository.find({ where: keyIs(key), limit: 1 });
    if (existing) await repository.update(existing, { value });
    else await repository.create(this.data.instantiate(SystemPreference, { key, value }));
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private openTab(): string | null {
    if (!this.storage) return null;
    try {
      return tabSessionId(this.storage);
    } catch {
      return null;
    }
  }

  /** 仍然算数的租约：那个标签页的页面还在。 */
  private async activeLeases(rows: readonly PreferenceRow[]): Promise<ActiveTabLease[]> {
    const open = await this.data.tabs.openTabs();
    return rows
      .filter(row => row.key.startsWith(WINDOW_ACTIVE_PREFIX))
      .map(row => parseActiveTabLease(row.value))
      .filter(lease => lease !== null)
      .filter(lease => open.has(lease.tabId));
  }
}

function compareLeases(a: ActiveTabLease, b: ActiveTabLease): number {
  return a.lastActiveAt - b.lastActiveAt || a.tabId.localeCompare(b.tabId);
}

/** 快照记下的活跃时间；没有快照或读不懂时为 `undefined`。 */
function resumeActiveAt(raw: unknown): number | undefined {
  if (typeof raw !== 'object' || raw === null || !('activeAt' in raw)) return undefined;
  return typeof raw.activeAt === 'number' && Number.isFinite(raw.activeAt) ? raw.activeAt : undefined;
}

function isResumeNewer(raw: unknown, activeAt: number, tabId: string): boolean {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
  const value = raw as Record<string, unknown>;
  const version = value['version'];
  if (typeof version === 'number' && Number.isFinite(version) && version > WINDOW_RESUME_VERSION) return true;
  if (version !== WINDOW_RESUME_VERSION) return false;
  const existingAt = value['activeAt'];
  const existingTab = value['sourceTabId'];
  return (
    typeof existingAt === 'number' &&
    Number.isFinite(existingAt) &&
    (existingAt > activeAt || (existingAt === activeAt && typeof existingTab === 'string' && existingTab > tabId))
  );
}
