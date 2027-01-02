import '@ui-sdk/web/button';
import '@ui-sdk/web/collapsible';
import '@ui-sdk/web/dialog';
import '@ui-sdk/web/input';
import '@ui-sdk/web/password-input';
import '@ui-sdk/web/progress';
import '@ui-sdk/web/segmented-control';
import '@ui-sdk/web/tabs';
import {
  ask,
  change,
  current,
  desktopName,
  field,
  focusButton,
  invoke,
  listen,
  onAction,
  refresh,
  setText,
  showError,
  showNotice,
  value,
  watch
} from './bridge.js';
import { available, connect, readOffer } from './coding.js';
import './drop.js';
import './external.js';
import { connectLan } from './lan.js';
import './pairing.js';
import './terminal.js';
import { english, setLanguage, t } from './text.js';
import './webdav.js';
import { check } from './windows.js';

/* 保存过的选择要问宿主，先按系统语言显示。 */
setLanguage('system');

const pages = field('pages');
const wide = matchMedia('(min-width: 720px)');
const turn = () => pages.setAttribute('orientation', wide.matches ? 'vertical' : 'horizontal');
wide.addEventListener('change', turn);
turn();
/* 结果只跟刚才那一页有关，换页就收起来；错误要留着。新的一页从头看起。 */
pages.addEventListener('valuechange', () => {
  showNotice();
  document.querySelector('main').scrollTop = 0;
});
field('notice-close').addEventListener('click', () => {
  showNotice();
  tabOf(pages.value).focus();
});

const tabOf = page => pages.querySelector(`ui-tabs-tab[value="${page}"] button`);
/** 换到另一页，焦点跟着过去：`at` 是那一页里的输入框或一条帮助，没有就停在导航上。 */
function visit(page, at) {
  pages.value = page;
  requestAnimationFrame(() => {
    const target = at ? field(at) : tabOf(page);
    if (target.localName === 'ui-collapsible') target.open = true;
    (target.localName === 'ui-collapsible' ? target.querySelector('button') : target).focus();
  });
}
for (const link of document.querySelectorAll('[data-go]'))
  link.addEventListener('click', () => visit(link.dataset.go, link.dataset.at));
/* 和其他 Mac 应用一样，⌘, 打开设置。 */
window.addEventListener('keydown', event => {
  if (!event.metaKey || event.key !== ',' || document.querySelector('ui-dialog-content:not([hidden])')) return;
  event.preventDefault();
  visit('settings');
});

const sources = { local: '本机', cache: '缓存', download: '已下载' };
const using = {};
let ready = false;
/** 正在启动或重启；期间不显示「已停止」，也不能再点一次。 */
let busy = false;

