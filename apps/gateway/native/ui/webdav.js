import { change, copy, field, focusButton, onAction, setText, showNotice, watch } from './bridge.js';
import { t } from './text.js';

watch(({ endpoint, webdav: { enabled, address, user, password } }) => {
  const running = enabled && Boolean(endpoint);
  setText(
    'webdav-state',
    t(
      running ? '已开启'
      : enabled ? '服务已停止'
      : '未开启'
    )
  );
  field('webdav-state').classList.toggle('online', running);
  field('webdav-login').hidden = field('webdav-off').hidden = field('webdav-replace').hidden = !enabled;
  field('webdav-on').hidden = enabled;
  setText('webdav-address', address);
  setText('webdav-user', user);
  setText('webdav-password', password);
});

async function turn(enabled) {
  const { error } = await change('webdav_change', { enabled });
  if (error) return;
  if (!enabled) showNotice(t('已关闭挂载。挂载着的磁盘不能再用。'));
  focusButton(enabled ? 'webdav-off' : 'webdav-on');
}
onAction('webdav-on', () => turn(true));
onAction('webdav-off', () => turn(false));
onAction('webdav-replace', async () => {
  const { error } = await change('webdav_change', { replace: true });
  if (!error) showNotice(t('已更换密码。挂载着的磁盘要用新密码重新连接。'));
});
onAction('webdav-copy-address', () =>
  copy('webdav-address', t('已复制服务器地址。'), t('已选中服务器地址，请按 ⌘C 复制。'))
);
onAction('webdav-copy-password', () => copy('webdav-password', t('已复制密码。'), t('已选中密码，请按 ⌘C 复制。')));
