import { change, copy, desktopName, field, onAction, setText, showNotice, value, watch } from './bridge.js';
import { t } from './text.js';

watch(({ address, code, endpoint, lan, pairedOrigin, pairedExternally, settings }) => {
  const idle = lan.enabled ? '现在没有桌面连接。' : '现在没有桌面连接。配对过的桌面打开后会自动连接。';
  setText('code', code);
  const desktop = pairedOrigin && desktopName(pairedOrigin);
  setText(
    'paired',
    (pairedExternally ? t`${desktop}（从外网连接）` : desktop) || t(endpoint ? idle : '服务没有启动，桌面连接不上。')
  );
  setText('address', address);
  setText('active-origin', settings.origin || t('不限，只凭配对码'));
});

onAction('copy', () => copy('code', t('已复制配对码。'), t('已选中配对码，请按 ⌘C 复制。')));
onAction('address-copy', () => copy('address', t('已复制连接地址。'), t('已选中连接地址，请按 ⌘C 复制。')));
onAction('paired-external-copy', () =>
  copy('paired-external', t('已复制外网地址。'), t('已选中外网地址，请按 ⌘C 复制。'))
);
onAction('replace', () => {
  field('custom').value = '';
  setText('custom-error', '');
  field('replacing').open = true;
});
field('custom').addEventListener('input', () => setText('custom-error', ''));
field('replace-form').onsubmit = async event => {
  event.preventDefault();
  if (field('replace-now').disabled) return;
  field('replace-now').disabled = true;
  const result = await change('replace_code', value('custom') ? { code: value('custom') } : {});
  field('replace-now').disabled = false;
  if (result.error) return setText('custom-error', result.error);
  field('replacing').open = false;
  showNotice(t('已更换配对码。请在桌面用新码重新配对一次。'));
};
