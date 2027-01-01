/**
 * 共享文件夹里哪些名字读不到内容（ADESK-US-223，D-37）：只挡真正放凭据的文件，列表里仍显示名字。
 * 不按字样过滤：`token.ts`、`password-form.tsx` 这类源码照常使用。
 */
export const LOCKED_NAMES = [
  '.git',
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.azure',
  '.gcloud',
  '.netrc',
  '_netrc',
  '.npmrc',
  '.pypirc',
  '.pgpass',
  '.htpasswd',
  '.git-credentials',
  'credentials',
  'credentials.json',
  'application_default_credentials.json'
];

/**
 * 磁盘当成同一个名字的，这里得到同一个结果；两个名字是不是同一个，都用它比较。
 * macOS 能用的几种磁盘规则不同，合在一起算：宁可多认，不能漏认。
 */
export const folded = name =>
  name
    .replace(/[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/gu, '')
    .replaceAll('\uf029', '.')
    .normalize('NFD')
    .toLowerCase()
    .toUpperCase()
    .normalize('NFD');

const LOCKED = new Set(LOCKED_NAMES.map(folded));
const LOCKED_PATTERN =
  /^\.env(?:\.(?!(?:example|sample|template|dist)$).+)?$|^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?$|^client_secret.*\.json$|\.(?:pem|p12|pfx|kdbx|jks|keystore|ppk)$/iu;

/** 写到一半的内容先放在这种名字里，任何列表和请求都看不到它。 */
export const TEMPORARY = '.aiao-part-';

/** 是不是这种临时名字。清理残件时另外核对完整的写法，只删自己留下的。 */
export const temporaryName = name => folded(name).startsWith(folded(TEMPORARY));

export const lockedName = name => LOCKED.has(folded(name)) || LOCKED_PATTERN.test(folded(name));

/** Keynote 文稿和私钥都叫 `*.key`，只看名字分不出来，要再看文件开头。 */
export const maybeKeyFile = name => /\.key$/iu.test(folded(name));

/** 路径里的一段能不能用：不能为空、不能跳出上级，也不能是写到一半的临时文件。 */
export const plainSegment = part =>
  !['', '.', '..'].includes(folded(part)) && !part.includes('\0') && !temporaryName(part);

const device = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu;
const control = /[\p{Cc}/\\]/u;

/** 新建和改名能用的名字。Windows 的设备名一律不建，免得同一份内容换台电脑就打不开。 */
export const newName = name =>
  typeof name === 'string' &&
  plainSegment(name) &&
  Buffer.byteLength(name) <= 255 &&
  !control.test(name) &&
  !device.test(name) &&
  !lockedName(name);
