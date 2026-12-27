import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest();

function credential(now, lifetime) {
  const value = randomBytes(32).toString('base64url');
  return { value, record: { digest: digest(value), expires: now + lifetime } };
}

function matches(record, candidate, now) {
  return (
    record !== null &&
    now < record.expires &&
    typeof candidate === 'string' &&
    candidate.length >= 8 &&
    candidate.length <= 64 &&
    timingSafeEqual(record.digest, digest(candidate))
  );
}

/**
 * 固定码是局域网端点唯一的认证屏障，且失败限速只有每分钟 8 次：
 * 至少 16 位且不少于 8 个不同字符，挡住常见口令与重复字符。
 */
const strongFixedCode = code =>
  typeof code === 'string' && /^[A-Za-z0-9_-]{16,64}$/u.test(code) && new Set(code).size >= 8;

/** 本机单用户配对；配对码只由本机操作者签发，不经网络提供。 */
function webOrigin(value) {
  const url = typeof value === 'string' && URL.parse(value);
  return !!url && (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value;
}

export function createPairing(origin, now = Date.now, fixedCode) {
  if (origin !== null && !webOrigin(origin)) throw new Error('Expected an exact HTTP origin');
  if (origin === null && fixedCode !== undefined) throw new Error('An unrestricted origin requires a one-time code');
  if (fixedCode !== undefined && !strongFixedCode(fixedCode))
    throw new Error(
      'The fixed pairing code must use 16–64 letters, digits, underscores or hyphens with at least 8 distinct characters'
    );
  const fixed = fixedCode === undefined ? null : { digest: digest(fixedCode), expires: Infinity };
  let tries = 0;
  let windowEnd = 0;
  let pending = null;
  let session = null;
  let revoked = new AbortController();
  const allows = source => (origin === null ? webOrigin(source) : source === origin);
  const pairedOrigin = () => (session && now() < session.expires ? session.source : null);
  return {
    allows,
    pairedOrigin,
    status() {
      const time = now();
      return {
        paired: session !== null && time < session.expires,
        expiresAt: pending && time < pending.expires && !fixed ? pending.expires : null
      };
    },
    issue() {
      if (fixed) {
        pending = fixed;
        tries = 0;
        windowEnd = 0;
        return fixedCode;
      }
      const code = credential(now(), 60_000);
      pending = code.record;
      return code.value;
    },
    exchange(source, candidate) {
      if (!allows(source) || !pending) return null;
      const time = now();
      if (fixed && time >= windowEnd) {
        windowEnd = time + 60_000;
        tries = 0;
      }
      if (fixed && tries >= 8) return null;
      if (!matches(pending, candidate, time)) {
        if (fixed) tries++;
        return null;
      }
      if (!fixed) pending = null;
      const token = credential(time, 3_600_000);
      revoked.abort();
      revoked = new AbortController();
      session = { ...token.record, source };
      return token.value;
    },
    accepts(source, token) {
      return source === session?.source && matches(session, token, now());
    },
    lease(source, token) {
      if (source !== session?.source || !matches(session, token, now())) return null;
      return AbortSignal.any([revoked.signal, AbortSignal.timeout(Math.max(0, session.expires - now()))]);
    },
    revoke() {
      revoked.abort();
      pending = null;
      session = null;
    }
  };
}
