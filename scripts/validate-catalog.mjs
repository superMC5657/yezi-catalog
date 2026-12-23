#!/usr/bin/env node

/**
 * validate-catalog.mjs
 *
 * 校验 catalog.json 数据规范与完整性：
 * 用于 PR 自动化检查，确保社区贡献的应用元数据符合 YeZi 规范。
 * 规则同时供 ingest-issue.mjs 在写入前复用（唯一真源）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CATEGORIES,
  FIELD_ORDER,
  MAX_ALIASES,
  MAX_DESCRIPTION,
  OPTIONAL_FIELDS,
  VALID_CATEGORIES,
  VALID_PLATFORMS,
  isNonEmptyString,
  isValidAppVersion,
  isValidCount,
  isValidHttpUrl,
} from './lib/catalog-shared.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
// 默认校验仓库根 catalog.json；可通过 CATALOG_PATH 覆盖待校验路径。
const catalogPath = process.env.CATALOG_PATH
  ? path.resolve(process.env.CATALOG_PATH)
  : path.join(rootDir, 'catalog.json');

const KNOWN_FIELDS = new Set(FIELD_ORDER);
const REQUIRED_FIELDS = FIELD_ORDER.filter((field) => !OPTIONAL_FIELDS.has(field));
const STRING_FIELDS = new Set([
  'id', 'name', 'owner', 'repo', 'icon', 'icon_bg', 'category', 'category_name',
  'default_version', 'license', 'homepage',
]);
const CATEGORY_NAME_BY_KEY = new Map(CATEGORIES.map((c) => [c.key, c.name]));

/**
 * 校验整份 catalog（纯函数）。
 * 返回 { errors, warnings }，元素形如 { id, msg }，按条目顺序排列。
 */
