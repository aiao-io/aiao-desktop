import { LOCKED_NAMES } from './shared-names.mjs';

/** 系统自带和本机安装的工具，只能读。个人文件夹、外接磁盘和别的程序的临时文件都不在里面。 */
const TOOLS = [
  '/System',
  '/usr',
  '/bin',
  '/sbin',
  '/Library',
  '/opt',
  '/Applications',
  '/private/etc',
  '/private/var/db',
  '/private/var/select',
  '/nix',
  '/dev'
];
/** Homebrew 装的数据库把数据放在这里，那是本人的数据，不是工具。 */
const TOOL_DATA = ['/opt/homebrew/var', '/usr/local/var'];

/**
 * 命令要用到的系统服务：查用户名、域名、证书和网络设置。启动应用、发 Apple 事件、剪贴板、钥匙串、
 * 截屏和 `launchctl` 的服务都不在里面：它们能让沙盒外面的程序代为执行。
 */
const SERVICES = [
  'com.apple.SystemConfiguration.configd',
  'com.apple.SystemConfiguration.DNSConfiguration',
  'com.apple.system.logger',
  'com.apple.system.notification_center',
  'com.apple.system.opendirectoryd.libinfo',
  'com.apple.system.opendirectoryd.membership',
  'com.apple.TrustEvaluationAgent',
  'com.apple.trustd',
  'com.apple.trustd.agent'
];

const quote = text => JSON.stringify(text);
const literalPattern = text => text.replace(/[^A-Za-z0-9]/gu, '[$&]');
/** 磁盘通常不分大小写，`.GIT` 也会被当成 `.git`。磁盘还认作同一个字母的写法，沙盒自己会先换成普通字母。 */
const anyCase = pattern => pattern.replace(/[a-z]/gu, letter => `[${letter}${letter.toUpperCase()}]`);
const regex = pattern => `(regex #"${anyCase(pattern)}")`;

/** 与 `shared-names.mjs` 同一份规则，换成沙盒认得的写法。`*.key` 分不清是文稿还是私钥，一律不给读。 */
const CREDENTIALS = [
  ...LOCKED_NAMES.filter(name => name !== '.git').map(name => regex(`/${literalPattern(name)}(/|$)`)),
  regex('/id_(rsa|dsa|ecdsa|ed25519)(_sk)?$'),
  regex('/client_secret[^/]*[.]json$'),
  `(require-all ${regex('[.](pem|p12|pfx|kdbx|jks|keystore|ppk|key)$')} (require-not ${regex('/cacert[.]pem$')}))`,
  `(require-all ${regex('/[.]env([.][^/]+)?$')} (require-not ${regex('/[.]env[.](example|sample|template|dist)$')}))`
];
const all = (...filters) => `(require-all ${filters.join(' ')})`;
const any = (...filters) => `(require-any ${filters.join(' ')})`;
const not = filter => `(require-not ${filter})`;
const directory = filter => all('(vnode-type DIRECTORY)', filter);

/**
 * 写进这些地方的命令会在本人下次用 Git 时、在沙盒外面执行。临时主目录也一样：共享文件夹里的链接能把本人带过去。
 * 子模块和工作树在 `.git` 里各有一份，`名称.git` 是裸仓库。
 *
 * Git 把有 `HEAD`、`objects` 和 `refs` 的文件夹都当作仓库，所以 `HEAD` 只能在仓库、子模块和工作树自己的位置，
 * 引用和日志里本来就有 `HEAD`，不能再补上另外几样。
 */
const GIT_FILES = [
  regex('/[.]git$'),
  regex('[.]git/((modules|worktrees)/.+/)?(hooks|config|config[.]worktree|commondir|info/attributes)(/|$)'),
  all(regex('/head$'), not(regex('/[.]git/((modules/.+|worktrees/[^/]+)/)?(logs/)?head$'))),
  regex('[.]git/(.+/)?(objects|refs|rebase-merge|rebase-apply|sequencer)/(.+/)?head$'),
  regex('[.]git/(.+/)?(logs|refs/remotes/.+)/(objects|commondir)(/|$)')
];
/** Git 在子模块和工作树里自己要建和删的文件夹，里面不会有 `HEAD`。路径里有两层 `.git` 的是搬进来的，不算。 */
const GIT_WORKING = all(
  regex(
    '/[.]git/(modules|worktrees)/.+/(objects/([^/][^/]|pack|info|tmp_objdir[^/]*)|(logs/)?refs/(heads|tags|remotes|bisect|worktree|rewritten)|rebase-merge|rebase-apply|sequencer)(/|$)'
  ),
  not(regex('[.]git/(.*/)?[^/]*[.]git(/|$)'))
);
/** 搬动整个文件夹时，沙盒只看它自己的名字，看不到里面有什么：这些位置不能有文件夹搬进来。 */
const GIT_ENTRANCES = [
  directory(regex('[.]git/logs$')),
  directory(all(regex('[.]git/(modules|worktrees)(/.+)?$'), not(GIT_WORKING)))
];
/** 这些文件夹里有 `HEAD`，搬到别处就成了设置可以随便改的仓库。 */
const GIT_FIXED = [
  ...GIT_ENTRANCES,
  directory(regex('[.]git$')),
  directory(regex('[.]git/(.+/)?logs$')),
  directory(regex('[.]git/(.+/)?refs(/remotes(/.+)?)?$'))
];

