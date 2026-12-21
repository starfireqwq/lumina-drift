/**
 * v1.9.0 M4b — Built-in Plugin Marketplace (內建插件市集)
 *
 * Features:
 * - Static JSON index loader with offline cache fallback (localStorage)
 * - Strict HTTPS enforcement for remote indexes and packages (localhost allowed for dev/tests)
 * - Mandatory SHA-256 integrity verification before presenting permission consent preview
 * - Custom community index URL management
 * - SemVer version comparison (install / update available / installed)
 * - Strict integration with existing Plugin v2 / v3 sandbox & permission parser (`parsePlugin`)
 */
import { MAX_PLUGIN_BYTES, parsePlugin, type PluginManifest } from './pluginApi';

export type MarketplaceCategory = 'all' | 'filter' | 'tool' | 'workflow' | 'color' | 'bridge';

export interface MarketplaceEntry {
  id: string;
  name: string;
  i18nName?: Record<string, string>;
  description: string;
  i18nDescription?: Record<string, string>;
  author: string;
  version: string;
  apiVersion: 1 | 2 | 3;
  category: Exclude<MarketplaceCategory, 'all'>;
  permissions: string[];
  tags: string[];
  updatedAt: string;
  /** Either an HTTPS URL to a `.lumina-plugin` JSON package, or omitted when `inlinePackageJson` is bundled */
  packageUrl?: string;
  /** Optional bundled JSON payload for official offline-ready catalog items */
  inlinePackageJson?: string;
  /** Required 64-char hex SHA-256 digest of the UTF-8 package JSON bytes */
  sha256: string;
  /** Source identifier ('official' or community index URL) */
  source: string;
}

export interface MarketplaceIndexDocument {
  schemaVersion: number;
  name?: string;
  updatedAt?: string;
  items: Omit<MarketplaceEntry, 'source'>[];
}

export interface CommunityIndexSource {
  url: string;
  label: string;
  enabled: boolean;
  addedAt: number;
}

export interface MarketplaceLoadResult {
  items: MarketplaceEntry[];
  fromCache: boolean;
  errors: string[];
  syncedAt: number | null;
}

const COMMUNITY_SOURCES_KEY = 'lumina_marketplace_sources_v1';
const CACHE_KEY = 'lumina_marketplace_cache_v1';

/** Pure UTF-8 SHA-256 hex digest using Web Crypto (works in Electron, Browser, and Node 20+). */
export async function computeSha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto SHA-256 is unavailable in this environment.');
  }
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const digest = await subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** Strict URL policy: only HTTPS URLs (plus localhost/127.0.0.1 for local dev & automated checks). */
export function validateMarketplaceUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid URL format.');
  }
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new Error('Only HTTPS URLs are allowed for plugin marketplace indexes and packages.');
  }
  return parsed.toString();
}

/** Compare two semantic versions (`a` vs `b`): returns 1 if a > b, -1 if a < b, 0 if equal. */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const parse = (v: string) =>
    v
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

// ---------------- Built-in Offline-Ready Curated Catalog ----------------

