import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recoveryReceipt, STEPS } from '../lan-receipt.mjs';

const CRITERIA = ['US-210 AC#3', 'US-210 AC#4', 'US-213 AC#11', 'US-213 AC#12'];
const ids = Object.keys(STEPS);
const passed = id => ({ id, step: STEPS[id].title, passed: true });
const run = overrides => recoveryReceipt({ scope: 'two-devices', steps: ids.map(passed), ...overrides });

test('跨机且每一步都通过，才把条款列为通过；没测到的情形写在回执里', () => {
  const receipt = run();
  assert.equal(receipt.passed, true);
  assert.equal(receipt.failure, null);
  assert.deepEqual(receipt.accepts, CRITERIA);
  assert.deepEqual(
    receipt.criteria.map(({ criterion, notCovered }) => [criterion, notCovered]),
    CRITERIA.map(criterion => [criterion, []])
  );
  assert.notEqual(receipt.limits.length, 0);
});

test('同机演练通过也不列任何条款', () => {
  const receipt = run({ scope: 'same-machine' });
  assert.equal(receipt.passed, true);
  assert.deepEqual(receipt.accepts, []);
});

test('一步没跑就不算通过，并写明是哪条条款的哪一部分', () => {
  for (const id of ids) {
    const receipt = run({ steps: ids.filter(other => other !== id).map(passed) });
    assert.equal(receipt.passed, false);
    assert.deepEqual(receipt.accepts, []);
    const missing = receipt.criteria.filter(({ notCovered }) => notCovered.length);
    assert.deepEqual(
      missing.map(({ criterion, notCovered }) => [criterion, notCovered]),
      STEPS[id].covers.map(criterion => [criterion, [STEPS[id].title]])
    );
    assert.ok(missing.every(({ covered }) => !covered.includes(STEPS[id].title)));
  }
});

test('失败的一步不算测到，回执写出步骤与原因', () => {
  const steps = [passed(ids[0]), { id: ids[1], step: STEPS[ids[1]].title, passed: false }];
  const receipt = run({ steps, error: new Error('Timed out') });
  assert.equal(receipt.passed, false);
  assert.deepEqual(receipt.failure, { step: STEPS[ids[1]].title, message: 'Timed out' });
  assert.ok(receipt.criteria.some(({ notCovered }) => notCovered.includes(STEPS[ids[1]].title)));
});

test('步骤之外的失败也写进回执，标出停在哪一步之后', () => {
  const steps = ids.slice(0, 4).map(passed);
  const error = new Error('Port 4499 is in use');
  assert.deepEqual(run({ steps, error }).failure, {
    step: null,
    after: STEPS[ids[3]].title,
    message: 'Port 4499 is in use'
  });
  assert.deepEqual(run({ steps: [], error, scope: null }).failure, {
    step: null,
    after: null,
    message: 'Port 4499 is in use'
  });
  /* 全部步骤通过以后收尾失败，同样不能算通过。 */
  const late = run({ error });
  assert.equal(late.passed, false);
  assert.deepEqual(late.accepts, []);
});

test('错误文字里的配对码与终端颜色不进回执', () => {
  const error = new Error('\u001B[31mfill("abc-123_xyz")\u001B[39m then abc-123_xyz');
  const { message } = run({ steps: [], error, codes: ['abc-123_xyz'] }).failure;
  assert.equal(message, 'fill("<配对码>") then <配对码>');
});
