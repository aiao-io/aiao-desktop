import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';

import { DesktopData } from '../../data/desktop-data';
import { HELP_EN, HELP_ZH } from '../../i18n/help-catalog';
import { PopoverService } from '../../services/popover';
import { configureServices } from '../../testing/angular';
import { DesktopHelp } from './desktop-help';

/** 替身 i18n 没有登记帮助目录，原样返回键，正好看出每个主题选了哪段文字。 */
function chosenTexts(native: boolean): readonly string[] {
  configureServices([
    { provide: DesktopData, useValue: { native } },
    { provide: PopoverService, useValue: {} }
  ]);
  const help = TestBed.runInInjectionContext(() => new DesktopHelp());
  return help['matching']().map(topic => topic.text);
}

describe('桌面帮助按宿主说明', () => {
  it('浏览器里用浏览器的说法', () => {
    expect(chosenTexts(false).filter(key => key.endsWith('.nativeText'))).toEqual([]);
  });

  it('安装版里换成本机工作区的说法，两边通用的主题不变', () => {
    expect(chosenTexts(true)).toEqual([
      'shell.help.local.nativeText',
      'shell.help.erase.nativeText',
      'shell.help.remote.text',
      'shell.help.proxy.text',
      'shell.help.permissions.nativeText',
      'shell.help.shortcuts.nativeText'
    ]);
  });

  it('暂停编码时不提 cladue', () => {
    expect(chosenTexts(false)).not.toContain('shell.help.remote.coding');
    for (const messages of [HELP_EN, HELP_ZH])
      expect(messages['shell.help.remote.text']).not.toMatch(/cladue|claude/iu);
  });

  it('安装版的文字不提浏览器配置、站点设置与标签页，中英文一致', () => {
    const nativeOf = (messages: Readonly<Record<string, string>>) =>
      Object.entries(messages).filter(([key]) => key.endsWith('.nativeText'));
    expect(nativeOf(HELP_EN).length).toBe(4);
    expect(nativeOf(HELP_ZH).length).toBe(4);
    for (const [key, text] of nativeOf(HELP_EN))
      expect(text, key).not.toMatch(/browser profile|site settings|desktop tabs|persistent storage/i);
    for (const [key, text] of nativeOf(HELP_ZH)) expect(text, key).not.toMatch(/站点|标签页|浏览器拒绝|浏览器或系统/);
  });
});