const BUNDLED_MANIFESTS: ReadonlyArray<{
  category: Exclude<MarketplaceCategory, 'all'>;
  tags: string[];
  updatedAt: string;
  i18nName: Record<string, string>;
  i18nDescription: Record<string, string>;
  manifest: PluginManifest;
}> = [
  {
    category: 'filter',
    tags: ['vintage', 'film', 'color'],
    updatedAt: '2026-12-15',
    i18nName: {
      'zh-TW': '底片色調濾鏡組',
      'zh-CN': '胶片色调滤镜组',
      'en-US': 'Vintage Film Tone',
      'ja-JP': 'フィルム調フィルター',
    },
    i18nDescription: {
      'zh-TW': '為畫面套用電影感暖調底片對比與柔和微光暈。',
      'zh-CN': '为画面套用电影感暖调胶片对比与柔和微光晕。',
      'en-US': 'Adds warm cinematic film contrast and subtle halation look.',
      'ja-JP': '温かみのある映画風フィルムコントラストを適用します。',
    },
    manifest: {
      id: 'lumina-vintage-film-pack',
      name: 'Vintage Film Tone',
      version: '1.1.0',
      apiVersion: 2,
      author: 'Lumina Community',
      description: 'Adds warm cinematic film contrast and subtle halation look.',
      permissions: ['filters', 'pixels:read', 'pixels:write'],
      commands: [],
      filters: [
        {
          id: 'warm-film',
          label: 'Warm Film',
          i18nLabel: { 'zh-TW': '暖調底片', 'zh-CN': '暖调胶片', 'en-US': 'Warm Film', 'ja-JP': 'ウォームフィルム' },
          group: 'color',
          tilePadding: 0,
          params: [
            { key: 'warmth', label: 'Warmth', kind: 'range', min: 0, max: 100, initial: 42 },
            { key: 'fade', label: 'Shadow Lift', kind: 'range', min: 0, max: 60, initial: 16 },
          ],
        },
      ],
      panels: [],
      tools: [],
      script: `
        const warmth = (params.warmth ?? 42) / 100;
        const fade = (params.fade ?? 16) * 0.65;
        for (let i = 0; i < pixels.length; i += 4) {
          if (!pixels[i + 3]) continue;
          pixels[i] = Math.min(255, Math.round(pixels[i] * (1 + warmth * 0.14) + fade));
          pixels[i + 1] = Math.min(255, Math.round(pixels[i + 1] * (1 + warmth * 0.04) + fade * 0.85));
          pixels[i + 2] = Math.min(255, Math.round(pixels[i + 2] * (1 - warmth * 0.12) + fade * 1.1));
        }
      `,
    },
  },
  {
    category: 'color',
    tags: ['palette', 'harmony', 'swatch'],
    updatedAt: '2026-12-16',
    i18nName: {
      'zh-TW': '和諧配色盤助手',
      'zh-CN': '和谐配色盘助手',
      'en-US': 'Harmony Palette Helper',
      'ja-JP': '配色ハーモニー補助',
    },
    i18nDescription: {
      'zh-TW': '快速在側邊面板產生互補色、分裂互補與三角和諧配色建議。',
      'zh-CN': '快速在侧边面板生成互补色、分裂互补与三角和谐配色建议。',
      'en-US': 'Quickly generates split-complementary and triadic swatch notes in a side panel.',
      'ja-JP': '補色・スプリット補色・トライアド配色をパネルで提案します。',
    },
    manifest: {
      id: 'lumina-color-harmony-lab',
      name: 'Harmony Palette Helper',
      version: '1.0.2',
      apiVersion: 2,
      author: 'Lumina Community',
      description: 'Quickly generates split-complementary and triadic swatch notes in a side panel.',
      permissions: ['commands'],
      commands: [
        {
          id: 'open-harmony-tip',
          label: 'Suggest Harmony Tip',
          i18nLabel: { 'zh-TW': '顯示配色建議', 'zh-CN': '显示配色建议', 'en-US': 'Suggest Harmony Tip', 'ja-JP': '配色ヒントを表示' },
        },
      ],
      filters: [],
      panels: [],
      tools: [],
      script: `
        if (commandId === 'open-harmony-tip') {
          api.notify('60-30-10 rule: 60% dominant muted tone, 30% secondary support, 10% vivid accent.');
        }
      `,
    },
  },
  {
    category: 'workflow',
    tags: ['composition', 'rule-of-thirds', 'layout'],
    updatedAt: '2026-12-18',
    i18nName: {
      'zh-TW': '完稿構圖檢核助手',
      'zh-CN': '完稿构图检核助手',
      'en-US': 'Composition Quick Check',
      'ja-JP': '仕上げ構図チェック',
    },
    i18nDescription: {
      'zh-TW': '在完稿匯出前快速提醒剪影明度對比、焦點引導與留白檢核。',
      'zh-CN': '在完稿导出前快速提醒剪影明度对比、焦点引导与留白检核。',
      'en-US': 'Runs value silhouette & contrast balance reminders before final export.',
      'ja-JP': '書き出し前に明度シルエットと視線誘導を素早く確認します。',
    },
    manifest: {
      id: 'lumina-composition-checklist',
      name: 'Composition Quick Check',
      version: '1.2.0',
      apiVersion: 2,
      author: 'Lumina Studio Tools',
      description: 'Runs value silhouette & contrast balance reminders before final export.',
      permissions: ['layers:read', 'commands'],
      commands: [
        {
          id: 'run-checklist',
          label: 'Run Composition Check',
          i18nLabel: { 'zh-TW': '執行構圖檢核', 'zh-CN': '执行构图检核', 'en-US': 'Run Composition Check', 'ja-JP': '構図チェック実行' },
        },
      ],
      filters: [],
      panels: [],
      tools: [],
      script: `
        if (commandId === 'run-checklist') {
          api.notify('Check: 1) Flip horizontally  2) Grayscale value separation  3) Focal contrast clarity.');
        }
      `,
    },
  },
];

