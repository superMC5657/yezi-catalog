import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractPayload,
  fetchRepoFacts,
  inheritPlatforms,
  isReputable,
  itemCoord,
  mergeUpdatedItem,
  normalizeItem,
  toAppItem,
} from './ingest-issue.mjs';
import { reorderCatalogFields } from './lib/catalog-shared.mjs';

const FENCE = '```';

function bodyWith(payload) {
  return `## 收录申请\n\n### payload_json\n\n${FENCE}json\n${payload}\n${FENCE}\n`;
}

const FACTS = {
  repo: {
    name: 'VoiceStudio',
    description: 'Open-source voice cloning',
    homepage: 'https://voicestudio.sh',
    stargazers_count: 1234,
    forks_count: 56,
    license: { spdx_id: 'AGPL-3.0' },
    topics: ['audio', 'voice'],
    default_branch: 'main',
    owner: { avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4' },
  },
  release: {
    tag_name: 'v1.2.3',
    assets: [
      { name: 'VoiceStudio.exe' },
      { name: 'VoiceStudio.dmg' },
      { name: 'VoiceStudio.AppImage' },
    ],
  },
  deduced: {
    platforms: ['windows', 'macos', 'linux'],
    identifiers: {
      windows: ['VoiceStudio.exe'],
      linux: ['voicestudio'],
      macos: ['VoiceStudio.app'],
      android: [],
      ios: [],
    },
  },
};

test('extractPayload 解析单对象与批量数组', () => {
  assert.deepEqual(extractPayload(bodyWith('{"id":"a/b"}')), { id: 'a/b' });
  assert.deepEqual(extractPayload(bodyWith('[{"id":"a/b"},{"id":"c/d"}]')), [
    { id: 'a/b' },
    { id: 'c/d' },
  ]);
});

test('extractPayload 缺失小节 / 坏 JSON 明确报错', () => {
  assert.throws(() => extractPayload('## 无 payload'), /payload_json/);
  assert.throws(() => extractPayload(bodyWith('{ nope ')), /不是合法 JSON/);
});

test('itemCoord 优先用显式 owner/repo，其次回退 id', () => {
  assert.equal(itemCoord({ id: 'Owner/Repo' }), 'owner/repo');
  assert.equal(itemCoord({ owner: 'Owner', repo: 'Repo.git' }), 'owner/repo');
  assert.equal(itemCoord({ id: 'spoofed/other', owner: 'Real', repo: 'App' }), 'real/app');
  assert.equal(itemCoord({ name: 'x' }), null);
});

test('normalizeItem 强制 canonical id 并补齐分类/日期/API 事实', () => {
  const warnings = [];
  const reasons = [];
  const item = normalizeItem(
    {
      id: 'WRONG/ID',
      name: 'VoiceStudio',
      owner: 'debpalash',
      repo: 'VoiceStudio',
      description: '本地声音克隆工具',
      description_en: 'Local voice cloning',
      category: 'media',
      license: 'MIT',
      icon: 'https://example.com/icon.png',
      stars: 1,
      forks: 1,
      install_dirs: ['C:/x'],
      publishers: ['x'],
    },
    '2026-10-21',
    FACTS,
    warnings,
    reasons
  );

  assert.equal(item.id, 'debpalash/voicestudio');
  assert.equal(item.category_name, '影音播放');
  assert.equal(item.added_at, '2026-10-21');
  assert.equal(item.is_verified, true);
  assert.equal(item.stars, 1234);
  assert.equal(item.forks, 56);
  assert.equal(item.license, 'AGPL-3.0');
  assert.equal(item.default_version, 'v1.2.3');
  assert.deepEqual(item.platforms, ['windows', 'macos', 'linux']);
  assert.deepEqual(Object.keys(item.identifiers), ['windows', 'linux', 'macos', 'android', 'ios']);
  assert.equal(item.identifiers.windows[0], 'VoiceStudio.exe');
  assert.equal('install_dirs' in item, false);
  assert.equal('publishers' in item, false);
  assert.ok(warnings.some((w) => w.includes('id')));
  assert.equal(reasons.length, 0);
});

test('normalizeItem 从 Release 资产推断缺失的 platforms/identifiers', () => {
  const item = normalizeItem(
    {
      owner: 'debpalash',
      repo: 'voicestudio',
      name: 'VoiceStudio',
      description: '本地声音克隆工具',
      description_en: 'Local voice cloning',
      category: 'media',
      icon: 'https://example.com/icon.png',
    },
    '2026-10-21',
    FACTS
  );
  assert.deepEqual(item.platforms, ['windows', 'macos', 'linux']);
  assert.equal(item.identifiers.linux[0], 'voicestudio');
});

test('normalizeItem 对白名单外的协议和缺失图标给出复核理由', () => {
  const reasons = [];
  const facts = {
    ...FACTS,
    repo: { ...FACTS.repo, license: { spdx_id: 'NOASSERTION' } },
  };
  const item = normalizeItem(
    {
      owner: 'debpalash',
      repo: 'voicestudio',
      name: 'VoiceStudio',
      description: '本地声音克隆工具',
      description_en: 'Local voice cloning',
      category: 'media',
      license: 'WTFPL',
    },
    '2026-10-21',
    facts,
    [],
    reasons
  );
  assert.equal(item.license, 'WTFPL');
  assert.ok(reasons.some((r) => r.includes('OSI')));
  assert.ok(reasons.some((r) => r.includes('图标')));
});

const mitncText = 'MIT + NO CLAUDE License (MITNC-1.0)\nPermission is hereby granted, free of charge.\n' +
  'NO CLAUDE EXCLUSION: Anthropic, PBC and Claude.';

async function ingestLicense(license, body, submitted = 'MIT') {
  let requests = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith('/license')) {
      requests++;
      if (body instanceof Error) throw body;
      if (body === null) return new Response(null, { status: 404 });
      return Response.json({ content: Buffer.from(body).toString('base64') });
    }
    if (url.endsWith('/releases/latest')) return Response.json(FACTS.release);
    return Response.json({ ...FACTS.repo, license });
  };
  const facts = await fetchRepoFacts('debpalash', 'voicestudio', {}, { fetchImpl, retryDelayMs: 0 });
  const reasons = [];
  const item = normalizeItem(payload({ license: submitted }), '2026-10-21', facts, [], reasons);
  return { requests, license: item.license, reasons };
}

