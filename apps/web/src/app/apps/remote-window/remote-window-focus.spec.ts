// @vitest-environment happy-dom

import '@angular/compiler';

import { DOCUMENT } from '@angular/common';
import { Component, Input, ViewChild, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, expect, it } from 'vitest';

import { DesktopWindow } from '../../services/desktop-window';
import { GatewayConnections } from '../../services/gateway-connections';
import { PopoverService } from '../../services/popover';
import { RemoteTargets } from '../../services/remote-targets';
import { WindowManager } from '../../services/window-manager';
import { configureServices } from '../../testing/angular';
import { RemoteGatewayButton } from './remote-gateway-button';
import type { RemoteWindowSession } from './remote-window-session';
import { RemoteWindowStage } from './remote-window-stage';
import template from './remote-window-stage.html?raw';

/* 这里的 vitest 是纯 JIT，没有 Angular CLI 给信号输入与信号查询补 `isSignal` 装饰器的编译期转换。 */
for (const name of ['session', 'targetName', 'bare', 'reopenable'])
  Input({ isSignal: true, required: true } as unknown as Input)(RemoteWindowStage.prototype, name);
for (const name of ['stage', 'canvas', 'popup', 'strip', 'keyboard'])
  ViewChild(name, { isSignal: true } as unknown as { static: boolean })(RemoteWindowStage.prototype, name);

/** 一个远程窗口：工具栏在直接打开时会撤下，输入框在可以操作时出现。`#panel` 代表弹出的网关面板。 */
@Component({
  imports: [RemoteGatewayButton, RemoteWindowStage],
  template: `
    <div class="win" id="frame" tabindex="-1">
      @if (toolbar()) {
        <app-remote-gateway-button />
      }
      <app-remote-window-stage [bare]="false" [reopenable]="false" [session]="session" targetName="Mac" />
    </div>
    <div class="win"><input id="other" /></div>
    <input id="panel" />
  `
})
class Desktop {
  readonly toolbar = signal(true);
  readonly control = signal(false);
  readonly session = {
    control: this.control,
    view: signal(null),
    shape: signal(null),
    caret: signal(null),
    blocked: signal(null)
  } as unknown as RemoteWindowSession;
}

const element = (id: string) => document.getElementById(id)!;

async function setup() {
  const window = {
    id: 'w1',
    minimized: signal(false),
    resizing: signal(false),
    closing: signal(false)
  } as unknown as DesktopWindow;
  const focused = signal<DesktopWindow | null>(window);
  configureServices([
    PopoverService,
    { provide: DOCUMENT, useValue: document },
    { provide: DesktopWindow, useValue: window },
    { provide: WindowManager, useValue: { focused, focusFront: () => element('frame').focus() } },
    { provide: GatewayConnections, useValue: { status: signal([]) } }
  ]);
  TestBed.overrideComponent(RemoteWindowStage, {
    set: { imports: [], template, templateUrl: undefined, styleUrl: undefined }
  });
  TestBed.overrideComponent(RemoteGatewayButton, {
    set: { providers: [{ provide: RemoteTargets, useValue: { entries: signal([]) } }] }
  });
  const fixture = TestBed.createComponent(Desktop);
  document.body.append(fixture.nativeElement);
  await fixture.whenStable();
  const { toolbar, control } = fixture.componentInstance;
  return {
    focused,
    popover: TestBed.inject(PopoverService),
    /** 用键盘打开网关面板，焦点进到面板里。 */
    openPanel() {
      document.querySelector<HTMLElement>('[data-remote-window-gateway]')!.click();
      element('panel').focus();
    },
    /** 连上之后直接打开窗口：工具栏撤下。 */
    async arrive() {
      toolbar.set(false);
      await fixture.whenStable();
    },
    async operable() {
      control.set(true);
      await fixture.whenStable();
      return document.querySelector('[data-remote-window-keyboard]');
    }
  };
}

afterEach(() => document.body.replaceChildren());

it('可以操作了，键盘直接交给远程窗口', async () => {
  const { operable } = await setup();
  expect(document.activeElement).toBe(document.body);
  expect(await operable()).toBe(document.activeElement);
});

it('面板关掉时网关按钮已经撤下：焦点回到窗口，随后可以操作就接过键盘', async () => {
  const { popover, openPanel, arrive, operable } = await setup();
  openPanel();
  await arrive();
  popover.close(false, 'escape');
  expect(document.activeElement).toBe(element('frame'));
  expect(await operable()).toBe(document.activeElement);
});

it('面板开着时可以操作了：不抢面板的键盘，收起面板再交给它', async () => {
  const { popover, openPanel, arrive, operable } = await setup();
  openPanel();
  await arrive();
  const keyboard = await operable();
  expect(document.activeElement).toBe(element('panel'));
  popover.close(false, 'escape');
  expect(document.activeElement).toBe(keyboard);
});

it('面板开着、焦点暂时不在任何元素上（按下的按钮刚被禁用）：也不抢', async () => {
  const { popover, openPanel, arrive, operable } = await setup();
  openPanel();
  await arrive();
  element('panel').blur();
  const keyboard = await operable();
  expect(document.activeElement).toBe(document.body);
  popover.close(false, 'escape');
  expect(document.activeElement).toBe(keyboard);
});

it('用户在别的窗口里：不抢；回到这个窗口时交给它，之后退出键把焦点交还窗口就不再抢', async () => {
  const { focused, operable } = await setup();
  focused.set(null);
  element('other').focus();
  const keyboard = await operable();
  expect(document.activeElement).toBe(element('other'));
  element('frame').focus();
  expect(document.activeElement).toBe(keyboard);
  element('frame').focus();
  expect(document.activeElement).toBe(element('frame'));
});
