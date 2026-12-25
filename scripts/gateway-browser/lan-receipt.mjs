import { stripVTControlCharacters } from 'node:util';

/** `lan-recovery.mjs` 的全部步骤，与每一步实际测到的验收条款。条款要它名下的步骤都通过才算测到。 */
export const STEPS = Object.freeze({
  unregistered: { title: '没有登记目标时，会话里没有可选的远程目标，也不能发送', covers: ['US-210 AC#4'] },
  consent: { title: '没有勾选授权声明就不能登记', covers: ['US-210 AC#4'] },
  capability: { title: '没有授权编码的目标不能配对，也不出现在会话的目标里', covers: ['US-210 AC#4'] },
  wrongCode: { title: '错误配对码被拒绝，目标不进入已连接', covers: ['US-210 AC#3', 'US-213 AC#11'] },
  connected: {
    title: '新配对码连接成功，会话标出登记目标的名字与地址',
    covers: ['US-210 AC#3', 'US-210 AC#4', 'US-213 AC#11']
  },
  disconnected: { title: '主动断开后目标与会话都不再显示已连接，新码可以重新连接', covers: ['US-210 AC#3'] },
  running: { title: '一轮完整回复，另一轮停在进行中', covers: ['US-213 AC#12'] },
  outage: { title: '网关停掉后不再显示已连接，重连明确失败', covers: ['US-210 AC#3', 'US-213 AC#11'] },
  restarted: { title: '网关重启后旧配对码不能复用，新码可以恢复，目标身份不变', covers: ['US-210 AC#3'] },
  replayed: { title: '会话回放：完成的一轮只出现一次，中断的一轮保留原文并标为中断', covers: ['US-213 AC#12'] },
  continued: { title: '从回放继续同一会话并取得完整回复，之前的记录仍可读', covers: ['US-213 AC#12'] },
  caughtUp: { title: '断线后才说完的一轮，重连后补齐全文且只出现一次', covers: ['US-213 AC#12'] },
  unrecoverable: { title: '网关没有中断会话的记录时明确说明，并能开始新会话', covers: ['US-213 AC#12'] },
  removed: { title: '删除已连接的目标后连接断开，会话里不再有这个目标', covers: ['US-210 AC#4'] }
});

/** 脚本测不到的情形：跟着回执走，关闭故事时由人判断要不要另外取证。 */
const LIMITS = Object.freeze([
  '断线都由结束网关进程造成；网关仍在运行、只有网络中断的情形没有测',
  '浏览器关闭了本地网络访问检查，真实浏览器的一次性授权提示没有测'
]);

const criteria = [...new Set(Object.values(STEPS).flatMap(({ covers }) => covers))].toSorted((a, b) =>
  a.localeCompare(b, 'en', { numeric: true })
);

function coverage(criterion, steps) {
  const done = new Set(steps.filter(step => step.passed).map(({ id }) => id));
  const own = Object.entries(STEPS).filter(([, { covers }]) => covers.includes(criterion));
  const titles = wanted => own.filter(([id]) => done.has(id) === wanted).map(([, { title }]) => title);
  return { criterion, covered: titles(true), notCovered: titles(false) };
}

/** 出错时最后一步若已通过，错误就发生在步骤之外，比如重启网关或登记目标时。 */
function describeFailure(error, steps, codes) {
  const plain = stripVTControlCharacters(error.message);
  const message = codes.reduce((text, code) => text.replaceAll(code, '<配对码>'), plain);
  const last = steps.at(-1);
  if (last && !last.passed) return { step: last.step, message };
  return { step: null, after: last?.step ?? null, message };
}

/**
 * 回执里关于「测到了什么」的部分。同机演练证明的只是脚本能用，所以只有跨机且全部通过才列出条款。
 *
 * @param {object} run `scope` 目标没起来时为 null；`steps` 按执行顺序；`codes` 用过的配对码，不写进回执
 */
export function recoveryReceipt({ scope, steps, error, codes = [] }) {
  const covered = criteria.map(criterion => coverage(criterion, steps));
  const passed = !error && covered.every(({ notCovered }) => notCovered.length === 0);
  return {
    scope,
    passed,
    failure: error ? describeFailure(error, steps, codes) : null,
    accepts: passed && scope === 'two-devices' ? criteria : [],
    criteria: covered,
    limits: LIMITS,
    steps
  };
}
