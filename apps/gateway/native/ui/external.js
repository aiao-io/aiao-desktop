import {
  ask,
  change,
  copy,
  element,
  field,
  focusButton,
  onAction,
  setText,
  showNotice,
  value,
  watch
} from './bridge.js';
import { english, t } from './text.js';

/** 检查的步骤，先后与服务一致（`external.mts` 的 `STEPS`）。 */
const steps = {
  address: '找得到地址',
  secure: '能建立加密连接',
  arrival: '到达的是这台 Mac',
  desktop: '允许配对的桌面能连接',
  live: '实时连接可用'
};

let drawn;
/** 结果和语言没变就不重画。 */
function drawCheck(check) {
  const key = JSON.stringify([english, check]);
  if (key === drawn) return;
  drawn = key;
  const row = ([step, name]) => {
    const passed = check.passed.includes(step);
    const failed = check.failed?.step === step;
    const result =
      passed ? '通过'
      : failed ? '没有通过'
      : '没有检查';
    return element(
      'li',
      {
        className:
          passed ? 'online'
          : failed ? 'bad'
          : ''
      },
      element('span', { textContent: t(name) }),
      element('strong', { textContent: t(result) })
    );
  };
  field('external-steps').replaceChildren(...(check ? Object.entries(steps).map(row) : []));
}

function summary({ checking, check }) {
  if (checking) return t('正在检查…');
  if (!check) return '';
  const time = new Date(check.at).toLocaleTimeString(english ? 'en' : 'zh-CN');
  return check.failed ? t`${time} 检查没有通过。${t(check.failed.error)}` : t`${time} 检查全部通过。`;
}

/** 服务记着的方式；开着的时候以它为准，没开时看本人正在选哪一种。 */
let saved = 'tailscale';
let active = false;
const via = () => (active ? saved : field('external-via').value);

function showVia() {
  const chosen = via();
  for (const node of document.querySelectorAll('[data-via]')) node.hidden = node.dataset.via !== chosen;
}

watch(({ endpoint, external, settings }) => {
  const { enabled, address } = external;
  const running = enabled && Boolean(endpoint);
  setText(
    'external-state',
    t(
      running ? '已开启'
      : enabled ? '服务已停止'
      : '未开启'
    )
  );
  field('external-state').classList.toggle('online', running);
  for (const node of document.querySelectorAll('[data-external]'))
    node.hidden = (node.dataset.external === 'on') !== enabled;
  setText('external-address', address);
  setText('paired-external', address);
  const port = endpoint ? new URL(endpoint).port : settings.port;
  setText('external-serve', `tailscale serve --bg ${port}`);
  setText('external-target', `http://127.0.0.1:${port}`);
  setText('external-checking', summary(external));
  field('external-check').disabled = !running || Boolean(external.checking);
  drawCheck(external.check);
  active = enabled;
  const key = `${external.via} ${address}`;
  if (field('external-form').dataset.saved !== key) {
    field('external-form').dataset.saved = key;
    saved = external.via;
    field('external-via').value = saved;
    field('external-wanted').value = address;
  }
  showVia();
});

/** 换一种方式，地址也要换；换回来时还是原来那个。 */
field('external-via').addEventListener('valuechange', () =>
  queueMicrotask(() => {
    if (active) return;
    setText('external-error', '');
    field('external-wanted').value = via() === saved ? field('external-address').textContent : '';
    showVia();
  })
);

field('external-form').onsubmit = event => {
  event.preventDefault();
  setText('external-error', '');
  field('external-allowing').open = true;
};
onAction('external-allow', async () => {
  const wanted = { enabled: true, via: via(), address: value('external-wanted') };
  const { error, external } = await change('external_change', wanted, true);
  field('external-allowing').open = false;
  if (error) return setText('external-error', error);
  if (external) focusButton('external-off');
});
onAction('external-off', async () => {
  const { error } = await change('external_change', { enabled: false });
  if (!error) showNotice(t('已关闭外网访问，从外网连着的桌面已经断开。'));
  focusButton('external-on');
});
onAction('external-check', () => change('external_check'));

field('external-form').addEventListener('input', () => setText('external-error', ''));
field('language').addEventListener('change', () => setText('external-error', ''));
onAction('external-read', async () => {
  setText('external-error', '');
  const { error, address } = await ask('external_address');
  if (error) return setText('external-error', error);
  field('external-wanted').value = address;
  showNotice(t('已填入这台 Mac 在 Tailscale 里的地址。'));
});
onAction('external-copy', () => copy('external-address', t('已复制外网地址。'), t('已选中外网地址，请按 ⌘C 复制。')));
for (const id of ['serve', 'unserve', 'install', 'uninstall'])
  onAction(`external-copy-${id}`, () => copy(`external-${id}`, t('已复制命令。'), t('已选中命令，请按 ⌘C 复制。')));
onAction('external-copy-target', () => copy('external-target', t('已复制地址。'), t('已选中地址，请按 ⌘C 复制。')));
onAction('bypass-copy', () => copy('bypass', t('已复制地址。'), t('已选中地址，请按 ⌘C 复制。')));
