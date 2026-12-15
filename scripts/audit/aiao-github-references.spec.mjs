import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkAiaoReferences, rxdbReferencedPaths, scanAiaoReferences } from './aiao-github-references.mjs';

const COMMIT = '3e75ddd35af44a056dc4794555642fde17c15e35';
const OTHER = 'a'.repeat(40);
const LINKED = new Set(['README.md', 'apps/aiao-vscode/README.md', 'requirements/stories']);
const GOOD = `https://github.com/aiao-io/rxdb/blob/${COMMIT}/README.md`;
const MAIN = 'https://github.com/aiao-io/rxdb/blob/main/README.md';

const errorsOf = (text, { template = false, rel = 'doc.md' } = {}) =>
  checkAiaoReferences({ rel, text }, { commit: COMMIT, linkedPaths: LINKED, template });

/** 每条写法都必须被拦下（目标都是 blob/main、错的提交、未登记的路径或点段伪装）。 */
const MUST_FAIL = {
  行内链接: `[a](${MAIN})`,
  引用式定义: `[r]: ${MAIN}`,
  自动链接: `<${MAIN}>`,
  裸地址: `见 ${MAIN} 一节`,
  'HTML a href': `<a href="${MAIN}">x</a>`,
  'frontmatter 字段': `source: ${MAIN}`,
  'YAML 列表': `links:\n  - ${MAIN}`,
  行内代码: `\`${MAIN}\``,
  代码块: `\`\`\`\n${MAIN}\n\`\`\``,
  单引号标题: `[x](${MAIN} 'title')`,
  未闭合的方括号: `[见 ${MAIN}`,
  'details 里的裸地址': `<details>\n${MAIN}\n</details>`,
  'td 里的裸地址': `<table><tr><td>${MAIN}</td></tr></table>`,
  主机大写: 'https://GitHub.com/aiao-io/rxdb/blob/main/README.md',
  'owner 与 repo 大写': 'https://github.com/Aiao-io/RxDB/blob/main/README.md',
  '大写 repo 配别的 SHA': `https://github.com/aiao-io/RXDB/blob/${OTHER}/README.md`,
  'http://': 'http://github.com/aiao-io/rxdb/blob/main/README.md',
  'www.': 'https://www.github.com/aiao-io/rxdb/blob/main/README.md',
  协议相对: '//github.com/aiao-io/rxdb/blob/main/README.md',
  不带协议: 'github.com/aiao-io/rxdb/blob/main/README.md',
  'owner 与 repo 之间双斜杠': 'https://github.com/aiao-io//rxdb/blob/main/README.md',
  'repo 后的空段': 'https://github.com/aiao-io/rxdb//blob/main/README.md',
  'raw.githubusercontent.com': 'https://raw.githubusercontent.com/aiao-io/rxdb/main/README.md',
  '/raw/': 'https://github.com/aiao-io/rxdb/raw/main/README.md',
  '/blame/': 'https://github.com/aiao-io/rxdb/blame/main/README.md',
  '/commits/': 'https://github.com/aiao-io/rxdb/commits/main/README.md',
  点段伪装: 'https://github.com/aiao-io/rxdb/pull/1/../../blob/main/README.md',
  百分号编码的点段: 'https://github.com/aiao-io/rxdb/pull/1/%2e%2e/%2E%2E/blob/main/README.md',
  '非 ASCII 截断后跟点段': 'https://github.com/aiao-io/rxdb/pull/275中/../../blob/main/a.md',
  不带路径的分支: 'https://github.com/aiao-io/rxdb/tree/main',
  '数字实体编码的 href': `<a href="&#104;ttps://github.com/aiao-io/rxdb/blob/main/README.md">x</a>`,
  十六进制实体编码的斜杠: 'https:&#x2F;&#x2f;github.com&#x2F;aiao-io&#x2F;rxdb&#x2F;blob&#x2F;main&#x2F;README.md',
  命名实体编码的斜杠: 'https:&sol;&sol;github.com&sol;aiao-io&sol;rxdb&sol;blob&sol;main&sol;README.md',
  'href 开头带空白': `<a href=" ${MAIN}">x</a>`,
  反斜杠代替斜杠: 'https:\\\\github.com\\aiao-io\\rxdb\\blob\\main\\README.md',
  srcset: '<img srcset="https://github.com/aiao-io/rxdb/raw/main/logo.png 2x">',
  '百分号编码的 owner': 'https://github.com/%61iao-io/rxdb/blob/main/README.md',
  '百分号编码的 repo': 'https://github.com/aiao-io/%72xdb/blob/main/README.md',
  别的提交: `https://github.com/aiao-io/rxdb/blob/${OTHER}/README.md`,
  未登记的路径: `https://github.com/aiao-io/rxdb/blob/${COMMIT}/packages/orbit/README.md`,
  '别的 aiao-io 仓库钉分支': 'https://github.com/aiao-io/aiao-vscode/tree/main',
  徽章图片指向分支: `[![ci](https://raw.githubusercontent.com/aiao-io/rxdb/main/badge.svg)](${GOOD})`,
  'URL 后紧跟中文': 'https://github.com/aiao-io/rxdb/pull/275，已合并',
  模板占位符写在普通文档里: 'https://github.com/aiao-io/rxdb/blob/<sha>/README.md',
  'XXX 写在普通文档里': 'https://github.com/aiao-io/rxdb/blob/XXX/README.md'
};

for (const [name, text] of Object.entries(MUST_FAIL)) {
  test(`拦下：${name}`, () => {
    assert.equal(errorsOf(text).length, 1, `${name} 应报 1 条：${JSON.stringify(errorsOf(text))}`);
  });
}

