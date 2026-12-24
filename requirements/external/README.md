# 外部需求引用

Aiao Desktop 于 2026-12-14 从 aiao-io/rxdb 单仓拆出；平台随后迁到 aiao-io/aiao，从 0.0.30 起包名改为 `@aiao/rx*`。故事 frontmatter 里的 `capabilities: [rx:US-XXX]` 引用的是 aiao-io/aiao 的平台故事，这些故事不在本仓库。

## rx-platform-stories.json

平台故事的镜像索引，每条为 `{ id, title, path, url }`，`url` 钉在 aiao-io/aiao 发布 0.0.31 的提交 [`595bb8c`](https://github.com/aiao-io/aiao/tree/595bb8c7383fca991c764b31726fa9299261c511/requirements/stories)（tag `v0.0.31`）。需求门禁（`pnpm nx run aiao-desktop:requirements-check`）只对照这份索引校验 `rx:US-XXX` 是否真实存在；索引缺失时门禁直接报错。

重新生成（需要一份 aiao-io/aiao 的本地检出，提交缺省为上面的 SHA）：

```bash
node scripts/audit/platform-stories.mjs ~/path/to/aiao
```

换提交时，先改 `scripts/audit/app-requirements.mjs` 里的 `PLATFORM_COMMIT`，再把需求文档里指向 aiao-io/aiao 的链接一起改到新提交，最后跑上面的命令。

## 跨仓库链接

需求文档（`requirements/`）与规格（`specs/`）里指向其他仓库文件（aiao-vscode、orbit、平台故事等）的链接，统一写成钉在提交 SHA 上的 GitHub 地址，例如 `https://github.com/aiao-io/aiao/blob/595bb8c7383fca991c764b31726fa9299261c511/packages/orbit/README.md`。门禁会拒绝 `blob/main` 这类分支链接，因为对方仓库演进后它们会悄悄指向别的内容或失效。

两个仓库的链接还要满足登记规则：

| 仓库         | 必须钉在的提交                          | 登记表                   | 用途                                                                                  |
| ------------ | --------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------- |
| aiao-io/aiao | `595bb8c`（0.0.31）                     | `aiao-linked-paths.json` | 平台文件：平台故事与规范、`packages/orbit` 等                                         |
| aiao-io/rxdb | `3e75ddd35`（0.0.29，拆分前的最后发布） | `rxdb-linked-paths.json` | 已拆出、不在 aiao-io/aiao 里的产品（aiao-vscode、aiao-media、Admin 模板……）与历史记录 |

登记表由同一个生成脚本写出：它收集 `requirements/` 与 `specs/` 里这两个仓库的全部链接，aiao-io/aiao 的逐条用 `git cat-file` 确认路径在该提交里存在，有一条不存在就报错、不写文件。aiao-io/rxdb 的路径只在传了 `--rxdb ~/path/to/rxdb` 时重新核实；不传时文档里的路径必须已在登记表里，脚本只去掉不再被引用的条目。新增或修改这类链接后重新跑一次生成脚本。
