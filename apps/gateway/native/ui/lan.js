import { ask, copy, field, focusButton, invoke, onAction, setText, showNotice, value, watch } from './bridge.js';
import { t } from './text.js';

let restart;
/** 重启服务的办法由外框给。 */
export function connectLan(run) {
  restart = run;
}

/** 这台 Mac 的地址会随网络变；列表没变就不重建，正在选的不会被打断。 */
function listAddresses(addresses, saved) {
  const list = field('lan-host');
  const shown = JSON.stringify(addresses);
  if (list.dataset.shown === shown) return;
  const chosen = list.value || saved;
  list.dataset.shown = shown;
  list.replaceChildren(...addresses.map(({ name, address }) => new Option(`${address} · ${name}`, address)));
  if (addresses.some(({ address }) => address === chosen)) list.value = chosen;
  field('lan-offline').hidden = addresses.length > 0;
}

watch(({ address, endpoint, lan: { enabled, addresses, host, port, cert, key } }) => {
  const running = enabled && Boolean(endpoint);
  setText(
    'lan-state',
    t(
      running ? '已开启'
      : enabled ? '服务已停止'
      : '未开启'
    )
  );
  field('lan-state').classList.toggle('online', running);
  /* 别的页面里也有只在一种情况下成立的话。 */
  for (const node of document.querySelectorAll('[data-lan]')) node.hidden = (node.dataset.lan === 'on') !== enabled;
  setText('lan-address', address);
  setText('lan-using', cert);
  listAddresses(addresses, host);
  const saved = JSON.stringify([port, cert, key]);
  if (field('lan-form').dataset.saved === saved) return;
  field('lan-form').dataset.saved = saved;
  field('lan-port').value = String(port);
  field('lan-cert').value = cert;
  field('lan-key').value = key;
});

const wanted = () => ({
  enabled: true,
  host: field('lan-host').value,
  port: Number(value('lan-port')),
  cert: value('lan-cert'),
  key: value('lan-key')
});

async function turnOn() {
  const lan = wanted();
  setText('lan-error', '');
  const { error } = await ask('lan_check', { lan });
  if (error) return setText('lan-error', error);
  if (!(await restart({ lan }))) return;
  showNotice(t('已开启局域网服务。桌面要用新的连接地址添加目标。'));
  focusButton('lan-off');
}

let turning;
field('lan-form').onsubmit = event => {
  event.preventDefault();
  if (turning) return;
  turning = turnOn().finally(() => (turning = undefined));
};
field('lan-form').addEventListener('input', () => setText('lan-error', ''));
field('language').addEventListener('change', () => setText('lan-error', ''));
onAction('lan-off', async () => {
  if (!(await restart({ lan: { enabled: false } }))) return;
  showNotice(t('已关闭局域网服务，现在只有这台 Mac 能连接。'));
  focusButton('lan-on');
});
onAction('lan-copy', () => copy('lan-address', t('已复制连接地址。'), t('已选中连接地址，请按 ⌘C 复制。')));

for (const [name, title] of [
  ['cert', '选择证书'],
  ['key', '选择私钥']
])
  onAction(`lan-choose-${name}`, async () => {
    const path = await invoke('choose_file', { title: t(title) });
    if (!path) return;
    field(`lan-${name}`).value = path;
    setText('lan-error', '');
  });
