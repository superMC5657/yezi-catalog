#!/usr/bin/env node
// 安全执行 PR 自动合并：轮询等待状态稳定后按模式合并，并复查真实 state。
// - native：CLEAN 直接合并，BLOCKED / BEHIND 启用原生 auto-merge，其余状态失败；
// - direct：只做直接合并，门禁未通过（BLOCKED / BEHIND）或不可合并（DIRTY / DRAFT）时失败。
// 两种模式都不会绕过 ruleset 强行合并。结果写入 GITHUB_OUTPUT：merge_status / merge_state / merged。

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execCommand } from './lib/exec.mjs';
import { annotate, setOutputs } from './lib/github-actions.mjs';

const MAX_POLLS = 6;
const POLL_MS = 3000;
const BLOCKED_RETRIES = 2;
const WAIT_POLLS = 30;
const WAIT_MS = 10_000;
const DIRECT_REFUSED_STATES = new Set(['BLOCKED', 'BEHIND', 'DIRTY', 'DRAFT']);

const mergeResult = (status, prState, mergeStateStatus, reason) => ({
  status,
  merged: status === 'merged',
  prState,
  mergeStateStatus,
  reason,
});

const defaultExecGh = (args) => execCommand('gh', args);

const defaultSleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

function viewPr(execGh, pr, repo) {
  const res = execGh(['pr', 'view', String(pr), '--repo', repo, '--json', 'state,mergeStateStatus,autoMergeRequest,headRefOid']);
  if (res.status !== 0) return { ok: false, error: (res.stderr || res.stdout || 'gh pr view failed').trim() };
  try {
    const d = JSON.parse(res.stdout || '{}');
    return {
      ok: true,
      state: d.state || 'UNKNOWN',
      mergeStateStatus: d.mergeStateStatus || 'UNKNOWN',
      autoMergeEnabled: d.autoMergeRequest != null,
      headRefOid: d.headRefOid || '',
    };
  } catch (e) {
    return { ok: false, error: `invalid gh pr view json: ${e.message}` };
  }
}

function mergeArgs(pr, repo, { auto = false, headSha = '' }) {
  const args = ['pr', 'merge', String(pr), '--repo', repo];
  if (auto) args.push('--auto');
  args.push('--squash');
  if (headSha) args.push('--match-head-commit', headSha);
  return args;
}

function directMerge(execGh, opts, mergeState) {
  const res = execGh(mergeArgs(opts.pr, opts.repo, { headSha: opts.headSha }));
  if (res.status === 0) return mergeResult('merged', 'MERGED', mergeState, `direct merge (${mergeState})`);
  const err = (res.stderr || res.stdout || 'gh pr merge failed').trim();
  if (/already merged/i.test(err)) {
    const post = viewPr(execGh, opts.pr, opts.repo);
    if (post.ok && post.state === 'MERGED') return mergeResult('merged', 'MERGED', post.mergeStateStatus, 'already merged');
  }
  return mergeResult('failed', 'OPEN', mergeState, `direct merge failed: ${err}`);
}

function autoMerge(execGh, opts, snap) {
  if (snap.autoMergeEnabled) return mergeResult('auto_merge_enabled', snap.state, snap.mergeStateStatus, 'auto-merge already enabled');
  const res = execGh(mergeArgs(opts.pr, opts.repo, { auto: true, headSha: opts.headSha }));
  if (res.status === 0) {
    const post = viewPr(execGh, opts.pr, opts.repo);
    if (post.ok && post.state === 'MERGED') return mergeResult('merged', 'MERGED', post.mergeStateStatus, 'merged via auto-merge');
    return mergeResult('auto_merge_enabled', post.ok ? post.state : 'OPEN', post.ok ? post.mergeStateStatus : snap.mergeStateStatus, 'auto-merge enabled');
  }
  const err = (res.stderr || res.stdout || 'gh pr merge --auto failed').trim();
  if (/already merged/i.test(err)) {
    const post = viewPr(execGh, opts.pr, opts.repo);
    if (post.ok && post.state === 'MERGED') return mergeResult('merged', 'MERGED', post.mergeStateStatus, 'already merged');
  }
  if (/in clean status/i.test(err)) {
    const post = viewPr(execGh, opts.pr, opts.repo);
    if (post.ok && post.state === 'MERGED') return mergeResult('merged', 'MERGED', post.mergeStateStatus, 'merged before fallback');
    if (post.ok && post.state === 'OPEN' && post.mergeStateStatus === 'CLEAN') return directMerge(execGh, opts, 'CLEAN');
  }
  return mergeResult('failed', snap.state, snap.mergeStateStatus, `auto-merge failed: ${err}`);
}

