import test from 'node:test';
import assert from 'node:assert/strict';
import { mergePr } from './merge-pr.mjs';

const sleep = async () => {};
const mergedView = () => view({ state: 'MERGED' });
const view = (o = {}) => ({
  status: 0,
  stdout: JSON.stringify({ state: 'OPEN', mergeStateStatus: 'CLEAN', autoMergeRequest: null, headRefOid: 'sha1', ...o }),
  stderr: '',
});

function mockGh(seq) {
  const calls = [];
  let i = 0;
  return {
    calls,
    execGh: (args) => {
      calls.push(args);
      if (i >= seq.length) throw new Error(`unexpected call #${i + 1}: ${args.join(' ')}`);
      return seq[i++];
    },
  };
}

test('CLEAN 时直接 squash merge 并校验 --match-head-commit', async () => {
  const { execGh, calls } = mockGh([view(), { status: 0, stdout: '', stderr: '' }, mergedView()]);
  const res = await mergePr({ pr: '10', repo: 'o/r', mode: 'native', headSha: 'sha1', maxPolls: 3, pollIntervalMs: 0 }, { execGh, sleep });
  assert.equal(res.status, 'merged');
  assert.deepEqual(calls[1], ['pr', 'merge', '10', '--repo', 'o/r', '--squash', '--match-head-commit', 'sha1']);
});

test('shaLagging + UNKNOWN + BLOCKED 轮询后变为 CLEAN 再合并', async () => {
  const { execGh, calls } = mockGh([
    view({ headRefOid: 'old' }),
    view({ mergeStateStatus: 'UNKNOWN' }),
    view({ mergeStateStatus: 'BLOCKED' }),
    view({ mergeStateStatus: 'CLEAN' }),
    { status: 0, stdout: '', stderr: '' },
    mergedView(),
  ]);
  const res = await mergePr({ pr: '11', repo: 'o/r', mode: 'native', headSha: 'sha1', maxPolls: 6, pollIntervalMs: 0 }, { execGh, sleep });
  assert.equal(res.status, 'merged');
  assert.ok(!calls[4].includes('--auto'));
});

test('BLOCKED 下 --auto 成功但 PR 仍 OPEN 返回 auto_merge_enabled', async () => {
  const { execGh } = mockGh([
    view({ mergeStateStatus: 'BLOCKED' }),
    view({ mergeStateStatus: 'BLOCKED' }),
    view({ mergeStateStatus: 'BLOCKED' }),
    { status: 0, stdout: '', stderr: '' },
    view({ mergeStateStatus: 'BLOCKED', autoMergeRequest: {} }),
  ]);
  const res = await mergePr({ pr: '12', repo: 'o/r', mode: 'native', headSha: 'sha1', maxPolls: 6, pollIntervalMs: 0 }, { execGh, sleep });
  assert.equal(res.status, 'auto_merge_enabled');
  assert.equal(res.merged, false);
});

test('BLOCKED 下 --auto 非 clean 失败绝不回退直接合并', async () => {
  const { execGh, calls } = mockGh([
    view({ mergeStateStatus: 'BLOCKED' }),
    view({ mergeStateStatus: 'BLOCKED' }),
    view({ mergeStateStatus: 'BLOCKED' }),
    { status: 1, stdout: '', stderr: 'Auto merge is not allowed' },
  ]);
  const res = await mergePr({ pr: '13', repo: 'o/r', mode: 'native', headSha: 'sha1', maxPolls: 6, pollIntervalMs: 0 }, { execGh, sleep });
  assert.equal(res.status, 'failed');
  assert.equal(calls.length, 4);
  assert.ok(calls[3].includes('--auto'));
});

