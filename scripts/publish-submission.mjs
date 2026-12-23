#!/usr/bin/env node
// 把 ingest-issue.mjs 写入 apps/ 的变更发布为收录 PR；首次处理与基线重放共用。
// 结果写入 GITHUB_OUTPUT：changed（与 main 是否有差异）/ sha / url（未能创建 PR 时为空）。

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { matchesSubmission } from './lib/github-api.mjs';
import { execCommand } from './lib/exec.mjs';
import { annotate, setOutputs } from './lib/github-actions.mjs';

const BOT_NAME = 'github-actions[bot]';
const BOT_EMAIL = 'github-actions[bot]@users.noreply.github.com';
const INGEST_STATUS = 'apps/ validated by ingest';
const STALE_STATUS = 'Issue submission changed; waiting for a new submission';

function ingestDescription({ bodyDigest, update }) {
  if (!bodyDigest) return INGEST_STATUS;
  return `${INGEST_STATUS} ${bodyDigest} ${update ? 'update' : 'add'}`;
}

function ingestStatus(run, repo, sha) {
  const statuses = JSON.parse(run('gh', ['api', `repos/${repo}/commits/${sha}/statuses?per_page=100`]));
  return statuses.find(({ context, state, description }) =>
    context === 'catalog-ingest' && state === 'success' && (
      description === 'catalog.json validated by ingest' || description === INGEST_STATUS ||
      description?.startsWith(INGEST_STATUS + ' ')
    )
  );
}

function postStatus(run, repo, sha, state, description) {
  run('gh', [
    'api', '-X', 'POST', `repos/${repo}/statuses/${sha}`,
    '-f', `state=${state}`, '-f', 'context=catalog-ingest', '-f', `description=${description}`,
  ]);
}

// 状态写入中断时，恢复发布和撤销门禁共用同一套来源检查。
// 不能只凭用户名或提交标题覆盖维护者的修正。
function readBotCommit(run, repo, sha, issue, legacy) {
  const commit = JSON.parse(run('gh', ['api', `repos/${repo}/git/commits/${sha}`]));
  if (commit.author?.email !== BOT_EMAIL || commit.committer?.email !== BOT_EMAIL) return null;
  const message = commit.message.trim();
  if (message.endsWith(`\n\nYeZi-Submission: #${issue} ${commit.tree.sha}`)) {
    const input = message.match(/^YeZi-Input: ([0-9a-f]{64}) (update|add)$/m);
    return input ? { bodyDigest: input[1], update: input[2] === 'update' } : {};
  }
  // 旧版无标记的机器人提交只允许在重试时用本轮已校验的整棵树核对。
  return legacy && message === legacy.title && commit.tree.sha === legacy.tree ? {} : null;
}

/** 建 PR 失败也可能留下带绿标的分支。按完整 ref 匹配，不能把 issue-70 当成 issue-7。 */
export function invalidateSubmissionStatus(repo, issue, pr, live, { exec = execCommand, updateChanged = false } = {}) {
  if (pr?.isCrossRepository) return;
  const run = checkedRun(exec);
  let sha = pr?.headRefOid;
  if (!pr) {
    const branch = `heads/catalog/issue-${issue}`;
    const refs = JSON.parse(run('gh', ['api', `repos/${repo}/git/matching-refs/${branch}`]));
    sha = refs.find((entry) => entry.ref === `refs/${branch}`)?.object?.sha;
  }
  if (!sha) return;
  const status = ingestStatus(run, repo, sha);
  if (status) {
    if (status.description === ingestDescription(live)) return;
    // 旧版状态没有记录 update，标签变更时不能仅凭正文相同保留绿标。
    if (!updateChanged && status.description === `${INGEST_STATUS} ${live.bodyDigest}`) return;
  } else {
    const bot = readBotCommit(run, repo, sha, issue);
    if (!bot || (bot.bodyDigest === live.bodyDigest && bot.update === live.update)) return;
  }
  postStatus(run, repo, sha, 'failure', STALE_STATUS);
}

