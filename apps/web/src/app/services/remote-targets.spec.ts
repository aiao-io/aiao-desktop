import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { DesktopData } from '../data/desktop-data';
import { Preferences } from '../data/preferences';
import { SystemPreference } from '../data/system-preference.entity';
import { configureServices } from '../testing/angular';
import { stubLocks } from '../testing/browser';
import { FakeDesktopData } from '../testing/fake-desktop-data';
import { registerTarget, RemoteTargets } from './remote-targets';

const submission = {
  name: 'Build Mac',
  system: 'macOS',
  address: 'https://build.lan:8443',
  capabilities: ['coding'],
  authorized: true
};

describe('远程目标登记', () => {
  it('由本机生成身份，只保存用户确认的登记字段', () => {
    const rows = registerTarget([], { ...submission, name: ' Build Mac ', token: 'discard' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      id: expect.any(String),
      name: 'Build Mac',
      system: 'macOS',
      address: submission.address,
      capabilities: ['coding']
    });
    expect(() => registerTarget(rows, { ...submission, address: 'https://BUILD.lan:8443/' })).toThrow('duplicate');
  });
  it('登记要求明确授权和能力，地址不能带凭据、路径或查询', () => {
    for (const patch of [
      { authorized: false },
      { capabilities: [] },
      { capabilities: ['unknown'] },
      { name: '' },
      { system: '' },
      { address: 'https://user:secret@build.lan' },
      { address: 'https://build.lan/private' },
      { address: 'https://build.lan/?key=test' },
      { address: 'http://build.lan' }
    ]) {
      expect(() => registerTarget([], { ...submission, ...patch })).toThrow();
    }
    expect(registerTarget([], { ...submission, address: 'http://127.0.0.1:4411' })[0]?.address).toBe(
      'http://127.0.0.1:4411'
    );
  });
  it('同名机器可以区分，已损坏的数据不被新登记覆盖', () => {
    const first = registerTarget([], submission);
    const rows = registerTarget(first, { ...submission, address: 'https://second.lan' });
    expect(rows[0]?.id).not.toEqual(rows[1]?.id);
    expect(() => registerTarget([{}], submission)).toThrow('corrupt');
  });
  it('按登记 ID 删除，保留同名目标；再次登记同一地址不会被旧删除请求误删', async () => {
    stubLocks();
    configureServices([RemoteTargets, Preferences, { provide: DesktopData, useValue: new FakeDesktopData() }]);
    const registry = TestBed.inject(RemoteTargets);
    await registry.register(submission);
    await registry.register({ ...submission, address: 'https://second.lan', capabilities: ['files'] });
    const [first, second] = registry.entries();
    const reset = vi.fn();
    TestBed.runInInjectionContext(() => registry.onRemoved(() => second.id, reset));
    TestBed.tick();
    await registry.remove(first.id);
    expect(registry.entries()).toEqual([second]);
    await registry.register(submission);
    const again = registry.entries();
    await registry.remove(first.id);
    expect(registry.entries()).toEqual(again);
    TestBed.tick();
    expect(reset).not.toHaveBeenCalled();
    await registry.remove(second.id);
    TestBed.tick();
    expect(reset).toHaveBeenCalledExactlyOnceWith(second.id);
  });
  it('不认识的能力只忽略它自己：其他目标照常列出，增删也不把它丢掉', async () => {
    stubLocks();
    const data = new FakeDesktopData();
    configureServices([RemoteTargets, Preferences, { provide: DesktopData, useValue: data }]);
    const registry = TestBed.inject(RemoteTargets);
    await registry.register(submission);
    await registry.register({ ...submission, address: 'https://second.lan' });
    const table = data.table(SystemPreference);
    const [first, second] = registry.entries();
    const newer = { ...first, capabilities: ['coding', 'future'] };
    await table.update(table.rows[0], { value: [newer, second] });
    expect(registry.entries()).toEqual([first, second]);
    await registry.register({ ...submission, address: 'https://third.lan' });
    await registry.remove(second.id);
    expect(registry.entries().map(target => target.address)).toEqual([submission.address, 'https://third.lan']);
    expect(table.rows[0]).toMatchObject({ value: [newer, { address: 'https://third.lan' }] });
  });
  it('改动其他偏好时，登记列表和其中的目标都不换新', async () => {
    stubLocks();
    configureServices([RemoteTargets, Preferences, { provide: DesktopData, useValue: new FakeDesktopData() }]);
    const registry = TestBed.inject(RemoteTargets);
    await registry.register(submission);
    const before = registry.entries();
    await TestBed.inject(Preferences).set('unrelated.v1', true);
    expect(registry.entries()).toBe(before);
  });
  it('删除时读取写锁内的最新列表，拒绝覆盖损坏的记录', async () => {
    stubLocks();
    const data = new FakeDesktopData();
    configureServices([RemoteTargets, Preferences, { provide: DesktopData, useValue: data }]);
    const registry = TestBed.inject(RemoteTargets);
    await registry.register(submission);
    const [first] = registry.entries();
    const table = data.table(SystemPreference);
    await table.update(table.rows[0], { value: [{}] });
    await expect(registry.remove(first.id)).rejects.toThrow('corrupt');
    expect(table.rows[0]).toMatchObject({ value: [{}] });
  });
});
