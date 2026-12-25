import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { expect } from 'playwright/test';
import {
  authorizeRegistration,
  connectTarget,
  fillRegistration,
  registerTarget,
  removeTarget
} from './gateway-target.mjs';
import { openLanDesktop } from './lan-desktop.mjs';
import { recoveryReceipt, STEPS } from './lan-receipt.mjs';
import { acceptanceScope, DESKTOP, RECOVERY } from './lan-support.mjs';
import { startLanTarget } from './lan-target.mjs';

/**
 * A 机的连接与会话恢复验收（US-210 AC#3 / AC#4，US-213 AC#11 / AC#12）：未登记与未授权的目标、错误配对码、连接、
 * 主动断开、网关崩溃、旧码复用、重连、会话回放与续聊、断线后补齐、不可恢复的会话、删除目标。
 * B 机的动作由操作者在 `lan-target.mjs --recovery` 的终端里做，脚本逐步提示。
 *
 *   LAN_GATEWAY_URL=https://<LAN_IP>:4499 LAN_CERT=<证书副本> node scripts/gateway-browser/lan-recovery.mjs --receipt=<文件>
 *   node scripts/gateway-browser/lan-recovery.mjs --loopback   # 本机演练：自己起受验目标，全程自动
 *
 * 步骤与验收条款的对应、回执的判定见 lan-receipt.mjs。网关地址属于本机时 scope 是 same-machine、accepts 为空，
 * 不能拿来关闭故事。
 */

const NAME = 'LAN node';
const CONTINUE = 'Continue this conversation';
/** 恢复替身的三种提示在回放里各应是什么样子。 */
const REPLAYS = {
  [RECOVERY.complete]: { reply: '桌面', state: 'Completed' },
  [RECOVERY.hold]: { reply: '桌面', state: 'Reply interrupted' },
  [RECOVERY.late]: { reply: '桌面恢复', state: 'Completed' }
};

/** 操作者站在 B 机前：脚本只提示，配对码由人抄过来，不经网络取。 */
function operatorTarget() {
  const { LAN_GATEWAY_URL: gatewayUrl, LAN_CERT: cert } = process.env;
  if (!gatewayUrl || !cert) throw new Error('Set LAN_GATEWAY_URL and LAN_CERT, or pass --loopback');
  if (!process.stdin.isTTY) throw new Error('跨机验收要在交互终端里运行');
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  return {
    gatewayUrl,
    cert,
    code: async () => (await terminal.question('在 B 机按回车，把新配对码粘贴到这里：')).trim(),
    stop: () => terminal.question('在 B 机输入 stop，看到「网关已停止」后在这里按回车：'),
    start: () => terminal.question('在 B 机输入 start，看到「网关已重启」后在这里按回车：'),
    forget: () => terminal.question('在 B 机输入 forget，看到「会话历史已清空」后在这里按回车：'),
    close: () => terminal.close()
  };
}

