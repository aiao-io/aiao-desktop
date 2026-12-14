// @vitest-environment happy-dom

import { afterEach, expect, it } from 'vitest';
import { focusTitleUnlessEditing } from './calendar-event-editor-focus';

afterEach(() => document.body.replaceChildren());

function editorHost() {
  const host = document.createElement('app-calendar-event-editor');
  host.innerHTML = '<input class="ce-name" /><input class="ce-loc" />';
  document.body.append(host);
  return host;
}

it('焦点不在编辑器里时，把焦点交给本编辑器的标题（不是页面上别处同名的输入框）', () => {
  const stale = document.createElement('input');
  stale.className = 'ce-name';
  document.body.append(stale);
  const host = editorHost();
  focusTitleUnlessEditing(host);
  expect(document.activeElement).toBe(host.querySelector('.ce-name'));
});

it('用户已经在编辑器里填别的字段时不抢焦点', () => {
  const host = editorHost();
  const location = host.querySelector<HTMLInputElement>('.ce-loc');
  location?.focus();
  focusTitleUnlessEditing(host);
  expect(document.activeElement).toBe(location);
});
