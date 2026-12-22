#!/usr/bin/env node
// 把 ingest-issue.mjs 写入 apps/ 的变更发布为收录 PR；首次处理与基线重放共用。
// 结果写入 GITHUB_OUTPUT：changed（与 main 是否有差异）/ sha / url（未能创建 PR 时为空）。

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execCommand } from './lib/exec.mjs';
import { annotate, setOutputs } from './lib/github-actions.mjs';

const BOT_NAME = 'github-actions[bot]';
const BOT_EMAIL = 'github-actions[bot]@users.noreply.github.com';

export function publishSubmission({ issue, repo, action, title, bodyFile, cwd }, { exec = execCommand } = {}) {
  if (action === 'duplicate' || action === 'noop') return { changed: false, sha: '', url: '' };

  const run = (cmd, args) => {
    const res = exec(cmd, args, { cwd });
    if (res.status !== 0) {
      throw new Error(`${path.basename(cmd)} ${args.slice(0, 2).join(' ')} 失败: ${String(res.stderr || res.stdout).trim()}`);
    }
    return String(res.stdout).trim();
  };

  run(process.execPath, ['scripts/build-catalog.mjs', '--check']);

  const branch = `catalog/issue-${issue}`;
  run('git', ['checkout', '-B', branch, 'origin/main']);
  run('git', ['add', 'apps/']);
  if (!run('git', ['diff', '--cached', '--name-only'])) return { changed: false, sha: '', url: '' };
  run('git', ['-c', `user.name=${BOT_NAME}`, '-c', `user.email=${BOT_EMAIL}`, 'commit', '-m', title]);
  const sha = run('git', ['rev-parse', 'HEAD']);

  const [pr] = JSON.parse(
    run('gh', ['pr', 'list', '--repo', repo, '--head', branch, '--state', 'open', '--json', 'url,autoMergeRequest'])
  );
  // 已启用的 auto-merge 批准的是旧内容，必须先撤销再推送，否则新内容会跟着自动合入。
  if (pr?.autoMergeRequest) run('gh', ['pr', 'merge', pr.url, '--repo', repo, '--disable-auto']);

  // bot 独占分支：重复触发时强制覆盖，保证同一 Issue 只有一个 PR。
  run('git', ['push', '--force', 'origin', `HEAD:refs/heads/${branch}`]);
  // 规则集要求 catalog-ingest。状态跟随提交，先于建 PR 写入，手动补建的 PR 也能直接通过门禁。
  run('gh', [
    'api', '-X', 'POST', `repos/${repo}/statuses/${sha}`,
    '-f', 'state=success', '-f', 'context=catalog-ingest', '-f', 'description=apps/ validated by ingest',
  ]);

  if (pr) {
    run('gh', ['pr', 'edit', pr.url, '--repo', repo, '--title', title, '--body-file', bodyFile]);
    return { changed: true, sha, url: pr.url };
  }
  const created = exec(
    'gh',
    ['pr', 'create', '--repo', repo, '--base', 'main', '--head', branch, '--title', title, '--body-file', bodyFile],
    { cwd }
  );
  if (created.status === 0) return { changed: true, sha, url: String(created.stdout).trim() };

  annotate('warning', `自动创建 PR 失败: ${String(created.stderr || created.stdout).trim()}`);
  run('gh', [
    'issue', 'comment', String(issue), '--repo', repo, '--body',
    `分支 \`${branch}\` 已推送，但自动创建 PR 失败。请手动创建：https://github.com/${repo}/compare/main...${branch}?expand=1`,
  ]);
  return { changed: true, sha, url: '' };
}

function main(argv) {
  const get = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] || '' : '');
  const [issue, repo, result, titleFile, bodyFile] = ['--issue', '--repo', '--result', '--title-file', '--body-file'].map(get);
  if (!/^\d+$/.test(issue) || !repo || !result || !titleFile || !bodyFile) {
    throw new Error('用法: node scripts/publish-submission.mjs --issue <n> --repo <owner/repo> --result <json> --title-file <txt> --body-file <md>');
  }
  const { action } = JSON.parse(fs.readFileSync(result, 'utf8'));
  const readTitle = () => (fs.existsSync(titleFile) ? fs.readFileSync(titleFile, 'utf8').trim() : '');
  const published = publishSubmission({ issue, repo, action, title: readTitle(), bodyFile });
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
