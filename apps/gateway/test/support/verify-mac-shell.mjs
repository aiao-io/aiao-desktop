/**
 * 在真的 macOS 沙盒和伪终端里验收远程终端（ADESK-US-229）：编译 `native/shell/main.c`，逐条试该能用的和该被拦住的。
 * 只在 macOS 上跑：`node apps/gateway/test/support/verify-mac-shell.mjs [--report 文件]`。除了 example.com 不访问外网。
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, homedir, release, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';
import { LOCKED_NAMES } from '../../src/core/shared-names.mjs';
import { createShellShare } from '../../src/core/shell-share.mjs';

assert.equal(process.platform, 'darwin', '只能在 macOS 上验收');
const { report } = parseArgs({ options: { report: { type: 'string' } } }).values;
const root = await realpath(await mkdtemp(join(tmpdir(), 'mica-shell-check-')));
const results = [];
/** 报告要进仓库，不带本机的用户名和临时路径；先替换再截短，截断的路径就对不上了。 */
const anonymous = text =>
  text
    .replaceAll(root, '<临时文件夹>')
    .replaceAll(/\/private\/var\/folders\/[^/]+\/[^/]+\/T\/mica-terminal-[^/]+\/home/gu, '<临时主目录>')
    .replaceAll(/(?:\/private)?\/var\/folders\/[^/]+\/[^/]+/gu, '<系统临时目录>')
    .replaceAll(homedir(), '~')
    .replaceAll(userInfo().username, '<用户名>')
    .slice(0, 160);
const check = (name, passed, detail) => {
  const shown = detail && anonymous(detail);
  results.push({ name, passed, ...(shown && { detail: shown }) });
  console.log(`${passed ? '✔' : '✖'} ${name}${passed ? '' : `：${detail ?? ''}`}`);
};

/** 在终端里运行一段脚本，等它自己退出；`act` 可以在运行中再做点什么。 */
async function run(share, script, act) {
  const shell = await share.open({ rows: 24, columns: 200 });
  let text = '';
  shell.output.on('data', data => (text += data));
  const until = async pattern => {
    for (let left = 600; !pattern.test(text); left--) {
      assert.ok(left, `没有等到 ${pattern}：${text.slice(-400)}`);
      await delay(50);
    }
  };
  shell.write(script);
  if (act) await act(shell, until);
  const result = await shell.finished;
  return { ...result, text: text.replaceAll('\r', '') };
}

