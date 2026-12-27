#!/usr/bin/env node

/**
 * 解析 Issue 的 payload_json，补齐元数据并校验。仅 --write 会修改 apps/ 和本地 catalog.json。
 *
 * 用法:
 *   node scripts/ingest-issue.mjs --issue 5 --repo owner/repo --write
 *   node scripts/ingest-issue.mjs --body-file issue.md --no-enrich
 *   node scripts/ingest-issue.mjs --issue 5 --repo owner/repo --dry-run --out result.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CATEGORY_NAME_BY_KEY,
  CATEGORY_GRADIENTS,
  MAX_ALIASES,
  PLATFORM_ORDER,
  REQUIRED_FIELDS,
  RELEASE_TAG_PATTERNS,
  releaseRepo,
  validReleaseRepo,
  VALID_PLATFORMS,
  compareCatalogItems,
  deducePlatformsAndIdentifiers,
  isBuildAssetName,
  formatAppJson,
  formatCatalogJson,
  guessCategory,
  isNonEmptyString,
  isValidAppVersion,
  isValidHttpUrl,
  pickLatestMatching,
  probeRepoLogo,
  reorderCatalogFields,
  resolveGitHubToken,
  todayAddedAt,
} from './lib/catalog-shared.mjs';
import { setOutputs } from './lib/github-actions.mjs';
import { apiGet, digestIssueBody, hasUpdateLabel } from './lib/github-api.mjs';
import { inspectImage } from './lib/icon-check.mjs';
import {
  OSI_LICENSES,
  detectNoClaudeLicense,
  detectSpecialLicense,
  isAllowedLicense,
  isNoClaudeLicense,
  isOsiLicense,
  normalizeLicenseToken,
  resolveUpstreamLicense,
  shouldProbeLicense,
} from './lib/license.mjs';
import { buildCatalogFromApps, loadExistingCatalogMap } from './build-catalog.mjs';
import { validateCatalog } from './validate-catalog.mjs';

export { OSI_LICENSES, detectNoClaudeLicense, isNoClaudeLicense, isOsiLicense, normalizeLicenseToken };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const PAYLOAD_HEADING = '### payload_json';
const MAX_ENTRIES = 50;
const MAX_BODY_BYTES = 64 * 1024;

const STRING_FIELDS = [
  'name', 'icon', 'description', 'description_en', 'category', 'default_version',
];

/**
 * 更新已收录条目：新内容覆盖旧条目，保留原 added_at。
 * released_at 是旧 default_version 的发布日期，版本变化后不得沿用，留给保鲜脚本重新写入。
 */
export function mergeUpdatedItem(existing, item) {
  const merged = { ...existing, ...item, added_at: existing.added_at || item.added_at };
  if (releaseRepo(merged) !== releaseRepo(existing) || merged.default_version !== existing.default_version) delete merged.released_at;
  return reorderCatalogFields(merged);
}

/** 转为 apps/ 真源条目：released_at 只存在于 catalog.json。 */
export function toAppItem(item) {
  const { released_at: _releasedAt, ...appItem } = item;
  return reorderCatalogFields(appItem);
}

function writeAppFile(appsDir, item) {
  const filePath = path.join(appsDir, `${item.id}.json`);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, formatAppJson(toAppItem(item)), 'utf8');
}

function usage() {
  console.error(
    [
      '用法: node scripts/ingest-issue.mjs [选项]',
      '  --issue <number>          读取该 Issue 正文（需 GITHUB_TOKEN/GH_TOKEN 或公开仓库）',
      '  --repo <owner/repo>       Issue 所在仓库；默认取 GITHUB_REPOSITORY',
      '  --body-file <path>        直接读取本地 Issue 正文（与 --issue 二选一）',
      '  --apps <dir>              apps/ 真源目录，读取与写入都在这里；默认仓库根 apps/',
      '  --catalog <path>          catalog.json 路径，提供动态字段并接收编译结果；默认仓库根目录',
      '  --out <path>              写入机器可读结果 JSON',
      '  --pr-body <path>          写入 PR 正文',
      '  --pr-title <path>         写入 PR 标题',
      '  --comment <path>          写入 Issue 评论素材（成功/重复）',
      '  --failure-comment <path>  写入失败说明（Issue 评论用）',
      '  --write                   实际写入 apps/<owner>/<repo>.json 与 catalog.json（默认 dry-run）',
      '  --update                  允许更新已收录条目（Issue 带 update 标签时自动启用，否则按重复处理）',
      '  --no-enrich               跳过上游仓库查询和图标探测，配合 --body-file 可离线运行',
      '  --dry-run                 不修改 apps/ 和 catalog.json，仍可输出结果文件（默认行为）',
    ].join('\n')
  );
}

