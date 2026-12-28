// @vitest-environment happy-dom

import '@angular/compiler';

import { DOCUMENT } from '@angular/common';
import { Component, Input, afterNextRender, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Preferences } from '../data/preferences';
import type { DesktopAppDefinition } from '../services/desktop-apps';
import { DesktopWindow } from '../services/desktop-window';
import { DockState } from '../services/dock-state';
import { SystemState } from '../services/system-state';
import { WindowManager } from '../services/window-manager';
import { configureServices } from '../testing/angular';
import { WindowFrame } from './window-frame';
import { WindowStatus } from './window-status';

/* 这里的 vitest 是纯 JIT，没有 Angular CLI 给信号输入补 `@Input({ isSignal: true })` 的编译期转换。 */
Input({ isSignal: true } as unknown as Input)(WindowFrame.prototype, 'win');

/** 挂载时记下焦点在不在窗口上：TextEdit 据此决定要不要把焦点放进正文。 */
const focusedAtMount = vi.fn();

@Component({ selector: 'app-payload', template: '<button type="button">First</button>' })
class Payload {
  constructor() {
    afterNextRender(() => focusedAtMount(document.activeElement?.classList.contains('win')));
  }
}

@Component({
  imports: [WindowFrame],
  template: `
    <button id="dock" type="button">Dock</button>
    <div class="win" data-other><input id="other" /></div>
    @if (win(); as opened) {
      <app-window-frame [win]="opened" />
    }
  `
})
class Desktop {
  readonly win = signal<DesktopWindow | null>(null);
}

async function setup(opener = 'dock') {
  const focused = signal<DesktopWindow | null>(null);
  configureServices([
    { provide: DOCUMENT, useValue: document },
    { provide: WindowManager, useValue: { focused, zoomBox: vi.fn(), exitFullscreen: vi.fn(), focus: vi.fn() } },
    { provide: DockState, useValue: {} },
    { provide: SystemState, useValue: { dockAutoHide: signal(false), dockPosition: signal('bottom') } },
    { provide: Preferences, useValue: { get: () => undefined } }
  ]);
  TestBed.overrideComponent(WindowStatus, {
    set: { imports: [], template: '<p data-window-loading></p>', templateUrl: undefined, styleUrl: undefined }
  });
  const fixture = TestBed.createComponent(Desktop);
  document.body.append(fixture.nativeElement);
  await fixture.whenStable();
  document.getElementById(opener)!.focus();
  const win = new DesktopWindow(
    'w1',
    { id: 'notes', name: 'Notes' } as unknown as DesktopAppDefinition,
    {},
    {
      left: 0,
      top: 0,
      width: 400,
      height: 300
    }
  );
  win.state.set('loading');
  focused.set(win);
  fixture.componentInstance.win.set(win);
  await fixture.whenStable();
  const host = document.getElementById('w1')!;
  const load = async () => {
    win.content.set(Payload);
    win.state.set('ready');
    await fixture.whenStable();
  };
  return { fixture, win, host, load, focused };
}

describe('新窗口的键盘焦点（ADESK-US-108）', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    focusedAtMount.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('应用换下装载占位的那一刻焦点才进窗口，并且先于应用自己的挂载回调', async () => {
    const { win, host, load } = await setup();
    expect(host.querySelector('[data-window-loading]')).not.toBeNull();
    expect(document.activeElement?.id).toBe('dock');
    expect(win.frame?.awaitsFocus()).toBe(true);
    await load();
    expect(document.activeElement).toBe(host);
    expect(focusedAtMount).toHaveBeenCalledWith(true);
    expect(win.frame?.awaitsFocus()).toBe(false);
  });

  it('装载超过一秒：焦点先进窗口，不让用户一直停在外面；之后装载好了不再挪', async () => {
    const { host, load } = await setup();
    vi.advanceTimersByTime(999);
    expect(document.activeElement?.id).toBe('dock');
    vi.advanceTimersByTime(1);
    expect(document.activeElement).toBe(host);
    document.getElementById('dock')!.focus();
    await load();
    expect(document.activeElement?.id).toBe('dock');
  });

  it('装载失败也算到达：焦点进窗口', async () => {
    const { fixture, win, host } = await setup();
    win.state.set('failed');
    await fixture.whenStable();
    expect(document.activeElement).toBe(host);
  });

  it('等待期间用户把焦点移到了别处，或窗口已不在前台：不抢', async () => {
    const moved = await setup();
    document.getElementById('other')!.focus();
    await moved.load();
    expect(document.activeElement?.id).toBe('other');
    document.body.replaceChildren();
    TestBed.resetTestingModule();
    const behind = await setup();
    behind.focused.set(null);
    await behind.load();
    expect(document.activeElement?.id).toBe('dock');
  });

  it('从别的窗口里打开：原来的输入框立即停止收键，焦点仍算属于新窗口', async () => {
    const { win, host, load } = await setup('other');
    expect(document.activeElement).toBe(document.body);
    expect(win.frame?.holdsFocus()).toBe(true);
    await load();
    expect(document.activeElement).toBe(host);
  });
});
