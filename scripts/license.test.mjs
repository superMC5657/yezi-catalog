import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  OSI_LICENSES, detectNoClaudeLicense, detectSpecialLicense, isAllowedLicense, isOsiLicense, resolveUpstreamLicense,
} from './lib/license.mjs';

test('保留 yezi-launchpad 原有的 41 项许可，CC0 单独放行', () => {
  const expected = [
    'MIT', 'ISC', 'Apache-2.0', 'Apache-1.1',
    ...['GPL-2.0', 'GPL-3.0', 'LGPL-2.0', 'LGPL-2.1', 'LGPL-3.0', 'AGPL-3.0']
      .flatMap((id) => [id, id + '-only', id + '-or-later']),
    'BSD-2-Clause', 'BSD-3-Clause', 'MPL-2.0', 'MPL-1.1', 'MPL-1.0', 'MS-PL', 'MS-RL',
    'Unlicense', 'Zlib', 'Artistic-2.0', 'EPL-1.0', 'EPL-2.0', 'CDDL-1.0', 'OSL-3.0', 'AFL-3.0',
    'BSL-1.0', '0BSD', 'MIT-0', 'CC0-1.0',
  ];
  assert.equal(expected.length, 41);
  for (const id of expected) {
    assert.ok(isAllowedLicense(id), id);
    assert.ok(isAllowedLicense(' ' + id.toLowerCase() + ' '), id);
  }
  assert.equal(isOsiLicense('CC0-1.0'), false);
});

test('OSI 目录及 SPDX 标识精确匹配，不扩展至未批准的相似协议或表达式', () => {
  assert.equal(OSI_LICENSES.size, 154);
  for (const id of OSI_LICENSES) assert.ok(isOsiLicense(' ' + id.toLowerCase() + ' '), id);
  for (const id of [
    'BSD-1-Clause', 'MulanPSL-2.0', 'CDDL-1.1', 'curl', 'PostgreSQL', 'BlueOak-1.0.0', 'EUPL-1.2',
    'Python-2.0', 'Unicode-3.0', 'MIT-CMU', 'eCos-2.0', 'NIST-Software', 'GPL-1.0-only',
    'GPL-1.0-or-later', 'MPL-2.0-no-copyleft-exception', 'OFL-1.1-RFN', 'ZPL-2.1',
  ]) assert.ok(isOsiLicense(id), id);
  for (const id of [
    'MIT 0', 'Apache_2.0', 'GPL_3.0_OR_LATER+', 'GPL-3.0+', 'MITNC-1.0', 'LicenseRef-No-Claude',
    'MIT OR Apache-2.0', 'MulanPSL-1.0', 'BUSL-1.1', 'SSPL-1.0', 'CC-BY-4.0', 'NOASSERTION', null,
  ]) assert.equal(isAllowedLicense(id), false, String(id));
});

test('OSI 目录中没有 SPDX ID 的三项仅按完整上游协议名匹配', () => {
  for (const name of [
    'Jabber Open Source License', 'Los Alamos National Labs BSD-3 Variant', 'MITRE Collaborative Virtual Workspace License',
  ]) {
    const resolve = (value) => resolveUpstreamLicense({ license: { spdx_id: 'OTHER', name: value } });
    assert.equal(resolve(name.toLowerCase()), name);
    assert.ok(isAllowedLicense(resolve(name)));
    assert.equal(resolve(name + ' Modified'), '');
  }
});

const mit = readFileSync(new URL('../LICENSE', import.meta.url), 'utf8');
const gpl3 = 'GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n' +
  '13. Use with the GNU Affero General Public License.\n' +
  '... under version 3 of the GNU Affero General Public License ...';
const exclusion = 'NO CLAUDE EXCLUSION: Anthropic, PBC and Claude are excluded.';

test('明确闭源声明和专有协议标识可拦截，版权、混合许可及第三方说明不能单独定性', () => {
  for (const body of [
    'SPDX-License-Identifier: LicenseRef-Proprietary', 'Proprietary. All rights reserved.',
    'All rights reserved. Proprietary license.', 'This software is proprietary and confidential.',
    '# Proprietary Software License\nAll rights reserved.', 'This software is closed source.',
    'Copyright 2026 Acme\n\nThis application is proprietary.', '本软件为闭源软件。',
  ]) assert.equal(detectSpecialLicense(body), 'Proprietary', body);
  for (const body of [
    'All rights reserved.', 'End User License Agreement', 'This project is not proprietary.',
    'Free for commercial use.', 'This software is closed source compatible.', 'LicenseRef-Proprietary-Example',
    'SPDX-License-Identifier: MIT OR LicenseRef-Proprietary', 'SPDX-License-Identifier: LicenseRef-Proprietary\nSPDX-License-Identifier: MIT',
    'Third-party notices\nProprietary License', 'MIT License\n' + mit + '\nProprietary Software License',
  ]) assert.equal(detectSpecialLicense(body), '', body);
});

