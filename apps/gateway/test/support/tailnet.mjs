import { once } from 'node:events';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { connect, createServer as createLine } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loopbackCertificate } from './loopback-certificate.mjs';

export const MAC = 'mac.example.ts.net';
/** 本人在 Cloudflare 上的域名；转发和 Tailscale 一样，只是多一个访问者的标记。 */
export const SITE = 'mica.example.com';

/**
 * Tailscale 的替身：像 Serve 那样用正式域名收 HTTPS，原样转发主机名，自己加上 `X-Forwarded-*`；命令行只会报告状态。
 * 每次请求都先看 `state`，测试改它来制造故障。
 */
export async function tailnet(t, name = MAC) {
  const directory = await mkdtemp(join(tmpdir(), 'aiao-tailnet-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { tls, server: pem, publicKeyHash } = await loopbackCertificate(t, `DNS:${name}`);
  const state = { port: 0, headers: {}, reply: undefined, upgrade: true };
  const upstream = req => ({
    host: '127.0.0.1',
    port: state.port,
    method: req.method,
    path: req.url,
    agent: false,
    headers: {
      ...req.headers,
      'x-forwarded-for': '100.64.0.2',
      'x-forwarded-host': req.headers.host,
      'x-forwarded-proto': 'https',
      ...(name === SITE && { 'cf-connecting-ip': '100.64.0.2' }),
      ...state.headers
    }
  });
  const server = createServer(pem, (req, res) => {
    if (state.reply) return void state.reply(req, res);
    const sent = request(upstream(req), answer => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    sent.on('error', () => res.writeHead(502).end());
    req.pipe(sent);
  });
  server.on('upgrade', (req, socket) => {
    socket.on('error', () => undefined);
    if (!state.upgrade) return void socket.end('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n');
    const sent = request(upstream(req));
    sent.on('upgrade', (answer, inner) => {
      const head = Object.entries(answer.headers).map(([name, value]) => `${name}: ${value}\r\n`);
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${head.join('')}\r\n`);
      inner.on('error', () => socket.destroy());
      inner.pipe(socket).pipe(inner);
      socket.on('close', () => inner.destroy());
    });
    sent.on('response', answer => socket.end(`HTTP/1.1 ${answer.statusCode} Refused\r\nContent-Length: 0\r\n\r\n`));
    sent.on('error', () => socket.destroy());
    sent.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  /* 两台电脑之间的网络，可以从任一边断开。 */
  const lines = new Map();
  /* 一边关掉以后，另一边的半截连接还留着；测试结束时一起收掉。 */
  const ends = new Set();
  let off;
  const network = createLine(line => {
    line.on('error', () => undefined);
    if (off === 'client') return void line.destroy();
    const inner = off ? null : connect(server.address().port, '127.0.0.1');
    lines.set(line, inner);
    for (const end of inner ? [line, inner] : [line]) ends.add(end.once('close', () => ends.delete(end)));
    line.once('close', () => {
      lines.delete(line);
      if (off !== 'client') inner?.destroy();
    });
    if (!inner) return void line.pause();
    inner.on('error', () => undefined).once('close', () => off === 'mac' || line.destroy());
    inner.pipe(line).pipe(inner);
  });
  network.listen(0, '127.0.0.1');
  await once(network, 'listening');
  t.after(() => {
    network.close();
    for (const end of ends) end.destroy();
  });
  const { port } = network.address();

  const cli = join(directory, 'tailscale');
  const [status, serve] = ['status', 'serve'].map(name => join(directory, `tailscale-${name}.json`));
  await writeFile(
    cli,
    `#!/bin/sh\ncase "$1" in status) exec /bin/cat '${status}';; *) exec /bin/cat '${serve}';; esac\n`
  );
  await chmod(cli, 0o755);
  const report = (file, value) => writeFile(file, JSON.stringify(value));
  await report(status, { BackendState: 'Running', Self: { DNSName: `${MAC}.` } });
  await report(serve, {});
  return {
    state,
    address: `https://${name}:${port}`,
    ca: pem.cert,
    publicKeyHash,
    /**
     * 关掉一边的 Tailscale，直到调用返回的函数。关的那一边马上知道断了，另一边什么也收不到：
     * `mac` 是 Mica 这边，浏览器的请求没有回应；`client` 是开着桌面的那边，Mica 还以为连接在。
     */
    turnOff(side) {
      off = side;
      for (const [line, inner] of lines) {
        line.unpipe();
        line.pause();
        if (side === 'client') line.destroy();
        else inner?.destroy();
      }
      return () => {
        off = undefined;
        /* 这台 Mac 不记得以前的连接了，再收到它们的东西才说已经断开。 */
        for (const line of lines.keys()) line.once('data', () => line.destroy()).resume();
      };
    },
    setStatus: value => report(status, value),
    setServe: value => report(serve, value),
    /** 让服务进程认得这些名字、信任这份证书，并用替身命令。 */
    env: {
      NODE_EXTRA_CA_CERTS: tls.cert,
      NODE_OPTIONS: `--import=${new URL('./tailnet-names.mjs', import.meta.url)}`,
      MICA_TAILSCALE_PATH: cli
    }
  };
}