function parseArgs(argv) {
  const args = {
    catalog: path.join(rootDir, 'catalog.json'),
    apps: path.join(rootDir, 'apps'),
    write: false,
    update: false,
    enrich: true,
  };
  const valueFlags = new Set([
    '--issue', '--repo', '--body-file', '--catalog', '--apps', '--out',
    '--pr-body', '--pr-title', '--comment', '--failure-comment',
  ]);

  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (valueFlags.has(flag)) {
      const value = argv[++i];
      if (value === undefined) throw new Error(`参数 ${flag} 缺少取值`);
      args[flag.slice(2).replace(/-([a-z])/g, (_m, c) => c.toUpperCase())] = value;
    } else if (flag === '--write') {
      args.write = true;
    } else if (flag === '--dry-run') {
      args.write = false;
    } else if (flag === '--update') {
      args.update = true;
    } else if (flag === '--no-enrich') {
      args.enrich = false;
    } else if (flag === '--help' || flag === '-h') {
      usage();
      process.exit(0);
    } else {
      throw new Error(`未知参数: ${flag}`);
    }
  }

  if (!args.bodyFile && !args.issue) throw new Error('必须提供 --issue 或 --body-file');
  if (!args.repo) args.repo = process.env.GITHUB_REPOSITORY || '';
  if (!args.bodyFile && !args.repo) {
    throw new Error('读取远程 Issue 时必须提供 --repo 或 GITHUB_REPOSITORY');
  }
  if (!args.bodyFile && !/^\d+$/.test(String(args.issue))) {
    throw new Error(`--issue 必须是数字: ${args.issue}`);
  }
  return args;
}

function apiHeaders() {
  const headers = {
    'User-Agent': 'YeZi-Issue-Ingest/1.0',
    Accept: 'application/vnd.github+json',
  };
  const token = resolveGitHubToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function loadIssue(args) {
  if (args.bodyFile) {
    const body = fs.readFileSync(args.bodyFile, 'utf8');
    if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) {
      throw new Error(`Issue 正文超过 ${MAX_BODY_BYTES} 字节上限`);
    }
    return { number: args.issue ? Number(args.issue) : null, body };
  }

  const url = `https://api.github.com/repos/${args.repo}/issues/${args.issue}`;
  const issue = await apiGet(url, apiHeaders());
  if (!issue || typeof issue.body !== 'string') {
    throw new Error(`读取 Issue 失败: ${url}`);
  }
  if (Buffer.byteLength(issue.body, 'utf8') > MAX_BODY_BYTES) {
    throw new Error(`Issue 正文超过 ${MAX_BODY_BYTES} 字节上限`);
  }
  return issue;
}

/**
 * 从 Issue 正文中提取 `### payload_json` 后的第一个 ```json 代码块。
 * 支持单对象与批量数组。
 */
export function extractPayload(body) {
  if (typeof body !== 'string' || !body.includes(PAYLOAD_HEADING)) {
    throw new Error(`Issue 正文缺少 '${PAYLOAD_HEADING}' 小节`);
  }
  const section = body.slice(body.indexOf(PAYLOAD_HEADING));
  const match = section.match(/```json\s*\r?\n([\s\S]*?)```/i);
  if (!match) throw new Error('payload_json 小节缺少 ```json 代码块');
  const text = match[1].trim();
  if (!text) throw new Error('payload_json 代码块为空');
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`payload_json 不是合法 JSON: ${err.message}`);
  }
}

export function itemCoord(item) {
  // 显式 owner/repo 优先于 id：id 是派生字段，不能让 payload 用 id 冒充另一个仓库。
  if (item && typeof item.owner === 'string' && typeof item.repo === 'string') {
    const owner = item.owner.trim().toLowerCase();
    const repo = item.repo.trim().toLowerCase().replace(/\.git$/i, '');
    if (owner && repo) return `${owner}/${repo}`;
  }
  if (item && typeof item.id === 'string') {
    const id = item.id.trim().toLowerCase();
    if (/^[a-z0-9-]+\/[a-z0-9._-]+$/.test(id)) return id;
  }
  return null;
}

