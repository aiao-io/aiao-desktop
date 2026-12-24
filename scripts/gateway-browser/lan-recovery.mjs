import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { expect } from 'playwright/test';
import { connectTarget, registerTarget } from './gateway-target.mjs';
import { openLanDesktop } from './lan-desktop.mjs';
import { acceptanceScope, DESKTOP } from './lan-support.mjs';
import { startLanTarget } from './lan-target.mjs';

/**
 * A 机的连接与会话恢复验收（US-210 AC#3 / AC#4，US-213 AC#11 / AC#12）：错误配对码、连接、网关停掉、
 * 旧码复用、重连、会话回放与续聊。B 机的动作由操作者在 `lan-target.mjs --recovery` 的终端里做，脚本逐步提示。
 *
 *   LAN_GATEWAY_URL=https://<LAN_IP>:4499 LAN_CERT=<证书副本> node scripts/gateway-browser/lan-recovery.mjs --receipt=<文件>
 *   node scripts/gateway-browser/lan-recovery.mjs --loopback   # 本机演练：自己起受验目标，全程自动
 *
 * 网关地址属于本机时，回执的 scope 是 same-machine、accepts 为空，不能拿来关闭故事。
 */

const NAME = 'LAN node';
const COMPLETE = 'LAN recovery: complete';
const HOLD = 'LAN recovery: hold';
const CONTINUE = 'Continue this conversation';
const CRITERIA = ['US-210 AC#3', 'US-210 AC#4', 'US-213 AC#11', 'US-213 AC#12'];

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
    close: () => terminal.close()
  };
}