let builtinCache: MarketplaceEntry[] | null = null;

export async function getBuiltinMarketplaceEntries(): Promise<MarketplaceEntry[]> {
  if (builtinCache) return builtinCache;
  const entries: MarketplaceEntry[] = [];
  for (const item of BUNDLED_MANIFESTS) {
    const json = JSON.stringify(item.manifest);
    const sha256 = await computeSha256Hex(json);
    entries.push({
      id: item.manifest.id,
      name: item.manifest.name,
      i18nName: item.i18nName,
      description: item.manifest.description ?? '',
      i18nDescription: item.i18nDescription,
      author: item.manifest.author ?? 'Community',
      version: item.manifest.version,
      apiVersion: (item.manifest.apiVersion ?? 1) as 1 | 2 | 3,
      category: item.category,
      permissions: [...item.manifest.permissions],
      tags: [...item.tags],
      updatedAt: item.updatedAt,
      inlinePackageJson: json,
      sha256,
      source: 'official',
    });
  }
  builtinCache = entries;
  return entries;
}

// ---------------- Community Index URLs & Offline Cache ----------------

export function getCommunityIndexSources(): CommunityIndexSource[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = JSON.parse(localStorage.getItem(COMMUNITY_SOURCES_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (s): s is CommunityIndexSource =>
        Boolean(s && typeof s.url === 'string' && typeof s.label === 'string' && typeof s.enabled === 'boolean'),
    );
  } catch {
    return [];
  }
}

function saveCommunityIndexSources(sources: CommunityIndexSource[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(COMMUNITY_SOURCES_KEY, JSON.stringify(sources.slice(0, 12)));
  } catch { /* ignore */ }
}

export function addCommunityIndexSource(rawUrl: string, label?: string): CommunityIndexSource[] {
  const url = validateMarketplaceUrl(rawUrl);
  const existing = getCommunityIndexSources();
  if (existing.some((s) => s.url === url)) return existing;
  const host = new URL(url).hostname;
  const next: CommunityIndexSource[] = [
    ...existing,
    { url, label: (label?.trim() || host).slice(0, 48), enabled: true, addedAt: Date.now() },
  ];
  saveCommunityIndexSources(next);
  return next;
}

export function removeCommunityIndexSource(url: string): CommunityIndexSource[] {
  const next = getCommunityIndexSources().filter((s) => s.url !== url);
  saveCommunityIndexSources(next);
  return next;
}

export function toggleCommunityIndexSource(url: string, enabled: boolean): CommunityIndexSource[] {
  const next = getCommunityIndexSources().map((s) => (s.url === url ? { ...s, enabled } : s));
  saveCommunityIndexSources(next);
  return next;
}

function readOfflineCache(): { items: MarketplaceEntry[]; syncedAt: number } | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null');
    if (raw && Array.isArray(raw.items) && typeof raw.syncedAt === 'number') {
      return raw;
    }
  } catch { /* ignore */ }
  return null;
}

function writeOfflineCache(items: MarketplaceEntry[], syncedAt: number): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(CACHE_KEY, JSON.stringify({ items, syncedAt }));
  } catch { /* ignore */ }
}

