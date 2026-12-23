import test from 'node:test';
import assert from 'node:assert/strict';
import { checkApproval, decideMerge, evaluateSubmission, fetchIssue, invalidateApproval } from './decide-merge.mjs';
import { digestIssueBody } from './lib/github-api.mjs';

const BODY = '### payload_json';
const labeled = (createdAt, name = 'auto-merge') => ({ createdAt, label: { name } });
const makeIssue = (overrides = {}) => ({
  body: BODY,
  lastEditedAt: null,
  labels: { nodes: [{ name: 'auto-merge' }] },
  timelineItems: { nodes: [labeled('2026-12-20T10:00:00Z')] },
  ...overrides,
});
const check = (overrides, digest = digestIssueBody(BODY)) => checkApproval(makeIssue(overrides), digest);

test('批准仅在贴标签后正文未再修改时有效', () => {
  assert.equal(check(), 'current');
  assert.equal(check({ lastEditedAt: '2026-12-20T09:59:59Z' }), 'current');
  assert.equal(check({ lastEditedAt: '2026-12-20T10:00:01Z' }), 'stale');
  // 同一秒内无法判断先后，按失效处理。
  assert.equal(check({ lastEditedAt: '2026-12-20T10:00:00Z' }), 'stale');
});

test('重新贴标签后以最近一次为准，其他标签不算批准', () => {
  const edited = { lastEditedAt: '2026-12-20T11:00:00Z' };
  const relabeled = [labeled('2026-12-20T10:00:00Z'), labeled('2026-12-20T12:00:00Z')];
  assert.equal(check({ ...edited, timelineItems: { nodes: relabeled } }), 'current');
  const others = [labeled('2026-12-20T10:00:00Z'), labeled('2026-12-20T12:00:00Z', 'retry'), { createdAt: '2026-12-20T12:00:00Z', label: null }];
  assert.equal(check({ ...edited, timelineItems: { nodes: others } }), 'stale');
});

test('标签已移除、收录内容与现正文不同或缺少时间记录时批准无效', () => {
  assert.equal(check({ labels: { nodes: [{ name: 'update' }] } }), 'none');
  assert.equal(check({}, digestIssueBody('旧正文')), 'superseded');
  assert.equal(check({}, null), 'superseded');
  assert.equal(check({ timelineItems: { nodes: [] } }), 'stale');
});

test('有效批准可越过 needs-review；失效批准退回仓库策略', () => {
  const decide = (overrides) =>
    decideMerge({ approval: 'none', policy: 'manual', needsReview: false, authorAssociation: 'NONE', reputationOk: true, ...overrides });
  assert.equal(decide({ approval: 'current', needsReview: true }), true);
  for (const policy of ['manual', 'trusted', 'all']) {
    assert.equal(decide({ approval: 'stale', needsReview: true, policy, authorAssociation: 'OWNER' }), false, policy);
  }
  assert.equal(decide({ approval: 'stale' }), false);
  assert.equal(decide({ policy: 'trusted' }), false);
  assert.equal(decide({ policy: 'trusted', authorAssociation: 'MEMBER' }), true);
  assert.equal(decide({ policy: 'all' }), true);
  assert.equal(decide({ policy: 'all', authorAssociation: 'OWNER', reputationOk: false }), true);
  assert.equal(decide({ policy: 'all', reputationOk: false }), false);
  assert.equal(decide({ policy: 'all', needsReview: undefined }), false);
});

test('fetchIssue 对瞬时失败重试，持续失败时报错而不是放行', async () => {
  const replies = [{ status: 1, stderr: 'EOF' }, { status: 0, stdout: JSON.stringify({ data: { repository: { issue: makeIssue() } } }) }];
  assert.equal((await fetchIssue('o/r', '1', { exec: () => replies.shift(), retryDelayMs: 0 })).body, BODY);
  await assert.rejects(fetchIssue('o/r', '1', { exec: () => ({ status: 1, stderr: 'EOF' }), retryDelayMs: 0 }), /批准状态失败/);
});

test('无论新正文有没有批准，旧任务不能按任何策略合并', () => {
  for (const labels of [{ nodes: [] }, makeIssue().labels]) {
    const approval = check({ labels, body: 'B' });
    assert.equal(approval, 'superseded');
    for (const policy of ['manual', 'trusted', 'all']) {
      assert.equal(decideMerge({ approval, policy, needsReview: false, authorAssociation: 'OWNER', reputationOk: true }), false);
    }
  }
});

test('清理不依赖 payload 或发布结果，只撤销同仓 PR，保留新批准', async () => {
  for (const body of [null, 'removed', '### payload_json invalid', BODY]) {
    for (const renewed of [true, false]) {
      const issue = makeIssue({ body, lastEditedAt: renewed ? '2026-12-20T09:00:00Z' : '2026-12-20T11:00:00Z' });
      const calls = [];
      const exec = (cmd, args) => {
        calls.push(args);
        if (args[1] === 'list') return { status: 0, stdout: JSON.stringify([
          { url: 'fork', isCrossRepository: true, autoMergeRequest: {} },
          { url: 'own', isCrossRepository: false, autoMergeRequest: {} },
        ]) };
        if (args[1] === 'graphql') return { status: 0, stdout: JSON.stringify({ data: { repository: { issue } } }) };
        return { status: 0, stdout: '' };
      };
      const approval = await invalidateApproval('o/r', '7', { exec });
      assert.equal(approval, renewed ? 'current' : 'stale');
      assert.deepEqual(calls[1], ['pr', 'merge', 'own', '--repo', 'o/r', '--disable-auto']);
      assert.equal(calls.some((args) => args.includes('--remove-label')), !renewed);
    }
  }
});

