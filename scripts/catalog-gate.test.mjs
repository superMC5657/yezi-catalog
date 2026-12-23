import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const workflow = fs.readFileSync(new URL('../.github/workflows/catalog-gate.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const bash = process.platform === 'win32'
  ? path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git', 'bin', 'bash.exe')
  : 'bash';
const skip = process.platform === 'win32' && !fs.existsSync(bash);

// 只运行指定步骤的 Bash 片段。用函数替代 git、gh 和 node，不连接远端。
function runStep(name, env) {
  const step = workflow.split('      - name: ').find((s) => s.startsWith(name + '\n'));
  assert.ok(step, name);
  const script = step.split('        run: |\n')[1].replace(/^          /gm, '');
  const stubs = `
    git() { if [ "$1" = rev-parse ]; then echo "$FETCHED"; fi; }
    node() { if [ "$1" = scripts/build-catalog.mjs ]; then return "$CODE"; fi; }
    gh() { if [ "$2" = "-X" ]; then echo "$*"; else echo "$STALE"; fi; }
  `;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-gate-'));
  try {
    const result = spawnSync(bash, ['-e', '-c', stubs + script], {
      cwd, encoding: 'utf8',
      env: {
        ...process.env, REPO: 'o/r', PR_NUMBER: '12', HEAD_SHA: 'current', FETCHED: 'current',
        GITHUB_OUTPUT: 'output', RUN_URL: 'test', ISSUE_BRANCH: '', STALE: 'false', ...env,
      },
    });
    const file = path.join(cwd, 'output');
    return { ...result, outputs: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '' };
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

test('Fork PR 在 bash -e 下保留编译失败码，修正后恢复成功，旧 SHA 不上报', { skip }, () => {
  for (const code of ['1', '0']) {
    const validation = runStep('Validate PR catalog with base scripts', { CODE: code });
    assert.equal(validation.status, 0, validation.stderr);
    assert.equal(validation.outputs.trim(), 'code=' + code);
    const state = code === '0' ? 'success' : 'failure';
    const report = runStep(`Post ${state} status`, {});
    assert.equal(report.status, Number(code), report.stderr);
    assert.match(report.stdout, /statuses\/current/);
    assert.match(report.stdout, /context=catalog-ingest/);
    assert.ok(report.stdout.includes('state=' + state));
  }
  const moved = runStep('Validate PR catalog with base scripts', { FETCHED: 'next' });
  assert.match(moved.outputs, /stale=true/);
});

test('重跑门禁不能恢复过期投稿的绿标，人工新提交和 Fork PR 可正常上报', { skip }, () => {
  for (const [ISSUE_BRANCH, STALE, allowed] of [['true', 'true', false], ['true', 'false', true], ['', 'true', true]]) {
    const result = runStep('Post success status', { ISSUE_BRANCH, STALE });
    assert.equal(result.status, allowed ? 0 : 1, result.stderr);
    assert.equal(result.stdout.includes('state=success'), allowed);
  }
});
