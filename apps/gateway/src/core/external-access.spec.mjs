import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { loopbackCertificate } from '../../test/support/loopback-certificate.mjs';
import { connectionSlots, externalAccess } from './external-access.mjs';
import { startGateway, startLoopback } from './loopback.mjs';
import { createPairing } from './pairing.mjs';

const origin = 'https://desktop.aiao.io';
const address = 'https://mac.example.ts.net';
const outside = new URL(address).host;
const code = 'fixture-external-code';

/** 像 Tailscale Serve 那样转发：保留对方写的主机名，自己加上标记。 */
const forwarded = (visitor = '100.64.0.2', host = outside) => ({
  Host: host,
  'X-Forwarded-For': visitor,
  'X-Forwarded-Host': host,
  'X-Forwarded-Proto': 'https'
});

async function gatewayFor(t, options) {
  const gateway = await startLoopback(origin, { pairingCode: code, codingDisabled: true, ...options });
  t.after(() => gateway.close());
  gateway.issue();
  const send = (route, { method = 'GET', headers = {}, secret, source = origin } = {}) =>
    new Promise((resolve, reject) => {
      const sent = httpRequest(
        gateway.url + route,
        {
          method,
          agent: false,
          headers: {
            ...(source && { Origin: source }),
            ...(secret && { Authorization: `Bearer ${secret}` }),
            ...headers
          }
        },
        async res => {
          let body = '';
          for await (const chunk of res) body += chunk;
          resolve({ status: res.statusCode, body });
        }
      );
      sent.on('error', reject).end();
    });
  const pair = async (headers, secret = code, source = origin) => {
    const { status, body } = await send('/pair', { method: 'POST', headers, secret, source });
    return { status, token: status === 200 ? JSON.parse(body).token : undefined };
  };
  const session = async (token, headers) => (await send('/session', { headers, secret: token })).status;
  return { gateway, send, pair, session };
}

test('没有开启外网访问时，转发来的请求全部拒绝，把主机名伪造成本机也不行', async t => {
  const { gateway, pair, send } = await gatewayFor(t);
  const local = new URL(gateway.url).host;
  for (const host of [outside, local]) assert.equal((await pair(forwarded(undefined, host))).status, 403);
  for (const name of ['Forwarded', 'X-Forwarded-Proto', 'Cf-Connecting-Ip'])
    assert.equal((await pair({ Host: local, [name]: 'x' })).status, 403, name);
  assert.equal((await send('/overlay-host.html', { headers: forwarded(undefined, local) })).status, 403);
  assert.equal((await pair({})).status, 200, '本机照常');
});

test('开启后只多接受本人填的那一个地址；换来源、换主机名、经 Funnel 和宿主页都拒绝', async t => {
  const { gateway, pair, send, session } = await gatewayFor(t);
  const local = new URL(gateway.url).host;
  gateway.setExternal(address);
  for (const host of [local, 'mac.example.ts.net:8443', 'other.example.ts.net', 'mac.example.ts.net.evil.test'])
    assert.equal((await pair(forwarded(undefined, host))).status, 403, host);
  assert.equal((await pair(forwarded(), code, 'https://evil.test')).status, 403);
  assert.equal((await pair({ ...forwarded(), 'Tailscale-Funnel-Request': '?1' })).status, 403);
  assert.equal((await send('/overlay-host.html', { headers: forwarded() })).status, 403);
  assert.equal((await pair(forwarded(), 'wrong-external-code')).status, 401, '在同一个网络里也要配对码');
  assert.equal(await session('x'.repeat(43), forwarded()), 401);

  const { token } = await pair(forwarded());
  assert.equal(gateway.pairedExternally(), true);
  assert.equal(await session(token, forwarded()), 200);
  assert.equal(await session(token, {}), 401, '外网的会话不能拿到本机用');
  const { token: inside } = await pair({});
  assert.equal(gateway.pairedExternally(), false);
  assert.equal(await session(inside, {}), 200);
  assert.equal(await session(inside, forwarded()), 401);
});

