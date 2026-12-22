# 收录申请自动化与门禁说明

本文档说明 YeZi 应用清单的现状架构与自动化流水线，供维护者和贡献者查阅。

---

## 1. 整体架构

仓库采用**「单应用真源拆分 + 自动编译汇总」**架构：

- **真源**：`apps/<owner>/<repo>.json`（全小写路径），每个应用独立一个文件，PR 仅改动对应应用，互不冲突。
- **汇总产物**：根目录 `catalog.json`，由 `scripts/build-catalog.mjs` 扫描 `apps/` **增量编译**生成（静态字段以 `apps/` 为准，已有条目的 `stars` / `forks` / `default_version` / `released_at` 从现有 `catalog.json` 保留），按 `added_at` 升序、同日按 `id` 字典序排列，供 YeZi 客户端读取。因此每日 `refresh-catalog` 只需更新 `catalog.json`，无需改动 `apps/`。

---

## 2. 两条收录与合入路径

### 路径 A：客户端 Issue 一键投稿（`issue-to-pr.yml`）

YeZi 客户端提交收录申请时，会生成正文包含 `### payload_json` 的 GitHub Issue：

1. **解析与补齐**（`scripts/ingest-issue.mjs`）：
   - 提取 `payload_json`（单对象或数组，最多 50 条，正文上限 64 KB）；
   - 从 GitHub API 实时拉取 `stars`、`forks`、`license`、最新 Release 版本与资产（不信任客户端上报的动态数值）；
   - 缺 `platforms` / `identifiers` 时根据 Release 二进制资产自动推断；没有资产能识别出平台时按三大桌面端填充并标记 `needs-review`；更新已收录条目时沿用原有平台，不用推断结果覆盖；
   - 缺图标或图标不可用时自动探测（Simple Icons → Git Trees 评分 → 仓库头像兜底），并做 HTTPS / 非内网（含 IPv6 与重定向校验，防 SSRF）/ 字节大小（300 B – 10 MB）校验；
   - 基于 `apps/` 真源去重：已有同 `id` 默认按重复提交评论并关闭 Issue；若 Issue 带 `update` 标签则走更新分支（保留原 `added_at`）。
2. **校验与建 PR**：
   - 内存全量跑 `validateCatalog()`，写盘 `apps/<owner>/<repo>.json` 后再跑 `build-catalog.mjs --check` 验证全量编译一致；
   - 由 `scripts/publish-submission.mjs` 推送到固定分支 `catalog/issue-<N>`，在该提交上写入必需状态 `catalog-ingest=success`，再创建/更新 PR（幂等，重复触发不会产生多个 PR；自动建 PR 失败时，手动补建的 PR 也已带状态）；
   - 推送新内容前会先撤销该 PR 已启用的原生 auto-merge；
   - 处理期间 `main` 推进导致落后或冲突时，基于最新 `main` 重放一次；若相同内容已先合入，则关闭该 PR 与 Issue。
3. **合并策略（默认人工确认）**：
   - 仓库变量 `AUTO_MERGE_POLICY` 默认为 `manual`：PR 绿标就绪后由维护者人工点击 Merge；
   - 若存在非 OSI 协议、fork、无二进制 Release、平台无法识别或缺图标等情况，会自动打上 `needs-review` 标签并列出原因；在 `trusted` / `all` 策略下，`needs-review=true` 不会自动合并。低星（< 50）或约 18 个月未更新不会标记 `needs-review`，只是在 `all` 策略下不自动合并；
   - 维护者给 Issue 贴 `auto-merge` 标签，表示已复核**当前正文**，可越过 `needs-review`（前提已通过全量格式校验）。`scripts/decide-merge.mjs` 会确认正文在贴标签之后没有再被编辑、且与本次收录内容一致；否则批准失效，标签被移除，需复核后重新贴；
   - 合并经 `scripts/merge-pr.mjs` 执行，绑定 `--match-head-commit`，按仓库变量 `AUTO_MERGE_MODE` 区分，两种模式都不会绕过 ruleset：

     | PR 状态 | `direct`（默认） | `native` |
     | --- | --- | --- |
     | `CLEAN` | 直接 squash merge 并关闭 Issue | 同左 |
     | `BLOCKED` / `BEHIND` | 失败，留给维护者处理 | 启用原生 auto-merge，真正合入后由 `Closes #N` 关闭 Issue |
     | `UNSTABLE`（非必需检查未通过） | 直接 squash merge | 失败，留给维护者处理 |
     | `DIRTY` / `DRAFT` | 失败，留给维护者处理 | 同左 |

