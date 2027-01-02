import {
  ask,
  change,
  current,
  desktopName,
  element,
  field,
  focusButton,
  invoke,
  onAction,
  setText,
  showNotice,
  watch
} from './bridge.js';
import { english, t } from './text.js';

const closings = {
  off: '未开启',
  stopped: '已停止',
  permission: '屏幕录制授权已撤销，已停止'
};
/** 图标取过一次就留着；空串是没有图标的应用。 */
const icons = new Map();
/** 授权没查过时不提示缺少。 */
let granted = { permitted: true, controllable: true };
let chosen = false;

const mode = () => field('screen-mode').value === 'control';
const shared = () => current().settings?.apps ?? [];

/** 装饰用的图标：名称就在旁边，读屏不念图。 */
function picture(id, large) {
  const image = element('img', { alt: '', className: 'icon' });
  image.dataset.app = id;
  const data = icons.get(`${id} ${large}`);
  if (data) image.src = `data:image/png;base64,${data}`;
  return image;
}

async function loadIcons(ids, large = false) {
  const missing = ids.filter(id => !icons.has(`${id} ${large}`));
  if (!missing.length) return;
  for (const id of missing) icons.set(`${id} ${large}`, '');
  const result = await ask('app_icons', { ids: missing, large });
  for (const [id, data] of Object.entries(result.icons ?? {})) {
    icons.set(`${id} ${large}`, data);
    for (const image of document.querySelectorAll(`${large ? '#apps' : '#found'} img`))
      if (image.dataset.app === id) image.src = `data:image/png;base64,${data}`;
  }
}

function tile({ id, name }) {
  const remove = element('button', { type: 'button', tabIndex: 0, className: 'remove', textContent: '×' });
  remove.setAttribute('aria-label', t`移除 ${name}`);
  remove.addEventListener('click', async () => {
    remove.disabled = true;
    const { error, settings } = await change('app_remove', { id });
    /* 没有带状态回来就是没有移除，这一行还在，要能再点。 */
    if (!settings) {
      remove.disabled = false;
      return remove.focus();
    }
    if (!error) showNotice(t`已移除 ${name}。`);
    field('add').focus();
  });
  return element('li', {}, picture(id, true), element('span', { textContent: name, title: name }), remove);
}

const addLabel = element('span');
const add = element(
  'li',
  { className: 'add' },
  element(
    'button',
    { id: 'add', type: 'button', tabIndex: 0, onclick: () => void openPicker() },
    element('b', { textContent: '+', ariaHidden: 'true' }),
    addLabel
  )
);

let drawn;
/** 名单和语言没变就不重画，正在用键盘操作的按钮不会丢焦点。 */
function drawApps(apps) {
  const key = JSON.stringify([english, apps]);
  if (key === drawn) return;
  drawn = key;
  addLabel.textContent = t('添加应用');
  field('apps').replaceChildren(...apps.map(tile), add);
  field('apps').classList.toggle('empty', !apps.length);
  setText('apps-count', apps.length ? t`${apps.length} 个` : '');
  void loadIcons(
    apps.map(app => app.id),
    true
  );
}

function showMissing() {
  field('screen-missing').hidden = granted.permitted;
  field('control-missing').hidden = granted.controllable || !mode();
}

watch(({ endpoint, screen, settings }) => {
  /* 只在打开时沿用记住的选择，之后以界面上的为准。 */
  if (!chosen) {
    chosen = true;
    field('screen-mode').value = settings.control ? 'control' : 'view';
  }
  drawApps(settings.apps);
  const { enabled = false, mode: active, reason = 'off', viewer } = screen ?? {};
  const control = active === 'control';
  field('sharing').classList.toggle('on', enabled);
  field('screen-state').classList.toggle('online', enabled);
  setText(
    'screen-state',
    t(
      !enabled ? closings[reason]
      : control ? '已开启 · 可操作'
      : '已开启 · 只看'
    )
  );
  setText(
    'screen-viewer',
    !enabled ? ''
    : !viewer ? t('现在没有人在查看。')
    : control ? t`${desktopName(viewer.origin)} 正在查看并可操作「${viewer.app}」`
    : t`${desktopName(viewer.origin)} 正在查看「${viewer.app}」`
  );
  /* 按钮点不了时，说明先要做什么。 */
  setText(
    'screen-hint',
    enabled ? ''
    : !endpoint ? t('先启动服务，才能开启。')
    : !settings.apps.length ? t('先在下面添加应用，才能开启。')
    : ''
  );
  field('screen-on').hidden = enabled;
  field('screen-off').hidden = !enabled;
  field('screen-on').disabled = !endpoint || !screen || !settings.apps.length;
  showMissing();
});