test('WebDAV 只给本机：从外网地址请求，不会走到登录那一步', async t => {
  const asked = [];
  const dav = {
    serves: url => url.startsWith('/dav'),
    http: (req, res) => {
      asked.push(req.headers.host);
      res.writeHead(401).end();
    }
  };
  const { gateway, send } = await gatewayFor(t, {
    folders: { dav, http: () => assert.fail(), watch: () => undefined }
  });
  gateway.setExternal(address);
  const local = new URL(gateway.url).host;
  for (const host of [outside, local])
    assert.equal((await send('/dav/', { headers: forwarded(undefined, host), source: '' })).status, 403);
  assert.deepEqual(asked, []);
  assert.equal((await send('/dav/', { source: '' })).status, 401);
  assert.deepEqual(asked, [local]);
});

test('关闭或换掉外网地址，从外网连着的桌面当场断开；本机的不受影响', { timeout: 10_000 }, async t => {
  const { gateway, pair, session } = await gatewayFor(t);
  gateway.setExternal(address);
  const url = `${gateway.url.replace('http', 'ws')}/chat`;
  async function open(headers) {
    const { token } = await pair(headers);
    const socket = new WebSocket(url, { headers: { ...headers, Origin: origin } });
    await once(socket, 'open');
    socket.send(JSON.stringify({ kind: 'auth', token }));
    const [frame] = await once(socket, 'message');
    assert.equal(JSON.parse(frame).kind, 'ready');
    return { token, socket };
  }
  for (const next of ['https://other.example.ts.net', null]) {
    gateway.setExternal(address);
    const { token, socket } = await open(forwarded());
    gateway.setExternal(address);
    assert.equal(await session(token, forwarded()), 200, '没有变就不断开');
    const closed = once(socket, 'close');
    gateway.setExternal(next);
    assert.equal((await closed)[0], 1001, '不说成配对码不对');
    assert.equal(await session(token, forwarded()), 403);
    assert.equal(gateway.pairedOrigin(), null);
  }
  gateway.setExternal(address);
  const { token, socket } = await open({});
  const late = new WebSocket(url, { headers: { ...forwarded(), Origin: origin } });
  await once(late, 'open');
  gateway.setExternal(null);
  late.send(JSON.stringify({ kind: 'auth', token }));
  assert.equal((await once(late, 'close'))[0], 1008, '关闭前就接上、还没认证的也不行');
  assert.equal(await session(token, {}), 200);
  assert.equal(socket.readyState, WebSocket.OPEN);
  const refused = new WebSocket(url, { headers: { ...forwarded(), Origin: origin } });
  assert.match((await once(refused, 'error'))[0].message, /403/u);
  socket.terminate();
});

test('外面有人不停试错，不占本机和别的访问者的次数；连着的桌面不断开', async t => {
  const { gateway, pair, session } = await gatewayFor(t);
  gateway.setExternal(address);
  const { token } = await pair({});
  /* 前面几项可以由对方自己填，只认转发程序写的最后一项。 */
  const attacker = index => forwarded(`10.0.0.${index}, 100.64.0.9`);
  for (let index = 0; index < 20; index += 1)
    assert.equal((await pair(attacker(index), 'wrong-external-code')).status, 401);
  assert.equal((await pair(attacker(99))).status, 401, '次数用完，正确的码也要等下一分钟');
  assert.equal(await session(token, {}), 200);
  assert.equal((await pair(forwarded('100.64.0.2'))).status, 200);
  assert.equal((await pair({})).status, 200);
});