function normalizeRemoteEntry(raw: unknown, sourceUrl: string): MarketplaceEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.name !== 'string' || typeof r.version !== 'string') return null;
  if (typeof r.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(r.sha256)) return null;
  if (typeof r.packageUrl !== 'string') return null;
  let validPkgUrl: string;
  try {
    validPkgUrl = validateMarketplaceUrl(r.packageUrl);
  } catch {
    return null;
  }
  const cat =
    r.category === 'filter' || r.category === 'tool' || r.category === 'workflow' || r.category === 'color' || r.category === 'bridge'
      ? r.category
      : 'workflow';
  return {
    id: r.id.trim(),
    name: r.name.trim(),
    i18nName: r.i18nName && typeof r.i18nName === 'object' ? (r.i18nName as Record<string, string>) : undefined,
    description: typeof r.description === 'string' ? r.description : '',
    i18nDescription: r.i18nDescription && typeof r.i18nDescription === 'object' ? (r.i18nDescription as Record<string, string>) : undefined,
    author: typeof r.author === 'string' ? r.author : 'Community',
    version: r.version.trim(),
    apiVersion: r.apiVersion === 3 ? 3 : r.apiVersion === 2 ? 2 : 1,
    category: cat,
    permissions: Array.isArray(r.permissions) ? r.permissions.filter((p): p is string => typeof p === 'string') : [],
    tags: Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === 'string') : [],
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : '',
    packageUrl: validPkgUrl,
    sha256: r.sha256.toLowerCase(),
    source: sourceUrl,
  };
}

/** Load built-in + enabled community indexes with automatic offline cache fallback. */
export async function loadMarketplaceCatalog(
  sources: readonly CommunityIndexSource[] = getCommunityIndexSources(),
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<MarketplaceLoadResult> {
  const builtins = await getBuiltinMarketplaceEntries();
  const enabledSources = sources.filter((s) => s.enabled);
  const remoteItems: MarketplaceEntry[] = [];
  const errors: string[] = [];
  let fetchedAnyRemote = false;

  for (const src of enabledSources) {
    try {
      const validUrl = validateMarketplaceUrl(src.url);
      const res = await fetchImpl(validUrl, { method: 'GET' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const doc = (await res.json()) as Partial<MarketplaceIndexDocument>;
      if (!doc || !Array.isArray(doc.items)) throw new Error('Invalid index JSON schema');
      for (const item of doc.items) {
        const parsed = normalizeRemoteEntry(item, validUrl);
        if (parsed) remoteItems.push(parsed);
      }
      fetchedAnyRemote = true;
    } catch (err) {
      errors.push(`${src.label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (fetchedAnyRemote) {
    const now = Date.now();
    writeOfflineCache(remoteItems, now);
    return { items: [...builtins, ...remoteItems], fromCache: false, errors, syncedAt: now };
  }

  if (enabledSources.length > 0) {
    const cached = readOfflineCache();
    if (cached) {
      return { items: [...builtins, ...cached.items], fromCache: true, errors, syncedAt: cached.syncedAt };
    }
  }

  return { items: builtins, fromCache: false, errors, syncedAt: Date.now() };
}

/**
 * Download (or unpack inline) a marketplace plugin package, strictly enforce HTTPS + size limit +
 * SHA-256 digest match, and parse through the sandboxed `parsePlugin` validator before user consent.
 */
export async function fetchAndVerifyMarketplacePlugin(
  entry: MarketplaceEntry,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ manifest: PluginManifest; verifiedSha256: string }> {
  let rawText: string;
  if (entry.inlinePackageJson) {
    rawText = entry.inlinePackageJson;
  } else if (entry.packageUrl) {
    const validUrl = validateMarketplaceUrl(entry.packageUrl);
    const res = await fetchImpl(validUrl, { method: 'GET' });
    if (!res.ok) throw new Error(`Failed to fetch plugin package (HTTP ${res.status}).`);
    rawText = await res.text();
  } else {
    throw new Error('Marketplace entry has neither packageUrl nor bundled payload.');
  }

  const rawBytes = new TextEncoder().encode(rawText);
  if (rawBytes.byteLength > MAX_PLUGIN_BYTES) {
    throw new Error(`Package exceeds maximum allowed size (${Math.round(MAX_PLUGIN_BYTES / 1024)} KiB).`);
  }

  const actualSha = await computeSha256Hex(rawBytes);
  const expectedSha = entry.sha256.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expectedSha) || actualSha !== expectedSha) {
    throw new Error(`SHA-256 integrity mismatch (expected ${expectedSha.slice(0, 12)}..., got ${actualSha.slice(0, 12)}...).`);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    throw new Error('Downloaded plugin package is not valid JSON.');
  }
  const manifest = parsePlugin(parsedJson);
  return { manifest, verifiedSha256: actualSha };
}
