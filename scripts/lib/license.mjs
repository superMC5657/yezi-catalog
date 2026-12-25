// OSI 官方目录 https://opensource.org/licenses 中有 SPDX ID 的 123 项。
// 使用本地快照，收录时不依赖外部协议服务。
export const OSI_LICENSES = new Set([
  '0BSD', 'AAL', 'AFL-3.0', 'AGPL-3.0', 'Apache-1.1', 'Apache-2.0', 'APL-1.0', 'APSL-2.0',
  'Artistic-1.0', 'Artistic-1.0-Perl', 'Artistic-2.0', 'BlueOak-1.0.0', 'BSD-1-Clause', 'BSD-2-Clause',
  'BSD-2-Clause-Patent', 'BSD-3-Clause', 'BSD-3-Clause-LBNL', 'BSD-3-Clause-Open-MPI', 'BSL-1.0',
  'CAL-1.0', 'CATOSL-1.1', 'CDDL-1.0', 'CDDL-1.1', 'CECILL-2.1', 'CERN-OHL-P-2.0', 'CERN-OHL-S-2.0',
  'CERN-OHL-W-2.0', 'CNRI-Python', 'CNRI-Python-GPL-Compatible', 'CPAL-1.0', 'CPL-1.0', 'CUA-OPL-1.0',
  'curl', 'ECL-1.0', 'ECL-2.0', 'eCos-2.0', 'EFL-1.0', 'EFL-2.0', 'Entessa', 'EPL-1.0', 'EPL-2.0',
  'EUDatagrid', 'EUPL-1.1', 'EUPL-1.2', 'Fair', 'Frameworx-1.0', 'GPL-1.0', 'GPL-2.0', 'GPL-3.0',
  'HPND', 'ICU', 'Intel', 'IPA', 'IPL-1.0', 'ISC', 'Jam', 'LGPL-2.0', 'LGPL-2.1', 'LGPL-3.0',
  'LiLiQ-P-1.1', 'LiLiQ-R-1.1', 'LiLiQ-Rplus-1.1', 'LPL-1.0', 'LPL-1.02', 'LPPL-1.3c', 'MirOS', 'MIT',
  'MIT-0', 'MIT-CMU', 'Motosoto', 'MPL-1.0', 'MPL-1.1', 'MPL-2.0', 'MS-PL', 'MS-RL', 'MulanPSL-2.0',
  'Multics', 'NASA-1.3', 'Naumen', 'NCSA', 'NGPL', 'NIST-Software', 'NOKIA', 'NPOSL-3.0', 'NTP',
  'OCLC-2.0', 'OFL-1.1', 'OGTSL', 'OLDAP-2.8', 'OLFL-1.3', 'OSC-1.0', 'OSET-PL-2.1', 'OSL-1.0',
  'OSL-2.1', 'OSL-3.0', 'PHP-3.0', 'PHP-3.01', 'PostgreSQL', 'Python-2.0', 'Python-2.0.1', 'QPL-1.0',
  'RPL-1.1', 'RPL-1.5', 'RPSL-1.0', 'RSCPL', 'SimPL-2.0', 'SISSL', 'Sleepycat', 'SPL-1.0', 'UCL-1.0',
  'Unicode-3.0', 'Unicode-DFS-2016', 'Unlicense', 'UPL-1.0', 'VSL-1.0', 'W3C-20150513', 'Watcom-1.0',
  'WordNet', 'wxWindows', 'Xnet', 'Zlib', 'ZPL-2.0', 'ZPL-2.1',

  // SPDX 3.29.0 https://spdx.org/licenses/licenses.json 中额外标记 isOsiApproved 的非弃用标识。
  'AFL-1.1', 'AFL-1.2', 'AFL-2.0', 'AFL-2.1', 'AGPL-3.0-only', 'AGPL-3.0-or-later',
  'ALGLIB-Documentation', 'APSL-1.0', 'APSL-1.1', 'APSL-1.2', 'Artistic-1.0-cl8', 'BSD-ask-to-endorse',
  'CAL-1.0-Combined-Work-Exception', 'GPL-2.0-only', 'GPL-2.0-or-later', 'GPL-3.0-only',
  'GPL-3.0-or-later', 'LGPL-2.0-only', 'LGPL-2.0-or-later', 'LGPL-2.1-only', 'LGPL-2.1-or-later',
  'LGPL-3.0-only', 'LGPL-3.0-or-later', 'MIT-Modern-Variant', 'MPL-2.0-no-copyleft-exception',
  'OFL-1.1-no-RFN', 'OFL-1.1-RFN', 'OSL-2.0', 'W3C',

  // OSI 列出 GPL-1.0，同时支持其现行 SPDX 写法。
  'GPL-1.0-only', 'GPL-1.0-or-later',
].map((id) => id.toUpperCase()));

