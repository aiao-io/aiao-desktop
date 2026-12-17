import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildPlatformStoryIndex, linkedPaths } from './audit/platform-stories.mjs';
import { checkRequirements } from './check-requirements.mjs';

const STORY = 'stories/desktop/ADESK-US-101-shell.md';
const PLATFORM_COMMIT = '555ccb5a68171c8db7c1cc2ae2eb78eb41c8a996';
const RXDB_COMMIT = '3e75ddd35af44a056dc4794555642fde17c15e35';

function platformStory(id, relative, title = id) {
  const file = `requirements/stories/${relative}`;
  return { id, title, path: file, url: `https://github.com/aiao-io/aiao/blob/${PLATFORM_COMMIT}/${file}` };
}

async function writeLinkedPaths(root, repository, paths) {
  const dir = path.join(root, 'requirements/external');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${repository}-linked-paths.json`), `${JSON.stringify(paths, null, 2)}\n`);
}

async function writePlatformIndex(root, stories) {
  const dir = path.join(root, 'requirements/external');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'rx-platform-stories.json'), `${JSON.stringify(stories, null, 2)}\n`);
}
const EPIC = 'epics/ADESK-EPIC-002.md';

async function fixture(t, { withWorkspace = true } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aiao-desktop-requirements-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  // 审计器分开解析应用目录与平台故事所在的工作区根，夹具用两个目录演示（本仓库里两者是同一个目录）。
  const appRoot = path.join(root, 'app');
  const requirements = path.join(appRoot, 'requirements');
  const put = async (relative, text) => {
    const file = path.join(requirements, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  };
  const edit = async (relative, change) =>
    put(relative, change(await readFile(path.join(requirements, relative), 'utf8')));
  await put(
    STORY,
    `---
id: ADESK-US-101
title: 桌面外壳
status: Backlog
priority: High
epic: ADESK-EPIC-002
created: 2026-11-12
updated: 2026-11-12
tags: [desktop]
dependsOn: []
capabilities: [rx:US-301]
---

# 用户故事：桌面外壳

## 验收标准

| # | 前置条件 | 操作 | 预期结果 | 状态 |
| --- | --- | --- | --- | --- |
| 1 | 正式构建 | 打开桌面 | 出现 Dock | ⬜ |
`
  );
  await put(
    EPIC,
    `---
id: ADESK-EPIC-002
status: Backlog
startDate: 2026-11-12
targetDate: TBD
owner: jimmy
---

# 桌面外壳

## 故事

- [ADESK-US-101](../${STORY})
`
  );
  await put('README.md', '# 需求\n\n[0/1 已交付]\n');
  await put(
    'status-overview.md',
    `# 状态

| 状态 | 数量 |
| --- | --- |
| ✅ Done | 0 |
| 🚧 In Progress | 0 |
| 👀 In Review | 0 |
| 📝 Backlog | 1 |
| 🚫 Blocked | 0 |
| **合计** | 1 |

## 进行中（0 条）

## 待评审（0 条）

- ⬜ [ADESK-US-101 桌面外壳](${STORY})
`
  );
  await put('roadmap.md', `# 路线\n\n- [ADESK-US-101](${STORY})\n`);
  if (!withWorkspace) return { appRoot, linkRoots: [], put, edit };
  // 平台故事在 aiao-io/aiao，本仓库只镜像一份按固定提交生成的 ID 索引。
  await writePlatformIndex(root, [platformStory('US-301', 'collaboration/US-301-version-control.md')]);
  await writeLinkedPaths(root, 'aiao', ['packages/orbit/README.md']);
  await writeLinkedPaths(root, 'rxdb', ['apps/aiao-vscode/README.md']);
  // 夹具没有 specs/；需要时单个用例自己建目录并传 linkRoots。
  return { appRoot, workspaceRoot: root, linkRoots: [], put, edit };
}

const errorsOf = async options => (await checkRequirements(options)).errors.join('\n');

test('当前产品需求目录通过结构门禁', async () => {
  assert.deepEqual((await checkRequirements()).errors, []);
});

test('ADESK 前缀的需求树通过', async t => {
  const options = await fixture(t);
  const { errors, counts } = await checkRequirements(options);
  assert.deepEqual(errors, []);
  assert.equal(counts.total, 1);
});

test('默认按仓库根解析平台故事引用', async t => {
  const { appRoot, linkRoots } = await fixture(t, { withWorkspace: false });
  assert.deepEqual((await checkRequirements({ appRoot, linkRoots })).errors, []);
});

