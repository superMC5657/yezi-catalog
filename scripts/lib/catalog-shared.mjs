/**
 * catalog-shared.mjs
 *
 * YeZi 目录脚本共享库：
 * 供 ingest / build / refresh / validate / apply-pr-apps 复用，
 * 包含分类与字段定义、图标探测评分器、平台标识符推断与 JSON 排版格式化。
 */

import path from 'node:path';
import { MAX_IMAGE_BYTES, MIN_IMAGE_BYTES, encodeRepoPath, inspectImage } from './icon-check.mjs';

export const CATEGORIES = [
  { key: 'system', name: '系统实用', desc: '系统增强、文件管理、快捷启动、压缩工具' },
  { key: 'network', name: '网络工具', desc: '远程桌面、局域网互传、网络工具、下载器' },
  { key: 'media', name: '影音播放', desc: '影音播放、录屏推流、媒体转码、音乐播放' },
  { key: 'security', name: '安全加密', desc: '密码管理、加密工具、安全审计、双重验证' },
  { key: 'dev', name: '开发编程', desc: '代码编辑、终端模拟器、API调试、Git工具' },
  { key: 'graphics', name: '图形创作', desc: '图片查看、截图标注、3D建模、矢量设计' },
  { key: 'office', name: '办公协同', desc: '笔记文档、思维导图、个人生产力、PDF工具' },
  { key: 'reading', name: '阅读学习', desc: '电子书管理、RSS阅读器、文献管理' },
  { key: 'ops', name: '运维部署', desc: '容器管理、运维面板、网络监控、数据库管理' },
  { key: 'games', name: '休闲游戏', desc: '开源游戏引擎、游戏模拟器、游戏启动器' },
];

export const CATEGORY_GRADIENTS = {
  system: 'linear-gradient(135deg, #475569, #334155)',
  network: 'linear-gradient(135deg, #0284c7, #0369a1)',
  media: 'linear-gradient(135deg, #ec4899, #be185d)',
  security: 'linear-gradient(135deg, #059669, #047857)',
  dev: 'linear-gradient(135deg, #2563eb, #1d4ed8)',
  graphics: 'linear-gradient(135deg, #8b5cf6, #6d28d9)',
  office: 'linear-gradient(135deg, #d97706, #b45309)',
  reading: 'linear-gradient(135deg, #0d9488, #0f766e)',
  ops: 'linear-gradient(135deg, #4f46e5, #3730a3)',
  games: 'linear-gradient(135deg, #e11d48, #be123c)',
};

/** 平台全集，兼作 identifiers 的键顺序。 */
export const PLATFORM_ORDER = ['windows', 'linux', 'macos', 'android', 'ios'];
export const VALID_PLATFORMS = new Set(PLATFORM_ORDER);
export const VALID_CATEGORIES = new Set(CATEGORIES.map((c) => c.key));

export const MAX_DESCRIPTION = 500;
export const MAX_ALIASES = 20;

export const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;
export const isValidCount = (value) => Number.isInteger(value) && value >= 0;

// catalog.json 磁盘字段顺序（与 Rust CatalogItem 的序列化顺序对齐）。
export const FIELD_ORDER = [
  'id', 'name', 'owner', 'repo', 'icon', 'icon_bg',
  'description', 'description_en', 'category', 'category_name',
  'aliases', 'default_version', 'released_at', 'added_at', 'license',
  'stars', 'forks', 'is_verified', 'homepage',
  'install_dirs', 'search_subdirs', 'publishers',
  'platforms', 'identifiers',
];

/** 可省略的字段，其余字段均为必填。 */
export const OPTIONAL_FIELDS = new Set(['released_at', 'install_dirs', 'search_subdirs', 'publishers']);

/** 清单排序：added_at 升序，同日按 id 字典序。 */
export function compareCatalogItems(a, b) {
  return (a.added_at || '').localeCompare(b.added_at || '') || (a.id || '').localeCompare(b.id || '');
}

/** 是否为 apps/ 内合法的相对路径：小写 <owner>/<repo>.json。 */
export function isAppRelPath(relPath) {
  return /^[a-z0-9-]+\/[a-z0-9._-]+\.json$/.test(relPath);
}

/** http(s) 协议头须为小写，且不得含未编码空白。 */
export function isValidHttpUrl(value) {
  return typeof value === 'string' && /^https?:\/\/\S+$/.test(value) && URL.canParse(value);
}

/**
 * 按 catalog.json 固定字段顺序重排对象键，避免对象展开或补全字段后破坏既定键序。
 */
export function reorderCatalogFields(item) {
  const ordered = {};
  for (const key of FIELD_ORDER) {
    if (Object.prototype.hasOwnProperty.call(item, key)) ordered[key] = item[key];
  }
  for (const key of Object.keys(item)) {
    if (!Object.prototype.hasOwnProperty.call(ordered, key)) ordered[key] = item[key];
  }
  return ordered;
}

