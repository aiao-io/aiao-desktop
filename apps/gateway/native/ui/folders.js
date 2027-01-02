import {
  change,
  current,
  element,
  field,
  focusButton,
  invoke,
  onAction,
  recheck,
  setText,
  showError,
  showNotice,
  value,
  watch
} from './bridge.js';
import { english, t } from './text.js';

const problems = {
  checking: '正在检查能不能访问。如果 macOS 弹出询问，请在那里选择。',
  missing: '找不到这个文件夹：可能被移走、改名，或所在的磁盘没有连接。桌面现在看不到它。',
  not_directory: '这里现在不是文件夹。桌面现在看不到它。',
  invalid: '这个位置现在不能共享。桌面看不到它。',
  forbidden: '这个位置现在不能共享。桌面看不到它。',
  privacy:
    '缺少 macOS「文件与文件夹」授权，桌面现在看不到它。请在「系统设置 → 隐私与安全性 → 文件与文件夹」里允许 Mica 访问。',
  permission: '你的账户不能读取这个文件夹，桌面现在看不到它。请在「访达」的「显示简介」里检查权限。'
};
/** 每个文件夹一行，按路径留着：内容变了只改这一行，正在用键盘操作的按钮不会丢焦点。 */
const rows = new Map();
/** 这些行是用哪种语言写的。 */
let written;
/** 正在改名、正在确认能不能修改的是哪一个。 */
let renaming;
let allowing;

const button = (textContent, className, onclick) =>
  element('button', { type: 'button', tabIndex: 0, textContent, className, onclick });

function access(path) {
  const choice = (item, textContent) => {
    const node = element('ui-segmented-control-item', { textContent });
    node.setAttribute('value', item);
    return node;
  };
  const control = element('ui-segmented-control', {}, choice('read', t('只读')), choice('write', t('可读写')));
  control.setAttribute('default-value', 'read');
  control.addEventListener('valuechange', () =>
    queueMicrotask(async () => {
      const { folder } = rows.get(path);
      const wanted = control.value === 'write';
      if (wanted === folder.writable) return;
      if (wanted) return confirmWrites(folder);
      const { error, settings } = await change('folder_change', { path, writable: false });
      /* 带着状态回来的错误是已经改成只读、只是没有记住。 */
      if (!settings) return (control.value = 'write');
      if (!error) showNotice(t`「${folder.name}」已改为只读。`);
    })
  );
  return control;
}

function createRow(path) {
  const name = element('strong');
  const problem = element('p', { className: 'problem' });
  const control = access(path);
  const rename = button(t('改名…'), 'quiet', () => openRename(rows.get(path).folder));
  const settings = button(t('打开系统设置'), '', () => change('folder_permission'));
  const remove = button(t('移除'), 'quiet danger', async () => {
    const { folder } = rows.get(path);
    const { error, settings } = await change('folder_remove', { path });
    if (!settings) return;
    if (!error) showNotice(t`不再共享「${folder.name}」。文件还在这台 Mac 上。`);
    focusButton('folder-add');
  });
  const line = element('div', { className: 'line' });
  line.append(
    element('div', {}, name, element('small', { textContent: path, dir: 'ltr' })),
    element('div', { className: 'row' }, control, rename, remove)
  );
  const node = element('li', {}, line, problem, element('div', { className: 'row' }, settings));
  return {
    node,
    control,
    show(folder) {
      this.folder = folder;
      const waiting = folder.state === 'checking' && !current().endpoint;
      const text = !waiting && problems[folder.state] ? t(problems[folder.state]) : '';
      if (name.textContent !== folder.name) name.textContent = folder.name;
      if (problem.textContent !== text) problem.textContent = text;
      settings.parentElement.hidden = folder.state !== 'privacy';
      control.setAttribute('aria-label', t`「${folder.name}」的权限`);
      rename.setAttribute('aria-label', t`给「${folder.name}」改名`);
      remove.setAttribute('aria-label', t`移除「${folder.name}」`);
      /* 正在确认时先不动，确认完再以服务的回答为准。 */
      if (allowing?.path !== folder.path) control.value = folder.writable ? 'write' : 'read';
    }
  };
}

function draw(folders) {
  const same = written === english;
  written = english;
  for (const path of rows.keys()) {
    if (same && folders.some(folder => folder.path === path)) continue;
    rows.get(path).node.remove();
    rows.delete(path);
  }
  for (const folder of folders) {
    if (!rows.has(folder.path)) {
      rows.set(folder.path, createRow(folder.path));
      field('folders').append(rows.get(folder.path).node);
    }
    rows.get(folder.path).show(folder);
  }
}

watch(({ settings }) => {
  field('folder-add').disabled = false;
  field('folders-empty').hidden = settings.folders.length > 0;
  field('folders').hidden = !settings.folders.length;
  draw(settings.folders);
});

/** 服务运行时，`checking` 的结果会随状态自己回来；没有启动时要主动去问。 */
const troubled = () => {
  const { endpoint, settings } = current();
  return (settings?.folders ?? []).some(({ state }) => state !== 'ready' && !(endpoint && state === 'checking'));
};

/** 有问题时每 3 秒再核对一次：本人给了授权或接上磁盘后，提示自己消失。 */
setInterval(() => troubled() && void recheck('folder_check'), 3000);
window.addEventListener('focus', () => current().settings?.folders.length && void recheck('folder_check'));

/** 拖进来的和从面板选的都走这里；返回要告诉本人的话，不能共享的另外说明原因。 */
export async function addFolders(paths) {
  const { error, added, refused } = await change('folder_add', { paths });
  if (error) return '';
  const reasons = refused.map(({ name, reason }) => t`「${name}」：${t(reason)}`);
  if (reasons.length) showError(t`没有添加${reasons.join(t('；'))}。`);
  return added.length ? t`已共享「${added.join(t('」「'))}」，桌面现在只能看。` : '';
}
onAction('folder-add', async () => {
  const paths = await invoke('choose_folders', { title: t('选择要共享的文件夹') });
  if (paths.length) showNotice(await addFolders(paths));
});

function openRename(folder) {
  renaming = folder;
  field('folder-name').value = folder.name;
  setText('folder-name-error', '');
  field('renaming').open = true;
}
field('folder-name').addEventListener('input', () => setText('folder-name-error', ''));
field('rename-form').onsubmit = async event => {
  event.preventDefault();
  if (field('rename-now').disabled) return;
  field('rename-now').disabled = true;
  const { error } = await change('folder_change', { path: renaming.path, name: value('folder-name') }, true);
  field('rename-now').disabled = false;
  if (error) return setText('folder-name-error', error);
  field('renaming').open = false;
};

function confirmWrites(folder) {
  allowing = folder;
  setText('allow-title', t`允许修改「${folder.name}」里的文件？`);
  field('allowing').open = true;
}
/** 取消、按 Esc 和点外面都算保持只读。 */
field('allowing').addEventListener('openchange', () =>
  queueMicrotask(() => {
    if (field('allowing').open || !allowing) return;
    const row = rows.get(allowing.path);
    allowing = undefined;
    row?.show(row.folder);
  })
);
onAction('allow-now', async () => {
  const { path, name } = allowing;
  const { error } = await change('folder_change', { path, writable: true });
  field('allowing').open = false;
  if (!error) showNotice(t`已配对的桌面可以修改「${name}」里的文件。`);
});
