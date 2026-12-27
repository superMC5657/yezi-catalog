# AGENTS.md

本仓库是 YeZi 的公共应用清单（`catalog.json`）与维护脚本。任何代理或贡献者动手前先读这一页。

## 常用命令

- 编译汇总清单：`node scripts/build-catalog.mjs`（`apps/` -> `catalog.json`）
- 校验（提交前必须通过）：
  - 维护者：`node scripts/build-catalog.mjs --check`，校验 `apps/` 全量数据并确认 `catalog.json` 已同步（Issue 流程同款）
  - 外部 PR（不提交 `catalog.json`）：`node scripts/build-catalog.mjs --out <仓库外临时文件>`（门禁同款规则）
  - `node scripts/validate-catalog.mjs` 只检查 `catalog.json`，发现不了 `apps/` 里尚未编译的错误
- Issue payload 预演：`node scripts/ingest-issue.mjs --body-file issue.md --dry-run`
- 运行单测：`node --test`（自动运行 `scripts/*.test.mjs`）
- 数据保鲜：`node scripts/refresh-catalog.mjs`（经 GraphQL 每 50 个仓库合并一次请求，必须设置 `GITHUB_TOKEN` 或 `GH_TOKEN`）

Node >= 18，脚本零运行时依赖；不要为了改清单引入新依赖。

## catalog 架构与规则

- **真源分离**：每个应用作为独立文件存放于 `apps/<owner>/<repo>.json`（小写），PR 仅修改或新增对应的单个文件，彻底杜绝多 PR 并发合并时的 Git 冲突。
- 根目录 `catalog.json` 为客户端直接读取的聚合产物，由 `scripts/build-catalog.mjs` 从 `apps/` 增量编译生成（静态字段以 `apps/` 为准，已有条目的 `stars` / `forks` / `default_version` / `released_at` 从现有 `catalog.json` 保留，换发布仓时仅保留统计），按 `added_at` 升序、同日按 `id` 字典序排列。
- 字段顺序固定：`id, name, owner, repo, release_repo, icon, icon_bg, description, description_en, category, category_name, aliases, default_version, released_at, added_at, license, stars, forks, is_verified, homepage, install_dirs, search_subdirs, publishers, platforms, identifiers`。`release_repo` / `released_at` / `install_dirs` / `search_subdirs` / `publishers` 为可选项（省略即可），其余必填。编译时会重排字段，直接校验 `catalog.json` 时会拦截乱序。
- `released_at` 是 `default_version` 对应 Release 的 UTC 发布日期（`YYYY-MM-DD`），由保鲜脚本写入，不要手填；没有正式 Release 的仓库省略该字段。
- `id` 必须是 `owner/repo` 小写；`added_at` 用 UTC `YYYY-MM-DD`；收录条目 `is_verified` 为 `true`。
- `platforms` 不能为空；`identifiers` 只放各平台真实可执行名。
- 一个仓库发布多个产品时（如 `android/*` 与桌面版混发），在 `scripts/lib/catalog-shared.mjs` 的 `RELEASE_TAG_PATTERNS` 登记该应用的 tag 规则，避免收录与保鲜脚本取到别的产品的版本；只发布一个产品的仓库不要登记，直接沿用 GitHub 的 latest。
- 中文简介写 `description`，英文原文写 `description_en`；分类键取自 `scripts/lib/catalog-shared.mjs` 的 `CATEGORIES`。
- 能用脚本生成或追加就不要手写；写入后必须跑校验。

## 工作流

- `issue-to-pr.yml`：解析收录 Issue 的 `payload_json`，补全元数据与平台信息后生成 `apps/<owner>/<repo>.json` 并开 PR，写入 `catalog-ingest` 门禁状态；默认 `AUTO_MERGE_POLICY=manual` 由维护者/作者人工确认合并。`auto-merge` 标签是维护者对当前 Issue 正文的批准，可越过 `needs-review`；正文之后再被编辑，批准即失效并移除标签。发布、判定、合并分别由 `scripts/publish-submission.mjs`、`scripts/decide-merge.mjs`、`scripts/merge-pr.mjs` 执行。
- `build-catalog.yml`：每天 00:00 UTC（北京时间 08:00）定时或手动扫描 `apps/` 增量编译生成 `catalog.json` 并提交入库；`catalog.json` 真正进入 `main` 才算成功。
- `catalog-gate.yml`：经 `pull_request_target` 在 base 分支受信任脚本下严格提取 PR 的 `apps/` 变更并运行校验（PR 含 `catalog.json` 变更时直接失败），为所有人工 PR（含外部 Fork PR）自动写 `catalog-ingest` commit status（支持 `workflow_dispatch` 按 PR 号手动补跑）；自动化 PR 由 `issue-to-pr.yml` / `refresh-catalog.yml` / `build-catalog.yml` 自己写，维护者手动推送到 `catalog/issue-*` 分支的提交仍由门禁校验。
- `refresh-catalog.yml`：依赖定时 `build-catalog.yml` 成功后串联触发（或手动触发），刷新 stars / forks / release。校验通过且有变更时优先直推 `main`，推送失败才回退到 PR + `catalog-ingest`，由 `scripts/merge-pr.mjs` 尝试合并。
- `cleanup-closed-pr-branch.yml`：监听未合并关闭的自动化 PR（`pull_request_target: closed`），在校验同仓库、严格分支名白名单、无同仓库打开 PR 且 head SHA 未变化后，幂等删除远端残留分支。
- `test.yml`：PR 或推送到 `main` 且改动 `scripts/`、`package.json` 或 `.github/workflows/test.yml` 时运行 `node --test`，也支持手动触发。

## 提交

- 维护者本地开发：在分支上改完后直接 `git merge` 进本地 `main` 再 push，不必为此开 PR。ruleset 的 `pull_request` / `required_status_checks` 只约束外部贡献，管理员的 `bypass_mode` 是 `always`。
- 使用 conventional commits：`feat(catalog): ...`、`fix(scripts): ...`、`docs: ...`。
- 一个 PR 只做一件事；不要顺手改无关条目或 workflow。
- 不要提交 token、API key、个人路径。
