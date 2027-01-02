import dns from 'node:dns';

/** 测试进程里的 `*.ts.net` 和 `*.example.com` 都指向本机，`missing` 开头的找不到；不向外面查询。 */
const real = dns.lookup;
dns.lookup = (name, options, done) => {
  if (!/\.(?:ts\.net|example\.com)$/u.test(name)) return real(name, options, done);
  if (name.startsWith('missing'))
    return void process.nextTick(done, Object.assign(new Error('not found'), { code: 'ENOTFOUND' }));
  const [address, family] = ['127.0.0.1', 4];
  process.nextTick(() => (options.all ? done(null, [{ address, family }]) : done(null, address, family)));
};
