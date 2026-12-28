import '@ui-sdk/web/button';
import '@ui-sdk/web/collapsible';
import '@ui-sdk/web/input';
import '@ui-sdk/web/password-input';
import '@ui-sdk/web/progress';
import '@ui-sdk/web/segmented-control';

const { invoke } = window.__TAURI__.core;
const field = id => document.getElementById(id);
const value = id => field(id).value.trim();
const focusButton = id => field(id).querySelector('button').focus();
const onAction = (id, run) =>
  field(id).addEventListener('action', event => {
    const task = run();
    if (task) event.detail.waitUntil(task);
  });
let previous = Promise.resolve();
let revoked = false;
let poll;
let login;
let codingReady = false;
let onlineAuth;

const codingSelected = () => field('service-coding').checked;
const screenSelected = () => field('service-screen').checked;

const messages = {
  console: '已检测到本机 Console 登录。',
  none: '未检测到本机登录。',
  unsupported: '已检测到 Claude Code 登录，但不是网关可用的 Console 档案。',
  unknown: '无法检测本机登录。'
};

function useLocal() {
  return value('auth') === 'local' || (value('auth') === 'auto' && login === 'console');
}

function credentials() {
  const local = useLocal();
  return { auth: local ? 'local' : 'api', apiKey: local ? '' : value('key'), baseUrl: local ? '' : value('base') };
}

let checkVersion = 0;
let checking = false;

function updateChecks() {
  const offline = field('running').hidden;
  field('diagnostics').hidden = offline ? !codingSelected() || !login : onlineAuth === 'off';
  field('list-models').disabled = checking || (offline && field('start').disabled);
  field('models').disabled = field('test-model').disabled = checking;
}

function cancelTest() {
  field('confirmation').hidden = true;
  field('test-action').hidden = false;
  field('cost').textContent = '';
}

function resetModels() {
  checkVersion++;
  cancelTest();
  field('models').replaceChildren();
  field('choices').hidden = true;
  field('catalog').textContent = field('test-result').textContent = '';
}

function showCheck(target, text, state = '') {
  target.className = state;
  target.textContent = text;
}

async function requestCheck(model, offline, version) {
  const request = model ? { action: 'test_model', model } : { action: 'models' };
  if (offline) Object.assign(request, credentials());
  let result = await invoke('gateway', { request });
  while (result.pending && version === checkVersion) {
    await new Promise(resolve => setTimeout(resolve, 150));
    if (version !== checkVersion) return;
    result = await invoke('gateway', { request: { action: 'model_result' } });
  }
  return result;
}

function showModels(models, duration) {
  if (!models.length) return showCheck(field('catalog'), `没有可用模型，请检查账户权限。（${duration}）`);
  const select = field('models');
  select.replaceChildren(...models.map(id => new Option(id, id)));
  select.selectedIndex = 0;
  field('choices').hidden = false;
  showCheck(field('catalog'), `已读取 ${models.length} 个模型 · ${duration}`, 'success');
}

async function check(model) {
  if (checking) return;
  const offline = field('running').hidden;
  if (offline && !useLocal() && (!field('base').reportValidity() || !field('key').reportValidity())) return;
  if (!model) resetModels();
  const version = checkVersion;
  const started = performance.now();
  const target = field(model ? 'test-result' : 'catalog');
  checking = true;
  updateChecks();
  showCheck(target, model ? `正在测试 ${model}…` : '正在读取模型列表…');
  try {
    const result = await requestCheck(model, offline, version);
    if (version !== checkVersion) return;
    const duration = `${Math.round(performance.now() - started)} ms`;
    if (result.error) return showCheck(target, `${result.error}（${duration}）`, 'failure');
    if (result.tested) return showCheck(target, `测试成功 · ${model} · ${duration}`, 'success');
    showModels(result.models, duration);
  } catch {
    if (version === checkVersion) showCheck(target, '无法完成检查，请确认 Mica 运行环境正常后重试。', 'failure');
  } finally {
    checking = false;
    updateChecks();
    const trigger = model ? 'test-model' : 'list-models';
    const focused = document.activeElement;
    if (version === checkVersion && (focused === document.body || field(trigger).contains(focused))) {
      if (!model && !field('choices').hidden) field('models').focus();
      else focusButton(trigger);
    }
  }
}

