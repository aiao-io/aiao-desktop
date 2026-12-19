const { invoke } = window.__TAURI__.core;
const field = id => document.getElementById(id);
const value = id => field(id).value.trim();
let previous = Promise.resolve();
let revoked = false;
let poll;
let login;

const messages = {
  console: '已检测到本机 Console 登录。',
  none: '未检测到本机登录。',
  unsupported: '已检测到 Claude Code 登录，但不是网关可用的 Console 档案。',
  unknown: '无法检测本机登录。'
};

function useLocal() {
  return value('auth') === 'local' || (value('auth') === 'auto' && login === 'console');
}

function showAuth() {
  const local = useLocal();
  const available = login === 'console';
  const hint =
    !local ? '请填写 API Key。'
    : available ? '将使用本机登录。'
    : '请登录 Console 后重新检测。';
  field('login').textContent = login ? messages[login] + hint : '正在检测本机登录…';
  field('login').classList.toggle('available', available && local);
  field('credentials').hidden = field('provider').hidden = !login || local;
  field('key').disabled = field('base').disabled = !login || local;
  if (local) field('key').value = field('base').value = '';
  field('detect').disabled = !login;
  field('start').disabled = !login || (local && !available);
}

async function detect() {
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

function render({ endpoint, paired, expiresAt, code, auth }) {
  const online = Boolean(endpoint);
  field('setup').hidden = online;
  field('running').hidden = !online;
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
  field('active-auth').textContent = auth === 'local' ? '当前认证：本机 Console' : '当前认证：API Key';
  field('active-port').textContent = new URL(endpoint).port;
  field('endpoint').textContent = endpoint;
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
      field('key').value = '';
      field('copy').focus();
    }
    if (!result.endpoint) await detect();
    if (action === 'stop') field('auth').focus();
    if (action === 'revoke') field('issue').focus();
    if (action === 'issue') field('copy').focus();
  } catch (error) {
    render({});
    if (!login || options.auth === 'local') await detect();
    field('error').textContent = error instanceof Error ? error.message : String(error);
  }
}

field('auth').onchange = () => {
  field('error').textContent = '';
  showAuth();
};
field('detect').onclick = () => command('auth');
field('advanced').addEventListener('invalid', () => (field('advanced').open = true), true);
field('choose').onclick = async () => {
  const path = await invoke('choose_projects');
  if (path) field('projects').value = path;
};
field('setup').onsubmit = async event => {
  event.preventDefault();
  if (field('start').disabled) return;
  const local = useLocal();
  field('start').disabled = field('auth').disabled = field('detect').disabled = true;
  await command('start', {
    auth: local ? 'local' : 'api',
    origin: value('origin'),
    port: Number(value('port')),
    apiKey: local ? '' : value('key'),
    baseUrl: local ? '' : value('base'),
    projectsRoot: value('projects')
  });
  field('auth').disabled = false;
  showAuth();
};
for (const action of ['issue', 'revoke', 'stop']) field(action).onclick = () => command(action);
field('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(value('code'));
    field('notice').textContent = '已复制配对码。';
  } catch {
    field('code').select();
    field('notice').textContent = '已选中配对码，请按 ⌘C 复制。';
  }
};
void command('status');
