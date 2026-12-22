import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execCommand } from './lib/exec.mjs';
import { publishSubmission } from './publish-submission.mjs';

const BRANCH = 'catalog/issue-7';
const PR_URL = 'https://github.com/o/r/pull/9';

/** 用真实 git 仓库与假的 gh 运行发布流程，log 按顺序记录 push 与 gh 调用。 */
function withRepo(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-submission-'));
  const cwd = path.join(root, 'work');
  const git = (...args) => {
    const res = execCommand('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd });
    assert.equal(res.status, 0, res.stderr);
    return res.stdout.trim();
  };
  const writeApp = (name) => fs.writeFileSync(path.join(cwd, 'apps', 'demo.json'), JSON.stringify({ name }));
  try {
    fs.mkdirSync(path.join(cwd, 'apps'), { recursive: true });
    execCommand('git', ['init', '--bare', '-b', 'main', path.join(root, 'origin.git')]);
    git('init', '-b', 'main');
    git('remote', 'add', 'origin', path.join(root, 'origin.git'));
    writeApp('v1');
    git('add', '.');
    git('commit', '-m', 'init');
    git('push', 'origin', 'main');

    const publish = ({ prs = [], create = { status: 0, stdout: `${PR_URL}\n` }, ...input } = {}) => {
      const log = [];
      const exec = (cmd, args, opts) => {
        if (cmd === process.execPath) return { status: 0, stdout: '', stderr: '' };
        if (cmd === 'git') {
          if (args[0] === 'push') log.push('push');
          return execCommand(cmd, args, opts);
        }
        log.push(args.includes('--disable-auto') ? 'disable-auto' : args[0] === 'api' ? 'status' : `${args[0]} ${args[1]}`);
        if (args[1] === 'list') return { status: 0, stdout: JSON.stringify(prs) };
        if (args[1] === 'create') return create;
        return { status: 0, stdout: '' };
      };
      const result = publishSubmission({ issue: '7', repo: 'o/r', action: 'add', title: 't', bodyFile: 'b.md', cwd, ...input }, { exec });
      return { result, log };
    };
    fn({ git, writeApp, publish });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('推送后先写门禁状态再建 PR，且只提交 apps/', () => withRepo(({ git, writeApp, publish }) => {
  writeApp('v2');
  const { result, log } = publish();
  assert.deepEqual(log, ['pr list', 'push', 'status', 'pr create']);
  assert.deepEqual(result, { changed: true, sha: git('rev-parse', `origin/${BRANCH}`), url: PR_URL });
  assert.equal(git('diff', '--name-only', 'origin/main', result.sha), 'apps/demo.json');
}));

test('已有 PR 启用了 auto-merge 时，先撤销旧批准再推送新内容', () => withRepo(({ git, writeApp, publish }) => {
  writeApp('v2');
  const { result, log } = publish({ prs: [{ url: PR_URL, autoMergeRequest: {} }] });
  assert.deepEqual(log, ['pr list', 'disable-auto', 'push', 'status', 'pr edit']);
  assert.equal(result.url, PR_URL);
  git('checkout', 'main');
  writeApp('v3');
  assert.ok(!publish({ prs: [{ url: PR_URL, autoMergeRequest: null }] }).log.includes('disable-auto'));
}));

test('自动建 PR 失败时提交仍带门禁状态，并提示手动创建', () => withRepo(({ writeApp, publish }) => {
  writeApp('v2');
  const { result, log } = publish({ create: { status: 1, stderr: 'not permitted' } });
  assert.deepEqual(log, ['pr list', 'push', 'status', 'pr create', 'issue comment']);
  assert.deepEqual([result.changed, result.url], [true, '']);
}));

test('重复条目或与 main 无差异时不推送', () => withRepo(({ publish }) => {
  for (const action of ['duplicate', 'add']) {
    assert.deepEqual(publish({ action }), { result: { changed: false, sha: '', url: '' }, log: [] });
  }
}));