/** 合法写法不误报。 */
const MUST_PASS = {
  钉住且已登记: GOOD,
  带锚点与查询: `${GOOD}#L10 与 ${GOOD}?plain=1`,
  已登记的目录: `https://github.com/aiao-io/rxdb/tree/${COMMIT}/requirements/stories`,
  '两个相邻的 pull 链接': '[#1](https://github.com/aiao-io/rxdb/pull/1)[#2](https://github.com/aiao-io/rxdb/pull/2)',
  仓库根:
    'https://github.com/aiao-io/rxdb 、https://github.com/aiao-io/rxdb#readme、https://github.com/aiao-io/rxdb?tab=readme',
  'clone 地址': 'git clone https://github.com/aiao-io/rxdb.git',
  'pull 子页':
    'https://github.com/aiao-io/rxdb/pull/12/files https://github.com/aiao-io/rxdb/pull/12/commits https://github.com/aiao-io/rxdb/pull/12/checks',
  'issue、commit、actions run': `https://github.com/aiao-io/rxdb/issues/3 https://github.com/aiao-io/rxdb/commit/${OTHER} https://github.com/aiao-io/rxdb/actions/runs/123`,
  'pull 链接后加空格再写中文': 'https://github.com/aiao-io/rxdb/pull/275 ，已合并',
  'rxdb-test 不当成 rxdb': `https://github.com/aiao-io/rxdb-test/blob/${OTHER}/README.md`,
  'notgithub.com 不扫': 'https://notgithub.com/aiao-io/rxdb/blob/main/README.md',
  '别的 aiao-io 仓库钉 SHA': `https://github.com/aiao-io/aiao-vscode/blob/${OTHER}/README.md`,
  括号里的链接: `（见 [说明](${GOOD})）`
};

for (const [name, text] of Object.entries(MUST_PASS)) {
  test(`放行：${name}`, () => {
    assert.deepEqual(errorsOf(text), []);
  });
}

test('一行里多处出现逐个判定，前一处不会吞掉后一处', () => {
  assert.equal(errorsOf(`${GOOD} ${MAIN} [b](${MAIN})`).length, 2);
  assert.equal(errorsOf(`[a](${GOOD})[b](${MAIN})`).length, 1);
});

test('报错带文件:行号、原文与修正提示', () => {
  const [error] = errorsOf(`第一行\n见 [a](${MAIN})`, { rel: 'stories/x.md' });
  assert.match(error, /^stories\/x\.md:2: /);
  assert.match(error, /必须固定到 40 位提交 SHA/);
  assert.ok(error.includes(MAIN), error);
});

test('点段、未识别页面与未登记路径各有对应提示', () => {
  assert.match(errorsOf('https://github.com/aiao-io/rxdb/pull/1/../../blob/main/a.md')[0], /\. 或 \.\. 段/);
  assert.match(errorsOf('https://github.com/aiao-io/rxdb/pull/275，已合并')[0], /无法识别.*加空格/);
  assert.match(
    errorsOf(`https://github.com/aiao-io/rxdb/blob/${OTHER}/README.md`)[0],
    new RegExp(`必须钉在 ${COMMIT}`)
  );
  assert.match(
    errorsOf(`https://github.com/aiao-io/rxdb/blob/${COMMIT}/packages/orbit/README.md`)[0],
    /packages\/orbit\/README\.md 未在 requirements\/external\/rxdb-linked-paths\.json 登记/
  );
});

test('模板文件允许占位符，普通文档不允许', () => {
  for (const text of [
    'https://github.com/aiao-io/rxdb/blob/<sha>/README.md',
    'https://github.com/aiao-io/rxdb/blob/XXX/README.md'
  ]) {
    assert.deepEqual(errorsOf(text, { template: true }), [], text);
    assert.equal(errorsOf(text).length, 1, text);
  }
  assert.equal(errorsOf(MAIN, { template: true }).length, 1, '模板里的分支链接照样拦下');
});

test('扫描结果给出仓库、行号与段（空段折叠、按段百分号解码）', () => {
  const [found] = scanAiaoReferences('x\n  https://github.com/aiao-io//RxDB//blob/main//a%20b.md#L1');
  assert.equal(found.line, 2);
  assert.equal(found.repo, 'rxdb');
  assert.deepEqual(found.segments, ['blob', 'main', 'a b.md']);
});

test('登记表收集每一种写法里钉在该提交的 rxdb 路径', () => {
  const text = [
    `[a](https://github.com/aiao-io/rxdb/blob/${COMMIT}/packages/orbit/README.md#桌面能力)`,
    `[b]: https://github.com/aiao-io/rxdb/tree/${COMMIT}/requirements/stories`,
    `\`https://github.com/aiao-io/rxdb/blob/${COMMIT}/apps/aiao-vscode/README.md\``,
    `https://raw.githubusercontent.com/aiao-io/rxdb/${COMMIT}/docs/a%20b.md`,
    `https://github.com/aiao-io/rxdb/blob/${OTHER}/skipped.md`,
    '[c](https://github.com/aiao-io/aiao-media/blob/main/README.md)',
    `[d](https://github.com/aiao-io/rxdb/blob/${COMMIT}/packages/orbit/README.md)`
  ].join('\n');
  assert.deepEqual(rxdbReferencedPaths([text], COMMIT), [
    'apps/aiao-vscode/README.md',
    'docs/a b.md',
    'packages/orbit/README.md',
    'requirements/stories'
  ]);
});
