import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lockedName, maybeKeyFile } from './shared-names.mjs';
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
const patterns = rule => [...rule.matchAll(/\(regex #"([^"]+)"\)/gu)].map(([, source]) => new RegExp(source, 'u'));
/** 一条拒绝规则挡不挡得住某个路径；`require-not` 只是它所在那一项的例外。 */
function blocker(rule) {
  const exceptional = /\(require-all (\(regex #"[^"]+"\)) \(require-not (\(regex #"[^"]+"\))\)\)/gu;
  const pairs = [...rule.matchAll(exceptional)].map(([, denied, excepted]) => [
    ...patterns(denied),
    ...patterns(excepted)
  ]);
  const plain = patterns(rule.replaceAll(exceptional, ''));
  return path =>
    plain.some(item => item.test(path)) ||
    pairs.some(([denied, excepted]) => denied.test(path) && !excepted.test(path));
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
  const { rules } = parse(sandboxArguments('/h', [folder('/work', true)]));
  const rule = rules.find(line => line.startsWith('(deny file-read-data'));
  const blocked = blocker(rule);
  const names =
    '.ssh .AWS .gnupg .kube .azure .gcloud .netrc _netrc .npmrc .pypirc .pgpass .htpasswd .git-credentials credentials credentials.json application_default_credentials.json .env .ENV .env.local .env.example .env.sample .env.template .env.dist id_rsa id_ed25519 id_ecdsa_sk id_rsa.pub client_secret_1.json server.pem a.P12 b.pfx c.kdbx d.jks e.keystore f.ppk token.ts password-form.tsx environment.ts .envrc README.md package.json'.split(
      ' '
    );
  for (const name of names) assert.equal(blocked(`/work/${name}`), lockedName(name), name);
  assert.ok(blocked('/work/.ssh/config'), '锁定的文件夹里面也一样');
  assert.ok(maybeKeyFile('server.key') && blocked('/work/server.key'), '只看名字分不清，一律不给读');
  assert.ok(!blocked('/work/certifi/cacert.pem'), '公开的根证书清单不是密钥');
});

test('不能写 Git 的钩子和配置，也不能另建仓库或换掉 .git；提交和推送要写的地方照常', () => {
  const { rules } = parse(sandboxArguments('/h', [folder('/work', true)]));
  const blocked = blocker(rules.find(line => line.startsWith('(deny file-write* (require-all')));
  const commands =
    '.git .GIT .git/hooks/pre-commit .git/config .git/commondir .git/info/attributes .git/modules/a/b/hooks/x .git/worktrees/w/config.worktree a.git/config a.git/hooks/update';
  /* 没有 `.git` 的文件夹里有 HEAD、objects 和 refs，Git 也当它是仓库。 */
  const bare = 'HEAD src/HEAD a.git/HEAD src/head';
  const data =
    '.git/index .git/objects/ab/cd .git/HEAD .git/logs/HEAD .git/refs/remotes/origin/HEAD .git/refs/heads/config .git/modules/a/HEAD .git/modules/a/index .gitignore a.git head.ts ahead config hooks/use.ts';
  for (const path of `${commands} ${bare}`.split(' ')) assert.ok(blocked(`/work/${path}`), path);
  for (const path of data.split(' ')) assert.ok(!blocked(`/work/${path}`), path);
});

test('共享文件夹和它的每一层上级都不能改名，里层只读的不会因此换成外层的权限', () => {
  const { parameters, rules } = parse(
    sandboxArguments('/h', [folder('/work', true), folder('/work/third/party/vendor')])
  );
  const rule = rules.find(line => line.startsWith('(deny file-write-unlink'));
  const fixed = [...rule.matchAll(/\(literal \(param "([^"]+)"\)\)/gu)].map(([, name]) => parameters[name]);
  for (const path of ['/work', '/work/third', '/work/third/party', '/work/third/party/vendor'])
    assert.ok(fixed.includes(path), path);
});

test('终端程序按标记认出沙盒里的每个进程，包括脱离了终端的', () => {
  const { parameters, rules } = parse(sandboxArguments('/h', []));
  assert.equal(parameters.MARK, '', '由终端程序补上，每次打开都不同');
  assert.ok(rules.includes('(allow mach-lookup (global-name (param "MARK")))'));
});
