/**
 * Phase 4.2: 全平台自動檢查更新服務（GitHub Releases）
 * - 啟動延遲 5 秒背景查詢 latest release，每日快取 1 次避免 API 限流
 * - 嚴格 SemVer 比對、平台自動偵測（Win / macOS arm64/x64 .pkg / Android .apk / Web .zip）與「略過此版本」
 */

export const GITHUB_LATEST_RELEASE_URL =
  'https://api.github.com/repos/starfireqwq/lumina-drift/releases/latest';
export const GITHUB_RELEASES_PAGE_URL =
  'https://github.com/starfireqwq/lumina-drift/releases/latest';
export const UPDATE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const AUTO_UPDATE_CHECK_DELAY_MS = 5000;

const STORAGE_AUTO_CHECK_KEY = 'lumina_auto_update_check_v1';
const STORAGE_SKIPPED_VERSION_KEY = 'lumina_skipped_update_version_v1';
const STORAGE_CACHE_KEY = 'lumina_update_check_cache_v1';

export type UpdatePlatformTarget =
  | 'windows-setup'
  | 'windows-portable'
  | 'macos-arm64'
  | 'macos-x64'
  | 'android-apk'
  | 'web-zip';

export interface ReleaseAssetInfo {
  name: string;
  downloadUrl: string;
  size: number;
}

export interface UpdateReleaseInfo {
  version: string;
  tagName: string;
  name: string;
  releaseUrl: string;
  publishedAt: string | null;
  highlights: string[];
  assets: ReleaseAssetInfo[];
}

export interface UpdateCheckResult {
  status: 'update-available' | 'up-to-date' | 'error';
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  release: UpdateReleaseInfo | null;
  recommendedAsset: ReleaseAssetInfo | null;
  platform: UpdatePlatformTarget;
  checkedAt: number;
  fromCache: boolean;
  errorMessage?: string;
}

export interface ParsedSemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

declare const __APP_VERSION__: string | undefined;

export function getCurrentAppVersion(): string {
  try {
    if (typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim()) {
      return __APP_VERSION__.trim();
    }
  } catch {
    // non-Vite Node test runtime
  }
  return '1.6.0';
}

export function parseSemVer(raw: string | null | undefined): ParsedSemVer | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^v/i, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(cleaned);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  };
}

function comparePrerelease(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1; // stable > prerelease
  if (b === null) return -1;
  const pa = a.split('.');
  const pb = b.split('.');
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const sa = pa[i];
    const sb = pb[i];
    if (sa === undefined) return -1;
    if (sb === undefined) return 1;
    const na = /^\d+$/.test(sa) ? Number(sa) : null;
    const nb = /^\d+$/.test(sb) ? Number(sb) : null;
    if (na !== null && nb !== null) {
      if (na !== nb) return na > nb ? 1 : -1;
    } else if (na !== null) {
      return -1;
    } else if (nb !== null) {
      return 1;
    } else if (sa !== sb) {
      return sa > sb ? 1 : -1;
    }
  }
  return 0;
}

export function compareSemVer(a: string, b: string): number {
  const va = parseSemVer(a);
  const vb = parseSemVer(b);
  if (!va || !vb) return 0;
  if (va.major !== vb.major) return va.major > vb.major ? 1 : -1;
  if (va.minor !== vb.minor) return va.minor > vb.minor ? 1 : -1;
  if (va.patch !== vb.patch) return va.patch > vb.patch ? 1 : -1;
  return comparePrerelease(va.prerelease, vb.prerelease);
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const vc = parseSemVer(candidate);
  const vcur = parseSemVer(current);
  if (!vc || !vcur) return false;
  return compareSemVer(candidate, current) > 0;
}

export function extractReleaseHighlights(body: string | null | undefined, maxLines = 4): string[] {
  if (typeof body !== 'string' || !body.trim()) return [];
  const lines = body.split(/\r?\n/);
  const highlights: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('---') || line.startsWith('|')) continue;
    const bullet = /^[-*•]\s+(.+)$/.exec(line);
    const cleaned = (bullet ? bullet[1] : line)
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .trim();
    if (cleaned.length >= 6) {
      highlights.push(cleaned.slice(0, 140));
    }
    if (highlights.length >= maxLines) break;
  }
  return highlights;
}

