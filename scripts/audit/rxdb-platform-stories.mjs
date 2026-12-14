import { execFileSync } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PLATFORM_STORY_INDEX, RXDB_LINKED_PATHS, RXDB_PLATFORM_COMMIT } from './app-requirements.mjs';
import { parseFrontmatter } from './requirements-consistency.mjs';

export { RXDB_PLATFORM_COMMIT };

/** 文档里钉在 {@link RXDB_PLATFORM_COMMIT} 的 rxdb Markdown 链接所指的路径（只认 `](…)`，去掉锚点、去重、排序）。 */
export function rxdbLinkedPaths(texts, commit = RXDB_PLATFORM_COMMIT) {
  const pattern = new RegExp(`\\]\\(<?https://github\\.com/aiao-io/rxdb/(?:blob|tree)/${commit}/([^)>\\s#]+)`, 'g');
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
 * 从 rxdb 的平台故事文件生成镜像索引条目。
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
      url: `https://github.com/aiao-io/rxdb/blob/${commit}/${file.path}`
    }))
    .sort((a, b) => Number(a.id.slice(3)) - Number(b.id.slice(3)));
}

function readStories(rxdbRepo, commit) {
  const git = (...args) => execFileSync('git', ['-C', rxdbRepo, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
  return git('ls-tree', '-r', '--name-only', commit, 'requirements/stories')
    .split('\n')
    .filter(file => file.endsWith('.md'))
    .map(file => ({ path: file, text: git('show', `${commit}:${file}`) }));
}

// 用法：node scripts/audit/rxdb-platform-stories.mjs <aiao-io/rxdb 本地检出> [提交 SHA]
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [rxdbRepo, commit = RXDB_PLATFORM_COMMIT] = process.argv.slice(2);
  if (!rxdbRepo)
    throw new Error('用法：node scripts/audit/rxdb-platform-stories.mjs <aiao-io/rxdb 本地检出> [提交 SHA]');
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`提交必须是 40 位 SHA：${commit}`);
  const root = path.resolve(import.meta.dirname, '../..');
  const index = buildPlatformStoryIndex(readStories(rxdbRepo, commit), commit);
  await writeFile(path.join(root, PLATFORM_STORY_INDEX), `${JSON.stringify(index, null, 2)}\n`);
  process.stdout.write(`✅ 写入 ${index.length} 条平台故事 → ${PLATFORM_STORY_INDEX}\n`);
  // 登记表只收文档里实际引用、且用 git 核实在该提交里存在的路径；不存在就报错，不写入。
  const documents = [
    ...(await markdownUnder(path.join(root, 'requirements'))),
    ...(await markdownUnder(path.join(root, 'specs')))
  ];
  const linked = rxdbLinkedPaths(await Promise.all(documents.map(file => readFile(file, 'utf8'))), commit);
  const missing = linked.filter(target => {
    try {
      execFileSync('git', ['-C', rxdbRepo, 'cat-file', '-e', `${commit}:${target}`], { stdio: 'ignore' });
      return false;
    } catch {
      return true;
    }
  });
  if (missing.length) throw new Error(`这些链接路径在 ${commit} 里不存在：\n${missing.join('\n')}`);
  await writeFile(path.join(root, RXDB_LINKED_PATHS), `${JSON.stringify(linked, null, 2)}\n`);
  process.stdout.write(`✅ 核实并登记 ${linked.length} 个被引用的 rxdb 路径 → ${RXDB_LINKED_PATHS}\n`);
}
