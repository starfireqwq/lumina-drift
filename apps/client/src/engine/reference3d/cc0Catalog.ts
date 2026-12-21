/**
 * Online free CC0 1.0 3D scene & asset catalog (Track B of dual-track CC0 library).
 *
 * Features:
 *   - Static JSON catalog index (default bundled `/cc0-scenes/index.json` + user custom HTTPS index URL)
 *   - Strict CC0-1.0 license enforcement
 *   - Mandatory SHA-256 integrity verification via Web Crypto before caching or importing
 *   - On-demand download cached permanently in IndexedDB via `putModel` / `getModel`
 */
import { getModel, hashBytes, putModel, type StoredModel } from './scene3dStore';
import type { ModelFormat } from './scene3d';

export interface CC0CatalogItem {
  id: string;
  name: string;
  nameZh?: string;
  nameJa?: string;
  category: 'scene' | 'prop' | 'architecture';
  /** Must strictly be CC0-1.0 */
  license: 'CC0-1.0';
  source: string;
  author: string;
  sourceUrl: string;
  /** Download URL for the GLB/GLTF/OBJ asset (empty string for procedural/index-only metadata entries) */
  downloadUrl: string;
  format: ModelFormat;
  /** Expected lowercase 64-char hex SHA-256 digest of the downloaded bytes */
  sha256: string;
  bytes: number;
  /** Scale factor to normalize source asset to 1m = 1 unit */
  scaleToMeters?: number;
  tags: string[];
}

export interface CC0CatalogIndex {
  version: 1;
  updatedAt: string;
  items: CC0CatalogItem[];
}

const CUSTOM_INDEX_KEY = 'atelier_3d_cc0_custom_index_v1';

/** Fallback bundled catalog metadata so offline users still see the verified CC0 directory & cached items */
export const DEFAULT_CC0_CATALOG: CC0CatalogIndex = {
  version: 1,
  updatedAt: '2026-12-21',
  items: [
    {
      id: 'polyhaven_wooden_table_02',
      name: 'Wooden Studio Table',
      nameZh: '木質畫室長桌',
      nameJa: '木製アトリエテーブル',
      category: 'prop',
      license: 'CC0-1.0',
      source: 'Poly Haven',
      author: 'Poly Haven Contributors',
      sourceUrl: 'https://polyhaven.com/models',
      downloadUrl: '',
      format: 'glb',
      sha256: '',
      bytes: 1_240_000,
      scaleToMeters: 1,
      tags: ['interior', 'furniture', 'cc0'],
    },
    {
      id: 'kenney_furniture_kit_desk',
      name: 'Low-Poly Study Desk Set',
      nameZh: '低面數書房桌組',
      nameJa: 'ローポリ書斎デスク',
      category: 'scene',
      license: 'CC0-1.0',
      source: 'Kenney',
      author: 'Kenney.nl',
      sourceUrl: 'https://kenney.nl/assets/furniture-kit',
      downloadUrl: '',
      format: 'glb',
      sha256: '',
      bytes: 420_000,
      scaleToMeters: 1,
      tags: ['interior', 'lowpoly', 'cc0'],
    },
    {
      id: 'quaternius_modular_dungeon',
      name: 'Modular Stone Archway Pack',
      nameZh: '模組化奇幻石拱門組',
      nameJa: 'モジュラー石造アーチセット',
      category: 'architecture',
      license: 'CC0-1.0',
      source: 'Quaternius',
      author: 'Quaternius',
      sourceUrl: 'https://quaternius.com/packs/ultimatemodulardungeon.html',
      downloadUrl: '',
      format: 'glb',
      sha256: '',
      bytes: 860_000,
      scaleToMeters: 1,
      tags: ['fantasy', 'architecture', 'cc0'],
    },
    {
      id: 'kenney_city_kit_commercial',
      name: 'City Street Corner Props',
      nameZh: '城市街角物件組',
      nameJa: '街角プロップセット',
      category: 'scene',
      license: 'CC0-1.0',
      source: 'Kenney',
      author: 'Kenney.nl',
      sourceUrl: 'https://kenney.nl/assets/city-kit-commercial',
      downloadUrl: '',
      format: 'glb',
      sha256: '',
      bytes: 680_000,
      scaleToMeters: 1,
      tags: ['urban', 'street', 'cc0'],
    },
  ],
};

