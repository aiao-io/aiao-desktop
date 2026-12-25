import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DesktopData } from '../data/desktop-data';
import { Preferences } from '../data/preferences';
import { SystemPreference } from '../data/system-preference.entity';
import { TabSync } from '../data/tab-sync';
import { configureServices } from '../testing/angular';
import { stubLocks } from '../testing/browser';
import { FakeDesktopData } from '../testing/fake-desktop-data';
import { FakeLifecycle, SilentChannel } from '../testing/fake-tab-sync';
import { BROWSER_SESSION_LIFECYCLE, BrowserSessionRestore, TAB_STORAGE } from './browser-session-restore';
import { WINDOW_RESUME_KEY, WindowRecord, activeTabKey, windowLayoutKey } from './window-layout-model';

const TAB = 'tab-aaaa-0001';
const OTHER_TAB = 'tab-bbbb-0002';
const NOW = Date.UTC(2026, 10, 13, 12, 0, 0);

const storage = (tabId = TAB) => ({
  getItem: (key: string) => (key === 'aiao-desktop:tab-id' ? tabId : null),
  setItem: vi.fn()
});

const record = (appId: WindowRecord['appId'] = 'notes'): WindowRecord => ({
  appId,
  name: appId,
  box: { left: 100, top: 80, width: 600, height: 400 },
  minimized: false,
  zoomed: false,
  options: {}
});

function setup(rows: readonly { readonly key: string; readonly value: unknown }[] = []) {
  stubLocks();
  const data = new FakeDesktopData();
  const table = data.table<{ id?: string; key: string; value: unknown }>(SystemPreference);
  table.seed(rows);
  const lifecycle = new FakeLifecycle();
  configureServices([
    BrowserSessionRestore,
    Preferences,
    { provide: DesktopData, useValue: data },
    { provide: TAB_STORAGE, useValue: storage() },
    { provide: BROWSER_SESSION_LIFECYCLE, useValue: lifecycle }
  ]);
  return { data, table, lifecycle, restore: TestBed.inject(BrowserSessionRestore) };
}

