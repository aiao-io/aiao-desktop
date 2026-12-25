import { afterEach, expect, it, vi } from 'vitest';

import { tauriExitHost } from './desktop-tauri-workspace';

const native = vi.hoisted(() => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));

afterEach(() => vi.clearAllMocks());

it('确认收到、要询问用户和最终答复是三条独立的命令，都带请求编号', async () => {
  await tauriExitHost.received(5);
  await tauriExitHost.asking(5);
  await tauriExitHost.resolve(5, false);
  expect(native.invoke.mock.calls).toEqual([
    ['desktop_exit_received', { request: 5 }],
    ['desktop_exit_asking', { request: 5 }],
    ['desktop_resolve_exit', { request: 5, approved: false }]
  ]);
});