/**
 * 一个仓库发布多个产品时，GitHub 的 latest release 可能属于别的产品；
 * 这里按 id 登记收录应用自身的 tag 规则，保鲜与收录时只取匹配的最新正式 Release。
 */
export const RELEASE_TAG_PATTERNS = {
  'bitwarden/clients': /^desktop-v\d/, // 排除 cli-v*、browser-v*、web-v*
  'ente/ente': /^auth-v\d/, // 仓库内只有 Auth 提供桌面安装包，Photos 仅有 APK
  'kong/insomnia': /^core@\d/, // 排除 inso@* 等 CLI/子包发布
  'mullvad/mullvadvpn-app': /^\d{4}\.\d+$/, // 排除 android/*、desktop/*
  'qwenlm/qwen-code': /^v\d/, // 排除 sdk-typescript-*、desktop-*
  'ranchero-software/netnewswire': /^mac-/, // 排除 iOS-*
  'rssnext/folo': /^desktop\/v\d/, // 排除 mobile/v*
};

/** 注册了多产品规则的仓库必须指定对应产品的 tag，不能使用仓库级 latest。 */
export function isValidAppVersion(id, version) {
  const pattern = Object.hasOwn(RELEASE_TAG_PATTERNS, id) && RELEASE_TAG_PATTERNS[id];
  return isNonEmptyString(version) && (!pattern || pattern.test(version));
}

/**
 * 从 { tagName, publishedAt, isDraft, isPrerelease } 列表中选出匹配 tag 规则、发布时间最新的正式版；
 * 没有匹配时返回 undefined。
 */
export function pickLatestMatching(releases, pattern) {
  const time = (release) => Date.parse(release.publishedAt) || 0;
  return releases
    .filter((r) => r && !r.isDraft && !r.isPrerelease && typeof r.tagName === 'string' && pattern.test(r.tagName))
    .reduce((best, cur) => (best && time(best) >= time(cur) ? best : cur), undefined);
}

/**
 * 根据仓库简介与 topics 自动推断最贴切的软件分类。
 */
export function guessCategory(desc, topics) {
  const text = `${desc || ''} ${(topics || []).join(' ')}`.toLowerCase();
  if (text.includes('remote') || text.includes('desktop') || text.includes('cleaner') || text.includes('launcher') || text.includes('file manager')) return 'system';
  if (text.includes('network') || text.includes('transfer') || text.includes('download') || text.includes('torrent') || text.includes('proxy') || text.includes('vpn')) return 'network';
  if (text.includes('player') || text.includes('video') || text.includes('audio') || text.includes('music') || text.includes('stream') || text.includes('record')) return 'media';
  if (text.includes('password') || text.includes('security') || text.includes('crypto') || text.includes('2fa') || text.includes('otp') || text.includes('authenticator')) return 'security';
  if (text.includes('editor') || text.includes('terminal') || text.includes('git') || text.includes('code') || text.includes('developer') || text.includes('api')) return 'dev';
  if (text.includes('image') || text.includes('paint') || text.includes('photo') || text.includes('screenshot') || text.includes('3d') || text.includes('svg')) return 'graphics';
  if (text.includes('note') || text.includes('markdown') || text.includes('pdf') || text.includes('office') || text.includes('todo') || text.includes('calendar')) return 'office';
  if (text.includes('book') || text.includes('reader') || text.includes('rss') || text.includes('epub') || text.includes('feed')) return 'reading';
  if (text.includes('docker') || text.includes('kubernetes') || text.includes('monitor') || text.includes('database') || text.includes('server')) return 'ops';
  if (text.includes('game') || text.includes('emulator') || text.includes('arcade')) return 'games';
  return 'dev';
}

/**
 * 获取显式配置的 GitHub Token（仅读取 GITHUB_TOKEN 或 GH_TOKEN 环境变量）
 */
export function resolveGitHubToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN.trim();
  return null;
}

/**
 * 路径打分器：对单个仓库文件路径评分，优先选择应用官方高清图标/矢量Logo
 */