/** 规范化 http(s) URL：补协议头，必要时编码空白并把协议头转为小写；无法解析时返回 undefined。 */
function normalizeHttpUrl(value) {
  let url = typeof value === 'string' ? value.trim() : '';
  if (!url) return undefined;
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  if (isValidHttpUrl(url)) return url;
  return URL.canParse(url) ? new URL(url).href : undefined;
}

const toCount = (value) => Math.max(0, Math.trunc(Number(value)) || 0);

/**
 * 纯归一化：把客户端 payload 变成 catalog.json 的磁盘形状。
 * facts 可来自 GitHub API（repo/release/deduced），也可为空（离线测试）。
 * warnings/reasons 由调用方传入并累积，便于 workflow 决策。
 */
export function normalizeItem(raw, today = todayAddedAt(), facts = {}, warnings = [], reasons = []) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('payload 条目必须是 JSON 对象');
  }
  const repo = facts.repo || {};
  const release = facts.release || null;
  const deduced = facts.deduced || null;

  const coord = itemCoord(raw);
  if (!coord) throw new Error("缺少 'id' 或 'owner'/'repo'");

  const [coordOwner, coordRepo] = coord.split('/');
  // 只有 owner/repo 同时存在时才视为显式坐标；否则统一以 coord 为准，避免只改一半造成坐标错位。
  const hasExplicitCoord = typeof raw.owner === 'string' && raw.owner.trim()
    && typeof raw.repo === 'string' && raw.repo.trim();
  const owner = hasExplicitCoord ? raw.owner.trim() : coordOwner;
  const repoName = hasExplicitCoord ? raw.repo.trim().replace(/\.git$/i, '') : coordRepo;

  const item = { ...raw };
  for (const field of STRING_FIELDS) {
    if (typeof item[field] === 'string') item[field] = item[field].trim();
  }

  item.owner = owner;
  item.repo = repoName;
  item.id = `${owner}/${repoName}`.toLowerCase();
  if (raw.id && String(raw.id).trim().toLowerCase() !== item.id) {
    warnings.push(`payload id '${raw.id}' 与 owner/repo 不一致，已规范为 '${item.id}'`);
  }

  item.name = item.name || repo.name || '';
  if (typeof item.name !== 'string' || !item.name.trim()) {
    throw new Error('缺少 name，且无法从上游仓库补齐');
  }
  item.name = item.name.trim();

  item.description = item.description
    || repo.description
    || (typeof item.description_en === 'string' ? item.description_en : '');
  if (typeof item.description !== 'string' || !item.description.trim()) {
    throw new Error('缺少 description，且无法从上游仓库补齐');
  }
  item.description = item.description.trim();
  if (item.description.length < 4) reasons.push('description 过短，建议人工补充');
  if (/<\/?[a-z][^>]*>/i.test(item.description)) reasons.push('description 含 HTML 标签');

  item.description_en = item.description_en || repo.description || item.description;
  if (typeof item.description_en !== 'string' || !item.description_en.trim()) {
    throw new Error('缺少 description_en，且无法从上游仓库补齐');
  }
  item.description_en = item.description_en.trim();

  if (!CATEGORY_NAME_BY_KEY.has(item.category)) {
    const guessed = guessCategory(repo.description || item.description, repo.topics);
    warnings.push(`category '${item.category || '(空)'}' 不合法，已推断为 '${guessed}'`);
    item.category = guessed;
  }
  item.category_name = CATEGORY_NAME_BY_KEY.get(item.category);
  item.icon_bg = item.icon_bg || CATEGORY_GRADIENTS[item.category];

  const candidates = Array.isArray(item.aliases)
    ? item.aliases
    : [item.name, repo?.name].map((name) => typeof name === 'string' ? name.toLowerCase() : '');
  const seenAliases = new Set([item.id]);
  item.aliases = [];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const alias = candidate.trim();
    const key = alias.toLowerCase();
    if (!key || seenAliases.has(key)) continue;
    seenAliases.add(key);
    item.aliases.push(alias);
    if (item.aliases.length === MAX_ALIASES) break;
  }

  const apiVersion = release && typeof release.tag_name === 'string' ? release.tag_name.trim() : '';
  if (apiVersion) {
    item.default_version = apiVersion;
  } else if (RELEASE_TAG_PATTERNS[item.id] && !isValidAppVersion(item.id, item.default_version)) {
    if (!isValidAppVersion(item.id, facts.existingVersion)) {
      throw new Error('未找到符合该应用 Release tag 规则的版本，请提供对应产品的 default_version');
    }
    item.default_version = facts.existingVersion;
  } else if (!item.default_version) {
    item.default_version = 'latest';
  }
  if (item.default_version === 'latest') warnings.push('default_version 仍为 latest，等待 refresh 脚本刷新');

  item.added_at = today;
  item.is_verified = true;

  // 手填协议仅用于回填，不能作为上游已核实的依据。
  const upstream = resolveUpstreamLicense(repo, facts.detectedLicense);
  const payloadLicense = typeof raw.license === 'string' ? raw.license.trim() : '';
  item.license = upstream || payloadLicense || 'Unknown';
  if (isNoClaudeLicense(upstream)) {
    reasons.push(`license '${item.license}' 为 No-Claude 特殊协议（非 OSI 白名单），需人工确认`);
  } else if (!upstream) {
    const detail = isAllowedLicense(item.license) ? '' : '，不在 OSI 白名单';
    reasons.push(`license '${item.license}' 上游协议未核实${detail}，需人工确认`);
  } else if (!isAllowedLicense(upstream)) {
    reasons.push(`license '${item.license}' 不在 OSI 白名单，需人工确认`);
  }

  item.stars = Number.isFinite(repo.stargazers_count) ? repo.stargazers_count : toCount(item.stars);
  item.forks = Number.isFinite(repo.forks_count) ? repo.forks_count : toCount(item.forks);

  item.homepage = normalizeHttpUrl(raw.homepage)
    || normalizeHttpUrl(repo.homepage)
    || `https://github.com/${owner}/${repoName}`;

  const rawPlatforms = Array.isArray(raw.platforms)
    ? raw.platforms.filter((p) => {
      if (VALID_PLATFORMS.has(p)) return true;
      warnings.push(`忽略无效平台 '${p}'`);
      return false;
    })
    : [];
  const platforms = rawPlatforms.length > 0
    ? [...new Set(rawPlatforms)]
    : (deduced && deduced.platforms ? deduced.platforms : []);
  if (platforms.length === 0) throw new Error('无法推断 platforms（payload 为空且上游无 Release 资产）');
  item.platforms = platforms;
  if (rawPlatforms.length === 0 && deduced?.guessed) {
    reasons.push('无法从 Release 资产识别平台，已默认填入三大桌面端，需人工确认');
  }

  const rawIdentifiers = raw.identifiers && typeof raw.identifiers === 'object' && !Array.isArray(raw.identifiers)
    ? raw.identifiers
    : {};
  const identifiers = {};
  for (const platform of PLATFORM_ORDER) {
    const fromPayload = Array.isArray(rawIdentifiers[platform])
      ? [...new Set(rawIdentifiers[platform].filter((v) => typeof v === 'string').map((v) => v.trim()).filter(Boolean))]
      : [];
    const fromDeduced = deduced && deduced.identifiers && Array.isArray(deduced.identifiers[platform])
      ? deduced.identifiers[platform]
      : [];
    identifiers[platform] = platforms.includes(platform)
      ? (fromPayload.length > 0 ? fromPayload : fromDeduced)
      : [];
    if (platforms.includes(platform) && identifiers[platform].length === 0) {
      reasons.push(`平台 '${platform}' 缺少可用标识符`);
    }
  }
  item.identifiers = identifiers;

  if (!item.icon) reasons.push('缺少可用图标');

  releaseRepo(item);
  // 其余可选字段仅由维护者管理。
  const ordered = {};
  for (const key of REQUIRED_FIELDS) {
    if (item[key] !== undefined && item[key] !== null && item[key] !== '') ordered[key] = item[key];
  }
  if (item.release_repo) ordered.release_repo = item.release_repo;
  return reorderCatalogFields(ordered);
}

