# 收录申请自动化与门禁说明

## 1. 清单来源

- `apps/<owner>/<repo>.json` 保存每个应用的独立配置，路径全小写。收录 PR 只提交应用文件。
- `scripts/build-catalog.mjs` 读取所有应用，按 `added_at` 升序、同日按 `id` 排序，生成客户端读取的 `catalog.json`。
- 新条目的版本和计数取自应用文件。已有条目沿用聚合清单中有效的 `stars`、`forks`。有效发布仓相同时优先沿用具体版本号，仅在版本相同时保留 `released_at`。换仓或撤销独立发布仓时使用应用文件中的版本，清除旧日期。每日保鲜只更新聚合清单。

## 2. 两条收录与合入路径

### 路径 A：客户端 Issue 一键投稿（`issue-to-pr.yml`）

YeZi 客户端提交收录申请时，会生成正文包含 `### payload_json` 的 GitHub Issue：

1. **解析与补齐**（`scripts/ingest-issue.mjs`）：
   - 提取 `payload_json`（单对象或非空数组，最多 50 条，正文上限 64 KiB）；
   - 从 GitHub API 实时拉取 `stars`、`forks`、`license`、最新 Release 版本与资产。有正式版时使用上游版本。多产品仓库只接受符合登记规则的版本。查不到匹配的正式版时，保留符合规则的投稿版本或已有版本，均不可用时提示补充。
   - 若上游协议元数据、协议正文或协议不明时的仓库简介明确声明本应用闭源（如 `LicenseRef-Proprietary`），在 Issue 阶段给出失败原因，不写入清单、不创建 PR。批量投稿沿用整批校验，任一条目失败时整批暂停。投稿人填写的协议不作为拒收或放行依据。
   - 上游有协议文件但返回 `NOASSERTION`、`OTHER`、`UNKNOWN`、空值或自定义 `LicenseRef-` 时，读取正文。没有协议文件时跳过该请求。仅有安装包、缺少协议、请求失败或正文只有版权保留声明，都不足以判定为闭源。
   - 缺 `platforms` / `identifiers` 时根据 Release 二进制资产自动推断；没有资产能识别出平台时按三大桌面端填充并标记 `needs-review`；更新时省略平台则沿用原列表，显式给出的有效平台列表会替换原列表。保留平台的空标识符数组不会覆盖已有标识符。
   - 缺图标或图标明确不可用时依次尝试 Simple Icons、仓库文件和仓库头像。网络异常导致无法验证时，保留原 URL 并记录警告。
   - 基于 `apps/` 真源去重：默认跳过已收录条目，全部重复时评论并关闭 Issue。带 `update` 标签时更新已有条目并保留原 `added_at`。
   - 手动运行工作流时，`dry_run` 跳过清单写入和 PR 发布，仍会评论、打标签或关闭重复 Issue。仅需本地预演可运行 `node scripts/ingest-issue.mjs --body-file issue.md --dry-run`。
2. **校验与建 PR**：
   - `ingest-issue.mjs --write` 先对候选清单运行 `validateCatalog()`，再写入 `apps/` 和本地 `catalog.json`。发布脚本运行 `build-catalog.mjs --check` 确认两者一致，只暂存 `apps/`。
   - 由 `scripts/publish-submission.mjs` 推送到固定分支 `catalog/issue-<N>`，在该提交上写入必需状态 `catalog-ingest=success`，再创建/更新 PR（幂等，重复触发不会产生多个 PR；自动建 PR 失败时，手动补建的 PR 也已带状态）；
   - 正文编辑或增删 `update` 标签时，单独核对旧提交的 `catalog-ingest`。没有打开的 PR 时查找同仓的 `catalog/issue-<N>` 分支；只有通用门禁记录时，用提交中的机器人身份、Issue 编号和 Git 树识别收录提交。过期的机器人提交标为失败。维护者直接推送的修正仍按人工 PR 校验。
   - 移除 `update` 时只撤销旧结果，保留 Issue 供人工处理。发布前后、合并判定和判重关闭前都会核对最新正文和 `update` 状态。正文变化使原批准失效时，工作流会停用原生自动合并并移除过期标签。
   - 更新分支前核对上次收录提交的成功状态，推送时使用 `--force-with-lease` 限定远端 SHA。若推送分支后写入状态中断，重试时核对机器人提交中的 Issue 编号与 Git 树，再次校验并完成发布。已有人工修正或无法确认来源时，保留分支并提示人工处理。
   - 处理期间 `main` 推进导致落后或冲突时，基于最新 `main` 重放一次；如果 `update` 标签发生变化、其他 PR 已收录同 ID 的不同内容，或其他人同时修改、删除了待更新的应用，则保留原 PR 和 Issue 供人工核对。批量投稿中首次跳过的条目若在重放时变为新增或更新，也会暂停发布。即使重放没有差异，也必须逐项确认原 PR 的目标 JSON 已进入 `main` 才关闭。
