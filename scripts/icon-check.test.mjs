import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_IMAGE_BYTES, encodeRepoPath, inspectImage, isPrivateHost, parseGitHubIconUrl } from './lib/icon-check.mjs';

const hostOf = (url) => new URL(url).hostname;

test('isPrivateHost 拦截本机、内网、保留网段及其 IPv6 变体', () => {
  for (const host of [
    '', 'localhost', 'localhost.', 'sub.localhost', 'foo.local', 'metadata.google.internal', 'foo.internal.',
    '0.0.0.0', '127.0.0.1', '10.0.0.1', '100.64.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1',
    '192.0.0.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
    '[::1]', '[::]', '[::7f00:1]', '[64:ff9b::7f00:1]', '[2002:7f00:1::]',
    '[fe80::1]', '[fec0::1]', '[fc00::1]', '[fd12:3456::1]', '[ff02::1]',
    '[::ffff:7f00:1]', '[::ffff:a9fe:a9fe]', '[::ffff:127.0.0.1]',
    hostOf('https://2130706433/'), hostOf('https://0x7f.1/'), hostOf('https://localhost./'),
  ]) {
    assert.equal(isPrivateHost(host), true, host);
  }
  for (const host of [
    'example.com', 'raw.githubusercontent.com', 'mylocal', 'internal.example.com',
    '8.8.8.8', '100.128.0.1', '172.32.0.1', '[2606:4700::1111]', '[::ffff:8.8.8.8]',
  ]) {
    assert.equal(isPrivateHost(host), false, host);
  }
});

test('inspectImage 逐跳校验重定向，并限制响应体大小与类型', async () => {
  const inspect = (respond, url = 'https://example.com/icon.png') =>
    inspectImage(url, {}, { fetchImpl: async (target) => respond(target), retryDelayMs: 0 });
  const redirect = (location) => () => new Response(null, { status: 302, headers: { location } });
  const image = (size, headers = {}) => () =>
    new Response(new Uint8Array(size), { headers: { 'content-type': 'image/png', ...headers } });

  assert.match((await inspect(redirect('https://[::1]/secret.png'))).reason, /内网/);
  assert.match((await inspect(redirect('http://example.com/icon.png'))).reason, /https/);
  assert.match((await inspect(redirect('https://example.com/loop.png'))).reason, /次数过多/);
  assert.match((await inspect(image(10, { 'content-length': String(MAX_IMAGE_BYTES + 1) }))).reason, /超过上限/);
  assert.match((await inspect(image(MAX_IMAGE_BYTES + 1))).reason, /超过上限/);
  assert.match((await inspect(image(0))).reason, /文件过小/);
  assert.match((await inspect(image(100))).reason, /文件过小/);
  assert.match((await inspect(image(500, { 'content-type': 'text/html' }))).reason, /content-type/);
  assert.deepEqual(await inspect(image(500)), { ok: true, bytes: 500 });
  assert.equal((await inspect(() => { throw new Error('offline'); })).ok, null);

  const followed = await inspect((target) => (target.endsWith('/a.png') ? redirect('/b.png')() : image(500)()), 'https://example.com/a.png');
  assert.equal(followed.ok, true);
  for (const url of ['http://example.com/a.png', 'https://localhost./a.png', 'https://example.com/a b.png', undefined]) {
    assert.equal((await inspectImage(url, {}, { fetchImpl: () => assert.fail('不应发起请求') })).ok, false, url);
  }
});

test('inspectImage 对 GitHub 托管的图标走 Contents API，并应用同样的体积上下限', async () => {
  const url = 'https://raw.githubusercontent.com/acme/app/main/My%20Icon.png';
  const requested = [];
  const inspect = (contents, target = url) => inspectImage(target, {}, {
    retryDelayMs: 0,
    fetchImpl: async (request) => {
      requested.push(request);
      return Response.json(contents);
    },
  });
  assert.deepEqual(await inspect({ type: 'file', size: 4096 }), { ok: true, bytes: 4096 });
  assert.equal(requested[0], 'https://api.github.com/repos/acme/app/contents/My%20Icon.png?ref=main');
  assert.match((await inspect({ type: 'file', size: MAX_IMAGE_BYTES + 1 })).reason, /超过上限/);
  assert.match((await inspect({ type: 'file', size: 130 })).reason, /文件过小/);
  assert.match((await inspect([])).reason, /不是文件/);
  assert.match((await inspect({ type: 'file', size: 4096 }, url.replace('.png', '.md'))).reason, /扩展名/);
});

test('parseGitHubIconUrl 解码路径避免双重编码，encodeRepoPath 逐段编码', () => {
  const expected = { owner: 'mltframework', repo: 'shotcut', ref: 'master', path: 'Microsoft Store/logo.png' };
  assert.deepEqual(parseGitHubIconUrl('https://raw.githubusercontent.com/mltframework/shotcut/master/Microsoft%20Store/logo.png'), expected);
  assert.deepEqual(parseGitHubIconUrl('https://cdn.jsdelivr.net/gh/mltframework/shotcut@master/Microsoft%20Store/logo.png'), expected);
  assert.equal(parseGitHubIconUrl('https://example.com/a/b/c/d.png'), null);
  assert.equal(encodeRepoPath('dir/AppIcon (Big Sur).png'), 'dir/AppIcon%20(Big%20Sur).png');
});
