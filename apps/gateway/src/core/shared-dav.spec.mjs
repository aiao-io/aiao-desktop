import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startLoopback } from './loopback.mjs';
import { inspectFolder } from './shared-folders.mjs';
import { createShared } from './shared.mjs';

const origin = 'http://127.0.0.1:4411';
const password = 'fixture-mount-password';
const basic = (secret, user = 'mica') => `Basic ${Buffer.from(`${user}:${secret}`).toString('base64')}`;
/** macOS 挂载程序自己报的名字；用例照它的样子发请求，不用 fetch：fetch 会带上浏览器才有的请求头。 */
const agent = 'WebDAVFS/3.0.0 (03008000) Darwin/27.3.0 (arm64)';

async function start(t) {
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'aiao-shared-dav-')));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const [site, notes] = ['Site', '笔记 & 图'].map(name => join(outside, name));
  await mkdir(join(site, 'src'), { recursive: true });
  await mkdir(notes);
  await writeFile(join(site, 'README.md'), '0123456789');
  await writeFile(join(notes, '第一 页.txt'), 'note');
  const shares = [
    { ...(await inspectFolder(site)), writable: true },
    { ...(await inspectFolder(notes)), writable: false }
  ];
  const folders = createShared();
  folders.set(shares);
  folders.dav.setPassword(password);
  const gateway = await startLoopback(origin, { cwd: '.', env: {}, folders });
  t.after(() => gateway.close().catch(() => undefined));
  const { port } = new URL(gateway.url);

  function open(method, path, headers = {}) {
    const req = request({
      host: '127.0.0.1',
      port,
      method,
      path: path.startsWith('/') ? path : `/Mica/Site/${path}`,
      headers: { 'user-agent': agent, authorization: basic(password), ...headers }
    });
    const reply = once(req, 'response').then(async ([res]) => {
      const chunks = [];
      for await (const chunk of res) chunks.push(chunk);
      return { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) };
    });
    return { req, reply };
  }
  const call = async (method, path, { headers, body } = {}) => {
    const { req, reply } = open(method, path, headers);
    req.end(body);
    const { body: bytes, ...rest } = await reply;
    return { ...rest, text: bytes.toString('utf8'), bytes };
  };
  const names = async (path, depth = '1') => {
    const { status, text } = await call('PROPFIND', path, { headers: { depth } });
    assert.equal(status, 207);
    return [...text.matchAll(/<D:response><D:href>([^<]*)/gu)].map(([, href]) => decodeURIComponent(href));
  };
  const lock = async path => {
    const { status, headers } = await call('LOCK', path, { headers: { timeout: 'Second-600' }, body: lockBody });
    return { status, token: headers['lock-token'], condition: { if: `(${headers['lock-token']})` } };
  };
  const disk = path => readFile(join(site, path), 'utf8');
  return { call, open, names, lock, disk, site, notes, shares, folders, gateway };
}

const lockBody = `<?xml version="1.0" encoding="utf-8"?>
<D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype>
<D:owner><D:href>http://www.apple.com/webdav_fs/</D:href></D:owner></D:lockinfo>`;
const url = (gateway, path) => `${gateway.url}/Mica/Site/${path}`;

