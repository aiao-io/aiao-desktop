import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { request } from 'node:https';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { fixture } from './artifact.mjs';
import { sidecar } from './sidecar.mjs';
import { MAC, SITE, tailnet } from './support/tailnet.mjs';

const origin = 'https://desktop.aiao.io';

async function setup(t, name = MAC) {
  const { env, cli, state } = await fixture(t);
  const net = await tailnet(t, name);
  const launch = () => sidecar(t, join(cli, '../native.mjs'), { ...env, ...net.env });
  return { launch, net, file: join(state, 'mica.json') };
}

/** 像另一台电脑的桌面那样，从外网地址发一次请求。 */
const ask = ({ address, ca }, path, { method = 'GET', secret, source = origin } = {}) =>
  new Promise((resolve, reject) => {
    const { host, hostname, port } = new URL(address);
    const headers = { Origin: source, Host: host, Authorization: `Bearer ${secret}` };
    const options = { method, ca, headers, servername: hostname, host: '127.0.0.1', port };
    request({ ...options, path, agent: false }, async res => {
      let body = '';
      for await (const chunk of res) body += chunk;
      resolve({ status: res.statusCode, body });
    })
      .on('error', reject)
      .end();
  });

/** 等这一次检查做完。 */
async function checked(send) {
  for (;;) {
    const { external } = await send({ action: 'status' });
    if (!external.checking) return external.check;
    await delay(20);
  }
}

test(
  '外网访问：缺一项就不开启并说明原因；开启后当场能从外网配对，关闭后当场断开，本机照常',
  {
    timeout: 20000
  },
  async t => {
    const { launch, net } = await setup(t);
    const { send, close } = await launch();
    assert.deepEqual((await send({ action: 'status' })).external, { enabled: false, via: 'tailscale', address: '' });
    const { endpoint, code } = await send({ action: 'start', port: 0 });
    net.state.port = Number(new URL(endpoint).port);
    const pair = () => ask(net, '/pair', { method: 'POST', secret: code });
    assert.equal((await pair()).status, 403);

    const on = address => send({ action: 'external_change', enabled: true, address });
    for (const [address, reason] of [
      ['', /请填写外网地址/u],
      ['http://mac.example.ts.net', /https:\/\//u],
      ['https://mac.example.ts.net/app', /只填到域名/u],
      ['https://user@mac.example.ts.net', /只填到域名/u],
      ['https://mica.example.com', /以 \.ts\.net 结尾/u],
      ['https://mac.example.ts.net.evil.test', /以 \.ts\.net 结尾/u]
    ])
      assert.match((await on(address)).error, reason);
    for (const wrong of [{ enabled: 'yes' }, { enabled: true, via: 'frp' }, { enabled: true, address: 7 }])
      assert.equal((await send({ action: 'external_change', ...wrong })).error, '无效操作。');
    assert.equal((await pair()).status, 403);

    const opened = await on(`${net.address.toUpperCase().replace('HTTPS', 'https')}/`);
    assert.equal(opened.external.address, net.address, '大小写和结尾的斜杠不算错');
    assert.equal(opened.endpoint, endpoint, '不重启服务');
    const { token } = JSON.parse((await pair()).body);
    const session = () => ask(net, '/session', { secret: token });
    assert.equal((await session()).status, 200);
    const connected = await send({ action: 'status' });
    assert.deepEqual([connected.pairedOrigin, connected.pairedExternally], [origin, true]);

    assert.match((await send({ action: 'lan_check', lan: {} })).error, /只能开一个/u);
    const off = await send({ action: 'external_change', enabled: false });
    assert.deepEqual(off.external, { enabled: false, via: 'tailscale', address: net.address }, '关掉以后不用重填');
    assert.equal(off.pairedOrigin, null);
    assert.equal((await session()).status, 403);
    const local = await fetch(`${endpoint}/pair`, {
      method: 'POST',
      headers: { Origin: origin, Authorization: `Bearer ${code}` }
    });
    assert.equal(local.status, 200);
    assert.equal((await send({ action: 'status' })).pairedExternally, false);
    await close();
  }
);

test('重新打开后外网访问还开着；来源或监听方式配不上时说明原因，不悄悄关掉', { timeout: 20000 }, async t => {
  const { launch, net, file } = await setup(t);
  const first = await launch();
  assert.equal(
    (await first.send({ action: 'external_change', enabled: true, address: net.address })).external.enabled,
    true,
    '没有启动服务时也能改'
  );
  await first.close();

  const second = await launch();
  const { endpoint, code } = await second.send({ action: 'start', port: 0 });
  net.state.port = Number(new URL(endpoint).port);
  assert.equal((await ask(net, '/pair', { method: 'POST', secret: code })).status, 200);
  await second.close();

  const third = await launch();
  const start = options => third.send({ action: 'start', port: 0, ...options });
  assert.match((await start({ origin: '' })).error, /不能不限来源/u);
  assert.match((await start({ origin: 'http://localhost:4410' })).error, /https:\/\//u);
  assert.match((await start({ lan: { enabled: true } })).error, /只能开一个/u);
  await third.close();

  const stored = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...stored, external: { enabled: true, address: 7 } }));
  const fourth = await launch();
  assert.match((await fourth.send({ action: 'start', port: 0 })).error, /请填写外网地址/u);
  await fourth.close();
  await writeFile(file, JSON.stringify({ ...stored, lan: { ...stored.lan, enabled: true } }));
  const fifth = await launch();
  const change = { action: 'external_change', enabled: true };
  assert.match((await fifth.send(change)).error, /只能开一个/u);
  await fifth.close();
});

