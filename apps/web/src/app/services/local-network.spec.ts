import { afterEach, describe, expect, it, vi } from 'vitest';
import { localNetworkDenied } from './local-network';

describe('浏览器有没有拒绝访问本地网络', () => {
  afterEach(() => vi.unstubAllGlobals());

  const browser = (known: Record<string, PermissionState>) => {
    const query = vi.fn(async ({ name }: { name: string }) => {
      if (!(name in known)) throw new TypeError(name);
      return { state: known[name] };
    });
    vi.stubGlobal('navigator', { permissions: { query } });
    return query;
  };

  it('按地址问对应的授权；旧版 Chrome 只有一个名字', async () => {
    const query = browser({ 'local-network': 'denied', 'loopback-network': 'granted' });
    expect(await localNetworkDenied('https://mac.example.ts.net')).toBe(true);
    expect(await localNetworkDenied('http://127.0.0.1:4414')).toBe(false);
    expect(query.mock.calls.map(([{ name }]) => name)).toEqual(['local-network', 'loopback-network']);
    browser({ 'local-network-access': 'denied' });
    expect(await localNetworkDenied('https://mac.example.ts.net')).toBe(true);
  });

  it('还没问过，或浏览器没有这项授权，都不算拒绝', async () => {
    browser({ 'local-network': 'prompt' });
    expect(await localNetworkDenied('https://mac.example.ts.net')).toBe(false);
    browser({});
    expect(await localNetworkDenied('https://mac.example.ts.net')).toBe(false);
    vi.stubGlobal('navigator', {});
    expect(await localNetworkDenied('https://mac.example.ts.net')).toBe(false);
  });
});
