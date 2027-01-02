import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createPairing,
  desktopOrigin,
  INSTALLED_DESKTOP,
  leaseLoss,
  randomFixedCode,
  strongFixedCode
} from './pairing.mjs';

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

test('Mac 安装版不用另外填来源就能配对，也是一次只接一个桌面；仿冒的来源不行', () => {
  for (const configured of ['https://desktop.aiao.io', null]) {
    const gateway = createPairing(configured);
    const code = gateway.issue();
    for (const other of ['tauri://remote', 'tauri://localhost/', 'tauri://localhost:4411', 'app://localhost', 'null'])
      assert.equal(gateway.exchange(other, code), null);
    const token = gateway.exchange(INSTALLED_DESKTOP, code);
    assert.ok(token);
    assert.equal(gateway.pairedOrigin(), 'tauri://localhost');
    assert.equal(gateway.accepts('https://desktop.aiao.io', token), false);
    const lease = gateway.lease(INSTALLED_DESKTOP, token);
    assert.ok(gateway.exchange('https://desktop.aiao.io', gateway.issue()));
    assert.equal(lease.reason, 'replaced');
  }
});

test('桌面来源只有精确的 HTTP(S) 来源和 Mac 安装版', () => {
  for (const source of [origin, 'https://desktop.aiao.io', 'tauri://localhost']) assert.ok(desktopOrigin(source));
  for (const source of [undefined, null, '', 'null', 'tauri://remote', 'file://', 'https://desktop.aiao.io/'])
    assert.equal(desktopOrigin(source), false);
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

test('随机的固定码够强、好抄写，每次都不同', () => {
  const codes = new Set(Array.from({ length: 50 }, randomFixedCode));
  assert.equal(codes.size, 50);
  for (const code of codes) {
    assert.match(code, /^(?:[2-9A-HJKMNP-Z]{4}-){3}[2-9A-HJKMNP-Z]{4}$/u);
    assert.ok(strongFixedCode(code), code);
  }
});

test('不限来源时也能用固定码：同一个码一直有效，只有本人换掉它才失效', () => {
  let time = 0;
  const code = randomFixedCode();
  const gateway = createPairing(null, () => time, code);
  assert.equal(gateway.reusable(), true);
  assert.equal(gateway.exchange(origin, code), null, '还没有签发时不接受');
  gateway.issue();
  assert.equal(gateway.status().expiresAt, null);
  assert.ok(gateway.exchange(origin, code));
  time += 90 * 24 * 3_600_000;
  const token = gateway.exchange(origin, code);
  assert.ok(token);
  const lease = gateway.lease(origin, token);
  const next = randomFixedCode();
  assert.throws(() => gateway.replace('too-short'));
  assert.equal(lease.aborted, false, '不合格的新码不影响现在的');
  assert.equal(gateway.replace(next), next);
  assert.equal(leaseLoss(lease), 'revoked');
  assert.equal(gateway.accepts(origin, token), false);
  assert.equal(gateway.exchange(origin, code), null);
  assert.ok(gateway.exchange(origin, next));
});

test('固定码配对的会话由探测续期，一小时没有探测才到期；一次性码的会话不续', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const fixed = createPairing(origin, Date.now, randomFixedCode());
  const token = fixed.exchange(origin, fixed.issue());
  const lease = fixed.lease(origin, token);
  for (let count = 0; count < 5; count++) {
    t.mock.timers.tick(3_000_000);
    assert.equal(fixed.renew(origin, token), true);
  }
  assert.equal(fixed.renew('https://other.test', token), false);
  assert.equal(lease.aborted, false);
  t.mock.timers.tick(3_600_000);
  assert.equal(leaseLoss(lease), 'expired');
  assert.equal(fixed.renew(origin, token), false);

  const once = createPairing(origin);
  assert.equal(once.reusable(), false);
  const short = once.exchange(origin, once.issue());
  const brief = once.lease(origin, short);
  t.mock.timers.tick(3_000_000);
  assert.equal(once.renew(origin, short), true);
  t.mock.timers.tick(600_000);
  assert.equal(leaseLoss(brief), 'expired');
});

test('配对结束的原因分得清：被另一次配对顶替，或被操作者撤销', () => {
  const gateway = createPairing(null, Date.now, randomFixedCode());
  const first = gateway.lease(origin, gateway.exchange(origin, gateway.issue()));
  const second = gateway.lease('https://other.test', gateway.exchange('https://other.test', gateway.issue()));
  assert.equal(leaseLoss(first), 'replaced');
  gateway.revoke();
  assert.equal(leaseLoss(second), 'revoked');
});

test('断着网的桌面回来时，认得出它的凭据是被另一次配对顶替的；撤销的、乱写的不算，也只记最近几个', () => {
  const gateway = createPairing(origin, Date.now, randomFixedCode());
  const pair = () => gateway.exchange(origin, gateway.issue());
  const [first, second] = [pair(), pair()];
  assert.deepEqual([first, second, 'made-up-token', undefined].map(gateway.wasReplaced), [true, false, false, false]);
  gateway.revoke();
  assert.equal(gateway.wasReplaced(second), false);
  for (let count = 0; count < 10; count++) pair();
  assert.equal(gateway.wasReplaced(first), false);
});

test('一个来源乱试固定码，不占用别的来源的次数', () => {
  const code = randomFixedCode();
  const gateway = createPairing(null, () => 0, code);
  gateway.issue();
  for (let count = 0; count < 9; count++) assert.equal(gateway.exchange('https://evil.test', 'invalid-code'), null);
  assert.equal(gateway.exchange('https://evil.test', code), null);
  assert.ok(gateway.exchange(origin, code));
});
