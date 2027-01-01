# 共享文件夹接口（v1）

用脚本列出、读取和修改另一台电脑上共享出来的文件夹。网页桌面用的是同一套接口。需求见 [ADESK-US-223](../../requirements/stories/application/ADESK-US-223-remote-folder-sharing-and-sync.md)，下面第 2～5 节的命令由 [shared-docs.spec.mjs](src/core/shared-docs.spec.mjs) 在每次测试时原样执行。

## 1. 共享文件夹

在 Mac 上装了 Mica 时，在它的「远程文件夹」页添加，见[如何共享文件夹](README.md#如何共享文件夹)。第 2 节里的端口、配对码和来源改用 Mica「配对」页上的：端口默认 4414，配对码长期有效，来源默认 `https://desktop.aiao.io`。

没有 Mica 时，在存放文件的那台电脑上，从仓库根启动网关：

```zsh
AIAO_DESKTOP_ORIGIN=http://127.0.0.1:4411 \
AIAO_SHARED_FOLDERS="$HOME/Documents/参考资料" \
AIAO_SHARED_FOLDERS_WRITABLE="$HOME/Projects/app" \
node apps/gateway/operator-cli.mjs
```

- `AIAO_SHARED_FOLDERS` 只读，`AIAO_SHARED_FOLDERS_WRITABLE` 可读写。多个文件夹用 `:` 分隔（Windows 用 `;`）。只设一个也可以，不需要模型密钥。
- 可读写意味着对方能改这个文件夹里将来会运行的代码，只给自己用。
- 磁盘根目录、主目录本身、资源库、系统目录和 `.git`、`.ssh` 这类文件夹不能共享，启动时会说明是哪一个。

终端会显示端口和一次性配对码，配对码 60 秒内有效，按回车换新的。

## 2. 配对

```sh
GATEWAY="http://127.0.0.1:${PORT:?填终端显示的端口}"
ORIGIN="http://127.0.0.1:4411"
HEADERS="$(mktemp)"
printf 'Origin: %s\nAuthorization: Bearer %s\n' "$ORIGIN" "${CODE:?填终端显示的配对码}" > "$HEADERS"
TOKEN="$(curl -fsS -X POST -H "@$HEADERS" "$GATEWAY/pair" | sed 's/.*"token":"\([^"]*\)".*/\1/')"
printf 'Origin: %s\nAuthorization: Bearer %s\n' "$ORIGIN" "$TOKEN" > "$HEADERS"
```

- `Origin` 必须与启动时的 `AIAO_DESKTOP_ORIGIN`，或 Mica 里「允许配对的桌面」完全一致，否则返回 403。
- 凭据一小时后过期。放在请求头文件里，不要写进网址，也不要写在命令行参数里。
- 一个网关同一时间只接受一个配对：脚本配对后，正在使用的桌面会断开，反过来也一样。

## 3. 列出

```sh
API="$GATEWAY/files/v1"
curl -fsS -H "@$HEADERS" "$API/shares"
SHARE="$(curl -fsS -H "@$HEADERS" "$API/shares" | sed 's/.*"shares":\[{"id":"\([^"]*\)".*/\1/')"
curl -fsS -G -H "@$HEADERS" --data-urlencode "share=$SHARE" --data-urlencode "path=" "$API/entries"
```

`SHARE` 取的是第一个共享。`path` 是共享里的相对路径，用 `/` 分隔，空串表示共享文件夹本身。每次只列一层，每个条目有这些字段：

| 字段        | 说明                                                                                                             |
| ----------- | ---------------------------------------------------------------------------------------------------------------- |
| `id`        | 条目标识。同一路径换成另一个文件后会变                                                                           |
| `path`      | 共享里的相对路径；`parent` 和 `name` 是它的两部分                                                                |
| `kind`      | `file`、`directory` 或 `other`                                                                                   |
| `size`      | 字节数                                                                                                           |
| `modified`  | 修改时间，Unix 毫秒                                                                                              |
| `created`   | 创建时间，Unix 毫秒                                                                                              |
| `updatedAt` | 内容或属性最后一次变化的时刻，用来判断要不要重新取；不受「保留旧修改时间」的复制影响                             |
| `version`   | 版本，读写时核对用                                                                                               |
| `link`      | 为 `true` 时是符号链接，其余字段描述它指向的内容                                                                 |
| `blocked`   | 读不到内容的原因：`locked` 凭据文件或 `.git`，`outside` 指向共享之外，`missing` 链接失效，`special` 不是普通文件 |

一次最多返回 10,000 条，可以用 `limit` 调小。还有更多时响应里带 `next`，把它作为 `after` 再请求一次。

## 4. 写入和读取

```sh
put() { curl -sS -o "$BODY" -w '%{http_code}\n' -X PUT -H "@$HEADERS" "$@"; }
BODY="$(mktemp)"
FILE="$API/content?share=$SHARE&path=hello.txt"

printf 'hello\n' | put -H 'If-None-Match: *' --data-binary @- "$FILE" # 201：新建
VERSION="$(sed 's/.*"version":"\([^"]*\)".*/\1/' "$BODY")"
printf 'hello again\n' | put -H "If-Match: \"$VERSION\"" --data-binary @- "$FILE" # 200：改好了
curl -fsS -H "@$HEADERS" "$FILE"
```

- 写入必须带 `If-Match`（读到的版本，外面有双引号）或 `If-None-Match: *`（新建）。都不带返回 428。
- 内容先写进同一文件夹里的临时文件，收全了才换上去。中途断开时原文件不变。权限位保留，另一处硬链接的内容不受影响。
- 可以带 `Aiao-Content-Sha256`（内容的 SHA-256，十六进制小写），收到的内容不一致时返回 422，不写入。
- 路径里有中文、空格或 `&` 时要先做网址编码。
- 读取支持 `Range` 分段；带 `If-None-Match: "<版本>"` 时，没变就返回 304。

## 5. 处理冲突

用旧版本写入，得到 412 和 `{"error":"conflict"}`，远程内容不变：

```sh
printf 'stale\n' | put -H "If-Match: \"$VERSION\"" --data-binary @- "$FILE" # 412：远程已经改过
cat "$BODY"
```

重新列出这个文件夹，拿到新的 `version`，看过远程的新内容，再决定覆盖还是另存一份。

## 6. 全部接口

前缀 `/files/v1/`。`POST` 的请求体是 JSON，都要带 `share`。`path` 和 `to` 都是同一个共享里的相对路径。

| 请求               | 请求内容                             | 结果                                                               |
| ------------------ | ------------------------------------ | ------------------------------------------------------------------ |
| `GET shares`       | 无                                   | 共享的标识、名称、能不能写                                         |
| `GET entries`      | `share`、`path`、`after`、`limit`    | 文件夹本身（`entry`）和里面的条目（`entries`）                     |
| `GET summary`      | `share`、`path`                      | 条目数、总字节数、有没有锁定的内容；删除前给人看                   |
| `GET content`      | `share`、`path`                      | 文件内容；`HEAD` 只返回大小和版本                                  |
| `PUT content`      | `share`、`path`，请求体是内容        | 201 或 200，带新的条目说明                                         |
| `POST metadata`    | `parent`、`after`、`limit`           | 每个条目只有 `id` 和 `updatedAt`，用来找出哪些变了                 |
| `POST by-ids`      | `ids`，最多 1,000 个，不用带 `share` | 对应的条目；已经不在或换成别的文件的不返回，网关重启后要先重新列出 |
| `POST directories` | `path`                               | 新建文件夹                                                         |
| `POST move`        | `path`、`version`、`to`              | 改名或移动                                                         |
| `POST copy`        | `path`、`version`、`to`              | 在那台电脑上复制，内容不经过网络                                   |
| `POST delete`      | `path`、`version`                    | 204。立即删除，不进废纸篓                                          |
| `POST search`      | `path`、`query`、`limit`             | 按名字查找，不看内容；最多找 5 秒，没找完时 `partial` 为 `true`    |
| `POST tree`        | `path`、`limit`，最多 10,000         | 里面的全部文件，给编辑器一次载入整个项目用                         |

- `tree` 在 Git 仓库里不列被忽略的文件；链接和锁定的文件只数在 `skipped` 里。多于 `limit` 个，或 20 秒没数完（`partial` 为 `true`）时，`files` 为空；`count`、`bytes` 和 `largest` 说明实际有多少、多大。
- 移动、复制和删除文件必须带 `version`；文件夹不用带。
- 任何操作都不覆盖同名条目。
- 含有锁定内容的文件夹（例如带 `.git` 的项目）不能删除或复制，可以改名和移动。
- 一个共享里面可以还有另一个共享，能不能改以最里面的为准，按真实路径算，和从哪个共享进去、路径怎么写无关。落在只读共享里的写入、新建、改名、移动、删除和复制（来源或目标）返回 `read_only`，移动或删除装着它的上级文件夹也一样。`GET shares` 里外层的 `writable` 仍是 `true`。

## 7. 错误

响应体是 `{"error":"<原因>"}`：

| 状态码 | 原因                                                      | 意思                                              |
| ------ | --------------------------------------------------------- | ------------------------------------------------- |
| 400    | `invalid`、`not_directory`、`is_directory`、`unsupported` | 参数不对，路径越界，或该用文件夹的地方给了文件    |
| 401    | `unauthorized`                                            | 凭据无效、过期或已撤销，要重新配对                |
| 403    | `read_only`、`locked`、`outside`、`special`、`permission` | 只读，内容锁定，指向共享之外，或系统没给权限      |
| 403    | 没有响应体                                                | `Origin` 不对                                     |
| 404    | `missing`                                                 | 共享或文件不在了                                  |
| 404    | `unsupported_version`、`unsupported`                      | 网关没有这个版本或接口；`versions` 列出支持的版本 |
| 409    | `exists`                                                  | 同名条目已存在                                    |
| 412    | `conflict`                                                | 版本不符                                          |
| 422    | `checksum`                                                | 收到的内容与摘要不一致                            |
| 428    | `version_required`                                        | 写入没带版本                                      |
| 507    | `full`                                                    | 磁盘满了                                          |

## 8. 变化通知

通知走网关已有的 WebSocket（`/chat`），第一帧 `{"kind":"auth","token":"…"}` 认证，`ready` 帧里有 `"folders":true` 表示可用。

- 发送 `{"kind":"folders_watch","folders":[{"share":"…","path":"src"}]}`，说明正在看哪些文件夹，最多 64 个。每次都发完整的一份，新的一份替换旧的。
- 收到 `folders_watching` 后再列出这个文件夹，之后的变化就不会漏。
- `folders_changed` 只说哪个文件夹变了，内容自己再取。系统监听漏掉的变化，最迟约 5 秒由定时核对补上；特别大的文件夹会更久。
- `folders_shares` 表示共享清单变了，带新的清单。

## 9. Git

在存放文件的那台电脑上，用它自己的 Git、提交身份和凭据执行几种固定的操作（[ADESK-US-225](../../requirements/stories/application/ADESK-US-225-remote-folder-git.md)）。需要 Git 2.40 或更高版本。

全部是 `POST git/<操作>`，请求体是 JSON，都要带 `share` 和 `path`。`path` 是共享里的任意文件夹，网关往上找它所在的仓库。不认识的字段一律返回 400。

| 操作         | 另外要带的字段                                    | 结果                                                                                                  |
| ------------ | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `repository` | 无                                                | `repository` 是仓库的位置和分支；不在仓库里时为 `null`                                                |
| `init`       | 无                                                | 201。新建仓库，默认分支名按那台电脑的设置                                                             |
| `status`     | 无                                                | 分支、领先和落后几次提交、改过的文件                                                                  |
| `diff`       | `file`、`staged`、`context`                       | `patch` 与 `git diff` 的输出相同；`context` 是上下文行数，默认 3；二进制文件的 `sizes` 是前后的字节数 |
| `log`        | `limit`、`skip`                                   | `commits`，新的在前；还有更早的时 `more` 为 `true`                                                    |
| `branches`   | 无                                                | 本地分支                                                                                              |
| `stage`      | `files`，路径数组                                 | 暂存                                                                                                  |
| `unstage`    | `files`，路径数组                                 | 取消暂存                                                                                              |
| `discard`    | `files`，每项有 `path` 和 `status` 里的 `version` | 丢掉没暂存的改动，新文件直接删除，无法恢复                                                            |
| `commit`     | `message`、`status` 里的 `staged`                 | 提交已暂存的内容                                                                                      |
| `switch`     | `branch`、`create`                                | 切换本地分支；`create` 为 `true` 时新建                                                               |
| `fetch`      | 无                                                | 抓取                                                                                                  |
| `pull`       | `branch`，当前分支                                | 只做快进，不合并                                                                                      |
| `push`       | `branch`，当前分支                                | 推送当前分支，第一次推送时登记对应的远端分支；不提供强制推送                                          |

- `init` 和会改动仓库的操作都返回新的 `status`。只读共享只能用 `repository`、`status`、`diff`、`log` 和 `branches`。
- 仓库里有另一个只读共享时，会改到它的 `discard`、`switch` 和 `pull` 返回 `read_only`，一个文件都不改；`pull` 这时已经抓取完。仓库开着 sparse checkout 时，`switch` 和 `pull` 一律这样返回，新建分支除外。仓库就在只读共享里时，从外层进去也只能看。
- 文件路径相对仓库，不是相对共享。`index` 是已暂存的部分，`worktree` 是没暂存的部分，字母与 `git status` 相同，`.` 表示没有改动，`?` 表示新文件。
- `status` 最多列 5,000 个文件，`total` 是总数。`stage` 等一次最多 2,000 个文件。`patch` 最大 2 MiB。
- 带 `blocked` 的文件不能查看差异、暂存或放弃：`locked` 是凭据文件，`filtered` 要经过 Git LFS 这类过滤程序，`repository` 里面是另一个仓库。
- 仓库里指定的程序一律不运行，包括提交钩子、过滤程序、外部差异和签名。远端只支持 HTTPS、HTTP 和 SSH。
- 抓取、拉取和推送最多 50 秒，凭据从那台电脑上取，不会要求输入。

除了第 7 节的原因，还有这些：

| 状态码 | 原因                | 意思                                                       |
| ------ | ------------------- | ---------------------------------------------------------- |
| 409    | `not_repository`    | 不在仓库里                                                 |
| 409    | `git_elsewhere`     | 仓库在共享之外，或 `.git` 指向别处（工作树、子模块）       |
| 409    | `git_config_shared` | 仓库的 Git 设置引用了共享文件夹里的文件                    |
| 409    | `identity`          | 那台电脑没有设置提交用的姓名和邮箱                         |
| 409    | `filtered`          | 其中有要经过过滤程序的文件                                 |
| 409    | `busy`              | 另一个 Git 正在使用这个仓库                                |
| 409    | `unfinished`        | 有没做完的合并或变基，要到那台电脑上完成                   |
| 409    | `nothing`           | 没有可提交或推送的内容                                     |
| 409    | `dirty`             | 会覆盖没提交的改动                                         |
| 409    | `diverged`          | 两边都有新的提交                                           |
| 409    | `rejected`          | 服务器拒绝了推送，例如分支受保护                           |
| 409    | `no_remote`         | 没有可用的远端                                             |
| 409    | `upstream_name`     | 对应的远端分支名字不同                                     |
| 412    | `conflict`          | 仓库已经变了，和请求里带的内容对不上，重新取 `status` 再试 |
| 413    | `too_large`         | 差异太大                                                   |
| 501    | `git_missing`       | 没有装 Git                                                 |
| 501    | `git_outdated`      | Git 版本低于 2.40                                          |
| 502    | `auth`              | 远端要登录，或没有权限                                     |
| 502    | `unreachable`       | 连不上远端                                                 |
| 504    | `timeout`           | 没有按时完成                                               |
