import { DOCUMENT, computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Preferences } from '../data/preferences';
import { configureServices } from '../testing/angular';
import { GatewayConnections, type GatewayState, type PairingMemory } from './gateway-connections';
import { GATEWAY_PAIRINGS_KEY, GatewayPairings } from './gateway-pairings';
import { type RemoteTarget, RemoteTargets } from './remote-targets';

const origin = 'http://127.0.0.1:4414';
const code = 'ABCD-EFGH-JKMN-PQRS';
const mac: RemoteTarget = { id: 'mac', name: 'Mac', system: 'macOS', address: origin, capabilities: ['screen'] };
const lan: RemoteTarget = { ...mac, id: 'lan', address: 'https://192.168.1.4:4500' };

class Page extends EventTarget {
  hidden = false;

  show(visible: boolean) {
    this.hidden = !visible;
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

/** 同一个浏览器的几个标签页争同一把锁：前一个放手，后一个才拿到。 */
function lockQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    request: (_name: string, _options: object, task: () => Promise<void>) => {
      const run = tail.then(task);
      tail = run;
      return run;
    }
  };
}

function setup({ stored = [] as unknown, targets = [mac] } = {}) {
  const row = signal<unknown>(stored);
  const entries = signal<readonly RemoteTarget[]>(targets);
  const states = signal<ReadonlyMap<string, GatewayState>>(new Map());
  const set = (address: string, state?: GatewayState) =>
    states.update(previous => {
      const next = new Map(previous);
      if (state) next.set(address, state);
      else next.delete(address);
      return next;
    });
  let memory: PairingMemory | undefined;
  const gateways = {
    status: computed(() => [...states()].map(([address, state]) => ({ address, state }))),
    attachMemory: (next: PairingMemory) => {
      memory = next;
      return () => (memory = undefined);
    },
    connectDesktop: vi.fn<(address: string, code?: string) => boolean>(address => {
      set(address, 'connecting');
      return true;
    }),
    disconnectDesktop: vi.fn((address: string) => set(address))
  };
  const preferences = {
    get: () => row(),
    update: vi.fn(async (_key: string, _guard: unknown, update: (value: unknown) => unknown) => {
      row.set(update(row()));
    })
  };
  const page = new Page();
  configureServices([
    GatewayPairings,
    { provide: Preferences, useValue: preferences },
    { provide: RemoteTargets, useValue: { entries } },
    { provide: GatewayConnections, useValue: gateways },
    { provide: DOCUMENT, useValue: page }
  ]);
  return {
    service: TestBed.inject(GatewayPairings),
    preferences,
    gateways,
    page,
    row,
    entries,
    set,
    memory: () => memory,
    connects: () => gateways.connectDesktop.mock.calls.length
  };
}
const saved = [{ targetId: 'mac', origin, code }];
const tick = async (ms = 1) => {
  await vi.advanceTimersByTimeAsync(0);
  TestBed.tick();
  await vi.advanceTimersByTimeAsync(ms);
  TestBed.tick();
};

