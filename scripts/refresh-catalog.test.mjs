import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BATCH_SIZE,
  RateLimitError,
  applyRepoData,
  buildBatchQuery,
  fetchRepoBatch,
  pickRelease,
  refreshCatalog,
  toUtcDate,
} from './refresh-catalog.mjs';

const makeItem = (n, overrides = {}) => ({
  owner: 'acme', repo: `app${n}`, default_version: 'v1', added_at: '2026-10-01', stars: 1, forks: 1,
  license: 'MIT', description_en: 'Demo', ...overrides,
});
const makeRepo = (overrides = {}) => ({
  stargazerCount: 10, forkCount: 2, description: 'Upstream', licenseInfo: { spdxId: 'MIT' },
  latestRelease: { tagName: 'v2', publishedAt: '2026-12-21T23:30:00Z' }, ...overrides,
});
const respond = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const options = (fetchImpl) => ({ token: 't', fetchImpl, retryDelayMs: 0 });

test('buildBatchQuery 每个仓库一个别名并转义坐标', () => {
  const query = buildBatchQuery([{ owner: 'a"b', repo: 'x' }, { owner: 'c', repo: 'y' }]);
  assert.match(query, /r0: repository\(owner: "a\\"b", name: "x"\)/);
  assert.match(query, /r1: repository\(owner: "c", name: "y"\)/);
});

test('toUtcDate 取 UTC 日期，非法值返回 null', () => {
  assert.equal(toUtcDate('2026-12-22T01:00:00+08:00'), '2026-12-21');
  assert.equal(toUtcDate(null), null);
  assert.equal(toUtcDate('nope'), null);
});

test('applyRepoData 成对更新版本与发布日期，不覆盖静态字段', () => {
  const item = applyRepoData(makeItem(1), makeRepo({ licenseInfo: { spdxId: 'GPL-3.0' } }));
  assert.deepEqual(
    [item.stars, item.forks, item.default_version, item.released_at],
    [10, 2, 'v2', '2026-12-21'],
  );
  assert.equal(item.license, 'MIT');
  assert.equal(item.description_en, 'Demo');
});

test('applyRepoData 绝不改写 apps/ 静态字段（license / description_en），避免与每日 build-catalog 冲突', () => {
  const item = applyRepoData(makeItem(1, { license: 'Unknown', description_en: '' }), makeRepo());
  assert.equal(item.license, 'Unknown');
  assert.equal(item.description_en, '');
  assert.equal(item.stars, 10);
  assert.equal(item.default_version, 'v2');
});

test('applyRepoData 无正式 Release 时只保留默认版本；新版本缺发布时间时不沿用旧日期', () => {
  const kept = applyRepoData(makeItem(1, { released_at: '2026-01-01' }), makeRepo({ latestRelease: null }));
  assert.equal(kept.default_version, 'v1');
  assert.equal('released_at' in kept, false);
  const undated = applyRepoData(
    makeItem(1, { released_at: '2026-01-01' }),
    makeRepo({ latestRelease: { tagName: 'v3', publishedAt: null } }),
  );
  assert.equal(undated.default_version, 'v3');
  assert.equal('released_at' in undated, false);
});

test('字段错误保留旧日期，同批确认无正式版时清除日期', async () => {
  const items = [0, 1].map(i => makeItem(i, { released_at: '2026-12-21' }));
  const repo = makeRepo({ latestRelease: null });
  const count = await refreshCatalog(items, options(async () => respond(200, {
    data: { r0: repo, r1: repo }, errors: [{ path: ['r0', 'latestRelease'] }],
  })));
  assert.equal(count, 2); // 第一项仍成功取得统计。
  assert.equal(items[0].released_at, '2026-12-21');
  assert.equal('released_at' in items[1], false);
});

test('fetchRepoBatch 单仓查不到时仅该仓为 null', async () => {
  const body = { data: { r0: null, r1: makeRepo() }, errors: [{ type: 'NOT_FOUND' }] };
  const repos = await fetchRepoBatch([makeItem(0), makeItem(1)], options(async () => respond(200, body)));
  assert.equal(repos[0], null);
  assert.equal(repos[1].stargazerCount, 10);
});

test('fetchRepoBatch 对网络错误与 5xx 重试，对 4xx 不重试', async () => {
  let calls = 0;
  const flaky = async () => {
    calls++;
    if (calls === 1) throw new Error('reset');
    if (calls === 2) return respond(502, {});
    return respond(200, { data: { r0: makeRepo() } });
  };
  assert.equal((await fetchRepoBatch([makeItem(0)], options(flaky))).length, 1);
  assert.equal(calls, 3);

  calls = 0;
  const denied = async () => { calls++; return respond(401, { message: 'Bad credentials' }); };
  await assert.rejects(fetchRepoBatch([makeItem(0)], options(denied)), /401 Bad credentials/);
  assert.equal(calls, 1);
});

test('fetchRepoBatch 识别各种限流形态且不重试', async () => {
  const shapes = [
    () => respond(429, {}),
    () => respond(403, {}, { 'retry-after': '60' }),
    () => respond(200, { errors: [{ type: 'RATE_LIMITED' }] }),
  ];
  for (const shape of shapes) {
    let calls = 0;
    await assert.rejects(
      fetchRepoBatch([makeItem(0)], options(async () => { calls++; return shape(); })),
      RateLimitError,
    );
    assert.equal(calls, 1);
  }
});

test('refreshCatalog 分批请求，失败批次保留原数据，限流后停止', async () => {
  const catalog = Array.from({ length: BATCH_SIZE * 3 }, (_, i) => makeItem(i));
  let calls = 0;
  const updated = await refreshCatalog(catalog, options(async () => {
    calls++;
    if (calls === 1) return respond(400, { message: 'bad' });
    if (calls === 2) {
      return respond(200, { data: Object.fromEntries(Array.from({ length: BATCH_SIZE }, (_, i) => [`r${i}`, makeRepo()])) });
    }
    return respond(429, {});
  }));
  assert.equal(calls, 3);
  assert.equal(updated, BATCH_SIZE);
  assert.equal(catalog[0].default_version, 'v1');
  assert.equal(catalog[BATCH_SIZE].released_at, '2026-12-21');
  assert.equal(catalog[BATCH_SIZE * 2].default_version, 'v1');
});

test('多产品仓库只取匹配 tag 规则且 publishedAt 最新的正式版，其余仓库取 latest', () => {
  const mullvad = { owner: 'mullvad', repo: 'mullvadvpn-app', default_version: 'android/2026.12', released_at: '2026-01-01' };
  const release = (tagName, extra = {}) => ({ tagName, publishedAt: '2026-12-01T00:00:00Z', isDraft: false, isPrerelease: false, ...extra });
  const repo = makeRepo({
    latestRelease: release('android/2026.14'),
    releases: { nodes: [
      release('android/2026.14'), release('2026.8', { isDraft: true }), release('2026.7-beta1', { isPrerelease: true }),
      release('2026.5', { publishedAt: '2026-11-15T00:00:00Z' }),
      release('2026.6', { publishedAt: '2026-12-10T00:00:00Z' }),
    ] },
  });
  assert.equal(pickRelease(mullvad, repo).tagName, '2026.6');
  assert.equal(pickRelease(makeItem(1), repo).tagName, 'android/2026.14');
  const kept = applyRepoData({ ...mullvad }, makeRepo({ releases: { nodes: [release('android/2026.14')] } }));
  assert.deepEqual([kept.default_version, kept.released_at], ['android/2026.12', '2026-01-01']);

  const [, first, second] = buildBatchQuery([mullvad, makeItem(1)]).split('\n');
  assert.match(first, /releases\(first: 100/);
  assert.doesNotMatch(second, /releases\(/);
});
