import { spawnSync } from 'node:child_process';

/** 同步执行外部命令（不经 shell）；不抛错，由调用方检查 status。 */
export function execCommand(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd,
    encoding: opts.encoding === undefined ? 'utf8' : opts.encoding,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? '',
    stderr: res.stderr || res.error?.message || '',
  };
}