describe('配对一次，以后一直能连', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', { locks: lockQueue() });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('只记已登记的网关和像样的固定码；换了码以新的为准，网关不认旧码时不误删新码', async () => {
    const { service, preferences, row } = setup({ targets: [mac, lan] });
    service.remember('http://127.0.0.1:9999', code);
    service.remember(origin, 'short');
    expect(preferences.update).not.toHaveBeenCalled();
    service.remember(origin, code);
    /* 还没写进本地库就能用。 */
    expect(service.recall(origin)).toBe(code);
    await tick();
    expect(row()).toEqual(saved);
    expect(preferences.update.mock.lastCall![0]).toBe(GATEWAY_PAIRINGS_KEY);
    service.remember(origin, code);
    expect(preferences.update).toHaveBeenCalledTimes(1);
    service.remember(origin, `${code}-NEW`);
    await tick();
    expect(row()).toEqual([{ ...saved[0], code: `${code}-NEW` }]);
    service.forget(origin, code);
    await tick();
    expect(service.recall(origin)).toBe(`${code}-NEW`);
    service.forget(origin, `${code}-NEW`);
    await tick();
    expect([service.recall(origin), row(), service.remembers(origin)]).toEqual([undefined, [], false]);
    expect(service.presence(lan.address)).toBe('unpaired');
  });

  it('损坏的记录、来源对不上的记录都不用；登记删除时配对码也删掉', async () => {
    const other = { targetId: 'gone', origin: 'http://127.0.0.1:4500', code };
    const { service, row, entries } = setup({ stored: [null, { targetId: 'mac' }, other, ...saved] });
    expect([service.remembers(origin), service.remembers(other.origin)]).toEqual([true, false]);
    await tick();
    expect(row()).toEqual(saved);
    entries.set([]);
    await tick();
    expect(row()).toEqual([]);
  });

  it('忘记配对码马上生效：还没从本地库删掉时，不会又用它连上去、再记下来；删不掉时这个标签页里也不再用', async () => {
    const { service, set, connects, gateways, preferences, row } = setup({ stored: saved });
    await tick();
    set(origin, 'connected');
    await tick();
    const written = Promise.withResolvers<void>();
    preferences.update.mockImplementationOnce(async (_key, _guard, update) => {
      await written.promise;
      row.set(update(row()));
    });
    const before = connects();
    service.forget(origin);
    gateways.disconnectDesktop(origin);
    await tick(120_000);
    expect([connects(), service.remembers(origin), service.presence(origin)]).toEqual([before, false, 'unpaired']);
    written.resolve();
    await tick();
    expect([row(), connects(), service.recall(origin)]).toEqual([[], before, undefined]);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    row.set(saved);
    await tick();
    expect(service.remembers(origin)).toBe(true);
    preferences.update.mockRejectedValueOnce(new Error('disk'));
    service.forget(origin);
    await tick();
    expect([row(), service.remembers(origin)]).toEqual([saved, false]);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('桌面打开就连；连不上时越隔越久，连上后从头算；页面不可见时不试', async () => {
    const { service, set, page, connects } = setup({ stored: saved });
    expect(service.presence(origin)).toBe('elsewhere');
    await tick();
    expect([connects(), service.presence(origin)]).toEqual([1, 'connecting']);
    const fails = async (wait: number) => {
      const before = connects();
      set(origin, 'unreachable');
      await tick(wait - 1);
      expect(connects()).toBe(before);
      await tick(1);
      expect(connects()).toBe(before + 1);
    };
    for (const wait of [2, 4, 8, 15, 15]) await fails(wait * 1000);

    set(origin, 'connected');
    await tick(120_000);
    const before = connects();
    set(origin, 'disconnected');
    await tick();
    expect(connects()).toBe(before + 1);

    set(origin, 'unreachable');
    page.show(false);
    await tick(120_000);
    expect(connects()).toBe(before + 1);
    page.show(true);
    await tick();
    expect(connects()).toBe(before + 2);
  });

  it('被别的桌面接手、本人断开后都不自动抢回；本人点了连接再继续', async () => {
    const { service, set, connects, gateways } = setup({ stored: saved });
    await tick();
    set(origin, 'connected');
    await tick();
    set(origin, 'replaced');
    await tick(120_000);
    expect([connects(), service.presence(origin)]).toEqual([1, 'replaced']);
    service.connect(origin);
    expect(connects()).toBe(2);
    set(origin, 'connected');
    service.disconnect(origin);
    await tick(120_000);
    expect(gateways.disconnectDesktop).toHaveBeenCalledExactlyOnceWith(origin);
    expect([connects(), service.presence(origin), service.held(origin)]).toEqual([2, 'disconnected', true]);
    service.connect(origin, 'typed-pairing-code');
    expect(service.held(origin)).toBe(false);
    expect(gateways.connectDesktop).toHaveBeenLastCalledWith(origin, 'typed-pairing-code');
    set(origin, 'unreachable');
    await tick(2000);
    expect(connects()).toBe(4);
  });

  it('另一台电脑的配对码也长期记住：重新打开桌面就自动连接；登记删掉再加同一个地址，要重新配对', async () => {
    const first = setup({ targets: [mac, lan] });
    first.service.remember(lan.address, code);
    await tick();
    const kept = [{ targetId: 'lan', origin: lan.address, code }];
    expect(first.row()).toEqual(kept);
    TestBed.resetTestingModule();
    const { service, gateways, entries, row } = setup({ stored: kept, targets: [mac, lan] });
    await tick();
    expect(gateways.connectDesktop.mock.calls).toEqual([[lan.address]]);
    expect(service.presence(lan.address)).toBe('connecting');
    entries.set([mac]);
    await tick();
    entries.set([mac, { ...lan, id: 'again' }]);
    await tick();
    expect([row(), service.recall(lan.address)]).toEqual([[], undefined]);
  });

  it('不负责自动连接的标签页，自己连过的断了也自己接上；没连过的不去抢', async () => {
    /* 锁在另一个标签页手里。 */
    vi.stubGlobal('navigator', { locks: { request: () => new Promise(() => undefined) } });
    const stored = [...saved, { targetId: 'lan', origin: lan.address, code }];
    const { service, set, gateways } = setup({ stored, targets: [mac, lan] });
    await tick(60_000);
    expect(gateways.connectDesktop).not.toHaveBeenCalled();
    service.connect(lan.address);
    set(lan.address, 'connected');
    await tick();
    set(lan.address, 'disconnected');
    await tick();
    expect(gateways.connectDesktop.mock.calls).toEqual([[lan.address, ''], [lan.address]]);
    expect(service.presence(origin)).toBe('elsewhere');
  });

  it('同一个浏览器只有一个标签页自动连接；它关掉后由下一个接着连', async () => {
    const first = setup({ stored: saved });
    await tick();
    expect(first.connects()).toBe(1);
    const closed = TestBed.inject(GatewayPairings);
    expect(first.memory()).toBe(closed);
    /* 换一个注入器就是另一个标签页；锁还是同一把。 */
    const release = () => TestBed.resetTestingModule();
    release();
    expect(first.memory()).toBeUndefined();
    const second = setup({ stored: saved });
    expect(second.connects()).toBe(0);
    await tick();
    expect(second.connects()).toBe(1);
  });
});