test('各种占位符及自定义 LicenseRef 只探测一次，正文确认后覆盖手填 MIT 并复核', async () => {
  for (const spdx_id of ['NOASSERTION', 'noassertion', 'OTHER', 'other', 'Unknown', 'UNKNOWN', '', null, 'LicenseRef-Custom']) {
    const result = await ingestLicense({ spdx_id }, mitncText);
    assert.equal(result.requests, 1, String(spdx_id));
    assert.equal(result.license, 'MITNC-1.0');
    assert.match(result.reasons.join(), /No-Claude 特殊协议/);
  }
});

test('无 LICENSE 或已有标准协议不额外探测，只有上游白名单协议免复核', async () => {
  const missing = await ingestLicense(null, mitncText);
  assert.equal(missing.requests, 0);
  assert.equal(missing.license, 'MIT');
  assert.match(missing.reasons.join(), /未核实/);
  for (const spdx_id of ['MIT', 'apache-2.0', 'GPL-3.0', 'LGPL-2.0-or-later', 'MulanPSL-2.0', 'curl', 'CC0-1.0']) {
    const result = await ingestLicense({ spdx_id }, mitncText, 'MITNC-1.0');
    assert.deepEqual(result, { requests: 0, license: spdx_id, reasons: [] });
  }
  const custom = await ingestLicense({ spdx_id: 'Apache_2.0' }, mitncText);
  assert.match(custom.reasons.join(), /不在 OSI 白名单/);
});

test('正文不明、为空、404 或请求失败时仍可收录，手填白名单协议不能免复核', async () => {
  for (const body of ['All rights reserved.', '   ', null, new Error('timeout')]) {
    const result = await ingestLicense({ spdx_id: 'OTHER' }, body);
    assert.ok(result.requests > 0);
    assert.equal(result.license, 'MIT');
    assert.match(result.reasons.join(), /未核实/);
    assert.doesNotMatch(result.reasons.join(), /No-Claude/);
  }
});

