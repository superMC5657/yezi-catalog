<div align="center">

<img src="https://raw.githubusercontent.com/superMC5657/yezi/main/assets/brand/icons/128x128.png" width="88" height="88" alt="YeZi Logo" />

# YeZi Catalog

[YeZi](https://github.com/superMC5657/yezi) 官方开源应用收录清单

中文 | [English](./README.en.md)

[![加入 Discord](https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white)](https://discord.gg/d3HhGnkECt)
[![访问 LINUX DO 社区](https://img.shields.io/badge/LINUX-DO-FFB003?labelColor=1C1C1E)](https://linux.do/)

</div>

在 YeZi 桌面端，用顶部搜索框查找应用，或打开 **分类** 浏览[官方应用清单](./catalog.json)。搜不到的 GitHub 项目可以先收录到本机，再决定是否推荐给大家。

[本地收录](#本地收录) · [推荐给官方目录](#推荐给官方目录) · [订阅多份清单](#订阅多份清单) · [多人维护清单](#多人维护清单)

如果你想介绍自己的应用、邀请用户试用和讨论，请打开 **广场 → 提交作品**。[广场投稿](https://yezi-webx.pages.dev/docs/launchpad-submit-preflight)和官方目录收录分别审核。

> 截图来自 YeZi 0.4.0 桌面端工作区，已发布版本的界面可能略有不同。

## 本地收录

1. 打开 **收录 → 新建草稿**，粘贴 GitHub 仓库地址，或按 `owner/repo` 格式输入仓库名（如 `supermc5657/jbgit`）。点 **下一步**，YeZi 会读取仓库信息并保存草稿。
2. 核对名称、分类、简介和协议。只点 **保存** 会保留草稿，稍后可从 **草稿** 继续编辑。
3. 点 **收录进本地**，就能在本机按名称搜索应用。到这一步无需审核，也不会在 GitHub 发帖。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/edit-draft-cn-dark.webp">
  <img src="./docs/images/edit-draft-cn-white.webp" alt="JbGit 草稿右下角的「保存」和「收录进本地」按钮">
</picture>

## 推荐给官方目录

请先确认 GitHub 仓库公开、开源协议明确，且有可下载的发布文件。草稿里的 **平台与标识** 只填实际支持的平台和安装后的可执行文件名，例如 `jbgit.exe`，不要填压缩包名。

1. 在 **收录 → 本地收录** 找到应用，点 **提交 Issue**，浏览器会打开预填的 GitHub 表单。
2. 核对即将公开的内容。如果 YeZi 提示内容过长，先粘贴已复制的正文。**在 GitHub 确认提交后，Issue 才会创建。**
3. 复制新建的 Issue 网址，回到该应用右侧的 **… → 填写 Issue 链接**，粘贴网址并点 **标记已提交**。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/submit-issue-cn-dark.webp">
  <img src="./docs/images/submit-issue-cn-white.webp" alt="本地收录中，JbGit 右侧的「提交 Issue」按钮和展开的「填写 Issue 链接」菜单">
</picture>

### 跟进审核和更新

从 **收录 → 提交** 打开原 Issue，查看机器人回复和关联的 PR。

- 申请需要修正时，直接**编辑尚未关闭的 Issue 正文**，系统会重新校验，无需重复提交。
- 要更新已收录的条目，请在 Issue 中说明改动，并联系维护者添加 `update` 标签，否则系统会跳过已有仓库。

校验通过后，机器人会创建或更新 PR，默认由维护者审核合并。合并后的下一次编译会将条目写入 `catalog.json`，定时编译时间为每天北京时间 08:00。

发布后，在 **设置 → 网络 → 收录清单** 点 **立即同步**。搜索会显示官方条目，原来的本地记录移入 **归档**。

[本地收录图解](https://yezi-webx.pages.dev/docs/pending-drafts-submit) · [提交和跟进图解](https://yezi-webx.pages.dev/docs/catalog-submit) · [手动提交 PR](./CONTRIBUTING.md#手动提交-pr)

<details>
<summary>手动填写 Issue 正文和使用标签</summary>

源码仓和安装包分开发布时，在 `repo` 后填写可选的 `release_repo`，例如 `{"id":"yetone/cumora","owner":"yetone","repo":"cumora","release_repo":"yetone/cumora-releases"}`。只接受 GitHub 的 `owner/repo`。维护者需核实官方关联，尤其是跨账号发布。许可、统计和文件路径归源码仓，版本、发布日期与资产归发布仓。更新 Issue 省略字段会保留原映射。恢复同仓时在真源文件移除该字段。换仓请声明新仓版本，发布日期由保鲜脚本写入。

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

## 订阅多份清单

1. 展开 **设置 → 网络 → 收录清单**，点 **添加源**。每行填一个能直接返回 JSON 的 HTTP(S) 地址，或本地 JSON 文件的完整路径。图中地址仅作示例。
2. 再点 **添加源** 可继续添加。点 **保存并同步**，核对新增或修改的来源，确认可信后点 **确认保存**。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/sources-cn-dark.webp">
  <img src="./docs/images/sources-cn-white.webp" alt="收录清单设置中的两行额外源，分别填写社区 JSON 直链和本地文件路径">
</picture>

同一仓库只显示一次，默认清单优先，额外源按从上到下的顺序匹配。某个源同步失败时，YeZi 会保留它上次同步成功的内容。[了解多源同步](https://yezi-webx.pages.dev/docs/catalog-sources)

**额外源未经 YeZi 官方审核**，不能授予官方认证，也不会让本地记录自动归档。No-Claude 等许可变体需要人工复核，直接加入额外源会导致整份清单同步失败。请从额外清单中移除这类项目，保留原项目的许可声明。

## 多人维护清单

可以先下载[含两个项目的示例清单](https://yezi-webx.pages.dev/examples/community-catalog.json)，按上面的步骤添加本地文件，搜索 JbGit 或 TopPeek 验证结果。

团队可 Fork 本仓库，在 [`apps/`](./apps/) 下按 `apps/<owner>/<repo>.json` 分工，每个应用单独提交一个文件，路径全部小写。审核合并后，由工作流生成 `catalog.json`，无需在 PR 中提交它。把这份文件的固定直链发给订阅者，确保无需登录或跳转就能读取 JSON。

[社区清单指南](https://yezi-webx.pages.dev/docs/community-catalog) · [贡献指南](./CONTRIBUTING.md) · [收录与合并规则](./docs/auto-merge-submissions.md)

<details>
<summary>Fork 后配置 GitHub Actions 和清单地址</summary>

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

</details>
