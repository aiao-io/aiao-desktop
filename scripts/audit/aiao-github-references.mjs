/**
 * 需求文档里指向 aiao-io 仓库的 GitHub 地址：在原文上逐处扫描，fail closed。
 *
 * 不判断这段文字会不会被 GitHub 渲染成链接（引用式、自动链接、裸地址、HTML、frontmatter、行内代码、代码块一律算），
 * 只看每一处 `github.com/aiao-io/<repo>`、`www.github.com/…`、`raw.githubusercontent.com/aiao-io/<repo>` 指向什么：
 * 文件引用（blob / tree / raw / blame，或 raw.githubusercontent.com）必须钉在 40 位提交 SHA 上；aiao-io/rxdb 还必须正好是
 * 平台索引那个提交、路径登记在 rxdb-linked-paths.json 里。页面地址只放行仓库根、pull、issue、commit、actions run，
 * 其余一律报「无法识别」。
 */

/** 生成 ASCII 字符的 HTML 命名实体（伪装 URL 只用得到这些；非 ASCII 的命名实体不解码，原样留在段里照样对不上登记表）。 */
const NAMED_ENTITIES = {
  Tab: '\t',
  NewLine: '\n',
  excl: '!',
  quot: '"',
  QUOT: '"',
  num: '#',
  dollar: '$',
  percnt: '%',
  amp: '&',
  AMP: '&',
  apos: "'",
  lpar: '(',
  rpar: ')',
  ast: '*',
  midast: '*',
  plus: '+',
  comma: ',',
  period: '.',
  sol: '/',
  colon: ':',
  semi: ';',
  lt: '<',
  LT: '<',
  equals: '=',
  gt: '>',
  GT: '>',
  quest: '?',
  commat: '@',
  lsqb: '[',
  lbrack: '[',
  bsol: '\\',
  rsqb: ']',
  rbrack: ']',
  Hat: '^',
  lowbar: '_',
  UnderBar: '_',
  grave: '`',
  DiacriticalGrave: '`',
  lcub: '{',
  lbrace: '{',
  verbar: '|',
  vert: '|',
  VerticalLine: '|',
  rcub: '}',
  rbrace: '}'
};
/** HTML 允许不带分号的旧式实体。 */
const LEGACY_ENTITIES = new Set(['amp', 'AMP', 'lt', 'LT', 'gt', 'GT', 'quot', 'QUOT']);
const ENTITY = /&(?:#(\d+);?|#[xX]([0-9a-fA-F]+);?|([A-Za-z][A-Za-z0-9]*)(;?))/g;
const UNRESERVED = /[A-Za-z0-9\-._~]/;
const HOSTS = ['raw.githubusercontent.com', 'www.github.com', 'github.com'];
const OWNER_REPO = /\/+aiao-io\/+([a-z0-9._-]+)/y;
/** 段的边界：`/` 之外的这些字符结束整条路径（P 补充：段内允许非 ASCII 与 `%`）。 */
const BOUNDARY = /[\s?#<>"'`()[\]{}|]/;
const FILE_VIEWS = new Set(['blob', 'tree', 'raw', 'blame']);
const PULL_PAGES = new Set(['files', 'commits', 'checks']);
const SHA = /^[0-9a-f]{40}$/i;
const DIGITS = /^\d+$/;

export const RXDB_LINKED_PATHS_FILE = 'requirements/external/rxdb-linked-paths.json';

function decodeEntity(match, decimal, hex, name, semicolon) {
  if (decimal || hex) {
    const code = Number.parseInt(decimal ?? hex, decimal ? 10 : 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  }
  if (!Object.hasOwn(NAMED_ENTITIES, name)) return match;
  return semicolon || LEGACY_ENTITIES.has(name) ? NAMED_ENTITIES[name] : match;
}

/** 预处理一行：解码 HTML 字符实体、`\` 换成 `/`、把编码成 `%XX` 的 ASCII 字母数字与 `-._~` 解码回原字符。 */
export function normalizeLine(line) {
  return line
    .replace(ENTITY, decodeEntity)
    .replaceAll('\\', '/')
    .replace(/%([0-9a-fA-F]{2})/g, (match, hex) => {
      const char = String.fromCharCode(Number.parseInt(hex, 16));
      return UNRESERVED.test(char) ? char : match;
    });
}

function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function hostAt(lower, index) {
  if (index > 0 && /[a-z0-9.-]/.test(lower[index - 1])) return null;
  return HOSTS.find(host => lower.startsWith(host, index)) ?? null;
}

/** 从仓库名之后读路径段：空段折叠，读到边界字符为止；返回段与停下处的字符。 */
function readSegments(text, start) {
  const segments = [];
  let index = start;
  if (text[index] !== '/') return { segments, stop: text[index] ?? '' };
  while (index < text.length) {
    if (text[index] === '/') {
      index++;
      continue;
    }
    if (BOUNDARY.test(text[index])) break;
    let end = index;
    while (end < text.length && text[end] !== '/' && !BOUNDARY.test(text[end])) end++;
    segments.push(text.slice(index, end));
    index = end;
  }
  return { segments: segments.map(decodeSegment), stop: text[index] ?? '' };
}

/**
 * 找出文本里每一处指向 aiao-io 仓库的 GitHub 地址（按位置逐个独立匹配，不区分大小写）。
 *
 * @returns `{ line, source, host, repo, segments, stop }` 列表：`line` 从 1 起，`source` 是原文那一行，
 *   `repo` 小写且去掉 `.git`，`segments` 是百分号解码后的路径段，`stop` 是路径停下处的字符
 */
export function scanAiaoReferences(text) {
  const found = [];
  text.split('\n').forEach((source, offset) => {
    const normalized = normalizeLine(source);
    const lower = normalized.toLowerCase();
    for (let index = 0; index < lower.length; index++) {
      const host = hostAt(lower, index);
      if (!host) continue;
      OWNER_REPO.lastIndex = index + host.length;
      const match = OWNER_REPO.exec(lower);
      if (!match) continue;
      const { segments, stop } = readSegments(normalized, OWNER_REPO.lastIndex);
      found.push({ line: offset + 1, source, host, repo: match[1].replace(/\.git$/, ''), segments, stop });
      index += host.length - 1;
    }
  });
  return found;
}

const UNPINNED =
  '必须固定到 40 位提交 SHA（分支名会随对方仓库演进而失效）：写成 blob/<SHA>/路径，aiao-io/rxdb 用平台索引的提交';
const UNRECOGNIZED =
  '无法识别的地址：文件引用钉 SHA（blob/<SHA>/路径）；页面只放行仓库根、pull/<号>[/files|commits|checks]、issues/<号>、commit/<40 位 SHA>、actions/runs/<号>；URL 后面紧跟文字时先加空格';

function isPlaceholder(reference, ref, template) {
  return template && (ref === 'XXX' || (ref === undefined && reference.stop === '<'));
}

function judgeFile(reference, offset, { commit, linkedPaths, template }) {
  const ref = reference.segments[offset];
  if (isPlaceholder(reference, ref, template)) return null;
  if (ref === undefined || !SHA.test(ref)) return UNPINNED;
  if (reference.repo !== 'rxdb') return null;
  if (ref.toLowerCase() !== commit) return `aiao-io/rxdb 链接必须钉在 ${commit}`;
  const file = reference.segments.slice(offset + 1).join('/');
  if (file && !linkedPaths.has(file))
    return `${file} 未在 ${RXDB_LINKED_PATHS_FILE} 登记（用 scripts/audit/rxdb-platform-stories.mjs 核实后生成）`;
  return null;
}

function isAllowedPage([kind, id, page, ...rest]) {
  if (kind === 'pull')
    return DIGITS.test(id ?? '') && rest.length === 0 && (page === undefined || PULL_PAGES.has(page));
  if (kind === 'issues') return DIGITS.test(id ?? '') && page === undefined;
  if (kind === 'commit') return SHA.test(id ?? '') && page === undefined;
  if (kind === 'actions') return id === 'runs' && DIGITS.test(page ?? '') && rest.length === 0;
  return false;
}

function judge(reference, options) {
  const { segments } = reference;
  if (segments.length === 0) return null;
  if (segments.some(segment => segment === '.' || segment === '..')) return '路径里不能有 . 或 .. 段（点段伪装）';
  if (reference.host === 'raw.githubusercontent.com') return judgeFile(reference, 0, options);
  if (FILE_VIEWS.has(segments[0])) return judgeFile(reference, 1, options);
  return isAllowedPage(segments) ? null : UNRECOGNIZED;
}

/**
 * 检查一份文档里每一处 aiao-io 仓库地址。
 *
 * @param doc `{ rel, text }`：报错用的相对路径与原文
 * @param options.commit aiao-io/rxdb 必须钉住的提交（40 位小写）
 * @param options.linkedPaths 已用 git 核实、允许引用的 rxdb 路径
 * @param options.template 模板文件：ref 允许写成占位符（`<…>` 或 `XXX`）
 * @returns `文件:行号: 说明 → 原文` 形式的错误列表
 */
export function checkAiaoReferences(doc, { commit, linkedPaths, template = false }) {
  return scanAiaoReferences(doc.text).flatMap(reference => {
    const problem = judge(reference, { commit, linkedPaths, template });
    return problem ? [`${doc.rel}:${reference.line}: ${problem} → ${reference.source.trim()}`] : [];
  });
}

/** 文档里钉在 `commit` 的 aiao-io/rxdb 文件引用所指的路径（每一种写法都收，去重、排序）；生成登记表用。 */
export function rxdbReferencedPaths(texts, commit) {
  const paths = texts.flatMap(text =>
    scanAiaoReferences(text).flatMap(reference => {
      if (reference.repo !== 'rxdb' || reference.segments.some(segment => segment === '.' || segment === '..'))
        return [];
      const offset =
        reference.host === 'raw.githubusercontent.com' ? 0
        : FILE_VIEWS.has(reference.segments[0]) ? 1
        : -1;
      if (offset < 0 || reference.segments[offset]?.toLowerCase() !== commit) return [];
      const file = reference.segments.slice(offset + 1).join('/');
      return file ? [file] : [];
    })
  );
  return [...new Set(paths)].sort();
}
