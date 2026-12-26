import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deducePlatformsAndIdentifiers,
  deriveSimpleIconSlugs,
  pickLatestMatching,
} from './lib/catalog-shared.mjs';

const deduce = (...names) => deducePlatformsAndIdentifiers('MyApp', names.map((name) => ({ name })));

test('推断 Windows 程序名时忽略安装包，不区分大小写', () => {
  for (const name of ['MyApp-Setup-1.2.0.exe', 'MyApp-Installer.exe', 'myapp_1.2.0_x64-setup.exe', 'MyApp-SETUP.EXE']) {
    assert.deepEqual(deduce(name).identifiers.windows, ['MyApp.exe'], name);
  }
  assert.deepEqual(deduce('MyApp-Setup-1.2.0.exe', 'Portable-1.2.0.exe').identifiers.windows, ['Portable.exe']);
});

test('Magpie 仅凭 Linux 桌面程序确认支持，排除配套 CLI、增量、源码和签名', () => {
  const infer = (...extra) => deducePlatformsAndIdentifiers('magpie', [
    'magpie-cli-windows-amd64.exe', 'magpie-windows-amd64.exe', 'magpie-darwin-arm64.dmg',
    'magpie-cli-linux-amd64', 'magpie-cli-linux-arm64', 'magpie-linux-amd64.from-0.1.7724.zst',
    'magpie-linux-arm64.sig', 'magpie-linux-src.tar.gz', ...extra,
  ].map((name) => ({ name })));
  assert.deepEqual(infer().platforms, ['windows', 'macos']);
  for (const arch of ['amd64', 'arm64']) {
    const result = infer('magpie-linux-' + arch);
    assert.deepEqual(result.platforms, ['windows', 'macos', 'linux']);
    assert.deepEqual(result.identifiers.linux, ['magpie']);
    assert.deepEqual(result.identifiers.windows, ['magpie-windows-amd64.exe']);
  }
  assert.deepEqual(deduce('MyApp-cli-linux-amd64').platforms, ['linux']);
});

test('区分 Alpine 与 Android 的 APK', () => {
  assert.deepEqual(deduce('k9s_linux_arm64.apk').platforms, ['linux']);
  assert.deepEqual(deduce('sunshine_2026.914.233613_alpine3.24_x86_64.apk').platforms, ['linux']);
  assert.deepEqual(deduce('k9s_linux_arm64.apk', 'MyApp-android.apk').platforms, ['linux', 'android']);
});

test('移动端只推断平台，不猜测包名', () => {
  const { platforms, identifiers } = deduce('MyApp-1.2.0.apk', 'MyApp-1.2.0.ipa');
  assert.deepEqual(platforms, ['android', 'ios']);
  assert.deepEqual([identifiers.android, identifiers.ios], [[], []]);
});

test('macOS 资产识别不会误命中 emacs/macro 等子串', () => {
  assert.deepEqual(deduce('emacs-29.4-linux-x86_64.AppImage').platforms, ['linux']);
  assert.deepEqual(deduce('macro-tool-1.0-linux.deb').platforms, ['linux']);
  assert.deepEqual(deduce('MyApp-1.0-mac-arm64.zip').platforms, ['macos']);
});

test('macOS 资产识别覆盖真实 Release 中的命名写法', () => {
  for (const name of [
    'ipscan-3.9.1-macArm64.zip', 'luanti_5.10.0-macos12.3_arm64.zip', 'Maccy.app.zip', 'MacMouseFixApp.zip',
    'rclone-v1.68.2-osx-amd64.zip', 'AppMac.zip', 'tool-macosx.tar.gz', 'tool-macos64.tar.gz', 'tool-darwin64.tar.gz',
  ]) {
    const { platforms, identifiers, guessed } = deduce(name);
    assert.deepEqual([platforms, identifiers.windows, guessed], [['macos'], [], false], name);
  }
});

test('没有资产能识别出平台时标记 guessed，交由人工确认', () => {
  const fallback = deduce();
  assert.equal(fallback.guessed, true);
  assert.deepEqual(fallback.platforms, ['windows', 'macos', 'linux']);
  assert.deepEqual(fallback.identifiers, {
    windows: ['MyApp.exe'], linux: ['myapp'], macos: ['MyApp.app'], android: [], ios: [],
  });
  assert.deepEqual(deduce('source.tar.gz'), fallback);
  assert.equal(deduce('MyApp.apk').guessed, false);
});

test('pickLatestMatching 按发布时间取匹配的正式版，排除草稿和预发布，缺失日期按时间戳 0 处理', () => {
  const release = (tagName, publishedAt, extra = {}) => ({ tagName, publishedAt, isDraft: false, isPrerelease: false, ...extra });
  const releases = [
    release('v1', null),
    release('v2', '2026-12-01T00:00:00Z'),
    release('v3', '2026-12-03T00:00:00Z', { isPrerelease: true }),
    release('v4', '2026-12-04T00:00:00Z', { isDraft: true }),
    release('sdk-9', '2026-12-05T00:00:00Z'),
    null,
  ];
  assert.equal(pickLatestMatching(releases, /^v\d/).tagName, 'v2');
  assert.equal(pickLatestMatching(releases, /^nope/), undefined);
});

test('deriveSimpleIconSlugs 跳过通用仓库名', () => {
  assert.deepEqual(deriveSimpleIconSlugs('clients'), []);
  assert.deepEqual(deriveSimpleIconSlugs('desktop'), []);
  assert.deepEqual(deriveSimpleIconSlugs('SeriousSam-VK'), ['serioussamvk', 'serioussam-vk']);
});