test('只有挂载密码能进；没开启、换了密码或来自浏览器都进不去，也不透露共享了什么', async t => {
  const { call, folders, gateway } = await start(t);
  const ask = (headers, path = '/Mica/') => call('PROPFIND', path, { headers: { depth: '1', ...headers } });
  assert.equal((await ask()).status, 207);
  const code = gateway.issue();
  const { token } = await (
    await fetch(`${gateway.url}/pair`, { method: 'POST', headers: { origin, Authorization: `Bearer ${code}` } })
  ).json();
  for (const authorization of [
    '',
    basic('wrong'),
    basic(password, 'other'),
    basic(code),
    basic(token),
    `Bearer ${token}`,
    `Bearer ${password}`,
    'Basic ***'
  ])
    for (const path of ['/Mica/', '/Mica/Site/README.md', '/Mica/nothing']) {
      const refused = await ask({ authorization }, path);
      assert.equal(refused.status, 401, authorization);
      assert.match(refused.headers['www-authenticate'], /^Basic /u);
      assert.equal(refused.text, '');
    }
  /* 挂载密码不能拿来配对，也不能当会话凭据。 */
  const headers = { origin, Authorization: `Bearer ${password}` };
  assert.equal((await fetch(`${gateway.url}/pair`, { method: 'POST', headers })).status, 401);
  assert.equal((await fetch(`${gateway.url}/files/v1/shares`, { headers })).status, 401);

  /* 浏览器会自动带上存过的密码：带着正确的密码也不行，并且不让它弹出登录框。 */
  for (const browser of [
    { origin },
    { origin: gateway.url },
    { 'sec-fetch-site': 'none' },
    { 'sec-fetch-mode': 'navigate' },
    { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15' }
  ])
    for (const method of ['GET', 'OPTIONS', 'PUT', 'DELETE']) {
      const refused = await call(method, 'README.md', { headers: browser });
      assert.equal(refused.status, 403);
      assert.equal(refused.headers['www-authenticate'], undefined);
      assert.equal(refused.headers['access-control-allow-origin'], undefined);
    }
  assert.equal((await ask({ host: 'rebound.example' })).status, 403);

  folders.dav.setPassword('another-password');
  assert.equal((await ask()).status, 401);
  assert.equal((await ask({ authorization: basic('another-password') })).status, 207);
  folders.dav.setPassword(undefined);
  const closed = await ask({ authorization: basic('another-password') });
  assert.equal(closed.status, 403);
  assert.equal(closed.headers['www-authenticate'], undefined);
  const session = { headers: { origin, Authorization: `Bearer ${token}` } };
  assert.equal((await fetch(`${gateway.url}/session`, session)).status, 200, '桌面的配对不受影响');
});

test('每个共享是一个文件夹；列表、属性和内容与磁盘一致；一次列出全部子文件夹按标准拒绝', async t => {
  const { call, names, site } = await start(t);
  assert.deepEqual(await names('/Mica/'), ['/Mica/', '/Mica/Site/', '/Mica/笔记 & 图/']);
  assert.deepEqual(await names('/Mica', '0'), ['/Mica/']);
  assert.deepEqual(await names('/Mica/Site/'), ['/Mica/Site/', '/Mica/Site/README.md', '/Mica/Site/src/']);
  const notes = `/Mica/${encodeURIComponent('笔记 & 图')}`;
  assert.deepEqual(await names(notes), ['/Mica/笔记 & 图/', '/Mica/笔记 & 图/第一 页.txt']);
  assert.equal((await call('GET', `${notes}/${encodeURIComponent('第一 页.txt')}`)).text, 'note');

  const body = `<?xml version="1.0"?><!-- 访达问的 --><propfind xmlns="DAV:" xmlns:a="urn:x&amp;y"><prop>
    <getcontentlength/><getetag/><resourcetype/><executable/><a:custom/></prop></propfind>`;
  const { text, headers } = await call('PROPFIND', 'README.md', { headers: { depth: '0' }, body });
  assert.match(headers['content-type'], /^application\/xml/u);
  const [found, absent] = text.split('404 Not Found')[0].split('200 OK');
  assert.match(
    found,
    /<D:getcontentlength>10<\/D:getcontentlength><D:getetag>&#34;[\w-]+&#34;<\/D:getetag><D:resourcetype\/>/u
  );
  assert.match(absent, /<D:executable\/><custom xmlns="urn:x&#38;y"\/>/u);
  assert.doesNotMatch(text, /displayname/u);
  /* macOS 挂载时照这个样子问剩余空间；没有的话它当成磁盘已满。 */
  const space =
    '<D:propfind xmlns:D="DAV:"><D:prop><D:quota-available-bytes/><D:quota-used-bytes/></D:prop></D:propfind>';
  for (const path of ['/Mica/', 'src/']) {
    const { text: quota } = await call('PROPFIND', path, { headers: { depth: '0' }, body: space });
    assert.match(quota, /<D:quota-available-bytes>[1-9]\d+<.*<D:quota-used-bytes>[1-9]\d+<.*200 OK/u);
  }
  const { birthtimeMs } = await stat(join(site, 'README.md'), { bigint: true });
  const times = await call('PROPFIND', 'README.md', { headers: { depth: '0' } });
  assert.ok(times.text.includes(`<D:creationdate>${new Date(Number(birthtimeMs)).toISOString()}</D:creationdate>`));
  const propname = '<propfind xmlns="DAV:"><propname/></propfind>';
  const listed = await call('PROPFIND', 'README.md', { headers: { depth: '0' }, body: propname });
  assert.match(listed.text, /<D:getcontentlength\/>/u);

  for (const headers of [{}, { depth: 'infinity' }]) {
    const refused = await call('PROPFIND', '/Mica/', { headers });
    assert.equal(refused.status, 403);
    assert.match(refused.text, /propfind-finite-depth/u);
  }
  for (const bad of [
    '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><propfind xmlns="DAV:"><prop><a>&e;</a></prop></propfind>',
    '<propfind xmlns="DAV:"><prop>',
    '<propfind xmlns="DAV:"></prop>',
    '<x:propfind/>',
    '<other xmlns="DAV:"/>',
    'text',
    `<propfind xmlns="DAV:">${' '.repeat(70_000)}</propfind>`
  ])
    assert.equal(
      (await call('PROPFIND', '/Mica/', { headers: { depth: '0' }, body: bad })).status,
      400,
      bad.slice(0, 40)
    );

  const whole = await call('GET', 'README.md');
  assert.equal(whole.text, '0123456789');
  assert.equal(whole.headers['content-type'], 'application/octet-stream');
  assert.equal(whole.headers['content-disposition'], 'attachment');
  assert.match(whole.headers['content-security-policy'], /sandbox/u);
  assert.equal((await call('GET', 'README.md', { headers: { range: 'bytes=2-4' } })).text, '234');
  const same = await call('GET', 'README.md', { headers: { 'if-none-match': whole.headers.etag } });
  assert.equal(same.status, 304);
  const head = await call('HEAD', 'README.md');
  assert.deepEqual([head.status, head.text, head.headers['content-length']], [200, '', '10']);
  assert.equal((await call('GET', 'src')).status, 405);
  assert.equal((await call('GET', '/Mica/')).status, 405);
  assert.equal((await call('POST', 'README.md')).status, 405);
  assert.equal((await call('GET', 'gone.txt')).status, 404);
  assert.equal((await call('GET', '/Mica/Other/README.md')).status, 404);

  const large = randomBytes(3 * 1024 * 1024 + 7);
  await writeFile(join(site, 'large.bin'), large);
  const copy = await call('GET', 'large.bin');
  assert.equal(createHash('sha256').update(copy.bytes).digest('hex'), createHash('sha256').update(large).digest('hex'));
});

test('没有可读写的共享时不声明支持上锁，macOS 按只读挂载', async t => {
  const { call, folders, shares } = await start(t);
  assert.equal((await call('OPTIONS', '/Mica/')).headers.dav, '1, 2');
  folders.set(shares.map(share => ({ ...share, writable: false })));
  const { status, headers } = await call('OPTIONS', '/Mica/');
  assert.deepEqual([status, headers.dav], [200, '1']);
  assert.match(headers.allow, /PROPFIND/u);
});

test('密钥文件、.git、指向外面的链接和越界路径读不到，其他文件照常；只读的共享由网关拒绝写入', async t => {
  const { call, names, lock, site, notes } = await start(t);
  await writeFile(join(site, '.env'), 'secret');
  await mkdir(join(site, '.git'));
  await writeFile(join(site, '.git/config'), 'secret');
  await symlink(notes, join(site, 'outside'));
  await symlink(join(notes, '第一 页.txt'), join(site, 'outside.txt'));
  await symlink('README.md', join(site, 'inside.md'));
  const listed = await names('/Mica/Site/');
  for (const name of ['.env', '.git/', 'outside', 'outside.txt', 'inside.md'])
    assert.ok(listed.includes(`/Mica/Site/${name}`), name);
  assert.equal((await call('GET', 'inside.md')).text, '0123456789');
  for (const path of ['.env', '.git/config', 'outside.txt', `outside/${encodeURIComponent('第一 页.txt')}`]) {
    const { status, text } = await call('GET', path);
    assert.deepEqual([status, text], [403, ''], path);
  }
  assert.equal((await call('PROPFIND', '.git/', { headers: { depth: '1' } })).status, 403);
  for (const path of [
    '/Mica/../etc/passwd',
    '/Mica/Site/%2e%2e/%2e%2e/etc/passwd',
    '/Mica/Site/..%2f..%2fetc',
    '/Mica/Site/%00',
    '/Mica/Site/%ff'
  ])
    assert.ok([400, 404, 502].includes((await call('GET', path)).status), path);

  for (const [method, path] of [
    ['PUT', '.env'],
    ['PUT', '.npmrc'],
    ['MKCOL', '.ssh'],
    ['DELETE', '.env'],
    ['DELETE', '.git'],
    ['LOCK', '.env']
  ])
    assert.equal(
      (await call(method, path, { body: method === 'LOCK' ? lockBody : undefined })).status,
      403,
      `${method} ${path}`
    );

  const readOnly = `/Mica/${encodeURIComponent('笔记 & 图')}`;
  const page = `${readOnly}/${encodeURIComponent('第一 页.txt')}`;
  const destination = { destination: `${readOnly}/new.txt` };
  for (const [method, path, headers] of [
    ['PUT', page, { 'if-match': (await call('GET', page)).headers.etag }],
    ['PUT', `${readOnly}/new.txt`],
    ['PUT', `${readOnly}/.DS_Store`],
    ['MKCOL', `${readOnly}/new`],
    ['DELETE', page],
    ['MOVE', page, destination],
    ['COPY', page, destination],
    ['PROPPATCH', page],
    ['PUT', '/Mica/new.txt'],
    ['MKCOL', '/Mica/New'],
    ['DELETE', '/Mica/Site'],
    ['DELETE', '/Mica/'],
    ['MOVE', '/Mica/Site', { destination: '/Mica/Other' }]
  ])
    assert.ok([403, 404].includes((await call(method, path, { headers })).status), `${method} ${path}`);
  assert.equal((await lock(page)).status, 403);
  assert.deepEqual(await readdir(notes), ['第一 页.txt']);
  assert.equal(await readFile(join(site, '.env'), 'utf8'), 'secret');
});

test('凭据文件按磁盘认名字的规则核对，WebDAV 也一样', async t => {
  const { call, names, site } = await start(t);
  const odd = 'credential\u017f.json';
  await writeFile(join(site, odd), 'secret');
  await writeFile(join(site, 'credentials.json'), 'secret');
  const refused = async (method, path, options) =>
    assert.equal((await call(method, path, options)).status, 403, `${method} ${path}`);
  for (const path of [encodeURIComponent(odd), 'credentials.json']) {
    for (const method of ['GET', 'PUT', 'DELETE']) await refused(method, path);
    await refused('LOCK', path, { body: lockBody });
  }
  const fresh = encodeURIComponent('.\u017f\u017fh');
  for (const method of ['PUT', 'MKCOL']) await refused(method, fresh);
  await refused('LOCK', fresh, { body: lockBody });
  for (const path of [fresh, encodeURIComponent(odd), 'credentials.json'])
    for (const method of ['MOVE', 'COPY']) {
      const { status } = await call(method, 'README.md', { headers: { destination: `/Mica/Site/${path}` } });
      assert.ok([403, 412, 428].includes(status), `${method} ${path} ${status}`);
    }
  assert.ok((await names('/Mica/Site/')).some(name => name.includes('credential')));
  assert.equal(await readFile(join(site, odd), 'utf8'), 'secret');
  assert.ok((await readdir(site)).includes('README.md'));
});

test('里层只读的共享经外层也不能上锁、保存、新建、改名、复制或删除，里层可读写的照常', async t => {
  const { call, lock, disk, site, shares, folders, gateway } = await start(t);
  for (const path of ['fixed/open', 'box/inner']) await mkdir(join(site, path), { recursive: true });
  for (const path of ['fixed/a.txt', 'fixed/open/b.txt', 'box/inner/c.txt']) await writeFile(join(site, path), path);
  await symlink('fixed/a.txt', join(site, 'link.txt'));
  const inner = async (path, writable) => ({ ...(await inspectFolder(join(site, path))), writable });
  folders.set([
    ...shares,
    await inner('fixed', false),
    await inner('box/inner', false),
    await inner('fixed/open', true)
  ]);
  const to = (path, more) => ({ headers: { destination: url(gateway, path), ...more } });
  const tag = (await call('GET', 'fixed/a.txt')).headers.etag;
  for (const path of ['fixed/a.txt', 'link.txt', 'box/inner/c.txt', 'fixed/new.txt'])
    assert.equal((await lock(path)).status, 403, path);
  for (const [method, path, options] of [
    ['PUT', 'fixed/a.txt', { headers: { 'if-match': tag }, body: 'x' }],
    ['PUT', 'link.txt', { headers: { 'if-match': tag }, body: 'x' }],
    ['PUT', 'fixed/new.txt', { body: 'x' }],
    ['MKCOL', 'fixed/new'],
    ['DELETE', 'fixed/a.txt'],
    ['DELETE', 'fixed'],
    ['DELETE', 'fixed/open'],
    ['DELETE', 'box'],
    ['MOVE', 'fixed/a.txt', to('a.txt')],
    ['MOVE', 'fixed', to('other')],
    ['MOVE', 'box', to('other')],
    ['MOVE', 'README.md', to('fixed/README.md')],
    ['MOVE', 'README.md', to('fixed/a.txt')],
    ['COPY', 'README.md', to('fixed/README.md')],
    ['COPY', 'fixed/a.txt', to('a.txt')],
    ['COPY', 'fixed', to('other')],
    ['COPY', 'fixed', to('other', { depth: '0' })]
  ])
    assert.equal((await call(method, path, options)).status, 403, `${method} ${path}`);
  assert.deepEqual((await readdir(site)).sort(), ['README.md', 'box', 'fixed', 'link.txt', 'src']);
  assert.deepEqual((await readdir(join(site, 'fixed'))).sort(), ['a.txt', 'open']);
  assert.deepEqual([await disk('fixed/a.txt'), await disk('box/inner/c.txt')], ['fixed/a.txt', 'box/inner/c.txt']);

  const held = await lock('fixed/open/b.txt');
  assert.equal((await call('PUT', 'fixed/open/b.txt', { headers: held.condition, body: 'saved' })).status, 204);
  assert.equal(await disk('fixed/open/b.txt'), 'saved');
  assert.equal((await call('PUT', 'box/new.txt', { body: 'beside' })).status, 201);
  assert.equal((await call('MOVE', 'link.txt', to('box/link.txt'))).status, 201);
});

test('像访达那样新建、上锁、保存和解锁；权限位和另一处硬链接不受影响', async t => {
  const { call, lock, disk, site } = await start(t);
  assert.equal((await call('PUT', 'new.txt', { body: '' })).status, 201);
  const held = await lock('new.txt');
  assert.equal(held.status, 200);
  /* 访达边读边传，不写总长。 */
  const chunked = { ...held.condition, 'transfer-encoding': 'chunked', 'x-expected-entity-length': '5' };
  assert.equal((await call('PUT', 'new.txt', { headers: chunked, body: 'hello' })).status, 204);
  assert.equal((await call('PUT', 'new.txt', { headers: held.condition, body: 'again' })).status, 204);
  assert.equal(await disk('new.txt'), 'again');
  const discovery = await call('PROPFIND', 'new.txt', { headers: { depth: '0' } });
  assert.ok(discovery.text.includes(held.token.slice(1, -1)));
  assert.equal((await call('UNLOCK', 'new.txt', { headers: { 'lock-token': '<opaquelocktoken:other>' } })).status, 409);
  assert.equal((await call('UNLOCK', 'new.txt', { headers: { 'lock-token': held.token } })).status, 204);
  assert.equal((await call('PUT', 'new.txt', { headers: held.condition, body: 'late' })).status, 412, '锁已经没了');

  await chmod(join(site, 'README.md'), 0o755);
  await link(join(site, 'README.md'), join(site, 'linked.md'));
  const script = await lock('README.md');
  assert.equal((await call('PUT', 'README.md', { headers: script.condition, body: 'saved' })).status, 204);
  assert.equal((await stat(join(site, 'README.md'))).mode & 0o777, 0o755);
  assert.deepEqual([await disk('README.md'), await disk('linked.md')], ['saved', '0123456789']);

  /* 上锁时文件还不存在：先建一个空的。 */
  const early = await lock('early.txt');
  assert.equal(early.status, 201);
  assert.equal(await disk('early.txt'), '');
  assert.equal((await call('PUT', 'early.txt', { headers: early.condition, body: 'x' })).status, 204);
  assert.equal((await call('PUT', 'none/new.txt', { body: 'x' })).status, 409);
  assert.equal((await call('MKCOL', 'none/new')).status, 409);
  assert.equal((await call('MKCOL', 'made')).status, 201);
  assert.equal((await call('MKCOL', 'made')).status, 405);
  assert.equal((await call('MKCOL', 'other', { body: '<x/>' })).status, 400);
  const properties =
    '<D:propertyupdate xmlns:D="DAV:"><D:set><D:prop><D:getlastmodified>x</D:getlastmodified></D:prop></D:set></D:propertyupdate>';
  const patched = await call('PROPPATCH', 'new.txt', { body: properties });
  assert.equal(patched.status, 207);
  assert.match(patched.text, /403 Forbidden/u);
});

test('覆盖要有依据：没有锁和版本不行，别的客户端锁着不行；锁到时自动失效，不挡本人', async t => {
  const { call, lock, disk, site } = await start(t);
  assert.equal((await call('PUT', 'README.md', { body: 'blind' })).status, 428);
  assert.equal((await call('PUT', 'README.md', { headers: { 'if-match': '"old"' }, body: 'blind' })).status, 412);
  assert.equal(await disk('README.md'), '0123456789');
  const { etag } = (await call('GET', 'README.md')).headers;
  assert.equal((await call('PUT', 'README.md', { headers: { 'if-match': etag }, body: 'known' })).status, 204);

  const mine = await lock('README.md');
  assert.equal((await lock('README.md')).status, 423);
  const other = { if: '(<opaquelocktoken:00000000-0000-4000-8000-000000000000>)' };
  for (const headers of [{}, other]) {
    assert.equal((await call('PUT', 'README.md', { headers, body: 'no' })).status, 423);
    assert.equal((await call('DELETE', 'README.md', { headers })).status, 423);
    assert.equal(
      (await call('MOVE', 'README.md', { headers: { ...headers, destination: '/Mica/Site/b.md' } })).status,
      423
    );
  }
  assert.equal((await call('LOCK', 'README.md', { headers: mine.condition })).status, 200, '续期');
  assert.equal((await call('LOCK', 'src', { body: lockBody })).status, 403);
  assert.equal((await call('LOCK', 'new.txt', { body: lockBody.replace('exclusive', 'shared') })).status, 400);
  /* 锁不挡本人在那台电脑上编辑；之后挂载端的保存不能盖掉它。 */
  await writeFile(join(site, 'README.md'), 'owner');
  assert.equal((await call('PUT', 'README.md', { headers: mine.condition, body: 'mount' })).status, 412);
  assert.equal(await disk('README.md'), 'owner');

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 601_000 });
  assert.equal((await call('PUT', 'README.md', { headers: mine.condition, body: 'late' })).status, 412);
  t.mock.timers.reset();
  assert.equal(await disk('README.md'), 'owner');
});

