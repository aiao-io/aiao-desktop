import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const app = new URL('../', import.meta.url);
const TAGS = /<([\w-]+)\s(?:[^<>"]|"[^"]*")*?\(keydown\.enter\)=(?:[^<>"]|"[^"]*")*>/g;

/** 自己处理 Enter 的自绘控件。输入框里的 Enter 是提交，不算激活。 */
const controls = readdirSync(app, { encoding: 'utf8', recursive: true })
  .filter(path => /\.(html|ts)$/.test(path) && !path.endsWith('.spec.ts'))
  .flatMap(path =>
    Array.from(readFileSync(new URL(path, app), 'utf8').matchAll(TAGS), ([tag, name]) => ({ path, tag, name }))
  )
  .filter(({ name }) => name !== 'input' && name !== 'textarea');

const list = (found: typeof controls): string[] =>
  found.map(({ path, tag }) => `${path}: ${tag.replace(/\s+/g, ' ').slice(0, 160)}`);
/** 能用 Tab 停到的控件；脚本聚焦的容器（锁屏）与 roving 的非停靠项不在内。 */
const stops = controls.filter(({ tag }) => tag.includes('tabindex="0"'));

describe('自绘控件的键盘激活', () => {
  it('Enter 的处理拿得到事件，能拦下默认行为：焦点移走后同一次按键不会再按下别的按钮', () => {
    expect(controls.length).toBeGreaterThan(20);
    expect(list(controls.filter(({ tag }) => !/\(keydown\.enter\)="[^"]*\$event/.test(tag)))).toEqual([]);
  });

  it('Enter 与空格都能激活，并且带角色', () => {
    expect(list(stops.filter(({ tag }) => !tag.includes('(keydown.space)=')))).toEqual([]);
    expect(list(stops.filter(({ tag, name }) => name !== 'button' && !/role\]?="/.test(tag)))).toEqual([]);
  });
});
