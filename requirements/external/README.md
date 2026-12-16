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

需求文档（`requirements/`）与规格（`specs/`）里指向其他仓库文件（aiao-vscode、orbit、rxdb 演示应用等）的链接，统一写成钉在提交 SHA 上的 GitHub 地址，例如 `https://github.com/aiao-io/rxdb/blob/3e75ddd35af44a056dc4794555642fde17c15e35/apps/aiao-vscode/README.md`。门禁会拒绝 `blob/main` 这类分支链接，因为对方仓库演进后它们会悄悄指向别的内容或失效。

指向 aiao-io/rxdb 的链接还要满足两条：提交必须正好是上面的 `3e75ddd35`；路径必须登记在 `rxdb-linked-paths.json` 里。这份登记表由同一个生成脚本写出：它收集 `requirements/` 与 `specs/` 里全部 rxdb 链接，逐条用 `git cat-file` 确认路径在该提交里存在，有一条不存在就报错、不写文件。新增或修改这类链接后重新跑一次生成脚本。
