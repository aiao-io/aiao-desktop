// @vitest-environment happy-dom

import '@angular/compiler';

import { DOCUMENT } from '@angular/common';
import { Input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { PopoverService } from '../../services/popover';
import { Toast } from '../../services/toast';
import { configureServices } from '../../testing/angular';
import { CalendarDraftEditor } from './calendar-draft';
import { CalendarEventEditor } from './calendar-event-editor';

/* vitest 是纯 JIT，没有 Angular CLI 给信号输入补 `@Input({ isSignal: true })` 的编译期转换，照它的做法补上。 */
for (const name of ['editor', 'calendars', 'done']) {
  Input({ isSignal: true } as unknown as Input)(CalendarEventEditor.prototype, name);
}

const draft = { d: [2026, 10, 17], t: '', s: 540, dur: 60, cal: 'work', loc: '', notes: '' } as const;

afterEach(() => document.body.replaceChildren());

/** 组件真实的聚焦路径：`afterNextRender` 之后再等 60 毫秒才把焦点交给标题。 */
async function openEditor() {
  configureServices([
    { provide: DOCUMENT, useValue: document },
    { provide: PopoverService, useValue: { close: () => undefined } },
    { provide: Toast, useValue: { show: () => undefined } }
  ]);
  // 页面上别处（例如另一个日历窗口里）已经有一个同名的标题输入框。
  const stale = document.createElement('input');
  stale.className = 'ce-name';
  document.body.append(stale);
  const editor = new CalendarDraftEditor(
    async () => undefined,
    async () => undefined
  );
  editor.open(draft, null);
  const fixture = TestBed.createComponent(CalendarEventEditor);
  fixture.componentRef.setInput('editor', editor);
  fixture.componentRef.setInput('calendars', [{ id: 'work', name: 'Work', c: '#f00' }]);
  fixture.componentRef.setInput('done', () => undefined);
  document.body.append(fixture.nativeElement as HTMLElement);
  await fixture.whenStable();
  const host = fixture.nativeElement as HTMLElement;
  return {
    stale,
    title: host.querySelector<HTMLInputElement>('.ce-name')!,
    location: host.querySelector<HTMLInputElement>('.ce-loc')!,
    focusDelay: () => new Promise(resolve => setTimeout(resolve, 100))
  };
}

describe('CalendarEventEditor 打开后的延迟聚焦', () => {
  it('焦点交给本编辑器的标题，而不是页面上别处同名的输入框', async () => {
    const { title, stale, focusDelay } = await openEditor();
    await focusDelay();
    expect(document.activeElement).toBe(title);
    expect(document.activeElement).not.toBe(stale);
  });

  it('延迟期间用户已经点进地点字段开始填写时，不把焦点抢回标题', async () => {
    const { location, focusDelay } = await openEditor();
    location.focus();
    location.value = 'Room 3';
    await focusDelay();
    expect(document.activeElement).toBe(location);
  });
});
