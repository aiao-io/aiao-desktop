import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

const SESSION_MS = 3_600_000;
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
export const strongFixedCode = code =>
  typeof code === 'string' && /^[A-Za-z0-9_-]{16,64}$/u.test(code) && new Set(code).size >= 8;

/** 去掉了 0、1、O、I、L，照着屏幕手抄不会看混。 */
const LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/** 随机的固定码：16 个字符分四组，约 79 位随机量。 */
export function randomFixedCode() {
  for (;;) {
    const letters = Array.from({ length: 16 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
    const code = letters.match(/.{4}/gu).join('-');
    if (strongFixedCode(code)) return code;
  }
}

function webOrigin(value) {
  const url = typeof value === 'string' && URL.parse(value);
  return !!url && (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value;
}

/**
 * Mac 安装版的来源（D-43）。不用本人另外填写就能配对：浏览器里的网页拿不到这个来源，
 * 能伪造它的本机程序本来就能伪造任何来源，挡住它们的一直是配对码。
 */
export const INSTALLED_DESKTOP = 'tauri://localhost';

/** 桌面可能有的来源：精确的 HTTP(S) 来源，或 Mac 安装版。 */
export const desktopOrigin = value => value === INSTALLED_DESKTOP || webOrigin(value);

/** 一分钟里最多分开记这么多个访问者；再多就先忘掉最早的，不让外面的人占满内存。 */
const MAX_COUNTED = 1024;
const LOCAL = { external: false };
/** 记得最近这么多次被顶替的会话。 */
const MAX_REPLACED = 8;

/** 配对码没有换，只是这个地址不能用了；桌面按连不上处理，不说成配对码不对。 */
export const UNREACHABLE = 'unreachable';

const REASONS = ['replaced', 'revoked', 'expired'];

/** 租约为什么结束，只有这三种：另一次配对顶替、操作者撤销或换码、到期。 */
export const leaseLoss = lease => (REASONS.includes(lease.reason) ? lease.reason : 'revoked');

/**
 * 本机单用户配对；配对码只由本机操作者签发，不经网络提供。`origin` 是本人允许的网页桌面，空就是不限。
 * 没有固定码时，每次签发一个 60 秒内有效的一次性码，会话一小时后到期。
 * 有固定码时，它一直有效，只有 `replace` 才换掉；会话由持有凭据的桌面探测 `renew` 续期，一小时没有探测才到期。
 */
export function createPairing(origin, now = Date.now, fixedCode) {
  if (origin !== null && !webOrigin(origin)) throw new Error('Expected an exact HTTP origin');
  let fixed = null;
  let attempts = new Map();
  let windowEnd = 0;
  let pending = null;
  let session = null;
  let replaced = [];

  function adopt(code) {
    if (!strongFixedCode(code))
      throw new Error(
        'The fixed pairing code must use 16–64 letters, digits, underscores or hyphens with at least 8 distinct characters'
      );
    fixed = { code, digest: digest(code), expires: Infinity };
  }
  if (fixedCode !== undefined) adopt(fixedCode);

  function end(reason) {
    if (!session) return;
    clearTimeout(session.timer);
    if (reason === 'replaced') replaced = [session.digest, ...replaced].slice(0, MAX_REPLACED);
    session.lifetime.abort(reason);
    session = null;
  }

  /** 续期只推后到期时刻，不动计时器；计时器到点再看是不是真的到期了。 */
  function watch(current) {
    clearTimeout(current.timer);
    current.timer = setTimeout(
      () => {
        if (current !== session) return;
        if (now() < current.expires) watch(current);
        else end('expired');
      },
      Math.max(0, current.expires - now())
    );
    current.timer.unref();
  }

  const allows = source => (origin === null ? desktopOrigin(source) : [origin, INSTALLED_DESKTOP].includes(source));
  const pairedOrigin = () => (session && now() < session.expires ? session.source : null);
  /** 本机和外网的会话不通用：关闭外网访问时，才知道该断开哪一个。 */
  const accepts = (source, token, external = false) =>
    source === session?.source && external === session.external && matches(session, token, now());

  /**
   * 每个来源各算各的次数：不限来源时，别的网页乱试不能占掉真正桌面的次数。
   * 外网的来源可以随便写，所以按访问者算，也不占本机的次数。
   */
  const counted = (source, { external, visitor }) => (external ? `external ${visitor}` : `local ${source}`);
  function throttled(key, time) {
    if (time >= windowEnd) {
      windowEnd = time + 60_000;
      attempts = new Map();
    }
    return (attempts.get(key) ?? 0) >= 8;
  }
  function missed(key) {
    if (!attempts.has(key) && attempts.size >= MAX_COUNTED) attempts.delete(attempts.keys().next().value);
    attempts.set(key, (attempts.get(key) ?? 0) + 1);
  }

  return {
    allows,
    pairedOrigin,
    /** 现在的桌面是不是从外网连着。 */
    pairedExternally: () => pairedOrigin() !== null && session.external,
    accepts,
    /** 现在的码能不能重复使用；桌面据此决定要不要记住它。 */
    reusable: () => fixed !== null,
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
        attempts = new Map();
        return fixed.code;
      }
      const code = credential(now(), 60_000);
      pending = code.record;
      return code.value;
    },
    /** 换一个固定码：旧码和用旧码配对的会话立即失效。 */
    replace(code) {
      adopt(code);
      end('revoked');
      return this.issue();
    },
    exchange(source, candidate, from = LOCAL) {
      if (!allows(source) || !pending) return null;
      const time = now();
      const key = counted(source, from);
      if (fixed && throttled(key, time)) return null;
      if (!matches(pending, candidate, time)) {
        if (fixed) missed(key);
        return null;
      }
      if (!fixed) pending = null;
      const token = credential(time, SESSION_MS);
      end('replaced');
      session = { ...token.record, source, external: from.external, lifetime: new AbortController() };
      watch(session);
      return token.value;
    },
    /** 桌面探测会话：固定码配对的顺带续一小时，桌面开着就不会到期。 */
    renew(source, token, external) {
      if (!accepts(source, token, external)) return false;
      if (fixed) session.expires = now() + SESSION_MS;
      return true;
    },
    /** 电脑睡眠时计时器会停；每次交出租约都按现在的时刻重新计时。 */
    lease(source, token, external) {
      if (!accepts(source, token, external)) return null;
      watch(session);
      return session.lifetime.signal;
    },
    /** 这个凭据是不是被另一次配对顶替的：断着网的桌面回来时才知道，免得它用记住的码抢回去。 */
    wasReplaced: token => typeof token === 'string' && replaced.some(old => timingSafeEqual(old, digest(token))),
    revoke() {
      pending = null;
      end('revoked');
    },
    /** 关闭或更换外网地址：只断开从外网连着的桌面，配对码照旧。 */
    endExternal() {
      if (session?.external) end(UNREACHABLE);
    }
  };
}
