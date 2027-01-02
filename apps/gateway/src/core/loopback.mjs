import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { attachChat } from './chat-socket.mjs';
import { externalAccess } from './external-access.mjs';
import { createHostTickets } from './host-tickets.mjs';
import { createPairing } from './pairing.mjs';
import { screenChannel } from './screen-socket.mjs';
import { SHARED_PREFIX } from './shared-http.mjs';
import { tlsServer } from './tls-listener.mjs';

const hostPage = readFileSync(new URL('./overlay-host.html', import.meta.url), 'utf8');
/* 宿主页按协议路径提供脚本：/overlay-host.js 对应浏览器入口模块，其余模块保持文件名。 */
const hostModules = new Map(
  Object.entries({
    '/overlay-host.js': 'overlay-host-browser.mjs',
    '/overlay-host-port.mjs': 'overlay-host-port.mjs',
    '/overlay-limits.mjs': 'overlay-limits.mjs'
  }).map(([route, file]) => [route, readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')])
);

function respond(res, status, body) {
  if (body) res.setHeader('Content-Type', 'application/json');
  res.writeHead(status).end(body && JSON.stringify(body));
}

/** 回环配对与会话探测；仅操作者提供模型配置时允许聊天。 */
export async function startLoopback(origin, config) {
  return startGateway(origin, config);
}

export async function startGateway(origin, config, tls) {
  if (origin === null && tls) throw new Error('An unrestricted desktop origin is only supported on loopback');
  const pairing = createPairing(origin, Date.now, config?.pairingCode);
  const closing = new AbortController();
  const host = tls?.host ?? '127.0.0.1';
  /* 监听后记下：关闭途中仍会收到发到一半的请求，那时 server.address() 已是 null。 */
  let port = 0;
  const endpoint = () => new URL(`${tls ? 'https' : 'http'}://${host}:${port}`);
  const outside = externalAccess();
  const reach = req => outside.reach(req, endpoint().host);
  /* 宿主页、脚本和挂载只给本机和局域网，不经外网提供。 */
  const hostMatches = req => reach(req)?.external === false;
  const allowed = req => {
    const from = reach(req);
    const source = req.headers.origin;
    return from && (origin === null ? source === pairing.pairedOrigin() : pairing.allows(source)) ? from : null;
  };
  const lease = (req, token) => {
    const from = reach(req);
    return from && pairing.lease(req.headers.origin, token, from.external);
  };
  const handler = (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Origin');
    const probed = outside.answer(req, endpoint().host);
    if (probed) return respond(res, 200, probed);
    /* 宿主页与脚本只按 Host 放行：iframe 导航不带 Origin，脚本加载不带 CORS。内容不含凭据。 */
    if (req.url === '/overlay-host.html' || hostModules.has(req.url)) {
      if (!hostMatches(req)) return respond(res, 403);
      /* 工作台页面带 COEP require-corp：跨源嵌入的文档需同时声明 CORP 与 COEP credentialless 才放行。 */
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
      if (req.url !== '/overlay-host.html')
        return res.setHeader('Content-Type', 'text/javascript').writeHead(200).end(hostModules.get(req.url));
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.writeHead(200).end(hostPage);
    }
    /* 访达这类本机软件不带来源，也不经过配对，凭单独的挂载密码登录（D-39）。 */
    if (config?.folders?.dav.serves(req.url) && hostMatches(req))
      return void config.folders.dav.http(req, res, closing.signal);
    const source = req.headers.origin;
    const from = reach(req);
    if (!from || !pairing.allows(source)) return respond(res, 403);
    res.setHeader('Access-Control-Allow-Origin', source);
    if (config?.folders && req.url.startsWith(SHARED_PREFIX)) {
      const token = /^Bearer ([\w-]{43})$/u.exec(req.headers.authorization ?? '')?.[1];
      return void config.folders.http(req, res, () => lease(req, token));
    }
    if (req.url !== '/pair' && req.url !== '/session') return respond(res, 404);
    const method = req.url === '/pair' ? 'POST' : 'GET';
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', method);
      res.setHeader('Access-Control-Allow-Headers', 'Authorization');
      return respond(res, 204);
    }
    if (req.method !== method) return respond(res, 405);
    const length = req.url === '/pair' && pairing.reusable() ? /^Bearer ([\w-]{8,64})$/u : /^Bearer ([\w-]{43})$/u;
    const bearer = length.exec(req.headers.authorization ?? '')?.[1];
    if (req.url === '/session') {
      if (!pairing.renew(source, bearer, from.external)) return respond(res, 401);
      res.setHeader('Aiao-Gateway-Time', Date.now());
      res.setHeader('Access-Control-Expose-Headers', 'Aiao-Gateway-Time');
      return respond(res, 200);
    }
    const token = pairing.exchange(source, bearer, from);
    return token ? respond(res, 200, { token, ...(pairing.reusable() && { reusable: true }) }) : respond(res, 401);
  };
  /* 共享文件夹的路径写在网址里，中文名编码后很长；上传可能超过整个请求的时限，它自己按空档计时。 */
  const options =
    config?.folders ?
      { maxHeaderSize: 16_384, headersTimeout: 5000, requestTimeout: 0 }
    : { maxHeaderSize: 4096, requestTimeout: 5000 };
  const server = tls ? await tlsServer(origin, tls, options, handler) : createServer(options, handler);
  const tickets = createHostTickets();
  const screen = config?.screen && screenChannel(config.screen, allowed);
  const closeChat = attachChat(
    server,
    req => allowed(req) ?? (hostMatches(req) && req.headers.origin === endpoint().origin ? reach(req) : null),
    lease,
    config && {
      ...config,
      screen,
      hostTickets: tickets,
      authorizeHost: token => tickets.consume(token),
      wasReplaced: pairing.wasReplaced,
      uploadLimit: outside.uploadLimit
    }
  );
  server.listen(tls?.port ?? config?.loopbackPort ?? 0, host);
  await once(server, 'listening');
  port = server.address().port;
  return {
    url: endpoint().origin,
    pairedOrigin: pairing.pairedOrigin,
    pairedExternally: pairing.pairedExternally,
    /**
     * 多接受一个外网地址，或用 `null` 关闭；正从外网连着的当场断开，本机的不受影响。
     * `uploadLimit` 是这条路一次最多能传的字节数，超过时桌面据此说明原因。
     */
    setExternal(address, uploadLimit) {
      if (address !== null && (tls || !origin?.startsWith('https:')))
        throw new Error('External access requires an HTTPS desktop origin and the loopback listener');
      if (outside.set(address, uploadLimit)) pairing.endExternal();
    },
    probe: outside.probe,
    pairingStatus: pairing.status,
    issue: pairing.issue,
    /** 换固定配对码：旧码配对的桌面立即断开，远程窗口也关闭，要用新码重新配对。 */
    replaceCode(code) {
      const next = pairing.replace(code);
      config?.screen?.disable();
      return next;
    },
    /** 撤销配对也关闭远程窗口（D-36）：之后配对的桌面不能沿用本人给上一台的授权。 */
    revoke() {
      pairing.revoke();
      config?.screen?.disable();
    },
    async close() {
      /* 先结束远程窗口再撤销配对，正在看的桌面才收得到「服务已停止」，而不是「配对已撤销」。 */
      const captured = config?.screen?.close();
      pairing.revoke();
      closing.abort();
      tickets.clear();
      await captured;
      screen?.close();
      await Promise.all([closeChat(), server[Symbol.asyncDispose]()]);
    }
  };
}
