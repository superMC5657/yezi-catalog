import fs from 'node:fs';

/** 写入 step 输出；本地运行（没有 GITHUB_OUTPUT）时跳过。值中的换行压成空格，避免注入额外输出。 */
export function setOutputs(values, file = process.env.GITHUB_OUTPUT) {
  if (!file) return;
  const lines = Object.entries(values).map(([key, value]) => `${key}=${String(value ?? '').replace(/[\r\n]+/g, ' ')}`);
  fs.appendFileSync(file, `${lines.join('\n')}\n`, 'utf8');
}

/** 输出 workflow 注解；level ∈ notice | warning | error。 */
export function annotate(level, message) {
  const text = String(message).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.log(`::${level}::${text}`);
}
