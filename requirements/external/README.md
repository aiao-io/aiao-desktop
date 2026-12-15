# 外部需求引用

Aiao Desktop 于 2026-12-14 从 aiao-io/rxdb 单仓拆出。故事 frontmatter 里的 `capabilities: [rxdb:US-XXX]` 引用的是留在 rxdb 的平台故事，这些故事不在本仓库。

## rxdb-platform-stories.json

平台故事的镜像索引，每条为 `{ id, title, path, url }`，`url` 钉在 rxdb 发布 0.0.29 的提交 [`3e75ddd35`](https://github.com/aiao-io/rxdb/tree/3e75ddd35af44a056dc4794555642fde17c15e35/requirements/stories)。需求门禁（`pnpm nx run aiao-desktop:requirements-check`）只对照这份索引校验 `rxdb:US-XXX` 是否真实存在；索引缺失时门禁直接报错。

重新生成（需要一份 aiao-io/rxdb 的本地检出，提交缺省为上面的 SHA）：

```bash
node scripts/audit/rxdb-platform-stories.mjs ~/path/to/rxdb [40 位提交 SHA]
```

换提交时，把 `scripts/audit/rxdb-platform-stories.mjs` 里的 `RXDB_PLATFORM_COMMIT` 和需求文档里指向 rxdb 的链接一起改到新提交。

## 跨仓库链接

需求文档（`requirements/`，含模板、frontmatter、代码块）与规格（`specs/`，同样含模板）里出现的每一处 `github.com/aiao-io/<仓库>`、`www.github.com/aiao-io/<仓库>` 或 `raw.githubusercontent.com/aiao-io/<仓库>` 都会被检查，不论写法（行内链接、引用式、自动链接、裸地址、HTML、行内代码、代码块），也不论 GitHub 是否把它渲染成链接。检查在原文上逐处进行：先解码 HTML 字符实体、把 `\` 换成 `/`、解码百分号编码的字母数字，主机与 owner/repo 不分大小写、协议可有可无、多余的斜杠会被折叠，路径里出现 `.` 或 `..` 段直接报错。实现与测试见 `scripts/audit/aiao-github-references.mjs`。

指向文件的地址（`blob`、`tree`、`raw`、`blame`，或 `raw.githubusercontent.com`）必须钉在 40 位提交 SHA 上，例如 `https://github.com/aiao-io/rxdb/blob/3e75ddd35af44a056dc4794555642fde17c15e35/apps/aiao-vscode/README.md`；`blob/main` 这类分支地址会被拒绝，因为对方仓库演进后它们会悄悄指向别的内容或失效。只有 `.template.md` 允许把提交写成占位符（`<…>` 或 `XXX`）。页面地址只放行仓库根、`pull/<号>`（及其 `files`、`commits`、`checks` 子页）、`issues/<号>`、`commit/<40 位 SHA>`、`actions/runs/<号>`，其余一律报「无法识别」；URL 后面紧跟文字（例如 `pull/275，已合并`）时先加一个空格。

指向 aiao-io/rxdb 的文件引用还要满足两条：提交必须正好是上面的 `3e75ddd35`；路径必须登记在 `rxdb-linked-paths.json` 里。这份登记表由同一个生成脚本写出：它用和门禁相同的逐处扫描，收集 `requirements/` 与 `specs/` 里钉在该提交的全部 rxdb 文件引用（不论写法），逐条用 `git cat-file` 确认路径在该提交里存在，有一条不存在就报错、不写文件。新增或修改这类引用后重新跑一次生成脚本。