test('仅上游明确闭源才拒收，手填协议不能覆盖上游判定', async () => {
  for (const spdx_id of ['Proprietary', 'LicenseRef-Proprietary', 'CLOSED-SOURCE']) {
    await assert.rejects(ingestLicense({ spdx_id }, null, 'MIT'), /闭源/);
  }
  await assert.rejects(ingestLicense({ spdx_id: 'OTHER', name: 'Proprietary License' }, null), /闭源/);
  await assert.rejects(ingestLicense({ spdx_id: 'NOASSERTION' }, 'Proprietary. All rights reserved.'), /闭源/);
  const submitted = await ingestLicense(null, null, 'Proprietary');
  assert.match(submitted.reasons.join(), /未核实/);
  const ambiguous = await ingestLicense({ spdx_id: 'LicenseRef-Proprietary-Variant' }, null);
  assert.match(ambiguous.reasons.join(), /人工确认/);
  const special = await ingestLicense({ spdx_id: 'OTHER' }, 'SPDX-License-Identifier: LicenseRef-No-Claude');
  assert.equal(special.license, 'NO-CLAUDE');
  assert.match(special.reasons.join(), /No-Claude 特殊协议/);
});

test('无协议的安装包仓库可进 PR 复核，明确声明本应用闭源才拒收', () => {
  const facts = (description) => ({ ...FACTS, repo: { ...FACTS.repo, license: null, description } });
  const reasons = [];
  normalizeItem(payload({ license: 'MIT' }), '2026-10-21', facts('Release binaries only'), [], reasons);
  assert.match(reasons.join(), /未核实/);
  assert.throws(() => normalizeItem(payload(), '2026-10-21', facts('This app is closed-source.')), /闭源/);
});

test('区分上游确认与投稿人手填的 No-Claude 协议', async () => {
  const fake = await ingestLicense({ spdx_id: 'OTHER' }, '', 'MITNC-1.0');
  assert.equal(fake.license, 'MITNC-1.0');
  assert.match(fake.reasons.join(), /不在 OSI 白名单/);
  assert.doesNotMatch(fake.reasons.join(), /No-Claude 特殊协议/);
  const verified = await ingestLicense({ spdx_id: 'LicenseRef-MITNC-1.0' }, null);
  assert.equal(verified.license, 'MITNC-1.0');
  assert.match(verified.reasons.join(), /No-Claude 特殊协议/);
});

test('normalizeItem 字段顺序与 catalog.json 磁盘顺序一致', () => {
  const item = normalizeItem(
    {
      owner: 'debpalash',
      repo: 'voicestudio',
      name: 'VoiceStudio',
      description: '本地声音克隆工具',
      description_en: 'Local voice cloning',
      category: 'media',
      icon: 'https://example.com/icon.png',
      aliases: ['voice', ' Voice ', ' DEBPALASH/VoiceStudio ', ''],
      homepage: 'voicestudio.sh',
    },
    '2026-10-21',
    FACTS
  );
  const expected = [
    'id', 'name', 'owner', 'repo', 'icon', 'icon_bg',
    'description', 'description_en', 'category', 'category_name',
    'aliases', 'default_version', 'added_at', 'license',
    'stars', 'forks', 'is_verified', 'homepage', 'platforms', 'identifiers',
  ];
  assert.deepEqual(Object.keys(item), expected);
  assert.deepEqual(item.aliases, ['voice']);
  assert.equal(item.homepage, 'https://voicestudio.sh');
});

test('reorderCatalogFields 修复对象展开追加字段造成的乱序', () => {
  const existing = {
    id: 't8y2/dbx', name: 'DBX', owner: 't8y2', repo: 'dbx',
    icon: 'https://example.com/icon.png', icon_bg: '',
    description: '数据库客户端', description_en: 'Database client',
    category: 'dev', category_name: '开发编程',
    default_version: 'v0.6.50', added_at: '2026-10-20', license: 'Apache-2.0',
    stars: 1, forks: 0, is_verified: true, homepage: 'https://example.com',
    publishers: ['dbx'], platforms: ['windows'], identifiers: { windows: ['dbx.exe'] },
  };
  // 模拟 ingest --update：payload 新增 aliases 被展开追加到末尾
  const merged = reorderCatalogFields({ ...existing, aliases: ['dbx'] });
  assert.deepEqual(Object.keys(merged), [
    'id', 'name', 'owner', 'repo', 'icon', 'icon_bg',
    'description', 'description_en', 'category', 'category_name',
    'aliases', 'default_version', 'added_at', 'license',
    'stars', 'forks', 'is_verified', 'homepage', 'publishers',
    'platforms', 'identifiers',
  ]);
  assert.equal('publishers' in merged, true);
});

test('isReputable 对低星、长期未推送或 fork 仓库返回 false', () => {
  const now = new Date().toISOString();
  assert.equal(isReputable({ stars: 10, pushedAt: now, fork: false }), false);
  assert.equal(isReputable({ stars: 500, pushedAt: '2020-01-01T00:00:00Z', fork: false }), false);
  assert.equal(isReputable({ stars: 500, pushedAt: now, fork: true }), false);
  assert.equal(isReputable({ stars: 500, pushedAt: now, fork: false }), true);
  assert.equal(isReputable(null), false);
});