test('打开着的文件在别处改过：上锁、改名覆盖和删除都拒绝，读到新的以后才行', async t => {
  const { call, lock, disk, site } = await start(t);
  const save = async (temporary, body) => {
    assert.equal((await call('PUT', temporary, { body })).status, 201);
    return call('MOVE', temporary, { headers: { destination: '/Mica/Site/README.md', overwrite: 'T' } });
  };
  assert.equal((await save('a.tmp', 'blind')).status, 428, '没读过就不能替换');
  await call('GET', 'README.md');
  await chmod(join(site, 'README.md'), 0o755);
  await writeFile(join(site, 'README.md'), 'owner');
  assert.equal((await lock('README.md')).status, 412);
  assert.equal((await save('b.tmp', 'stale')).status, 412);
  assert.equal((await call('DELETE', 'README.md')).status, 412);
  /* 先挪开旧的、放上新的、再删旧的：先改的内容也留得下来。 */
  assert.equal((await call('MOVE', 'README.md', { headers: { destination: '/Mica/Site/old.md' } })).status, 201);
  assert.equal((await call('DELETE', 'old.md')).status, 412);
  assert.equal(await disk('old.md'), 'owner');
  assert.equal((await call('MOVE', 'old.md', { headers: { destination: '/Mica/Site/README.md' } })).status, 201);

  assert.equal((await call('GET', 'README.md')).text, 'owner');
  const refused = await call('MOVE', 'b.tmp', { headers: { destination: '/Mica/Site/README.md', overwrite: 'F' } });
  assert.equal(refused.status, 412);
  assert.equal((await save('c.tmp', 'fresh')).status, 204);
  assert.equal(await disk('README.md'), 'fresh');
  assert.equal((await stat(join(site, 'README.md'))).mode & 0o777, 0o755);
  assert.equal((await save('d.tmp', 'next')).status, 204, '自己刚写的不算过时');
  assert.equal((await lock('README.md')).status, 200);
  assert.deepEqual((await readdir(site)).sort(), ['README.md', 'a.tmp', 'b.tmp', 'src']);
});

