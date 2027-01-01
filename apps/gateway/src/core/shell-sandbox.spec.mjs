import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCKED_NAMES, lockedName, maybeKeyFile } from './shared-names.mjs';
import { sandboxArguments } from './shell-sandbox.mjs';

/** `-D 名称=值` 收成对照表，`-p` 后面的是规则。 */
function parse(args) {
  const parameters = {};
  let rules;
  for (let index = 0; index < args.length; index += 2) {
    const [flag, value] = [args[index], args[index + 1]];
    if (flag === '-p') rules = value.split('\n');
    else parameters[value.slice(0, value.indexOf('='))] = value.slice(value.indexOf('=') + 1);
  }
  return { parameters, rules };
}

/** 把规则读成嵌套的列表；`#"…"` 是一整条正则，`string-append` 的由 `pattern()` 拼。 */
function forms(text) {
  const stack = [[]];
  for (const [token, pattern] of text.matchAll(/#"([^"]*)"|"(?:[^"\\]|\\.)*"|[()]|[^\s()]+/gu)) {
    if (token === '(') stack.push([]);
    else if (token === ')') stack.at(-2).push(stack.pop());
    else stack.at(-1).push(pattern === undefined ? token.replaceAll('"', '') : new RegExp(pattern, 'u'));
  }
  return stack[0];
}

/** 照 macOS 的办法判断：写明这项操作的规则先于带 `*` 的，同一类里后面的盖过前面的。磁盘不分大小写，路径参数也不分。 */
function sandbox(args) {
  const { parameters, rules } = parse(args);
  const read = forms(rules.join('\n'));
  const defined = new Map(read.filter(([kind]) => kind === 'define').map(([, name, text]) => [name, text]));
  const pattern = item => {
    if (item instanceof RegExp) return item;
    const parts = Array.isArray(item) ? item.slice(1) : [item];
    return new RegExp(parts.map(part => defined.get(part) ?? part).join(''), 'u');
  };
  const value = item => (Array.isArray(item) ? parameters[item[1]] : item).toLowerCase();
  const tests = {
    literal: ([path], target) => target.path.toLowerCase() === value(path),
    subpath: ([path], target) => `${target.path.toLowerCase()}/`.startsWith(`${value(path)}/`),
    regex: ([item], target) => pattern(item).test(target.path),
    'vnode-type': ([type], target) => target.type === type,
    'require-all': (items, target) => items.every(item => holds(item, target)),
    'require-any': (items, target) => items.some(item => holds(item, target)),
    'require-not': ([item], target) => !holds(item, target)
  };
  const holds = ([name, ...rest], target) => tests[name]?.(rest, target) ?? false;
  const exact = (rule, operation) => rule === operation;
  const broad = (rule, operation) => rule.endsWith('*') && operation.startsWith(rule.slice(0, -1));
  const decisions = read.filter(([kind]) => kind === 'allow' || kind === 'deny');
  return (operation, path, type = 'REGULAR-FILE') => {
    const matches = covers => decision => {
      const operations = decision.slice(1).filter(item => typeof item === 'string');
      const filters = decision.slice(1).filter(Array.isArray);
      return (
        operations.some(rule => covers(rule, operation)) &&
        (!filters.length || filters.some(filter => holds(filter, { path, type })))
      );
    };
    const last = decisions.findLast(matches(exact)) ?? decisions.findLast(matches(broad));
    return last?.[0] === 'allow';
  };
}

const folder = (path, writable = false) => ({ path, writable });

test('默认全部拒绝；路径只作参数，文件夹名字改变不了规则', () => {
  const hostile = '/Users/me/a") (allow default) ("';
  const { parameters, rules } = parse(sandboxArguments('/private/tmp/home', [folder(hostile, true)]));
  assert.equal(rules[1], '(deny default)');
  assert.equal(parameters.F0, hostile);
  assert.equal(parameters.HOME, '/private/tmp/home');
  assert.equal(parameters.TTY, '', '由终端程序补上自己的伪终端');
  const text = rules.join('\n');
  assert.ok(!text.includes('allow default'));
  assert.ok(!text.includes('/Users'), '规则里没有个人文件夹');
});

test('里层文件夹的权限以它自己的为准，所以要排在外层后面', () => {
  const { parameters, rules } = parse(
    sandboxArguments('/h', [folder('/Users/me/work/vendor'), folder('/Users/me/work', true)])
  );
  assert.deepEqual([parameters.F0, parameters.F1], ['/Users/me/work', '/Users/me/work/vendor']);
  const outer = rules.indexOf('(allow file-write* (subpath (param "F0")))');
  const inner = rules.indexOf('(deny file-write* (subpath (param "F1")))');
  assert.ok(outer > 0 && inner > outer);
});

test('不放行能请沙盒外的程序代劳的系统服务', () => {
  const { rules } = parse(sandboxArguments('/h', []));
  const services = rules.find(rule => rule.includes('mach-lookup'));
  for (const name of ['launchservices', 'pasteboard', 'SecurityServer', 'securityd', 'windowserver', 'xpc.launchd'])
    assert.ok(!services.includes(name), name);
  assert.ok(!rules.some(rule => /allow (?:mach-lookup|appleevent-send|job-creation)(?! \(global-name)/u.test(rule)));
});

test('密钥文件的规则与共享文件夹的一致；改大小写绕不过去', () => {
  const allowed = sandbox(sandboxArguments('/h', [folder('/work', true)]));
  const blocked = path => !allowed('file-read-data', path) && !allowed('file-write-unlink', path);
  const names =
    '.ssh .AWS .gnupg .kube .azure .gcloud .netrc _netrc .npmrc .pypirc .pgpass .htpasswd .git-credentials credentials credentials.json application_default_credentials.json .env .ENV .env.local .env.example .env.sample .env.template .env.dist id_rsa id_ed25519 id_ecdsa_sk id_rsa.pub client_secret_1.json server.pem a.P12 b.pfx c.kdbx d.jks e.keystore f.ppk token.ts password-form.tsx environment.ts .envrc README.md package.json'.split(
      ' '
    );
  for (const name of names) assert.equal(blocked(`/work/${name}`), lockedName(name), name);
  assert.ok(blocked('/work/.ssh/config'), '锁定的文件夹里面也一样');
  assert.ok(maybeKeyFile('server.key') && blocked('/work/server.key'), '只看名字分不清，一律不给读');
  assert.ok(!blocked('/work/certifi/cacert.pem'), '公开的根证书清单不是密钥');
});

/** 磁盘当成同一个名字的几种写法。 */
const spellings = name => [
  `\u200d${name}`,
  `${name}\ufeff`,
  `${name.slice(0, 2)}\u200c${name.slice(2)}`,
  `${name.slice(0, -1)}\u202e\u206a${name.slice(-1)}`,
  `${name}\uf02a`,
  `${name}\uf000x.txt`,
  ...(name.includes('.') ? [name.replaceAll('.', '\uf029')] : [])
];

test('凭据文件按磁盘认名字的规则核对，名字只是相近的照常', () => {
  const allowed = sandbox(sandboxArguments('/h', [folder('/work', true)]));
  const operations = ['file-read-data', 'file-write-create', 'file-write-data', 'file-write-unlink'];
  const names = [...LOCKED_NAMES, '.env', '.env.local', 'id_rsa', 'id_ed25519_sk', 'client_secret_1.json', 'a.pem'];
  for (const name of names.filter(item => item !== '.git').flatMap(spellings))
    for (const path of [`/work/${name}`, `/work/src/${name}`])
      for (const operation of operations) assert.ok(!allowed(operation, path), `${operation} ${escape(path)}`);
  for (const name of spellings('.ssh')) assert.ok(!allowed('file-read-data', `/work/${name}/config`), escape(name));
  /* 不给读的规则放宽，例外仍要一字不差。 */
  for (const name of ['.env.ex\u200cample', '.env.sample\uf000x', '.env\uf02a.example', 'cacert\uf029pem'])
    assert.ok(!allowed('file-read-data', `/work/${name}`));
  for (const name of ['a\uf000.pem', 'a\uf000.pem\uf02ab', '.env.', '.env\uf029\u200c', '.aws\uf000x/config'])
    assert.ok(!allowed('file-read-data', `/work/${name}`), escape(name));
  const ordinary = ['notes\uf000.txt', 'b\uf02a draft.md', 'a\uf025b\uf028c.txt', 'credential\uf000s'];
  const near = [
    ...ordinary,
    'ssh',
    '.ssh2',
    '.s-sh',
    '.\u00e9ssh',
    '\u200cssh',
    '\u{1f468}\u200d\u{1f469}.txt',
    '\u200cnotes.md'
  ];
  for (const name of [...near, '.env.example', 'cacert.pem'])
    for (const operation of operations) assert.ok(allowed(operation, `/work/${name}`), `${operation} ${escape(name)}`);
});

const repository = () => sandbox(sandboxArguments('/h', [folder('/work', true)]));

test('不能写 Git 的钩子和配置，也不能另建仓库或换掉 .git；提交和推送要写的地方照常', () => {
  const allowed = repository();
  const commands =
    '.git .GIT .git/hooks/pre-commit .git/config .git/commondir .git/info/attributes .git/modules/a/b/hooks/x .git/worktrees/w/config.worktree a.git/config a.git/hooks/update';
  /* 没有 `.git` 的文件夹里有 HEAD、objects 和 refs，Git 也当它是仓库。 */
  const bare = 'HEAD src/HEAD a.git/HEAD src/head';
  const data =
    '.git/index .git/objects/ab/cd .git/HEAD .git/logs/HEAD .git/refs/heads/config .git/refs/heads/objects .git/refs/remotes/origin/main .git/modules/a/HEAD .git/modules/a/index .git/modules/a/logs/HEAD .git/worktrees/w/HEAD .git/worktrees/w/rebase-merge/done .gitignore head.ts ahead config hooks/use.ts objects/a.ts';
  for (const path of `${commands} ${bare}`.split(' ')) assert.ok(!allowed('file-write-create', `/work/${path}`), path);
  for (const path of data.split(' ')) assert.ok(allowed('file-write-create', `/work/${path}`), path);
});

test('仓库按磁盘认名字的规则核对，名字只是相近的照常', () => {
  const allowed = repository();
  const refused = (operation, path, type) =>
    assert.ok(!allowed(operation, `/work/${path}`, type), `${operation} ${escape(path)}`);
  for (const name of spellings('.git')) {
    refused('file-write-create', name, 'DIRECTORY');
    refused('file-write-unlink', name, 'DIRECTORY');
    for (const path of ['config', 'hooks/pre-commit', 'info/attributes', 'modules/a/config'])
      refused('file-write-create', `${name}/${path}`);
  }
  for (const name of ['config', 'hooks', 'commondir'].flatMap(spellings)) refused('file-write-create', `.git/${name}`);
  for (const name of spellings('HEAD')) refused('file-write-create', `src/${name}`);
  for (const path of ['.git/modules/a/ob\u200cjects/ab', '.git/mod\u200cules/a', '.git/logs\ufeff'])
    refused('file-write-create', path, 'DIRECTORY');
  for (const path of [
    '.gitignore',
    'a\u200cb',
    'a\uf000b',
    '.git/refs/heads/a\uf02ab',
    'src/\u200dahead',
    '.git/refs/heads/a\u200cb'
  ])
    assert.ok(allowed('file-write-create', `/work/${path}`), escape(path));
});

test('规则里的每段文字都是沙盒读得对的写法', () => {
  const { rules } = parse(sandboxArguments('/h', [folder('/work', true), { ...folder('/work/a'), unusable: true }]));
  for (const [text] of rules.join('\n').matchAll(/"[^"]*"/gu)) {
    assert.ok(Buffer.byteLength(text) < 1000, text);
    /* 沙盒把 `(a|b)*` 当成至少出现一次，外面要再套一层括号。 */
    assert.doesNotMatch(text, /\)\*(?!\))/u);
  }
});

