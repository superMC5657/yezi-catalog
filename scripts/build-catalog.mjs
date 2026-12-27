#!/usr/bin/env node

/**
 * build-catalog.mjs
 *
 * 聚合编译器：扫描 apps/<owner>/<repo>.json 所有独立应用清单，
 * 校验、按规范排序并输出统一的根目录 catalog.json。
 *
 * 用法:
 *   node scripts/build-catalog.mjs
 *   node scripts/build-catalog.mjs --check
 *   node scripts/build-catalog.mjs --out path/to/catalog.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compareCatalogItems,
  formatCatalogJson,
  isAppRelPath,
  isValidAppVersion,
  isValidCount,
  releaseRepo,
  reorderCatalogFields,
} from './lib/catalog-shared.mjs';
import { validateCatalog } from './validate-catalog.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const defaultAppsDir = path.join(rootDir, 'apps');
const defaultCatalogPath = path.join(rootDir, 'catalog.json');

export function parseArgs(argv) {
  const args = {
    appsDir: defaultAppsDir,
    catalogPath: defaultCatalogPath,
    check: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--apps') {
      const val = argv[++i];
      if (!val) throw new Error('--apps 缺少取值');
      args.appsDir = path.resolve(val);
    } else if (flag === '--out') {
      const val = argv[++i];
      if (!val) throw new Error('--out 缺少取值');
      args.catalogPath = path.resolve(val);
    } else if (flag === '--check') {
      args.check = true;
    } else if (flag === '--help' || flag === '-h') {
      console.log(
        [
          '用法: node scripts/build-catalog.mjs [选项]',
          '  --apps <dir>     apps 目录路径（默认: apps/）',
          '  --out <path>     catalog.json 输出路径（默认: catalog.json）',
          '  --check          仅检查输出与现有 catalog.json 是否一致（CI 校验用）',
        ].join('\n')
      );
      process.exit(0);
    }
  }
  return args;
}

/**
 * 递归收集指定目录下所有的 .json 文件
 */
export function collectAppFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const files = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectAppFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      files.push(fullPath);
    }
  }
  return files;
}

/**
 * 读取现有 catalog.json 中可保留的动态字段索引（id -> item）
 */
export function loadExistingCatalogMap(catalogPath) {
  if (!catalogPath || !fs.existsSync(catalogPath)) return new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    if (!Array.isArray(raw)) return new Map();
    const map = new Map();
    for (const item of raw) {
      if (item && typeof item.id === 'string') {
        map.set(item.id.toLowerCase(), item);
      }
    }
    return map;
  } catch {
    return new Map();
  }
}

/**
 * 读取并聚合所有独立应用清单；
 * 若提供 existingMap（来自现有 catalog.json），则增量保留其中的动态字段
 * （stars / forks / default_version / released_at），避免日常刷星必须同步改动 apps/。
 */
export function buildCatalogFromApps(appsDir = defaultAppsDir, existingMap = new Map()) {
  const appFiles = collectAppFiles(appsDir);
  const items = [];

  for (const filePath of appFiles) {
    const relPath = path.relative(appsDir, filePath).split(path.sep).join('/');
    if (!isAppRelPath(relPath)) {
      throw new Error(`apps/ 下仅允许小写 <owner>/<repo>.json，检测到非法路径: ${relPath}`);
    }

    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (err) {
      throw new Error(`解析应用文件失败 [${filePath}]: ${err.message}`);
    }

    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`应用文件内容必须是 JSON 对象 [${filePath}]`);
    }

    const id = String(raw.id || '').toLowerCase();
    const expectedRelPath = `${id}.json`;
    if (!id || relPath !== expectedRelPath) {
      throw new Error(`应用文件路径 [${relPath}] 与条目 id [${raw.id || '(空)'}] 不一致（应为 ${expectedRelPath}）`);
    }
    const prev = existingMap instanceof Map ? existingMap.get(id) : null;
    // apps/ 提供初始版本和计数，发布日期只由保鲜脚本写入。
    if ('released_at' in raw) {
      console.warn(`⚠️ [${id}] apps/${relPath} 包含 released_at 字段（已忽略，请勿在 apps/ 中填写）`);
    }
    const { released_at: _ignored, ...merged } = raw;
    const target = releaseRepo(raw, id);
    if (prev) {
      // 不用旧清单掩盖源文件缺失或非法的值，交给全量校验统一报错。
      for (const key of ['stars', 'forks']) {
        if (isValidCount(raw[key]) && isValidCount(prev[key])) merged[key] = prev[key];
      }
      const sameReleaseRepo = target === releaseRepo(prev, id);
      if (
        sameReleaseRepo &&
        isValidAppVersion(id, raw.default_version) &&
        isValidAppVersion(id, prev.default_version) &&
        !['latest', 'unknown'].includes(prev.default_version.toLowerCase())
      ) {
        merged.default_version = prev.default_version;
      }
      // released_at 是 default_version 的发布日期：版本与旧数据一致才沿用（含 tag 就叫 latest 的滚动发布）。
      if (sameReleaseRepo && prev.released_at && merged.default_version === prev.default_version) {
        merged.released_at = prev.released_at;
      }
    }

    items.push(reorderCatalogFields(merged));
  }

  return items.sort(compareCatalogItems);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  console.log(`🔨 正在扫描 ${path.relative(rootDir, args.appsDir)}/ 编译 catalog.json...`);

  const existingMap = loadExistingCatalogMap(args.catalogPath);
  const items = buildCatalogFromApps(args.appsDir, existingMap);
  console.log(`📦 已载入 ${items.length} 款独立应用。`);

  const { errors, warnings } = validateCatalog(items);
  if (warnings.length > 0) {
    for (const w of warnings) console.warn(`⚠️ [${w.id}] ${w.msg}`);
  }
  if (errors.length > 0) {
    for (const e of errors) console.error(`❌ [${e.id}] ${e.msg}`);
    throw new Error(`编译失败: 存在 ${errors.length} 项格式校验错误`);
  }

  const formatted = formatCatalogJson(items);

  if (args.check) {
    if (!fs.existsSync(args.catalogPath)) {
      console.error(`❌ 未找到待比对的 catalog.json: ${args.catalogPath}`);
      process.exit(1);
    }
    const current = fs.readFileSync(args.catalogPath, 'utf8');
    if (current !== formatted) {
      console.error(`❌ catalog.json 与 apps/ 编译产物不一致！请运行 node scripts/build-catalog.mjs 更新。`);
      process.exit(1);
    }
    console.log(`✅ check 通过：catalog.json 与 apps/ 完全同步。`);
    return;
  }

  fs.writeFileSync(args.catalogPath, formatted, 'utf8');
  console.log(`✅ 编译成功！已写入 ${path.relative(rootDir, args.catalogPath)}（共 ${items.length} 款应用）`);
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  try {
    main();
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exitCode = 1;
  }
}
