import { execFileSync } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  PINNED_REPOSITORIES,
  PLATFORM_COMMIT,
  PLATFORM_REPOSITORY,
  PLATFORM_STORY_INDEX
} from './app-requirements.mjs';
import { parseFrontmatter } from './requirements-consistency.mjs';

export { PLATFORM_COMMIT };

/**
 * 文档里钉在某个 aiao-io 仓库固定提交上的 Markdown 链接所指的路径（只认 `](…)`，去掉锚点、去重、排序）。
 *
 * @param texts 文档正文
 * @param repository aiao-io 下的仓库名（`aiao` 或 `rxdb`）
 * @param commit 链接钉住的 40 位提交 SHA
 */
export function linkedPaths(texts, repository, commit) {
  const pattern = new RegExp(
    `\\]\\(<?https://github\\.com/aiao-io/${repository}/(?:blob|tree)/${commit}/([^)>\\s#]+)`,
    'g'
  );
  const paths = texts.flatMap(text => [...text.matchAll(pattern)].map(match => decodeURIComponent(match[1])));
  return [...new Set(paths)].sort();
}

async function markdownUnder(dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const nested = await Promise.all(
    entries.map(entry =>
      entry.isDirectory() ? markdownUnder(path.join(dir, entry.name))
      : entry.name.endsWith('.md') ? [path.join(dir, entry.name)]
      : []
    )
  );
  return nested.flat();
}

function unquote(value) {
  if (value.startsWith('"')) return JSON.parse(value);
  if (value.startsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  return value;
}

/**
 * 从平台仓库（aiao-io/aiao）的故事文件生成镜像索引条目。
 *
 * @param files `requirements/stories/` 下的 Markdown 文件（仓库根相对路径与正文）
 * @param commit 生成地址时钉住的 40 位提交 SHA
 * @returns 按 ID 数字升序的 `{ id, title, path, url }` 列表；无 `US-XXX` id 的文件（模板、调研稿）不收录
 */
export function buildPlatformStoryIndex(files, commit) {
  return files
    .filter(file => !file.path.endsWith('.template.md'))
    .map(file => ({ file, fm: parseFrontmatter(file.text) ?? {} }))
    .filter(({ fm }) => /^US-\d+$/.test(fm.id ?? ''))
    .map(({ file, fm }) => ({
      id: fm.id,
      title: unquote(fm.title ?? ''),
      path: file.path,
      url: `https://github.com/aiao-io/${PLATFORM_REPOSITORY}/blob/${commit}/${file.path}`
    }))
    .sort((a, b) => Number(a.id.slice(3)) - Number(b.id.slice(3)));
}

function readStories(checkout, commit) {
  const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
  return git('ls-tree', '-r', '--name-only', commit, 'requirements/stories')
    .split('\n')
    .filter(file => file.endsWith('.md'))
    .map(file => ({ path: file, text: git('show', `${commit}:${file}`) }));
}

function missingIn(checkout, commit, targets) {
  return targets.filter(target => {
    try {
      execFileSync('git', ['-C', checkout, 'cat-file', '-e', `${commit}:${target}`], { stdio: 'ignore' });
      return false;
    } catch {
      return true;
    }
  });
}

/**
 * 核实并写出一个仓库的链接登记表。没给这个仓库的本地检出时不重新核实：文档里的路径必须都已登记过，
 * 写出的是原登记表里仍被引用的那部分（aiao-io/rxdb 的登记表钉在拆分前的归档提交上，只会变少）。
 */
async function registerLinks(root, texts, repository, checkout) {
  const { commit, registry } = PINNED_REPOSITORIES[repository];
  const linked = linkedPaths(texts, repository, commit);
  if (!checkout) {
    const known = new Set(JSON.parse(await readFile(path.join(root, registry), 'utf8')));
    const unknown = linked.filter(target => !known.has(target));
    if (unknown.length)
      throw new Error(
        `这些 aiao-io/${repository} 路径未登记，传 --${repository} <本地检出> 核实：\n${unknown.join('\n')}`
      );
  } else {
    const missing = missingIn(checkout, commit, linked);
    if (missing.length)
      throw new Error(`这些链接路径在 aiao-io/${repository}@${commit} 里不存在：\n${missing.join('\n')}`);
  }
  await writeFile(path.join(root, registry), `${JSON.stringify(linked, null, 2)}\n`);
  process.stdout.write(`✅ 登记 ${linked.length} 个被引用的 aiao-io/${repository} 路径 → ${registry}\n`);
}

const USAGE =
  '用法：node scripts/audit/platform-stories.mjs <aiao-io/aiao 本地检出> [提交 SHA] [--rxdb <aiao-io/rxdb 本地检出>]';

// 用法见 USAGE；提交缺省为 PLATFORM_COMMIT。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const rxdbFlag = args.indexOf('--rxdb');
  const rxdbCheckout = rxdbFlag === -1 ? undefined : args.splice(rxdbFlag, 2)[1];
  const [platformCheckout, commit = PLATFORM_COMMIT] = args;
  if (!platformCheckout || (rxdbFlag !== -1 && !rxdbCheckout)) throw new Error(USAGE);
  if (commit !== PLATFORM_COMMIT)
    throw new Error(`提交必须与 app-requirements.mjs 的 PLATFORM_COMMIT 一致（先改常量）：${commit}`);
  const root = path.resolve(import.meta.dirname, '../..');
  const index = buildPlatformStoryIndex(readStories(platformCheckout, commit), commit);
  await writeFile(path.join(root, PLATFORM_STORY_INDEX), `${JSON.stringify(index, null, 2)}\n`);
  process.stdout.write(`✅ 写入 ${index.length} 条平台故事 → ${PLATFORM_STORY_INDEX}\n`);
  // 登记表只收文档里实际引用、且用 git 核实在该提交里存在的路径；不存在就报错，不写入。
  const documents = [
    ...(await markdownUnder(path.join(root, 'requirements'))),
    ...(await markdownUnder(path.join(root, 'specs')))
  ];
  const texts = await Promise.all(documents.map(file => readFile(file, 'utf8')));
  await registerLinks(root, texts, PLATFORM_REPOSITORY, platformCheckout);
  await registerLinks(root, texts, 'rxdb', rxdbCheckout);
}
