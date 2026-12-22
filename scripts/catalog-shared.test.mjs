import test from 'node:test';
import assert from 'node:assert/strict';
import { deducePlatformsAndIdentifiers } from './lib/catalog-shared.mjs';

const deduce = (...names) => deducePlatformsAndIdentifiers('MyApp', names.map((name) => ({ name })));

test('推断 Windows 程序名时忽略安装包，不区分大小写', () => {
  for (const name of ['MyApp-Setup-1.2.0.exe', 'MyApp-Installer.exe', 'myapp_1.2.0_x64-setup.exe', 'MyApp-SETUP.EXE']) {
    assert.deepEqual(deduce(name).identifiers.windows, ['MyApp.exe'], name);
  }
  assert.deepEqual(deduce('MyApp-Setup-1.2.0.exe', 'Portable-1.2.0.exe').identifiers.windows, ['Portable.exe']);
});

test('移动端只推断平台，不猜测包名', () => {
  const { platforms, identifiers } = deduce('MyApp-1.2.0.apk', 'MyApp-1.2.0.ipa');
  assert.deepEqual(platforms, ['android', 'ios']);
  assert.deepEqual([identifiers.android, identifiers.ios], [[], []]);
});