function checkedRun(exec, cwd) {
  return (cmd, args) => {
    const res = exec(cmd, args, { cwd });
    if (res.status !== 0) {
      throw new Error(`${path.basename(cmd)} ${args.slice(0, 2).join(' ')} 失败: ${String(res.stderr || res.stdout).trim()}`);
    }
    return String(res.stdout).trim();
  };
}

export function disableSubmissionAutoMerge({ repo, issue, cwd }, { exec = execCommand } = {}) {
  const run = checkedRun(exec, cwd);
  const prs = JSON.parse(run('gh', [
    'pr', 'list', '--repo', repo, '--head', `catalog/issue-${issue}`, '--base', 'main',
    '--state', 'open', '--json', 'url,autoMergeRequest,isCrossRepository,headRefOid',
  ]));
  const pr = prs.find((item) => !item.isCrossRepository);
  if (pr?.autoMergeRequest) run('gh', ['pr', 'merge', pr.url, '--repo', repo, '--disable-auto']);
  return pr;
}

// 首次跳过的应用不得在重放时加入 PR。每个不再产生差异的目标都要用原提交核实。
function replayConflicts({ previous, current, sha }, staged, run) {
  const read = (ref, id) => JSON.parse(run('git', ['show', `${ref}:apps/${id}.json`]));
  const added = new Set(current.added);
  const updated = new Set(current.updated);
  const originalAdds = new Set(previous.added);
  const conflicts = [];
  for (const { id } of previous.skipped ?? []) {
    if (added.has(id) || updated.has(id)) conflicts.push(id);
  }
  for (const id of [...previous.added, ...(previous.updated ?? [])]) {
    const changed = staged.has(`apps/${id}.json`);
    if (added.has(id)) {
      // 旧更新变新增意味着 main 已删除该应用。
      if (!originalAdds.has(id) || !changed) conflicts.push(id);
      continue;
    }
    const main = read('origin/main', id);
    // 仅在本轮确实仍要更新此文件时，才允许 main 与原基线相同。
    if (changed && updated.has(id) && !originalAdds.has(id) && isDeepStrictEqual(read(`${sha}^`, id), main)) continue;
    if (!isDeepStrictEqual(read(sha, id), main)) conflicts.push(id);
  }
  return conflicts;
}