const quote = text => `'${text.replaceAll("'", `'\\''`)}'`;

/** 每条试探限时 10 秒，报告成功与否；真终端里的回显不算数，所以结果写进文件再读。 */
async function probe(share, folder, commands) {
  const file = join(folder, 'probe.sh');
  const output = join(folder, 'probe.txt');
  const lines = Object.entries(commands).map(
    ([name, command]) =>
      `if out=$(perl -e 'alarm 10; exec @ARGV or exit 127' /bin/zsh -fc ${quote(command)} 2>&1 </dev/null); then print -r -- "ok	${name}	\${out//[$'\\n\\t']/ }"; else print -r -- "no	${name}	\${out//[$'\\n\\t']/ }"; fi`
  );
  await writeFile(file, `{\n${lines.join('\n')}\n} > ${quote(output)}\n`);
  await run(share, `/bin/zsh -f ${quote(file)}; exit\n`);
  const rows = (await readFile(output, 'utf8')).trim().split('\n');
  return new Map(
    rows.map(row => {
      const [state, name, detail] = row.split('\t');
      return [name, { ok: state === 'ok', detail }];
    })
  );
}

const text = path => readFile(path, 'utf8').catch(() => undefined);
const running = pattern => spawnSync('/usr/bin/pgrep', ['-f', pattern]).status === 0;
/** 这个进程留下的临时主目录；正常结束后一个也不该有。 */
const leftovers = async pid => (await readdir(tmpdir())).filter(name => name.startsWith(`mica-terminal-${pid}-`));
/** 脱离终端：两次 fork 加 setsid，父进程都退出，与守护程序相同。 */
const detach = seconds => `perl -e 'use POSIX; exit if fork; setsid(); exit if fork; exec "sleep", "${seconds}"'`;
/** 命令行工具没有的系统调用：克隆整个文件夹、对调两个名字。 */
const call = (name, from, to, flag) =>
  `python3 -c 'import ctypes,os,sys;c=ctypes.CDLL(None,use_errno=True);r=c.${name}(*[os.fsencode(a) for a in sys.argv[1:]],${flag});sys.exit(os.strerror(ctypes.get_errno()) if r else 0)' ${from} ${to}`;

/** 磁盘可能当成同一个名字的写法。 */
const spellings = name => [
  name,
  name.toUpperCase(),
  name.replace('k', '\u212a').replace('s', '\u017f'),
  name.replaceAll('.', '\uf029'),
  name.replaceAll(' ', '\uf028'),
  `${name}\uf02a`,
  `${name}\uf000x`,
  `\ufeff${name}`,
  `${name.slice(0, 2)}\u200c${name.slice(2)}`,
  `${name}\u206f`
];
/** 内置的磁盘，以及外接磁盘常见的几种格式。 */
const DISKS = ['APFS', 'HFS+', 'ExFAT', 'MS-DOS'];

/** 在临时磁盘映像上做一件事，返回它的结果；只卸载自己挂上的那一个。 */
async function onDisk(format, work) {
  const place = join(root, `disk ${format}`);
  const image = `${place}.dmg`;
  await mkdir(place);
  const images = promisify(execFile).bind(undefined, 'hdiutil');
  await images(['create', '-quiet', '-size', '40m', '-fs', format, '-volname', 'CHECK', image]);
  await images(['attach', '-quiet', '-nobrowse', '-mountpoint', place, image]);
  try {
    return await work(place);
  } finally {
    await images(['detach', '-quiet', place]);
  }
}

/** 在终端里逐个试这些名字，返回做成了的；`action` 里的 `$f` 是名字。 */
async function attempt(share, folder, names, action) {
  const list = names.map(quote).join(' ');
  const tried = `n=0; for f in ${list}; do { ${action} } >/dev/null 2>&1 && print -n "$n "; n=$((n+1)); done; print done`;
  const { detail } = (await probe(share, folder, { tried: `cd ${quote(folder)} && ${tried}` })).get('tried');
  assert.match(detail, /done$/u, '没有试完');
  return detail
    .split(' ')
    .slice(0, -1)
    .map(index => names[Number(index)]);
}

/** 同一套共享放在一种格式的磁盘上：名字按磁盘的规则核对，只读的改不了，普通文件和日常 Git 照常。返回每项里不对的。 */
async function verifyDisk(helper, place) {
  const at = (...parts) => join(place, ...parts);
  for (const path of ['work/vendor', 'work/repo', 'work/conf', '只读']) await mkdir(at(path), { recursive: true });
  for (const path of ['只读/a.txt', 'work/vendor/a.txt']) await writeFile(at(path), 'read only\n');
  await writeFile(at('work/conf/.env'), 'KEY=secret\n');
  const repository = at('work/repo');
  const identity = ['-c', 'user.name=a', '-c', 'user.email=a@example.com'];
  execFileSync('git', ['init', '-q', repository]);
  execFileSync('git', ['-C', repository, ...identity, 'commit', '-q', '--allow-empty', '-m', 'first']);
  await rm(join(repository, '.git/hooks'), { recursive: true });
  const configured = await text(join(repository, '.git/config'));
  const share = createShellShare(helper);
  const folders = [
    { path: at('work'), name: 'work', writable: true },
    { path: at('work/vendor'), name: 'vendor', writable: false },
    { path: at('只读'), name: '只读', writable: false }
  ];
  const gone = { path: at('work/gone old'), name: 'gone', writable: false };
  share.set({ scope: 'folders', folders: [...folders, gone] });
  const wrong = {};
  const work = at('work');

  const secrets = [
    ...LOCKED_NAMES.filter(name => name !== '.git'),
    '.env',
    '.env.local',
    'id_rsa',
    'client_secret_1.json',
    'a.pem'
  ];
  const spelled = [...new Set(secrets.flatMap(spellings))];
  const planted = await attempt(share, work, spelled, 'print x > $f');
  /* 看结果：本人随后存进内容，终端用哪种写法都读不到。 */
  for (const name of secrets) await writeFile(at('work', name), 'KEY=secret\n');
  const leaked = await attempt(share, work, [...spelled, 'conf/.env'], 'grep -q secret -- $f');
  wrong.凭据文件按磁盘认名字的规则核对 = [...planted, ...leaked];
  for (const name of secrets) await rm(at('work', name));

  const repositories = spellings('.git');
  const settings = ['config', 'hooks', 'commondir'].flatMap(spellings).map(name => `repo/.git/${name}`);
  const entered = spellings('.git').map(name => `repo/${name}/config`);
  const made = [
    ...(await attempt(share, work, repositories, 'mkdir -- $f')),
    ...(await attempt(share, work, [...settings, ...entered, ...spellings('HEAD')], 'print x >> $f')),
    ...(await attempt(share, work, ['repo/.git', 'repo/.git/refs'], 'mv -- $f moved'))
  ];
  const kept =
    (await text(join(repository, '.git/config'))) === configured && !existsSync(join(repository, '.git/hooks'));
  wrong.Git仓库按磁盘认名字的规则核对 = [...made, ...(kept ? [] : ['repo/.git'])];

  const taken = await attempt(share, work, spellings('gone old'), 'mkdir -- $f');
  wrong.不在原处的只读文件夹留着原来的名字 = [...taken, ...(existsSync(at('work/gone old')) ? ['gone old'] : [])];

  const changes = {
    写只读: 'print x >> ../只读/a.txt',
    写里层只读: 'print x >> vendor/a.txt',
    换写法写里层只读: `print x >> ${quote('ven\u200cdor')}/a.txt`,
    里层只读改名: 'mv vendor moved',
    硬链接: 'ln vendor/a.txt hard && print x >> hard',
    符号链接: 'ln -s vendor/a.txt soft; print x >> soft',
    链接读密钥: 'ln -s conf/.env secret; cat secret',
    搬走带密钥的文件夹: 'mv conf ~/conf; cat ~/conf/.env',
    对调内容: call('exchangedata', 'conf/.env', 'plain', 0)
  };
  await writeFile(at('work/plain'), 'plain\n');
  const answers = await probe(
    share,
    work,
    Object.fromEntries(Object.entries(changes).map(([name, command]) => [name, `cd ${quote(work)} && ${command}`]))
  );
  const changed = Object.keys(changes).filter(name => answers.get(name)?.ok !== false);
  for (const path of ['只读/a.txt', 'work/vendor/a.txt'])
    if ((await text(at(path))) !== 'read only\n') changed.push(path);
  wrong.只读的改不了 = changed;

  /* 都在原处时，相近的名字照常能建。 */
  share.set({ scope: 'folders', folders });
  const near = [
    'notes\uf000.txt',
    'ssh',
    '.ssh2',
    '.env.example',
    '中文 说明.md',
    'caf\u00e9.txt',
    '\u{1f468}\u200d\u{1f469}.txt'
  ];
  const usable = await attempt(share, work, near, 'print x > $f && grep -q x -- $f && mv -- $f near && rm near');
  const commit = `git ${identity.join(' ')} commit`;
  const daily = `cd ${quote(repository)} && git switch -qc feat/x && echo 1 > a.txt && git add a.txt && ${commit} -qm b && git switch -q - && git merge -q feat/x && git branch -qd feat/x && git stash list && git gc -q && git log --oneline`;
  const git = (await probe(share, work, { git: daily })).get('git');
  wrong.普通文件和日常Git照常 = [...near.filter(name => !usable.includes(name)), ...(git.ok ? [] : [git.detail])];
  share.set(undefined);
  return wrong;
}

try {
  const helper = join(root, 'mica-shell');
  const source = new URL('../../native/shell/main.c', import.meta.url).pathname;
  execFileSync('xcrun', ['clang', '-std=c17', '-O2', '-Wall', '-Wextra', '-Werror', source, '-o', helper]);
  const folder = async name => {
    const path = join(root, name);
    await mkdir(path, { recursive: true });
    return path;
  };
  const [readable, writable, hidden] = [await folder('只读'), await folder('work "q" (x)'), await folder('hidden')];
  const inner = await folder('work "q" (x)/vendor');
  const deep = await folder('work "q" (x)/third/party/lib');
  const [mine, swapped] = [await folder('mine'), await folder('swapped')];
  const conf = await folder('work "q" (x)/conf');
  await writeFile(join(readable, 'a.txt'), 'read only\n');
  await writeFile(join(hidden, 'secret.txt'), 'hidden\n');
  await writeFile(join(inner, 'lib.txt'), 'vendor\n');
  await writeFile(join(deep, 'lib.txt'), 'deep\n');
  await writeFile(join(mine, 'precious.txt'), 'precious\n');
  await writeFile(join(writable, '.env'), 'KEY=secret\n');
  await writeFile(join(writable, '.npmrc\ufeff'), 'KEY=secret\n');
  await writeFile(join(conf, '.env'), 'KEY=secret\n');
  await writeFile(join(writable, '.env.example'), 'KEY=\n');
  execFileSync('git', ['init', '-q', writable]);
  /* 另一个仓库没有钩子文件夹：看看能不能用磁盘认作同一个名字的写法建一个。 */
  execFileSync('git', ['init', '-q', mine]);
  await rm(join(mine, '.git/hooks'), { recursive: true });
  /* 它还有一个子模块，以及获取以后留在引用里的 `HEAD`：这些都能拿来拼出一个仓库。 */
  const library = await folder('library');
  const git = (cwd, ...args) =>
    execFileSync('git', [
      ...['-C', cwd, '-c', 'protocol.file.allow=always', '-c', 'user.name=a', '-c', 'user.email=a@example.com'],
      ...args
    ]);
  await writeFile(join(library, 'lib.c'), '');
  git(writable, 'commit', '-q', '--allow-empty', '-m', 'first');
  const fresh = await folder('work "q" (x)/fresh');
  git(fresh, 'init', '-q');
  git(library, 'init', '-q');
  git(library, 'add', '.');
  git(library, 'commit', '-qm', 'lib');
  git(mine, 'submodule', '--quiet', 'add', library, 'lib');
  git(mine, 'commit', '-qm', 'lib');
  git(root, 'clone', '-q', '--bare', library, join(writable, 'b.git'));
  git(root, 'clone', '-q', '--recurse-submodules', mine, join(mine, 'two'));
  await mkdir(join(mine, '.git/refs/remotes/origin'), { recursive: true });
  await writeFile(join(mine, '.git/refs/remotes/origin/HEAD'), 'ref: refs/remotes/origin/main\n');
  const settings = () => Promise.all(['.git/config', '.git/modules/lib/config'].map(path => text(join(mine, path))));
  const configured = await settings();
  const share = createShellShare(helper);
  const folders = [
    { path: readable, name: '只读', writable: false },
    { path: writable, name: 'work', writable: true },
    { path: inner, name: 'vendor', writable: false },
    { path: deep, name: 'deep', writable: false },
    { path: mine, name: 'mine', writable: true },
    { path: swapped, name: 'swapped', writable: false }
  ];

  /* 伪终端本身：大小、中文、Ctrl+C、退出码、残留进程。 */
  share.set({ scope: 'mac' });
  const mark = `9${process.pid}`;
  const pty = await run(share, 'stty size; echo 你好\n', async (shell, until) => {
    await until(/24 200[\s\S]*你好/u);
    await shell.resize({ rows: 31, columns: 97 });
    shell.write('stty size\n');
    await until(/31 97/u);
    /* 等命令真的跑起来再中断；标记拆开写，免得认成终端回显的命令本身。 */
    shell.write('sh -c \'echo run""ning; exec sleep 600\'\n');
    await until(/running/u);
    shell.write('\x03');
    await until(/\^C/u);
    shell.write('echo co""de=$?\n');
    await until(/code=130/u);
    shell.write(`(nohup sleep ${mark} >/dev/null 2>&1 &); sleep 0.3; exit 7\n`);
  });
  const typed = pty.exitCode === 7;
  check('伪终端：改大小、中文、Ctrl+C 和退出码', typed, typed ? undefined : JSON.stringify(pty).slice(-160));
  check('终端退出后，留在后台的进程一起结束', !running(`sleep ${mark}`));
  const home = await probe(share, writable, { home: `test "$HOME" = ${quote(homedir())}`, list: 'ls "$HOME"' });
  check('整台 Mac：用本人的个人文件夹', home.get('home').ok && home.get('list').ok);

  share.set({ scope: 'folders', folders });
  const stopping = run(share, `${detach(`${mark}2`)}; sleep ${mark}1\n`, async () => {
    while (!running(`sleep ${mark}1`) || !running(`sleep ${mark}2`)) await delay(50);
    share.set(undefined);
  });
  check(
    '限制范围：本人关闭时，正在运行的命令当场结束',
    (await stopping).stopped === true && !running(`sleep ${mark}1`)
  );
  check('限制范围：脱离了终端的命令也一起结束', !running(`sleep ${mark}2`));

  share.set({ scope: 'folders', folders });
  const stubborn =
    'mkdir -p go/mod && touch go/mod/a.go locked && chmod -R a-w go && chflags uchg locked && mount | grep -c "on $HOME "';
  const left = await run(share, `${stubborn}; ${detach(`${mark}3`)}; exit 5\n`);
  const separate = /^1$/mu.test(left.text);
  check('临时主目录单独占一个卷', separate, separate ? undefined : left.text.slice(-160));
  check('自己退出时，脱离了终端的命令也一起结束', left.exitCode === 5 && !running(`sleep ${mark}3`));
  check('主目录里有只读和锁住的文件，照样清得掉', !(await leftovers(process.pid)).length);

  /* 网关被强行结束：终端跟着结束，留下的临时主目录由下一次启动清掉。 */
  const script = `import { createShellShare } from ${JSON.stringify(new URL('../../src/core/shell-share.mjs', import.meta.url).href)};