3. **合并策略（默认人工确认）**：
   - 仓库变量 `AUTO_MERGE_POLICY` 默认为 `manual`：PR 绿标就绪后由维护者人工点击 Merge；
   - 只有上游确认的协议命中白名单时才免除协议复核。`scripts/lib/license.mjs` 保存 [OSI 官方目录](https://opensource.org/licenses) 的本地快照，无 SPDX 标识的三项按完整协议名匹配。另纳入 [SPDX 3.29.0](https://spdx.org/licenses/) 标记为 OSI 批准的非弃用标识及 GPL-1.0 的现行写法，单独保留 `CC0-1.0`。匹配忽略大小写和首尾空白。
   - No-Claude 协议写入规范标识（如 `MITNC-1.0`）并标记 `needs-review`。其他白名单外协议、无法核实的协议也进入 PR 人工复核。回填投稿人提供的协议值不会免除复核。
   - 仓库是 fork、缺少二进制资产、平台靠猜测或图标使用仓库头像等情况也会列入复核原因。存在复核原因时，`trusted` / `all` 策略不会自行放行。`trusted` 允许可信作者（`OWNER`、`MEMBER`、`COLLABORATOR`）自动合并，`all` 还允许其他作者提交信誉达标的应用。低于 50 星或超过 548 天未推送只影响其他作者的信誉判定，不单独触发 `needs-review`。
   - 维护者给 Issue 贴 `auto-merge` 标签，表示已复核**当前正文**，可越过 `needs-review`（前提已通过全量格式校验）。`scripts/decide-merge.mjs` 会确认正文在贴标签之后没有再被编辑、且与本次收录内容一致；若任务处理的是旧正文，则停止该任务的自动合并，保留新正文的有效批准。PR 状态轮询结束后还会复核一次。
   - 合并经 `scripts/merge-pr.mjs` 执行，绑定 `--match-head-commit`，按仓库变量 `AUTO_MERGE_MODE` 区分，两种模式都不会绕过 ruleset：

     | PR 状态 | `direct`（默认） | `native` |
     | --- | --- | --- |
     | `CLEAN` | 直接 squash merge 并关闭 Issue | 同左 |
     | `BLOCKED` / `BEHIND` | 失败，留给维护者处理 | 启用原生 auto-merge，真正合入后由 `Closes #N` 关闭 Issue |
     | `UNSTABLE`（非必需检查未通过） | 直接 squash merge | 失败，留给维护者处理 |
     | `DIRTY` / `DRAFT` / 轮询后仍为 `UNKNOWN` | 失败，留给维护者处理 | 同左 |

### 路径 B：人工提交 PR（`catalog-gate.yml`）

1. `catalog-gate.yml` 使用 `pull_request_target` 运行目标分支的脚本。它只拉取 PR head 供读取数据，并核对 SHA，避免把结果写到其他提交上。
2. `scripts/apply-pr-apps.mjs` 拒绝人工 PR 修改 `catalog.json`，只提取 `apps/<owner>/<repo>.json` 的普通文件变更。符号链接、可执行文件和非法路径均会被拒绝。
3. `build-catalog.mjs` 校验路径、`id` 和全量数据。旧清单不会补回源文件中缺失或非法的动态字段。工作流将结果写入 `catalog-ingest`。推送修正后会重新校验，也可在 Actions 页输入 PR 号手动补跑。

同仓 `catalog/issue-*` 分支的当前提交已有成功状态时，自动门禁会跳过。维护者推送的新提交仍需校验。重新打开 PR 或手动补跑门禁不能恢复已因正文或 `update` 标签变化而失效的门禁状态。

## 3. 定时编译与日常维护

| 工作流 | 触发时机 | 职责 |
| --- | --- | --- |
| `build-catalog.yml` | 每天 00:00 UTC / 手动 | 执行 `node scripts/build-catalog.mjs` 将 `apps/` 增量编译生成根目录 `catalog.json` 并提交入库；直推受限时改走 PR，并确认合入的 head SHA 与构建提交相同才算成功（启用原生自动合并后每 10 秒检查一次，最多 30 次），避免保鲜读到旧清单 |
| `refresh-catalog.yml` | 定时 `Build Catalog` 成功后 / 手动 | 运行 `refresh-catalog.mjs` 仅刷新动态字段 `stars` / `forks` / `default_version` / `released_at`（不改动由 `apps/` 管理的静态字段，绝不改动 `added_at`）。校验通过且有变更时优先直推 `main`，推送失败才创建或更新保鲜 PR，写入 `catalog-ingest` 并通过 `scripts/merge-pr.mjs` 尝试合并 |
| `cleanup-closed-pr-branch.yml` | 未合并关闭 PR 时（`pull_request_target`） | 校验同仓库、严格分支白名单（`catalog/issue-<N>` / `chore/refresh-baseline` / `chore/build-catalog-<ts>`）、无同仓库打开 PR 且 head SHA 未变化后，幂等删除残留远端分支 |
| `test.yml` | PR 或推送到 `main` 时改动 `scripts/`、`package.json` 或 `test.yml`，也可手动触发 | 只读权限运行脚本单测 `node --test` |

## 4. 安全边界与校验规则

- **图标检查**。收录脚本通过 `scripts/lib/icon-check.mjs` 检查 HTTPS、主机名和重定向，拒绝本机、内网及保留地址。只检查 URL 字面值，不解析域名的实际 IP。文件大小范围为 300 B 至 10 MiB。人工 PR 只校验图标 URL 格式。
- **字段与顺序**。`FIELD_ORDER` 定义输出顺序。编译时先重排应用字段，再校验聚合结果。`release_repo`、`released_at`、`install_dirs`、`search_subdirs`、`publishers` 可省略，其他字段必填。`apps/` 中手填的 `released_at` 会被忽略并产生警告。
- **简介与别名**。中文简介须含汉字，英文简介中汉字数不能高于英文字母数，两段内容不得相同。每段最多 500 字符，别名最多 20 个。
- **其他校验**。`validateCatalog` 还检查仓库 ID、分类、日期、版本规则、平台与标识符、URL、计数和 `is_verified`。具体规则见 [validate-catalog.mjs](../scripts/validate-catalog.mjs)。
