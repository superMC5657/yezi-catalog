<div align="center">

<img src="https://raw.githubusercontent.com/superMC5657/yezi/main/assets/brand/icons/128x128.png" width="88" height="88" alt="YeZi Logo" />

# YeZi Catalog

[YeZi](https://github.com/superMC5657/yezi) 官方开源应用收录清单

中文 | [English](./README.en.md)

[![加入 Discord](https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white)](https://discord.gg/d3HhGnkECt)
[![访问 LINUX DO 社区](https://img.shields.io/badge/LINUX-DO-FFB003?labelColor=1C1C1E)](https://linux.do/)

</div>

## 1. 提交应用收录

1. 在 **YeZi 客户端** 点击「提交收录申请」，填写应用信息并提交预填的 GitHub Issue。
2. 工作流补齐元数据并校验。通过后会创建或更新 PR。需要修正时，直接编辑尚未关闭的 Issue 正文。
3. 默认由维护者审核合并。合并后，应用会在下一次编译时进入 `catalog.json`，定时编译时间为每天北京时间 `08:00`。

也可以[手动提交 PR](./CONTRIBUTING.md)。维护者请参阅[收录与合并规则](./docs/auto-merge-submissions.md)。

<details>
<summary>手动提 Issue 格式 / 标签</summary>

在 Issue 正文的 `### payload_json` 下放一个 JSON 代码块。用 `id` 或同时用 `owner` 和 `repo` 指定仓库。建议填写中文简介 `description` 和英文简介 `description_en`，以免上游简介无法满足双语校验。

````markdown
### payload_json

```json
{
  "id": "localsend/localsend",
  "description": "跨平台的开源局域网文件传输工具",
  "description_en": "An open-source cross-platform alternative to AirDrop",
  "category": "network",
  "aliases": ["局域网传输", "快传", "airdrop"]
}
```
````

- 分类：`system` · `network` · `media` · `security` · `dev` · `graphics` · `office` · `reading` · `ops` · `games`
- 标签：`update`（更新已有）· `retry`（重新触发）· `auto-merge`（维护者批准当前正文并自动合并，正文再改动需重新贴）· `needs-review`（需人工核对）

</details>

## 2. Fork 自建配置项

### 必改

- **Actions 页面**：点击启用工作流。
- **Settings → Actions → General → Workflow permissions**：
  - 勾选 **Read and write permissions**
  - 勾选 **Allow GitHub Actions to create and approve pull requests**
- 若仓库限制 `pull_request_target`，请为 `catalog-gate.yml`（人工 PR 校验）和 `cleanup-closed-pr-branch.yml`（清理同仓自动化分支）放行。

### Secrets（推荐）

路径：**Settings → Secrets and variables → Actions → Secrets**

- `CATALOG_BOT_TOKEN`：仅授权当前仓库的 Fine-grained PAT，权限勾选 `Contents`、`Issues`、`Pull requests`、`Commit statuses`（Read and write）。

### Variables（按需）

路径：**Settings → Secrets and variables → Actions → Variables**

| 变量 | 默认值 | 可选值 |
| --- | --- | --- |
| `AUTO_MERGE_POLICY` | `manual` | `manual`（仅 `auto-merge` 标签合并） / `trusted`（可信作者的投稿通过复核条件后自动合并） / `all`（满足条件自动合并） |
| `AUTO_MERGE_MODE` | `direct` | `direct`（仅 `CLEAN` 或 `UNSTABLE` 时直接合并） / `native`（`CLEAN` 时直接合并，`BLOCKED` 或 `BEHIND` 时启用原生自动合并） |

### 可选

- **分支保护**：Required status checks 填 `catalog-ingest`；**Settings → General** 开启 Squash merging、Auto-merge、自动删分支。
- **定时编译**：修改 [`.github/workflows/build-catalog.yml`](./.github/workflows/build-catalog.yml) 的 `cron`（默认 `0 0 * * *`，北京时间 `08:00`）。
- **客户端源地址**：`https://raw.githubusercontent.com/<你的用户名>/<仓库名>/main/catalog.json`