test('临时主目录里也不能有仓库：共享文件夹里放一个链接就能把本人带过去', () => {
  for (const folders of [[], [folder('/work', true)]]) {
    const allowed = sandbox(sandboxArguments('/h', folders));
    for (const path of ['/h/a/.git', '/h/a/HEAD', '/h/a.git/config'])
      assert.ok(!allowed('file-write-create', path), path);
    assert.ok(allowed('file-write-create', '/h/a/config') && allowed('file-read-data', '/h/.env'));
  }
});

test('不能先在 .git 里摆好一个仓库再搬出来，也不能在原地补成仓库', () => {
  const allowed = repository();
  /* 克隆整个文件夹时也只看最上面一层的名字。要直接看规则：这里默认就是拒绝，试不出来。 */
  const { rules } = parse(sandboxArguments('/h', []));
  assert.ok(rules.includes('(deny file-clone (vnode-type DIRECTORY))'));
  /* `.git` 里只有仓库自己和它的子模块、工作树能有 HEAD。 */
  const heads =
    '.git/x/HEAD .git/refs/heads/x/HEAD .git/refs/remotes/o/HEAD .git/logs/refs/heads/x/HEAD .git/objects/ab/HEAD .git/rebase-merge/HEAD .git/modules/HEAD .git/modules/a/refs/heads/x/HEAD .git/modules/a/rebase-merge/HEAD';
  /* 引用和日志里本来就有 HEAD，再有了这几样，Git 也会认。 */
  const parts =
    '.git/logs/objects .git/logs/commondir .git/refs/remotes/o/objects .git/refs/remotes/o/commondir .git/logs/refs/remotes/o/objects .git/modules/a/logs/objects';
  for (const path of `${heads} ${parts}`.split(' ')) assert.ok(!allowed('file-write-create', `/work/${path}`), path);
  const kept =
    'a.git .git/logs .git/refs .git/refs/remotes .git/refs/remotes/o .git/refs/remotes/o/deep .git/logs/refs .git/logs/refs/remotes/o .git/modules .git/modules/a .git/modules/a/b .git/modules/a/refs .git/modules/a/logs .git/worktrees/w a.git/refs/remotes/o';
  for (const path of kept.split(' ')) assert.ok(!allowed('file-write-unlink', `/work/${path}`, 'DIRECTORY'), path);
  /* 搬进来的文件夹里已经有设置和钩子，只看名字看不出来。 */
  const entered =
    '.git/logs .git/modules .git/modules/new .git/modules/a/new .git/worktrees .git/worktrees/new .git/modules/a/refs/heads/p/.git/modules/b';
  for (const path of entered.split(' ')) assert.ok(!allowed('file-write-create', `/work/${path}`, 'DIRECTORY'), path);
});