test('检查：每一种故障都指出是哪一步、怎么办；结果里没有配对码', { timeout: 40000 }, async t => {
  const { launch, net } = await setup(t);
  const { send, close } = await launch();
  const { endpoint, code } = await send({ action: 'start', port: 0 });
  const port = Number(new URL(endpoint).port);
  const all = ['address', 'secure', 'arrival', 'desktop', 'live'];
  async function check(change = {}, address = net.address) {
    Object.assign(net.state, { port, headers: {}, reply: undefined, upgrade: true }, change);
    await send({ action: 'external_change', enabled: true, address });
    const report = await checked(send);
    assert.ok(!JSON.stringify(report).includes(code));
    assert.ok(Math.abs(Date.now() - report.at) < 10_000);
    return report;
  }
  async function fails(step, reason, change, address) {
    const { passed, failed } = await check(change, address);
    assert.equal(failed?.step, step, failed?.error);
    assert.match(failed.error, reason);
    assert.deepEqual(passed, all.slice(0, all.indexOf(step)));
  }
  const { passed, failed } = await check();
  assert.deepEqual([passed, failed], [all, undefined]);

  const named = name => net.address.replace(MAC, name);
  await fails('address', /Tailscale 是不是已经登录/u, {}, named('missing.example.ts.net'));
  await fails('secure', /证书无效/u, {}, named('other.example.ts.net'));
  await fails('secure', /连不上/u, {}, `https://${MAC}:1`);
  const again = /重新运行「开始转发」的命令/u;
  await fails('arrival', again, { port: 1 });
  await fails('arrival', /没有连到 Mica/u, { port: 1 });
  const page = status => (req, res) => res.writeHead(status, { location: '/login' }).end('<html>'.repeat(2000));
  await fails('arrival', /登录页/u, { reply: page(302) });
  await fails('arrival', /别的程序/u, { reply: page(200) });
  await fails('arrival', again, { reply: (_, res) => res.writeHead(200).end('null') });
  await fails('arrival', /主机名被转发程序改掉/u, { headers: { host: `127.0.0.1:${port}` } });
  await net.setServe({ AllowFunnel: { [new URL(net.address).host]: true } });
  await fails('arrival', /开着 Funnel/u);
  await net.setServe({ AllowFunnel: { [`${MAC}:443`]: true } });
  await fails('live', /WebSocket/u, { upgrade: false });
  await fails('desktop', /允许配对的桌面/u, { headers: { origin: 'https://evil.test' } });

  /* 再点一次检查，不用关掉重开。 */
  Object.assign(net.state, { headers: {} });
  assert.equal((await send({ action: 'external_check' })).external.checking, true);
  assert.deepEqual((await checked(send)).passed, all);
  await send({ action: 'external_check' });
  assert.equal((await send({ action: 'external_change', enabled: false })).external.check, undefined);
  assert.equal(await checked(send), undefined, '途中关掉，结果不作数');
  assert.equal((await send({ action: 'external_check' })).external.checking, undefined);
  await close();
});

