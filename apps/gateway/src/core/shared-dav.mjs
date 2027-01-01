import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { reasonOf } from './shared-files.mjs';
import { failure } from './shared-folders.mjs';
import { STATUS as COMMON, drain, etag, readBody, readTag, receiveFile, sendFile } from './shared-transfer.mjs';
import { escapeXml, parseXml } from './shared-xml.mjs';

/** 挂载地址的路径。访达拿最后一段当磁盘名。 */
export const DAV_ROOT = '/Mica';
export const DAV_USER = 'mica';

const DAV = 'DAV:';
const XML_LIMIT = 64 * 1024;
const LOCK_SECONDS = 600;
const MAX_LOCKS = 1000;
const MAX_SEEN = 10_000;
const PAGE = 10_000;
const STATUS = { ...COMMON, busy: 423, elsewhere: 502, method: 405, parent: 409 };

const METHODS = 'OPTIONS, PROPFIND, PROPPATCH, GET, HEAD, PUT, MKCOL, DELETE, MOVE, COPY, LOCK, UNLOCK';

/** 访达写的附属文件。内存里收着，让它不报错；不写进共享文件夹，磁盘上本来就有的也不给它看。 */
const extra = path => /(?:^|\/)(?:\.DS_Store|\._[^/]*)$/u.test(path);
const EXTRA_FILE = 16 * 1024 * 1024;
const EXTRA_TOTAL = 64 * 1024 * 1024;

const digest = text => createHash('sha256').update(text).digest();
const parentOf = path => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const encodePath = path => path.split('/').map(encodeURIComponent).join('/');
const element = (name, content) => (content ? `<D:${name}>${content}</D:${name}>` : `<D:${name}/>`);
const document = (name, content) =>
  `<?xml version="1.0" encoding="utf-8"?>\n<D:${name} xmlns:D="DAV:">${content}</D:${name}>`;

/** 键用统一的写法：同一个文件名，访达可能先后用两种 Unicode 写法来问。 */
const keyOf = (share, path) => `${share}/${path}`.normalize('NFC');

/** 浏览器会自动带上存过的密码，别的网站就能借它读写，所以浏览器发来的一律不收。 */
const fromBrowser = ({ headers }) =>
  headers.origin !== undefined ||
  headers['sec-fetch-site'] !== undefined ||
  headers['sec-fetch-mode'] !== undefined ||
  /^mozilla\//iu.test(headers['user-agent'] ?? '');

/** 最近用过的排在最后，超出 `limit` 就丢掉最久没用的。 */
function recent(limit) {
  const map = new Map();
  return {
    map,
    get: key => map.get(key),
    set(key, value) {
      map.delete(key);
      map.set(key, value);
      if (map.size > limit) map.delete(map.keys().next().value);
    }
  };
}

/** 附属文件：只在内存里，满了就丢掉最久没用的。 */
function extras() {
  const files = new Map();
  let total = 0;
  const drop = key => {
    total -= files.get(key)?.data.length ?? 0;
    return files.delete(key);
  };
  return {
    get: key => files.get(key),
    drop,
    set(key, data) {
      drop(key);
      files.set(key, { data, modified: Date.now(), version: randomUUID() });
      total += data.length;
      for (const oldest of files.keys()) {
        if (total <= EXTRA_TOTAL) break;
        drop(oldest);
      }
    }
  };
}

/** 请求里问了哪些属性；没有正文或 `allprop` 就给全部。 */
async function requested(req) {
  const body = parseXml((await readBody(req, XML_LIMIT)).toString('utf8'));
  if (!body) return undefined;
  if (body.ns !== DAV || body.name !== 'propfind') throw failure('invalid');
  if (body.children.some(({ ns, name }) => ns === DAV && name === 'propname')) return { names: true };
  const list = body.children.find(({ ns, name }) => ns === DAV && name === 'prop');
  return list && { list: list.children };
}

