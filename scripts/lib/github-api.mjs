import { createHash } from 'node:crypto';

const MAX_ATTEMPTS = 3;

/** GET GitHub REST API 并解析 JSON；失败有限重试，allow404 时 404 返回 null。 */
export async function apiGet(url, headers, { allow404 = false, fetchImpl = fetch, retryDelayMs = 1500 } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(20000) });
      if (res.status === 404 && allow404) return null;
      if (!res.ok) throw new Error(`GitHub API ${res.status}: ${url}`);
      return await res.json();
    } catch (err) {
      lastError = err;
      if (attempt < MAX_ATTEMPTS) await new Promise((r) => setTimeout(r, retryDelayMs * attempt));
    }
  }
  throw lastError;
}

/** Issue 正文摘要：收录时记录、合并前比对，确认两次读到的是同一份内容。 */
export function digestIssueBody(body) {
  return createHash('sha256').update(String(body ?? ''), 'utf8').digest('hex');
}

/** 兼容 REST 的标签数组和 GraphQL 的 labels.nodes。 */
export function hasUpdateLabel(issue) {
  const labels = issue.labels?.nodes ?? issue.labels ?? [];
  return labels.some((label) => (label?.name ?? label) === 'update');
}

export function matchesSubmission(issue, { bodyDigest, update }) {
  return digestIssueBody(issue.body) === bodyDigest &&
    (update === undefined || hasUpdateLabel(issue) === update);
}