export function scoreIconCandidate(filePath, size, repoName) {
  const lower = filePath.toLowerCase();
  const ext = path.extname(lower);
  if (ext !== '.png' && ext !== '.svg' && ext !== '.ico') return -100;

  if (
    lower.includes('node_modules/') ||
    lower.includes('vendor/') ||
    lower.includes('tests/') ||
    lower.includes('test/') ||
    lower.includes('.github/') ||
    lower.includes('dist/') ||
    lower.includes('target/') ||
    lower.includes('ui-lightness') ||
    lower.includes('jquery')
  ) {
    return -100;
  }

  if (
    lower.includes('screenshot') ||
    lower.includes('preview') ||
    lower.includes('banner') ||
    lower.includes('badge') ||
    lower.includes('demo') ||
    lower.includes('diagram') ||
    lower.includes('architecture') ||
    lower.includes('cover')
  ) {
    return -50;
  }

  if (lower.includes('aprilfools') || lower.includes('xmas') || lower.includes('christmas')) {
    return -30;
  }

  if (size && (size < MIN_IMAGE_BYTES || size > MAX_IMAGE_BYTES)) {
    return -100;
  }

  let score = 0;
  const filename = path.basename(lower);
  const cleanRepo = (repoName || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  if (['icon.png', 'app-icon.png', 'app_icon.png', 'logo.png', 'applogo.png'].includes(filename)) {
    score += 100;
  } else if (['icon.svg', 'logo.svg', 'app-icon.svg', 'app_icon.svg'].includes(filename)) {
    score += 95;
  } else if (cleanRepo && (filename === `${cleanRepo}.png` || filename === `${cleanRepo}.svg`)) {
    score += 90;
  } else if (['icon.ico', 'app.ico', 'logo.ico', '7ziplogo.ico'].includes(filename)) {
    score += 70;
  } else if (filename.includes('icon') || filename.includes('logo')) {
    score += 50;
  }

  if (lower.includes('512') || lower.includes('large') || lower.includes('hi-res') || lower.includes('hires') || lower.includes('1024')) {
    score += 40;
  } else if (lower.includes('256')) {
    score += 30;
  } else if (lower.includes('128')) {
    score += 20;
  } else if (lower.includes('64')) {
    score += 10;
  } else if (lower.includes('32')) {
    score += 5;
  } else if (lower.includes('16')) {
    score -= 20;
  }

  if (lower.startsWith('res/') || lower.startsWith('assets/') || lower.startsWith('resources/') || lower.startsWith('media/') || lower.startsWith('public/')) {
    score += 25;
  }
  if (lower.includes('/app/') || lower.includes('/icon/') || lower.includes('/icons/') || lower.includes('src-tauri/icons')) {
    score += 20;
  }
  if (lower.includes('desktop') || lower.includes('packaging') || lower.includes('gtk/icons') || lower.includes('extra/logo')) {
    score += 15;
  }

  return score;
}

const GENERIC_ICON_SLUGS = new Set([
  'app', 'apps', 'books', 'cli', 'client', 'clients', 'core', 'desktop',
  'docs', 'gui', 'mobile', 'server', 'tools', 'tui', 'utils', 'web',
]);

/**
 * 由仓库名派生 Simple Icons slug 候选（小写、去分隔符等）
 * 例如：SeriousSamClassic-VK -> ['serioussamclassicvk', 'serioussamclassic-vk']
 */
export function deriveSimpleIconSlugs(repoName) {
  if (!repoName || typeof repoName !== 'string') return [];
  const lower = repoName.toLowerCase().trim();
  const stripped = lower.replace(/[^a-z0-9]/g, '');
  const candidates = [];
  if (stripped && !GENERIC_ICON_SLUGS.has(stripped)) candidates.push(stripped);
  if (lower && lower !== stripped && !GENERIC_ICON_SLUGS.has(lower)) candidates.push(lower);
  return candidates;
}

/**
 * 探测远程仓库中的高质量 Logo（顺序：品牌库 Simple Icons → 仓库 Git Trees）
 * 返回 { url, source, size? }，source ∈ simple-icons | trees，未命中返回 null
 */
export async function probeRepoLogo(owner, repo, headers, defaultBranch = 'HEAD') {
  // Simple Icons 不可用时静默降级至 Git Trees 探测。
  for (const slug of deriveSimpleIconSlugs(repo)) {
    const url = `https://cdn.simpleicons.org/${slug}`;
    const checked = await inspectImage(url, headers);
    if (checked.ok) return { url, source: 'simple-icons', size: checked.bytes };
  }

  // Git Trees API 单次调用即可纵览全库且内置字节大小，scoreIconCandidate 会直接排除体积不合格的文件。
  try {
    const treeUrl = `https://api.github.com/repos/${owner}/${repo}/git/trees/${defaultBranch}?recursive=1`;
    const treeRes = await fetch(treeUrl, { headers, signal: AbortSignal.timeout(12000) });
    if (treeRes.ok) {
      const treeData = await treeRes.json();
      if (Array.isArray(treeData.tree)) {
        const scored = treeData.tree
          .filter((node) => node.type === 'blob' && typeof node.path === 'string')
          .map((node) => ({ path: node.path, score: scoreIconCandidate(node.path, node.size, repo), size: node.size }))
          .filter((item) => item.score > 0)
          .sort((a, b) => b.score - a.score || (b.size || 0) - (a.size || 0));

        if (scored.length > 0) {
          const best = scored[0];
          const encodedBranch = encodeRepoPath(defaultBranch);
          return {
            url: `https://raw.githubusercontent.com/${owner}/${repo}/${encodedBranch}/${encodeRepoPath(best.path)}`,
            source: 'trees',
            size: best.size,
          };
        }
      }
    }
  } catch {
    // API 超时或受限时静默结束
  }

  return null;
}

/**
 * 资产名是否为 macOS 产物。mac 需要独立成词或以驼峰出现，避免误命中 emacs / macro。
 */
function isMacAsset(name) {
  const lower = name.toLowerCase();
  return /\.(?:dmg|pkg)$|\.app\.(?:zip|tar\.\w+|tgz)$/.test(lower)
    || /darwin|macos|(?:^|[^a-z])osx/.test(lower)
    || /(?:^|[^a-z])mac(?:$|[^a-z]|arm|intel|x64|x86|universal|silicon)/.test(lower)
    || /(?:Mac|OSX)(?![a-z])/.test(name);
}

/**
 * 根据 Release Asset 列表推断支持平台与各端标识符。
 * 安卓包名与 iOS Bundle ID 无法从资产名得知，留空交由人工补充，不做猜测。
 * guessed=true 表示没有任何资产能识别出平台，结果只是默认的三大桌面端，需要人工确认。
 */
export function deducePlatformsAndIdentifiers(repoName, assets) {
  const assetNames = (assets || []).map((a) => (a.name || '').toLowerCase());
  const origAssetNames = (assets || []).map((a) => a.name || '');

  const platforms = new Set();
  const identifiers = {
    windows: [],
    linux: [],
    macos: [],
    android: [],
    ios: [],
  };

  let winExeGuess = `${repoName}.exe`;
  let macAppGuess = `${repoName}.app`;
  let linuxBinGuess = repoName.toLowerCase();

  const hasWinAsset = assetNames.some((n) =>
    n.endsWith('.exe') || n.endsWith('.msi') || n.endsWith('.msix') || /(?<!dar)win64|windows/.test(n)
  );
  if (hasWinAsset || assetNames.length === 0) {
    platforms.add('windows');
    const foundExe = origAssetNames.find((n) => /\.exe$/i.test(n) && !/setup|installer/i.test(n));
    if (foundExe) {
      const cleanStem = foundExe.replace(/-[vV]?\d+.*\.exe$/i, '').replace(/\.exe$/i, '');
      winExeGuess = `${cleanStem}.exe`;
    }
    identifiers.windows.push(winExeGuess);
  }

  const hasMacAsset = origAssetNames.some(isMacAsset);
  if (hasMacAsset || assetNames.length === 0) {
    platforms.add('macos');
    identifiers.macos.push(macAppGuess);
  }

  const hasLinuxAsset = assetNames.some((n) =>
    n.endsWith('.appimage') || n.endsWith('.deb') || n.endsWith('.rpm') || n.includes('linux')
  );
  if (hasLinuxAsset || assetNames.length === 0) {
    platforms.add('linux');
    identifiers.linux.push(linuxBinGuess);
  }

  const hasAndroidAsset = assetNames.some((n) => n.endsWith('.apk'));
  if (hasAndroidAsset) {
    platforms.add('android');
  }

  const hasIosAsset = assetNames.some((n) => n.endsWith('.ipa'));
  if (hasIosAsset) {
    platforms.add('ios');
  }

  // 若均未匹配到具体资产，默认赋予三大主流桌面端
  const guessed = assetNames.length === 0 || platforms.size === 0;
  if (platforms.size === 0) {
    platforms.add('windows');
    platforms.add('macos');
    platforms.add('linux');
    identifiers.windows.push(winExeGuess);
    identifiers.macos.push(macAppGuess);
    identifiers.linux.push(linuxBinGuess);
  }

  return {
    platforms: Array.from(platforms),
    identifiers,
    guessed,
  };
}

/**
 * 返回当天 UTC 日期（YYYY-MM-DD），供收录脚本填充 added_at。
 */
export function todayAddedAt() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * 保持标量数组单行排版格式化 JSON
 */
export function formatCatalogJson(catalog) {
  const raw = JSON.stringify(catalog, null, 2);
  return raw.replace(/\[\s*\n([^\[\]\{\}]*?)\n\s*\]/g, (_match, inner) => {
    const items = inner.split('\n').map((l) => l.trim()).filter(Boolean).join(' ');
    return `[${items}]`;
  }) + '\n';
}

/**
 * 格式化单个独立应用清单 JSON
 */
export function formatAppJson(item) {
  return (
    formatCatalogJson([item])
      .replace(/^\[\s*\n/, '')
      .replace(/\n\s*\]\n?$/, '\n')
      .replace(/^  /gm, '')
  );
}
