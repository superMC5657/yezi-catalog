#!/usr/bin/env node

/**
 * refresh-catalog.mjs
 *
 * 自动保鲜收录清单脚本：
 * 经 GitHub GraphQL API 每批合并查询多个仓库的 Stars、Forks 与最新 Release，
 * 并同步更新 catalog.json。查询必须携带 Token（GITHUB_TOKEN / GH_TOKEN）。
 *
 * 用法:
 *   node scripts/refresh-catalog.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RELEASE_TAG_PATTERNS, formatCatalogJson, resolveGitHubToken } from './lib/catalog-shared.mjs';
import { reorderCatalogFields } from './ingest-issue.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const catalogPath = path.join(rootDir, 'catalog.json');

const GRAPHQL_URL = 'https://api.github.com/graphql';
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_ATTEMPTS = 3;

/** 每次请求合并的仓库数：过大容易触发 GitHub 网关超时。 */
export const BATCH_SIZE = 50;

/** 限流：继续请求只会加重负担，调用方应停止后续批次。 */
export class RateLimitError extends Error {}

/** 条目的小写 owner/repo 坐标。 */
const coordKey = (item) => `${item.owner}/${item.repo}`.toLowerCase();

const RECENT_RELEASES = 'releases(first: 100, orderBy: { field: CREATED_AT, direction: DESC }) '
  + '{ nodes { tagName publishedAt isDraft isPrerelease } }';

export function buildBatchQuery(items) {
  const fields = items.map((item, i) => {
    const extra = RELEASE_TAG_PATTERNS[coordKey(item)] ? ` ${RECENT_RELEASES}` : '';
    return `r${i}: repository(owner: ${JSON.stringify(item.owner)}, name: ${JSON.stringify(item.repo)}) { ...RepoFields${extra} }`;
  });
  return `query {
  ${fields.join('\n  ')}
}
fragment RepoFields on Repository {
  stargazerCount
  forkCount
  description
  licenseInfo { spdxId }
  latestRelease { tagName publishedAt }
}`;
}

/** ISO 时间戳取 UTC 日期（YYYY-MM-DD）；无法解析时返回 null。 */
export function toUtcDate(iso) {
  const time = typeof iso === 'string' ? Date.parse(iso) : NaN;
  return Number.isNaN(time) ? null : new Date(time).toISOString().slice(0, 10);
}

/**
 * 选出条目对应的 Release：多产品仓库按登记的 tag 规则取最新正式版，其余取 latest。
 * null 表示确认没有正式版；多产品仓库只查最近一页，未匹配时返回 undefined，调用方保留原值。
 */
export function pickRelease(item, repo) {
  const pattern = RELEASE_TAG_PATTERNS[coordKey(item)];
  if (!pattern) return repo.latestRelease;
  return repo.releases?.nodes?.find((r) => !r.isDraft && !r.isPrerelease && pattern.test(r.tagName));
}

/**
 * 把单仓查询结果写入条目：只刷新动态字段（stars / forks / default_version / released_at），
 * 静态字段以 apps/ 为准，仅在缺失时兜底补全。
 * 没有正式 Release 时保留安装用的默认版本，撤销榜单日期。
 */
export function applyRepoData(item, repo) {
  item.stars = repo.stargazerCount ?? item.stars;
  item.forks = repo.forkCount ?? item.forks;
  if ((!item.license || item.license === 'Unknown') && repo.licenseInfo?.spdxId) {
    item.license = repo.licenseInfo.spdxId;
  }
  if (!item.description_en && repo.description) {
    item.description_en = repo.description;
  }
  const release = pickRelease(item, repo);
  if (release === null) {
    delete item.released_at;
  } else if (release?.tagName) {
    item.default_version = release.tagName;
    const releasedAt = toUtcDate(release.publishedAt);
    if (releasedAt) item.released_at = releasedAt;
    else delete item.released_at;
  }
  return item;
}

function isRateLimited(res, body) {
  if (res.status === 429) return true;
  if (res.status === 403 && (res.headers.get('retry-after') || res.headers.get('x-ratelimit-remaining') === '0')) {
    return true;
  }
  return Boolean(body?.errors?.some((e) => e?.type === 'RATE_LIMITED'));
}

/**
 * 查询一批仓库，返回与 items 等长的数组；查不到的仓库（删除 / 转私有）对应 null，不影响同批其他仓库。
 * 网络错误、超时与 5xx 有限重试；限流抛 RateLimitError。
 */