test('从 Tailscale 读出这台 Mac 的地址；没有安装、没有登录时说明怎么办', { timeout: 10000 }, async t => {
  const { launch, net } = await setup(t);
  const { send, close } = await launch();
  const read = () => send({ action: 'external_address' });
  assert.deepEqual(await read(), { address: `https://${MAC}` });
  for (const status of [{ BackendState: 'NeedsLogin', Self: { DNSName: '' } }, { BackendState: 'Running' }]) {
    await net.setStatus(status);
    assert.match((await read()).error, /还没有连接/u);
  }
  await net.setStatus(7);
  assert.match((await read()).error, /没有读到 Tailscale/u);
  await close();
});

test('Cloudflare：只接受自己的域名；连上后告诉桌面上传上限；每一种故障都指出到哪里改', { timeout: 40000 }, async t => {
  const { launch, net } = await setup(t, SITE);
  const { send, close } = await launch();
  const { endpoint, code } = await send({ action: 'start', port: 0 });
  const port = Number(new URL(endpoint).port);
  const change = address => send({ action: 'external_change', enabled: true, via: 'cloudflare', address });
  for (const [address, reason] of [
    ['https://mac.example.ts.net', /改选 Tailscale/u],
    ['https://quick-words.trycloudflare.com', /临时隧道/u],
    ['https://203.0.113.9', /你自己的域名/u],
    ['https://[2001:db8::1]', /你自己的域名/u],
    ['https://localhost', /你自己的域名/u]
  ])
    assert.match((await change(address)).error, reason);

  const all = ['address', 'secure', 'arrival', 'desktop', 'live'];
  async function check(state = {}, address = net.address) {
    Object.assign(net.state, { port, headers: {}, reply: undefined, upgrade: true }, state);
    await change(address);
    return checked(send);
  }
  assert.deepEqual((await check()).passed, all);
  assert.equal((await send({ action: 'status' })).external.via, 'cloudflare');
  const named = name => net.address.replace(SITE, name);
  const answers = (status, body = '', headers = {}) => ({
    reply: (_, res) => res.writeHead(status, headers).end(body)
  });
  for (const [step, reason, state, address] of [
    ['address', /Routes 里有没有它/u, {}, named('missing.example.com')],
    ['secure', /一级子域名/u, {}, named('a.mica.example.com')],
    ['secure', /检查这台 Mac 的网络/u, {}, `https://${SITE}:1`],
    ['arrival', /隧道没有运行/u, answers(530, 'error code: 1033')],
    ['arrival', /「转发到」的地址/u, { port: 1 }],
    ['arrival', /Access 应用/u, answers(302, '', { location: 'https://team.cloudflareaccess.com/' })],
    ['arrival', /人机验证/u, answers(403, '<html>', { 'cf-mitigated': 'challenge' })],
    ['arrival', /人机验证/u, answers(403, 'error code: 1010')],
    ['arrival', /没有转到这个 Mica/u, answers(404)],
    ['arrival', /HTTP Host Header 留空/u, { headers: { host: `127.0.0.1:${port}` } }]
  ]) {
    const { passed, failed } = await check(state, address);
    assert.equal(failed?.step, step, `${reason} ${failed?.error}`);
    assert.match(failed.error, reason);
    assert.deepEqual(passed, all.slice(0, all.indexOf(step)));
  }

  await check();
  const { token } = JSON.parse((await ask(net, '/pair', { method: 'POST', secret: code })).body);
  const { host, port: entry } = new URL(net.address);
  const socket = new WebSocket(`wss://127.0.0.1:${entry}/chat`, {
    ca: net.ca,
    servername: SITE,
    headers: { Host: host, Origin: origin }
  });
  await once(socket, 'open');
  socket.send(JSON.stringify({ kind: 'auth', token }));
  const [ready] = await once(socket, 'message');
  assert.equal(JSON.parse(ready).uploadLimit, 100_000_000);
  const closed = once(socket, 'close');
  await send({ action: 'external_change', enabled: false });
  assert.equal((await closed)[0], 1001);
  await close();
});
