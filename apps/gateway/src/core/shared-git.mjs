import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, realpath, rename, rm } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { assertOwnConfig, guarded, prepareGit, readConfig, runGit } from './git-process.mjs';
import { failure, inside, realOf } from './shared-folders.mjs';
import { lockedName, maybeKeyFile, TEMPORARY } from './shared-names.mjs';

const OUTPUT_LIMIT = 32 * 1024 * 1024;
const PATCH_LIMIT = 2 * 1024 * 1024;
/** 再大的文件不逐行比较，免得一次查看占满那台电脑的内存。 */
const DIFF_FILE_LIMIT = 16 * 1024 * 1024;
const MESSAGE_LIMIT = 64 * 1024;
const MAX_CHANGES = 5000;
const MAX_FILES = 2000;
/** 编辑器一次最多载入这么多个文件；再多就只说明一共有多少。 */
const MAX_TREE = 10_000;
const MAX_CONTEXT = 1_000_000;
const READ_MS = 30_000;
/** 切换分支等会改文件的操作，中途停下会留下一半新一半旧，所以给足时间，也不随桌面断开而停。 */
const WRITE_MS = 10 * 60_000;
/** 从收到请求算起；加上往返和显示，桌面在 60 秒内能看到结果（ADESK-US-225 AC#9）。 */
const NETWORK_MS = 50_000;

/** Git 相关的原因码，与 HTTP 状态码的对应。 */
export const GIT_STATUS = {
  git_missing: 501,
  git_outdated: 501,
  git_elsewhere: 409,
  git_config_shared: 409,
  not_repository: 409,
  identity: 409,
  filtered: 409,
  busy: 409,
  unfinished: 409,
  nothing: 409,
  dirty: 409,
  diverged: 409,
  rejected: 409,
  no_remote: 409,
  upstream_name: 409,
  auth: 502,
  unreachable: 502,
  timeout: 504,
  too_large: 413
};

const joined = (...parts) => parts.filter(Boolean).join('/');

/** 失败原因只看固定的英文提示。原文里可能有网址和路径，不写日志，也不带给桌面。 */
function explain(stderr) {
  const text = stderr.toLowerCase();
  const has = (...words) => words.some(word => text.includes(word));
  if (has(".lock': file exists", 'cannot lock ref', 'could not lock', 'another git process')) return 'busy';
  if (has('already used by worktree', 'already checked out')) return 'busy';
  if (has('auto-detection is disabled', 'tell me who you are', 'empty ident')) return 'identity';
  if (has('would be overwritten', 'would lose untracked')) return 'dirty';
  if (has('not possible to fast-forward', 'diverging branches')) return 'diverged';
  if (has('unmerged', 'you have not concluded', 'unresolved conflict')) return 'unfinished';
  if (has('no space left', 'disk quota')) return 'full';
  if (
    has(
      'could not read username',
      'could not read password',
      'terminal prompts disabled',
      'unable to get password',
      'authentication failed',
      'permission denied (',
      'host key verification failed',
      'invalid credentials',
      'access denied',
      'error: 401',
      'error: 403',
      'repository not found',
      "' not found",
      'does not appear to be a git repository'
    )
  )
    return 'auth';
  if (
    has(
      'could not resolve',
      'unable to access',
      'could not read from remote',
      'connection refused',
      'connection reset',
      'timed out',
      'the remote end hung up',
      'early eof'
    )
  )
    return 'unreachable';
  if (has("transport '", 'unable to find remote helper')) return 'unsupported';
  if (has('permission denied', 'insufficient permission', 'read-only file system', 'operation not permitted'))
    return 'permission';
  return 'unavailable';
}

