import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { buildCatalogFromApps } from './build-catalog.mjs';
import { validateCatalog } from './validate-catalog.mjs';
import { prepareItem, fetchRepoFacts, extractPayload, toAppItem } from './ingest-issue.mjs';
import { refreshCatalog } from './refresh-catalog.mjs';

const app = JSON.parse(fs.readFileSync(new URL('../apps/rustdesk/rustdesk.json', import.meta.url)));
const split = { ...app, id: 'yetone/cumora', name: 'Cumora', owner: 'yetone', repo: 'cumora',
  release_repo: 'yetone/cumora-releases', default_version: 'v0.21.1' };

test('编译隔离发布来源，保留统计，拒绝非法坐标', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-cat-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'yetone'));
  const build = (release_repo, previous) => {
    fs.writeFileSync(path.join(dir, split.id + '.json'), JSON.stringify({ ...split, release_repo }));
    return buildCatalogFromApps(dir, new Map([[split.id, previous]]))[0];
  };
  const prev = { ...split, stars: 42, released_at: '2026-01-01' };
  assert.equal(build(split.release_repo.toUpperCase(), prev).released_at, prev.released_at);
  for (const value of [undefined, 'other/builds']) {
    assert.equal(build(value, prev).released_at, undefined);
    const item = build(value, { ...prev, default_version: 'v99' });
    assert.equal(item.default_version, split.default_version);
    assert.equal(item.stars, 42);
    assert.deepEqual(validateCatalog([item]).errors, []);
    assert.deepEqual(build(value, item), item);
  }
  for (const value of ['', null, 1, 'https://a/b', 'a/..', 'a/b/c', 'a/b?x', 'a/b#tag', 'a/b@v1']) {
    assert.throws(() => build(value), /release_repo/);
    assert.ok(validateCatalog([{ ...app, release_repo: value }]).errors.some(e => e.msg.includes('release_repo')));
  }
});

test('投稿与旧客户端更新使用同一来源，跨 owner 需审核', async () => {
  const ctx = { today: '2026-01-01', enrich: false };
  const payload = { ...split, release_repo: 'Other/Builds' };
  const raw = extractPayload('### payload_json\n\n```json\n' + JSON.stringify(payload) + '\n```');
  const first = await prepareItem(raw, ctx);
  assert.match(first.reasons.join(), /跨 owner/);
  const legacy = { ...payload };
  delete legacy.release_repo;
  const next = await prepareItem(legacy, { ...ctx, existing: first.item });
  assert.equal(toAppItem(next.item).release_repo, payload.release_repo);
  const urls = [];
  const facts = await fetchRepoFacts('yetone', 'cumora', {}, {
    release_repo: split.release_repo, fetchImpl: async url => {
      urls.push(url);
      return Response.json(url.endsWith('/latest')
        ? { id: 494102258, tag_name: 'v0.21.1', assets: [{ name: 'Cumora-Setup-0.21.1.exe' }] }
        : { name: 'Cumora', license: { spdx_id: 'MIT' } });
    },
  });
  assert.equal(facts.release.id, 494102258);
  assert.deepEqual(facts.deduced.identifiers.windows, ['Cumora.exe']);
  assert.deepEqual(urls.map(url => new URL(url).pathname),
    ['/repos/yetone/cumora', '/repos/yetone/cumora-releases/releases/latest']);
});

test('共享发布仓只查一次，按应用筛选，部分失败保留同源值', async () => {
  const items = [{ ...split }, { ...split, id: 'bitwarden/clients', owner: 'bitwarden', repo: 'clients' }, { ...app }];
  const latestRelease = { tagName: 'v3', publishedAt: '2026-03-02T01:00:00+08:00' };
  const data = { r0: null, r1: { latestRelease, releases: { nodes: [{ ...latestRelease, tagName: 'desktop-v2', isDraft: false, isPrerelease: false }] } },
    r2: { stargazerCount: 12 }, r3: { stargazerCount: 13, latestRelease: { ...latestRelease, tagName: '1.5.5' } } };
  const fetchImpl = async (_, opts) => {
    assert.equal(JSON.parse(opts.body).query.match(/cumora-releases/g).length, 1);
    return Response.json({ data });
  };
  await refreshCatalog(items, { fetchImpl });
  assert.deepEqual(items.map(i => i.default_version), ['v3', 'desktop-v2', '1.5.5']);
  assert.deepEqual(items.map(i => i.stars), [split.stars, 12, 13]);
  data.r0 = { stargazerCount: 14 };
  data.r1 = null;
  await refreshCatalog(items, { fetchImpl });
  assert.equal(items[0].released_at, '2026-03-01');
  assert.equal(items[0].stars, 14);
});
