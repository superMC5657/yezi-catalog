/**
 * 开源协议白名单与 No-Claude 协议探测（与 YeZi `[license_gate]` 及 `yezi-launchpad` 同口径）。
 */

/** 41 项标准开源协议白名单（大写归一）。 */
export const OSI_LICENSES = new Set([
  'MIT', 'ISC', 'APACHE-2.0', 'APACHE-1.1',
  'GPL-2.0', 'GPL-2.0-ONLY', 'GPL-2.0-OR-LATER', 'GPL-3.0', 'GPL-3.0-ONLY', 'GPL-3.0-OR-LATER',
  'LGPL-2.0', 'LGPL-2.0-ONLY', 'LGPL-2.0-OR-LATER', 'LGPL-2.1', 'LGPL-2.1-ONLY', 'LGPL-2.1-OR-LATER',
  'LGPL-3.0', 'LGPL-3.0-ONLY', 'LGPL-3.0-OR-LATER',
  'AGPL-3.0', 'AGPL-3.0-ONLY', 'AGPL-3.0-OR-LATER',
  'BSD-2-CLAUSE', 'BSD-3-CLAUSE', 'MPL-2.0', 'MPL-1.1', 'MPL-1.0', 'MS-PL', 'MS-RL',
  'UNLICENSE', 'ZLIB', 'ARTISTIC-2.0', 'EPL-1.0', 'EPL-2.0', 'CDDL-1.0', 'OSL-3.0', 'AFL-3.0',
  'BSL-1.0', '0BSD', 'MIT-0', 'CC0-1.0',
]);

/** 需人工复核的 No-Claude 特殊协议规范标识（非 OSI 标准协议）。 */
export const NO_CLAUDE_LICENSES = new Set([
  'MITNC-1.0',
  'APACHE-2.0-NO-CLAUDE',
  'GPL-3.0-NO-CLAUDE',
  'GPL-2.0-NO-CLAUDE',
  'AGPL-3.0-NO-CLAUDE',
  'BSD-NO-CLAUDE',
  'NO-CLAUDE',
]);

export const PLACEHOLDER_LICENSES = new Set(['', 'NOASSERTION', 'OTHER', 'UNKNOWN']);

export function normalizeLicenseToken(raw) {
  let s = String(raw ?? '').trim().toUpperCase().replace(/[ _]/g, '-');
  if (s.endsWith('+')) {
    s = s.slice(0, -1);
    if (!s.endsWith('-OR-LATER')) s += '-OR-LATER';
  }
  if (s === 'LICENSEREF-MITNC-1.0' || s === 'MITNC') return 'MITNC-1.0';
  if (s === 'LICENSEREF-NO-CLAUDE') return 'NO-CLAUDE';
  return s;
}

export function isOsiLicense(spdx) {
  return typeof spdx === 'string' && OSI_LICENSES.has(normalizeLicenseToken(spdx));
}

export function isNoClaudeLicense(spdx) {
  return typeof spdx === 'string' && NO_CLAUDE_LICENSES.has(normalizeLicenseToken(spdx));
}

function detectNoClaudeBaseGrant(sample) {
  if (/gnu\s+affero\s+general\s+public\s+license/i.test(sample) && /version\s+3/i.test(sample)) {
    return 'AGPL-3.0-NO-CLAUDE';
  }
  if (/gnu\s+general\s+public\s+license/i.test(sample) && /version\s+3/i.test(sample)) {
    return 'GPL-3.0-NO-CLAUDE';
  }
  if (/gnu\s+general\s+public\s+license/i.test(sample) && /version\s+2/i.test(sample)) {
    return 'GPL-2.0-NO-CLAUDE';
  }
  if (/apache\s+license/i.test(sample) && /version\s+2\.0/i.test(sample)) {
    return 'APACHE-2.0-NO-CLAUDE';
  }
  if (/redistribution\s+and\s+use\s+in\s+source\s+and\s+binary\s+forms/i.test(sample)) {
    return 'BSD-NO-CLAUDE';
  }
  if (/permission\s+is\s+hereby\s+granted,\s*free\s+of\s+charge/i.test(sample)) {
    return 'MITNC-1.0';
  }
  return '';
}

/**
 * 从仓库原始 LICENSE 文本中识别 No-Claude 特殊协议（如 MITNC-1.0 及常见开源协议变体）。
 * 除明确的 `SPDX-License-Identifier` 声明行外，须同时具备可识别的开源授权正文与明确的 Anthropic/Claude 排除条款，
 * 避免闭源 EULA 或正文中自带 `prohibit` 的普通 GPL 项目被误判。
 */
export function detectNoClaudeLicense(text) {
  if (typeof text !== 'string' || !text.trim()) return '';
  const sample = text.slice(0, 65536);
  const grant = detectNoClaudeBaseGrant(sample);

  if (/^\s*spdx-license-identifier:\s*licenseref-mitnc-1\.0\b/im.test(sample)) {
    return 'MITNC-1.0';
  }
  if (/^\s*spdx-license-identifier:\s*licenseref-no-claude\b/im.test(sample)) {
    return grant || 'NO-CLAUDE';
  }

  if (!grant) return '';
  const hasAnthropic = /\banthropic\b/i.test(sample);
  const hasClaude = /\bclaude(?:bot|-web|-user|-searchbot|\s+code)?\b/i.test(sample);
  if (!hasAnthropic && !hasClaude) return '';

  const hasExplicitTag =
    /(?<!\bnot\s+)\bmit\s*\+\s*no[\s-]+claude\b/i.test(sample) ||
    /(?<!\bnot\s+)(?:licenseref-)?\bmitnc-1\.0\b/i.test(sample);
  const hasExclusion =
    hasExplicitTag ||
    /\bno[\s-]+claude\s+exclusion\b/i.test(sample) ||
    (hasAnthropic && /\bexcluded\s+part(?:y|ies)\b/i.test(sample)) ||
    (hasAnthropic && /(?<!\bnot\s+)\b(?:no[\s-]+claude|without[\s-]+claude)\b/i.test(sample)) ||
    /(?:no\s+license|not\s+granted|excluded|except|without|prohibited?\s+from)[\s\S]{0,120}\b(?:anthropic|claude)\b/i.test(sample) ||
    /\b(?:anthropic|claude)\b[\s\S]{0,120}(?:is\s+excluded|are\s+excluded|excluded\s+part(?:y|ies)|no\s+license|not\s+granted|not\s+permitted|prohibited)/i.test(sample);
  if (!hasExclusion) return '';

  return grant;
}