/** 查一次两项系统授权。 */
export async function check() {
  const result = await ask('screen_check');
  if (result.error) return;
  granted = result;
  showMissing();
}

/** 缺授权时每 3 秒再看一次：本人在系统设置里打开后，提示自己消失。 */
setInterval(() => {
  if (!field('screen-missing').hidden || !field('control-missing').hidden) void check();
}, 3000);
window.addEventListener('focus', () => current().settings && void check());

const turnOn = () => change('screen_on', { control: mode() });

onAction('screen-on', async () => {
  const result = await turnOn();
  /* 开启失败多半是缺授权，重新检查并指出去哪里打开。 */
  if (result.error) return check();
  focusButton('screen-off');
});
onAction('screen-off', async () => {
  const result = await change('screen_off');
  if (!result.error) focusButton('screen-on');
});
/** 开启期间改方式立即生效；没成功就退回正在用的方式。 */
field('screen-mode').addEventListener('valuechange', () =>
  queueMicrotask(async () => {
    showMissing();
    if (!current().screen?.enabled) return;
    const result = await turnOn();
    if (!result.error) return;
    field('screen-mode').value = current().screen.mode ?? field('screen-mode').value;
    await check();
  })
);
onAction('screen-permission', () => change('screen_permission'));
onAction('control-permission', () => change('screen_permission', { input: true }));

/** 拖进来、从访达选、从列表点，最后都走这里；返回要告诉本人的话。 */
export async function addApps(request) {
  const { error, added, ignored } = await change('app_add', request);
  if (error) return '';
  const parts = [
    added.length && t`已添加 ${added.join(t('、'))}。`,
    ignored && t`${ignored} 项不能添加：只支持应用，终端、密码管理软件和系统设置除外。`
  ];
  return parts.filter(Boolean).join('') || t('已经在名单里了。');
}

let choices = [];

const waiting = new Set();
/** 只取滚到眼前的图标，几百个应用不一次全读。 */
const seen = new IntersectionObserver(entries => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting) continue;
    seen.unobserve(target);
    if (!waiting.size) setTimeout(takeIcons, 30);
    waiting.add(target.dataset.app);
  }
});
async function takeIcons() {
  const ids = [...waiting];
  waiting.clear();
  for (let at = 0; at < ids.length; at += 24) await loadIcons(ids.slice(at, at + 24));
}

function row(app) {
  const image = picture(app.id, false);
  const mark = element('em');
  const button = element(
    'button',
    { type: 'button', tabIndex: 0 },
    image,
    element('span', { textContent: app.name }),
    mark
  );
  const show = () => {
    const on = shared().some(({ id }) => id === app.id);
    button.setAttribute('aria-pressed', String(on));
    mark.textContent = t(on ? '已添加' : '添加');
  };
  button.addEventListener('click', async () => {
    if (button.getAttribute('aria-pressed') === 'true') await change('app_remove', { id: app.id });
    else showNotice(await addApps({ ids: [app.id] }));
    show();
  });
  show();
  if (!image.src) seen.observe(image);
  return button;
}

function drawChoices() {
  const wanted = field('search').value.trim().toLocaleLowerCase();
  const matched = choices.filter(app => app.name.toLocaleLowerCase().includes(wanted));
  const group = (title, apps) => (apps.length ? [element('h3', { textContent: title }), ...apps.map(row)] : []);
  field('found').replaceChildren(
    ...group(
      t('正在运行'),
      matched.filter(app => app.running)
    ),
    ...group(
      t('其他应用'),
      matched.filter(app => !app.running)
    )
  );
  setText('picker-status', matched.length ? '' : t('没有找到。可以点「从访达选择」。'));
}

async function openPicker() {
  field('search').value = '';
  field('found').replaceChildren();
  choices = [];
  field('picker').open = true;
  setText('picker-status', t('正在读取这台 Mac 上的应用…'));
  const result = await ask('app_choices');
  if (result.error) return setText('picker-status', result.error);
  ({ choices } = result);
  drawChoices();
}

field('search').addEventListener('input', drawChoices);
onAction('browse', async () => {
  const paths = await invoke('choose_apps', { title: t('选择要共享的应用') });
  if (!paths.length) return;
  field('picker').open = false;
  showNotice(await addApps({ paths }));
});