/** 读取上游仓库事实；登记过 tag 规则的多产品仓库只取自身产品的 Release。 */
export async function fetchRepoFacts(owner, repoName, headers, options = {}) {
  const source = `${owner}/${repoName}`;
  const target = releaseRepo(options, source);
  const base = `https://api.github.com/repos/${source}`;
  const split = target !== source.toLowerCase();
  const releases = split ? `https://api.github.com/repos/${target}/releases` : `${base}/releases`;
  const repo = await apiGet(base, headers, options);
  if (!repo) throw new Error(`仓库不存在: ${owner}/${repoName}`);
  if (repo.archived) throw new Error(`仓库已归档: ${owner}/${repoName}`);
  if (repo.private) throw new Error(`仓库不是公开仓库: ${owner}/${repoName}`);
  if (repo.disabled) throw new Error(`仓库已禁用: ${owner}/${repoName}`);

  const tagPattern = RELEASE_TAG_PATTERNS[`${owner}/${repoName}`.toLowerCase()];
  let release;
  if (tagPattern) {
    const list = await apiGet(`${releases}?per_page=100`, headers, options);
    if (!Array.isArray(list)) throw new Error(`发布仓 ${target} Release 响应不完整`);
    const candidates = list.map((r) => ({
      tagName: r.tag_name,
      publishedAt: r.published_at,
      isDraft: r.draft,
      isPrerelease: r.prerelease,
      raw: r,
    }));
    release = pickLatestMatching(candidates, tagPattern)?.raw ?? null;
  } else {
    release = await apiGet(`${releases}/latest`, headers, { ...options, allow404: true });
    if (!release && split) {
      const list = await apiGet(`${releases}?per_page=100`, headers, options);
      if (!Array.isArray(list) || list.some((r) => !r.draft && !r.prerelease) || list.length === 100) {
        throw new Error(`无法确认发布仓 ${target} 的最新正式版`);
      }
    }
  }
  let detectedLicense = '';
  if (shouldProbeLicense(repo.license)) {
    try {
      const lic = await apiGet(`${base}/license`, headers, { ...options, allow404: true });
      if (typeof lic?.content === 'string' && lic.content.trim()) {
        detectedLicense = detectSpecialLicense(Buffer.from(lic.content, 'base64').toString('utf8'));
      }
    } catch {
      // 探测失败不阻断收录
    }
  }

  if (split && release && (!Array.isArray(release.assets) || !isNonEmptyString(release.tag_name))) {
    throw new Error(`发布仓 ${target} Release 响应不完整`);
  }
  const deduced = deducePlatformsAndIdentifiers(repo.name || repoName, release?.assets || []);
  return { repo, release, deduced, detectedLicense };
}