test('Web Desktop 的 DESKTOP 前缀故事被拒绝', async t => {
  const options = await fixture(t);
  await options.edit(STORY, text => text.replace('id: ADESK-US-101', 'id: DESKTOP-US-101'));
  assert.match(await errorsOf(options), /story id 格式无效/);
});

test('其他产品前缀的史诗被拒绝', async t => {
  const options = await fixture(t);
  await options.edit(EPIC, text => text.replace('id: ADESK-EPIC-002', 'id: MODEL-EPIC-002'));
  assert.match(await errorsOf(options), /epic id 格式无效/);
});

test('Done 故事的 AC 必须全部通过', async t => {
  const options = await fixture(t);
  await options.edit(STORY, text => text.replace('status: Backlog', 'status: Done'));
  assert.match(await errorsOf(options), /Done 故事 AC#1 必须全部 ✅/);
});

test('指向不存在文件的链接被拒绝', async t => {
  const options = await fixture(t);
  await options.edit('README.md', text => `${text}\n见 [旧位置](../../apps/aiao-desktop/README.md)。\n`);
  assert.match(await errorsOf(options), /链接目标不存在/);
});

test('跨仓库链接指向固定提交的 GitHub 地址时通过', async t => {
  const options = await fixture(t);
  const archived = `https://github.com/aiao-io/rxdb/blob/${RXDB_COMMIT}/apps/aiao-vscode/README.md`;
  const platform = `https://github.com/aiao-io/aiao/blob/${PLATFORM_COMMIT}/packages/orbit/README.md#桌面能力`;
  await options.edit('README.md', text => `${text}\n见 [aiao-vscode](${archived}) 与 [orbit](${platform})。\n`);
  assert.deepEqual((await checkRequirements(options)).errors, []);
});

test('指向 aiao-io 仓库分支而不是固定提交的链接被拒绝', async t => {
  const options = await fixture(t);
  await options.edit(
    'README.md',
    text => `${text}\n见 [orbit](https://github.com/aiao-io/aiao/blob/main/packages/orbit/README.md)。\n`
  );
  assert.match(await errorsOf(options), /必须固定到 40 位提交 SHA/);
});

test('镜像索引里没有的平台故事被拒绝', async t => {
  const options = await fixture(t);
  await options.edit(STORY, text => text.replace('capabilities: [rx:US-301]', 'capabilities: [rx:US-999]'));
  assert.match(await errorsOf(options), /capabilities rx:US-999 必须引用存在的 rx:US-XXX 平台故事/);
});

test('改名前的 rxdb: 能力前缀被拒绝', async t => {
  const options = await fixture(t);
  await options.edit(STORY, text => text.replace('capabilities: [rx:US-301]', 'capabilities: [rxdb:US-301]'));
  assert.match(await errorsOf(options), /capabilities rxdb:US-301 必须引用存在的 rx:US-XXX 平台故事/);
});

test('平台故事索引缺失时明确报错，不退回扫描本仓库故事', async t => {
  const options = await fixture(t);
  await rm(path.join(options.workspaceRoot, 'requirements/external'), { recursive: true });
  assert.match(await errorsOf(options), /缺少平台故事索引 requirements\/external\/rx-platform-stories\.json/);
});

test('仓库内的平台故事索引按固定提交生成且条目完整', async () => {
  const file = path.resolve(import.meta.dirname, '../requirements/external/rx-platform-stories.json');
  const stories = JSON.parse(await readFile(file, 'utf8'));
  assert.ok(stories.length > 0);
  for (const story of stories) {
    assert.match(story.id, /^US-\d+$/);
    assert.ok(story.title, `${story.id} 缺少 title`);
    assert.match(story.path, /^requirements\/stories\/.+\.md$/);
    assert.equal(story.url, `https://github.com/aiao-io/aiao/blob/${PLATFORM_COMMIT}/${story.path}`);
  }
  assert.equal(new Set(stories.map(story => story.id)).size, stories.length);
});

test('平台故事索引只收录带 US-XXX id 的故事，并按固定提交生成地址', () => {
  const index = buildPlatformStoryIndex(
    [
      { path: 'requirements/stories/core/US-102-query.md', text: '---\nid: US-102\ntitle: "查询: 响应式"\n---\n' },
      { path: 'requirements/stories/core/US-101-entity.md', text: '---\nid: US-101\ntitle: 实体\n---\n' },
      { path: 'requirements/stories/story.template.md', text: '---\nid: US-XXX\ntitle: 模板\n---\n' },
      { path: 'requirements/stories/adapter/feasibility.md', text: '# 调研\n' }
    ],
    PLATFORM_COMMIT
  );
  assert.deepEqual(index, [
    platformStory('US-101', 'core/US-101-entity.md', '实体'),
    platformStory('US-102', 'core/US-102-query.md', '查询: 响应式')
  ]);
});

test('平台故事索引读不了（不是缺失）时原样报出原始错误', async t => {
  const options = await fixture(t);
  const index = path.join(options.workspaceRoot, 'requirements/external/rx-platform-stories.json');
  await rm(index);
  await mkdir(index);
  await assert.rejects(checkRequirements(options), { code: 'EISDIR' });
});

test('钉住的 aiao 链接必须用平台索引那个提交，不能是别的 SHA', async t => {
  const options = await fixture(t);
  const url = `https://github.com/aiao-io/aiao/blob/${RXDB_COMMIT}/packages/orbit/README.md`;
  await options.edit('README.md', text => `${text}\n见 [orbit](${url})。\n`);
  assert.match(await errorsOf(options), new RegExp(`aiao-io/aiao 链接必须钉在 ${PLATFORM_COMMIT}`));
});

test('钉住的 aiao 链接路径必须登记在核实过的 aiao-linked-paths.json 里', async t => {
  const options = await fixture(t);
  const url = `https://github.com/aiao-io/aiao/blob/${PLATFORM_COMMIT}/apps/aiao-vscode/README.md`;
  await options.edit('README.md', text => `${text}\n见 [aiao-vscode](${url})。\n`);
  assert.match(
    await errorsOf(options),
    /apps\/aiao-vscode\/README\.md 未在 requirements\/external\/aiao-linked-paths\.json 登记/
  );
});

test('钉住的 rxdb 链接必须用拆分前的归档提交，不能是别的 SHA', async t => {
  const options = await fixture(t);
  const url = `https://github.com/aiao-io/rxdb/blob/${'a'.repeat(40)}/apps/aiao-vscode/README.md`;
  await options.edit('README.md', text => `${text}\n见 [aiao-vscode](${url})。\n`);
  assert.match(await errorsOf(options), new RegExp(`aiao-io/rxdb 链接必须钉在 ${RXDB_COMMIT}`));
});

test('钉住的 rxdb 链接路径必须登记在核实过的 rxdb-linked-paths.json 里', async t => {
  const options = await fixture(t);
  const url = `https://github.com/aiao-io/rxdb/blob/${RXDB_COMMIT}/aiao-vscode/README.md`;
  await options.edit('README.md', text => `${text}\n见 [aiao-vscode](${url})。\n`);
  assert.match(
    await errorsOf(options),
    /aiao-vscode\/README\.md 未在 requirements\/external\/rxdb-linked-paths\.json 登记/
  );
});

test('specs/ 下的文档同样检查链接', async t => {
  const options = await fixture(t);
  const file = path.join(options.appRoot, 'specs/001-demo/spec.md');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '# 规格\n\n见 [orbit](../../../packages/orbit/README.md)。\n');
  assert.match(await errorsOf({ ...options, linkRoots: ['specs'] }), /specs\/001-demo\/spec\.md: 链接目标不存在/);
});

test('固定链接登记表按仓库从文档里收集被引用的路径', () => {
  const text = [
    `[a](https://github.com/aiao-io/aiao/blob/${PLATFORM_COMMIT}/packages/orbit/README.md#桌面能力)`,
    `[b](https://github.com/aiao-io/aiao/tree/${PLATFORM_COMMIT}/requirements/stories)`,
    '[c](https://github.com/aiao-io/aiao-media/blob/main/README.md)',
    `[d](https://github.com/aiao-io/aiao/blob/${PLATFORM_COMMIT}/packages/orbit/README.md)`,
    `[e](https://github.com/aiao-io/rxdb/blob/${RXDB_COMMIT}/apps/aiao-vscode/README.md)`
  ].join('\n');
  assert.deepEqual(linkedPaths([text], 'aiao', PLATFORM_COMMIT), ['packages/orbit/README.md', 'requirements/stories']);
  assert.deepEqual(linkedPaths([text], 'rxdb', RXDB_COMMIT), ['apps/aiao-vscode/README.md']);
});