export function detectPlatformTarget(
  userAgent?: string,
  platform?: string,
  isElectron?: boolean,
): UpdatePlatformTarget {
  const ua = (userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')).toLowerCase();
  const plat = (platform ?? (typeof navigator !== 'undefined' ? navigator.platform : '')).toLowerCase();
  const desktop =
    isElectron ??
    (typeof window !== 'undefined' &&
      (Boolean((window as unknown as { atelierDesktop?: unknown }).atelierDesktop) || ua.includes('electron')));

  if (ua.includes('android')) return 'android-apk';
  if (desktop) {
    if (ua.includes('mac') || plat.includes('mac')) {
      if (ua.includes('arm') || ua.includes('aarch64') || plat.includes('arm')) {
        return 'macos-arm64';
      }
      // Modern Apple Silicon Safari/Electron often reports MacIntel; prefer arm64 unless explicitly x86_64/intel-only
      return ua.includes('x86_64') || ua.includes('intel') ? 'macos-x64' : 'macos-arm64';
    }
    if (ua.includes('win') || plat.includes('win')) {
      return 'windows-setup';
    }
  }
  if (ua.includes('win') || plat.includes('win')) return 'windows-setup';
  if (ua.includes('mac') || plat.includes('mac')) return 'macos-arm64';
  return 'web-zip';
}

export function pickRecommendedReleaseAsset(
  assets: readonly ReleaseAssetInfo[],
  target: UpdatePlatformTarget,
): ReleaseAssetInfo | null {
  if (!assets.length) return null;
  const find = (predicate: (nameLower: string) => boolean) =>
    assets.find((a) => predicate(a.name.toLowerCase())) ?? null;

  switch (target) {
    case 'windows-setup':
      return (
        find((n) => n.endsWith('.exe') && (n.includes('setup') || n.includes('installer'))) ??
        find((n) => n.endsWith('.exe'))
      );
    case 'windows-portable':
      return (
        find((n) => n.endsWith('.exe') && n.includes('portable')) ??
        find((n) => n.endsWith('.zip') && n.includes('win'))
      );
    case 'macos-arm64':
      return (
        find((n) => n.endsWith('.pkg') && (n.includes('arm64') || n.includes('apple'))) ??
        find((n) => n.endsWith('.dmg') && n.includes('arm64')) ??
        find((n) => n.endsWith('.pkg'))
      );
    case 'macos-x64':
      return (
        find((n) => n.endsWith('.pkg') && (n.includes('x64') || n.includes('intel'))) ??
        find((n) => n.endsWith('.dmg') && n.includes('x64')) ??
        find((n) => n.endsWith('.pkg'))
      );
    case 'android-apk':
      return find((n) => n.endsWith('.apk'));
    case 'web-zip':
      return find((n) => n.endsWith('.zip') && (n.includes('web') || n.includes('static'))) ?? find((n) => n.endsWith('.zip'));
  }
}

export function getAutoUpdateCheckEnabled(): boolean {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_AUTO_CHECK_KEY);
    if (raw === null || raw === undefined) return true;
    return raw !== '0' && raw !== 'false';
  } catch {
    return true;
  }
}

export function setAutoUpdateCheckEnabled(enabled: boolean): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_AUTO_CHECK_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

export function getSkippedUpdateVersion(): string | null {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_SKIPPED_VERSION_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function setSkippedUpdateVersion(version: string | null): void {
  try {
    if (!version) {
      globalThis.localStorage?.removeItem(STORAGE_SKIPPED_VERSION_KEY);
    } else {
      globalThis.localStorage?.setItem(STORAGE_SKIPPED_VERSION_KEY, version.trim());
    }
  } catch {
    // ignore
  }
}

interface CachedReleasePayload {
  checkedAt: number;
  release: UpdateReleaseInfo;
}

function readCachedRelease(nowMs: number): CachedReleasePayload | null {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedReleasePayload>;
    if (
      typeof parsed.checkedAt !== 'number' ||
      nowMs - parsed.checkedAt > UPDATE_CACHE_TTL_MS ||
      !parsed.release?.version
    ) {
      return null;
    }
    return parsed as CachedReleasePayload;
  } catch {
    return null;
  }
}

function writeCachedRelease(payload: CachedReleasePayload): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // ignore
  }
}

const updateListeners = new Set<(result: UpdateCheckResult) => void>();

export function subscribeUpdateCheck(cb: (result: UpdateCheckResult) => void): () => void {
  updateListeners.add(cb);
  return () => updateListeners.delete(cb);
}

