import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPairing } from './pairing.mjs';

const origin = 'http://127.0.0.1:4411';

test('留空来源时凭一次性码配对，会话仍绑定实际桌面来源', () => {
  const gateway = createPairing(null);
  const code = gateway.issue();
  const other = 'https://desktop.aiao.io';
  for (const invalid of [undefined, 'null', '*', other + '/app']) assert.equal(gateway.exchange(invalid, code), null);
  const first = gateway.exchange(origin, code);
  assert.ok(first);
  assert.equal(gateway.pairedOrigin(), origin);
  assert.equal(gateway.exchange(other, code), null);
  assert.equal(gateway.accepts(other, first), false);
  const lease = gateway.lease(origin, first);
  assert.ok(lease);
  const second = gateway.exchange(other, gateway.issue());
  assert.ok(second);
  assert.equal(lease.aborted, true);
  assert.ok(gateway.lease(other, second));
  assert.equal(gateway.pairedOrigin(), other);
});

test('only the configured desktop origin can exchange a fresh pairing code', () => {
  const gateway = createPairing(origin);
  const code = gateway.issue();
  for (const other of [undefined, 'null', origin + '.example', 'http://localhost:4411']) {
    assert.equal(gateway.exchange(other, code), null);
  }
  assert.equal(gateway.exchange(origin, ''), null);
  const token = gateway.exchange(origin, code);
  assert.ok(token);
  assert.notEqual(token, code);
  assert.equal(gateway.exchange(origin, code), null);
  assert.equal(gateway.accepts(origin, code), false);
  assert.equal(gateway.accepts(origin, token), true);
  assert.equal(gateway.accepts('null', token), false);
});

test('expired and replaced codes fail; revocation immediately invalidates all credentials', () => {
  let time = 0;
  const gateway = createPairing(origin, () => time);
  const expired = gateway.issue();
  assert.deepEqual(gateway.status(), { paired: false, expiresAt: 60_000 });
  time += 60_000;
  assert.deepEqual(gateway.status(), { paired: false, expiresAt: null });
  assert.equal(gateway.exchange(origin, expired), null);
  const stale = gateway.issue();
  const current = gateway.issue();
  assert.equal(gateway.exchange(origin, stale), null);
  const token = gateway.exchange(origin, current);
  assert.ok(token);
  const pending = gateway.issue();
  gateway.revoke();
  assert.equal(gateway.accepts(origin, token), false);
  assert.equal(gateway.accepts(origin, null), false);
  assert.equal(gateway.exchange(origin, pending), null);
});

test('a new pairing replaces the old token and sessions expire without renewal', () => {
  let time = 0;
  const gateway = createPairing(origin, () => time);
  const first = gateway.exchange(origin, gateway.issue());
  const second = gateway.exchange(origin, gateway.issue());
  assert.equal(gateway.accepts(origin, first), false);
  assert.equal(gateway.accepts(origin, second), true);
  assert.equal(gateway.status().paired, true);
  time += 3_600_000;
  assert.equal(gateway.status().paired, false);
  assert.equal(gateway.accepts(origin, second), false);
});

test('configuration must be a single canonical HTTP origin, not a URL pattern or opaque origin', () => {
  for (const invalid of ['null', '*', origin + '/path', 'file://', 'ftp://example.com']) {
    assert.throws(() => createPairing(invalid));
  }
});

test('a fixed code can reconnect after a minute, while revoke requires the operator to reenable it', () => {
  let time = 0;
  const code = 'fixture-reusable-code';
  const gateway = createPairing(origin, () => time, code);
  assert.equal(gateway.issue(), code);
  const first = gateway.exchange(origin, code);
  assert.ok(first);
  time += 60_001;
  assert.equal(gateway.exchange('null', code), null);
  const second = gateway.exchange(origin, code);
  assert.ok(second);
  assert.notEqual(first, second);
  assert.equal(gateway.accepts(origin, first), false);
  assert.equal(gateway.accepts(origin, code), false);
  gateway.revoke();
  assert.equal(gateway.accepts(origin, second), false);
  assert.equal(gateway.exchange(origin, code), null);
  assert.equal(gateway.issue(), code);
  assert.ok(gateway.exchange(origin, code));
});

test('fixed code validation and pacing reject short values and repeated failed guesses', () => {
  let time = 0;
  assert.throws(() => createPairing(origin, () => time, 'abc'));
  const code = 'fixture-reusable-code';
  const gateway = createPairing(origin, () => time, code);
  gateway.issue();
  for (let count = 0; count < 8; count++) assert.equal(gateway.exchange(origin, 'invalid-code'), null);
  assert.equal(gateway.exchange(origin, code), null);
  time += 60_000;
  assert.ok(gateway.exchange(origin, code));
});

test('fixed codes guessable within the LAN pacing budget are refused at startup', () => {
  const weak = [
    'password',
    'admin123',
    'fixture-code-15',
    'aaaaaaaaaaaaaaaa',
    'passwordpassword',
    'fixture code 16x',
    'a'.repeat(58) + 'bcdefgh'
  ];
  for (const code of weak) assert.throws(() => createPairing(origin, Date.now, code), /16–64 .* 8 distinct/u, code);
  for (const code of ['fixture-code-16x', 'Zx9_-Qw3Er5Ty7Ui', 'a'.repeat(57) + 'bcdefgh']) {
    assert.equal(createPairing(origin, Date.now, code).issue(), code);
  }
});