test('--auto 报 in clean status：仅二次确认 CLEAN 才直接合并', async () => {
  const m1 = mockGh([
    view({ mergeStateStatus: 'BEHIND' }),
    { status: 1, stdout: '', stderr: 'Pull request is in clean status' },
    view({ mergeStateStatus: 'CLEAN' }),
    { status: 0, stdout: '', stderr: '' },
    mergedView(),
  ]);
  const r1 = await mergePr({ pr: '14', repo: 'o/r', mode: 'native', headSha: 'sha1', maxPolls: 3, pollIntervalMs: 0 }, { execGh: m1.execGh, sleep });
  assert.equal(r1.status, 'merged');

  const m2 = mockGh([
    view({ mergeStateStatus: 'BEHIND' }),
    { status: 1, stdout: '', stderr: 'Pull request is in clean status' },
    view({ mergeStateStatus: 'BLOCKED' }),
  ]);
  const r2 = await mergePr({ pr: '15', repo: 'o/r', mode: 'native', headSha: 'sha1', maxPolls: 3, pollIntervalMs: 0 }, { execGh: m2.execGh, sleep });
  assert.equal(r2.status, 'failed');
  assert.equal(m2.calls.length, 3);
});

test('DIRTY / DRAFT / UNSTABLE 与 head SHA 不匹配拒绝合并', async () => {
  for (const s of ['DIRTY', 'DRAFT', 'UNSTABLE']) {
    const { execGh, calls } = mockGh([view({ mergeStateStatus: s })]);
    const res = await mergePr({ pr: '16', repo: 'o/r', mode: 'native', headSha: 'sha1', maxPolls: 2, pollIntervalMs: 0 }, { execGh, sleep });
    assert.equal(res.status, 'failed', s);
    assert.equal(calls.length, 1);
  }
  const { execGh, calls } = mockGh([view({ headRefOid: 'old' }), view({ headRefOid: '' })]);
  const res = await mergePr({ pr: '17', repo: 'o/r', mode: 'native', headSha: 'new', maxPolls: 2, pollIntervalMs: 0 }, { execGh, sleep });
  assert.equal(res.status, 'failed');
  assert.equal(calls.length, 2);
});

test('CLEAN 直接合并恰逢变为 BEHIND 时降级启用 --auto', async () => {
  const { execGh, calls } = mockGh([
    view({ mergeStateStatus: 'CLEAN' }),
    { status: 1, stdout: '', stderr: 'Base branch was modified' },
    view({ mergeStateStatus: 'BEHIND' }),
    { status: 0, stdout: '', stderr: '' },
    view({ mergeStateStatus: 'BEHIND', autoMergeRequest: {} }),
  ]);
  const res = await mergePr({ pr: '18', repo: 'o/r', mode: 'native', headSha: 'sha1', maxPolls: 3, pollIntervalMs: 0 }, { execGh, sleep });
  assert.equal(res.status, 'auto_merge_enabled');
  assert.ok(calls[3].includes('--auto'));
});

test('direct 模式只做直接合并：门禁未过或不可合并时失败，不尝试绕过', async () => {
  for (const s of ['BLOCKED', 'BEHIND', 'DIRTY', 'DRAFT']) {
    const { execGh, calls } = mockGh(Array.from({ length: 3 }, () => view({ mergeStateStatus: s })));
    const res = await mergePr({ pr: '19', repo: 'o/r', mode: 'direct', headSha: 'sha1', pollIntervalMs: 0 }, { execGh, sleep });
    assert.equal(res.status, 'failed', s);
    assert.ok(calls.every((args) => args[1] === 'view'), s);
  }
  for (const s of ['CLEAN', 'UNSTABLE']) {
    const { execGh, calls } = mockGh([view({ mergeStateStatus: s }), { status: 0, stdout: '', stderr: '' }, mergedView()]);
    const res = await mergePr({ pr: '20', repo: 'o/r', mode: 'direct', headSha: 'sha1', pollIntervalMs: 0 }, { execGh, sleep });
    assert.equal(res.status, 'merged', s);
    assert.ok(!calls[1].includes('--auto'));
  }
});