test('Git 自己要建和删的文件夹照常，包括子模块和工作树里的', () => {
  const allowed = repository();
  const folders =
    'src src/objects .git/objects/ab .git/objects/tmp_objdir-incoming-1 .git/refs/heads/feat .git/rebase-merge .git/sequencer .git/logs/refs/heads/feat .git/modules/a/objects/ab .git/modules/a/refs/heads/feat .git/modules/a/logs/refs/heads/feat .git/modules/a/rebase-merge .git/worktrees/w/rebase-apply .git/worktrees/w/refs/bisect';
  for (const path of folders.split(' '))
    for (const operation of ['file-write-create', 'file-write-unlink'])
      assert.ok(allowed(operation, `/work/${path}`, 'DIRECTORY'), `${operation} ${path}`);
});

test('共享文件夹和它的每一层上级都不能改名，里层只读的不会因此换成外层的权限', () => {
  const allowed = sandbox(sandboxArguments('/h', [folder('/work', true), folder('/work/third/party/vendor')]));
  for (const path of ['/work', '/work/third', '/work/third/party', '/work/third/party/vendor'])
    assert.ok(!allowed('file-write-unlink', path, 'DIRECTORY'), path);
  assert.ok(allowed('file-write-unlink', '/work/third/other', 'DIRECTORY'));
});