/** 一个路径的所有上级，只放行查看它们自己的属性，不能列出里面有什么。 */
function ancestors(path) {
  const parts = path.split('/').slice(1, -1);
  return ['/', ...parts.map((_, index) => `/${parts.slice(0, index + 1).join('/')}`)];
}

/**
 * 「只限共享的文件夹」用的 macOS 沙盒（D-40）：默认全部拒绝，只放行系统工具、临时主目录和共享的文件夹。
 * 路径都走参数，不拼进规则，文件夹叫什么名字都不会改变规则的意思。返回 `sandbox-exec` 的参数，
 * 其中 `TTY` 和 `MARK` 由终端程序补上：伪终端的路径，以及用来认出沙盒里每个进程的标记。
 *
 * 移动整个文件夹时，沙盒只看最上面一层的名字。`home` 要在单独的卷上，共享文件夹里的内容才不能整个搬进搬出。
 *
 * `unusable` 的文件夹现在不在原处或没有授权：不放行，但原来的位置仍然不能写。只改大小写也会对不上，
 * 漏掉它，里层只读的就只剩外层的可读写。
 */
export function sandboxArguments(home, folders) {
  /* 后面的规则盖过前面的：里层文件夹的权限以它自己的为准。 */
  const ordered = [...folders].sort((left, right) => left.path.length - right.path.length);
  const parameters = [['HOME', home], ...ordered.map(({ path }, index) => [`F${index}`, path])];
  const parents = [...new Set([home, ...ordered.map(({ path }) => path)].flatMap(ancestors))];
  parameters.push(...parents.map((path, index) => [`P${index}`, path]));
  const subpath = name => `(subpath (param ${quote(name)}))`;
  /* 上级改了名，里层文件夹就换了位置，只剩外层的规则管它。 */
  const fixed = [...ordered.map((_, index) => `F${index}`), ...parents.map((_, index) => `P${index}`)];
  const shared = any(...ordered.map((_, index) => subpath(`F${index}`)));
  const reachable = any(subpath('HOME'), ...ordered.map((_, index) => subpath(`F${index}`)));
  const rules = [
    '(version 1)',
    '(deny default)',
    '(allow process-exec process-fork sysctl-read)',
    '(allow process-info* signal (target same-sandbox))',
    `(allow mach-lookup ${SERVICES.map(name => `(global-name ${quote(name)})`).join(' ')})`,
    '(allow mach-lookup (global-name (param "MARK")))',
    '(allow ipc-posix-sem)',
    '(allow network-outbound (remote ip) (literal "/private/var/run/mDNSResponder"))',
    '(allow network-bind network-inbound (local ip))',
    `(allow file-read-metadata ${parents.map((_, index) => `(literal (param "P${index}"))`).join(' ')}`,
    '  (literal "/etc") (literal "/tmp") (literal "/var") (literal "/private/var/run/resolv.conf"))',
    `(allow file-read* (literal "/") ${TOOLS.map(path => `(subpath ${quote(path)})`).join(' ')})`,
    `(deny file-read* ${TOOL_DATA.map(path => `(subpath ${quote(path)})`).join(' ')} (regex #"^/dev/ttys"))`,
    '(allow file-write-data file-ioctl (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper"))',
    '(allow file-read* file-write-data file-ioctl (literal "/dev/tty") (literal (param "TTY")))',
    `(allow file-read* file-write* ${subpath('HOME')})`,
    `(allow network-outbound network-bind ${subpath('HOME')})`,
    ...ordered.flatMap(({ writable, unusable }, index) => [
      ...(unusable ? [] : [`(allow file-read* ${subpath(`F${index}`)})`]),
      `(${writable && !unusable ? 'allow' : 'deny'} file-write* ${subpath(`F${index}`)})`
    ]),
    /* 系统工具里也有仓库，所以不只管共享的文件夹。命令会改为逐个文件复制。 */
    '(deny file-clone (vnode-type DIRECTORY))',
    `(deny file-write* ${all(reachable, any(...GIT_FILES))})`,
    `(deny file-write-create ${all(reachable, any(...GIT_ENTRANCES))})`,
    `(deny file-write-unlink ${all(reachable, any(...GIT_FIXED))})`,
    ...(ordered.length ?
      [
        `(deny file-write-unlink ${fixed.map(name => `(literal (param "${name}"))`).join(' ')})`,
        `(deny file-read-data file-write* ${all(shared, any(...CREDENTIALS))})`
      ]
    : [])
  ];
  return [
    ...parameters.flatMap(([name, value]) => ['-D', `${name}=${value}`]),
    '-D',
    'TTY=',
    '-D',
    'MARK=',
    '-p',
    rules.join('\n')
  ];
}