onAction('list-models', () => check());
onAction('test-model', () => {
  field('test-result').textContent = '';
  field('cost').textContent = `将向 ${value('models')} 发送简短的测试消息，可能产生费用。不会发送项目或对话内容。`;
  field('test-action').hidden = true;
  field('confirmation').hidden = false;
  focusButton('cancel-test');
});
function dismissTest() {
  cancelTest();
  focusButton('test-model');
}
onAction('cancel-test', dismissTest);
field('confirmation').addEventListener('keydown', event => {
  if (event.key === 'Escape') dismissTest();
});
onAction('confirm-test', () => {
  dismissTest();
  return check(value('models'));
});
field('models').addEventListener('change', () => {
  cancelTest();
  field('test-result').textContent = '';
});
field('key').addEventListener('input', resetModels);

function showAuth() {
  const local = useLocal();
  const available = login === 'console';
  const hint =
    !local ? '请填写 API Key。'
    : available ? '将使用本机登录。'
    : '请登录 Console 后重新检测。';
  field('login').textContent = login ? messages[login] + hint : '正在检测本机登录…';
  field('login').classList.toggle('available', available && local);
  field('credentials').hidden = !login || local;
  field('secret').disabled = field('base').disabled = !codingSelected() || !login || local;
  if (local) setBase(field('base').defaultValue);
  field('detect').disabled = !login;
  field('coding-settings').hidden = !codingSelected();
  field('start').disabled =
    (!codingSelected() && !screenSelected()) || (codingSelected() && (!login || (local && !available)));
  field('accept').disabled = field('setup').hidden;
  updateChecks();
}

function clearKey() {
  resetModels();
  field('secret').value = '';
  field('secret').visible = false;
}

function setBase(base) {
  clearKey();
  field('provider').value = base;
}

async function readOffer() {
  const base = await invoke('gateway', { request: { action: 'provider' } });
  if (!base) return;
  field('suggestion').textContent = base;
  field('offer').hidden = false;
}

async function detect() {
  resetModels();
  login = undefined;
  showAuth();
  try {
    const result = await invoke('gateway', { request: { action: 'auth' } });
    login = Object.hasOwn(messages, result.login) ? result.login : 'unknown';
  } catch {
    login = 'unknown';
  }
  showAuth();
}

const closings = {
  off: '未开启',
  stopped: '已关闭',
  expired: '已到期关闭',
  permission: '屏幕录制授权已撤销，已关闭'
};
let screenOn;

function updateScreen() {
  field('screen-on').disabled = !value('screen-hours') || !field('screen-apps').querySelector('input:checked');
}

function showApps({ apps, permitted }) {
  const chosen = new Set([...field('screen-apps').querySelectorAll('input:checked')].map(input => input.value));
  field('screen-apps').replaceChildren(
    ...apps.map(({ id, name }) => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = id;
      input.tabIndex = 0;
      input.checked = chosen.has(id);
      label.append(input, name);
      return label;
    })
  );
  field('screen-missing').hidden = permitted;
  field('screen-empty').hidden = apps.length > 0;
  updateScreen();
}

async function askScreen(request) {
  field('screen-error').textContent = '';
  try {
    const result = await invoke('gateway', { request });
    if (result.error) field('screen-error').textContent = result.error;
    return result;
  } catch (error) {
    field('screen-error').textContent = String(error);
    return { error };
  }
}

async function readApps() {
  const result = await askScreen({ action: 'screen_apps' });
  if (result.apps) showApps(result);
}

const timeLeft = expiresAt => {
  const minutes = Math.max(0, Math.ceil((expiresAt - Date.now()) / 60_000));
  return minutes >= 60 ? `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分` : `${minutes} 分`;
};

function setText(id, text) {
  if (field(id).textContent !== text) field(id).textContent = text;
}

/** 远程窗口的状态每秒随服务状态一起更新；到期或从桌面侧断开时，这里也会跟着变。 */
function renderScreen(screen) {
  field('screen').hidden = !screen;
  if (!screen) return (screenOn = undefined);
  const { enabled, reason, expiresAt, apps, viewer } = screen;
  field('screen-setup').hidden = enabled;
  field('screen-active').hidden = !enabled;
  field('screen-state').classList.toggle('online', enabled);
  setText('screen-state', enabled ? '已开启 · 只看' : closings[reason]);
  if (enabled) {
    setText('screen-viewer', viewer ? `${viewer.origin} 正在查看「${viewer.app}」的窗口` : '现在没有人在查看');
    setText('screen-shared', `可以查看：${apps.join('、')}`);
    setText('screen-remaining', `剩余 ${timeLeft(expiresAt)}`);
  } else if (screenOn !== false) {
    field('screen-hours').value = '';
    field('screen-apps').replaceChildren();
    void readApps();
  }
  screenOn = enabled;
}

