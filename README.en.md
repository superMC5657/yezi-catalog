<div align="center">

<img src="https://raw.githubusercontent.com/superMC5657/yezi/main/assets/brand/icons/128x128.png" width="88" height="88" alt="YeZi Logo" />

# YeZi Catalog

Official open-source application catalog for [YeZi](https://github.com/superMC5657/yezi)

[中文](./README.md) | English

[![Join Discord](https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white)](https://discord.gg/d3HhGnkECt)
[![Visit LINUX DO](https://img.shields.io/badge/LINUX-DO-FFB003?labelColor=1C1C1E)](https://linux.do/)

</div>

In the YeZi desktop app, use the search bar or open **Categories** to browse the [official catalog](./catalog.json). If a GitHub project is missing, add it to your library first. You can decide later whether to suggest it for everyone.

[Add an app locally](#add-an-app-locally) · [Suggest an app](#suggest-an-app-for-the-official-catalog) · [Subscribe to multiple catalogs](#subscribe-to-multiple-catalogs) · [Maintain a shared catalog](#maintain-a-shared-catalog)

To introduce your own app and invite feedback, open **Launchpad → Submit project**. [Launchpad submissions](https://yezi-webx.pages.dev/en/docs/launchpad-submit-preflight) and official catalog entries go through separate reviews.

> These screenshots show a development build of YeZi 0.4.0 for desktop. Your installed version may look slightly different.

## Add an app locally

1. Open **Pending → New Draft**. Paste a GitHub repository URL or enter an `owner/repo` pair such as `supermc5657/jbgit`. Select **Next** to fetch the repository details and save a draft.
2. Check the name, category, description and license. Select **Save** to keep the entry in **Drafts** if you want to finish it later.
3. Select **Collect** to make the app searchable on this computer. This takes effect immediately, without review or a public GitHub post.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/edit-draft-us-dark.webp">
  <img src="./docs/images/edit-draft-us-white.webp" alt="The JbGit draft with Save and Collect in the lower right corner">
</picture>

## Suggest an app for the official catalog

Check that the GitHub repository is public and has a clear open-source license and downloadable builds. Under **Platforms & identifiers** in the draft, list only supported platforms. Use the installed executable name, such as `jbgit.exe`. Leave out the archive name.

1. Find the app under **Pending → Local Library**. Select **Submit Issue** to open a prefilled GitHub form in your browser.
2. Review what will be public. If YeZi says the text is too long, paste the copied issue body. **GitHub creates the issue only when you submit the form.**
3. Copy the new issue URL. Back in YeZi, select **… → Add Issue link** next to the app, paste the URL and select **Mark submitted**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/submit-issue-us-dark.webp">
  <img src="./docs/images/submit-issue-us-white.webp" alt="The Submit Issue button and Add Issue link menu beside JbGit in Local Library">
</picture>

### Follow the review or update a listing

Open the issue from **Pending → Submitted** to see the bot’s replies and the linked pull request.

- If the bot requests changes, **edit the body of the open issue** to run the checks again. There’s no need to open another issue.
- To update an existing listing, describe the change in the issue and ask a maintainer to add the `update` label. The bot skips repositories already in the catalog by default.

After validation, the bot opens or updates a pull request. Maintainers review and merge it by default. The next build adds the entry to `catalog.json`. Builds run daily at 00:00 UTC.

Once the entry is published, sync under **Settings → Network → Catalog**. The official listing appears in search and your local entry moves to **Archived**.

[Local library guide](https://yezi-webx.pages.dev/en/docs/pending-drafts-submit) · [Submission guide](https://yezi-webx.pages.dev/en/docs/catalog-submit) · [Submit a PR manually](./CONTRIBUTING.md#手动提交-pr)

<details>
<summary>Write an issue by hand and use labels</summary>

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

## Subscribe to multiple catalogs

1. Expand **Settings → Network → Catalog** and select **Add source**. Enter an HTTP(S) URL that returns JSON directly or the full path to a local JSON file. The addresses in the screenshot are examples.
2. Select **Add source** again for each additional catalog. Select **Save and sync**, check that you trust every new or edited source, then select **Confirm save**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/sources-us-dark.webp">
  <img src="./docs/images/sources-us-white.webp" alt="Two extra sources in Catalog settings, one direct JSON URL and one local file path">
</picture>

Each repository appears once. YeZi checks the default catalog first, then extra sources from top to bottom. If a source fails to sync, YeZi keeps its last working copy. [Learn more about catalog sync](https://yezi-webx.pages.dev/en/docs/catalog-sources).

**YeZi does not review extra sources.** They cannot grant official verification or automatically archive local entries. License variants that require manual review by YeZi, such as No-Claude, will prevent an entire extra catalog from syncing. Leave those projects out and preserve their original license declarations.

## Maintain a shared catalog

Try the [two-project sample catalog](https://yezi-webx.pages.dev/examples/community-catalog.json) first. Download it, add the local file as a source and search for JbGit or TopPeek to check the result.

For a team catalog, fork this repository and divide the work by app. Submit one file per pull request under [`apps/`](./apps/), using the lowercase path `apps/<owner>/<repo>.json`. The build workflow generates `catalog.json` after review and merge, so leave it out of the PR. Give subscribers a stable URL that returns the JSON without redirects or sign-in.

[Community catalog guide](https://yezi-webx.pages.dev/en/docs/community-catalog) · [Contributing](./CONTRIBUTING.md) · [Review and merge rules](./docs/auto-merge-submissions.md)

<details>
<summary>Configure GitHub Actions and the catalog URL for a fork</summary>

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

</details>
