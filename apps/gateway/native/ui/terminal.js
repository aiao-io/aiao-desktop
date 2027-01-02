import { change, desktopName, element, field, focusButton, onAction, setText, showNotice, watch } from './bridge.js';
import { english, t } from './text.js';

const scopes = { folders: '已开启 · 只限共享的文件夹', mac: '已开启 · 整台 Mac' };
const EMPTY = '还没有共享文件夹，终端里看不到你的文件。到「远程文件夹」里添加，再选只读或可读写。';
const UNUSABLE = '共享的文件夹现在都用不了，到「远程文件夹」里查看原因。';
/** 整台 Mac 没有隔离，对方让命令脱离终端以后，没有办法认出它来；收窄以后再关闭也一样。 */
const ENDED = '已关闭远程终端，终端里的命令已经结束。如果用过「整台 Mac」，对方当时转到后台的命令可能还在运行。';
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
  const running = enabled && Boolean(endpoint);
  const usable = settings.folders.filter(({ state }) => state === 'ready' || !endpoint);
  active = scope;
  if (!field('terminal-allowing').open) field('terminal-scope').value = scope;
  setText(
    'terminal-state',
    t(
      running ? scopes[scope]
      : enabled ? '服务已停止'
      : '未开启'
    )
  );
  setText(
    'terminal-user',
    !running ? ''
    : terminal.active ? t`${desktopName(pairedOrigin)} 正在使用终端。`
    : t('现在没有人在使用。')
  );
  field('terminal').classList.toggle('on', running);
  field('terminal-state').classList.toggle('online', running);
  field('terminal-on').hidden = enabled;
  field('terminal-off').hidden = !enabled;
  field('terminal-on').disabled = false;
  field('terminal-mac').hidden = scope !== 'mac';
  field('terminal-shared').hidden = field('terminal-files').hidden = scope !== 'folders';
  field('terminal-folders').hidden = !usable.length;
  field('terminal-none').hidden = usable.length > 0;
  setText('terminal-none', t(settings.folders.length ? UNUSABLE : EMPTY));
  drawFolders(usable);
});

async function turn(enabled) {
  const { error, settings } = await change('terminal_change', { enabled });
  /* 带着状态回来的错误是已经生效、只是没有记住。 */
  if (!settings) return;
  if (!enabled && !error) showNotice(t(ENDED), true);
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