// OSI 目录没有为这三项列出 SPDX ID，仅接受上游协议元数据中的完整名称。
const OSI_NAMES = [
  'Jabber Open Source License',
  'Los Alamos National Labs BSD-3 Variant',
  'MITRE Collaborative Virtual Workspace License',
];

function matchOsiName(name) {
  return OSI_NAMES.find((title) => title.toLowerCase() === name.trim().toLowerCase());
}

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
  const s = String(raw ?? '').trim().toUpperCase();
  if (s === 'LICENSEREF-MITNC-1.0' || s === 'MITNC') return 'MITNC-1.0';
  if (s === 'LICENSEREF-NO-CLAUDE') return 'NO-CLAUDE';
  return s;
}

export function isPlaceholderLicense(spdx) {
  return PLACEHOLDER_LICENSES.has(normalizeLicenseToken(spdx));
}

export function isOsiLicense(spdx) {
  return typeof spdx === 'string' && OSI_LICENSES.has(normalizeLicenseToken(spdx));
}

/** CC0 是清单原有的额外许可，单独保留。 */
export function isAllowedLicense(id) {
  return typeof id === 'string' &&
    (isOsiLicense(id) || normalizeLicenseToken(id) === 'CC0-1.0' || Boolean(matchOsiName(id)));
}

function isProprietaryId(id) {
  return /^(?:LicenseRef-)?(?:Proprietary|Closed[- ]Source)(?:[- ](?:Software[- ])?License)?$/i.test(id);
}

function spdxId(license) {
  return typeof license?.spdx_id === 'string' ? license.spdx_id.trim() : '';
}

export function shouldProbeLicense(license) {
  const id = spdxId(license);
  return Boolean(license) && (isPlaceholderLicense(id) || /^LicenseRef-/i.test(id));
}

/** 仅使用上游信息。投稿人手填的协议既不能放行，也不能触发闭源拦截。 */
export function resolveUpstreamLicense(repo, detected) {
  const { license } = repo;
  const id = spdxId(license);
  if (isNoClaudeLicense(detected)) return normalizeLicenseToken(detected);
  if (isNoClaudeLicense(id)) return normalizeLicenseToken(id);
  const name = typeof license?.name === 'string' ? license.name.trim() : '';
  const unknown = isPlaceholderLicense(id);
  const closedDescription = unknown && typeof repo.description === 'string' && declaresClosedSource(repo.description.trim());
  if (isProprietaryId(id) || detected === 'Proprietary' || (unknown && isProprietaryId(name)) || closedDescription) {
    throw new Error('上游明确声明为闭源或专有软件，不符合开源收录要求。请核对是否提交了正确的源码仓库。');
  }
  if (!unknown) return id;
  return matchOsiName(name) || '';
}

export function isNoClaudeLicense(spdx) {
  return typeof spdx === 'string' && NO_CLAUDE_LICENSES.has(normalizeLicenseToken(spdx));
}

// 只认标题紧邻的版本号。GPLv3 第 13 节也会引用 GNU Affero General Public License。
const baseTitles = [
  [/^[ \t]*GNU Affero General Public License\s+Version 3(?:\.0)?(?=[,\s]|$)/im, 'AGPL-3.0-NO-CLAUDE'],
  [/^[ \t]*GNU General Public License\s+Version 3(?:\.0)?(?=[,\s]|$)/im, 'GPL-3.0-NO-CLAUDE'],
  [/^[ \t]*GNU General Public License\s+Version 2(?:\.0)?(?=[,\s]|$)/im, 'GPL-2.0-NO-CLAUDE'],
  [/^[ \t]*Apache License\s+Version 2\.0(?=[,\s]|$)/im, 'APACHE-2.0-NO-CLAUDE'],
];

