import '@angular/compiler';

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { afterEach, expect, it, vi } from 'vitest';

import { DesktopData } from '../data/desktop-data';
import { DesktopCover } from '../services/desktop-cover';
import { FileImport } from '../services/file-import';
import { PageReload } from '../services/page-reload';
import { Session } from '../services/session';
import { Toast } from '../services/toast';
import { WindowManager } from '../services/window-manager';
import { configureServices } from '../testing/angular';
import { DesktopShell } from './desktop-shell';

class TestShell extends DesktopShell {
  reload(): Promise<void> {
    return this.reloadRestored();
  }
}

function setup(approved: boolean, closing: readonly boolean[]) {
  const withoutAsking = vi.fn();
  const asking = vi.fn();
  vi.stubGlobal('location', { reload: asking });
  configureServices([
    {
      provide: DesktopData,
      useValue: { locationGuard: { replaced$: of(true) }, problem: signal(null), erasing: signal(false) }
    },
    { provide: DesktopCover, useValue: { covered: signal(false) } },
    { provide: FileImport, useValue: {} },
    { provide: PageReload, useValue: { withoutAsking } },
    { provide: Session, useValue: {} },
    { provide: Toast, useValue: {} },
    {
      provide: WindowManager,
      useValue: {
        exitCommitting: signal(false),
        closeAll: async () => approved,
        windows: signal(closing.map(value => ({ closing: signal(value) })))
      }
    }
  ]);
  return { shell: TestBed.runInInjectionContext(() => new TestShell()), withoutAsking, asking };
}

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['取消关闭：留在原处', false, [false], 0, 0],
  ['每个窗口都答复过：直接载入', true, [true, true], 1, 0],
  ['答复期间又开了窗口：照常询问', true, [true, false], 0, 1]
] as const)('重新载入已恢复的桌面，%s', async (_name, approved, closing, silent, asks) => {
  const { shell, withoutAsking, asking } = setup(approved, closing);
  await shell.reload();
  expect(withoutAsking).toHaveBeenCalledTimes(silent);
  expect(asking).toHaveBeenCalledTimes(asks);
});