export function validateCatalog(catalog) {
  const errors = [];
  const warnings = [];

  if (!Array.isArray(catalog)) {
    errors.push({ id: 'catalog', msg: 'catalog.json 根节点必须是一个 Array' });
    return { errors, warnings };
  }

  const seenIds = new Set();

  const reportError = (item, msg) =>
    errors.push({ id: item?.id || item?.name || '未知项', msg });

  for (let i = 0; i < catalog.length; i++) {
    const item = catalog[i];

    if (!item || typeof item !== 'object') {
      reportError(item, `第 ${i + 1} 项不是合法的 JSON 对象`);
      continue;
    }

    for (const field of REQUIRED_FIELDS) {
      if (item[field] === undefined || item[field] === null || item[field] === '') {
        reportError(item, `缺少必填字段 '${field}'`);
      } else if (STRING_FIELDS.has(field) && !isNonEmptyString(item[field])) {
        reportError(item, `'${field}' 必须是非空字符串`);
      }
    }

    // JSON 对象键顺序在解析后保持写入顺序，校验其是否符合 FIELD_ORDER。
    const keys = Object.keys(item);
    const actualOrder = keys.filter((k) => KNOWN_FIELDS.has(k));
    const expectedOrder = FIELD_ORDER.filter((k) => actualOrder.includes(k));
    if (actualOrder.join(',') !== expectedOrder.join(',')) {
      const pos = actualOrder.findIndex((k, n) => k !== expectedOrder[n]);
      reportError(item, `字段顺序不符：第 ${pos + 1} 个字段应为 '${expectedOrder[pos]}'，实际为 '${actualOrder[pos]}'`);
    }
    const unknownFields = keys.filter((k) => !KNOWN_FIELDS.has(k));
    if (unknownFields.length > 0) {
      warnings.push({ id: item.id, msg: `包含未登记字段: ${unknownFields.join(', ')}（如为客户端扩展字段，请同步 FIELD_ORDER）` });
    }

    // 缺失已由 REQUIRED_FIELDS 覆盖，此处仅校验类型、非空白与长度。
    for (const field of ['description', 'description_en']) {
      const value = item[field];
      if (value !== undefined && value !== null && value !== '' && (typeof value !== 'string' || !value.trim())) {
        reportError(item, `'${field}' 必须是非空字符串`);
      } else if (typeof value === 'string' && value.length > MAX_DESCRIPTION) {
        reportError(item, `'${field}' 超过 ${MAX_DESCRIPTION} 字符（${value.length}）`);
      }
    }

    // 语种检查：description 须为中文简介、description_en 须为英文简介，
    // 防止中英文互换（herdr 曾将两者写反）或 description_en 误填中文原文；
    // 专名带少量汉字（如 Rime 的【鼠鬚管】）按比例放行。
    const countCjk = (s) => (String(s).match(/[\u3400-\u9fff]/g) || []).length;
    const countLatin = (s) => (String(s).match(/[A-Za-z]/g) || []).length;
    for (const field of ['description', 'description_en']) {
      const value = item[field];
      if (typeof value === 'string' && value !== value.trim()) {
        warnings.push({ id: item.id, msg: `'${field}' 首尾存在空白字符，建议去除` });
      }
    }
    if (typeof item.description === 'string' && item.description.trim() && countCjk(item.description) === 0) {
      reportError(item, `'description' 应为中文简介，未检测到汉字（疑似与 'description_en' 写反）`);
    }
    if (typeof item.description_en === 'string' && item.description_en.trim()) {
      const enCjk = countCjk(item.description_en);
      const enLatin = countLatin(item.description_en);
      if (enCjk > 0 && enCjk / Math.max(1, enCjk + enLatin) > 0.5) {
        reportError(item, `'description_en' 应为英文简介，检测到大量汉字（疑似与 'description' 写反或误填中文）`);
      }
    }
    if (
      typeof item.description === 'string' &&
      typeof item.description_en === 'string' &&
      item.description.trim() &&
      item.description.trim() === item.description_en.trim()
    ) {
      reportError(item, `'description' 与 'description_en' 内容相同，英文简介缺失`);
    }

    for (const field of ['added_at', 'released_at']) {
      const value = item[field];
      if (value === undefined || (field === 'added_at' && (value === null || value === ''))) continue;
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        reportError(item, `'${field}' 格式不合法 (应为 YYYY-MM-DD，如 2026-10-16)`);
      } else {
        const [y, m, d] = value.split('-').map(Number);
        const dt = new Date(Date.UTC(y, m - 1, d));
        if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
          reportError(item, `'${field}' '${value}' 不是合法的日历日期`);
        }
      }
    }

    if (item.aliases !== undefined && item.aliases !== null) {
      if (!Array.isArray(item.aliases)) {
        reportError(item, `'aliases' 必须是一个数组`);
      } else {
        if (item.aliases.length > MAX_ALIASES) {
          reportError(item, `'aliases' 超过 ${MAX_ALIASES} 个（${item.aliases.length}）`);
        }
        const seenAliases = new Set([String(item.id ?? '').toLowerCase()]);
        for (const alias of item.aliases) {
          if (typeof alias !== 'string' || !alias.trim()) {
            reportError(item, `'aliases' 包含无效别名 (必须是非空字符串)`);
            continue;
          }
          const key = alias.trim().toLowerCase();
          if (seenAliases.has(key)) {
            reportError(item, `'aliases' 与应用 ID 或其他别名重复：${alias}`);
          }
          seenAliases.add(key);
        }
      }
    }

    if (isNonEmptyString(item.id)) {
      if (isNonEmptyString(item.default_version) && !isValidAppVersion(item.id, item.default_version)) {
        reportError(item, `'default_version' 不符合该应用的 Release tag 规则（${item.default_version}）`);
      }
      if (seenIds.has(item.id.toLowerCase())) {
        reportError(item, `应用 ID '${item.id}' 重复出现`);
      }
      seenIds.add(item.id.toLowerCase());
      if (!/^[a-z0-9-]+\/[a-z0-9._-]+$/.test(item.id)) {
        reportError(item, `ID '${item.id}' 格式不合法 (必须为小写 owner/repo)`);
      }
      if (isNonEmptyString(item.owner) && isNonEmptyString(item.repo)) {
        const canonical = `${item.owner}/${item.repo}`.toLowerCase();
        if (item.id !== canonical) {
          reportError(item, `ID '${item.id}' 与 owner/repo 不一致 (应为 '${canonical}')`);
        }
      }
    }

    if (isNonEmptyString(item.category)) {
      if (!VALID_CATEGORIES.has(item.category)) {
        reportError(item, `分类 '${item.category}' 不属于标准分类集合 (${Array.from(VALID_CATEGORIES).join(', ')})`);
      } else if (item.category_name !== undefined && item.category_name !== CATEGORY_NAME_BY_KEY.get(item.category)) {
        reportError(item, `'category_name' 应为 '${CATEGORY_NAME_BY_KEY.get(item.category)}'，实际为 '${item.category_name}'`);
      }
    }

    if (item.stars !== undefined && !isValidCount(item.stars)) {
      reportError(item, `'stars' 必须是非负整数`);
    }
    if (item.forks !== undefined && !isValidCount(item.forks)) {
      reportError(item, `'forks' 必须是非负整数`);
    }
    if (item.is_verified !== undefined && item.is_verified !== true) {
      reportError(item, `'is_verified' 必须为 true`);
    }
    for (const optArrayField of ['install_dirs', 'search_subdirs', 'publishers']) {
      if (item[optArrayField] === undefined) continue;
      if (
        !Array.isArray(item[optArrayField]) ||
        item[optArrayField].some((v) => typeof v !== 'string' || !v.trim())
      ) {
        reportError(item, `'${optArrayField}' 必须是非空字符串数组`);
      }
    }

    const platformSet = new Set();
    if (Array.isArray(item.platforms)) {
      if (item.platforms.length === 0) {
        reportError(item, `'platforms' 列表不能为空`);
      }
      for (const p of item.platforms) {
        if (!VALID_PLATFORMS.has(p)) {
          reportError(item, `'platforms' 包含无效平台 '${p}' (仅支持: ${Array.from(VALID_PLATFORMS).join(', ')})`);
        } else if (platformSet.has(p)) {
          reportError(item, `'platforms' 包含重复平台 '${p}'`);
        } else {
          platformSet.add(p);
        }
      }
    } else {
      reportError(item, `'platforms' 必须是一个数组`);
    }

    if (item.identifiers && typeof item.identifiers === 'object' && !Array.isArray(item.identifiers)) {
      for (const [platform, ids] of Object.entries(item.identifiers)) {
        if (!VALID_PLATFORMS.has(platform)) {
          reportError(item, `'identifiers' 包含无效平台键 '${platform}'`);
          continue;
        }
        if (!Array.isArray(ids)) {
          reportError(item, `'identifiers.${platform}' 必须是一个数组`);
          continue;
        }
        if (ids.length > 0 && platformSet.size > 0 && !platformSet.has(platform)) {
          reportError(item, `'identifiers.${platform}' 非空，但 '${platform}' 未列在 'platforms' 中`);
        }
        const seenExact = new Set();
        for (const exe of ids) {
          if (typeof exe !== 'string' || !exe.trim() || exe !== exe.trim()) {
            reportError(item, `'identifiers.${platform}' 包含无效标识符（必须为无首尾空白的非空字符串）`);
            continue;
          }
          if (seenExact.has(exe)) {
            reportError(item, `'identifiers.${platform}' 包含重复标识符 '${exe}'`);
          }
          seenExact.add(exe);
        }
      }
    } else {
      reportError(item, `'identifiers' 必须是一个平台对象映射`);
    }

    if (isNonEmptyString(item.icon) && !(isValidHttpUrl(item.icon) && item.icon.startsWith('https://'))) {
      reportError(item, `'icon' 必须是合法的 https:// URL（且不得含未编码空白）`);
    }
    if (isNonEmptyString(item.homepage) && !isValidHttpUrl(item.homepage)) {
      reportError(item, `'homepage' 必须是合法的 http:// 或 https:// URL（且不得含未编码空白）`);
    }
  }

  return { errors, warnings };
}

function main() {
  if (!fs.existsSync(catalogPath)) {
    console.error(`❌ 错误: 未找到 ${catalogPath}`);
    process.exit(1);
  }

  let catalog;
  try {
    catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  } catch (err) {
    console.error(`❌ JSON 语法错误:`, err.message);
    process.exit(1);
  }

  if (!Array.isArray(catalog)) {
    console.error(`❌ 数据格式错误: catalog.json 根节点必须是一个 Array`);
    process.exit(1);
  }

  console.log(`🔍 开始校验 catalog.json，共包含 ${catalog.length} 款应用...`);

  const { errors, warnings } = validateCatalog(catalog);

  for (const w of warnings) {
    console.warn(`  ⚠️ [${w.id}]: ${w.msg}`);
  }
  for (const e of errors) {
    console.error(`  ❌ [${e.id}]: ${e.msg}`);
  }

  console.log(`\n──────────────────────────────────────`);
  if (errors.length > 0) {
    console.error(`❌ 校验失败: 共发现 ${errors.length} 处错误，请修正后再次提交。`);
    process.exit(1);
  } else {
    console.log(`✅ 校验通过！全量 ${catalog.length} 款应用格式与标识符均符合规范。`);
    process.exit(0);
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  main();
}
