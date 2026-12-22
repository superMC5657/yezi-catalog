#!/usr/bin/env node
// 安全提取并应用 PR 中 apps/<owner>/<repo>.json 的变更到当前工作区。
// 专供 catalog-gate.yml（pull_request_target）使用：
// - 只读取 PR 变更列表中 apps/ 下的路径，忽略其他目录（绝不触碰 scripts/、.github/ 等）；
// - 严格校验路径为小写 apps/<owner>/<repo>.json 且解析后位于 apps/ 内；
// - 通过 git ls-tree 校验对象必须是 100644 blob（拒绝符号链接、可执行文件、子模块），
//   再以 blob SHA 经 git cat-file blob 读取原始内容。

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const APP_PATH_RE = /^apps\/[a-z0-9-]+\/[a-z0-9._-]+\.json$/;
const TREE_BLOB_RE = /^100644 blob ([0-9a-f]{40})\t(.+)$/;

function defaultExec(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd,
    encoding: opts.encoding ?? 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 32 * 1024 * 1024,
  });
  return { status: res.status ?? 1, stdout: res.stdout, stderr: res.stderr };
}

export function assertSafeAppPath(filePath, rootDir = process.cwd()) {
  if (typeof filePath !== 'string' || !APP_PATH_RE.test(filePath)) {
    throw new Error(`apps/ 下仅允许小写 apps/<owner>/<repo>.json 文件，检测到非法路径: ${filePath}`);
  }
  const appsRoot = path.resolve(rootDir, 'apps');
  const resolved = path.resolve(rootDir, filePath);
  if (!resolved.startsWith(appsRoot + path.sep)) {
    throw new Error(`路径越出 apps/ 目录边界: ${filePath}`);
  }
  return resolved;
}

export function parseBlobTreeLine(line, expectedPath) {
  const trimmed = String(line || '').trim();
  const match = TREE_BLOB_RE.exec(trimmed);
  if (!match || match[2] !== expectedPath) {
    throw new Error(`apps/ 下仅允许普通文本文件 (100644 blob)，检测到异常条目: ${expectedPath} (${trimmed || 'missing'})`);
  }
  return match[1];
}

export function fetchPrFiles(repo, prNumber, exec = defaultExec) {
  const res = exec('gh', ['api', '--paginate', '--slurp', `repos/${repo}/pulls/${prNumber}/files`]);
  if (res.status !== 0) {
    throw new Error(`读取 PR #${prNumber} 文件列表失败: ${(res.stderr || res.stdout || '').trim()}`);
  }
  const parsed = JSON.parse(res.stdout || '[]');
  if (!Array.isArray(parsed)) {
    throw new Error(`PR #${prNumber} 文件列表返回格式异常`);
  }
  return parsed.flat();
}

export function applyPrApps({ repo, prNumber, headSha, rootDir = process.cwd() }, deps = {}) {
  if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error(`非法仓库名: ${repo}`);
  }
  if (!/^[0-9]+$/.test(String(prNumber))) {
    throw new Error(`非法 PR 编号: ${prNumber}`);
  }
  if (!/^[0-9a-f]{40}$/.test(String(headSha))) {
    throw new Error(`非法 head SHA: ${headSha}`);
  }

  const exec = deps.exec || defaultExec;
  const files = deps.files ?? fetchPrFiles(repo, prNumber, exec);
  const applied = [];
  const removed = [];

  const removeFile = (filePath) => {
    const absPath = assertSafeAppPath(filePath, rootDir);
    fs.rmSync(absPath, { force: true });
    removed.push(filePath);
  };

  const writeFileFromHead = (filePath) => {
    const absPath = assertSafeAppPath(filePath, rootDir);
    const treeRes = exec('git', ['ls-tree', headSha, '--', filePath], { cwd: rootDir });
    if (treeRes.status !== 0) {
      throw new Error(`git ls-tree 失败 (${filePath}): ${(treeRes.stderr || '').trim()}`);
    }
    const blobSha = parseBlobTreeLine(treeRes.stdout, filePath);
    const blobRes = exec('git', ['cat-file', 'blob', blobSha], { cwd: rootDir, encoding: null });
    if (blobRes.status !== 0) {
      throw new Error(`git cat-file 失败 (${filePath}): ${String(blobRes.stderr || '').trim()}`);
    }
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, blobRes.stdout);
    applied.push(filePath);
  };

  for (const entry of files) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.status === 'renamed' && typeof entry.previous_filename === 'string' && entry.previous_filename.startsWith('apps/')) {
      removeFile(entry.previous_filename);
    }
    if (typeof entry.filename !== 'string' || !entry.filename.startsWith('apps/')) {
      continue;
    }
    if (entry.status === 'removed') {
      removeFile(entry.filename);
    } else {
      writeFileFromHead(entry.filename);
    }
  }

  return { applied, removed, total: applied.length + removed.length };
}

export function parseArgs(argv) {
  const opts = { repo: '', prNumber: '', headSha: '', rootDir: process.cwd() };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--repo') opts.repo = argv[++i] || '';
    else if (arg === '--pr') opts.prNumber = argv[++i] || '';
    else if (arg === '--head-sha') opts.headSha = argv[++i] || '';
    else if (arg === '--root') opts.rootDir = path.resolve(argv[++i] || '.');
    else throw new Error(`未知参数: ${arg}`);
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const result = applyPrApps(opts);
    console.log(`已安全应用 ${result.total} 处 apps/ 变更（写入 ${result.applied.length}，删除 ${result.removed.length}）。`);
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exitCode = 1;
  }
}