watch(({ endpoint, pairedOrigin, pairedExternally, settings, unsaved }) => {
  const online = Boolean(endpoint);
  field('state').classList.toggle('online', online);
  setText(
    'state',
    t(
      online ? '服务运行中'
      : busy ? '正在启动'
      : '服务已停止'
    )
  );
  const desktop = pairedOrigin && desktopName(pairedOrigin).replace(/^https?:\/\//u, '');
  setText(
    'connected',
    !online ? ''
    : !desktop ? t('没有桌面连接')
    : pairedExternally ? t`${desktop} 已从外网连接`
    : t`${desktop} 已连接`
  );
  field('start').hidden = online || busy;
  field('stop').hidden = !online;
  field('unsaved').hidden = !unsaved;
  field('language').disabled = false;
  const claude = using.claude ? ` · Claude Code：${t(sources[using.claude])}` : '';
  setText('sources', t`Node.js：${t(sources[using.node])}${claude}`);
  if (field('settings-form').dataset.saved !== `${settings.origin} ${settings.port}`) fillSettings(settings);
});

/** 导航上写明现在开着什么，不用逐页去看；服务停了就都不算开着。 */
watch(({ endpoint, settings, screen, terminal, lan, external }) => {
  setText('on-folders', String(settings.folders.length || ''));
  for (const [page, open] of Object.entries({ windows: screen, terminal, lan, external }))
    setText(`on-${page}`, endpoint && open?.enabled ? t('开') : '');
});

function fillSettings({ origin, port }) {
  field('settings-form').dataset.saved = `${origin} ${port}`;
  field('origin').value = origin;
  field('port').value = String(port);
  field('save').disabled = true;
}

const edited = () => ({ origin: value('origin').replace(/\/$/u, ''), port: Number(value('port')) });

field('settings-form').addEventListener('input', () => {
  const { origin, port } = current().settings;
  const next = edited();
  field('save').disabled = next.origin === origin && next.port === port;
});

/** 启动服务，返回失败的原因；空的是启动好了。 */
async function start(options) {
  busy = true;
  const { error } = await change('start', options, true);
  busy = false;
  if (error) await refresh();
  return error;
}

/** 换设置要重启服务。新设置启动不了时，用原来的设置把服务恢复起来，再说明原因。 */
async function restart(options) {
  const { endpoint, auth } = current();
  busy = true;
  if (endpoint) await change('stop');
  const reason = await start(options);
  if (!reason) return true;
  await start(auth === 'local' && options.auth !== 'off' ? {} : { coding: false });
  showError(reason);
  return false;
}

field('settings-form').onsubmit = async event => {
  event.preventDefault();
  if (field('save').disabled) return;
  field('save').disabled = true;
  const { auth } = current();
  /* 编码用的是 API Key 时，密钥随旧进程一起清除，重启后要重新输入。 */
  const saved = await restart({ ...edited(), ...(auth !== 'local' && { coding: false }) });
  field('save').disabled = saved;
  if (saved && auth === 'api') showError('服务已重启。Claude 编码的 API Key 不保存，请到「Claude 编码」重新输入。');
};
/** 当场换掉，再保存；没存下来时说明原因，这次仍用选的语言。 */
field('language').addEventListener('change', () => {
  const language = field('language').value;
  setLanguage(language);
  void change('language', { language, english });
});
onAction('stop', async () => {
  await change('stop');
  await refresh();
  focusButton('start');
});
onAction('start', resume);

function showProgress({ payload: { component, host, received, total } }) {
  field('transfer').hidden = false;
  field('progress').value = Math.floor((received / total) * 100);
  setText('stage', received === total ? t`正在校验并安装 ${component}…` : t`正在从 ${host} 下载 ${component}…`);
  const mib = size => (size / 1024 / 1024).toFixed(1);
  field('amount').textContent = `${mib(received)} / ${mib(total)} MiB`;
}

/** 备好 Node.js；`coding` 为真时还要 Claude Code。已经备好的不再重复。 */
async function prepare(coding) {
  if (coding ? using.claude : ready) return true;
  showError();
  setText('stage', coding ? '正在准备 Claude Code…' : t('正在检查这台 Mac 上的 Node.js…'));
  field('preparing').hidden = false;
  field('transfer').hidden = true;
  try {
    Object.assign(using, await invoke('gateway', { request: { action: 'prepare', coding, english } }));
    ready = true;
    return true;
  } catch (error) {
    showError(t(String(error)), !coding);
    return false;
  } finally {
    field('preparing').hidden = true;
  }
}

/** 打开 Mica 就启动服务，配对过的桌面随即能连上。远程窗口不会自己开启。 */
async function resume() {
  if (!available || current().settings.auth !== 'local' || !(await prepare(true)))
    return showError(await start({ coding: false }));
  const reason = await start({});
  if (!reason) return;
  const other = await start({ coding: false });
  showError(other || `Claude 编码没有启用：${reason}`);
}

/** 版本号和保存的语言由宿主给：运行环境没备好、服务起不来时也要看得到。 */
async function introduce() {
  const { version, language, error } = await ask('about');
  if (error) return;
  setText('version', version);
  field('language').value = language;
  setLanguage(language);
}

async function boot() {
  await introduce();
  if (!(await prepare(false))) return;
  busy = true;
  await refresh();
  busy = false;
  if (!current().settings) return showError(t('无法读取设置，请重试。'), true);
  void check();
  if (!current().endpoint) await resume();
  await readOffer();
}

connect({ prepare, restart });
connectLan(options => restart({ ...options, ...(current().auth !== 'local' && { coding: false }) }));
onAction('retry', boot);
void listen('problem', ({ payload }) => showError(t(payload)));
void listen('runtime-progress', showProgress).then(boot, boot);
/* 还没准备好时先不取，宿主会留着，准备好之后再读。 */
if (available)
  void listen('provider-offer', () => current().settings && readOffer()).catch(() =>
    showError('无法接收外部地址，请在「Claude 编码」里手动填写 Base URL。')
  );
