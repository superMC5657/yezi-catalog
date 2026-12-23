# 贡献指南 (Contributing Guide)

感谢你关注并愿意为 **YeZi** 生态贡献新的开源软件！

---

## 📋 收录准则 (Inclusion Criteria)

为保障广大用户的安全与优质体验，提交至本仓库的应用需满足以下基本原则：

1. **必须开源 (Open Source)**：拥有合法的开源协议（如 MIT, Apache-2.0, GPL, AGPL, BSD 等），且托管于公开 GitHub 仓库；
2. **拥有正规 Releases 资产**：项目需具备可公开下载的二进制发布产物（如 `.exe`, `.msi`, `.zip`, `.dmg`, `.AppImage`, `.deb`, `.apk` 等）；
3. **安全与纯净**：不得含有任何恶意后门、流氓广告推装、挖矿代码或侵犯用户隐私行为；
4. **高质量与持续维护**：项目代码处于活跃或可用状态。

---

## 通过 Issue 提交（推荐）

在 YeZi 客户端点击「提交收录申请」，填写并提交预填的 GitHub Issue 即可，无需 Fork。也可以按 [README 中的示例](./README.md) 手动填写 `payload_json`。

工作流会补齐元数据并校验。若收到错误提示，直接修改未关闭的 Issue 正文即可重新处理。已有应用默认按重复投稿处理，需要更新时请联系维护者添加 `update` 标签。

## 手动提交 PR

### 1. Fork 本仓库并创建分支

```bash
git checkout -b add-my-app
```

### 2. 添加应用配置

在 `apps/<owner>/<repo>.json` 新建文件，路径和 `id` 均使用小写。以下是完整示例。

```json
{
  "id": "owner/repo",
  "name": "App Name",
  "owner": "owner",
  "repo": "repo",
  "icon": "https://raw.githubusercontent.com/owner/repo/main/logo.png",
  "icon_bg": "linear-gradient(135deg, #2563eb, #1d4ed8)",
  "description": "应用一句话中文简介",
  "description_en": "One-line English description of the app",
  "category": "dev",
  "category_name": "开发编程",
  "aliases": ["appname", "keyword"],
  "default_version": "v1.0.0",
  "added_at": "2026-10-23",
  "license": "MIT",
  "stars": 1000,
  "forks": 50,
  "is_verified": true,
  "homepage": "https://example.com",
  "platforms": ["windows", "macos", "linux"],
  "identifiers": {
    "windows": ["AppName.exe"],
    "linux": ["appname"],
    "macos": ["AppName.app"],
    "android": [],
    "ios": []
  }
}
```

`added_at` 填写提交当天的 UTC 日期（`YYYY-MM-DD`）。请勿在 `apps/` 中填写 `released_at`，保鲜脚本会根据版本写入该日期。

#### 分类 (`category`)

请选择下列一个分类，并按 [`CATEGORIES`](./scripts/lib/catalog-shared.mjs) 填写对应的 `category_name`。

- `system`: 系统增强、文件管理、快捷启动器、压缩工具
- `network`: 远程桌面、局域网互传、网络工具、下载器
- `media`: 影音播放、录屏推流、媒体转码
- `security`: 密码管理器、加密工具、安全审计
- `dev`: 代码编辑器、终端模拟器、调试工具
- `graphics`: 图像查看、截图标注、3D 建模设计
- `office`: 笔记文档、知识库、个人生产力
- `reading`: 电子书管理、阅读器、文献管理
- `ops`: 容器管理、运维面板、监控工具
- `games`: 开源游戏引擎、游戏模拟器、游戏启动器

### 3. 本地验证

在仓库根目录运行以下命令。编译脚本会同时校验全部应用。请使用仓库外的新临时文件，避免沿用旧清单的动态字段。

```bash
node scripts/build-catalog.mjs --out "$(mktemp -d)/catalog.json"
```

### 4. 提交 Pull Request

仅提交对应的 `apps/<owner>/<repo>.json`，提交信息可写为 `feat(catalog): add <app-name>`。人工 PR 直接修改根目录 `catalog.json` 会被门禁拦截。

`catalog-gate.yml` 使用目标分支的脚本校验变更，并将结果写入 `catalog-ingest`。合并后，下一次编译会更新客户端读取的 `catalog.json`。定时编译每天在 `00:00 UTC` 运行。

详见[收录、校验与合并规则](./docs/auto-merge-submissions.md)。