/** 解析 `git status --porcelain=v2 --branch -z`。 */
export function readStatus(text) {
  const fields = text.split('\0');
  const found = { head: null, branch: null, upstream: null, ahead: 0, behind: 0, rows: [] };
  const header = {
    'branch.oid': value => (found.head = value === '(initial)' ? null : value),
    'branch.head': value => (found.branch = value === '(detached)' ? null : value),
    'branch.upstream': value => (found.upstream = value),
    'branch.ab': value => ([found.ahead, found.behind] = value.split(' ').map(count => Math.abs(Number(count))))
  };
  for (let index = 0; index < fields.length; index++) {
    const line = fields[index];
    const kind = line[0];
    if (kind === '#') {
      const cut = line.indexOf(' ', 2);
      header[line.slice(2, cut)]?.(line.slice(cut + 1));
      continue;
    }
    if (kind === '?') {
      found.rows.push({ path: line.slice(2), index: '.', worktree: '?' });
      continue;
    }
    const columns = { 1: 8, 2: 9, u: 10 }[kind];
    if (!columns) continue;
    const parts = line.split(' ');
    const path = parts.slice(columns).join(' ');
    const [, state, sub] = parts;
    found.rows.push({
      path,
      index: state[0],
      worktree: state[1],
      ...(kind === '2' && { from: fields[++index] }),
      ...(kind === 'u' && { conflict: true }),
      ...(sub[0] === 'S' && { repository: true }),
      /* 暂存区里这个文件的样子；提交前核对有没有变。 */
      staged: state[0] === '.' ? '' : parts.slice(3, columns).join(' ')
    });
  }
  return found;
}

/** 提交时要核对的标记：桌面看到的分支、上一次提交和已暂存内容。 */
function stagedToken({ head, branch, rows }) {
  const hash = createHash('sha256').update(`${head}\0${branch}\0`);
  for (const row of rows) if (row.staged) hash.update(`${row.path}\0${row.from ?? ''}\0${row.index}${row.staged}\0`);
  return hash.digest('hex').slice(0, 32);
}

