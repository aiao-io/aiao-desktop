import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_VIEW_SETTINGS, FinderViewSettings } from './finder-model';
import { FinderViewSaver } from './finder-view-saver';

const settings = (change: Partial<FinderViewSettings>): FinderViewSettings => ({ ...DEFAULT_VIEW_SETTINGS, ...change });

describe('FinderViewSaver 目录视图设置的保存', () => {
  const written: [string, FinderViewSettings][] = [];
  let saver: FinderViewSaver;

  beforeEach(() => {
    vi.useFakeTimers();
    written.length = 0;
    saver = new FinderViewSaver((key, value) => written.push([key, value]));
  });
  afterEach(() => vi.useRealTimers());

  it('点选的改动马上写，不等计时器', () => {
    saver.save('a', settings({ view: 'list' }));
    expect(written).toEqual([['a', settings({ view: 'list' })]]);
    vi.runAllTimers();
    expect(written).toHaveLength(1);
  });

  it('拖滑块时只写停下来之后的那一次', () => {
    for (const iconSize of [40, 50, 60]) {
      saver.saveSoon('a', settings({ iconSize }));
      vi.advanceTimersByTime(100);
    }
    expect(written).toEqual([]);
    vi.runAllTimers();
    expect(written).toEqual([['a', settings({ iconSize: 60 })]]);
  });

  it('关窗时把还没写的写掉，之后不再写第二次', () => {
    saver.saveSoon('a', settings({ iconSize: 60 }));
    saver.flush();
    expect(written).toEqual([['a', settings({ iconSize: 60 })]]);
    vi.runAllTimers();
    saver.flush();
    expect(written).toHaveLength(1);
  });

  it('拖完滑块马上点选：只写点选时的完整设置，不会被旧的盖回去', () => {
    saver.saveSoon('a', settings({ iconSize: 60 }));
    saver.save('a', settings({ iconSize: 60, view: 'list' }));
    vi.runAllTimers();
    expect(written).toEqual([['a', settings({ iconSize: 60, view: 'list' })]]);
  });

  it('换了目录再改：上一个目录还没写的先写掉', () => {
    saver.saveSoon('a', settings({ iconSize: 60 }));
    saver.saveSoon('b', settings({ iconSize: 20 }));
    expect(written).toEqual([['a', settings({ iconSize: 60 })]]);
    saver.save('b', settings({ view: 'list' }));
    vi.runAllTimers();
    expect(written).toEqual([
      ['a', settings({ iconSize: 60 })],
      ['b', settings({ view: 'list' })]
    ]);
  });
});