function detectNoClaudeBaseGrant(sample) {
  for (const [title, id] of baseTitles) {
    if (title.test(sample)) return id;
  }
  const prose = sample.replace(/\s+/g, ' ').toLowerCase();
  if (prose.includes('redistribution and use in source and binary forms, with or without modification, are permitted')) {
    return 'BSD-NO-CLAUDE';
  }
  // 免费试用授权也常用相同开头，另需 MITNC 标题或 MIT 正文中的授权范围。
  const mitncTitle = /^[ \t]*MIT[ \t]*\+[ \t]*NO[ -]CLAUDE License(?: \(MITNC-1\.0\))?[ \t]*$/im;
  if (prose.includes('permission is hereby granted, free of charge') &&
      (mitncTitle.test(sample) || prose.includes('to deal in the software without restriction'))) {
    return 'MITNC-1.0';
  }
  return '';
}

// 限定为排除条款标题或直接约束授权对象的句式，不能跨句拼接关键词。
const exclusions = [
  /^[ \t]*(?:\d+\.[ \t]*)?NO[ -]CLAUDE EXCLUSION(?: AND RESERVATION OF RIGHTS)?(?:[.:]| for Anthropic\b|[ \t]*$)/im,
  /\b(?:Anthropic|Claude)\s+(?:may|shall|must)\s+not\s+(?:use|copy|modify|distribute)\s+(?:this|the)\s+software\b/i,
  /\b(?:Anthropic|Claude)\s+is\s+(?:prohibited\s+from\s+using|not\s+permitted\s+to\s+use)\s+(?:this|the)\s+software\b/i,
  /\b(?:Anthropic|Claude)\s+is\s+excluded\s+from\s+(?:this|the)\s+(?:grant|license)\b/i,
  /\b(?:no\s+license\s+is\s+granted|(?:this|the)\s+license\s+is\s+not\s+granted)\s+to\s+(?:Anthropic|Claude)\b/i,
];

function declaresClosedSource(text) {
  return /^(?:this|the) (?:software|application|program|project|app) is (?:proprietary(?: and confidential)?|closed[- ]source)(?: software)?(?:[.!\r\n]|$)/i.test(text) ||
    /^本(?:软件|应用|程序|项目)(?:为|是|属于)闭源(?:软件|应用|程序|项目)?(?:[。！\r\n]|$)/.test(text);
}

// 只接受明确针对本软件的声明或协议标题。单独的版权声明、EULA、商用字样均不足以拒收。
function hasProprietaryNotice(sample) {
  const opening = sample.replace(/^(?:copyright\b|©)[^\r\n]*[\r\n]+/i, '').trimStart()
    .replace(/^all rights reserved\.\s*/i, '').replace(/^#+[ \t]*/, '');
  return declaresClosedSource(opening) ||
    /^(?:proprietary(?: software)?(?: license| EULA)?|closed[- ]source(?: software)?(?: license)?)(?:[.:]|[ \t]*(?:[\r\n]|$))/i.test(opening) ||
    /^(?:专有软件许可协议|闭源软件许可协议)(?:[：。\r\n]|$)/.test(opening);
}

/** 只探测需要特别处理的上游协议，未知或混合授权仍交给人工复核。 */
export function detectSpecialLicense(text) {
  if (typeof text !== 'string') return '';
  const sample = text.slice(0, 65536).trimStart();
  // 在原文中读取整行，避免截断点恰好落在自定义后缀或 OR 之前。
  const spdx = /^[\uFEFF \t]*SPDX-License-Identifier:(.*)$/gim;
  const declaration = spdx.exec(text);
  if (declaration) {
    // 不能把多重声明、复合表达式或带其他后缀的 LicenseRef 截成单一协议。
    if (spdx.test(text)) return '';
    const id = normalizeLicenseToken(declaration[1]);
    if (isProprietaryId(id)) return 'Proprietary';
    if (!NO_CLAUDE_LICENSES.has(id)) return '';
    return id === 'NO-CLAUDE' ? detectNoClaudeBaseGrant(sample) || id : id;
  }

  const grant = detectNoClaudeBaseGrant(sample);
  if (grant && exclusions.some((pattern) => pattern.test(sample))) return grant;
  if (!grant && hasProprietaryNotice(sample)) return 'Proprietary';
  return '';
}

export function detectNoClaudeLicense(text) {
  const id = detectSpecialLicense(text);
  return isNoClaudeLicense(id) ? id : '';
}
