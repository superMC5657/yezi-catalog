#!/usr/bin/env node
// 判定收录 PR 能否自动合并，结果写入 GITHUB_OUTPUT：can_merge / approval。
//
// auto-merge 标签代表维护者批准了「当时的 Issue 正文」，可越过 needs-review。
// 投稿人随时可以编辑正文，所以批准只对贴标签之后未再修改、且与本次收录内容一致的正文有效。

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execCommand } from './lib/exec.mjs';
import { setOutputs } from './lib/github-actions.mjs';
import { digestIssueBody, hasUpdateLabel, matchesSubmission } from './lib/github-api.mjs';
import { disableSubmissionAutoMerge, invalidateSubmissionStatus } from './publish-submission.mjs';

const APPROVAL_LABEL = 'auto-merge';
const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const MAX_ATTEMPTS = 3;

const ISSUE_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      body
      lastEditedAt
      labels(first: 100) { nodes { name } }
      timelineItems(itemTypes: [LABELED_EVENT], last: 100) {
        nodes { ... on LabeledEvent { createdAt label { name } } }
      }
    }
  }
}`;

/** 先判断本轮任务是否过期，避免旧任务撤销新正文的批准或按其他策略合并。 */
export function checkApproval(issue, ingestedDigest) {
  if (digestIssueBody(issue.body) !== ingestedDigest) return 'superseded';
  if (!issue.labels.nodes.some((label) => label.name === APPROVAL_LABEL)) return 'none';
  const labeledTimes = issue.timelineItems.nodes
    .filter((event) => event?.label?.name === APPROVAL_LABEL)
    .map((event) => Date.parse(event.createdAt));
  // 查不到贴标签的时间就无法证明批准有效，按失效处理。
  if (labeledTimes.length === 0) return 'stale';
  const editedAt = issue.lastEditedAt ? Date.parse(issue.lastEditedAt) : -Infinity;
  return Math.max(...labeledTimes) > editedAt ? 'current' : 'stale';
}

/** 有效批准直接放行；否则按 AUTO_MERGE_POLICY 判定，needs-review 一律不自动合并。 */
export function decideMerge({ approval, policy, needsReview, authorAssociation, reputationOk }) {
  if (approval === 'superseded') return false;
  if (approval === 'current') return true;
  if (needsReview !== false) return false;
  const trusted = TRUSTED_ASSOCIATIONS.has(authorAssociation);
  if (policy === 'trusted') return trusted;
  if (policy === 'all') return trusted || reputationOk === true;
  return false;
}

/** 在解析正文之前处理编辑，即使 payload 被删除、损坏或不再产生 PR 也要执行。 */
export async function invalidateApproval(repo, number, deps = {}) {
  const exec = deps.exec ?? execCommand;
  const pr = disableSubmissionAutoMerge({ repo, issue: number }, { exec });
  // 只依据实时正文和最近一次贴标签时间，不能依据排队时的旧事件移除新批准。
  const issue = await fetchIssue(repo, number, deps);
  const liveDigest = digestIssueBody(issue.body);
  invalidateSubmissionStatus(repo, number, pr, { bodyDigest: liveDigest, update: hasUpdateLabel(issue) }, deps);
  const approval = checkApproval(issue, liveDigest);
  if (approval === 'stale') {
    const res = exec('gh', ['issue', 'edit', String(number), '--repo', repo, '--remove-label', APPROVAL_LABEL]);
    if (res.status !== 0) throw new Error(`移除过期批准失败: ${res.stderr || res.stdout}`);
  }
  return approval;
}

export async function fetchIssue(repo, number, { exec = execCommand, retryDelayMs = 2000 } = {}) {
  const [owner, name] = repo.split('/');
  let error = '';
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (attempt > 1) await new Promise((r) => setTimeout(r, retryDelayMs * (attempt - 1)));
    const res = exec('gh', [
      'api', 'graphql', '-f', `query=${ISSUE_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${number}`,
    ]);
    if (res.status === 0) {
      const issue = JSON.parse(res.stdout).data?.repository?.issue;
      if (issue) return issue;
    }
    error = String(res.stderr || res.stdout).trim();
  }
  throw new Error(`读取 Issue #${number} 的批准状态失败: ${error}`);
}

export async function evaluateSubmission(repo, number, result, policy, deps) {
  const issue = await fetchIssue(repo, number, deps);
  const approval = matchesSubmission(issue, result) ? checkApproval(issue, result.bodyDigest) : 'superseded';
  return { approval, canMerge: decideMerge({ ...result, approval, policy }) };
}

async function main(argv) {
  const get = (flag) => argv[argv.indexOf(flag) + 1];
  if (argv.includes('--invalidate') && argv.includes('--issue') && /^\d+$/.test(get('--issue')) && argv.includes('--repo')) {
    const approval = await invalidateApproval(get('--repo'), get('--issue'), { updateChanged: argv.includes('--update-changed') });
    setOutputs({ removed: approval === 'stale' });
    return;
  }
  for (const flag of ['--issue', '--repo', '--result', '--policy']) {
    if (!argv.includes(flag) || !get(flag)) {
      throw new Error('用法: node scripts/decide-merge.mjs --issue <n> --repo <owner/repo> --result <result.json> --policy <manual|trusted|all>');
    }
  }
  const result = JSON.parse(fs.readFileSync(get('--result'), 'utf8'));
  const { approval, canMerge } = await evaluateSubmission(get('--repo'), get('--issue'), result, get('--policy'));
  console.log(`approval=${approval} policy=${get('--policy')} needsReview=${result.needsReview} -> can_merge=${canMerge}`);
  setOutputs({ can_merge: canMerge, approval });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(`❌ ${err.message}`);
    process.exitCode = 1;
  });
}