export function publishSubmission({
  issue, repo, action, title, bodyFile, cwd, bodyDigest, replay, update = replay?.current.update,
}, { exec = execCommand } = {}) {
  const run = checkedRun(exec, cwd);
  const branch = `catalog/issue-${issue}`;
  const ref = `refs/heads/${branch}`;
  const unchanged = { changed: false, sha: '', url: '' };
  const hold = (reason) => {
    annotate('warning', reason);
    run('gh', ['issue', 'comment', String(issue), '--repo', repo, '--body', reason]);
    return { blocked: true, sha: '', url: '' };
  };

  const submission = { bodyDigest, update };
  const inputChanged = () => bodyDigest &&
    !matchesSubmission(JSON.parse(run('gh', ['api', `repos/${repo}/issues/${issue}`])), submission);
  if (inputChanged() || (replay && replay.previous.bodyDigest !== bodyDigest)) {
    return { blocked: true, sha: '', url: '' };
  }
  if (replay && replay.previous.update !== replay.current.update) {
    return hold('重放期间 update 标签发生变化，已保留原 PR 和分支，请核对后重新运行。');
  }
  const duplicate = action === 'duplicate' || action === 'noop';
  if (!replay && duplicate) return unchanged;

  const expected = run('git', ['ls-remote', '--refs', 'origin', ref]).split(/\s/)[0];
  if (replay && expected !== replay.sha) return hold('重放期间 PR 分支发生变化，已停止更新，请人工核对。');
  let staged = new Set();
  if (!duplicate) {
    run(process.execPath, ['scripts/build-catalog.mjs', '--check']);
    run('git', ['checkout', '-B', branch, 'origin/main']);
    run('git', ['add', 'apps/']);
    staged = new Set(run('git', ['diff', '--cached', '--name-only', '--no-renames']).split('\n').filter(Boolean));
  }
  if (replay) {
    const conflicts = replayConflicts(replay, staged, run);
    if (conflicts.length) {
      return hold(`重放结果与首次投稿或 main 冲突（${conflicts.join(', ')}），已保留原 PR 和分支，请人工核对。`);
    }
  } else if (!staged.size) return unchanged;
  const tree = staged.size ? run('git', ['write-tree']) : null;
  if (expected && !replay && !ingestStatus(run, repo, expected) &&
      !readBotCommit(run, repo, expected, issue, { title, tree })) {
    return hold('收录分支含人工修正或无法确认来源，已保留现有提交，请人工核对该分支。');
  }
  const pr = disableSubmissionAutoMerge({ issue, repo, cwd }, { exec });
  if (replay && (pr?.url !== replay.url || pr.headRefOid !== replay.sha)) {
    return hold('重放期间 PR 已被替换或修改，已停止更新，请人工核对。');
  }
  if (!tree) return inputChanged() ? { blocked: true, sha: '', url: '' } : unchanged;

  const input = bodyDigest ? ['-m', `YeZi-Input: ${bodyDigest} ${update ? 'update' : 'add'}`] : [];
  run('git', ['-c', `user.name=${BOT_NAME}`, '-c', `user.email=${BOT_EMAIL}`, 'commit', '-m', title,
    ...input, '-m', `YeZi-Submission: #${issue} ${tree}`]);
  const sha = run('git', ['rev-parse', 'HEAD']);

  if (inputChanged()) return { blocked: true, sha: '', url: '' };
  // 空 expected 要求远端分支尚不存在，检查后若有并发推送也不能覆盖。
  run('git', ['push', `--force-with-lease=${ref}:${expected}`, 'origin', `HEAD:${ref}`]);
  // 规则集要求 catalog-ingest。状态跟随提交，先于建 PR 写入，手动补建的 PR 也能直接通过门禁。
  postStatus(run, repo, sha, 'success', ingestDescription(submission));

  // 首次开 PR 时编辑事件可能查不到 PR，补查发布期间的正文变动。
  const finish = (url) => {
    if (inputChanged()) {
      postStatus(run, repo, sha, 'failure', STALE_STATUS);
      return { blocked: true, sha, url: '' };
    }
    return { changed: true, sha, url };
  };
  if (pr) {
    run('gh', ['pr', 'edit', pr.url, '--repo', repo, '--title', title, '--body-file', bodyFile]);
    return finish(pr.url);
  }
  const created = exec(
    'gh',
    ['pr', 'create', '--repo', repo, '--base', 'main', '--head', branch, '--title', title, '--body-file', bodyFile],
    { cwd }
  );
  if (created.status === 0) return finish(String(created.stdout).trim());

  annotate('warning', `自动创建 PR 失败: ${String(created.stderr || created.stdout).trim()}`);
  run('gh', [
    'issue', 'comment', String(issue), '--repo', repo, '--body',
    `分支 \`${branch}\` 已推送，但自动创建 PR 失败。请手动创建：https://github.com/${repo}/compare/main...${branch}?expand=1`,
  ]);
  return finish('');
}

function main(argv) {
  const get = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] || '' : '');
  const [issue, repo, result, titleFile, bodyFile] = ['--issue', '--repo', '--result', '--title-file', '--body-file'].map(get);
  if (!/^\d+$/.test(issue) || !repo || !result || !titleFile || !bodyFile) {
    throw new Error('用法: node scripts/publish-submission.mjs --issue <n> --repo <owner/repo> --result <json> --title-file <txt> --body-file <md>');
  }
  const current = JSON.parse(fs.readFileSync(result, 'utf8'));
  const { action, bodyDigest, update } = current;
  const replay = get('--previous-result') ? {
    previous: JSON.parse(fs.readFileSync(get('--previous-result'), 'utf8')),
    sha: get('--previous-sha'), url: get('--previous-url'), current,
  } : null;
  const readTitle = () => (fs.existsSync(titleFile) ? fs.readFileSync(titleFile, 'utf8').trim() : '');
  const published = publishSubmission({ issue, repo, action, title: readTitle(), bodyFile, bodyDigest, update, replay });
  console.log(JSON.stringify(published));
  setOutputs(published);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exitCode = 1;
  }
}