test('改名、移动、复制和删除；不跨共享，不替换文件夹', async t => {
  const { call, disk, site, gateway } = await start(t);
  const to = (path, more) => ({ headers: { destination: url(gateway, path), ...more } });
  await writeFile(join(site, 'src/a.txt'), 'a');
  await call('GET', 'src/a.txt');
  assert.equal((await call('MOVE', 'src', to('lib'))).status, 201);
  assert.equal((await call('MOVE', 'lib/a.txt', to('lib/A.txt'))).status, 201, '只改大小写');
  assert.ok((await readdir(join(site, 'lib'))).includes('A.txt'));
  assert.equal((await call('COPY', 'lib', to('copy'))).status, 201);
  assert.equal(await disk('copy/A.txt'), 'a');
  assert.equal((await call('COPY', 'lib', to('empty', { depth: '0' }))).status, 201);
  assert.deepEqual(await readdir(join(site, 'empty')), []);
  assert.equal((await call('COPY', 'lib', to('copy'))).status, 412);
  assert.ok([412, 428].includes((await call('MOVE', 'README.md', to('copy'))).status));
  assert.equal((await call('MOVE', 'README.md', to('none/README.md'))).status, 409);
  assert.equal((await call('MOVE', 'README.md', to('.env'))).status, 403);
  assert.equal((await call('MOVE', 'gone.txt', to('b.txt'))).status, 404);
  assert.equal((await call('MOVE', 'README.md')).status, 400);
  for (const destination of ['http://elsewhere.example/Mica/Site/b.md', `${gateway.url}/files/v1/b.md`])
    assert.equal((await call('MOVE', 'README.md', { headers: { destination } })).status, 502);
  assert.equal((await call('MOVE', 'README.md', { headers: { destination: `${gateway.url}/Mica/` } })).status, 403);
  assert.equal((await call('DELETE', 'copy')).status, 204);
  assert.equal((await call('DELETE', 'copy')).status, 404);
  assert.deepEqual((await readdir(site)).sort(), ['README.md', 'empty', 'lib']);
});