test('现在用不了的文件夹不放行，但原来的位置仍按只读，不会落到外层的权限', () => {
  const allowed = sandbox(
    sandboxArguments('/h', [
      folder('/work', true),
      { ...folder('/work/vendor'), unusable: true },
      { ...folder('/gone', true), unusable: true }
    ])
  );
  for (const path of ['/work/vendor/a', '/work/VENDOR/a', '/gone/a'])
    assert.ok(!allowed('file-write-data', path), path);
  assert.ok(!allowed('file-read-data', '/gone/a'));
  assert.ok(allowed('file-write-data', '/work/a'));
});

test('用不了的里层文件夹原来的名字也按磁盘认名字的规则留着，别的文件夹照常', () => {
  const inner = [folder('/work', true), folder('/work/open', true), folder('/other', true)];
  const missing = sandbox(sandboxArguments('/h', [...inner, { ...folder('/work/third/vendor'), unusable: true }]));
  const complete = sandbox(sandboxArguments('/h', [...inner, folder('/work/third/vendor')]));
  const odd = ['third/ven\u200cdor', 'third/vendor\ufeff/a', 'th\u200cird', 'third/vendor\uf029', 'third/ven\uf028dor'];
  for (const path of odd) {
    assert.ok(!missing('file-write-create', `/work/${path}`, 'DIRECTORY'), escape(path));
    for (const base of ['/work/open', '/other'])
      assert.ok(missing('file-write-create', `${base}/${path}`, 'DIRECTORY'), `${base} ${escape(path)}`);
    assert.ok(complete('file-write-create', `/work/${path}`, 'DIRECTORY'), escape(path));
  }
  assert.ok(missing('file-write-data', '/work/a\u200cb') && missing('file-write-create', '/work/third/vendors'));
});

test('终端程序按标记认出沙盒里的每个进程，包括脱离了终端的', () => {
  const { parameters, rules } = parse(sandboxArguments('/h', []));
  assert.equal(parameters.MARK, '', '由终端程序补上，每次打开都不同');
  assert.ok(rules.includes('(allow mach-lookup (global-name (param "MARK")))'));
});
