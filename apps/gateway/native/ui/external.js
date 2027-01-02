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
  setText('external-serve', `tailscale serve --bg ${endpoint ? new URL(endpoint).port : settings.port}`);
  setText('external-checking', summary(external));
  field('external-check').disabled = !running || Boolean(external.checking);
  drawCheck(external.check);
  if (field('external-form').dataset.saved === address) return;
  field('external-form').dataset.saved = address;
  field('external-wanted').value = address;
});

field('external-form').onsubmit = event => {
  event.preventDefault();
  setText('external-error', '');
  field('external-allowing').open = true;
};
onAction('external-allow', async () => {
  const address = value('external-wanted');
  const { error, external } = await change('external_change', { enabled: true, address }, true);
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
for (const id of ['serve', 'unserve'])
  onAction(`external-copy-${id}`, () => copy(`external-${id}`, t('已复制命令。'), t('已选中命令，请按 ⌘C 复制。')));
