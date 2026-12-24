import assert from 'node:assert/strict';
import test from 'node:test';

import { keyStatement, phrasesOf } from '../harness/voiceover.mjs';
import { missingFrom, regionsOf } from './judge.mjs';

const focus = (role, name, tag = 'div') => ({ role, name, tag });

test('名称与角色都念到才算读到了', () => {
  assert.deepEqual(missingFrom(focus('menuitem', 'Apple'), ['Apple collapsed submenu (1 of 8) menu bar']), []);
  assert.deepEqual(missingFrom(focus('option', 'Desktop, Folder'), ['Desktop, Folder selected (1 of 7)']), []);
  assert.deepEqual(missingFrom(focus(null, 'All Notes5', 'button'), ['All Notes 5 toggle button']), []);
  assert.deepEqual(missingFrom(focus(null, 'Green', 'button'), ['Green']), ['没念角色 button']);
  assert.deepEqual(missingFrom(focus(null, 'Spotlight', 'button'), ['Interface rules button']), [
    '没念名称「Spotlight」'
  ]);
  assert.deepEqual(missingFrom(focus(null, 'Green', 'button'), []), ['没有播报']);
  assert.deepEqual(missingFrom(null, ['Finder button']), ['焦点不在页面的任何控件上']);
});

test('菜单项的快捷键不要求念出来，长名称只比开头', () => {
  assert.deepEqual(
    missingFrom(focus('menuitem', 'New Finder Window⌘N'), ['New Finder Window menu item (1 of 10)']),
    []
  );
  const note = 'Window shadow recipe26/07/26One shadow always looks fake and then some';
  assert.deepEqual(missingFrom(focus(null, note, 'button'), ['Window shadow recipe 26/07/26 One shadow, button']), []);
});

test('选项只要求名称：VoiceOver 不念选项的角色', () => {
  assert.deepEqual(missingFrom(focus('option', 'Finder, Application'), ['Finder, Application']), []);
  assert.deepEqual(missingFrom(focus('option', 'Finder, Application'), ['60 items']), [
    '没念名称「Finder, Application」'
  ]);
});

test('窗口：刚打开时先念应用名，改标题时只念新标题、角色在提示里', () => {
  const opened = { role: 'dialog', name: 'Steve Jobs', tag: 'div', app: 'finder' };
  assert.deepEqual(missingFrom(opened, ['Finder dialog with 2 items']), []);
  assert.deepEqual(missingFrom(opened, ['Notes dialog with 2 items']), ['没念名称「Steve Jobs」']);
  const hint = 'You are currently on a button, inside of a dialog.';
  assert.deepEqual(missingFrom({ ...opened, name: 'Desktop' }, ['Desktop', hint]), []);
  assert.deepEqual(missingFrom({ ...opened, name: 'Desktop' }, ['Desktop']), ['没念角色 dialog']);
  assert.deepEqual(missingFrom({ ...opened, name: 'Desktop' }, [hint]), ['没有播报']);
});

test('操作提示不算播报', () => {
  const hint = 'You are currently on a button. To click this button, press Control-Option-Space.';
  assert.deepEqual(missingFrom(focus(null, 'Green', 'button'), [hint]), ['没有播报']);
  assert.deepEqual(missingFrom(focus(null, 'Green', 'button'), ['Green', hint]), ['没念角色 button']);
});

test('没登记读法的角色要报出来，不当成通过', () => {
  assert.deepEqual(missingFrom(focus('tree', 'Files'), ['Files tree']), ['没有登记 tree 的读法']);
});

test('按键语句带修饰键，未登记的键与修饰键直接报错', () => {
  assert.equal(keyStatement('Tab'), 'key code 48');
  assert.equal(keyStatement('Shift+Meta+Tab'), 'key code 48 using {shift down, command down}');
  assert.throws(() => keyStatement('PageUp'), /没有登记键码/);
  assert.throws(() => keyStatement('Hyper+Tab'), /不认识的修饰键/);
});

test('短语按先后拆开，去掉空白与空项', () => {
  assert.deepEqual(phrasesOf('File  expanded\n submenu\u001e\u001eNew Folder\u001e'), [
    'File expanded submenu',
    'New Folder'
  ]);
});

test('连续相同的区域折叠', () => {
  const entries = ['menubar', 'menubar', 'window', 'dock', 'dock'].map(region => ({ focus: { region } }));
  assert.deepEqual(regionsOf([...entries, { focus: null }]), ['menubar', 'window', 'dock', 'none']);
});