test('外面的人占满连接，不影响本机和别的访问者；断开后名额归还', { timeout: 10_000 }, async t => {
  const { gateway } = await gatewayFor(t);
  gateway.setExternal(address);
  const url = `${gateway.url.replace('http', 'ws')}/chat`;
  const open = async headers => {
    const socket = new WebSocket(url, { headers: { ...headers, Origin: origin } });
    const [result] = await Promise.race([once(socket, 'open').then(() => [socket]), once(socket, 'error')]);
    return result instanceof Error ? null : result;
  };
  const held = [];
  for (let index = 0; index < 8; index += 1) held.push(await open(forwarded('203.0.113.9')));
  assert.ok(held.every(Boolean));
  assert.equal(await open(forwarded('203.0.113.9')), null);
  const others = [await open(forwarded('203.0.113.10')), await open({})];
  assert.ok(others.every(Boolean));
  held[0].close();
  await once(held[0], 'close');
  const again = await open(forwarded('203.0.113.9'));
  assert.ok(again);
  for (const socket of [...held, ...others, again]) socket.terminate();

  const occupy = connectionSlots(2, 3);
  const from = visitor => ({ external: true, visitor });
  assert.ok(occupy(from('a')) && occupy(from('a')) && occupy(from('b')));
  assert.equal(occupy(from('c')), null, '外网合起来也有上限');
  assert.ok(occupy({ external: false }));
});

test('经有上传上限的路连上时告诉桌面；本机和没有上限的不说', { timeout: 10_000 }, async t => {
  const folders = { dav: { serves: () => false }, http: () => undefined, watch: () => ({ close: () => undefined }) };
  const { gateway, pair } = await gatewayFor(t, { folders });
  const ready = async headers => {
    const { token } = await pair(headers);
    const socket = new WebSocket(`${gateway.url.replace('http', 'ws')}/chat`, {
      headers: { ...headers, Origin: origin }
    });
    await once(socket, 'open');
    socket.send(JSON.stringify({ kind: 'auth', token }));
    const [frame] = await once(socket, 'message');
    socket.terminate();
    await once(socket, 'close');
    return JSON.parse(frame).uploadLimit;
  };
  gateway.setExternal(address, 100);
  assert.equal(await ready(forwarded()), 100);
  assert.equal(await ready({}), undefined);
  gateway.setExternal(address);
  assert.equal(await ready(forwarded()), undefined);
});

test('记次数的访问者有上限，满了先忘掉最早的', () => {
  const pairing = createPairing(origin, () => 0, code);
  pairing.issue();
  const from = visitor => ({ external: true, visitor });
  for (let index = 0; index < 8; index += 1) pairing.exchange(origin, 'wrong-external-code', from('first'));
  assert.equal(pairing.exchange(origin, code, from('first')), null);
  for (let index = 0; index < 1024; index += 1) pairing.exchange(origin, 'wrong-external-code', from(`v${index}`));
  assert.ok(pairing.exchange(origin, code, from('first')));
});

test('检查：答案只对得上这一个 Mica，编号用一次就作废，并说明主机名对不对', async t => {
  const { gateway, send } = await gatewayFor(t);
  gateway.setExternal(address);
  const ask = async (path, headers) => {
    const { status, body } = await send(path, { headers, source: '' });
    return body ? { status, ...JSON.parse(body) } : { status };
  };
  const first = gateway.probe();
  assert.deepEqual(await ask(first.path, forwarded()), { status: 200, answer: first.answer, external: true });
  assert.deepEqual(await ask(first.path, forwarded()), { status: 403 });
  const local = new URL(gateway.url).host;
  for (const headers of [forwarded(undefined, local), { ...forwarded(), 'Tailscale-Funnel-Request': '?1' }]) {
    const next = gateway.probe();
    assert.deepEqual(await ask(next.path, headers), { status: 200, answer: next.answer, external: false });
  }
  assert.deepEqual(await ask('/external-check/unknown', forwarded()), { status: 403 });
});

test('不限来源、来源不是 HTTPS，或已经开了局域网服务时，不能开启外网访问', async t => {
  for (const source of [null, 'http://127.0.0.1:4411']) {
    const gateway = await startGateway(source, { codingDisabled: true });
    t.after(() => gateway.close());
    assert.throws(() => gateway.setExternal(address), /HTTPS desktop origin/u);
    gateway.setExternal(null);
  }
  const { tls } = await loopbackCertificate(t);
  const lan = await startGateway(origin, { codingDisabled: true }, tls);
  t.after(() => lan.close());
  assert.throws(() => lan.setExternal(address), /loopback listener/u);
  const access = externalAccess();
  assert.equal(access.set(address), true);
  assert.equal(access.set(address), false);
});