### 路径 B：人工提交 PR（`catalog-gate.yml`）

社区贡献者直接 Fork 仓库、新增或修改 `apps/<owner>/<repo>.json` 并发起 PR：

- **`catalog-gate.yml`（必需门禁）**：经 `pull_request_target` 在 **base 分支的可信脚本**下运行，先通过 `scripts/apply-pr-apps.mjs` 校验并提取 PR 中 `apps/<owner>/<repo>.json` 的普通文件变更（拒绝直接修改 `catalog.json`、符号链接、可执行文件、越权路径，绝不执行外部 PR 自带脚本），再运行 `build-catalog.mjs`（内含路径与 `id` 一致性及全量 `validateCatalog` 校验），通过后自动写入 `catalog-ingest=success`；也支持在 Actions 页通过 `workflow_dispatch` 填 PR 号手动补跑。
- **Fork PR 说明**：外部 Fork PR 打开后会自动校验并标绿 `catalog-ingest`，无需维护者点击 Approve workflows 或 Bypass rules，审查确认后像 Issue PR 一样直接正常合并即可。
- **`catalog/issue-*` 分支**：机器人推送的提交已带成功状态，门禁会直接跳过；维护者手动推送的修正没有状态，由门禁正常校验。

---

## 3. 定时编译与日常维护

| 工作流 | 触发时机 | 职责 |
| --- | --- | --- |
| `build-catalog.yml` | 每天 00:00 UTC / 手动 | 执行 `node scripts/build-catalog.mjs` 将 `apps/` 增量编译生成根目录 `catalog.json` 并提交入库；直推受限时改走 PR，并等待真正合入（最长 5 分钟）才算成功，避免保鲜读到旧清单 |
| `refresh-catalog.yml` | 定时 `Build Catalog` 成功后 / 手动 | 运行 `refresh-catalog.mjs` 仅刷新动态字段 `stars` / `forks` / `default_version` / `released_at`（不改动由 `apps/` 管理的静态字段，绝不改动 `added_at`），校验通过后再推送分支并经 `scripts/merge-pr.mjs` 安全合入 |
| `cleanup-closed-pr-branch.yml` | 未合并关闭 PR 时（`pull_request_target`） | 校验同仓库、严格分支白名单（`catalog/issue-<N>` / `chore/refresh-baseline` / `chore/build-catalog-<ts>`）、无同仓库打开 PR 且 head SHA 未变化后，幂等删除残留远端分支 |
| `test.yml` | PR / 推送到 `main` 且改动 `scripts/` | 只读权限运行脚本单测 `node --test` |

> `catalog-gate.yml` 与 `cleanup-closed-pr-branch.yml` 使用 `pull_request_target`，GitHub 默认禁止公开仓库使用该事件；需在 **Settings → Actions → Policies** 为这两个工作流文件放行。

---

## 4. 安全边界与校验规则

- **数据与代码隔离**：Issue 正文只作为 JSON 数据解析，不拼接 shell、不 `eval`；外部 PR 门禁只运行 `main` 分支的校验脚本。
- **SSRF 防护**：图标 URL 仅允许 `https://`，拒绝 `localhost`、`.local` / `.internal` 域名、内网与保留网段的 IPv4/IPv6（含 IPv4-mapped、NAT64 等可转译形式）及指向这些地址的重定向，体积限制为 300 B – 10 MB。只检查 URL 字面值，不解析域名的实际 IP。规则集中在 `scripts/lib/icon-check.mjs`。
- **资源上限**：Issue 正文 ≤ 64 KB、单次批量 ≤ 50 条、`description` 与 `description_en` 各 ≤ 500 字符、`aliases` ≤ 20 个。后两项由 `validateCatalog` 强制，对 Issue 与人工 PR 同样生效。
- **合并前检查项**：`validateCatalog` 检查 24 个字段的固定键顺序、`id === lower(owner/repo)`、除 `released_at` / `install_dirs` / `search_subdirs` / `publishers` 外均必填、`added_at` 与 `released_at` 为合法 UTC 日期、`category_name` 与分类对应、平台合法且不重复、标识符只属于已声明的平台且不重复、`icon` 为 `https://` 且 `homepage` 为合法 URL、`stars` / `forks` 为非负整数、`is_verified` 为 `true`。
