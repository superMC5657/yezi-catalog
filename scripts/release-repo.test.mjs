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

test('分仓查询失败、确认无正式版和无构建资产分开处理，许可始终来自源码仓', async () => {
  const prepare = async (release, list = [], license = 'MIT') => {
    const fetchImpl = async (url) => {
      if (url.endsWith('/repos/yetone/cumora')) return Response.json({ name: 'Cumora', license: { spdx_id: license } });
      if (url === 'https://example.org/icon.png') return new Response(new Uint8Array(500), { headers: { 'Content-Type': 'image/png' } });
      assert.ok(url.includes('/repos/yetone/cumora-releases/releases'));
      if (url.endsWith('/latest')) return release;
      return Response.json(list);
    };
    return prepareItem({ ...split, icon: 'https://example.org/icon.png' }, { enrich: true, fetchImpl, retryDelayMs: 0 });
  };
  const missing = () => new Response(null, { status: 404 });
  await assert.rejects(prepare(new Response(null, { status: 403 })), /403/);
  await assert.rejects(prepare(missing(), [{ tag_name: 'v2' }]), /无法确认/);
  await assert.rejects(prepare(missing(), [{ prerelease: true }]), /暂无符合规则/);
  await assert.rejects(prepare(Response.json({ tag_name: 'v2', body: 'https://example.org/setup.exe',
    assets: [{ name: 'latest-linux.yml' }, { name: 'windows-setup.exe.blockmap' }, { name: 'src.zip' }] })), /没有可识别/);
  for (const name of ['Foo-source-windows-x64.zip', 'Foo-Linux.png', 'windows-release-notes.md', 'foo-src-linux.tar.gz']) {
    await assert.rejects(prepare(Response.json({ tag_name: 'v2', assets: [{ name }] })), /没有可识别/);
  }
  const release = { tag_name: 'v2', assets: [{ name: 'Cumora-Setup-2.exe' }] };
  await assert.rejects(prepare(Response.json(release), [], 'LicenseRef-Proprietary'), /闭源或专有/);
  const prepared = await prepare(Response.json(release));
  assert.equal(prepared.item.license, 'MIT');
  assert.equal(prepared.item.id, split.id);
  assert.equal(prepared.item.default_version, 'v2');
});

test('多产品筛选以源码 ID 为准，发布仓的草稿和预发行不参与', async () => {
  const fetchImpl = async url => {
    if (url.endsWith('/bitwarden/clients')) return Response.json({ license: { spdx_id: 'MIT' } });
    assert.ok(url.endsWith('/other/builds/releases?per_page=100'));
    return Response.json([
      { tag_name: 'cli-v7', assets: [] },
      { tag_name: 'desktop-v6', draft: true, assets: [] },
      { tag_name: 'desktop-v5', prerelease: true, assets: [] },
      { tag_name: 'desktop-v4', assets: [{ name: 'Bitwarden.dmg' }] },
    ]);
  };
  const facts = await fetchRepoFacts('bitwarden', 'clients', {}, { release_repo: 'other/builds', fetchImpl });
  assert.equal(facts.release.tag_name, 'desktop-v4');
});

test('所有条目仅一侧成功也允许写回，完全失败才返回零', async () => {
  const stats = { stargazerCount: 17, forkCount: 9 };
  const release = { latestRelease: { tagName: 'v2', publishedAt: '2026-10-03T00:00:00Z' } };
  for (const [r0, r1] of [[stats, null], [null, release], [null, null]]) {
    const item = { ...split, released_at: '2026-01-01' };
    const count = await refreshCatalog([item], { fetchImpl: async () => Response.json({ data: { r0, r1 } }) });
    assert.equal(count, r0 || r1 ? 1 : 0);
    assert.equal(item.stars, r0 ? 17 : split.stars);
    assert.equal(item.default_version, r1 ? 'v2' : split.default_version);
    assert.equal(item.released_at, r1 ? '2026-10-03' : '2026-01-01');
  }
});

test('构建存在、平台推导和手填平台分别判断，同仓无构建进入人工审核', async () => {
  const prepare = (name, platforms = [], same = false) => prepareItem({
    ...split, ...(same ? { release_repo: split.id } : {}), platforms, identifiers: {},
    icon: 'https://example.org/icon.png',
  }, {
    enrich: true, retryDelayMs: 0,
    fetchImpl: async url => {
      if (url.endsWith('/repos/yetone/cumora')) return Response.json({ name: 'Cumora', license: { spdx_id: 'MIT' } });
      if (url === 'https://example.org/icon.png') return new Response(new Uint8Array(500), { headers: { 'Content-Type': 'image/png' } });
      assert.ok(url.endsWith('/releases/latest'));
      return Response.json({ tag_name: 'v2', assets: [{ name }] });
    },
  });
  for (const same of [false, true]) {
    for (const ext of ['msixbundle', 'appx', 'appxbundle', 'flatpak', 'snap']) {
      const expected = ['flatpak', 'snap'].includes(ext) ? ['linux'] : ['windows'];
      assert.deepEqual((await prepare('Tool.' + ext, [], same)).item.platforms, expected);
      assert.deepEqual((await prepare('Tool.' + ext, expected, same)).item.platforms, expected);
    }
    assert.deepEqual((await prepare('Tool.zip', ['linux'], same)).item.platforms, ['linux']);
    assert.match((await prepare('Tool.zip', [], same)).reasons.join(), /识别平台/);
  }
  for (const name of ['Tool-windows-symbols.zip', 'Tool-linux-debugsymbols.tar.gz', 'Tool.dSYM.zip', 'Tool-pdb.zip']) {
    await assert.rejects(prepare(name, ['windows']), /没有可识别的构建/);
    assert.match((await prepare(name, ['windows'], true)).reasons.join(), /没有二进制/);
  }
});