/**
 * 用 WebDAV 挂载共享文件夹（ADESK-US-228，D-39）。范围、密钥文件、链接和版本的核对都在 {@link sharedFiles}，
 * 这里只把协议翻译过去，另加登录和锁。
 *
 * 覆盖要有依据：保存要有锁（上锁时记下版本）或 `If-Match`；改名覆盖和删除看这个客户端最后读到的是不是现在这一版。
 */
export function sharedDav({ folders, files }) {
  /** 有密码才开放；换密码或关闭时，正在进行的请求一起中止。 */
  let access;
  let locks = new Map();
  let seen = recent(MAX_SEEN);
  let aside = extras();

  function setPassword(password) {
    const next = password ? digest(`${DAV_USER}:${password}`) : undefined;
    if (next ? access?.digest.equals(next) : !access) return;
    access?.revoked.abort();
    access = next && { digest: next, revoked: new AbortController() };
    locks = new Map();
    seen = recent(MAX_SEEN);
    aside = extras();
  }

  function authorized(header) {
    const encoded = /^Basic ([\w+/]+={0,2})$/iu.exec(header ?? '')?.[1];
    return encoded && timingSafeEqual(digest(Buffer.from(encoded, 'base64')), access.digest);
  }

  /** 网址里的一处。根目录列出全部共享，它本身不属于哪个共享，返回空。 */
  function placeOf(url, host) {
    const { pathname, host: named } = new URL(url, `http://${host}`);
    if (named !== host || (pathname !== DAV_ROOT && !pathname.startsWith(`${DAV_ROOT}/`))) throw failure('elsewhere');
    let parts;
    try {
      parts = pathname.slice(DAV_ROOT.length).split('/').filter(Boolean).map(decodeURIComponent);
    } catch {
      throw failure('invalid');
    }
    if (!parts.length) return undefined;
    if (parts.some(part => part.includes('/'))) throw failure('invalid');
    const share = folders.list().find(({ name }) => name.normalize('NFC') === parts[0].normalize('NFC'));
    if (!share) throw failure('missing');
    const path = parts.slice(1).join('/');
    return { share: share.id, writable: share.writable, name: share.name, path, key: keyOf(share.id, path) };
  }

  const missing = error => {
    if (reasonOf(error) === 'missing') return undefined;
    throw error;
  };
  const extraEntry = ({ path, key }) => {
    const file = aside.get(key);
    if (!file) return undefined;
    return { kind: 'file', path, size: file.data.length, modified: file.modified, version: file.version };
  };
  /** 现在的条目；没有时返回空。 */
  const find = at => (extra(at.path) ? extraEntry(at) : files.entry(at.share, at.path).catch(missing));

  async function existing(at) {
    const entry = await find(at);
    if (!entry) throw failure('missing');
    return entry;
  }

  function lockAt(key) {
    const lock = locks.get(key);
    if (lock && lock.expires > Date.now()) return lock;
    locks.delete(key);
    return undefined;
  }

  /**
   * 动手之前核对锁：这里或它下面有别人的锁就拒绝；带来的锁已经失效也拒绝，不当成没有锁。
   * 返回第一处的锁。锁只管 WebDAV 的客户端，本人和网页桌面照常编辑，靠版本核对避免互相覆盖。
   */
  function guard({ headers }, ...places) {
    const tokens = [...(headers.if ?? '').matchAll(/<(opaquelocktoken:[^>]+)>/gu)].map(([, token]) => token);
    let held = !tokens.length;
    for (const { writable, path, key } of places) {
      if (!writable || !path) throw failure('read_only');
      for (const other of [...locks.keys()]) {
        if (other !== key && !other.startsWith(`${key}/`)) continue;
        const lock = lockAt(other);
        if (lock && !tokens.includes(lock.token)) throw failure('busy');
        held ||= Boolean(lock);
      }
    }
    if (!held) throw failure('conflict');
    return lockAt(places[0].key);
  }

  const seenBy = (req, { key }) => `${req.socket.remoteAddress} ${key}`;
  const note = (req, at, version) => seen.set(seenBy(req, at), version);
  const outdated = (req, at, { version }) => ![undefined, version].includes(seen.get(seenBy(req, at)));

  /** 改名后，读到过的版本跟着新名字走；原来就已经过时的仍算过时。 */
  function carry(req, from, to, before, after) {
    const [old, next] = [seenBy(req, from), seenBy(req, to)];
    for (const [key, version] of [...seen.map]) {
      if (key !== old && !key.startsWith(`${old}/`)) continue;
      seen.map.delete(key);
      seen.set(next + key.slice(old.length), key === old && version === before.version ? after.version : version);
    }
    for (const key of [...locks.keys()])
      if ([from, to].some(at => key === at.key || key.startsWith(`${at.key}/`))) locks.delete(key);
  }

  const activeLock = ({ token, depth, owner, href }) =>
    element(
      'activelock',
      element('locktype', element('write')) +
        element('lockscope', element('exclusive')) +
        element('depth', depth) +
        element('owner', escapeXml(owner)) +
        element('timeout', `Second-${LOCK_SECONDS}`) +
        element('locktoken', element('href', token)) +
        element('lockroot', element('href', escapeXml(href)))
    );

  const hrefOf = (share, path, directory) =>
    `${DAV_ROOT}/${encodePath(path ? `${share.name}/${path}` : share.name)}${directory ? '/' : ''}`;

  function propertiesOf({ kind, name, size, created, modified, version, blocked, share, path, space }) {
    const directory = kind === 'directory';
    const lock = share && !directory && lockAt(keyOf(share, path));
    return {
      resourcetype: directory ? element('collection') : '',
      displayname: escapeXml(name),
      ...(modified !== undefined && {
        creationdate: new Date(created ?? modified).toISOString(),
        getlastmodified: new Date(modified).toUTCString()
      }),
      ...(space && { 'quota-available-bytes': String(space.available), 'quota-used-bytes': String(space.used) }),
      ...(!directory && { getcontentlength: String(size), lockdiscovery: lock ? activeLock(lock) : '' }),
      ...(!directory && !blocked && { getetag: escapeXml(etag(version)) }),
      ...(!directory && {
        supportedlock: element(
          'lockentry',
          element('lockscope', element('exclusive')) + element('locktype', element('write'))
        )
      })
    };
  }

  function response(href, entry, wanted) {
    const all = propertiesOf(entry);
    const group = (status, content) =>
      content && element('propstat', element('prop', content) + element('status', `HTTP/1.1 ${status}`));
    const [found, absent] = [[], []];
    for (const { ns, name } of wanted?.list ?? Object.keys(all).map(key => ({ ns: DAV, name: key }))) {
      if (ns !== DAV) absent.push(`<${name} xmlns="${escapeXml(ns)}"/>`);
      else if (!Object.hasOwn(all, name)) absent.push(element(name));
      else found.push(element(name, wanted?.names ? '' : all[name]));
    }
    const groups = group('200 OK', found.join('')) + group('404 Not Found', absent.join(''));
    return element('response', element('href', href) + (groups || group('200 OK', ' ')));
  }

  /** 点名要剩余空间时才查。不给的话，macOS 当成磁盘已满。 */
  const spaceIn = async (share, wanted) =>
    share && wanted?.list?.some(({ ns, name }) => ns === DAV && name.startsWith('quota-')) ?
      { space: await files.space(share.id) }
    : {};

  async function propfind({ req, res, at }) {
    const { depth } = req.headers;
    if (depth !== '0' && depth !== '1') {
      await drain(req, res);
      return { status: 403, body: document('error', element('propfind-finite-depth')) };
    }
    const wanted = await requested(req);
    const start = '<?xml version="1.0" encoding="utf-8"?>\n<D:multistatus xmlns:D="DAV:">';
    const rows = [];
    if (!at) {
      const shares = folders.list();
      const space = await spaceIn(shares.find(({ writable }) => writable) ?? shares[0], wanted);
      rows.push(response(`${DAV_ROOT}/`, { kind: 'directory', name: 'Mica', ...space }, wanted));
      if (depth === '1')
        for (const share of shares) {
          const entry = await files.entry(share.id, '').catch(() => undefined);
          if (entry) rows.push(response(hrefOf(share, '', true), entry, wanted));
        }
      return { status: 207, body: `${start}${rows.join('')}</D:multistatus>` };
    }
    const entry = await existing(at);
    const directory = entry.kind === 'directory';
    const space = await spaceIn(directory && folders.get(at.share), wanted);
    rows.push(response(hrefOf(at, at.path, directory), { ...entry, ...space }, wanted));
    if (depth === '0' || !directory) return { status: 207, body: `${start}${rows.join('')}</D:multistatus>` };
    let page = await files.list(at.share, at.path, { limit: PAGE });
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.writeHead(207).write(start + rows.join(''));
    for (;;) {
      const shown = page.entries.filter(row => !extra(row.path));
      res.write(shown.map(row => response(hrefOf(at, row.path, row.kind === 'directory'), row, wanted)).join(''));
      if (!page.next || res.destroyed) break;
      page = await files.list(at.share, at.path, { limit: PAGE, after: page.next });
    }
    return void res.end('</D:multistatus>');
  }

  /** 附加属性一律不存，如实说明；修改时间以这台电脑写下的为准。 */
  async function proppatch({ req, at }) {
    guard(req, at);
    const { kind, path } = await existing(at);
    const body = parseXml((await readBody(req, XML_LIMIT)).toString('utf8'));
    const names = body?.children.flatMap(({ children }) => children.flatMap(({ children: list }) => list)) ?? [];
    if (!names.length) throw failure('invalid');
    const refused = names.map(({ ns, name }) => `<${name} xmlns="${escapeXml(ns)}"/>`).join('');
    const status = element('propstat', element('prop', refused) + element('status', 'HTTP/1.1 403 Forbidden'));
    const href = element('href', hrefOf(at, path, kind === 'directory'));
    return { status: 207, body: document('multistatus', element('response', href + status)) };
  }

  async function get({ req, res, at, signal }) {
    if (!at) throw failure('method');
    if (extra(at.path)) {
      const { version, size } = await existing(at);
      res.setHeader('ETag', etag(version)).setHeader('Content-Length', size);
      return void res.writeHead(200).end(req.method === 'HEAD' ? undefined : aside.get(at.key).data);
    }
    if ((await existing(at)).kind === 'directory') throw failure('method');
    const file = await files.openFile(at.share, at.path);
    if (await sendFile(req, res, file, signal)) note(req, at, file.version);
  }

  /** 上级文件夹不在时，按协议回 409，不是 404。 */
  const inParent = work =>
    work.catch(error => {
      throw reasonOf(error) === 'missing' ? failure('parent') : error;
    });

  async function put({ req, at, signal }) {
    const lock = guard(req, at);
    if (req.headers['content-range'] !== undefined) throw failure('unsupported');
    if (extra(at.path)) {
      const isNew = !aside.get(at.key);
      await inParent(files.entry(at.share, parentOf(at.path)));
      aside.set(at.key, await readBody(req, EXTRA_FILE));
      return { status: isNew ? 201 : 204 };
    }
    const current = await find(at);
    if (current?.blocked) throw failure(current.blocked);
    if (current && req.headers['if-none-match'] === '*') throw failure('conflict');
    const version = current ? (lock?.version ?? readTag(req.headers['if-match'])) : null;
    if (version === undefined) throw failure('version_required');
    const file = await inParent(files.writeFile(at.share, at.path, version));
    /* 访达边读边传，不写总长，另外用这个请求头说明；对不上就是没传完。 */
    const size = req.headers['x-expected-entity-length'];
    const entry = await receiveFile(req, file, signal, { ...(size && { size: Number(size) }) });
    if (lock) lock.version = entry.version;
    note(req, at, entry.version);
    return { status: current ? 204 : 201, version: entry.version };
  }

  async function mkcol({ req, at }) {
    guard(req, at);
    if ((await readBody(req, XML_LIMIT)).length) throw failure('unsupported');
    if (extra(at.path)) throw failure('locked');
    if (await find(at)) throw failure('method');
    await inParent(files.makeDirectory(at.share, at.path));
    return { status: 201 };
  }

  async function remove({ req, at }) {
    guard(req, at);
    const entry = await existing(at);
    if (extra(at.path)) aside.drop(at.key);
    else {
      if (outdated(req, at, entry)) throw failure('conflict');
      await files.remove(at.share, at.path, entry.version);
    }
    locks.delete(at.key);
    seen.map.delete(seenBy(req, at));
    return { status: 204 };
  }

  function destination(req) {
    if (!req.headers.destination) throw failure('invalid');
    return placeOf(req.headers.destination, req.headers.host);
  }

  async function move({ req, at }) {
    const to = destination(req);
    if (!to) throw failure('read_only');
    guard(req, at, to);
    if (to.share !== at.share) throw failure('elsewhere');
    const from = await existing(at);
    if (extra(at.path) || extra(to.path)) {
      if (!extra(at.path) || !extra(to.path)) throw failure('locked');
      const { data } = aside.get(at.key);
      const replaced = aside.drop(to.key);
      aside.drop(at.key);
      aside.set(to.key, data);
      return { status: replaced ? 204 : 201 };
    }
    /* 不区分大小写的磁盘上只改大小写时，目标就是自己，不算覆盖。 */
    const found = await find(to);
    const target = found?.version === from.version ? undefined : found;
    let replace;
    if (target) {
      if (req.headers.overwrite?.toUpperCase() === 'F') throw failure('conflict');
      replace = lockAt(to.key)?.version ?? seen.get(seenBy(req, to));
      if (replace === undefined) throw failure('version_required');
    }
    const moved = await inParent(files.move(at.share, at.path, from.version, to.path, { replace }));
    if (target) seen.map.delete(seenBy(req, to));
    carry(req, at, to, from, moved);
    return { status: target ? 204 : 201 };
  }

  async function copy({ req, at, signal }) {
    const to = destination(req);
    if (!at || !to) throw failure('read_only');
    guard(req, to);
    if (to.share !== at.share) throw failure('elsewhere');
    if (extra(at.path) || extra(to.path)) throw failure('locked');
    const from = await existing(at);
    if (await find(to)) throw failure('conflict');
    if (from.kind === 'directory' && req.headers.depth === '0') {
      await files.assertWritable(at.share, at.path);
      await inParent(files.makeDirectory(at.share, to.path));
    } else await inParent(files.copy(at.share, at.path, from.version, to.path, signal));
    return { status: 201 };
  }

  async function lock({ req, at }) {
    const body = parseXml((await readBody(req, XML_LIMIT)).toString('utf8'));
    const held = guard(req, at);
    /* 没有正文的是续期。 */
    if (!body) {
      if (!held) throw failure('conflict');
      held.expires = Date.now() + LOCK_SECONDS * 1000;
      return { status: 200, body: document('prop', element('lockdiscovery', activeLock(held))) };
    }
    const part = wanted => body.children.find(({ ns, name }) => ns === DAV && name === wanted);
    if (body.name !== 'lockinfo' || part('lockscope')?.children[0]?.name !== 'exclusive') throw failure('unsupported');
    if (held) throw failure('busy');
    let entry = await find(at);
    if (entry && !extra(at.path)) {
      if (entry.kind === 'directory' || entry.blocked) throw failure(entry.blocked ?? 'locked');
      await files.assertWritable(at.share, at.path);
      /* 上次读到的已经不是现在这一版：先让它读到新的，不能拿旧内容覆盖。 */
      if (outdated(req, at, entry)) throw failure('conflict');
    }
    const created = !entry;
    if (created && extra(at.path)) aside.set(at.key, Buffer.alloc(0));
    else if (created) {
      const file = await inParent(files.writeFile(at.share, at.path, null));
      entry = await file.commit().finally(() => file.discard());
      note(req, at, entry.version);
    }
    for (const key of [...locks.keys()]) lockAt(key);
    if (locks.size >= MAX_LOCKS) throw failure('full');
    const owner = part('owner');
    const added = {
      token: `opaquelocktoken:${randomUUID()}`,
      version: entry?.version,
      expires: Date.now() + LOCK_SECONDS * 1000,
      depth: req.headers.depth === '0' ? '0' : 'infinity',
      owner: `${owner?.text ?? ''}${owner?.children.map(({ text }) => text).join('') ?? ''}`.trim().slice(0, 256),
      href: hrefOf(at, at.path, false)
    };
    locks.set(at.key, added);
    return {
      status: created ? 201 : 200,
      token: added.token,
      body: document('prop', element('lockdiscovery', activeLock(added)))
    };
  }

  function unlock({ req, at }) {
    const token = /^<([^>]+)>$/u.exec(req.headers['lock-token'] ?? '')?.[1];
    if (!at || !token || lockAt(at.key)?.token !== token) throw failure('exists');
    locks.delete(at.key);
    return { status: 204 };
  }

  /** 没有可读写的共享时不声明支持上锁，macOS 就按只读挂载。 */
  const options = () => ({ status: 200, options: folders.list().some(({ writable }) => writable) ? '1, 2' : '1' });

  const work = {
    OPTIONS: options,
    PROPFIND: propfind,
    PROPPATCH: proppatch,
    GET: get,
    HEAD: get,
    PUT: put,
    MKCOL: mkcol,
    DELETE: remove,
    MOVE: move,
    COPY: copy,
    LOCK: lock,
    UNLOCK: unlock
  };
  const writes = new Set(['PROPPATCH', 'PUT', 'MKCOL', 'DELETE', 'MOVE', 'LOCK']);

  async function respond(req, res, closing) {
    const { revoked } = access;
    const closed = new AbortController();
    res.once('close', () => closed.abort());
    const signal = AbortSignal.any([revoked.signal, closing, closed.signal]);
    let reply;
    try {
      const handler = Object.hasOwn(work, req.method) ? work[req.method] : undefined;
      if (!handler) throw failure('method');
      const at = req.method === 'OPTIONS' ? undefined : placeOf(req.url, req.headers.host);
      if (!at && writes.has(req.method)) throw failure('read_only');
      reply = await handler({ req, res, at, signal });
      if (!reply) return;
      if (revoked.signal.aborted) throw failure('cancelled');
    } catch (error) {
      if (res.headersSent) return void res.destroy();
      reply = { status: STATUS[reasonOf(error)] ?? 500 };
    }
    if (res.destroyed) return;
    await drain(req, res, signal);
    if (reply.status === 405 || reply.options) res.setHeader('Allow', METHODS);
    if (reply.options) res.setHeader('DAV', reply.options).setHeader('MS-Author-Via', 'DAV');
    if (reply.version) res.setHeader('ETag', etag(reply.version));
    if (reply.token) res.setHeader('Lock-Token', `<${reply.token}>`);
    if (reply.body) res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    else if (reply.status !== 204) res.setHeader('Content-Length', 0);
    res.writeHead(reply.status).end(reply.body);
  }

  return {
    setPassword,
    /** 没有开启时不认这个地址，和不存在一样。 */
    serves: url => Boolean(access) && (url === DAV_ROOT || url.startsWith(`${DAV_ROOT}/`)),
    /** `closing` 在网关停止时中止正在进行的请求。调用前已经核对过 Host。 */
    async http(req, res, closing) {
      /* 万一还是到了浏览器手里，也只能下载，不能当网页打开。 */
      res.setHeader('Content-Disposition', 'attachment');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const status =
        fromBrowser(req) ? 403
        : authorized(req.headers.authorization) ? 0
        : 401;
      if (!status) return respond(req, res, closing);
      if (status === 401) res.setHeader('WWW-Authenticate', 'Basic realm="Mica", charset="UTF-8"');
      await drain(req, res);
      res.setHeader('Content-Length', 0).writeHead(status).end();
    }
  };
}
