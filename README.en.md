<div align="center">

<img src="https://raw.githubusercontent.com/superMC5657/yezi/main/assets/brand/icons/128x128.png" width="88" height="88" alt="YeZi Logo" />

# YeZi Catalog

Official open-source application catalog for [YeZi](https://github.com/superMC5657/yezi)

[中文](./README.md) | English

[![Join Discord](https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white)](https://discord.gg/d3HhGnkECt)
[![Visit LINUX DO](https://img.shields.io/badge/LINUX-DO-FFB003?labelColor=1C1C1E)](https://linux.do/)

</div>

## 1. Submit an App

1. In **YeZi**, fill in the app submission form and submit the prefilled GitHub Issue.
2. The workflow fetches metadata and validates the submission. If validation passes, it opens or updates a PR. Edit the open Issue to make corrections.
3. Maintainers review and merge PRs by default. The next build adds the app to `catalog.json`. Builds run daily at `00:00 UTC`.

You can also [submit a PR manually](./CONTRIBUTING.md). See the [automation and merge rules](./docs/auto-merge-submissions.md) for maintainer details.

<details>
<summary>Manual Issue Format / Labels</summary>

Put a JSON code block under `### payload_json` in the Issue body. Identify the repository with `id` or both `owner` and `repo`. Include Chinese (`description`) and English (`description_en`) descriptions to avoid validation errors when the upstream description is insufficient.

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

- Categories: `system` · `network` · `media` · `security` · `dev` · `graphics` · `office` · `reading` · `ops` · `games`
- Labels: `update` (update existing) · `retry` (re-run) · `auto-merge` (maintainer approves the current body and auto-merges; re-apply after any edit) · `needs-review` (needs manual check)

</details>

## 2. Fork Configuration

### Required

- **Actions tab**: Enable workflows.
- **Settings → Actions → General → Workflow permissions**:
  - Select **Read and write permissions**
  - Check **Allow GitHub Actions to create and approve pull requests**
- If your repository restricts `pull_request_target`, allow it for `catalog-gate.yml` (manual PR checks) and `cleanup-closed-pr-branch.yml` (cleanup of automation branches in the same repository).

### Secrets (Recommended)

Path: **Settings → Secrets and variables → Actions → Secrets**

- `CATALOG_BOT_TOKEN`: Fine-grained PAT scoped to this repository with `Read and write` permissions for `Contents`, `Issues`, `Pull requests`, and `Commit statuses`.

### Variables (Optional)

Path: **Settings → Secrets and variables → Actions → Variables**

| Variable | Default | Options |
| --- | --- | --- |
| `AUTO_MERGE_POLICY` | `manual` | `manual` (only with `auto-merge` label) / `trusted` (eligible submissions from trusted authors) / `all` (auto-merge when criteria are met) |
| `AUTO_MERGE_MODE` | `direct` | `direct` (merge only on `CLEAN` or `UNSTABLE`) / `native` (merge on `CLEAN`, enable auto-merge on `BLOCKED` or `BEHIND`) |

### Optional

- **Branch protection**: Add `catalog-ingest` to required status checks; enable Squash merging, Auto-merge, and Automatically delete head branches under **Settings → General**.
- **Build schedule**: Edit `cron` in [`.github/workflows/build-catalog.yml`](./.github/workflows/build-catalog.yml) (default `0 0 * * *`, `00:00 UTC`).
- **Client catalog URL**: `https://raw.githubusercontent.com/<your-username>/<repo-name>/main/catalog.json`