async function attemptMerge(opts, execGh, sleep) {
  const maxPolls = opts.maxPolls ?? MAX_POLLS;
  const pollMs = opts.pollIntervalMs ?? POLL_MS;

  let snap = viewPr(execGh, opts.pr, opts.repo);
  let blockedRetries = 0;
  for (let i = 1; i < maxPolls; i += 1) {
    if (!snap.ok || (snap.state === 'OPEN' && opts.headSha && snap.headRefOid !== opts.headSha) || (snap.state === 'OPEN' && snap.mergeStateStatus === 'UNKNOWN')) {
      await sleep(pollMs);
      snap = viewPr(execGh, opts.pr, opts.repo);
      continue;
    }
    if (snap.state === 'OPEN' && snap.mergeStateStatus === 'BLOCKED' && blockedRetries < BLOCKED_RETRIES) {
      blockedRetries += 1;
      await sleep(pollMs);
      snap = viewPr(execGh, opts.pr, opts.repo);
      continue;
    }
    break;
  }

  if (!snap.ok) return mergeResult('failed', 'UNKNOWN', 'UNKNOWN', snap.error);
  if (snap.state === 'MERGED') return mergeResult('merged', 'MERGED', snap.mergeStateStatus, 'already merged');
  if (snap.state !== 'OPEN') return mergeResult('failed', snap.state, snap.mergeStateStatus, `PR state=${snap.state}`);
  if (opts.headSha && snap.headRefOid !== opts.headSha) {
    return mergeResult('failed', snap.state, snap.mergeStateStatus, `head SHA mismatch (${snap.headRefOid})`);
  }
  if (opts.mode === 'direct') {
    if (DIRECT_REFUSED_STATES.has(snap.mergeStateStatus)) {
      return mergeResult('failed', snap.state, snap.mergeStateStatus, `unsafe mergeStateStatus=${snap.mergeStateStatus}`);
    }
    return directMerge(execGh, opts, snap.mergeStateStatus);
  }

  if (snap.mergeStateStatus === 'CLEAN') {
    const res = directMerge(execGh, opts, 'CLEAN');
    if (res.merged) return res;
    const post = viewPr(execGh, opts.pr, opts.repo);
    if (post.ok && post.state === 'MERGED') return mergeResult('merged', 'MERGED', post.mergeStateStatus, 'merged concurrently');
    if (post.ok && post.state === 'OPEN' && (post.mergeStateStatus === 'BLOCKED' || post.mergeStateStatus === 'BEHIND')) {
      return autoMerge(execGh, opts, post);
    }
    return res;
  }
  if (snap.mergeStateStatus === 'BLOCKED' || snap.mergeStateStatus === 'BEHIND') return autoMerge(execGh, opts, snap);
  return mergeResult('failed', snap.state, snap.mergeStateStatus, `unsafe mergeStateStatus=${snap.mergeStateStatus}`);
}

/** 等待已启用的 auto-merge 真正合入；超时则原样返回 pending。 */
async function waitUntilMerged(opts, execGh, sleep, pending) {
  for (let i = 0; i < (opts.waitPolls ?? WAIT_POLLS); i += 1) {
    await sleep(opts.waitIntervalMs ?? WAIT_MS);
    const snap = viewPr(execGh, opts.pr, opts.repo);
    if (!snap.ok || snap.state === 'OPEN') continue;
    if (snap.state === 'MERGED') return mergeResult('merged', 'MERGED', snap.mergeStateStatus, 'merged via auto-merge');
    return mergeResult('failed', snap.state, snap.mergeStateStatus, `PR state=${snap.state}`);
  }
  return pending;
}

/**
 * 合并 PR。
 * - requireMerged：启用 auto-merge 后继续等待真正合入；
 * - deleteBranch：合入后删除该远端分支（仓库已自动删除时忽略报错）。
 */
export async function mergePr(opts, deps = {}) {
  const execGh = deps.execGh || defaultExecGh;
  const sleep = deps.sleep || defaultSleep;
  let result = await attemptMerge(opts, execGh, sleep);
  if (opts.requireMerged && result.status === 'auto_merge_enabled') {
    result = await waitUntilMerged(opts, execGh, sleep, result);
  }
  if (opts.deleteBranch && result.merged) {
    execGh(['api', '-X', 'DELETE', `repos/${opts.repo}/git/refs/heads/${opts.deleteBranch}`]);
  }
  return result;
}

async function main(argv) {
  const get = (flag, fallback = '') => {
    const idx = argv.indexOf(flag);
    return idx >= 0 ? argv[idx + 1] ?? fallback : fallback;
  };
  const opts = {
    pr: get('--pr'),
    repo: get('--repo', process.env.GITHUB_REPOSITORY || ''),
    mode: get('--mode', 'direct'),
    headSha: get('--head-sha'),
    deleteBranch: get('--delete-branch'),
    requireMerged: argv.includes('--require-merged'),
  };
  if (!opts.pr || !opts.repo || (opts.mode !== 'native' && opts.mode !== 'direct')) {
    throw new Error(
      '用法: node scripts/merge-pr.mjs --pr <url|num> --repo <owner/repo> --mode <native|direct> '
        + '[--head-sha <sha>] [--delete-branch <branch>] [--require-merged]'
    );
  }
  const result = await mergePr(opts);
  console.log(JSON.stringify(result));
  setOutputs({ merge_status: result.status, merge_state: result.mergeStateStatus, merged: result.merged });

  const accepted = result.merged || (!opts.requireMerged && result.status === 'auto_merge_enabled');
  if (accepted) return;
  annotate(opts.requireMerged ? 'error' : 'warning', `PR 未合入（${result.mergeStateStatus}，${result.reason}）：${opts.pr}`);
  if (opts.requireMerged) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