function render({ endpoint, origin, pairedOrigin, paired, expiresAt, code, auth, screen }) {
  const online = Boolean(endpoint);
  renderScreen(screen);
  const wasOnline = !field('running').hidden;
  if (wasOnline !== online) resetModels();
  field('setup').hidden = online;
  field('running').hidden = !online;
  onlineAuth = auth;
  updateChecks();
  field('stop-first').hidden = !online;
  field('accept').disabled = online;
  field('state').classList.toggle('online', online);
  const state =
    !online ? '未启动'
    : paired ? '已配对'
    : revoked ? '配对已撤销'
    : expiresAt ? '等待配对'
    : '配对码已过期';
  if (field('state').textContent !== state) field('state').textContent = state;
  if (code) field('code').value = code;
  if (!expiresAt) {
    field('code').value = '';
    field('notice').textContent = '';
  }
  if (!online) return;
  field('active-auth').textContent =
    auth === 'off' ? '当前服务：远程窗口'
    : auth === 'local' ? '当前认证：本机 Console'
    : '当前认证：API Key';
  field('active-port').textContent = new URL(endpoint).port;
  field('endpoint').textContent = endpoint;
  field('active-origin').textContent = origin || pairedOrigin || '凭一次性配对码连接';
  const remaining = Math.ceil((expiresAt - Date.now()) / 1000);
  field('copy').disabled = !value('code') || remaining <= 0;
  field('revoke').disabled = !paired && !expiresAt;
  field('expiry').textContent =
    value('code') ? `剩余 ${Math.max(0, remaining)} 秒 · 请勿将配对码发给他人`
    : paired ? '已完成配对。新配对会替换现有连接。'
    : '请重新生成配对码后连接。';
}

function command(action, options = {}) {
  previous = previous.then(() => run(action, options));
  return previous;
}

async function run(action, options) {
  clearTimeout(poll);
  field('error').textContent = '';
  if (action !== 'status') field('notice').textContent = '';
  try {
    if (action === 'auth') return await detect();
    const result = await invoke('gateway', { request: { action, ...options } });
    if (result.error) throw new Error(result.error);
    if (action !== 'status') revoked = action === 'revoke';
    render(result);
    if (result.endpoint) poll = setTimeout(() => command('status'), 1000);
    if (action === 'start') {
      clearKey();
      if (result.screen) field('screen-hours').focus();
      else focusButton('copy');
    }
    if (!result.endpoint && codingSelected() && codingReady) await detect();
    if (action === 'stop') field(codingSelected() ? 'service-coding' : 'service-screen').focus();
    if (action === 'revoke') focusButton('issue');
    if (action === 'issue') focusButton('copy');
  } catch (error) {
    render({});
    if (codingSelected() && (!login || options.auth === 'local')) await detect();
    field('error').textContent = error instanceof Error ? error.message : String(error);
  }
}