test('normalizeItem 缺 description 时拒绝', () => {
  assert.throws(
    () => normalizeItem({ owner: 'a', repo: 'b', name: 'x', category: 'dev' }, '2026-10-21', {}),
    /description/
  );
});

test('normalizeItem 在未提供 aliases 或提供空 aliases 时始终保留 aliases 数组', () => {
  const withoutAliases = normalizeItem(
    {
      owner: 'debpalash',
      repo: 'voicestudio',
      name: 'VoiceStudio',
      description: '本地声音克隆工具',
      description_en: 'Local voice cloning',
      category: 'media',
      icon: 'https://example.com/icon.png',
    },
    '2026-10-21',
    FACTS
  );
  assert.ok(Array.isArray(withoutAliases.aliases));
  assert.deepEqual(withoutAliases.aliases, ['voicestudio']);
  assert.ok(Object.keys(withoutAliases).includes('aliases'));

  const withEmptyAliases = normalizeItem(
    {
      owner: 'debpalash',
      repo: 'voicestudio',
      name: 'VoiceStudio',
      description: '本地声音克隆工具',
      description_en: 'Local voice cloning',
      category: 'media',
      icon: 'https://example.com/icon.png',
      aliases: [],
    },
    '2026-10-21',
    FACTS
  );
  assert.ok(Array.isArray(withEmptyAliases.aliases));
  assert.deepEqual(withEmptyAliases.aliases, []);
  assert.ok(Object.keys(withEmptyAliases).includes('aliases'));
});

test('mergeUpdatedItem 仅在版本未变时保留 released_at，并保留原 added_at', () => {
  const existing = {
    id: 'a/b', name: 'Old', default_version: 'v1', released_at: '2026-04-06', added_at: '2026-09-10', publishers: ['Acme'],
  };
  const same = mergeUpdatedItem(existing, { id: 'a/b', name: 'New', default_version: 'v1', added_at: '2026-12-22' });
  assert.deepEqual([same.name, same.released_at, same.added_at, same.publishers], ['New', '2026-04-06', '2026-09-10', ['Acme']]);
  assert.deepEqual(Object.keys(same), ['id', 'name', 'default_version', 'released_at', 'added_at', 'publishers']);

  const bumped = mergeUpdatedItem(existing, { id: 'a/b', name: 'New', default_version: 'v2', added_at: '2026-12-22' });
  assert.equal(bumped.default_version, 'v2');
  assert.equal('released_at' in bumped, false);
  assert.equal(existing.released_at, '2026-04-06');
});

test('toAppItem 不把 released_at 写入 apps/ 且不改动原条目', () => {
  const item = { id: 'a/b', default_version: 'v1', released_at: '2026-04-06', added_at: '2026-09-10' };
  assert.deepEqual(toAppItem(item), { id: 'a/b', default_version: 'v1', added_at: '2026-09-10' });
  assert.equal(item.released_at, '2026-04-06');
});

const payload = (overrides = {}) => ({
  owner: 'debpalash', repo: 'voicestudio', name: 'VoiceStudio', description: '本地声音克隆工具',
  description_en: 'Local voice cloning', category: 'media', icon: 'https://example.com/icon.png', ...overrides,
});

test('normalizeItem 清洗重复标识符与不规范 homepage，避免整个 Issue 校验失败', () => {
  const normalize = (overrides) => normalizeItem(payload(overrides), '2026-10-21', FACTS);
  const item = normalize({ platforms: ['windows'], identifiers: { windows: ['A.exe', ' A.exe ', 'B.exe'] } });
  assert.deepEqual(item.identifiers.windows, ['A.exe', 'B.exe']);
  assert.equal(normalize({ homepage: 'https://example.com/my app' }).homepage, 'https://example.com/my%20app');
  assert.equal(normalize({ homepage: 'HTTPS://example.com/x' }).homepage, 'https://example.com/x');
  assert.equal(normalize({ homepage: 'http://[bad' }).homepage, 'https://voicestudio.sh');
  assert.equal(normalizeItem(payload({ platforms: ['windows'] }), '2026-10-21').homepage, 'https://github.com/debpalash/voicestudio');
});