/** 更新时只用有效输入覆盖已核对的标识符，空数组是客户端占位值。 */
export function inheritPlatforms(raw, existing) {
  if (!existing) return raw;
  const platforms = Array.isArray(raw.platforms) && raw.platforms.some((p) => VALID_PLATFORMS.has(p))
    ? raw.platforms : existing.platforms;
  const identifiers = { ...raw.identifiers };
  for (const platform of platforms) {
    const ids = identifiers[platform];
    if (existing.identifiers?.[platform]?.length && !(Array.isArray(ids) && ids.some(isNonEmptyString))) {
      identifiers[platform] = existing.identifiers[platform];
    }
  }
  return { ...raw, platforms, identifiers };
}

export async function prepareItem(raw, ctx) {
  const coord = itemCoord(raw);
  if (!coord) throw new Error("缺少 'id' 或 'owner'/'repo'");
  if (!validReleaseRepo(coord)) throw new Error('非法 owner/repo');
  const existing = ctx.existing;
  if (!Object.hasOwn(raw, 'release_repo') && existing?.release_repo) {
    raw = { ...raw, release_repo: existing.release_repo };
  }
  const target = releaseRepo(raw, coord);
  const previous = existing ? releaseRepo(existing) : coord;
  const [owner, repoName] = coord.split('/');
  const warnings = [];
  const reasons = [];

  if (target !== previous) {
    const cross = target.split('/')[0] !== owner ? '跨 owner ' : '';
    reasons.push(`源码仓 ${coord}，发布仓 ${previous} → ${target}，需核实${cross}官方关联`);
  }

  let facts = {};
  if (ctx.enrich) {
    facts = await fetchRepoFacts(owner, repoName, ctx.headers, {
      release_repo: target, fetchImpl: ctx.fetchImpl, retryDelayMs: ctx.retryDelayMs,
    });
    const hasBuild = Array.isArray(facts.release?.assets) && facts.release.assets.some(a => isBuildAssetName(a?.name));
    if (target !== coord) {
      if (!facts.release?.tag_name || facts.release.draft || facts.release.prerelease) {
        throw new Error(`发布仓 ${target} 暂无符合规则的正式 Release`);
      }
      if (!hasBuild) throw new Error(`发布仓 ${target} 没有可识别的构建资产`);
    }
    if (facts.repo.fork) reasons.push('仓库是 fork，需人工确认是否为维护中的主仓库');
    if (!facts.release) {
      reasons.push('仓库没有最新 Release，需人工确认可下载性');
    } else if (!hasBuild) {
      reasons.push('最新 Release 没有二进制资产，需人工确认可下载性');
    }
  }

  const rawIcon = typeof raw.icon === 'string' ? raw.icon.trim() : '';
  let icon = /^https?:\/\//i.test(rawIcon) ? normalizeHttpUrl(rawIcon) || '' : '';
  if (rawIcon && !icon) warnings.push(`icon 不是 http(s) URL，已尝试自动探测: ${rawIcon}`);
  if (icon && ctx.enrich) {
    const checked = await inspectImage(icon, ctx.headers, { fetchImpl: ctx.fetchImpl });
    if (checked.ok === false) {
      warnings.push(`icon 不可用（${checked.reason}），已尝试自动探测: ${icon}`);
      icon = '';
    } else if (checked.ok === null) {
      warnings.push(`icon 当前网络无法验证（${checked.reason}），保留原 URL`);
    }
  }
  if (!icon && ctx.enrich) {
    const probed = await probeRepoLogo(owner, repoName, ctx.headers, facts.repo.default_branch || 'HEAD');
    if (probed) {
      const checked = await inspectImage(probed.url, ctx.headers);
      if (checked.ok === false) {
        warnings.push(`自动探测的 icon 不可用（${checked.reason}）: ${probed.url}`);
        reasons.push('未能确认应用图标，需人工补充');
      } else {
        icon = probed.url;
        warnings.push(`icon 自动探测（${probed.source}）`);
      }
    }
    if (!icon && facts.repo.owner && facts.repo.owner.avatar_url) {
      icon = facts.repo.owner.avatar_url;
      reasons.push('未探测到应用图标，暂用仓库头像');
    }
  }

  const item = normalizeItem({ ...raw, icon }, ctx.today, { ...facts, existingVersion: previous === target ? existing?.default_version : undefined }, warnings, reasons);
  const repoMeta = ctx.enrich
    ? {
      stars: facts.repo.stargazers_count,
      pushedAt: facts.repo.pushed_at,
      fork: Boolean(facts.repo.fork),
    }
    : null;
  return { item, warnings, reasons, repoMeta };
}

