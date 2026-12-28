import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { beginDelivery } from './delivery-journal.mjs';
import { readHistory } from './history-reader.mjs';

const PROMPT = 'Tell me a story.';
const ENVIRONMENT = { cwd: '/work', version: '2.1.0', model: 'claude-opus-5-6', permissionMode: 'default', tools: [] };

const reply = (text, stop_reason, model = 'claude-opus-5-6') => ({
  id: `msg_${randomUUID()}`,
  type: 'message',
  role: 'assistant',
  model,
  stop_reason,
  content: [{ type: 'text', text }]
});

/**
 * 同一轮在两处的记录：`delivered` 是网关崩溃前写进投递日志的正文，`replies` 是模型子进程写进转录的回复。
 * 返回回放里这一轮提示之后的行。
 */
async function replayed(t, { delivered, replies, outcome }) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'adesk-history-')));
  t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 4 }));
  const sessionId = randomUUID();
  const turnId = randomUUID();
  const delivery = beginDelivery(cwd, { id: turnId, sessionId }, PROMPT);
  delivery.environment(ENVIRONMENT);
  delivery.append(delivered);
  if (outcome) delivery.finish(outcome);
  delivery.close();
  const env = { CLAUDE_CONFIG_DIR: join(cwd, '.claude'), CLAUDE_CODE_PROJECT_DIR_NAME: 'history-spec' };
  const transcripts = join(env.CLAUDE_CONFIG_DIR, 'projects', env.CLAUDE_CODE_PROJECT_DIR_NAME);
  await mkdir(transcripts, { recursive: true });
  const messages = [{ role: 'user', content: PROMPT }, ...replies];
  const uuids = messages.map((_, index) => (index ? randomUUID() : turnId));
  const lines = messages.map((message, index) =>
    JSON.stringify({
      type: message.role,
      uuid: uuids[index],
      parentUuid: uuids[index - 1] ?? null,
      sessionId,
      cwd,
      isSidechain: false,
      timestamp: new Date(index).toISOString(),
      message
    })
  );
  await writeFile(join(transcripts, `${sessionId}.jsonl`), `${lines.join('\n')}\n`);
  const [prompt, ...rows] = await readHistory({ cwd, env }, { kind: 'messages', id: sessionId });
  assert.deepEqual(prompt, { role: 'user', text: PROMPT });
  return rows;
}

test('转录里已经说完的一轮只回放一次并标为完成，不论日志送到了哪里', async t => {
  /* 最后一种是崩溃后断线重试：转录里是重新说的一遍，与已送达的开头对不上。 */
  for (const delivered of ['', 'Once ', 'Once upon a time.', 'Long ago']) {
    const rows = await replayed(t, { delivered, replies: [reply('Once upon a time.', 'end_turn')] });
    assert.deepEqual(rows, [
      { role: 'assistant', text: 'Once upon a time.', outcome: 'complete', environment: ENVIRONMENT }
    ]);
  }
});

test('停在工具调用上的一轮仍是中断，转录多出的正文不重复', async t => {
  for (const delivered of ['I will ', 'I will ask.']) {
    const rows = await replayed(t, { delivered, replies: [reply('I will ask.', 'tool_use')] });
    assert.deepEqual(rows, [
      { role: 'assistant', text: 'I will ask.' },
      { role: 'assistant', text: '', environment: ENVIRONMENT, interrupted: true }
    ]);
  }
});

test('转录里还没有的正文按日志保留，仍标为中断', async t => {
  assert.deepEqual(await replayed(t, { delivered: 'Once ', replies: [] }), [
    { role: 'assistant', text: 'Once ', environment: ENVIRONMENT, interrupted: true }
  ]);
  const partial = await replayed(t, { delivered: 'I will ask.Once ', replies: [reply('I will ask.', 'tool_use')] });
  assert.deepEqual(partial.at(-1), { role: 'assistant', text: 'Once ', environment: ENVIRONMENT, interrupted: true });
});

test('子进程最后写下接口报错不算说完，已送达的正文与中断标记都在', async t => {
  const failure = reply('API Error: connection closed', 'stop_sequence', '<synthetic>');
  assert.deepEqual(await replayed(t, { delivered: 'Once ', replies: [failure] }), [
    { role: 'assistant', text: 'API Error: connection closed' },
    { role: 'assistant', text: 'Once ', environment: ENVIRONMENT, interrupted: true }
  ]);
});

test('已记下取消的一轮保留取消，转录多出的正文不重复', async t => {
  const rows = await replayed(t, {
    delivered: 'Once ',
    replies: [reply('Once upon a time.', 'end_turn')],
    outcome: 'cancelled'
  });
  assert.deepEqual(rows, [
    { role: 'assistant', text: 'Once upon a time.' },
    { role: 'assistant', text: '', environment: ENVIRONMENT, outcome: 'cancelled' }
  ]);
});