test('normalizeItem 平台只能靠猜时要求人工确认，payload 已提供平台则不受影响', () => {
  const facts = { ...FACTS, deduced: { ...FACTS.deduced, guessed: true } };
  const reasonsFor = (overrides) => {
    const reasons = [];
    normalizeItem(payload(overrides), '2026-10-21', facts, [], reasons);
    return reasons;
  };
  assert.ok(reasonsFor({}).some((r) => r.includes('无法从 Release 资产识别平台')));
  assert.deepEqual(reasonsFor({ platforms: ['windows'] }), []);
});

test('inheritPlatforms 更新时沿用已收录的平台，显式提供时以 payload 为准', () => {
  const existing = { platforms: ['android'], identifiers: { android: ['org.acme.app'] } };
  assert.deepEqual(inheritPlatforms({ id: 'a/b' }, existing), { id: 'a/b', ...existing });
  assert.deepEqual(inheritPlatforms({ platforms: ['windows'] }, existing), { platforms: ['windows'], identifiers: {} });
  assert.deepEqual(inheritPlatforms({ id: 'a/b' }, undefined), { id: 'a/b' });
});

test('更新时空标识符不覆盖已有值，有效输入仍可修正已有值', () => {
  const existing = { platforms: ['macos'], identifiers: { macos: ['Real.app'] } };
  for (const macos of [[], ['   ', 42], null, undefined, ['New.app']]) {
    const raw = inheritPlatforms(payload({ identifiers: { macos } }), existing);
    const item = normalizeItem(raw, '2026-10-21', FACTS);
    assert.deepEqual(item.identifiers.macos, macos?.[0] === 'New.app' ? ['New.app'] : ['Real.app']);
  }
});

test('fetchRepoFacts 多产品仓库只取匹配 tag 规则的最新正式版', async () => {
  const release = (tag_name, published_at, extra = {}) => ({
    tag_name, published_at, draft: false, prerelease: false, assets: [{ name: 'App.dmg' }], ...extra,
  });
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (!url.includes('/releases')) return Response.json({ name: 'clients' });
    if (url.endsWith('/latest')) return Response.json(release('v9', '2026-12-01T00:00:00Z'));
    return Response.json([
      release('cli-v3', '2026-12-05T00:00:00Z'),
      release('desktop-v3', '2026-12-04T00:00:00Z', { prerelease: true }),
      release('desktop-v1', '2026-12-01T00:00:00Z'),
      release('desktop-v2', '2026-12-02T00:00:00Z'),
    ]);
  };
  const patterned = await fetchRepoFacts('Bitwarden', 'clients', {}, { fetchImpl });
  assert.equal(patterned.release.tag_name, 'desktop-v2');
  assert.deepEqual(patterned.deduced.platforms, ['macos']);
  const raw = payload({ owner: 'Bitwarden', repo: 'clients', default_version: 'cli-v4' });
  assert.equal(normalizeItem(raw, '2026-12-05', patterned).default_version, 'desktop-v2');
  const missing = { ...patterned, release: null };
  assert.throws(() => normalizeItem(raw, '2026-12-05', missing), /default_version/);
  assert.equal(normalizeItem(raw, '2026-12-05', { ...missing, existingVersion: 'desktop-v1' }).default_version, 'desktop-v1');
  const plain = await fetchRepoFacts('acme', 'app', {}, { fetchImpl });
  assert.equal(plain.release.tag_name, 'v9');
  assert.ok(urls.at(-1).endsWith('/repos/acme/app/releases/latest'));
});

