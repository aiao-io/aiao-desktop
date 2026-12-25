import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { consoleFixture } from '../../test/support/console-profile.mjs';
import { modelFixture, textReply } from '../../test/support/model-fixture.mjs';
import { checkModels } from './coding-models.mjs';

test('Mica 用隔离 Console 档案读取目录，测试消息不附带工具，不返回上游文本', { timeout: 15000 }, async t => {
  const { cwd, env, requests } = await modelFixture(t, textReply);
  const consoleProfile = await consoleFixture(join(cwd, 'operator'));
  const provider = { consoleProfile, baseUrl: env.ANTHROPIC_BASE_URL };
  const inspect = model => checkModels(provider, model, t.signal);
  const { models } = await inspect();
  assert.ok(models.includes('claude-opus-5-6'));
  assert.deepEqual(await inspect('not-listed'), { failure: 'missing' });
  assert.equal(requests.length, 0);
  assert.deepEqual(await inspect('claude-opus-5-6'), { tested: true });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].max_tokens, 64);
  assert.ok(!requests[0].tools?.length);
  assert.match(JSON.stringify(requests[0].messages), /Reply only with OK/u);
});

test('Mica 区分目录错误和推理拒绝，隐藏密钥、回复和供应商错误正文', async t => {
  let fail = true;
  const { env, requests } = await modelFixture(
    t,
    (_body, res) =>
      res
        .writeHead(400, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'private' } })),
    {
      listModels(req, res) {
        if (fail) return res.writeHead(403).end('private');
        res.end(JSON.stringify({ data: [{ id: req.headers['x-api-key'] }, { id: 'test' }] }));
      }
    }
  );
  const provider = { apiKey: env.ANTHROPIC_API_KEY, baseUrl: env.ANTHROPIC_BASE_URL };
  assert.deepEqual(await checkModels(provider, undefined, t.signal), { failure: 'catalog', status: 403 });
  fail = false;
  assert.deepEqual(await checkModels(provider, undefined, t.signal), { models: ['test'] });
  assert.equal(requests.length, 0);
  assert.deepEqual(await checkModels(provider, 'test', t.signal), { failure: 'inference' });
  assert.ok(requests.length > 0);
  assert.ok(requests.every(request => request.model === 'test' && request.max_tokens === 64));
});
