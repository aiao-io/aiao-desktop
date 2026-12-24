/**
 * VoiceOver（英文界面）对各角色的说法；听到的话里至少要有一种。选项不在内：VoiceOver 不念它的角色，只念名称，
 * 再加位置或选中状态，后两项由走查各步自己核对。
 */
const ROLE_WORDS = Object.freeze({
  menuitem: /submenu|menu item/i,
  menuitemcheckbox: /menu item/i,
  button: /button/i,
  dialog: /dialog/i,
  alertdialog: /dialog/i,
  combobox: /combo box/i,
  input: /edit text|checkbox/i,
  textbox: /text/i,
  separator: /splitter/i,
  switch: /switch/i,
  slider: /slider/i
});
/** 只比较名称的开头：长名称（笔记摘要、正文）会被读屏截断或插入停顿。 */
const NAME_PREFIX = 24;

const letters = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** 菜单项的文字末尾带着快捷键（`New Finder Window⌘N`），读屏不念它。 */
const withoutShortcut = name => name.replace(/[⌃⌥⇧⌘].*$/u, '');

/** 停留片刻后 VoiceOver 会补一句操作提示，里面也有角色词，不算对控件本身的播报。 */
export const HINT = /^(Shortcuts available: .*)?You are currently on/;

/** 去掉操作提示后的播报全文。 */
export const content = phrases => phrases.filter(phrase => !HINT.test(phrase)).join(' ');

/**
 * 听到的话里缺了什么：空数组表示名称与角色都念到了。
 *
 * 窗口有两处不同：刚打开时以应用名念出，标题随后才由应用写入；标题改变时只念新标题，角色在随后的提示里
 * （inside of a dialog）。
 *
 * @param {{ role: string | null, tag: string, name: string, app?: string | null } | null} focus 键盘焦点所在的元素
 * @param {readonly string[]} phrases 这次按键之后 VoiceOver 说的话
 */
export function missingFrom(focus, phrases) {
  if (!focus) return ['焦点不在页面的任何控件上'];
  const heard = content(phrases);
  if (!heard) return ['没有播报'];
  const role = focus.role ?? focus.tag;
  const words = ROLE_WORDS[role] ?? (role === 'option' ? /./ : null);
  if (!words) return [`没有登记 ${role} 的读法`];
  const isWindow = role === 'dialog' && Boolean(focus.app);
  const names = isWindow ? [focus.name, focus.app] : [focus.name];
  const named = names.some(name => letters(heard).includes(letters(withoutShortcut(name)).slice(0, NAME_PREFIX)));
  return [
    named ? null : `没念名称「${focus.name}」`,
    words.test(isWindow ? phrases.join(' ') : heard) ? null : `没念角色 ${role}`
  ].filter(Boolean);
}

/** 连续相同的区域折叠成一个：menubar×15, window×30 → menubar, window。 */
export const regionsOf = entries =>
  entries.map(entry => entry.focus?.region ?? 'none').filter((region, index, all) => region !== all[index - 1]);