function notifyUpdateListeners(result: UpdateCheckResult): void {
  for (const cb of updateListeners) {
    try {
      cb(result);
    } catch {
      // ignore
    }
  }
}

export async function checkForAppUpdate(opts?: {
  force?: boolean;
  currentVersion?: string;
  platform?: UpdatePlatformTarget;
  fetchImpl?: typeof fetch;
  nowMs?: number;
}): Promise<UpdateCheckResult> {
  const nowMs = opts?.nowMs ?? Date.now();
  const currentVersion = opts?.currentVersion ?? getCurrentAppVersion();
  const platform = opts?.platform ?? detectPlatformTarget();

  if (!opts?.force) {
    const cached = readCachedRelease(nowMs);
    if (cached) {
      const hasUpdate = isNewerVersion(cached.release.version, currentVersion);
      const result: UpdateCheckResult = {
        status: hasUpdate ? 'update-available' : 'up-to-date',
        currentVersion,
        latestVersion: cached.release.version,
        hasUpdate,
        release: cached.release,
        recommendedAsset: pickRecommendedReleaseAsset(cached.release.assets, platform),
        platform,
        checkedAt: cached.checkedAt,
        fromCache: true,
      };
      notifyUpdateListeners(result);
      return result;
    }
  }

  const fetchFn = opts?.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
  if (!fetchFn) {
    return {
      status: 'error',
      currentVersion,
      latestVersion: null,
      hasUpdate: false,
      release: null,
      recommendedAsset: null,
      platform,
      checkedAt: nowMs,
      fromCache: false,
      errorMessage: 'Fetch API unavailable',
    };
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 8000) : null;

  try {
    const resp = await fetchFn(GITHUB_LATEST_RELEASE_URL, {
      headers: {
        Accept: 'application/vnd.github+json',
      },
      signal: controller?.signal,
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as {
      tag_name?: string;
      name?: string;
      html_url?: string;
      body?: string;
      published_at?: string;
      assets?: Array<{ name?: string; browser_download_url?: string; size?: number }>;
    };
    const tagName = typeof data.tag_name === 'string' ? data.tag_name.trim() : '';
    const parsed = parseSemVer(tagName);
    if (!parsed) {
      throw new Error('Invalid release tag');
    }
    const normalizedVersion = `${parsed.major}.${parsed.minor}.${parsed.patch}${parsed.prerelease ? `-${parsed.prerelease}` : ''}`;
    const assets: ReleaseAssetInfo[] = Array.isArray(data.assets)
      ? data.assets
          .filter(
            (a): a is { name: string; browser_download_url: string; size?: number } =>
              typeof a?.name === 'string' &&
              typeof a?.browser_download_url === 'string' &&
              /^https:\/\//i.test(a.browser_download_url),
          )
          .map((a) => ({
            name: a.name,
            downloadUrl: a.browser_download_url,
            size: typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : 0,
          }))
      : [];

    const release: UpdateReleaseInfo = {
      version: normalizedVersion,
      tagName: tagName || `v${normalizedVersion}`,
      name: (typeof data.name === 'string' && data.name.trim()) || `v${normalizedVersion}`,
      releaseUrl:
        typeof data.html_url === 'string' && /^https:\/\//i.test(data.html_url)
          ? data.html_url
          : GITHUB_RELEASES_PAGE_URL,
      publishedAt: typeof data.published_at === 'string' ? data.published_at : null,
      highlights: extractReleaseHighlights(data.body, 3),
      assets,
    };

    writeCachedRelease({ checkedAt: nowMs, release });
    const hasUpdate = isNewerVersion(release.version, currentVersion);
    const result: UpdateCheckResult = {
      status: hasUpdate ? 'update-available' : 'up-to-date',
      currentVersion,
      latestVersion: release.version,
      hasUpdate,
      release,
      recommendedAsset: pickRecommendedReleaseAsset(release.assets, platform),
      platform,
      checkedAt: nowMs,
      fromCache: false,
    };
    notifyUpdateListeners(result);
    return result;
  } catch (err) {
    const result: UpdateCheckResult = {
      status: 'error',
      currentVersion,
      latestVersion: null,
      hasUpdate: false,
      release: null,
      recommendedAsset: null,
      platform,
      checkedAt: nowMs,
      fromCache: false,
      errorMessage: err instanceof Error ? err.message : 'Update check failed',
    };
    notifyUpdateListeners(result);
    return result;
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
  }
}
