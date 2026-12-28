import '@angular/compiler';

import { DOCUMENT } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { expect, it, vi } from 'vitest';

import { configureServices } from '../testing/angular';
import { PageReload } from './page-reload';

it('答复过的重新载入不再被后登记的离开确认拦住；之后关标签页仍会询问', () => {
  const target = new EventTarget();
  const leave = () => target.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const reload = vi.fn(leave);
  const defaultView = Object.assign(target, { location: { reload } });
  configureServices([PageReload, { provide: DOCUMENT, useValue: { defaultView } }]);
  const page = TestBed.inject(PageReload);
  target.addEventListener('beforeunload', event => event.preventDefault());

  expect(leave()).toBe(false);
  page.withoutAsking();
  expect(reload).toHaveReturnedWith(true);
  expect(leave()).toBe(false);
});
