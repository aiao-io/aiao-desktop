import { t } from './text.js';

const { core, event } = window.__TAURI__;
export const { invoke } = core;
export const listen = (name, run) => event.listen(name, run, { target: 'main' });

export const field = id => document.getElementById(id);
export const value = id => field(id).value.trim();
export const focusButton = id => field(id).querySelector('button').focus();
export function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
/** 连着的是哪个桌面：网页版显示它的来源，Mac 安装版没有网址，显示名字。 */
export const desktopName = origin => (origin === 'tauri://localhost' ? t('Aiao Desktop 安装版') : origin);
/** 点按钮；返回的任务完成前，按钮保持忙碌。 */
export const onAction = (id, run) =>
  field(id).addEventListener('action', action => {
    const task = run();
    if (task) action.detail.waitUntil(task);
  });
/** 内容没变就不写：同一句话不让读屏反复念。 */
export function setText(id, text) {
  if (field(id).textContent !== text) field(id).textContent = text;
}

export function showError(message = '', retry = false) {
  field('problem').hidden = !message;
  field('retry').hidden = !retry;
  setText('error', message);
  if (message) field('problem').scrollIntoView({ block: 'nearest' });
}

let fading;
/** 操作的结果浮在窗口下方，滚到哪里都看得到；够读完的时间就收起来，`stay` 为真时留到本人关掉、换页或做下一件事。 */
export function showNotice(message = '', stay = false) {
  clearTimeout(fading);
  setText('notice', message);
  if (message && !stay) fading = setTimeout(showNotice, 5000 + message.length * 100);
}

/** 复制 `id` 里显示的内容；不让用剪贴板时选中它，请本人按键复制。 */
export async function copy(id, done, manual) {
  try {
    await navigator.clipboard.writeText(field(id).textContent);
    showNotice(done);
  } catch {
    getSelection().selectAllChildren(field(id));
    showNotice(manual);
  }
}

/** 问一次服务；拒绝和没有回应都变成 `error`。 */
export async function ask(action, options) {
  try {
    const reply = (await invoke('gateway', { request: { action, ...options } })) ?? {};
    return reply.error ? { ...reply, error: t(reply.error) } : reply;
  } catch (error) {
    return { error: t(String(error)) };
  }
}

const watchers = [];
let state = {};
let changes = 0;
let poll;

/** 服务状态和设置，都以服务最近一次的回答为准。 */
export const current = () => state;
export const watch = run => watchers.push(run);

function update(next) {
  state = next;
  for (const run of watchers) run(next);
  clearTimeout(poll);
  if (next.endpoint) poll = setTimeout(refresh, 1000);
}

/** 服务停了，状态里就没有设置；另外读一次，界面照样能看和改。 */
export async function refresh() {
  const asked = changes;
  const status = await ask('status');
  if (asked !== changes) return;
  if (status.error) showError(status.error);
  const next = status.settings ? status : await ask('settings');
  if (asked === changes && next.settings) update(next);
}

/** 只是重新核对，不是本人的操作：不收起正在显示的结果，也不盖掉期间发生的改变。 */
export async function recheck(action) {
  const asked = changes;
  const result = await ask(action);
  if (asked === changes && result.settings) update(result);
}

/** 改变状态的操作：成功后立即刷新界面，失败时说明原因；`quiet` 时原因留给调用方说。 */
export async function change(action, options, quiet = false) {
  changes += 1;
  showError();
  showNotice();
  const result = await ask(action, options);
  changes += 1;
  if (result.settings) update(result);
  else void refresh();
  if (result.error && !quiet) showError(result.error);
  return result;
}
