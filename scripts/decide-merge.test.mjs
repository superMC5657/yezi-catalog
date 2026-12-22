import test from 'node:test';
import assert from 'node:assert/strict';
import { checkApproval, decideMerge, fetchIssue } from './decide-merge.mjs';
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
  assert.equal(check({}, digestIssueBody('旧正文')), 'stale');
  assert.equal(check({}, null), 'stale');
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
  assert.equal(decide({ policy: 'all', reputationOk: false }), false);
  assert.equal(decide({ policy: 'all', needsReview: undefined }), false);
});

test('fetchIssue 对瞬时失败重试，持续失败时报错而不是放行', async () => {
  const replies = [{ status: 1, stderr: 'EOF' }, { status: 0, stdout: JSON.stringify({ data: { repository: { issue: makeIssue() } } }) }];
  assert.equal((await fetchIssue('o/r', '1', { exec: () => replies.shift(), retryDelayMs: 0 })).body, BODY);
  await assert.rejects(fetchIssue('o/r', '1', { exec: () => ({ status: 1, stderr: 'EOF' }), retryDelayMs: 0 }), /批准状态失败/);
});