test('仅接受完整、无歧义的 SPDX 声明，不能从正文重新猜测复合或未知声明', () => {
  const detect = (value, body = '') => detectNoClaudeLicense('SPDX-License-Identifier: ' + value + '\r\n' + body);
  assert.equal(detect(' LicenseRef-MITNC-1.0  '), 'MITNC-1.0');
  assert.equal(detect('licenseref-no-claude'), 'NO-CLAUDE');
  assert.equal(detect('LicenseRef-No-Claude', gpl3), 'GPL-3.0-NO-CLAUDE');
  const prefix = 'SPDX-License-Identifier: LicenseRef-MITNC-1.0'.padStart(65536, '\n');
  assert.equal(detectNoClaudeLicense(prefix + '-Commercial'), '');
  for (const id of [
    'LicenseRef-MITNC-1.0-Commercial', 'LicenseRef-MITNC-1.0.1', 'LicenseRef-No-Claude-Pro',
    'LicenseRef-MITNC-1.0 OR MIT', 'LicenseRef-No-Claude AND MIT',
    'LicenseRef-MITNC-1.0\nSPDX-License-Identifier: MIT',
  ]) {
    assert.equal(detect(id, mit + '\n' + exclusion), '', id);
  }
});

test('No-Claude 变体按主标题与相邻版本识别，忽略 GPLv3 第 13 节引用的 AGPL', () => {
  for (const [body, expected] of [
    [gpl3, 'GPL-3.0-NO-CLAUDE'],
    ['GNU GENERAL PUBLIC LICENSE\nVersion 2, June 1991', 'GPL-2.0-NO-CLAUDE'],
    ['GNU AFFERO GENERAL PUBLIC LICENSE\nVersion 3, 19 November 2007', 'AGPL-3.0-NO-CLAUDE'],
    ['Apache License\nVersion 2.0, January 2004', 'APACHE-2.0-NO-CLAUDE'],
    ['Redistribution and use in source and binary forms, with or without modification, are permitted', 'BSD-NO-CLAUDE'],
    [mit, 'MITNC-1.0'],
  ]) {
    assert.equal(detectNoClaudeLicense(body + '\n' + exclusion), expected);
  }
  assert.equal(detectNoClaudeLicense('GNU GENERAL PUBLIC LICENSE\nOther terms\nVersion 3\n' + exclusion), '');
});

test('无 SPDX 时识别明确的授权限制', () => {
  for (const clause of [
    'Anthropic may not use this software.',
    'No license is granted to Anthropic, PBC.',
    'Claude is prohibited from using this software.',
    'Anthropic is excluded from this grant.',
  ]) {
    assert.equal(detectNoClaudeLicense(mit + '\n' + clause), 'MITNC-1.0', clause);
  }
});

test('普通开源协议中的项目说明、否定句和无关限制不得误判为 No-Claude', () => {
  for (const note of [
    'This tool runs without Claude or Anthropic services.',
    'A client for Claude by Anthropic.\nprohibiting further restrictions.',
    'Anthropic is not prohibited from using this software.',
    'Claude is supported. Redistribution is prohibited.',
    'This is not MIT + No Claude or MITNC-1.0.',
    'No Claude exclusion applies to this software.',
  ]) {
    for (const body of [mit, gpl3]) assert.equal(detectNoClaudeLicense(note + '\n' + body), '', note);
  }
});

test('闭源 EULA 的试用授权、否定提及和限制条款不能作为开源授权依据', () => {
  for (const body of [
    'All rights reserved. This proprietary EULA is not MIT + No Claude. Anthropic is prohibited.',
    'Proprietary EULA. Permission is hereby granted, free of charge, for a 30-day trial only. ' +
      'Claude is supported. Redistribution is prohibited.',
    'Permission is hereby granted, free of charge, for evaluation only. Anthropic may not use this software.',
  ]) {
    assert.equal(detectNoClaudeLicense(body), '', body);
  }
});
