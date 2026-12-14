import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PLATFORM_STORY_INDEX } from './app-requirements.mjs';
import { parseFrontmatter } from './requirements-consistency.mjs';

/** 镜像索引的来源：aiao-io/rxdb 发布 0.0.29 的提交，拆分前 5 个产品与全部平台故事都在里面。 */
export const RXDB_PLATFORM_COMMIT = '3e75ddd35af44a056dc4794555642fde17c15e35';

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
  const index = buildPlatformStoryIndex(readStories(rxdbRepo, commit), commit);
  const target = path.resolve(import.meta.dirname, '../..', PLATFORM_STORY_INDEX);
  await writeFile(target, `${JSON.stringify(index, null, 2)}\n`);
  process.stdout.write(`✅ 写入 ${index.length} 条平台故事 → ${PLATFORM_STORY_INDEX}\n`);
}