export async function fetchRepoBatch(items, { token, fetchImpl = fetch, retryDelayMs = 2000 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (attempt > 1) await new Promise((r) => setTimeout(r, retryDelayMs * (attempt - 1)));
    let res;
    let body = null;
    try {
      res = await fetchImpl(GRAPHQL_URL, {
        method: 'POST',
        headers: {
          'User-Agent': 'YeZi-Catalog-Refresher/2.0.0',
          'Content-Type': 'application/json',
          Authorization: `bearer ${token}`,
        },
        body: JSON.stringify({ query: buildBatchQuery(items) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      body = await res.json().catch(() => null);
    } catch (err) {
      lastError = err;
      continue;
    }
    if (isRateLimited(res, body)) throw new RateLimitError(`触发 GitHub 速率限制 (HTTP ${res.status})`);
    if (res.ok && body?.data) {
      // 字段查询出错也可能得到 latestRelease: null，不能据此判定正式版已撤回。
      const errors = body.errors ?? [];
      const failed = new Set(errors.map((error) => error?.path?.[0]));
      return items.map((_, i) => {
        const alias = `r${i}`;
        const repo = body.data[alias];
        if (failed.has(alias) || (failed.has(undefined) && repo?.latestRelease == null)) return null;
        return repo ?? null;
      });
    }
    lastError = new Error(`HTTP ${res.status} ${body?.message || body?.errors?.[0]?.message || ''}`.trim());
    if (res.status >= 400 && res.status < 500) break;
  }
  throw lastError;
}

/** 按批刷新整份清单（原地更新）；失败的批次与查不到的仓库保留原有数据。返回成功刷新的条目数。 */
export async function refreshCatalog(catalog, options = {}) {
  let updated = 0;
  for (let start = 0; start < catalog.length; start += BATCH_SIZE) {
    const batch = catalog.slice(start, start + BATCH_SIZE);
    const range = `${start + 1}-${start + batch.length}/${catalog.length}`;
    let repos;
    try {
      repos = await fetchRepoBatch(batch, options);
    } catch (err) {
      if (err instanceof RateLimitError) {
        console.warn(`[${range}] ⚠️ ${err.message}，停止后续刷新。`);
        break;
      }
      console.error(`[${range}] ❌ 批次请求失败，保留原有数据:`, err.message);
      continue;
    }
    batch.forEach((item, i) => {
      if (!repos[i]) {
        console.warn(`⚠️ 未查到仓库，保留原有数据: ${item.owner}/${item.repo}`);
        return;
      }
      const before = item.default_version;
      applyRepoData(item, repos[i]);
      if (item.default_version !== before) {
        console.log(`🏷️ ${item.owner}/${item.repo}: ${before} ➔ ${item.default_version}`);
      }
      updated++;
    });
    console.log(`[${range}] ✅ 批次完成`);
  }
  return updated;
}

async function main() {
  if (!fs.existsSync(catalogPath)) {
    console.error(`❌ 未找到收录清单文件: ${catalogPath}`);
    process.exit(1);
  }
  const token = resolveGitHubToken();
  if (!token) {
    console.error('❌ 未检测到 GITHUB_TOKEN / GH_TOKEN：GitHub GraphQL API 不支持匿名访问。');
    process.exit(1);
  }

  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  // added_at 写回保护快照：记录进入时的各条 added_at，写回前校验，防误删/误改。
  const addedAtSnapshot = new Map(catalog.map((item) => [coordKey(item), item.added_at]));
  console.log(`📋 开始保鲜收录库，已载入 ${catalog.length} 款应用...`);

  const updatedCount = await refreshCatalog(catalog, { token });
  if (catalog.length > 0 && updatedCount === 0) {
    console.error('❌ 没有任何应用刷新成功，不写回清单。');
    process.exit(1);
  }

  for (const item of catalog) {
    const key = coordKey(item);
    if (item.added_at !== addedAtSnapshot.get(key)) {
      console.error(`❌ added_at 保护断言失败 (${key})：进入时为 ${addedAtSnapshot.get(key)}，当前为 ${item.added_at}，拒绝写回。`);
      process.exit(1);
    }
  }

  // 重排字段顺序，避免补全缺失字段后破坏固定 schema 顺序。
  // 仅写回根目录 catalog.json（apps/ 只存各应用基础静态数据，不随每日刷星产生噪音 diff）。
  fs.writeFileSync(catalogPath, formatCatalogJson(catalog.map((item) => reorderCatalogFields(item))), 'utf8');
  console.log(`💾 已写回清单仓库: ${path.relative(rootDir, catalogPath)}`);
  console.log(`\n🎉 保鲜完成！已成功保鲜 ${updatedCount}/${catalog.length} 款应用数据。`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  await main();
}
