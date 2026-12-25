import '@angular/compiler';

import { DOCUMENT } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { expect, it, vi } from 'vitest';

import { DesktopMenus } from '../../services/desktop-menus';
import { DesktopWindow } from '../../services/desktop-window';
import { FilePanels } from '../../services/file-panels';
import { FileSystem } from '../../services/file-system';
import { Toast } from '../../services/toast';
import { WindowManager } from '../../services/window-manager';
import { configureServices } from '../../testing/angular';
import { testWindow } from '../../testing/desktop-apps';
import { TextEditApp } from './textedit';

class TestEditor extends TextEditApp {
  editDraft() {
    this.document.edit('本机退出时存下的正文');
  }

  acceptSave() {
    this.choose('save');
  }

  cancel() {
    this.choose('cancel');
  }
}

function setup(path: readonly string[]) {
  const win = testWindow('textedit');
  const write = vi.fn(async () => undefined);
  const store = {
    kindOf: async (value: readonly string[]) => (value.length === 1 ? 'directory' : null),
    list: async () => [],
    write,
    info: async () => ({ modified: 10, size: 30 })
  };
  configureServices([
    { provide: DesktopWindow, useValue: win },
    { provide: DesktopMenus, useValue: { standard: () => [] } },
    { provide: DOCUMENT, useValue: new EventTarget() },
    { provide: WindowManager, useValue: {} },
    { provide: Toast, useValue: { show: vi.fn() } },
    {
      provide: FileSystem,
      useValue: { run: (task: (disk: typeof store) => unknown) => task(store), notifyChanges: vi.fn() }
    },
    {
      provide: FilePanels,
      useValue: {
        show: () => ({ result: Promise.resolve({ kind: 'save', dir: [path[0]], name: path[1], replace: false }) })
      }
    }
  ]);
  vi.stubGlobal('window', new EventTarget());
  const editor = TestBed.runInInjectionContext(() => new TestEditor());
  return { editor, win, write };
}

it('关闭协商保存新文档时，在下一次渲染之前就能取到恢复路径', async () => {
  const path = ['Documents', 'draft.txt'];
  const { editor, win, write } = setup(path);
  editor.editDraft();
  const approval = win.confirmClose?.();
  editor.acceptSave();
  await expect(approval).resolves.toBe(true);
  expect(write).toHaveBeenCalledWith(path, expect.any(Uint8Array));
  expect(win.restoreOptions()).toEqual({ file: 'draft.txt', nodePath: path });
});

it('只有真的询问要不要保存时才标记窗口在等用户决定', async () => {
  const { editor, win } = setup(['Documents', 'draft.txt']);
  expect(await win.confirmClose?.()).toBe(true);
  expect(win.closeAsking()).toBe(false);
  editor.editDraft();
  const approval = win.confirmClose?.();
  expect(win.closeAsking()).toBe(true);
  editor.cancel();
  expect(await approval).toBe(false);
  expect(win.closeAsking()).toBe(false);
});