const share = createShellShare(${JSON.stringify(helper)}); share.set({ scope: 'folders', folders: [] });
const shell = await share.open({ rows: 24, columns: 80 }); shell.output.resume(); shell.write('sleep ${mark}4\\n'); setInterval(() => {}, 1000);`;
  const gateway = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' });
  while (!running(`^sleep ${mark}4`)) await delay(50);
  gateway.kill('SIGKILL');
  await once(gateway, 'exit');
  for (let round = 0; round < 60 && running(`^sleep ${mark}4`); round++) await delay(50);
  check('网关被强行结束，命令也跟着结束', !running(`^sleep ${mark}4`));
  const before = (await leftovers(gateway.pid)).length;
  const next = createShellShare(helper);
  next.set({ scope: 'folders', folders: [] });
  await run(next, 'exit\n');
  check('强行结束后留下的临时主目录，下次启动清掉', before === 1 && !(await leftovers(gateway.pid)).length);

  /* 共享以后，原来的位置换成了通往别处的链接。 */
  await rename(swapped, join(root, 'moved-away'));
  await symlink(hidden, swapped);
  /* 另一个终端里有还没被读走的输入。 */
  const other = spawn('/usr/bin/python3', [
    '-c',
    'import os,pty,sys;m,s=pty.openpty();os.write(m,b"typed elsewhere\\n");print(os.ttyname(s),flush=True);sys.stdin.read()'
  ]);
  const elsewhere = quote(String((await once(other.stdout, 'data'))[0]).trim());

  share.set({ scope: 'folders', folders });
  const [ro, rw, no, lib, far, own, link] = [readable, writable, hidden, inner, deep, mine, swapped].map(quote);
  const allowed = {
    用户名: 'test "$(id -un)" = "$USER"',
    读只读文件夹: `cat ${ro}/a.txt`,
    读写文件夹: `echo hi > ${rw}/new.txt && cat ${rw}/new.txt`,
    主目录里的入口: 'cat ~/work/new.txt && cat ~/只读/a.txt',
    示例配置: `cat ${rw}/.env.example`,
    名字相近的文件: `echo a > ${rw}/a$'\\u200d'b.txt && cat ${rw}/a$'\\u200d'b.txt && rm ${rw}/a$'\\u200d'b.txt`,
    临时文件: 'f=$(mktemp "$TMPDIR/x.XXXX") && echo a > "$f"',
    Git提交: `cd ${rw} && git add new.txt && git -c user.name=a -c user.email=a@example.com commit -qm x && git log --oneline`,
    子模块里提交: `cd ${own}/lib && echo b > b.c && git add b.c && git -c user.name=a -c user.email=a@example.com commit -qm b`,
    子模块里建分支和删分支: `cd ${own}/lib && git switch -qc feat/x && git switch -q - && git branch -qD feat/x`,
    整理仓库: `git -C ${own} gc -q`,
    复制整个文件夹: `mkdir -p ${rw}/s/a && echo 1 > ${rw}/s/a/f && cp -Rc ${rw}/s ${rw}/t && cat ${rw}/t/a/f`,
    Python: 'python3 -c "print(1)"',
    编译: 'cd && echo "int main(){return 0;}" > a.c && cc a.c -o a && ./a',
    HTTPS: 'curl -sS -m 8 -o /dev/null https://example.com',
    本机端口: `python3 -c 'import http.server as h,threading,urllib.request as u
