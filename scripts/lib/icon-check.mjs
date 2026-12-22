/**
 * icon-check.mjs
 *
 * 图标 URL 的唯一校验入口：协议、内网地址、重定向、类型与体积上下限都在这里判断。
 */

import { BlockList, isIP } from 'node:net';
import { apiGet } from './github-api.mjs';

export const MIN_IMAGE_BYTES = 300; // 排除 Git LFS 指针（约 130 字节）等无效文件
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_REDIRECTS = 3;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg|ico)$/i;

// 非公网网段（IANA special-purpose registry）；IPv4 规则同样命中 ::ffff:a.b.c.d 形式的映射地址。
const NON_PUBLIC_SUBNETS = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
  ['::', 96], // 未指定、回环与已废弃的 IPv4-compatible
  ['64:ff9b::', 96], ['64:ff9b:1::', 48], // NAT64，可转译到内网 IPv4
  ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
];
const NON_PUBLIC = new BlockList();
for (const [address, prefix] of NON_PUBLIC_SUBNETS) {
  NON_PUBLIC.addSubnet(address, prefix, isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

/** 主机名是否指向本机或内网。只看字面值，不做 DNS 解析。 */
export function isPrivateHost(hostname) {
  // URL.hostname 会为 IPv6 保留方括号，并保留域名的尾点（"localhost."）。
  const host = String(hostname || '').toLowerCase().trim().replace(/^\[(.*)\]$/, '$1').replace(/\.+$/, '');
  if (!host) return true;
  const family = isIP(host);
  if (family) return NON_PUBLIC.check(host, family === 6 ? 'ipv6' : 'ipv4');
  return /(?:^|\.)(?:localhost|local|internal)$/.test(host);
}

/** 对仓库相对路径逐段做 URL 编码，避免空格等字符生成非法 raw URL。 */
export function encodeRepoPath(repoPath) {
  return String(repoPath || '').split('/').map(encodeURIComponent).join('/');
}

function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * 把 raw.githubusercontent / jsDelivr 的 URL 还原成 owner/repo/ref/path，
 * 以便用 GitHub Contents API 验证，避免依赖 raw 域名可达性。
 */
export function parseGitHubIconUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts.length < 4) return null;
  if (parsed.hostname === 'raw.githubusercontent.com') {
    // branch 含 / 时无法可靠拆分，交给 fetch 兜底。
    if (parts[3].includes('%2F')) return null;
    const [owner, repo, ref, ...rest] = parts.map(decodeSegment);
    return { owner, repo, ref, path: rest.join('/') };
  }
  if (parsed.hostname === 'cdn.jsdelivr.net' && parts[0] === 'gh') {
    const [, owner, repoRef, ...rest] = parts.map(decodeSegment);
    const [repo, ref] = repoRef.split('@');
    if (owner && repo && ref) return { owner, repo, ref, path: rest.join('/') };
  }
  return null;
}

/** 有限读取响应体，超限时返回 null，避免超大文件耗尽内存。 */
export async function readLimitedBytes(res, maxBytes = MAX_IMAGE_BYTES) {
  if (Number(res.headers.get('content-length')) > maxBytes) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body ?? []) {
    total += chunk.byteLength;
    if (total > maxBytes) return null; // 提前退出循环会自动取消流
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

function checkSize(bytes) {
  if (bytes < MIN_IMAGE_BYTES) return `文件过小（${bytes} B）`;
  if (bytes > MAX_IMAGE_BYTES) return `图标体积超过上限（${bytes} B）`;
  return null;
}

/** 校验目标 URL；重定向的每一跳都走同一规则。返回错误原因，合法时返回 null。 */
function rejectUrl(parsed) {
  if (parsed.protocol !== 'https:') return '不是 https URL';
  if (isPrivateHost(parsed.hostname)) return '拒绝内网/本机地址';
  return null;
}

async function inspectGitHubFile(gh, headers, options) {
  const contents = await apiGet(
    `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}`
      + `/contents/${encodeRepoPath(gh.path)}?ref=${encodeURIComponent(gh.ref)}`,
    headers,
    { ...options, allow404: true }
  );
  if (!contents) return null;
  if (contents.type !== 'file') return { ok: false, reason: `不是文件（${contents.type ?? '目录'}）` };
  if (!IMAGE_EXT_RE.test(gh.path)) return { ok: false, reason: '不是图片扩展名' };
  const sizeError = checkSize(contents.size);
  return sizeError ? { ok: false, reason: sizeError } : { ok: true, bytes: contents.size };
}

async function fetchFollowingRedirects(url, fetchImpl) {
  let current = url;
  for (let hop = 0; hop <= MAX_IMAGE_REDIRECTS; hop++) {
    const res = await fetchImpl(current.href, {
      headers: { 'User-Agent': 'YeZi-Catalog/1.0' },
      redirect: 'manual',
      signal: AbortSignal.timeout(12000),
    });
    if (res.status < 300 || res.status >= 400) return { res };
    const location = res.headers.get('location');
    if (!location) return { reason: `HTTP ${res.status} 缺少 Location` };
    try {
      current = new URL(location, current);
    } catch {
      return { reason: '重定向目标不是合法 URL' };
    }
    const rejected = rejectUrl(current);
    if (rejected) return { reason: `重定向目标${rejected}` };
  }
  return { reason: '重定向次数过多' };
}

/**
 * 三态图标检查：ok=true 可用；ok=false 明确不可用；ok=null 当前网络验证不了。
 * GitHub 托管的图标走 Contents API，其余直连并逐跳校验重定向，防止 SSRF 与 OOM。
 */
export async function inspectImage(url, headers, { fetchImpl = fetch, retryDelayMs } = {}) {
  let parsed;
  try {
    if (/\s/.test(url)) throw new Error('含空白');
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: '非法 URL' };
  }
  const rejected = rejectUrl(parsed);
  if (rejected) return { ok: false, reason: rejected };

  try {
    const gh = parseGitHubIconUrl(url);
    // 404 可能只是 branch 名含 / 导致解析错误，继续直连兜底。
    const viaApi = gh && await inspectGitHubFile(gh, headers, { fetchImpl, retryDelayMs });
    if (viaApi) return viaApi;

    const { res, reason } = await fetchFollowingRedirects(parsed, fetchImpl);
    if (reason) return { ok: false, reason };
    if (res.status !== 200) return { ok: false, reason: `HTTP ${res.status}` };
    const type = res.headers.get('content-type') || '';
    if (!/^image\/|octet-stream|svg/.test(type)) return { ok: false, reason: `content-type ${type || '(空)'}` };
    const bytes = await readLimitedBytes(res);
    if (!bytes) return { ok: false, reason: '图标体积超过上限' };
    const sizeError = checkSize(bytes.length);
    return sizeError ? { ok: false, reason: sizeError } : { ok: true, bytes: bytes.length };
  } catch (err) {
    return { ok: null, reason: err.message };
  }
}