export function loadCustomCC0IndexUrl(): string {
  try {
    return localStorage.getItem(CUSTOM_INDEX_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveCustomCC0IndexUrl(url: string): void {
  try {
    const trimmed = url.trim();
    if (!trimmed) localStorage.removeItem(CUSTOM_INDEX_KEY);
    else localStorage.setItem(CUSTOM_INDEX_KEY, trimmed);
  } catch { /* ignore */ }
}

/** Validate & normalize a static JSON CC0 catalog index (strictly rejects non-CC0 entries) */
export function parseCC0CatalogIndex(raw: unknown): CC0CatalogIndex {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid CC0 catalog JSON');
  }
  const obj = raw as Record<string, unknown>;
  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const items: CC0CatalogItem[] = [];
  for (const r of rawItems) {
    if (!r || typeof r !== 'object') continue;
    const item = r as Record<string, unknown>;
    // Strictly enforce CC0-1.0 Public Domain license
    if (item.license !== 'CC0-1.0') continue;
    const id = typeof item.id === 'string' && /^[\w.-]{1,80}$/.test(item.id) ? item.id : null;
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 120) : null;
    if (!id || !name) continue;
    const format: ModelFormat = item.format === 'gltf' || item.format === 'obj' ? item.format : 'glb';
    const sha256 = typeof item.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(item.sha256.trim())
      ? item.sha256.trim().toLowerCase()
      : '';
    const downloadUrl = typeof item.downloadUrl === 'string' ? item.downloadUrl.trim() : '';
    if (downloadUrl && !/^https:\/\//i.test(downloadUrl) && !downloadUrl.startsWith('/')) continue;
    items.push({
      id,
      name,
      ...(typeof item.nameZh === 'string' ? { nameZh: item.nameZh.slice(0, 120) } : {}),
      ...(typeof item.nameJa === 'string' ? { nameJa: item.nameJa.slice(0, 120) } : {}),
      category: item.category === 'scene' || item.category === 'architecture' ? item.category : 'prop',
      license: 'CC0-1.0',
      source: typeof item.source === 'string' ? item.source.slice(0, 80) : 'Community CC0',
      author: typeof item.author === 'string' ? item.author.slice(0, 80) : 'CC0 Contributor',
      sourceUrl: typeof item.sourceUrl === 'string' ? item.sourceUrl.slice(0, 240) : '',
      downloadUrl,
      format,
      sha256,
      bytes: typeof item.bytes === 'number' && Number.isFinite(item.bytes) ? Math.max(0, Math.round(item.bytes)) : 0,
      scaleToMeters: typeof item.scaleToMeters === 'number' && Number.isFinite(item.scaleToMeters) && item.scaleToMeters > 0
        ? item.scaleToMeters
        : 1,
      tags: Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === 'string').slice(0, 10) : ['cc0'],
    });
  }
  return {
    version: 1,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString().slice(0, 10),
    items,
  };
}

/** Fetch the static JSON catalog from bundled path or custom HTTPS URL, falling back gracefully when offline */
export async function fetchCC0Catalog(customUrl?: string): Promise<{ catalog: CC0CatalogIndex; fromNetwork: boolean }> {
  const explicit = (customUrl ?? loadCustomCC0IndexUrl()).trim();
  if (!explicit && typeof window !== 'undefined' && window.location?.protocol === 'file:') {
    // Bundled desktop (file://) uses the verified in-memory CC0 directory directly with zero 404 noise
    return { catalog: DEFAULT_CC0_CATALOG, fromNetwork: false };
  }
  const url = explicit || '/cc0-scenes/index.json';
  if (url !== '/cc0-scenes/index.json' && !/^https:\/\//i.test(url)) {
    throw new Error('Custom CC0 index URL must use HTTPS');
  }
  try {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    return { catalog: parseCC0CatalogIndex(json), fromNetwork: true };
  } catch {
    return { catalog: DEFAULT_CC0_CATALOG, fromNetwork: false };
  }
}

/** Verify downloaded bytes against expected SHA-256 hex digest */
export async function verifySha256(bytes: Uint8Array, expectedHex: string): Promise<{ ok: boolean; actual: string }> {
  const actual = await hashBytes(bytes);
  const expected = expectedHex.trim().toLowerCase();
  return { ok: expected.length === 64 && actual === expected, actual };
}

/**
 * Download an online CC0 asset on demand, verify its SHA-256 digest strictly, and cache it in IndexedDB.
 * If already cached under `item.sha256`, returns immediately without network traffic.
 */
export async function downloadAndVerifyCC0Asset(
  item: CC0CatalogItem,
  fetcher: typeof fetch = fetch,
): Promise<StoredModel> {
  if (item.license !== 'CC0-1.0') {
    throw new Error('Only CC0-1.0 Public Domain assets are allowed');
  }
  if (!item.sha256 || !/^[0-9a-f]{64}$/.test(item.sha256)) {
    throw new Error('Asset entry is missing a valid SHA-256 digest');
  }
  // Cache hit in IndexedDB
  const cached = await getModel(item.sha256);
  if (cached) return cached;

  if (!item.downloadUrl || (!/^https:\/\//i.test(item.downloadUrl) && !item.downloadUrl.startsWith('/'))) {
    throw new Error('Asset entry does not provide a downloadable HTTPS URL');
  }
  const res = await fetcher(item.downloadUrl);
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const check = await verifySha256(bytes, item.sha256);
  if (!check.ok) {
    throw new Error(`SHA-256 mismatch: expected ${item.sha256.slice(0, 12)}..., got ${check.actual.slice(0, 12)}...`);
  }
  return putModel(bytes, item.format, item.name);
}