const REPUTATION_MIN_STARS = 50;
const REPUTATION_MAX_AGE_DAYS = 548; // 约 18 个月

export function isReputable(meta) {
  if (!meta) return false;
  if (meta.fork) return false;
  if (!Number.isFinite(meta.stars) || meta.stars < REPUTATION_MIN_STARS) return false;
  if (meta.pushedAt) {
    const ageDays = (Date.now() - new Date(meta.pushedAt).getTime()) / 86400000;
    if (!Number.isFinite(ageDays) || ageDays > REPUTATION_MAX_AGE_DAYS) return false;
  }
  return true;
}

function escapeTableCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function issueSourceLine(issue) {
  const number = issue.number ? `#${issue.number}` : '（本地预演）';
  const title = issue.title ? ` ${issue.title}` : '';
  const author = issue.user?.login ? ` @${issue.user.login}` : '';
  return `- 来源: ${number}${title}${author}`;
}

function buildPrBody(issue, { added, updated, skipped, warnings, reasons }) {
  const all = [...added, ...updated.map((u) => u.item)];
  const rows = all
    .map((item) => `| \`${escapeTableCell(item.id)}\` | \`${releaseRepo(item)}\` | ${escapeTableCell(item.name)} | \`${escapeTableCell(item.category)}\` | ${escapeTableCell(item.platforms.join(', '))} |`)
    .join('\n');

  const autoBlock = warnings.length
    ? `\n### 自动补全\n\n${warnings.map((w) => `- ${w}`).join('\n')}\n`
    : '';
  const reviewBlock = reasons.length
    ? `\n### 需要人工确认\n\n${reasons.map((r) => `- ${r}`).join('\n')}\n`
    : '';
  const skippedBlock = skipped.length
    ? `\n### 已跳过（已在清单中）\n\n${skipped.map((s) => `- \`${s.id}\`：${s.reason}`).join('\n')}\n`
    : '';
  const closing = issue.number ? `Closes #${issue.number}` : '';

  return `## 自动收录 PR

${issueSourceLine(issue)}

本次处理 ${all.length} 项：

| 源码 ID | 发布仓 | 名称 | 分类 | 平台 |
| --- | --- | --- | --- | --- |
${rows}
${autoBlock}
${reviewBlock}
${skippedBlock}
## 校验

- [x] 已解析 Issue 正文中的 \`payload_json\`
- [x] 已通过全量清单校验（\`validateCatalog\`）

${closing}

> 由 \`.github/workflows/issue-to-pr.yml\` 自动生成。
`;
}