const plainBranch = name =>
  typeof name === 'string' && name.length <= 200 && !/^-|@\{|^HEAD$|^refs\//u.test(name) && !name.includes('\0');

/**
 * 在共享文件夹里执行固定的几种 Git 操作（ADESK-US-225）。用这台电脑自己的 Git、提交身份和凭据；
 * 桌面只能选操作和文件，不能传选项。仓库里指定的程序（钩子、过滤器等）一律不运行。
 */
export function sharedGit({ folders, files }, { env = process.env, networkMs = NETWORK_MS, programs } = {}) {
  const queues = new Map();
  const sharedPaths = async () => {
    const all = folders.list().map(({ id }) => folders.get(id)?.path);
    return Promise.all(all.filter(Boolean).map(realOf));
  };

  /** 同一个仓库的写操作一个接一个做，免得自己和自己抢锁。 */
  async function queued(key, work) {
    const before = queues.get(key);
    const mine = (async () => {
      await before?.catch(() => undefined);
      return work();
    })();
    queues.set(key, mine);
    try {
      return await mine;
    } finally {
      if (queues.get(key) === mine) queues.delete(key);
    }
  }

  async function metadataAt(directory) {
    const path = join(directory, '.git');
    const info = await lstat(path).catch(() => null);
    if (!info) return null;
    if (!info.isDirectory()) return 'elsewhere';
    return (await lstat(join(path, 'HEAD')).catch(() => null)) ? path : null;
  }

  /** `.git` 里也可能有指向别处的部分：工作树共用的仓库、链接出去的对象库。 */
  async function assertWhole(gitDir) {
    for (const item of await readdir(gitDir, { withFileTypes: true })) {
      if (item.name === 'commondir') throw failure('git_elsewhere');
      if (item.isSymbolicLink() && !inside(await realOf(join(gitDir, item.name)), gitDir))
        throw failure('git_elsewhere');
    }
  }

  /** 写操作都会改仓库里的 `.git`：仓库就在里层只读的共享里时，经外层也不能改。 */
  async function assertWritable(directory) {
    if (!(await folders.permissions()).writable(directory)) throw failure('read_only');
  }

  /** 从这个文件夹往上找它所在的仓库。仓库在共享之外，或 `.git` 放在别处时，说明原因，不去碰它。 */
  async function find(share, path, { write = false } = {}) {
    const { folder, absolute } = await files.directory(share, path, { write });
    for (let at = absolute; ; at = dirname(at)) {
      const gitDir = await metadataAt(at);
      if (gitDir === 'elsewhere' || (gitDir && !inside(at, folder.path))) throw failure('git_elsewhere');
      if (gitDir) {
        await assertWhole(gitDir);
        if (write) await assertWritable(at);
        return { folder, share, absolute, root: at, gitDir, path: relative(folder.path, at).split(sep).join('/') };
      }
      if (dirname(at) === at) break;
    }
    if (write) await assertWritable(absolute);
    return { folder, share, absolute, gitDir: null };
  }

  async function open(body, { write = false } = {}) {
    const found = await find(body.share, body.path, { write });
    if (!found.gitDir) throw failure('not_repository');
    const paths = await sharedPaths();
    const prepared = await prepareGit(env, paths, programs);
    /* `-C` 而不是进程的当前目录：Windows 会先在当前目录里找程序。 */
    const place = ['-C', found.root, '--no-pager', '--git-dir', found.gitDir, '--work-tree', found.root];
    const config = await readConfig(prepared, place, { timeoutMs: READ_MS, limit: OUTPUT_LIMIT });
    await assertOwnConfig(config, paths, found.gitDir, env.HOME ?? env.USERPROFILE);
    const runtime = guarded(prepared, config);
    const git = (args, { timeoutMs = READ_MS, limit = OUTPUT_LIMIT, ...options } = {}) =>
      runGit(runtime, [...place, ...args], { timeoutMs, limit, ...options });
    /** 只在退出码说明成功时返回输出。 */
    const read = async (args, options) => {
      const { code, stdout, stderr } = await git(args, options);
      if (code !== 0) throw failure(explain(stderr));
      return stdout;
    };
    const last = key => config.findLast(entry => entry.key === key)?.value;
    return { ...found, git, read, last, config };
  }

  const describeRepository = ({ path }) => ({ path });

  /** 不运行 Git：Finder 每进一个文件夹都要问，只看有没有 `.git` 和当前分支名。 */
  async function repository(body) {
    const found = await find(body.share, body.path);
    if (!found.gitDir) return { repository: null };
    const head = await readFile(join(found.gitDir, 'HEAD'), 'utf8').catch(() => '');
    const branch = /^ref: refs\/heads\/(?!\.invalid)(.+)$/mu.exec(head)?.[1] ?? null;
    return { repository: { ...describeRepository(found), branch } };
  }

  async function statusOf(repo, signal) {
    const text = await repo.read(
      ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--ignore-submodules=dirty'],
      { signal }
    );
    const status = readStatus(text);
    /* 正在写入的临时内容不算改动。 */
    status.rows = status.rows.filter(({ path }) => !path.split('/').some(name => name.startsWith(TEMPORARY)));
    const unfinished = await Promise.all(
      ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'].map(name =>
        lstat(join(repo.gitDir, name)).then(
          () => true,
          () => false
        )
      )
    );
    return { ...status, unfinished: unfinished.includes(true) || status.rows.some(({ conflict }) => conflict) };
  }

  /** 哪些文件要经过过滤程序（如 Git LFS）。`tree` 给出时按那次提交里的规则看。 */
  async function filtered(repo, paths, tree) {
    if (!paths.length) return new Set();
    const input = paths.map(path => `${path}\0`).join('');
    const source = tree ? [`--source=${tree}`] : [];
    const fields = (await repo.read(['check-attr', ...source, '-z', '--stdin', 'filter'], { input })).split('\0');
    const found = new Set();
    for (let index = 0; index + 2 < fields.length; index += 3)
      if (!['unspecified', 'unset'].includes(fields[index + 2])) found.add(fields[index]);
    return found;
  }

  const lockedPath = path => path.split('/').some(lockedName);

  /** 补上每个文件的版本，以及不能操作的原因：凭据、需要过滤程序，或里面是另一个仓库。 */
  async function describe(repo, rows) {
    const filters = await filtered(
      repo,
      rows.map(({ path }) => path)
    );
    return Promise.all(
      rows.map(async row => {
        const { path, from, index, worktree, conflict } = row;
        const nested = row.repository || path.endsWith('/');
        const entry = nested ? null : await files.entry(repo.share, joined(repo.path, path)).catch(() => null);
        const locked =
          lockedPath(path) ||
          (from !== undefined && lockedPath(from)) ||
          entry?.blocked === 'locked' ||
          (!entry && maybeKeyFile(path));
        const blocked =
          locked ? 'locked'
          : nested ? 'repository'
          : filters.has(path) ? 'filtered'
          : undefined;
        return {
          path,
          index,
          worktree,
          ...(from !== undefined && { from }),
          ...(conflict && { conflict }),
          ...(entry && { version: entry.version }),
          ...(blocked && { blocked })
        };
      })
    );
  }

  const remotesOf = repo =>
    new Set(
      repo.config.map(({ key }) => /^remote\.(.+)\.url$/u.exec(key)?.[1]).filter(name => name && name[0] !== '-')
    );

  /** 抓取用的远端：分支登记的，其次 `origin`，再其次唯一的那个。 */
  function remoteOf(repo, branch, chosen) {
    const remotes = remotesOf(repo);
    const wanted = chosen ?? (branch && repo.last(`branch.${branch}.remote`));
    if (wanted) return remotes.has(wanted) ? wanted : null;
    return (
      remotes.has('origin') ? 'origin'
      : remotes.size === 1 ? [...remotes][0]
      : null
    );
  }

  const pushRemoteOf = (repo, branch) =>
    remoteOf(repo, branch, repo.last(`branch.${branch}.pushremote`) ?? repo.last('remote.pushdefault'));

  async function status(repo, signal) {
    const found = await statusOf(repo, signal);
    const { head, branch, upstream, ahead, behind, unfinished, rows } = found;
    return {
      repository: { ...describeRepository(repo), branch },
      head,
      branch,
      upstream,
      ahead,
      behind,
      remote: remoteOf(repo, branch),
      unfinished,
      staged: stagedToken(found),
      changes: await describe(repo, rows.slice(0, MAX_CHANGES)),
      total: rows.length
    };
  }

  async function diff(repo, { file, staged = false, context = 3 }, signal) {
    if (typeof file !== 'string' || typeof staged !== 'boolean') throw failure('invalid');
    if (!Number.isSafeInteger(context) || context < 0 || context > MAX_CONTEXT) throw failure('invalid');
    const row = (await statusOf(repo, signal)).rows.find(({ path }) => path === file);
    if (!row || (staged ? row.index : row.worktree) === '.') throw failure('conflict');
    const [described] = await describe(repo, [row]);
    /* `.key` 可能是私钥，而且可能只在旧版本里是，所以一律不显示。 */
    if (described.blocked) throw failure(described.blocked === 'repository' ? 'unsupported' : described.blocked);
    if (maybeKeyFile(file)) throw failure('locked');
    const info = await lstat(join(repo.root, ...file.split('/'))).catch(() => null);
    if (info && info.size > DIFF_FILE_LIMIT) throw failure('too_large');
    const flags = [
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--submodule=short',
      '--ignore-submodules=dirty',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      `--unified=${context}`
    ];
    const target =
      row.worktree === '?' ? ['--no-index', '--', '/dev/null', file]
      : staged ? ['--cached', '--', ...(row.from ? [row.from] : []), file]
      : ['--', file];
    const { code, stdout, stderr } = await repo.git(['diff', ...flags, ...target], { signal, limit: PATCH_LIMIT });
    /* `--no-index` 有差异时退出码是 1。 */
    if (code > 1 || (code === 1 && row.worktree !== '?')) throw failure(explain(stderr));
    if (!/^Binary files .* differ$/mu.test(stdout)) return { patch: stdout, binary: false };
    /* 看不到内容，至少说明两边各有多大；没有这一边时为 `null`。 */
    const sizeOf = async object => {
      const size = await repo.git(['cat-file', '-s', object], { signal });
      return size.code === 0 ? Number(size.stdout) : null;
    };
    const before = row.worktree === '?' ? null : await sizeOf(staged ? `HEAD:${row.from ?? file}` : `:${file}`);
    const after = staged ? await sizeOf(`:${file}`) : (info?.size ?? null);
    return { patch: stdout, binary: true, sizes: [before, after] };
  }

  async function log(repo, { limit = 50, skip = 0 }, signal) {
    for (const value of [limit, skip]) if (!Number.isSafeInteger(value) || value < 0) throw failure('invalid');
    if (!limit || limit > 500) throw failure('invalid');
    if (!(await headOf(repo))) return { commits: [], more: false };
    const text = await repo.read(
      [
        'log',
        '-z',
        `--max-count=${limit + 1}`,
        `--skip=${skip}`,
        '--no-show-signature',
        '--no-color',
        '--encoding=UTF-8',
        '--format=%H%x00%an%x00%ae%x00%aI%x00%s'
      ],
      { signal }
    );
    const fields = text.split('\0');
    const commits = [];
    for (let index = 0; index + 4 < fields.length; index += 5) {
      const [id, author, email, date, subject] = fields.slice(index, index + 5);
      commits.push({ id, author, email, date, subject });
    }
    return { commits: commits.slice(0, limit), more: commits.length > limit };
  }

  async function headOf(repo) {
    const { code, stdout } = await repo.git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
    return code === 0 ? stdout.trim() : null;
  }

  async function branches(repo, _body, signal) {
    const text = await repo.read(['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads'], { signal });
    return { branches: text.split('\n').filter(Boolean) };
  }

  /** 取出桌面选的那几个文件现在的状态；状态已经变了就停下，让桌面重新看。 */
  async function chosen(repo, wanted, side) {
    if (!Array.isArray(wanted) || !wanted.length || wanted.length > MAX_FILES) throw failure('invalid');
    if (!wanted.every(path => typeof path === 'string')) throw failure('invalid');
    const current = await statusOf(repo);
    const byPath = new Map(current.rows.map(row => [row.path, row]));
    const rows = wanted.map(path => {
      const row = byPath.get(path);
      if (!row || row[side] === '.') throw failure('conflict');
      if (row.conflict) throw failure('unfinished');
      return row;
    });
    return { ...current, rows: await describe(repo, rows) };
  }

  const refuseBlocked = rows => {
    const reason = rows.find(({ blocked }) => blocked)?.blocked;
    if (reason) throw failure(reason === 'repository' ? 'unsupported' : reason);
  };
  const FROM_INPUT = ['--pathspec-from-file=-', '--pathspec-file-nul'];
  const listed = paths => paths.map(path => `${path}\0`).join('');
  const change = (repo, args, input) => repo.read(args, { input, timeoutMs: WRITE_MS });

  /**
   * Git 会改到磁盘上的哪一处：已有的文件夹按磁盘上的写法；遇到链接就停下，Git 会换掉它，不跟过去。
   * `made` 是会新建或换掉的每一层，上级文件夹不在时 Git 会一起建出来。
   * 一次核对可能有上万个文件，同一个文件夹只查一次。
   */
  function placesIn(root) {
    const known = new Map();
    async function resolve(path) {
      const cut = path.lastIndexOf('/');
      const parent = cut < 0 ? { place: root, directory: true } : await locate(path.slice(0, cut));
      const place = join(parent.place, path.slice(cut + 1));
      if (!parent.directory) return { place, made: [...parent.made, place] };
      const directory = Boolean((await lstat(place).catch(() => null))?.isDirectory());
      const real = directory ? await realpath(place) : place;
      return { place: real, directory, made: [real] };
    }
    function locate(path) {
      if (!known.has(path)) known.set(path, resolve(path));
      return known.get(path);
    }
    return locate;
  }

  /** 从仓库的根到这一处所在的文件夹，每一层都算。 */
  function foldersAbove(place, root) {
    const names = relative(root, dirname(place)).split(sep).filter(Boolean);
    return [root, ...names.map((_, index) => join(root, ...names.slice(0, index + 1)))];
  }

  /**
   * 接下来的改动不能落在里层只读的共享里。`deleted` 的要一直看到仓库的根：文件夹空了，Git 会一层层删上去。
   * `whole` 表示名单说不全，仓库里只要有只读的共享就停下。
   */
  async function assertOutside({ root }, rows, { whole = false } = {}) {
    const { writable, holds } = await folders.permissions();
    if (!holds(root)) return;
    if (whole) throw failure('read_only');
    const locate = placesIn(root);
    for (const { path, deleted } of rows) {
      const { place, made } = await locate(path);
      const touched = deleted ? foldersAbove(place, root) : made.map(at => dirname(at));
      if (made.some(holds) || !touched.every(writable)) throw failure('read_only');
    }
  }

  async function stage(repo, body) {
    const { rows } = await chosen(repo, body.files, 'worktree');
    refuseBlocked(rows);
    await change(repo, ['add', '--all', ...FROM_INPUT], listed(rows.map(({ path }) => path)));
  }

  async function unstage(repo, body) {
    const { rows } = await chosen(repo, body.files, 'index');
    /* 改名是「删旧的、加新的」两处改动，要一起退回。 */
    const paths = rows.flatMap(({ path, from, index }) => (index === 'R' ? [path, from] : [path]));
    await change(repo, ['reset', '--quiet', ...FROM_INPUT], listed(paths));
  }

  async function discard(repo, { files: wanted }) {
    if (!Array.isArray(wanted)) throw failure('invalid');
    const versions = new Map(wanted.map(item => [item?.path, item?.version]));
    const { rows, unfinished } = await chosen(repo, [...versions.keys()], 'worktree');
    if (unfinished) throw failure('unfinished');
    refuseBlocked(rows);
    /* 无法恢复，所以内容必须还是用户看到的那一份。 */
    for (const { path, version } of rows) if (version !== versions.get(path)) throw failure('conflict');
    await assertOutside(repo, rows);
    const tracked = rows.filter(({ worktree }) => worktree !== '?').map(({ path }) => path);
    if (tracked.length) await change(repo, ['restore', '--worktree', ...FROM_INPUT], listed(tracked));
    for (const { path, version, worktree } of rows)
      if (worktree === '?') await files.remove(repo.share, joined(repo.path, path), version);
  }

  async function commit(repo, { message, staged }) {
    if (typeof message !== 'string' || !message.trim() || Buffer.byteLength(message) > MESSAGE_LIMIT)
      throw failure('invalid');
    const current = await statusOf(repo);
    if (current.unfinished) throw failure('unfinished');
    if (!current.rows.some(row => row.staged)) throw failure('nothing');
    if (stagedToken(current) !== staged) throw failure('conflict');
    const flags = ['--quiet', '--no-verify', '--no-gpg-sign', '--cleanup=whitespace', '--file=-'];
    await change(repo, ['commit', ...flags], message);
  }

  /** 两次提交之间有差别的每一处，包括子模块：Git 会建出或删掉它的空文件夹，仓库里的设置也不能把它藏起来。 */
  async function differences(repo, from, target) {
    const flags = ['--raw', '-z', '--no-renames', '--no-ext-diff', '--ignore-submodules=dirty'];
    const fields = (await repo.read(['diff', ...flags, from, target, '--'])).split('\0');
    const rows = [];
    for (let index = 0; index + 1 < fields.length; index += 2) {
      const [before, after, , , state] = fields[index].slice(1).split(' ');
      const file = [before, after].some(mode => !['000000', '160000'].includes(mode));
      rows.push({ path: fields[index + 1], deleted: state === 'D', file });
    }
    return rows;
  }

  /**
   * 换到另一次提交之前核对它会改写的文件。有需要过滤程序的就停下，否则写出来的是没处理过的内容；
   * 会改到里层只读的共享时也停下。
   */
  async function assertReachable(repo, target) {
    const from = (await headOf(repo)) ?? (await repo.read(['hash-object', '-t', 'tree', '--stdin'])).trim();
    const rows = await differences(repo, from, target);
    const paths = rows.filter(({ file }) => file).map(({ path }) => path);
    for (const tree of [undefined, target]) if ((await filtered(repo, paths, tree)).size) throw failure('filtered');
    /* 只检出一部分文件的仓库，范围改过还没套用时，切换会连没有差别的文件一起增删。 */
    const whole = !/^(?:false|no|off|0|)$/iu.test(repo.last('core.sparsecheckout') ?? '');
    await assertOutside(repo, rows, { whole });
  }

  async function changeBranch(repo, { branch, create = false }) {
    if (!plainBranch(branch) || typeof create !== 'boolean') throw failure('invalid');
    if ((await repo.git(['check-ref-format', `refs/heads/${branch}`])).code !== 0) throw failure('invalid');
    if ((await statusOf(repo)).unfinished) throw failure('unfinished');
    const { code } = await repo.git(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
    if (create && code === 0) throw failure('exists');
    if (!create && code !== 0) throw failure('missing');
    if (!create) await assertReachable(repo, `refs/heads/${branch}`);
    const flags = ['--quiet', '--no-guess', '--no-recurse-submodules', '--no-overwrite-ignore'];
    await change(repo, ['switch', ...flags, ...(create ? ['--create'] : []), branch]);
  }

  /** 桌面看到的分支要还是当前分支，免得推送或拉取了另一个。 */
  async function currentBranch(repo, expected) {
    const current = await statusOf(repo);
    if (!current.branch || current.branch !== expected) throw failure('conflict');
    return current;
  }

  async function transfer(repo, remote, args, { signal, deadline }) {
    if (!remote) throw failure('no_remote');
    const stop = AbortSignal.any([signal, repo.folder.locked.signal]);
    return repo.git(args, { signal: stop, timeoutMs: deadline - Date.now() });
  }

  async function fetchFrom(repo, branch, options) {
    const remote = remoteOf(repo, branch);
    const flags = ['--quiet', '--no-recurse-submodules', '--no-auto-maintenance'];
    const { code, stderr } = await transfer(repo, remote, ['fetch', ...flags, remote], options);
    if (code !== 0) throw failure(explain(stderr));
  }

  async function fetchAll(repo, _body, options) {
    await fetchFrom(repo, (await statusOf(repo)).branch, options);
  }

  async function pull(repo, body, options) {
    const before = await currentBranch(repo, body.branch);
    if (before.unfinished) throw failure('unfinished');
    if (!before.upstream) throw failure('no_remote');
    await fetchFrom(repo, before.branch, options);
    const { ahead, behind } = await currentBranch(repo, body.branch);
    if (!behind) return;
    if (ahead) throw failure('diverged');
    const target = (await repo.read(['rev-parse', '--verify', '--quiet', '@{upstream}^{commit}'])).trim();
    await assertReachable(repo, target);
    if (options.signal.aborted) throw failure('cancelled');
    const flags = ['--ff-only', '--quiet', '--no-stat', '--no-autostash', '--no-verify', '--no-overwrite-ignore'];
    await change(repo, ['merge', ...flags, target]);
  }

  async function push(repo, body, options) {
    const { branch, head, upstream } = await currentBranch(repo, body.branch);
    if (!head) throw failure('nothing');
    const remote = pushRemoteOf(repo, branch);
    const own = remote === repo.last(`branch.${branch}.remote`);
    const merge = repo.last(`branch.${branch}.merge`);
    const ref = `refs/heads/${branch}`;
    /* 本地分支跟着另一个名字的远端分支时，不替用户决定推到哪里。 */
    if (own && merge && merge !== ref) throw failure('upstream_name');
    const flags = ['--porcelain', '--no-verify', '--no-signed', '--no-follow-tags', '--recurse-submodules=no'];
    if (!upstream) flags.push('--set-upstream');
    const args = ['push', ...flags, '--', remote, `${ref}:${ref}`];
    const { code, stdout, stderr } = await transfer(repo, remote, args, options);
    if (code === 0) return;
    if (/^!.*\[remote rejected\]/mu.test(stdout)) throw failure('rejected');
    if (/^!.*\[rejected\]/mu.test(stdout)) throw failure('diverged');
    throw failure(explain(stderr));
  }

  /** 先在旁边建好，再把 `.git` 整个放过来：中途失败不会留下半个仓库。 */
  async function init(body) {
    const { share, path } = body;
    const found = await find(share, path, { write: true });
    if (found.gitDir) throw failure('exists');
    const paths = await sharedPaths();
    const prepared = await prepareGit(env, paths, programs);
    const directory = found.absolute;
    if (await lstat(join(directory, '.git')).catch(() => null)) throw failure('exists');
    const limits = { timeoutMs: READ_MS, limit: OUTPUT_LIMIT };
    const temporary = join(directory, `${TEMPORARY}${randomUUID()}`);
    await mkdir(temporary);
    try {
      /* 这时还没有仓库，只有本人和系统的设置；默认分支名从这里来。 */
      const config = await readConfig(prepared, ['-C', temporary], limits);
      await assertOwnConfig(config, paths, join(temporary, '.git'), env.HOME ?? env.USERPROFILE);
      const { code, stderr } = await runGit(guarded(prepared, config), ['-C', temporary, 'init', '--quiet'], limits);
      if (code !== 0) throw failure(explain(stderr));
      await rename(join(temporary, '.git'), join(directory, '.git')).catch(error => {
        throw ['ENOTEMPTY', 'EEXIST'].includes(error.code) ? failure('exists') : error;
      });
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
    return status(await open(body));
  }

  /**
   * 编辑器要载入的文件（ADESK-US-224）：在仓库里时不含 Git 忽略的。
   * 那台电脑上的 Git 用不了时列出全部文件，`problem` 说明原因。
   */
  async function tree({ share, path, limit = MAX_TREE }, signal) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_TREE) throw failure('invalid');
    const plain = async problem => ({
      repository: null,
      ...(problem && { problem }),
      ...(await files.inventory(share, path, { limit, signal }))
    });
    const usable = await open({ share, path }).catch(error => {
      if (GIT_STATUS[error.code]) return error.code;
      throw error;
    });
    if (typeof usable === 'string') return plain(usable === 'not_repository' ? undefined : usable);
    /* 按真实路径算：请求里的大小写可能和磁盘上的不同，Git 会找不到。 */
    const prefix = relative(usable.root, usable.absolute).split(sep).join('/');
    const flags = ['-z', '--cached', '--others', '--exclude-standard'];
    const text = await usable.read(['ls-files', ...flags, '--', ...(prefix ? [prefix] : [])], { signal });
    /* 有冲突的文件在暂存区里有几份。 */
    const listed = [...new Set(text.split('\0'))]
      .filter(name => name && !name.split('/').some(part => part.startsWith(TEMPORARY)))
      .map(name => name.slice(prefix ? prefix.length + 1 : 0));
    const { repository: found } = await repository({ share, path });
    return { repository: found, ...(await files.inventory(share, path, { listed, limit, signal })) };
  }

  const fields = (body, ...allowed) => {
    const known = new Set(['share', 'path', ...allowed]);
    if (typeof body.path !== 'string' || !Object.keys(body).every(key => known.has(key))) throw failure('invalid');
  };
  const reading =
    (work, ...allowed) =>
    async ({ body, signal }) => {
      fields(body, ...allowed);
      return { body: await work(await open(body), body, signal) };
    };
  /** 写操作做完带回新的状态，桌面不用再问一次。 */
  const writing =
    (work, ...allowed) =>
    async ({ body, signal }) => {
      fields(body, ...allowed);
      const deadline = Date.now() + networkMs;
      const { gitDir } = await find(body.share, body.path, { write: true });
      if (!gitDir) throw failure('not_repository');
      return queued(gitDir, async () => {
        const repo = await open(body, { write: true });
        await work(repo, body, { signal, deadline });
        return { body: await status(await open(body)) };
      });
    };

  return {
    'POST tree': async ({ body, signal }) => {
      fields(body, 'limit');
      return { body: await tree(body, signal) };
    },
    'POST git/repository': async ({ body }) => {
      fields(body);
      return { body: await repository(body) };
    },
    'POST git/init': async ({ body }) => {
      fields(body);
      return { status: 201, body: await init(body) };
    },
    'POST git/status': reading((repo, _body, signal) => status(repo, signal)),
    'POST git/diff': reading(diff, 'file', 'staged', 'context'),
    'POST git/log': reading(log, 'limit', 'skip'),
    'POST git/branches': reading(branches),
    'POST git/stage': writing(stage, 'files'),
    'POST git/unstage': writing(unstage, 'files'),
    'POST git/discard': writing(discard, 'files'),
    'POST git/commit': writing(commit, 'message', 'staged'),
    'POST git/switch': writing(changeBranch, 'branch', 'create'),
    'POST git/fetch': writing(fetchAll),
    'POST git/pull': writing(pull, 'branch'),
    'POST git/push': writing(push, 'branch')
  };
}