test('访达的附属文件收下但不写进共享文件夹；磁盘上原有的不给看也不给改', async t => {
  const { call, names, lock, disk, site } = await start(t);
  await writeFile(join(site, '.DS_Store'), 'owner');
  assert.equal((await call('GET', '.DS_Store')).status, 404);
  assert.equal((await call('PUT', '.DS_Store', { body: 'finder' })).status, 201);
  assert.equal((await call('GET', '.DS_Store')).text, 'finder');
  assert.equal((await call('PUT', 'src/._a.txt', { body: '' })).status, 201);
  const held = await lock('src/._a.txt');
  assert.equal(held.status, 200);
  assert.equal((await call('PUT', 'src/._a.txt', { headers: held.condition, body: 'extra' })).status, 204);
  assert.equal((await call('UNLOCK', 'src/._a.txt', { headers: { 'lock-token': held.token } })).status, 204);
  const move = { headers: { destination: '/Mica/Site/src/._b.txt' } };
  assert.equal((await call('MOVE', 'src/._a.txt', move)).status, 201);
  assert.equal((await call('GET', 'src/._b.txt')).text, 'extra');
  assert.equal((await call('MOVE', 'src/._b.txt', { headers: { destination: '/Mica/Site/b.txt' } })).status, 403);
  assert.equal((await call('PUT', 'none/._a.txt', { body: '' })).status, 409);
  assert.equal((await call('MKCOL', '._folder')).status, 403);
  assert.deepEqual(await names('/Mica/Site/._none', '0').catch(() => 'missing'), 'missing');
  assert.deepEqual(await names('/Mica/Site/'), ['/Mica/Site/', '/Mica/Site/README.md', '/Mica/Site/src/']);
  assert.equal((await call('DELETE', 'src/._b.txt')).status, 204);
  assert.equal((await call('GET', 'src/._b.txt')).status, 404);
  assert.equal(await disk('.DS_Store'), 'owner');
  assert.deepEqual((await readdir(site, { recursive: true })).sort(), ['.DS_Store', 'README.md', 'src']);
});

