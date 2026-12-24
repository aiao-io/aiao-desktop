import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const app = new URL('../', import.meta.url);

/** 模板里能用 Tab 聚焦的分隔条：`文件: 开始标签`。 */
const splitters = readdirSync(app, { encoding: 'utf8', recursive: true })
  .filter(path => /\.(html|ts)$/.test(path) && !path.endsWith('.spec.ts'))
  .flatMap(path =>
    Array.from(readFileSync(new URL(path, app), 'utf8').matchAll(/<\w+\s[^<]*?role="separator"[^<]*?>/g), ([tag]) => ({
      path,
      tag
    }))
  )
  .filter(({ tag }) => tag.includes('tabindex="0"'));

const without = (pattern: RegExp): string[] =>
  splitters.filter(({ tag }) => !pattern.test(tag)).map(({ path, tag }) => `${path}: ${tag.replace(/\s+/g, ' ')}`);

describe('可聚焦的分隔条', () => {
  it('能用键盘调整', () => {
    expect(splitters.length).toBeGreaterThan(10);
    expect(without(/\(keydown\)=/)).toEqual([]);
  });

  it('带数值与可朗读的文字：VoiceOver 不念 aria-valuenow，只念 aria-valuetext', () => {
    expect(without(/\[attr\.aria-valuenow\]=/)).toEqual([]);
    expect(without(/\[attr\.aria-valuetext\]=/)).toEqual([]);
  });
});
