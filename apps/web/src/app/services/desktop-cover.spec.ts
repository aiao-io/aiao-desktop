import '@angular/compiler';

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { expect, it } from 'vitest';

import { DesktopData } from '../data/desktop-data';
import { configureServices } from '../testing/angular';
import { DesktopCover } from './desktop-cover';
import { Session } from './session';
import { WindowManager } from './window-manager';

function setup() {
  const state = {
    exitCommitting: signal(false),
    locked: signal(false),
    boot: signal<unknown>(null),
    sleep: signal('awake'),
    confirm: signal<unknown>(null),
    problem: signal<unknown>(null),
    erasing: signal(false)
  };
  configureServices([
    DesktopCover,
    { provide: DesktopData, useValue: { problem: state.problem, erasing: state.erasing } },
    { provide: Session, useValue: state },
    { provide: WindowManager, useValue: { exitCommitting: state.exitCommitting } }
  ]);
  return { covered: TestBed.inject(DesktopCover).covered, state };
}

it.each([
  ['正在退出', 'exitCommitting', true, false],
  ['锁屏', 'locked', true, false],
  ['开机画面', 'boot', { id: 1, mode: 'restart' }, null],
  ['睡眠', 'sleep', 'asleep', 'awake'],
  ['重启或关机确认', 'confirm', { id: 1, mode: 'off' }, null],
  ['本地数据问题', 'problem', { kind: 'too-new' }, null],
  ['正在抹除数据', 'erasing', true, false]
] as const)('%s时桌面被盖住，结束后恢复', (_name, key, covering, clear) => {
  const { covered, state } = setup();
  const value = state[key] as { set(next: unknown): void };
  expect(covered()).toBe(false);
  value.set(covering);
  expect(covered()).toBe(true);
  value.set(clear);
  expect(covered()).toBe(false);
});