test('Issue 命令行分流：明确闭源整批不写入，其余按协议生成 PR 和复核标记', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'license-cli-'));
  try {
    const file = (name) => path.join(tmp, name);
    const cli = fileURLToPath(new URL('./ingest-issue.mjs', import.meta.url));
    fs.mkdirSync(file('apps'));
    fs.writeFileSync(file('mock.cjs'), `
      globalThis.fetch = async (url) => {
        const { hostname, pathname } = new URL(url);
        if (hostname === 'example.com') return new Response(Buffer.alloc(512), { headers: { 'Content-Type': 'image/png' } });
        if (pathname.endsWith('/releases/latest')) return Response.json({ tag_name: 'v1', assets: [{name: 'App.exe'}] });
        const repo = pathname.split('/')[3];
        if (pathname.endsWith('/license')) {
          const text = repo === 'closed' ? 'Proprietary License' : 'SPDX-License-Identifier: LicenseRef-MITNC-1.0';
          return Response.json({ content: Buffer.from(text).toString('base64') });
        }
        return Response.json({ name: repo, license: repo === 'missing' ? null :
          { spdx_id: repo === 'open' ? 'MulanPSL-2.0' : 'NOASSERTION' } });
      };
    `);
    const run = (...repos) => {
      const items = repos.map((repo) => payload({ repo, name: repo, license: 'MIT' }));
      fs.writeFileSync(file('issue.md'), bodyWith(JSON.stringify(items)));
      const result = spawnSync(process.execPath, [
        '--require', file('mock.cjs'), cli, '--body-file', file('issue.md'), '--apps', file('apps'),
        '--catalog', file('catalog.json'), '--write', '--out', file('result.json'),
        '--failure-comment', file('failure.md'), '--pr-body', file('pr.md'),
      ], { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: file('output.txt') } });
      const data = JSON.parse(fs.readFileSync(file('result.json'), 'utf8'));
      assert.equal(result.status, data.ok ? 0 : 1, result.stderr);
      return data;
    };
    assert.equal(run('open', 'closed').action, 'error');
    assert.match(fs.readFileSync(file('failure.md'), 'utf8'), /未创建 PR[\s\S]*debpalash\/closed[\s\S]*闭源/);
    assert.deepEqual(fs.readdirSync(file('apps')), []);
    assert.ok(!fs.existsSync(file('catalog.json')) && !fs.existsSync(file('pr.md')));
    assert.equal(run('open').needsReview, false);
    for (const repo of ['special', 'missing']) {
      const result = run(repo);
      assert.equal(result.action, 'add');
      assert.equal(result.needsReview, true);
      assert.match(fs.readFileSync(file('pr.md'), 'utf8'), repo === 'special' ? /MITNC-1\.0/ : /未核实/);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('命令行收录以 apps/ 去重，更新时读写同一目录', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-cli-'));
  try {
    const file = (name) => path.join(tmp, name);
    const run = (entry, ...flags) => {
      fs.writeFileSync(file('issue.md'), bodyWith(JSON.stringify(entry)));
      const res = spawnSync(process.execPath, [
        fileURLToPath(new URL('./ingest-issue.mjs', import.meta.url)),
        '--body-file', file('issue.md'), '--apps', file('apps'), '--catalog', file('catalog.json'),
        '--out', file('result.json'), '--comment', file('comment.md'), '--no-enrich', '--write', ...flags,
      ], { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: file('output.txt') } });
      assert.equal(res.status, 0, res.stderr);
      return JSON.parse(fs.readFileSync(file('result.json'), 'utf8'));
    };
    const readApp = () => JSON.parse(fs.readFileSync(path.join(tmp, 'apps', 'debpalash', 'voicestudio.json'), 'utf8'));
    fs.mkdirSync(file('apps'));

    const entry = payload({ license: 'MIT', platforms: ['android'], identifiers: { android: ['org.acme.voice'] } });
    const added = run(entry);
    assert.equal(added.action, 'add');
    assert.equal(added.needsReview, true);
    assert.match(added.reasons.join(), /未核实/);
    assert.match(fs.readFileSync(file('output.txt'), 'utf8'), /^needs_review=true$/m);
    assert.equal(readApp().id, 'debpalash/voicestudio');

    // 模拟当天已合入 apps/、但 catalog.json 尚未编译的窗口。
    fs.writeFileSync(file('catalog.json'), '[]\n');
    assert.equal(run(entry).action, 'duplicate');
    assert.match(fs.readFileSync(file('comment.md'), 'utf8'), /已收录在 `apps\/` 中/);
    assert.match(fs.readFileSync(file('output.txt'), 'utf8'), /^action=duplicate$/m);

    assert.equal(run(payload({ description: '更新后的简介' }), '--update').action, 'update');
    assert.equal(readApp().description, '更新后的简介');
    assert.deepEqual([readApp().platforms, readApp().identifiers.android], [['android'], ['org.acme.voice']]);

    const mixed = run([entry, { ...entry, repo: 'other' }], '--update', '--dry-run');
    assert.equal(mixed.action, 'add');
    assert.deepEqual(mixed.added, ['debpalash/other']);
    assert.deepEqual(mixed.updated, ['debpalash/voicestudio']);
    assert.deepEqual(mixed.ids, [...mixed.added, ...mixed.updated]);
    assert.equal(readApp().description, '更新后的简介');
    assert.equal(fs.existsSync(file('apps/debpalash/other.json')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
