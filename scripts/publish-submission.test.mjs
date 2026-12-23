import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execCommand } from './lib/exec.mjs';
import { digestIssueBody } from './lib/github-api.mjs';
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
  const writeApp = (name, id = 'demo') => fs.writeFileSync(path.join(cwd, 'apps', id + '.json'), JSON.stringify({ name }));
  try {
    fs.mkdirSync(path.join(cwd, 'apps'), { recursive: true });
    execCommand('git', ['init', '--bare', '-b', 'main', path.join(root, 'origin.git')]);
    git('init', '-b', 'main');
    git('remote', 'add', 'origin', path.join(root, 'origin.git'));
    writeApp('v1');
    git('add', '.');
    git('commit', '-m', 'init');
    git('push', 'origin', 'main');

    const publish = ({
      prs = [], bot = true, beforePush, liveBody = 'A', liveUpdate = false, statusError = false,
      create = { status: 0, stdout: `${PR_URL}\n` }, ...input
    } = {}) => {
      const log = [];
      const exec = (cmd, args, opts) => {
        if (cmd === process.execPath) return { status: 0, stdout: '', stderr: '' };
        if (cmd === 'git') {
          if (args[0] === 'push') {
            assert.match(args[1], /^--force-with-lease=/);
            beforePush?.();
            log.push('push');
          }
          return execCommand(cmd, args, opts);
        }
        if (args[0] === 'api' && args[1].includes('/git/commits/')) {
          const sha = args[1].split('/').at(-1);
          const [author, committer, tree, ...message] = git('show', '-s', '--format=%ae%n%ce%n%T%n%B', sha).split('\n');
          return { status: 0, stdout: JSON.stringify({
            author: { email: author }, committer: { email: committer }, tree: { sha: tree }, message: message.join('\n'),
          }) };
        }
        if (args[0] === 'api' && args[1].endsWith('/statuses?per_page=100')) {
          if (bot === null) return { status: 0, stdout: '[]' };
          const description = bot ? 'apps/ validated by ingest' : 'catalog.json validated by gate';
          return { status: 0, stdout: JSON.stringify([{ context: 'catalog-ingest', state: 'success', description }]) };
        }
        if (args[0] === 'api' && args[1].includes('/issues/')) {
          const body = Array.isArray(liveBody) ? liveBody.shift() : liveBody;
          const update = Array.isArray(liveUpdate) ? liveUpdate.shift() : liveUpdate;
          return { status: 0, stdout: JSON.stringify({ body, labels: update ? [{ name: 'update' }] : [] }) };
        }
        if (args.includes('state=success') && statusError) return { status: 1, stderr: 'status interrupted' };
        if (args.includes('state=failure')) {
          log.push('stale');
          return { status: 0, stdout: '' };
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
  const next = publish({ prs: [{ url: PR_URL, autoMergeRequest: null }] });
  assert.deepEqual(next.log, ['pr list', 'push', 'status', 'pr edit']);
  assert.notEqual(next.result.sha, result.sha);
}));

test('自动建 PR 失败时提交仍带门禁状态，并提示手动创建', () => withRepo(({ writeApp, publish }) => {
  writeApp('v2');
  const { result, log } = publish({ create: { status: 1, stderr: 'not permitted' } });
  assert.deepEqual(log, ['pr list', 'push', 'status', 'pr create', 'issue comment']);
  assert.deepEqual([result.changed, result.url], [true, '']);
}));

test('重复条目或与 main 无差异时不推送', () => withRepo(({ publish }) => {
  for (const action of ['duplicate', 'add']) {
    const { result, log } = publish({ action });
    assert.deepEqual(result, { changed: false, sha: '', url: '' });
    assert.ok(!log.includes('push'));
  }
}));

test('已有人工提交或正文已变更时不覆盖远端分支', () => withRepo(({ git, writeApp, publish }) => {
  git('push', 'origin', `HEAD:refs/heads/${BRANCH}`);
  writeApp('v2');
  for (const input of [{ bot: false }, { bodyDigest: digestIssueBody('A'), liveBody: 'B' }]) {
    const { result, log } = publish(input);
    assert.equal(result.blocked, true);
    assert.ok(!log.includes('push'));
    assert.equal(git('rev-parse', `origin/${BRANCH}`), git('rev-parse', 'origin/main'));
  }
}));

test('检查后并发推送也不能被覆盖', () => withRepo(({ git, writeApp, publish }) => {
  writeApp('v2');
  const beforePush = () => git('push', 'origin', `main:refs/heads/${BRANCH}`);
  assert.throws(() => publish({ beforePush }), /push/);
  assert.equal(git('rev-parse', `origin/${BRANCH}`), git('rev-parse', 'origin/main'));
}));

test('重放按原提交比较完整 JSON，批量中有同 ID 不同内容就保留 PR', () => withRepo(({ git, writeApp, publish }) => {
  writeApp('submitted');
  const { sha } = publish().result;
  git('checkout', 'main');
  const replay = { sha, url: PR_URL, previous: { added: ['demo'] }, current: { skipped: [{ id: 'demo' }] } };
  const inputs = { replay, prs: [{ url: PR_URL, headRefOid: sha }] };
  for (const action of ['duplicate', 'add']) {
    const { result, log } = publish({ action, ...inputs });
    assert.deepEqual(log, ['issue comment']);
    assert.equal(result.blocked, true);
    assert.equal(result.changed, undefined);
  }
  git('update-ref', 'refs/remotes/origin/main', sha);
  const same = publish({ action: 'duplicate', ...inputs });
  assert.equal(same.result.changed, false);
  assert.deepEqual(same.log, ['pr list']);
}));

test('推送后写状态中断，无 PR 或已有 PR 都能在重试时恢复发布', () => withRepo(({ git, writeApp, publish }) => {
  writeApp('v2');
  assert.throws(() => publish({ statusError: true }), /status interrupted/);
  const sha = git('rev-parse', `origin/${BRANCH}`);
  assert.match(git('log', '-1', '--format=%B', sha), /YeZi-Submission: #7 /);
  git('checkout', 'main');
  writeApp('v2 re-enriched');
  const resumed = publish({ bot: null });
  assert.deepEqual(resumed.log, ['pr list', 'push', 'status', 'pr create']);
  assert.equal(resumed.result.url, PR_URL);

  git('checkout', 'main');
  writeApp('v3');
  const retry = publish({ bot: false, prs: [{ url: PR_URL, headRefOid: resumed.result.sha }] });
  assert.deepEqual(retry.log, ['pr list', 'push', 'status', 'pr edit']);
}));

test('人工 amend 保留机器人说明时也不允许覆盖', () => withRepo(({ git, writeApp, publish }) => {
  writeApp('submitted');
  publish();
  writeApp('human edit');
  git('add', 'apps/');
  git('commit', '--amend', '--no-edit');
  git('push', '--force-with-lease', 'origin', `HEAD:refs/heads/${BRANCH}`);
  const corrected = git('rev-parse', 'HEAD');
  git('checkout', 'main');
  writeApp('submitted again');
  const { result, log } = publish({ bot: null });
  assert.equal(result.blocked, true);
  assert.ok(!log.includes('push'));
  assert.equal(git('rev-parse', `origin/${BRANCH}`), corrected);
}));

test('创建 PR 期间正文变化，撤回刚写入的成功状态并停止后续操作', () => withRepo(({ writeApp, publish }) => {
  writeApp('submitted');
  const { result, log } = publish({ bodyDigest: digestIssueBody('A'), liveBody: ['A', 'A', 'B'] });
  assert.equal(result.blocked, true);
  assert.equal(result.url, '');
  assert.deepEqual(log, ['pr list', 'push', 'status', 'pr create', 'stale']);
}));

test('重放覆盖新增转更新、撤掉 update、更新转跳过、并发修改及删除', () => withRepo(({ git, writeApp, publish }) => {
  writeApp('submitted');
  const { sha } = publish().result;
  git('checkout', 'main');
  writeApp('different in main');
  git('add', 'apps/');
  git('commit', '-m', 'change on main');
  git('push', 'origin', 'main');
  const add = { added: ['demo'], updated: [], skipped: [], update: true };
  const update = { added: [], updated: ['demo'], skipped: [], update: true };
  const skipped = { added: [], updated: [], skipped: [{ id: 'demo' }], update: false };
  for (const [previous, current] of [
    [add, update], [update, skipped], [update, { ...skipped, update: true }], [update, update], [update, add],
  ]) {
    const { result, log } = publish({
      action: current.skipped.length ? 'duplicate' : 'update', replay: { sha, url: PR_URL, previous, current },
      prs: [{ url: PR_URL, headRefOid: sha }],
    });
    assert.equal(result.blocked, true);
    assert.equal(result.changed, undefined);
    assert.deepEqual(log, ['issue comment']);
  }
  assert.equal(git('rev-parse', `origin/${BRANCH}`), sha);
}));

test('正常 update 重放不影响无关 main 变更', () => withRepo(({ git, writeApp, publish }) => {
  writeApp('submitted');
  const { sha } = publish().result;
  git('checkout', 'main');
  git('commit', '--allow-empty', '-m', 'unrelated');
  git('push', 'origin', 'main');
  writeApp('submitted');
  const update = { added: [], updated: ['demo'], skipped: [], update: true };
  const { result, log } = publish({
    action: 'update', replay: { sha, url: PR_URL, previous: update, current: update },
    prs: [{ url: PR_URL, headRefOid: sha }],
  });
  assert.equal(result.changed, true);
  assert.deepEqual(log, ['pr list', 'push', 'status', 'pr edit']);
}));

test('首次发布、重放、推送前及发布后均按实时 update 标签判断', () => withRepo(({ git, writeApp, publish }) => {
  const bodyDigest = digestIssueBody('A');
  const update = { added: [], updated: ['demo'], skipped: [], bodyDigest, update: true };
  const input = { action: 'update', bodyDigest, update: true };
  writeApp('v2');
  assert.equal(publish({ ...input, liveUpdate: false }).result.blocked, true);
  const held = publish({ ...input, liveUpdate: [true, false] });
  assert.equal(held.result.blocked, true);
  assert.ok(!held.log.includes('push'));
  git('checkout', 'main');
  writeApp('v2');
  const { result, log } = publish({ ...input, liveUpdate: [true, true, false] });
  assert.equal(result.blocked, true);
  assert.deepEqual(log, ['pr list', 'push', 'status', 'pr create', 'stale']);
  assert.match(git('show', '-s', '--format=%B', result.sha), new RegExp('YeZi-Input: ' + bodyDigest + ' update'));
  const replay = { sha: result.sha, url: PR_URL, previous: update, current: update };
  const retried = publish({ action: 'update', bodyDigest, replay, liveUpdate: false });
  assert.equal(retried.result.blocked, true);
  assert.deepEqual(retried.log, []);
}));

test('重放不把首次跳过、后被 main 删除的应用加入批量 PR', () => withRepo(({ git, writeApp, publish }) => {
  writeApp('existing', 'other');
  git('add', 'apps/');
  git('commit', '-m', 'existing');
  git('push', 'origin', 'main');
  writeApp('submitted', 'fresh');
  const { sha } = publish().result;
  git('checkout', 'main');
  git('rm', 'apps/other.json');
  git('commit', '-m', 'remove other');
  git('push', 'origin', 'main');
  writeApp('submitted', 'fresh');
  writeApp('resurrected', 'other');
  const previous = { added: ['fresh'], updated: [], skipped: [{ id: 'other' }] };
  const current = { added: ['fresh', 'other'], updated: [], skipped: [] };
  const { result, log } = publish({
    replay: { sha, url: PR_URL, previous, current }, prs: [{ url: PR_URL, headRefOid: sha }],
  });
  assert.equal(result.blocked, true);
  assert.equal(result.changed, undefined);
  assert.deepEqual(log, ['issue comment']);
  assert.equal(git('rev-parse', `origin/${BRANCH}`), sha);
}));

test('重放无差异时核对原 PR，重新补齐退回旧值不等于已合入', () => withRepo(({ git, writeApp, publish }) => {
  writeApp('submitted');
  const { sha } = publish().result;
  git('checkout', 'main');
  git('commit', '--allow-empty', '-m', 'unrelated');
  git('push', 'origin', 'main');
  const update = { added: [], updated: ['demo'], skipped: [], update: true };
  const inputs = {
    action: 'update', replay: { sha, url: PR_URL, previous: update, current: update },
    prs: [{ url: PR_URL, headRefOid: sha }],
  };
  const reverted = publish(inputs);
  assert.equal(reverted.result.blocked, true);
  assert.equal(reverted.result.changed, undefined);
  assert.deepEqual(reverted.log, ['issue comment']);
  git('checkout', 'main');
  writeApp('submitted');
  git('add', 'apps/');
  git('commit', '-m', 'already landed');
  git('push', 'origin', 'main');
  const same = publish(inputs);
  assert.equal(same.result.changed, false);
  assert.deepEqual(same.log, ['pr list']);
}));