/** 依次跑每一步并记下结果；一步失败，后面的都不再跑。 */
async function runSteps(target, desktop, record, checkpoint) {
  const { page, launch, win } = desktop;
  await page.goto(`${DESKTOP}/?boot=0`);
  await win('finder').waitFor();
  const row = await registerTarget({ launch, win }, target.gatewayUrl, NAME, ['coding']);
  const identity = await row.getAttribute('data-target-id');
  const lease = row.locator('[data-connection-id]');
  const attempt = async code => {
    await row.getByLabel('Pairing code').fill(code);
    await row.getByRole('button', { name: 'Connect', exact: true }).click();
  };

  await record('错误配对码被拒绝，目标不进入已连接', async () => {
    await row.getByRole('button', { name: 'Pair…', exact: true }).click();
    await attempt('invalid');
    await expect(row).toContainText('Pairing rejected');
    await expect(lease).toHaveCount(0);
  });

  const usedCode = await target.code();
  const coding = win('coding');
  const status = coding.locator('.endpoint').getByRole('status');
  await record('新配对码连接成功，会话标出登记目标的名字与地址', async () => {
    await connectTarget(page, row, target.gatewayUrl, usedCode);
    await expect(lease).toBeVisible();
    await launch('cladue');
    await expect(coding.locator('.endpoint .env')).toHaveAttribute('title', `${NAME} · Linux · ${target.gatewayUrl}`);
    await expect(status).toHaveText('Connected');
    /* 模型目录读完之前发送会被忽略，草稿留在输入框里。 */
    await expect(coding.getByRole('combobox', { name: /^Model:/u })).toBeEnabled();
  });

  const send = async prompt => {
    await coding.getByLabel('Message').fill(prompt);
    await coding.getByRole('button', { name: 'Send', exact: true }).click();
  };
  const replies = prompt => coding.locator('article').filter({ hasText: prompt }).locator('[data-reply]');
  await record('一轮完整回复，另一轮停在进行中', async () => {
    await send(COMPLETE);
    await expect(replies(COMPLETE)).toHaveText('桌面', { timeout: 30_000 });
    await expect(coding.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0);
    /* 不点继续就是另开会话；要验的是同一会话里一轮完成、一轮中断。 */
    await coding.getByRole('button', { name: CONTINUE }).click();
    await send(HOLD);
    await expect(replies(HOLD)).toHaveText('桌面', { timeout: 30_000 });
    await expect(coding.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
    await checkpoint('before-disconnect');
  });

  await target.stop();
  await record('网关停掉后不再显示已连接，重连明确失败', async () => {
    await expect(status).toHaveText('Disconnected', { timeout: 30_000 });
    await checkpoint('disconnected');
    await launch('Settings');
    await expect(row).toContainText('Disconnected');
    await expect(lease).toHaveCount(0);
    /* 配对表单在断开后自己重新展开，不用再点 Pair…。 */
    await attempt(usedCode);
    const shown = row.getByRole('status');
    await expect(shown).not.toHaveText(/^\s*(Connected|Connecting…?|Disconnected)\s*$/u, { timeout: 30_000 });
    await expect(lease).toHaveCount(0);
    return { shown: (await shown.textContent()).trim() };
  });

  await target.start();
  await record('网关重启后旧配对码不能复用，新码可以恢复，目标身份不变', async () => {
    await attempt(usedCode);
    await expect(row).toContainText('Pairing rejected');
    await expect(lease).toHaveCount(0);
    await connectTarget(page, row, target.gatewayUrl, await target.code());
    await expect(lease).toBeVisible();
    expect(await row.getAttribute('data-target-id')).toBe(identity);
  });

  const history = coding.getByRole('region', { name: 'Conversation history' });
  /** 逐轮核对回放里的提示、回复与状态：只有停在半路的一轮是中断。 */
  const expectReplay = async prompts => {
    await expect(history.locator('.user-message')).toHaveText(prompts);
    await expect(history.getByText('桌面', { exact: true })).toHaveCount(prompts.length);
    await expect(history).not.toContainText('No response requested.');
    await expect(history.locator('[data-outcome], [role="status"]')).toHaveText(
      prompts.map(prompt => (prompt === HOLD ? 'Reply interrupted' : 'Completed'))
    );
  };
  await record('会话回放：完成的一轮只出现一次，中断的一轮保留原文并标为中断', async () => {
    await launch('cladue');
    await expect(status).toHaveText('Connected');
    await expectReplay([COMPLETE, HOLD]);
    await checkpoint('reconnected');
  });

  await record('从回放继续同一会话并取得完整回复，之前的记录仍可读', async () => {
    await history.getByRole('button', { name: CONTINUE }).click();
    await send(COMPLETE);
    await expect(replies(COMPLETE).last()).toHaveText('桌面', { timeout: 30_000 });
    await expect(coding.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0);
    /* 回放停在续聊前读到的内容，新的一轮在它下方；从列表重新打开，才看得到三轮同在一个会话里。 */
    await coding.getByRole('button', { name: 'New', exact: true }).click();
    await coding.getByRole('button', { name: 'Session history' }).click();
    await coding.getByRole('button', { name: COMPLETE, exact: true }).click();
    await expectReplay([COMPLETE, HOLD, COMPLETE]);
    await checkpoint('continued');
  });
}

const { values } = parseArgs({ options: { loopback: { type: 'boolean' }, receipt: { type: 'string' } } });
const steps = [];
let target;
let desktop;
let failed = false;
let browser;
try {
  target = values.loopback ? await startLanTarget({ address: '127.0.0.1', recovery: true }) : operatorTarget();
  desktop = await openLanDesktop({ gatewayUrl: target.gatewayUrl, certPath: target.cert });
  browser = desktop.browser.version();
  /** 回执旁边留一张截图；没要回执就不留。 */
  const checkpoint = async name => {
    if (values.receipt)
      await desktop.page.screenshot({ path: `${values.receipt.replace(/\.json$/u, '')}-${name}.png` });
  };
  const record = async (step, work) => {
    const startedAt = new Date().toISOString();
    try {
      const detail = await work();
      steps.push({ step, passed: true, startedAt, ...detail });
      console.log(`✓ ${step}`);
    } catch (error) {
      steps.push({ step, passed: false, startedAt, error: error.message });
      console.log(`✗ ${step}`);
      await checkpoint('failed');
      throw error;
    }
  };
  await runSteps(target, desktop, record, checkpoint);
} catch (error) {
  failed = true;
  console.error(error.message);
} finally {
  await desktop?.browser.close();
  await target?.close();
}

const scope = target && acceptanceScope(target.gatewayUrl);
const receipt = {
  measurement: 'lan-connection-recovery',
  measuredAt: new Date().toISOString(),
  scope,
  /** 只有跨机且全部通过才算数；同机演练证明的只是脚本能用。 */
  accepts: !failed && scope === 'two-devices' ? CRITERIA : [],
  environment: { os: process.platform, arch: process.arch, node: process.version, browser },
  steps
};
if (values.receipt) {
  await mkdir(dirname(values.receipt), { recursive: true });
  await writeFile(values.receipt, `${JSON.stringify(receipt, null, 2)}\n`);
}
console.log(JSON.stringify(receipt));
if (scope === 'same-machine') console.log('本机演练，不是局域网验收：不能用来关闭 US-210 或 US-213。');
process.exitCode = failed ? 1 : 0;