/** 另一个标签页此刻真的开着（只有租约、没有这个登记，说明它的页面已经不在了）。 */
const openOtherTab = (): Promise<void> => new TabSync({ channel: new SilentChannel() }).markOpen(OTHER_TAB);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('BrowserSessionRestore', () => {
  it('没有其他活跃标签页时领取最近工作区快照', async () => {
    const resume = {
      version: 1,
      updatedAt: NOW - 100,
      activeAt: NOW - 100,
      sourceTabId: OTHER_TAB,
      windows: [record()]
    };
    const ctx = setup([{ key: 'windows:resume', value: resume }]);

    await expect(ctx.restore.prepare(false)).resolves.toMatchObject({
      available: true,
      tabId: TAB,
      resume,
      canPublish: true
    });
    expect(ctx.table.rows.find(row => row.key === activeTabKey(TAB))?.value).toMatchObject({ tabId: TAB });
  });

  it('当前标签页已有布局时优先当前布局，不领取共享快照', async () => {
    const resume = { version: 1, updatedAt: NOW, activeAt: NOW, sourceTabId: OTHER_TAB, windows: [record()] };
    const ctx = setup([
      { key: windowLayoutKey(TAB), value: { version: 1, updatedAt: NOW, windows: [] } },
      { key: 'windows:resume', value: resume }
    ]);

    await expect(ctx.restore.prepare(true)).resolves.toMatchObject({ resume: undefined, canPublish: true });
  });

  it('存在其他活跃标签页时新标签页不重复领取共享快照', async () => {
    const resume = { version: 1, updatedAt: NOW, activeAt: NOW, sourceTabId: OTHER_TAB, windows: [record()] };
    const ctx = setup([
      { key: activeTabKey(OTHER_TAB), value: { version: 1, tabId: OTHER_TAB, updatedAt: NOW, lastActiveAt: NOW } },
      { key: 'windows:resume', value: resume }
    ]);
    await openOtherTab();

    await expect(ctx.restore.prepare(false)).resolves.toMatchObject({
      resume: undefined,
      canPublish: false
    });
  });

  it('页面已经不在的标签页不阻挡恢复：浏览器直接关掉时来不及释放租约', async () => {
    const resume = { version: 1, updatedAt: NOW, activeAt: NOW, sourceTabId: OTHER_TAB, windows: [record()] };
    const ctx = setup([
      { key: activeTabKey(OTHER_TAB), value: { version: 1, tabId: OTHER_TAB, updatedAt: NOW, lastActiveAt: NOW } },
      { key: 'windows:resume', value: resume }
    ]);

    await expect(ctx.restore.prepare(false)).resolves.toMatchObject({ resume, canPublish: true });
  });

  it('页面已经不在的标签页即使最近更活跃，也不挡住本页保存快照', async () => {
    const ctx = setup([
      {
        key: activeTabKey(OTHER_TAB),
        value: { version: 1, tabId: OTHER_TAB, updatedAt: NOW, lastActiveAt: NOW + 100 }
      }
    ]);
    await ctx.restore.prepare(false);
    await ctx.restore.saveResume([record('calculator')]);

    expect(ctx.table.rows.find(row => row.key === WINDOW_RESUME_KEY)?.value).toMatchObject({
      sourceTabId: TAB,
      windows: [{ appId: 'calculator' }]
    });
  });

  it('长时间在后台、很久没更新租约的标签页只要还开着，就照样阻挡：后台页面的定时器会被浏览器放慢', async () => {
    const resume = { version: 1, updatedAt: NOW, activeAt: NOW, sourceTabId: OTHER_TAB, windows: [record()] };
    const ctx = setup([
      {
        key: activeTabKey(OTHER_TAB),
        value: { version: 1, tabId: OTHER_TAB, updatedAt: NOW - 3_600_000, lastActiveAt: NOW - 3_600_000 }
      },
      { key: 'windows:resume', value: resume }
    ]);
    await openOtherTab();

    await expect(ctx.restore.prepare(false)).resolves.toMatchObject({ resume: undefined, canPublish: false });
  });

  it('一创建就登记本页开着，不等数据库启动完：别的标签页先准备好时，不会把本页留下的租约当成已关闭', async () => {
    const ctx = setup();
    await expect(ctx.data.tabs.openTabs()).resolves.toEqual(new Set([TAB]));
  });

  it('没被用过的新标签页不占最近活跃的位置，原来的标签页照常保存快照', async () => {
    const ctx = setup([
      {
        key: activeTabKey(OTHER_TAB),
        value: { version: 1, tabId: OTHER_TAB, updatedAt: NOW - 1000, lastActiveAt: NOW - 1000 }
      }
    ]);
    await openOtherTab();
    await ctx.restore.prepare(false);

    const lease = ctx.table.rows.find(row => row.key === activeTabKey(TAB))?.value as { lastActiveAt: number };
    expect(lease.lastActiveAt).toBeLessThan(NOW - 1000);
  });

  it.each(['pointerdown', 'keydown'])('用户在新标签页里有了操作（%s）就算活跃，不依赖焦点事件', async type => {
    const ctx = setup([
      { key: activeTabKey(OTHER_TAB), value: { version: 1, tabId: OTHER_TAB, updatedAt: NOW, lastActiveAt: NOW } }
    ]);
    await openOtherTab();
    await ctx.restore.prepare(false);
    vi.setSystemTime(NOW + 1000);
    ctx.lifecycle.fire(type);
    await ctx.restore.saveResume([record('calculator')]);

    expect(ctx.table.rows.find(row => row.key === WINDOW_RESUME_KEY)?.value).toMatchObject({
      sourceTabId: TAB,
      windows: [{ appId: 'calculator' }]
    });
    TestBed.resetTestingModule();
    expect(ctx.lifecycle.count(type)).toBe(0);
  });

  it.each([
    { persisted: false, canPublish: false, name: '普通加载的 pageshow 不算：在后台打开的标签页也会收到' },
    { persisted: true, canPublish: true, name: '从往返缓存回来的 pageshow 算活跃' }
  ])('$name', async ({ persisted, canPublish }) => {
    const ctx = setup([
      { key: activeTabKey(OTHER_TAB), value: { version: 1, tabId: OTHER_TAB, updatedAt: NOW, lastActiveAt: NOW } }
    ]);
    await openOtherTab();
    ctx.lifecycle.fire('pageshow', { persisted });

    await expect(ctx.restore.prepare(false)).resolves.toMatchObject({ canPublish });
  });

  it('没用过的标签页沿用领取到的快照的活跃时间，不会排到用户正在用的标签页前面', async () => {
    const resume = {
      version: 1,
      updatedAt: NOW - 5000,
      activeAt: NOW - 5000,
      sourceTabId: OTHER_TAB,
      windows: [record()]
    };
    const ctx = setup([{ key: WINDOW_RESUME_KEY, value: resume }]);

    await expect(ctx.restore.prepare(false)).resolves.toMatchObject({ resume, canPublish: true });
    expect(ctx.table.rows.find(row => row.key === activeTabKey(TAB))?.value).toMatchObject({
      lastActiveAt: NOW - 5000
    });
  });

  it('窗口只是露出来、没有焦点时不算活跃；带着焦点变为可见才算', async () => {
    const ctx = setup([
      { key: activeTabKey(OTHER_TAB), value: { version: 1, tabId: OTHER_TAB, updatedAt: NOW, lastActiveAt: NOW } }
    ]);
    await openOtherTab();
    await ctx.restore.prepare(false);

    ctx.lifecycle.focused = false;
    ctx.lifecycle.fire('visibilitychange');
    expect(ctx.restore.activations()).toBe(0);

    ctx.lifecycle.focused = true;
    ctx.lifecycle.fire('visibilitychange');
    expect(ctx.restore.activations()).toBe(1);
  });

  it('焦点回到内嵌应用里也算活跃：桌面页收不到焦点事件，只看得到自己又有了焦点', async () => {
    const ctx = setup();
    await ctx.restore.prepare(false);
    ctx.lifecycle.focused = false;
    ctx.lifecycle.visibilityState = 'hidden';
    ctx.lifecycle.fire('visibilitychange');
    ctx.lifecycle.visibilityState = 'visible';
    ctx.lifecycle.fire('visibilitychange');
    await vi.advanceTimersByTimeAsync(5000);
    expect(ctx.restore.activations()).toBe(0);

    ctx.lifecycle.focused = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(ctx.restore.activations()).toBe(1);

    await vi.advanceTimersByTimeAsync(5000);
    expect(ctx.restore.activations()).toBe(1);
  });

  it('打开时就有焦点、没人用过的标签页不因为定时检查变成活跃', async () => {
    const ctx = setup();
    await ctx.restore.prepare(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(ctx.restore.activations()).toBe(0);
  });

  it('收到焦点事件后，定时检查不再重复标记', async () => {
    const ctx = setup();
    await ctx.restore.prepare(false);
    ctx.lifecycle.focused = false;
    await vi.advanceTimersByTimeAsync(1000);
    ctx.lifecycle.focused = true;
    ctx.lifecycle.fire('focus');
    await vi.advanceTimersByTimeAsync(5000);
    expect(ctx.restore.activations()).toBe(1);
  });

  it('用户一直在用的标签页隔一段时间重新标记活跃，被别的标签页抢先后能拿回来；间隔内的操作不重复写库', async () => {
    const ctx = setup();
    await ctx.restore.prepare(false);
    ctx.lifecycle.fire('pointerdown');
    ctx.lifecycle.fire('keydown');
    expect(ctx.restore.activations()).toBe(1);

    await openOtherTab();
    ctx.table.seed([
      {
        key: activeTabKey(OTHER_TAB),
        value: { version: 1, tabId: OTHER_TAB, updatedAt: NOW, lastActiveAt: NOW + 5000 }
      }
    ]);
    await ctx.restore.saveResume([record('notes')]);
    expect(ctx.table.rows.find(row => row.key === WINDOW_RESUME_KEY)).toBeUndefined();

    vi.setSystemTime(NOW + 10_000);
    ctx.lifecycle.fire('keydown');
    await ctx.restore.saveResume([record('notes')]);
    expect(ctx.table.rows.find(row => row.key === WINDOW_RESUME_KEY)?.value).toMatchObject({
      activeAt: NOW + 10_000,
      sourceTabId: TAB
    });
  });

  it('准备失败后不发布：没读到的旧快照不会被默认窗口盖掉', async () => {
    const resume = {
      version: 1,
      updatedAt: NOW - 5000,
      activeAt: NOW - 5000,
      sourceTabId: OTHER_TAB,
      windows: [record()]
    };
    const ctx = setup([{ key: WINDOW_RESUME_KEY, value: resume }]);
    const repository = vi.spyOn(ctx.data, 'repository').mockRejectedValueOnce(new Error('disk full'));
    const preparing = ctx.restore.prepare(false);
    ctx.lifecycle.fire('pointerdown');
    await expect(preparing).resolves.toMatchObject({ available: false, canPublish: false });
    repository.mockRestore();

    ctx.lifecycle.fire('focus');
    await ctx.restore.saveResume([record('finder')]);

    expect(ctx.table.rows.find(row => row.key === WINDOW_RESUME_KEY)?.value).toEqual(resume);
    expect(ctx.table.rows.find(row => row.key === activeTabKey(TAB))).toBeUndefined();
  });

  it('复制出来的标签页与原页共用会话标识，其中一个关掉后，另一个仍算开着', async () => {
    const ctx = setup([
      {
        key: activeTabKey(OTHER_TAB),
        value: { version: 1, tabId: OTHER_TAB, updatedAt: NOW, lastActiveAt: NOW, released: true }
      }
    ]);
    await openOtherTab();

    await expect(ctx.restore.prepare(false)).resolves.toMatchObject({ resume: undefined, canPublish: false });
  });

  it('准备途中获得的焦点不会被准备结果盖掉', async () => {
    const ctx = setup([
      { key: activeTabKey(OTHER_TAB), value: { version: 1, tabId: OTHER_TAB, updatedAt: NOW, lastActiveAt: NOW } }
    ]);
    await openOtherTab();
    vi.setSystemTime(NOW + 1000);
    const preparing = ctx.restore.prepare(false);
    ctx.lifecycle.fire('focus');

    await expect(preparing).resolves.toMatchObject({ canPublish: true });
  });

  it('保存快照是一个完整的单行值，并且较旧的活跃来源不能覆盖较新的快照', async () => {
    const ctx = setup([
      {
        key: 'windows:resume',
        value: {
          version: 1,
          updatedAt: NOW,
          activeAt: NOW + 100,
          sourceTabId: OTHER_TAB,
          windows: [record('calculator')]
        }
      }
    ]);
    await ctx.restore.prepare(false);
    await ctx.restore.saveResume([record('notes')]);

    expect(ctx.table.rows.find(row => row.key === 'windows:resume')?.value).toMatchObject({
      sourceTabId: OTHER_TAB,
      windows: [{ appId: 'calculator' }]
    });
  });

  /** 占住磁盘锁（例如正在导入一批大文件），返回放开它的函数。 */
  const holdDisk = (data: FakeDesktopData): (() => void) => {
    let release = (): void => undefined;
    void data.tabs.exclusive(() => new Promise<void>(resolve => (release = resolve)));
    return () => release();
  };

  it('磁盘锁被占着时排队的快照只写最新一份，不逐份写已经过时的', async () => {
    const ctx = setup();
    await ctx.restore.prepare(false);
    const release = holdDisk(ctx.data);
    await vi.advanceTimersByTimeAsync(0);
    const create = vi.spyOn(ctx.table, 'create');
    const update = vi.spyOn(ctx.table, 'update');

    const saves = (['notes', 'calculator', 'music'] as const).map(id => ctx.restore.saveResume([record(id)]));
    await vi.advanceTimersByTimeAsync(0);
    release();
    await Promise.all(saves);

    expect(create.mock.calls.length + update.mock.calls.length).toBe(1);
    expect(ctx.table.rows.find(row => row.key === WINDOW_RESUME_KEY)?.value).toMatchObject({
      windows: [{ appId: 'music' }]
    });
  });

  it('排队期间本页重新成为活跃标签页：之后的快照不并进更早的那份，照样写得进去', async () => {
    const ctx = setup([
      {
        key: activeTabKey(OTHER_TAB),
        value: { version: 1, tabId: OTHER_TAB, updatedAt: NOW, lastActiveAt: NOW + 100 }
      }
    ]);
    await openOtherTab();
    await ctx.restore.prepare(true);
    const release = holdDisk(ctx.data);
    await vi.advanceTimersByTimeAsync(0);

    const early = ctx.restore.saveResume([record('notes')]);
    vi.setSystemTime(NOW + 1000);
    ctx.lifecycle.fire('focus');
    const late = ctx.restore.saveResume([record('calculator')]);
    release();
    await Promise.all([early, late]);

    expect(ctx.table.rows.find(row => row.key === WINDOW_RESUME_KEY)?.value).toMatchObject({
      sourceTabId: TAB,
      windows: [{ appId: 'calculator' }]
    });
  });

  it('拿锁出错的那次保存失败后，之后的快照照常写', async () => {
    const ctx = setup();
    await ctx.restore.prepare(false);
    vi.spyOn(ctx.data.tabs, 'exclusive').mockRejectedValueOnce(new Error('lock unavailable'));

    await expect(ctx.restore.saveResume([record('notes')])).rejects.toThrow('lock unavailable');
    await ctx.restore.saveResume([record('calculator')]);

    expect(ctx.table.rows.find(row => row.key === WINDOW_RESUME_KEY)?.value).toMatchObject({
      windows: [{ appId: 'calculator' }]
    });
  });

  it('关闭流程等最后一份窗口快照提交完', async () => {
    const ctx = setup();
    await ctx.restore.prepare(false);
    void ctx.restore.saveResume([record('notes')]);
    await ctx.restore.close();

    expect(ctx.table.rows.find(row => row.key === 'windows:resume')?.value).toMatchObject({
      sourceTabId: TAB,
      windows: [{ appId: 'notes' }]
    });
  });

  it('关闭后忽略迟到的快照保存', async () => {
    const ctx = setup();
    await ctx.restore.prepare(false);
    await ctx.restore.close();

    await ctx.restore.saveResume([record('calculator')]);

    expect(ctx.table.rows.find(row => row.key === WINDOW_RESUME_KEY)).toBeUndefined();
  });

  it('获得焦点时标记活跃来源，页面关闭后不再标记', async () => {
    const ctx = setup();
    await ctx.restore.prepare(false);

    ctx.lifecycle.fire('focus');
    await vi.advanceTimersByTimeAsync(0);
    expect(ctx.table.rows.find(row => row.key === activeTabKey(TAB))?.value).toMatchObject({
      lastActiveAt: NOW
    });

    ctx.lifecycle.fire('pagehide');
    vi.setSystemTime(NOW + 1000);
    ctx.lifecycle.fire('focus');
    await ctx.restore.close();
    expect(ctx.table.rows.find(row => row.key === activeTabKey(TAB))?.value).toMatchObject({ lastActiveAt: NOW });
  });

  it('准备完成前就获得焦点的标签页，准备好后照样成为活跃来源，可以发布快照', async () => {
    const ctx = setup([
      { key: activeTabKey(OTHER_TAB), value: { version: 1, tabId: OTHER_TAB, updatedAt: NOW, lastActiveAt: NOW } }
    ]);
    await openOtherTab();
    vi.setSystemTime(NOW + 1000);
    ctx.lifecycle.fire('focus');
    await expect(ctx.restore.prepare(false)).resolves.toMatchObject({ canPublish: true });
    await ctx.restore.saveResume([record('calculator')]);
    expect(ctx.table.rows.find(row => row.key === WINDOW_RESUME_KEY)?.value).toMatchObject({
      sourceTabId: TAB,
      windows: [{ appId: 'calculator' }]
    });
  });
});