function buildSuccessComment(issue, result) {
  const lines = result.ids.map((id) => `- \`${id}\``).join('\n');
  const review = result.needsReview
    ? `\n需要人工确认：\n\n${result.reasons.map((r) => `- ${r}`).join('\n')}\n`
    : '';
  return `## 收录处理结果

${issueSourceLine(issue)}

本次处理 ${result.ids.length} 项：

${lines}
${review}`;
}

function buildDuplicateComment(issue, skipped) {
  const lines = skipped.map((s) => `- \`${s.id}\`：${s.reason}`).join('\n');
  return `## 已收录，无需重复提交

${issueSourceLine(issue)}

以下条目已收录在 \`apps/\` 中，\`catalog.json\` 会在每日编译后同步：

${lines}

> 如需更新既有条目，请给 Issue 打 \`update\` 标签后重新运行。
`;
}

function buildFailureComment(issue, errors) {
  const lines = errors.map((e) => `- \`${e.id}\`：${e.msg}`).join('\n');
  return `## 自动收录未通过

${issueSourceLine(issue)}

收录申请未通过校验，未创建 PR。请核对以下问题后更新 Issue：

${lines}

> 收录要求见 \`CONTRIBUTING.md\`，校验规则见 \`scripts/ingest-issue.mjs\` 和 \`scripts/validate-catalog.mjs\`。
`;
}

function writeIfRequested(filePath, content) {
  if (filePath) fs.writeFileSync(filePath, content, 'utf8');
}