test('编辑时仅撤销旧机器人提交的门禁，保留人工修正和已同步的新版', async () => {
  const issue = makeIssue({ body: 'invalid payload', labels: { nodes: [] } });
  const current = digestIssueBody(issue.body);
  for (const [description, stale] of [
    ['apps/ validated by ingest', true],
    ['catalog.json validated by ingest', true],
    [`apps/ validated by ingest ${digestIssueBody('old')}`, true],
    [`apps/ validated by ingest ${current}`, false],
    ['catalog.json validated by gate', false],
  ]) {
    const writes = [];
    const reply = (data) => ({ status: 0, stdout: JSON.stringify(data) });
    const exec = (_, args) => {
      if (args[1] === 'list') return reply([{ headRefOid: 'fork', isCrossRepository: true }, { headRefOid: 'own' }]);
      if (args[1] === 'graphql') return reply({ data: { repository: { issue } } });
      if (args[1].includes('/commits/own/statuses')) return reply([{ context: 'catalog-ingest', state: 'success', description }]);
      if (args[1].includes('/git/commits/own')) return reply({ author: { email: 'maintainer@example.com' } });
      writes.push(args);
      return reply({});
    };
    assert.equal(await invalidateApproval('o/r', '7', { exec }), 'none');
    assert.equal(writes.length, stale ? 1 : 0);
    if (stale) {
      assert.ok(writes[0].includes('repos/o/r/statuses/own'));
      assert.ok(writes[0].includes('context=catalog-ingest'));
      assert.ok(writes[0].includes('state=failure'));
    }
  }
});

function mockInvalidation({ prs, refs = [], description, commit, issue = makeIssue() }) {
  const writes = [];
  const reply = (data) => ({ status: 0, stdout: JSON.stringify(data) });
  const exec = (_, args) => {
    if (args[1] === 'list') return reply(prs);
    if (args[1] === 'graphql') return reply({ data: { repository: { issue } } });
    if (args[1] === 'repos/o/r/git/matching-refs/heads/catalog/issue-7') return reply(refs);
    if (args[1] === 'repos/o/r/commits/own/statuses?per_page=100') {
      return reply(description ? [{ context: 'catalog-ingest', state: 'success', description }] : []);
    }
    if (args[1] === 'repos/o/r/git/commits/own') return reply(commit);
    assert.equal(args[1], '-X');
    writes.push(args);
    return reply({});
  };
  return { exec, writes };
}

test('还未补建 PR 时只撤回同仓精确分支的旧绿标，不误伤同名前缀或 Fork', async () => {
  for (const found of [true, false]) {
    const refs = [{ ref: 'refs/heads/catalog/issue-70', object: { sha: 'wrong' } }];
    if (found) refs.push({ ref: 'refs/heads/catalog/issue-7', object: { sha: 'own' } });
    const { exec, writes } = mockInvalidation({
      prs: [{ isCrossRepository: true, headRefOid: 'fork' }], refs,
      description: 'apps/ validated by ingest ' + digestIssueBody('old'),
    });
    await invalidateApproval('o/r', '7', { exec });
    assert.equal(writes.length, found ? 1 : 0);
    if (found) assert.ok(writes[0].includes('repos/o/r/statuses/own') && writes[0].includes('state=failure'));
  }
});

test('只带 Gate 绿标或未写状态时，用提交标记核实机器人、Issue 编号、树和投稿快照', async () => {
  const bot = { email: 'github-actions[bot]@users.noreply.github.com' };
  const commit = { author: bot, committer: bot, tree: { sha: 'tree' } };
  const marker = 'YeZi-Submission: #7 tree';
  const fresh = 'YeZi-Input: ' + digestIssueBody(BODY);
  for (const [message, stale] of [
    ['title\n\n' + marker, true],
    [fresh + ' add\n\n' + marker, false],
    [fresh + ' update\n\n' + marker, true],
    ['title\n\nYeZi-Submission: #8 tree', false],
    ['title\n\nYeZi-Submission: #7 other', false],
  ]) {
    for (const description of ['catalog.json validated by gate', undefined]) {
      const { exec, writes } = mockInvalidation({
        prs: [{ headRefOid: 'own' }], description, commit: { ...commit, message },
      });
      await invalidateApproval('o/r', '7', { exec });
      assert.equal(writes.length, stale ? 1 : 0);
      if (stale) assert.ok(writes[0].includes('state=failure'));
    }
  }
});

test('撤掉 update 即使正文未变也使旧稿失效，普通 manual 投稿仍留给人工合并', async () => {
  const bodyDigest = digestIssueBody(BODY);
  const { exec, writes } = mockInvalidation({
    prs: [{ headRefOid: 'own' }], description: 'apps/ validated by ingest ' + bodyDigest + ' update',
  });
  await invalidateApproval('o/r', '7', { exec, updateChanged: true });
  assert.equal(writes.length, 1);
  const old = { bodyDigest, update: true, needsReview: false, authorAssociation: 'OWNER' };
  assert.deepEqual(await evaluateSubmission('o/r', '7', old, 'trusted', { exec }), { approval: 'superseded', canMerge: false });
  const normal = mockInvalidation({ issue: makeIssue({ labels: { nodes: [] } }) });
  for (const needsReview of [false, true]) {
    const current = { ...old, update: false, needsReview };
    assert.deepEqual(await evaluateSubmission('o/r', '7', current, 'manual', normal), { approval: 'none', canMerge: false });
  }
});