field('auth').addEventListener('valuechange', () => {
  resetModels();
  field('error').textContent = '';
  queueMicrotask(showAuth);
});
field('provider').addEventListener('valuechange', clearKey);
onAction('reset', () => {
  setBase(field('base').defaultValue);
  field('key').focus();
});
onAction('accept', () => {
  field('offer').hidden = true;
  field('auth').value = 'api';
  field('error').textContent = '';
  field('service-coding').checked = true;
  setBase(field('suggestion').textContent);
  showAuth();
  field('key').focus();
  return prepareCoding();
});
onAction('dismiss', () => {
  field('offer').hidden = true;
  if (!field('running').hidden) focusButton('issue');
  else if (!field('recovery').hidden) focusButton('retry');
  else field('auth').api.focus();
});
onAction('detect', () => command('auth'));
field('advanced').addEventListener('invalid', () => (field('advanced').open = true), true);
onAction('choose', async () => {
  const path = await invoke('choose_projects');
  if (path) field('directory').value = path;
});
field('setup').onsubmit = async event => {
  event.preventDefault();
  if (field('start').disabled) return;
  field('start').disabled = field('auth').disabled = field('detect').disabled = field('accept').disabled = true;
  updateChecks();
  await command('start', {
    coding: codingSelected(),
    screen: screenSelected(),
    ...(codingSelected() && credentials()),
    origin: value('origin').replace(/\/$/u, ''),
    port: Number(value('port')),
    projectsRoot: value('projects')
  });
  field('auth').disabled = false;
  showAuth();
};
for (const action of ['issue', 'revoke', 'stop']) onAction(action, () => command(action));
field('screen-setup').addEventListener('change', updateScreen);
field('screen-setup').onsubmit = async event => {
  event.preventDefault();
  if (field('screen-on').disabled) return;
  const apps = [...field('screen-apps').querySelectorAll('input:checked')].map(input => input.value);
  const result = await askScreen({ action: 'screen_on', hours: Number(value('screen-hours')), apps });
  if (result.error) return readMissing();
  render(result);
  focusButton('screen-off');
};
/** 开启失败多半是缺授权，重新检查并指出去哪里打开，保留失败说明。 */
async function readMissing() {
  const message = field('screen-error').textContent;
  await readApps();
  if (!field('screen-error').textContent) field('screen-error').textContent = message;
}
onAction('screen-refresh', readApps);
onAction('screen-permission', () => askScreen({ action: 'screen_permission' }));
onAction('screen-off', async () => {
  const result = await askScreen({ action: 'screen_off' });
  if (!result.error) render(result);
  field('screen-hours').focus();
});
onAction('copy', async () => {
  try {
    await navigator.clipboard.writeText(value('code'));
    field('notice').textContent = '已复制配对码。';
  } catch {
    field('code').select();
    field('notice').textContent = '已选中配对码，请按 ⌘C 复制。';
  }
});
const sources = { local: '本机', cache: '缓存', download: '已下载' };

function showSources(result) {
  codingReady = Boolean(result.claude);
  field('sources').textContent =
    `Node.js：${sources[result.node]}${result.claude ? ' · Claude Code：' + sources[result.claude] : ''}`;
}

async function prepareCoding() {
  showAuth();
  if (!codingSelected() || codingReady) return;
  try {
    field('preparing').hidden = false;
    field('stage').textContent = '正在准备 Claude Code…';
    showSources(await invoke('gateway', { request: { action: 'prepare', coding: true } }));
    if (codingSelected()) await detect();
  } catch (error) {
    field('service-coding').checked = false;
    field('error').textContent = String(error);
  } finally {
    field('preparing').hidden = field('transfer').hidden = true;
    showAuth();
  }
}

field('service-coding').addEventListener('change', prepareCoding);
field('service-screen').addEventListener('change', showAuth);

function showProgress({ payload: { component, host, received, total } }) {
  field('transfer').hidden = false;
  field('progress').value = Math.floor((received / total) * 100);
  const stage = received === total ? `正在校验并安装 ${component}…` : `正在从 ${host} 下载 ${component}…`;
  if (field('stage').textContent !== stage) field('stage').textContent = stage;
  const mib = size => (size / 1024 / 1024).toFixed(1);
  field('amount').textContent = `${mib(received)} / ${mib(total)} MiB`;
}

async function prepare() {
  field('error').textContent = '';
  field('recovery').hidden = field('transfer').hidden = true;
  field('stage').textContent = '正在检查这台 Mac 上的 Node.js…';
  try {
    const result = await invoke('gateway', { request: { action: 'prepare', coding: false } });
    field('window-service').hidden = !result.screenAvailable;
    field('service-screen').checked = Boolean(result.screenAvailable);
    field('service-coding').checked = !result.screenAvailable;
    showSources(result);
    field('preparing').hidden = true;
    await command('status');
    await prepareCoding();
  } catch (error) {
    field('transfer').hidden = true;
    field('stage').textContent = '运行环境尚未就绪。';
    field('error').textContent = String(error);
    field('recovery').hidden = false;
  }
}

onAction('retry', prepare);
void window.__TAURI__.event.listen('runtime-progress', showProgress, { target: 'main' }).then(prepare, prepare);
void window.__TAURI__.event
  .listen('provider-offer', readOffer, { target: 'main' })
  .then(readOffer)
  .catch(() => {
    field('error').textContent = '无法接收外部地址，请在 API 模式下手动填写 Base URL。';
  });