function writeResult(args, result) {
  setOutputs({
    action: result.action,
    needs_review: result.needsReview,
    ids: result.ids.join(', '),
  });
  if (args.out) fs.writeFileSync(args.out, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
}

function failWith(args, issue, errors) {
  for (const e of errors) console.error(`  ❌ [${e.id}]: ${e.msg}`);
  const result = {
    ok: false,
    action: 'error',
    issue: issue?.number || null,
    ids: [],
    needsReview: true,
    reasons: errors.map((e) => e.msg),
    warnings: [],
    skipped: [],
    errors,
  };
  writeResult(args, result);
  writeIfRequested(args.failureComment, buildFailureComment(issue || {}, errors));
  process.exitCode = 1;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`❌ ${err.message}`);
    usage();
    process.exitCode = 1;
    return;
  }

  let issue;
  try {
    issue = await loadIssue(args);
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exitCode = 1;
    return;
  }

  if (hasUpdateLabel(issue)) args.update = true;

  const catalogPath = path.resolve(args.catalog);
  const appsDir = path.resolve(args.apps);
  let catalog;
  try {
    // 以 apps/ 为准去重，当天已合入但尚未编译进 catalog.json 的应用也能识别。
    if (!fs.existsSync(appsDir)) throw new Error(`目录不存在: ${appsDir}`);
    catalog = buildCatalogFromApps(appsDir, loadExistingCatalogMap(catalogPath));
  } catch (err) {
    return failWith(args, issue, [{ id: 'apps/', msg: `读取 apps/ 失败: ${err.message}` }]);
  }

  let parsed;
  try {
    parsed = extractPayload(issue.body);
  } catch (err) {
    return failWith(args, issue, [{ id: 'payload_json', msg: err.message }]);
  }

  const incoming = Array.isArray(parsed) ? parsed : [parsed];
  if (incoming.length === 0) {
    return failWith(args, issue, [{ id: 'payload_json', msg: '数组为空，没有可收录条目' }]);
  }
  if (incoming.length > MAX_ENTRIES) {
    return failWith(args, issue, [{ id: 'payload_json', msg: `条目数 ${incoming.length} 超过上限 ${MAX_ENTRIES}` }]);
  }

  const today = todayAddedAt();
  const headers = apiHeaders();
  const known = new Map();
  for (const item of catalog) {
    const coord = itemCoord(item);
    if (coord) known.set(coord, item);
  }

  const added = [];
  const updated = [];
  const skipped = [];
  const errors = [];
  const warnings = [];
  const reasons = [];
  const repoMetas = [];
  const seen = new Set();

  for (let i = 0; i < incoming.length; i++) {
    const raw = incoming[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      errors.push({ id: `第 ${i + 1} 项`, msg: '必须是 JSON 对象' });
      continue;
    }
    const coord = itemCoord(raw) || `第 ${i + 1} 项`;
    if (seen.has(coord)) {
      errors.push({ id: coord, msg: '同一 Issue 内重复出现' });
      continue;
    }
    seen.add(coord);

    const existing = known.get(coord);
    if (existing && !args.update) {
      skipped.push({ id: coord, reason: '已在清单中，未重复写入' });
      continue;
    }

    try {
      const prepared = await prepareItem(inheritPlatforms(raw, existing), {
        enrich: args.enrich, headers, today, existing,
      });
      warnings.push(...prepared.warnings);
      reasons.push(...prepared.reasons);

      if (existing) {
        updated.push({ item: prepared.item, existing });
      } else {
        added.push(prepared.item);
      }
      repoMetas.push(prepared.repoMeta);
    } catch (err) {
      errors.push({ id: coord, msg: err.message });
    }
  }

  if (errors.length > 0) return failWith(args, issue, errors);

  const addedIds = added.map((item) => item.id);
  const updatedIds = updated.map((u) => u.item.id);
  const result = {
    ok: true,
    action: added.length ? 'add' : updated.length ? 'update' : 'duplicate',
    issue: issue.number || null,
    author: issue.user?.login || null,
    authorAssociation: issue.author_association || null,
    bodyDigest: digestIssueBody(issue.body),
    update: args.update,
    ids: [...addedIds, ...updatedIds],
    needsReview: reasons.length > 0,
    reputationOk: repoMetas.length > 0 && repoMetas.every(isReputable),
    reasons: [...new Set(reasons)],
    warnings: [],
    skipped,
    added: addedIds,
    updated: updatedIds,
  };

  if (result.action === 'duplicate') {
    writeResult(args, result);
    writeIfRequested(args.comment, buildDuplicateComment(issue, skipped));
    console.log(`ℹ️ 没有新增条目（跳过 ${skipped.length} 项）。`);
    return;
  }

  const next = catalog.map((entry) => {
    const change = updated.find((u) => itemCoord(entry) === itemCoord(u.item));
    return change ? mergeUpdatedItem(change.existing, change.item) : entry;
  });
  for (const item of added) next.push(item);
  next.sort(compareCatalogItems);

  const { errors: schemaErrors, warnings: schemaWarnings } = validateCatalog(next);
  if (schemaErrors.length > 0) {
    return failWith(args, issue, schemaErrors);
  }
  warnings.push(...schemaWarnings.map((w) => `[${w.id}] ${w.msg}`));
  result.warnings = [...new Set(warnings)];

  if (args.write) {
    for (const item of added) writeAppFile(appsDir, item);
    for (const u of updated) writeAppFile(appsDir, mergeUpdatedItem(u.existing, u.item));
    fs.writeFileSync(catalogPath, formatCatalogJson(next), 'utf8');
  }

  const suffix = issue.number ? ` (#${issue.number})` : '';
  let prTitle;
  if (added.length === 0) {
    prTitle = `feat(catalog): 更新 ${result.ids.join(', ')}${suffix}`;
  } else if (added.length === 1) {
    prTitle = `feat(catalog): 收录 ${result.ids[0]}${suffix}`;
  } else {
    prTitle = `feat(catalog): 批量收录 ${added.length} 项${suffix}`;
  }

  writeResult(args, result);
  writeIfRequested(args.prTitle, `${prTitle}\n`);
  writeIfRequested(args.prBody, buildPrBody(issue, { added, updated, skipped, warnings: result.warnings, reasons: result.reasons }));
  writeIfRequested(args.comment, buildSuccessComment(issue, result));

  console.log(`${args.write ? '✅' : '🧪 [dry-run]'} ${result.action} ${result.ids.length} 项: ${result.ids.join(', ')}`);
  if (result.warnings.length) console.log(`⚠️ 自动补全: ${result.warnings.join(' | ')}`);
  if (result.needsReview) console.log(`👀 需要人工确认: ${result.reasons.join(' | ')}`);
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  main().catch((err) => {
    console.error(`❌ ${err.message}`);
    process.exitCode = 1;
  });
}