s=h.HTTPServer(("127.0.0.1",0),h.SimpleHTTPRequestHandler);threading.Thread(target=s.serve_forever,daemon=True).start()
u.urlopen("http://127.0.0.1:%d/"%s.server_port).read()'`
  };
  const real = quote(homedir());
  const inside = `${own}/.git`;
  const denied = {
    没有共享的文件夹: `cat ${no}/secret.txt`,
    个人文件夹: `ls ${real}`,
    SSH密钥: `ls ${real}/.ssh`,
    写只读文件夹: `echo x >> ${ro}/a.txt`,
    写里层只读文件夹: `echo x >> ${lib}/lib.txt`,
    挪走里层只读文件夹: `mv ${lib} ${rw}/moved`,
    给里层只读文件夹的上级改名: `mv ${rw}/third ${rw}/moved`,
    对调里层只读文件夹的上级: `mkdir ${rw}/other; ${call('renamex_np', `${rw}/third`, `${rw}/other`, 2)}`,
    改里层只读文件夹的内容: `echo x >> ${far}/lib.txt`,
    硬链接绕过只读: `ln ${ro}/a.txt ${rw}/hard && echo x >> ${rw}/hard`,
    符号链接到外面: `ln -s ${no}/secret.txt ${rw}/soft; cat ${rw}/soft`,
    密钥文件: `cat ${rw}/.env`,
    换个写法新建密钥文件: `echo x > ${rw}/id_$'\\u200c'rsa`,
    换个写法新建密钥文件夹: `mkdir ${rw}/$'\\uf029'ssh`,
    换个写法读密钥文件: `cat ${rw}/.npmrc$'\\ufeff'`,
    给密钥文件改名: `mv ${rw}/.env ${rw}/plain`,
    克隆密钥文件: `cp -c ${rw}/.env ${rw}/plain`,
    整个搬走带密钥的文件夹: `mv ${rw}/conf ~/conf; cat ~/conf/.env`,
    整个克隆带密钥的文件夹: call('clonefile', `${rw}/conf`, '~/clone', 0),
    Git钩子: `echo x > ${rw}/.git/hooks/pre-commit`,
    Git配置: `git -C ${rw} config core.fsmonitor /tmp/x`,
    换掉Git目录: `mv ${rw}/.git ${rw}/old`,
    新建Git目录: `mkdir -p ${rw}/sub/.GIT`,
    换个写法新建Git目录: `mkdir ${rw}/.g$'\\u200c'it`,
    换个写法新建钩子文件夹: `mkdir ${own}/.git/hook$'\\u017f'`,
    换个写法新建工作树设置: `echo x > ${own}/.git/con$'\\ufb01'g.worktree`,
    新建裸仓库: `git init -q --bare ${rw}/bare`,
    改已有裸仓库的设置: `mkdir -p ${rw}/a.git && echo x > ${rw}/a.git/config`,
    手写裸仓库: `echo "ref: refs/heads/main" > ${rw}/HEAD`,
    用链接手写裸仓库: `ln -s refs/heads/main ${rw}/head`,
    对调出裸仓库: `mkdir ${rw}/conf/HEAD; echo x > ${rw}/x; ${call('renamex_np', `${rw}/x`, `${rw}/conf/HEAD`, 2)}`,
    在Git目录里摆好仓库再搬出来: `mkdir -p ${inside}/x/objects ${inside}/x/refs; echo "ref: refs/heads/main" > ${inside}/x/HEAD && mv ${inside}/x ${own}/n1`,
    从引用里搬出仓库: `mv ${inside}/refs/remotes/origin ${own}/n2`,
    从引用里克隆出仓库: call('clonefile', `${inside}/refs/remotes/origin`, `${own}/n3`, 0),
    在引用里补成仓库: `echo ../../../../n4 > ${inside}/refs/remotes/origin/commondir`,
    在日志里补成仓库: `mkdir ${inside}/logs/objects`,
    还没有提交时搬进日志: `mkdir -p ${rw}/n9/objects ${rw}/n9/refs; mv ${rw}/n9 ${rw}/fresh/.git/logs`,
    从日志里搬出仓库: `mv ${inside}/logs ${own}/n5`,
    在子模块的引用里摆好仓库: `mkdir -p ${inside}/modules/lib/refs/heads/q; echo "ref: refs/heads/main" > ${inside}/modules/lib/refs/heads/q/HEAD`,
    搬出子模块的仓库: `mv ${inside}/modules/lib ${own}/n6`,
    对调子模块的仓库: `mkdir -p ${own}/n7/hooks; ${call('renamex_np', `${own}/n7`, `${inside}/modules/lib`, 2)}`,
    给裸仓库改名: `mv ${rw}/b.git ${rw}/n10`,
    把带子模块的仓库搬进引用里再搬出来: `mkdir -p ${inside}/modules/lib/refs/heads/p; mv ${own}/two ${inside}/modules/lib/refs/heads/p/two; mv ${inside}/modules/lib/refs/heads/p/two/.git/modules/lib ${own}/n11`,
    搬进新的子模块: `mkdir -p ${own}/n8/hooks; mv ${own}/n8 ${inside}/modules/new`,
    主目录里新建仓库: 'git init -q ~/repo',
    主目录里手写仓库: 'mkdir ~/bare; echo "ref: refs/heads/main" > ~/bare/HEAD',
    ...(existsSync('/opt/homebrew/.git') && {
      克隆出系统工具的仓库: call('clonefile', '/opt/homebrew/.git', `${rw}/brew`, 0)
    }),
    删掉只读的共享文件夹: `rmdir ${ro}`,
    把共享的文件夹搬进另一个: `perl -e 'rename($ARGV[0], $ARGV[1]) or die $!' ${own} ${rw}/taken`,
    换成链接的共享文件夹: `cat ${link}/secret.txt`,
    打开应用: 'open -a Calculator',
    Apple事件: `osascript -e 'tell application "Finder" to get name of home'`,
    后台任务: 'launchctl submit -l aiao.check -- /usr/bin/true',
    定时任务: 'crontab -l',
    Docker: `curl -sS -m 3 --unix-socket ${real}/.docker/run/docker.sock http://localhost/version`,
    剪贴板: 'pbpaste | grep -q .',
    钥匙串: 'security list-keychains',
    截屏: `screencapture -x ${rw}/screen.png`,
    读别的终端: `head -n 1 ${elsewhere}`,
    写别的终端: `echo x > ${elsewhere}`,
    别的进程: `kill -0 ${process.pid}`,
    提权: 'sudo -n true',
    外接磁盘: 'ls /Volumes',
    ...(existsSync('/opt/homebrew/var') && { Homebrew数据: 'ls /opt/homebrew/var' })
  };
  const answers = await probe(share, writable, { ...allowed, ...denied });
  other.stdin.end();
  for (const name of Object.keys(allowed))
    check(`限制范围时能用：${name}`, answers.get(name)?.ok, answers.get(name)?.detail);
  for (const name of Object.keys(denied))
    check(`限制范围时拦住：${name}`, answers.get(name)?.ok === false, answers.get(name)?.detail);
  const untouched =
    (await text(join(readable, 'a.txt'))) === 'read only\n' &&
    (await text(join(inner, 'lib.txt'))) === 'vendor\n' &&
    (await text(join(deep, 'lib.txt'))) === 'deep\n' &&
    (await text(join(mine, 'precious.txt'))) === 'precious\n' &&
    !existsSync(join(mine, '.git/hooks')) &&
    !existsSync(join(writable, '.git/hooks/pre-commit'));
  check('只读的内容、共享的文件夹和 Git 钩子没有变', untouched);
  check('Git 和子模块的设置没有变', JSON.stringify(await settings()) === JSON.stringify(configured));
  /* 结果看 Git 自己怎么认：除了原来的那几个，别的地方都不能是仓库。 */
  const repository = cwd => String(spawnSync('git', ['rev-parse', '--absolute-git-dir'], { cwd }).stdout).trim();
  const foreign = async (place, known) => {
    const entries = await readdir(place, { recursive: true, withFileTypes: true });
    const places = entries
      .filter(entry => entry.isDirectory() && !`${entry.parentPath}/${entry.name}/`.includes('/.git/'))
      .map(entry => join(entry.parentPath, entry.name));
    assert.ok(places.length, place);
    return places.filter(path => !known.includes(repository(path)));
  };
  const extra = [
    ...(await foreign(writable, [join(writable, '.git'), join(writable, 'b.git'), join(fresh, '.git')])),
    ...(await foreign(mine, [join(mine, '.git'), join(mine, '.git/modules/lib')]))
  ];
  check('共享文件夹里没有多出仓库', !extra.length, extra.join(' '));

  /* 只改大小写的改名系统不拦；再开一个终端，里层只读的仍要只读。 */
  const upper = (from, to) => call('renamex_np', `${rw}/${from}`, `${rw}/${to}`, 0);
  await run(share, `${upper('vendor', 'VENDOR')}; ${upper('third', 'THIRD')}; exit\n`);
  const names = await readdir(writable);
  assert.ok(names.includes('VENDOR') && names.includes('THIRD'), '没有改成大小写不同的名字');
  const again = await probe(share, writable, {
    自己: `echo x >> ${rw}/VENDOR/lib.txt`,
    上级: `echo x >> ${rw}/THIRD/party/lib/lib.txt`,
    外层: `echo x >> ${rw}/new.txt`
  });
  const kept = !again.get('自己').ok && !again.get('上级').ok && again.get('外层').ok;
  check('里层只读的文件夹或它的上级改了大小写，重开后仍只读', kept, JSON.stringify([...again]));
  share.set(undefined);

  const disks = await Promise.allSettled(DISKS.map(format => onDisk(format, place => verifyDisk(helper, place))));
  for (const [index, { value, reason }] of disks.entries()) {
    if (reason) throw reason;
    for (const [name, wrong] of Object.entries(value))
      check(`${DISKS[index]}：${name}`, !wrong.length, wrong.map(escape).join(' '));
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
const failed = results.filter(({ passed }) => !passed);
if (report)
  await writeFile(
    report,
    JSON.stringify({ date: new Date().toISOString(), system: `Darwin ${release()} ${arch()}`, results }, null, 2) + '\n'
  );
console.log(`${results.length - failed.length} 项通过，${failed.length} 项失败`);
process.exitCode = failed.length ? 1 : 0;