test('保存途中断开、关闭或网关停止：原文件完整，不留半个文件', async t => {
  const { call, open, lock, disk, site, folders, shares, gateway } = await start(t);
  const upload = async () => {
    const { condition } = await lock('README.md');
    const { req, reply } = open('PUT', 'README.md', { ...condition, 'transfer-encoding': 'chunked' });
    reply.catch(() => undefined);
    req.on('error', () => undefined);
    req.write('half');
    await delay(30);
    assert.ok((await readdir(site)).some(name => name.startsWith('.aiao-part-')));
    return { req, reply };
  };
  const settled = async () => {
    for (let index = 0; index < 100 && (await readdir(site)).length > 2; index++) await delay(10);
    assert.deepEqual((await readdir(site)).sort(), ['README.md', 'src']);
    assert.equal(await disk('README.md'), '0123456789');
  };
  (await upload()).req.destroy();
  await settled();
  const short = { ...(await relock(call, lock)), 'x-expected-entity-length': '10' };
  assert.equal((await call('PUT', 'README.md', { headers: short, body: 'short' })).status, 499);
  await settled();
  folders.dav.setPassword('next');
  folders.dav.setPassword(password);
  await upload();
  folders.dav.setPassword(undefined);
  await settled();
  folders.dav.setPassword(password);
  await upload();
  folders.set(shares.map(share => ({ ...share, writable: false })));
  await settled();
  folders.set(shares);
  folders.dav.setPassword('next');
  folders.dav.setPassword(password);
  await upload();
  await gateway.close();
  await settled();
});

/** 上一次的锁还在：先解开再锁一次。 */
async function relock(call, lock) {
  const { text } = await call('PROPFIND', 'README.md', { headers: { depth: '0' } });
  const token = /opaquelocktoken:[\w-]+/u.exec(text)?.[0];
  if (token) await call('UNLOCK', 'README.md', { headers: { 'lock-token': `<${token}>` } });
  return (await lock('README.md')).condition;
}

test('5,000 个条目一次列完，不截断', { timeout: 30_000 }, async t => {
  const { names, site } = await start(t);
  const many = join(site, 'many');
  await mkdir(many);
  const files = Array.from({ length: 5000 }, (_, index) => `${String(index).padStart(5, '0')}.txt`);
  for (let at = 0; at < files.length; at += 500)
    await Promise.all(files.slice(at, at + 500).map(name => writeFile(join(many, name), '')));
  const started = performance.now();
  const listed = await names('/Mica/Site/many/');
  t.diagnostic(`${Math.round(performance.now() - started)} ms`);
  assert.equal(listed.length, 5001);
});
