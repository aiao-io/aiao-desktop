import { change, element, field, focusButton, onAction, setText, showNotice, watch } from './bridge.js';
import { english, t } from './text.js';

const scopes = { folders: '已开启 · 只限共享的文件夹', mac: '已开启 · 整台 Mac' };
/** 服务正在用的范围；确认或取消以后，界面都回到它。 */
let active = 'folders';

const choice = () => field('terminal-scope').value;

let drawn;
/** 名单和语言没变就不重画。 */
function drawFolders(folders) {
  const key = JSON.stringify([english, folders.map(({ name, writable }) => [name, writable])]);
  if (key === drawn) return;
  drawn = key;
  const row = ({ name, writable }) =>
    element(
      'li',
      {},
      element('strong', { textContent: name }),
      element('span', { textContent: t(writable ? '可读写' : '只读') })
    );
  field('terminal-folders').replaceChildren(...folders.map(row));
}

watch(({ terminal = { enabled: false, scope: 'folders', active: false }, endpoint, pairedOrigin, settings }) => {
  const { enabled, scope } = terminal;
  const usable = settings.folders.filter(({ state }) => state === 'ready' || !endpoint);
  active = scope;
  if (!field('terminal-allowing').open) field('terminal-scope').value = scope;
  setText('terminal-state', t(enabled ? scopes[scope] : '未开启'));
  setText(
    'terminal-user',
    !enabled ? ''
    : terminal.active ? t`${pairedOrigin} 正在使用终端。`
    : t('现在没有人在使用。')
  );
  field('terminal').classList.toggle('on', enabled);
  field('terminal-state').classList.toggle('online', enabled);
  field('terminal-on').hidden = enabled;
  field('terminal-off').hidden = !enabled;
  field('terminal-on').disabled = false;
  field('terminal-mac').hidden = scope !== 'mac';
  field('terminal-shared').hidden = field('terminal-files').hidden = scope !== 'folders';
  field('terminal-folders').hidden = !usable.length;
  field('terminal-none').hidden = usable.length > 0;
  drawFolders(usable);
});

async function turn(enabled) {
  const { error } = await change('terminal_change', { enabled });
  if (error) return;
  if (!enabled) showNotice(t('已关闭远程终端。正在运行的命令已经结束。'));
  focusButton(enabled ? 'terminal-off' : 'terminal-on');
}
onAction('terminal-on', () => turn(true));
onAction('terminal-off', () => turn(false));

field('terminal-scope').addEventListener('valuechange', () =>
  queueMicrotask(async () => {
    const scope = choice();
    if (scope === active) return;
    if (scope === 'mac') return (field('terminal-allowing').open = true);
    const { error } = await change('terminal_change', { scope });
    if (error) field('terminal-scope').value = active;
  })
);
/** 取消、按 Esc 和点外面都算不换。 */
field('terminal-allowing').addEventListener('openchange', () =>
  queueMicrotask(() => {
    if (!field('terminal-allowing').open) field('terminal-scope').value = active;
  })
);
onAction('terminal-allow', async () => {
  await change('terminal_change', { scope: 'mac' });
  field('terminal-allowing').open = false;
});
onAction('terminal-edit', () => {
  field('pages').value = 'folders';
});