/** 桌面发往受验网关的请求，与还开着的连接。 */
function watchGateway(page, gatewayUrl) {
  const { host } = new URL(gatewayUrl);
  const requests = [];
  const sockets = new Set();
  page.on('request', request => new URL(request.url()).host === host && requests.push(request.url()));
  page.on('websocket', socket => {
    if (new URL(socket.url()).host !== host) return;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  return { requests, sockets };
}

/** 各步骤共用的界面元素与操作。 */
function createScene(target, desktop) {
  const { page, launch, win } = desktop;
  const row = win('settings').getByRole('region', { name: 'Remote targets' }).locator('[data-target-id]');
  const lease = row.locator('[data-connection-id]');
  const coding = win('coding');
  const status = coding.locator('.endpoint').getByRole('status');
  const history = coding.getByRole('region', { name: 'Conversation history' });
  const button = name => coding.getByRole('button', { name, exact: true });
  const attempt = async code => {
    await row.getByLabel('Pairing code').fill(code);
    await row.getByRole('button', { name: 'Connect', exact: true }).click();
  };
  /** 用新码连接；配对表单要已经展开。 */
  const connect = async code => {
    await connectTarget(page, row, target.gatewayUrl, code);
    await expect(lease).toBeVisible();
  };
  /** 打开会话并等到能发送：模型目录读完之前发送会被忽略，草稿留在输入框里。 */
  const openConnected = async () => {
    await launch('cladue');
    await expect(status).toHaveText('Connected');
    await expect(coding.getByRole('combobox', { name: /^Model:/u })).toBeEnabled();
  };
  /** 会话里没有可选的远程目标，也没有发送入口。先等配对表单出现，「没有」才有意义。 */
  const expectNoTarget = async () => {
    await launch('cladue');
    await expect(coding.getByLabel('Pairing code')).toBeVisible();
    await expect(coding.locator('.endpoint .env')).toContainText('This computer');
    await expect(status).toHaveText('Disconnected');
    await expect(coding.getByRole('combobox', { name: 'Target', exact: true })).toHaveCount(0);
    await expect(button('Send')).toHaveCount(0);
  };
  const send = async prompt => {
    await coding.getByLabel('Message').fill(prompt);
    await button('Send').click();
  };
  const replies = prompt => coding.locator('article').filter({ hasText: prompt }).locator('[data-reply]');
  const sendAndFinish = async prompt => {
    await send(prompt);
    await expect(replies(prompt).last()).toHaveText('桌面', { timeout: 30_000 });
    await expect(button('Cancel')).toHaveCount(0);
  };
  /** 发一条停在半路的提示。 */
  const sendAndHold = async prompt => {
    await send(prompt);
    await expect(replies(prompt)).toHaveText('桌面', { timeout: 30_000 });
    await expect(button('Cancel')).toBeVisible();
  };
  /** 从列表重新读一次会话，不看留在界面里的内容。 */
  const reopen = async title => {
    await button('New').click();
    await coding.getByRole('button', { name: 'Session history' }).click();
    await button(title).click();
  };
  /** 逐轮核对回放里的提示、回复与状态。 */
  const expectReplay = async prompts => {
    const expected = prompts.map(prompt => REPLAYS[prompt]);
    await expect(history.locator('.user-message')).toHaveText(prompts);
    for (const text of new Set(Object.values(REPLAYS).map(({ reply }) => reply)))
      await expect(history.getByText(text, { exact: true })).toHaveCount(
        expected.filter(({ reply }) => reply === text).length
      );
    await expect(history).not.toContainText('No response requested.');
    await expect(history.locator('[data-outcome], [role="status"]')).toHaveText(expected.map(({ state }) => state));
  };
  const elements = { row, lease, coding, status, history, button };
  return {
    ...elements,
    attempt,
    connect,
    openConnected,
    expectNoTarget,
    sendAndFinish,
    sendAndHold,
    reopen,
    expectReplay
  };
}

/** 没有登记、没有授权时，桌面不会去连网关。 */
async function refuseUnregistered({ target, desktop, scene, record, traffic }) {
  const { gatewayUrl } = target;
  await record('unregistered', () => scene.expectNoTarget());

  let pane;
  await record('consent', async () => {
    pane = await fillRegistration(desktop, gatewayUrl, NAME, ['files']);
    await pane.getByRole('button', { name: 'Register target' }).click();
    await expect(pane.getByLabel('Target name')).toHaveValue(NAME);
    await expect(scene.row).toHaveCount(0);
  });

  await record('capability', async () => {
    await authorizeRegistration(pane, gatewayUrl);
    await expect(scene.row).toHaveCount(1);
    await expect(scene.row.getByRole('button', { name: 'Pair…', exact: true })).toHaveCount(0);
    await scene.expectNoTarget();
    expect(traffic.requests).toEqual([]);
    await desktop.launch('Settings');
    await removeTarget(scene.row);
  });
}

/** 登记、配对、主动断开再连上；返回第一个配对码与目标编号，后面核对码不能再用、目标没有换。 */
async function connectAndDisconnect({ target, desktop, scene, record }) {
  const { launch } = desktop;
  const { row, lease, coding, status } = scene;
  await registerTarget(desktop, target.gatewayUrl, NAME, ['coding']);
  /* 趁设置窗口在前面读：后台窗口是 aria-hidden，按角色找不到。 */
  const identity = await row.getAttribute('data-target-id');
  await record('wrongCode', async () => {
    await row.getByRole('button', { name: 'Pair…', exact: true }).click();
    await scene.attempt('invalid');
    await expect(row).toContainText('Pairing rejected');
    await expect(lease).toHaveCount(0);
  });

  const usedCode = await target.code();
  await record('connected', async () => {
    await scene.connect(usedCode);
    await scene.openConnected();
    const title = `${NAME} · Linux · ${target.gatewayUrl}`;
    await expect(coding.locator('.endpoint .env')).toHaveAttribute('title', title);
  });

  await record('disconnected', async () => {
    await launch('Settings');
    await row.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await expect(row).toContainText('Disconnected');
    await expect(lease).toHaveCount(0);
    await launch('cladue');
    await expect(status).toHaveText('Disconnected');
    await expect(scene.button('Send')).toHaveCount(0);
    await launch('Settings');
    await row.getByRole('button', { name: 'Pair…', exact: true }).click();
    await scene.connect(await target.code());
    await scene.openConnected();
  });
  return { usedCode, identity };
}

/** 一轮完成、一轮停在半路时网关崩溃，重启后恢复同一个会话。 */
async function recoverConversation({ target, desktop, scene, record, checkpoint }, { usedCode, identity }) {
  const { launch } = desktop;
  const { row, lease, status } = scene;
  await record('running', async () => {
    await scene.sendAndFinish(RECOVERY.complete);
    /* 不点继续就是另开会话；要验的是同一会话里一轮完成、一轮中断。 */
    await scene.button(CONTINUE).click();
    await scene.sendAndHold(RECOVERY.hold);
    await checkpoint('before-disconnect');
  });

  await target.stop();
  await record('outage', async () => {
    await expect(status).toHaveText('Disconnected', { timeout: 30_000 });
    await checkpoint('disconnected');
    await launch('Settings');
    await expect(row).toContainText('Disconnected');
    await expect(lease).toHaveCount(0);
    /* 配对表单在断开后自己重新展开，不用再点 Pair…。 */
    await scene.attempt(usedCode);
    const shown = row.getByRole('status');
    await expect(shown).not.toHaveText(/^\s*(Connected|Connecting…?|Disconnected)\s*$/u, { timeout: 30_000 });
    await expect(lease).toHaveCount(0);
    return { shown: (await shown.textContent()).trim() };
  });

  await target.start();
  await record('restarted', async () => {
    await scene.attempt(usedCode);
    await expect(row).toContainText('Pairing rejected');
    await expect(lease).toHaveCount(0);
    await scene.connect(await target.code());
    expect(await row.getAttribute('data-target-id')).toBe(identity);
  });

  await record('replayed', async () => {
    await launch('cladue');
    await expect(status).toHaveText('Connected');
    await scene.expectReplay([RECOVERY.complete, RECOVERY.hold]);
    await checkpoint('reconnected');
  });

  await record('continued', async () => {
    await scene.history.getByRole('button', { name: CONTINUE }).click();
    await scene.sendAndFinish(RECOVERY.complete);
    /* 回放停在续聊前读到的内容，新的一轮在它下方；从列表重新打开，才看得到三轮同在一个会话里。 */
    await scene.reopen(RECOVERY.complete);
    await scene.expectReplay([RECOVERY.complete, RECOVERY.hold, RECOVERY.complete]);
    await checkpoint('continued');
  });
}

/** 停掉网关、重启并重新配对；`offline` 在网关停着时做。 */
async function restartGateway({ target, desktop, scene }, offline = () => undefined) {
  await target.stop();
  await expect(scene.status).toHaveText('Disconnected', { timeout: 30_000 });
  await offline();
  await target.start();
  await desktop.launch('Settings');
  await scene.connect(await target.code());
  await scene.openConnected();
}

/** 断线期间模型说完的一轮要补齐；历史没了的会话要说清楚，并能另开。 */
async function catchUpAndStartOver(run) {
  const { target, scene, record, checkpoint } = run;
  await record('caughtUp', async () => {
    await scene.button('New').click();
    await scene.sendAndHold(RECOVERY.late);
    await restartGateway(run);
    /* 模型子进程可能比重连晚一点写完，重新读几次；全文多出一份就永远对不上。 */
    await expect(async () => {
      await scene.reopen(RECOVERY.late);
      await scene.expectReplay([RECOVERY.late]);
    }).toPass({ timeout: 60_000 });
    await checkpoint('caught-up');
  });

  await record('unrecoverable', async () => {
    await restartGateway(run, target.forget);
    const missing = 'The gateway has no history for the interrupted conversation. You can start a new conversation.';
    await expect(scene.coding.getByRole('alert').filter({ hasText: missing })).toBeVisible();
    await expect(scene.history).toHaveCount(0);
    await expect(scene.button(CONTINUE)).toHaveCount(0);
    await checkpoint('unrecoverable');
    await scene.sendAndFinish(RECOVERY.complete);
    await scene.reopen(RECOVERY.complete);
    await scene.expectReplay([RECOVERY.complete]);
  });
}

/** 依次跑每一步并记下结果；一步失败，后面的都不再跑。 */
async function runSteps(target, desktop, record, checkpoint) {
  const { page, launch, win } = desktop;
  const traffic = watchGateway(page, target.gatewayUrl);
  await page.goto(`${DESKTOP}/?boot=0`);
  await win('finder').waitFor();
  const { sockets } = traffic;
  const run = { target, desktop, record, checkpoint, traffic, scene: createScene(target, desktop) };
  await refuseUnregistered(run);
  await recoverConversation(run, await connectAndDisconnect(run));
  await catchUpAndStartOver(run);
  await record('removed', async () => {
    expect(sockets.size).toBeGreaterThan(0);
    await launch('Settings');
    await removeTarget(run.scene.row);
    await expect.poll(() => sockets.size).toBe(0);
    await run.scene.expectNoTarget();
  });
}

const { values } = parseArgs({ options: { loopback: { type: 'boolean' }, receipt: { type: 'string' } } });
const steps = [];
const codes = [];
let target;
let desktop;
let error;
let browser;
let scope = null;

/** 回执旁边留一张截图；没要回执就不留。 */
async function checkpoint(name) {
  if (values.receipt) await desktop.page.screenshot({ path: `${values.receipt.replace(/\.json$/u, '')}-${name}.png` });
}

async function record(id, work) {
  const entry = { id, step: STEPS[id].title, passed: false, startedAt: new Date().toISOString() };
  steps.push(entry);
  try {
    Object.assign(entry, await work(), { passed: true });
  } finally {
    console.log(`${entry.passed ? '✓' : '✗'} ${entry.step}`);
  }
}

/** 记下用过的配对码：出错的文字可能带着输入框的内容，写回执时要去掉。 */
function withCodes(source) {
  const code = async () => {
    const value = await source.code();
    if (value) codes.push(value);
    return value;
  };
  return { ...source, code };
}

try {
  target = withCodes(
    values.loopback ? await startLanTarget({ address: '127.0.0.1', recovery: true }) : operatorTarget()
  );
  scope = acceptanceScope(target.gatewayUrl);
  desktop = await openLanDesktop({ gatewayUrl: target.gatewayUrl, certPath: target.cert });
  browser = desktop.browser.version();
  await runSteps(target, desktop, record, checkpoint);
} catch (cause) {
  error = cause;
  /* 截不了图只报告一声，不盖住原来的失败。 */
  if (desktop) await checkpoint('failed').catch(reason => console.error(`截图失败：${reason.message}`));
}
/* 收尾失败也要写进回执；已经有失败时保留先发生的那一个。 */
for (const close of [async () => desktop?.browser.close(), async () => target?.close()])
  await close().catch(reason => {
    console.error(`收尾失败：${reason.message}`);
    error ??= reason;
  });

const receipt = {
  measurement: 'lan-connection-recovery',
  measuredAt: new Date().toISOString(),
  environment: { os: process.platform, arch: process.arch, node: process.version, browser },
  ...recoveryReceipt({ scope, steps, error, codes })
};
if (receipt.failure) console.error(receipt.failure.message);
if (values.receipt) {
  await mkdir(dirname(values.receipt), { recursive: true });
  await writeFile(values.receipt, `${JSON.stringify(receipt, null, 2)}\n`);
}
console.log(JSON.stringify(receipt));
if (scope === 'same-machine') console.log('本机演练，不是局域网验收：不能用来关闭 US-210 或 US-213。');
process.exitCode = receipt.passed ? 0 : 1;
