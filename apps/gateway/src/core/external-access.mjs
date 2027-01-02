import { randomBytes } from 'node:crypto';

/** 转发程序自己加上的标记，对方去不掉；带着它的请求来自外面，不管主机名写的是什么（D-41）。 */
const FORWARDED = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'cf-connecting-ip'];
const PROBE = '/external-check/';
const PROBE_MS = 30_000;

/** 谁发来的：最后一项是离 Mica 最近的转发程序写的，前面的可以由对方自己填。 */
const visitor = req =>
  String(req.headers['x-forwarded-for'] ?? '')
    .split(',')
    .at(-1)
    .trim();

/**
 * 外网访问（ADESK-US-230）：本人的 Tailscale 把请求转到本机端口，所以不能按来自本机回环就当成本机。
 * 只认本人填写的那一个主机名，没有开启时一概不认。
 */
export function externalAccess() {
  let host = null;
  let limit;
  const probes = new Map();

  /** `local` 是监听的主机名；返回请求从哪里来，不该接受的返回空。 */
  function reach(req, local) {
    const forwarded = FORWARDED.some(name => req.headers[name] !== undefined);
    if (!forwarded && req.headers.host === local) return { external: false };
    /* Funnel 是对整个互联网开放的，本人同意的只是自己的 Tailscale 网络。 */
    if (req.headers['tailscale-funnel-request'] !== undefined) return null;
    return host !== null && req.headers.host === host ? { external: true, visitor: visitor(req) } : null;
  }

  return {
    reach,
    /** 这条路一次最多能传多少字节，不知道或没有上限时为空。 */
    uploadLimit: () => limit,
    /** 换成另一个地址，或用 `null` 关闭；返回有没有变。 */
    set(address, uploadLimit) {
      const next = address === null ? null : new URL(address).host;
      limit = uploadLimit;
      const changed = next !== host;
      host = next;
      return changed;
    },
    /** 登记一次检查：从外网地址取 `path`，取回来的 `answer` 对得上，才是到了这一个 Mica。 */
    probe() {
      const [id, answer] = [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')];
      probes.set(id, answer);
      setTimeout(() => probes.delete(id), PROBE_MS).unref();
      return { path: PROBE + id, answer };
    },
    /** 检查的请求不看主机名和来源，好说明它们错在哪里；编号猜不到，只能用一次。不是检查时返回空。 */
    answer(req, local) {
      if (!req.url.startsWith(PROBE)) return null;
      const id = req.url.slice(PROBE.length);
      const answer = probes.get(id);
      probes.delete(id);
      return answer === undefined ? null : { answer, external: reach(req, local)?.external === true };
    }
  };
}

/**
 * 同时能连几个。外面的人不用配对就能先占住连接几秒，所以和本机分开算，每个访问者也有上限：
 * 占满了也不影响本机，以及别的访问者。返回占一个名额的函数，它返回归还名额的函数，满了返回空。
 */
export function connectionSlots(each, outside = each * 4) {
  const taken = new Map();
  let external = 0;
  return from => {
    const key = from.external ? `external ${from.visitor}` : 'local';
    const count = taken.get(key) ?? 0;
    if (count >= each || (from.external && external >= outside)) return null;
    taken.set(key, count + 1);
    if (from.external) external += 1;
    return () => {
      const left = taken.get(key) - 1;
      if (left) taken.set(key, left);
      else taken.delete(key);
      if (from.external) external -= 1;
    };
  };
}
