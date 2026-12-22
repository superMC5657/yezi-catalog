import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyPrApps, assertSafeAppPath, parseBlobTreeLine } from './apply-pr-apps.mjs';

const HEAD_SHA = '0123456789abcdef0123456789abcdef01234567';
const BLOB_SHA = 'fedcba9876543210fedcba9876543210fedcba98';

function mkTempRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yezi-apply-pr-apps-'));
  fs.mkdirSync(path.join(dir, 'apps'), { recursive: true });
  return dir;
}

test('assertSafeAppPath: 接受合规小写路径并拒绝非法路径', () => {
  const root = mkTempRoot();
  try {
    assert.ok(assertSafeAppPath('apps/orkas-ai/orkas.json', root).endsWith(path.join('apps', 'orkas-ai', 'orkas.json')));
    assert.ok(assertSafeAppPath('apps/00-evan/app_v1.2.json', root).endsWith(path.join('apps', '00-evan', 'app_v1.2.json')));

    for (const bad of [
      'apps/Orkas/orkas.json',
      'apps/orkas/orkas.txt',
      'apps/orkas/sub/orkas.json',
      'apps/../scripts/evil.mjs',
      'apps/orkas.json',
      'scripts/build-catalog.mjs',
    ]) {
      assert.throws(() => assertSafeAppPath(bad, root), /仅允许小写/);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('parseBlobTreeLine: 仅接受 100644 blob 且路径精确匹配', () => {
  assert.equal(
    parseBlobTreeLine(`100644 blob ${BLOB_SHA}\tapps/orkas-ai/orkas.json\n`, 'apps/orkas-ai/orkas.json'),
    BLOB_SHA
  );
  // 拒绝符号链接、可执行文件、子模块、路径不匹配与空输出
  assert.throws(() => parseBlobTreeLine(`120000 blob ${BLOB_SHA}\tapps/orkas-ai/orkas.json`, 'apps/orkas-ai/orkas.json'), /100644 blob/);
  assert.throws(() => parseBlobTreeLine(`100755 blob ${BLOB_SHA}\tapps/orkas-ai/orkas.json`, 'apps/orkas-ai/orkas.json'), /100644 blob/);
  assert.throws(() => parseBlobTreeLine(`160000 commit ${BLOB_SHA}\tapps/orkas-ai/orkas.json`, 'apps/orkas-ai/orkas.json'), /100644 blob/);
  assert.throws(() => parseBlobTreeLine(`100644 blob ${BLOB_SHA}\tapps/other/app.json`, 'apps/orkas-ai/orkas.json'), /100644 blob/);
  assert.throws(() => parseBlobTreeLine('', 'apps/orkas-ai/orkas.json'), /100644 blob/);
});

test('applyPrApps: 写入新增/修改文件、处理重命名与删除，且忽略非 apps/ 变更', () => {
  const root = mkTempRoot();
  try {
    const oldFile = path.join(root, 'apps', 'old-owner', 'old-app.json');
    const delFile = path.join(root, 'apps', 'del-owner', 'del-app.json');
    fs.mkdirSync(path.dirname(oldFile), { recursive: true });
    fs.mkdirSync(path.dirname(delFile), { recursive: true });
    fs.writeFileSync(oldFile, '{"id":"old-owner/old-app"}');
    fs.writeFileSync(delFile, '{"id":"del-owner/del-app"}');

    const blobs = new Map([
      ['apps/orkas-ai/orkas.json', { sha: BLOB_SHA, body: Buffer.from('{"id":"orkas-ai/orkas"}\n') }],
      ['apps/new-owner/new-app.json', { sha: '1111111111111111111111111111111111111111', body: Buffer.from('{"id":"new-owner/new-app"}\n') }],
    ]);

    const calls = [];
    const exec = (cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === 'git' && args[0] === 'ls-tree') {
        const target = args[3];
        const entry = blobs.get(target);
        return { status: 0, stdout: entry ? `100644 blob ${entry.sha}\t${target}\n` : '', stderr: '' };
      }
      if (cmd === 'git' && args[0] === 'cat-file') {
        const found = [...blobs.values()].find((b) => b.sha === args[2]);
        return { status: 0, stdout: found.body, stderr: Buffer.alloc(0) };
      }
      throw new Error(`unexpected exec: ${cmd} ${args.join(' ')}`);
    };

    const res = applyPrApps(
      { repo: 'superMC5657/yezi-catalog', prNumber: '123', headSha: HEAD_SHA, rootDir: root },
      {
        exec,
        files: [
          { filename: 'scripts/build-catalog.mjs', status: 'modified' },
          { filename: '.github/workflows/catalog-gate.yml', status: 'modified' },
          { filename: 'apps/orkas-ai/orkas.json', status: 'added' },
          { filename: 'apps/new-owner/new-app.json', previous_filename: 'apps/old-owner/old-app.json', status: 'renamed' },
          { filename: 'apps/del-owner/del-app.json', status: 'removed' },
        ],
      }
    );

    assert.deepEqual(res.applied, ['apps/orkas-ai/orkas.json', 'apps/new-owner/new-app.json']);
    assert.deepEqual(res.removed, ['apps/old-owner/old-app.json', 'apps/del-owner/del-app.json']);
    assert.equal(res.total, 4);
    assert.equal(fs.readFileSync(path.join(root, 'apps', 'orkas-ai', 'orkas.json'), 'utf8'), '{"id":"orkas-ai/orkas"}\n');
    assert.equal(fs.readFileSync(path.join(root, 'apps', 'new-owner', 'new-app.json'), 'utf8'), '{"id":"new-owner/new-app"}\n');
    assert.equal(fs.existsSync(oldFile), false);
    assert.equal(fs.existsSync(delFile), false);
    // 非 apps/ 文件未被触碰
    assert.equal(fs.existsSync(path.join(root, 'scripts', 'build-catalog.mjs')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('applyPrApps: 遇到符号链接条目时拒绝并抛错', () => {
  const root = mkTempRoot();
  try {
    const exec = (cmd, args) => {
      if (cmd === 'git' && args[0] === 'ls-tree') {
        return { status: 0, stdout: `120000 blob ${BLOB_SHA}\tapps/evil/link.json\n`, stderr: '' };
      }
      throw new Error('should not reach cat-file');
    };

    assert.throws(
      () =>
        applyPrApps(
          { repo: 'superMC5657/yezi-catalog', prNumber: '999', headSha: HEAD_SHA, rootDir: root },
          { exec, files: [{ filename: 'apps/evil/link.json', status: 'added' }] }
        ),
      /100644 blob/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('applyPrApps: 拒绝人工 PR 直接修改或重命名 catalog.json', () => {
  const root = mkTempRoot();
  try {
    for (const fileEntry of [
      { filename: 'catalog.json', status: 'modified' },
      { filename: 'catalog.json', status: 'added' },
      { filename: 'apps/a/b.json', previous_filename: 'catalog.json', status: 'renamed' },
    ]) {
      assert.throws(
        () =>
          applyPrApps(
            { repo: 'superMC5657/yezi-catalog', prNumber: '1000', headSha: HEAD_SHA, rootDir: root },
            { exec: () => { throw new Error('should not exec'); }, files: [fileEntry] }
          ),
        /不允许在人工 PR 中直接修改 catalog\.json/
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
