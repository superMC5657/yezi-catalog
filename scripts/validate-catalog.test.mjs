import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCatalog } from './validate-catalog.mjs';

function makeItem(overrides = {}) {
  return {
    id: 'test/demo',
    name: 'Demo',
    owner: 'test',
    repo: 'demo',
    icon: 'https://example.com/icon.png',
    icon_bg: 'linear-gradient(135deg, #000000, #111111)',
    description: '一个演示应用',
    description_en: 'A demo app',
    category: 'dev',
    category_name: '开发编程',
    aliases: ['demo'],
    default_version: 'v1.0.0',
    added_at: '2026-01-01',
    license: 'MIT',
    stars: 1,
    forks: 0,
    is_verified: true,
    homepage: 'https://example.com',
    platforms: ['windows'],
    identifiers: { windows: ['demo.exe'] },
    ...overrides,
  };
}

test('description/description_en 写反时报错', () => {
  const { errors } = validateCatalog([
    makeItem({ description: 'A demo app', description_en: '一个演示应用' }),
  ]);
  assert.ok(errors.some((e) => e.msg.includes('未检测到汉字')));
  assert.ok(errors.some((e) => e.msg.includes('检测到大量汉字')));
});

test('description_en 误填中文原文时报错', () => {
  const { errors } = validateCatalog([
    makeItem({ description_en: '一个演示应用，支持很多功能' }),
  ]);
  assert.ok(errors.some((e) => e.msg.includes('检测到大量汉字')));
});

test('description 与 description_en 相同时报错', () => {
  const { errors } = validateCatalog([makeItem({ description_en: '一个演示应用' })]);
  assert.ok(errors.some((e) => e.msg.includes('内容相同')));
});

test('英文简介中带少量汉字专名时放行', () => {
  const { errors } = validateCatalog([
    makeItem({ description_en: '【鼠鬚管】Rime for macOS' }),
  ]);
  assert.equal(errors.length, 0);
});

test('正常条目通过且简介首尾空白仅警告', () => {
  const ok = validateCatalog([makeItem()]);
  assert.equal(ok.errors.length, 0);
  const { warnings } = validateCatalog([makeItem({ description_en: 'A demo app ' })]);
  assert.ok(warnings.some((w) => w.msg.includes('空白')));
});

test('别名忽略大小写和首尾空白后不得与 ID 或其他别名重合', () => {
  for (const aliases of [[' Test/Demo '], ['demo', ' DEMO ']]) {
    const { errors } = validateCatalog([makeItem({ aliases })]);
    assert.ok(errors.some((e) => e.msg.includes('aliases')));
  }
});

test('released_at 可省略；存在时须为合法日期且位于 default_version 之后', () => {
  assert.deepEqual(validateCatalog([makeItem()]).errors, []);
  const item = makeItem();
  const ordered = {};
  for (const [key, value] of Object.entries(item)) {
    ordered[key] = value;
    if (key === 'default_version') ordered.released_at = '2026-12-21';
  }
  const ok = validateCatalog([ordered]);
  assert.deepEqual([ok.errors, ok.warnings], [[], []]);
  assert.ok(validateCatalog([{ ...ordered, released_at: '2026-02-30' }]).errors.some((e) => e.msg.includes('released_at')));
  for (const released_at of [null, '']) {
    assert.ok(validateCatalog([{ ...ordered, released_at }]).errors.some((e) => e.msg.includes('released_at')));
  }
  assert.ok(validateCatalog([{ ...ordered, released_at: '2026/12/21' }]).errors.some((e) => e.msg.includes('released_at')));
  assert.ok(validateCatalog([makeItem({ released_at: '2026-12-21' })]).errors.some((e) => e.msg.includes('字段顺序不符')));
});

test('收紧校验：非法分类、category_name 错配、重复平台、越权标识符与含空格 URL 均报错', () => {
  assert.ok(validateCatalog([makeItem({ category: 'unknown' })]).errors.some((e) => e.msg.includes('标准分类集合')));
  assert.ok(validateCatalog([makeItem({ category_name: '网络工具' })]).errors.some((e) => e.msg.includes('category_name')));
  assert.ok(validateCatalog([makeItem({ platforms: ['windows', 'windows'] })]).errors.some((e) => e.msg.includes('重复平台')));
  assert.ok(
    validateCatalog([makeItem({ identifiers: { windows: ['demo.exe'], macos: ['Demo.app'] } })]).errors.some((e) =>
      e.msg.includes('未列在')
    )
  );
  assert.ok(
    validateCatalog([makeItem({ identifiers: { windows: ['demo.exe', 'demo.exe'] } })]).errors.some((e) =>
      e.msg.includes('重复标识符')
    )
  );
  assert.ok(validateCatalog([makeItem({ icon: 'https://example.com/my icon.png' })]).errors.some((e) => e.msg.includes('icon')));
  assert.ok(validateCatalog([makeItem({ icon: 'http://example.com/icon.png' })]).errors.some((e) => e.msg.includes('https://')));
  assert.ok(validateCatalog([makeItem({ is_verified: false })]).errors.some((e) => e.msg.includes('is_verified')));
  assert.ok(validateCatalog([makeItem({ homepage: 'not-a-url' })]).errors.some((e) => e.msg.includes('homepage')));
  assert.ok(validateCatalog([makeItem({ stars: -1 })]).errors.some((e) => e.msg.includes('stars')));
});

test('简介与别名不得超过文档规定的上限', () => {
  const errorsOf = (overrides) => validateCatalog([makeItem(overrides)]).errors.map((e) => e.msg);
  const aliases = (n) => Array.from({ length: n }, (_, i) => `alias-${i}`);
  assert.deepEqual(errorsOf({ description: '长'.repeat(500), aliases: aliases(20) }), []);
  assert.ok(errorsOf({ description: '长'.repeat(501) }).some((m) => m.includes('超过 500 字符')));
  assert.ok(errorsOf({ description_en: 'x'.repeat(501) }).some((m) => m.includes('超过 500 字符')));
  assert.ok(errorsOf({ aliases: aliases(21) }).some((m) => m.includes('超过 20 个')));
});

test('必填字符串不接受布尔值、数字、空白或容器', () => {
  for (const field of ['id', 'owner', 'repo', 'name', 'icon', 'icon_bg', 'category', 'category_name', 'license', 'homepage', 'default_version']) {
    for (const value of [false, 0, true, 7, '  ', [], {}]) {
      const { errors } = validateCatalog([makeItem({ [field]: value })]);
      assert.ok(errors.some((e) => e.msg.includes(field)), field);
    }
  }
});

test('除可选字段外都必填', () => {
  for (const field of ['category_name', 'license', 'stars', 'is_verified', 'homepage']) {
    const { [field]: _omitted, ...item } = makeItem();
    assert.ok(validateCatalog([item]).errors.some((e) => e.msg.includes(`缺少必填字段 '${field}'`)), field);
  }
});