test('requireMerged 等待 auto-merge 真正合入，超时或 PR 被关闭不算成功', async () => {
  const run = (after, waitPolls = 2) => {
    const { execGh } = mockGh([
      view({ mergeStateStatus: 'BEHIND' }),
      { status: 0, stdout: '', stderr: '' },
      view({ mergeStateStatus: 'BEHIND', autoMergeRequest: {} }),
      ...after,
    ]);
    return mergePr({ pr: '21', repo: 'o/r', mode: 'native', headSha: 'sha1', requireMerged: true, waitPolls }, { execGh, sleep });
  };
  assert.equal((await run([view(), view({ state: 'MERGED' })])).status, 'merged');
  assert.equal((await run([view(), view()])).status, 'auto_merge_enabled');
  assert.equal((await run([view({ state: 'CLOSED' })])).status, 'failed');
});

test('deleteBranch 仅在合入后删除分支，删除失败不影响结果', async () => {
  const opts = { pr: '22', repo: 'o/r', mode: 'direct', headSha: 'sha1', deleteBranch: 'chore/build-1', pollIntervalMs: 0 };
  const merged = mockGh([view(), { status: 0, stdout: '', stderr: '' }, mergedView(), { status: 1, stdout: '', stderr: 'Reference does not exist' }]);
  assert.equal((await mergePr(opts, { execGh: merged.execGh, sleep })).status, 'merged');
  assert.deepEqual(merged.calls[3], ['api', '-X', 'DELETE', 'repos/o/r/git/refs/heads/chore/build-1']);

  const refused = mockGh([view({ mergeStateStatus: 'DIRTY' })]);
  assert.equal((await mergePr(opts, { execGh: refused.execGh, sleep })).status, 'failed');
  assert.equal(refused.calls.length, 1);
});

test('direct 轮询耗尽后拒绝 UNKNOWN、缺失或未定义的状态', async () => {
  for (const state of ['UNKNOWN', null, 'NEW_STATE']) {
    const { calls, execGh } = mockGh(Array.from({ length: 6 }, () => view({ mergeStateStatus: state })));
    const result = await mergePr({ mode: 'direct', headSha: 'sha1' }, { execGh, sleep });
    assert.equal(result.status, 'failed');
    assert.ok(calls.every((args) => args[1] === 'view'));
  }
});

test('首次查询、命令复查与等待期间都不接受不同 head 的合并，也不删除分支', async () => {
  const wrong = view({ state: 'MERGED', headRefOid: 'sha2' });
  const behind = view({ mergeStateStatus: 'BEHIND' });
  const success = { status: 0, stdout: '' };
  for (const seq of [
    [wrong],
    [view(), success, wrong],
    [view(), { status: 1, stderr: 'already merged' }, wrong],
    [behind, success, wrong],
    [behind, success, view({ autoMergeRequest: {} }), wrong],
    [behind, success, view({ autoMergeRequest: {} }), view({ headRefOid: 'sha2' })],
  ]) {
    const { execGh, calls } = mockGh(seq);
    const result = await mergePr({
      mode: seq[0] === behind ? 'native' : 'direct', headSha: 'sha1', requireMerged: true, deleteBranch: 'chore/build-1',
    }, { execGh, sleep });
    assert.equal(result.status, 'failed');
    assert.match(result.reason, /SHA mismatch/);
    assert.ok(!calls.some((args) => args.includes('DELETE')));
  }
});

test('状态轮询期间正文或批准改变，停止直接合并和原生自动合并', async () => {
  for (const mode of ['direct', 'native']) {
    const { execGh, calls } = mockGh([
      view({ mergeStateStatus: 'UNKNOWN' }),
      view({ mergeStateStatus: mode === 'direct' ? 'CLEAN' : 'BEHIND' }),
    ]);
    const result = await mergePr({ mode, submission: { issue: 7 }, policy: 'all' }, {
      execGh, sleep,
      verifySubmission: async (_, issue) => {
        assert.equal(issue, 7);
        assert.equal(calls.length, 2);
        return { approval: 'superseded', canMerge: false };
      },
    });
    assert.equal(result.status, 'superseded');
    assert.equal(calls.length, 2);
  }
});
