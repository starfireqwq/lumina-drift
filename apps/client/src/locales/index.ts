import type { Language, Translations } from './types';

export * from './types';

export type LanguagePreference = 'auto' | Language;
export const LANGUAGE_AUTO = 'auto';
export const LANGUAGE_STORAGE_KEY = 'atelier_language';

export interface LanguageOption {
  code: Language;
  label: string;
  nativeLabel: string;
}

export const SUPPORTED_LANGUAGES: LanguageOption[] = [
  { code: 'zh-TW', label: '繁體中文', nativeLabel: '繁體中文' },
  { code: 'zh-CN', label: '简体中文', nativeLabel: '简体中文' },
  { code: 'en-US', label: 'English (US)', nativeLabel: 'English (US)' },
  { code: 'ja-JP', label: '日本語', nativeLabel: '日本語' },
];

const SUPPORTED_LANGUAGE_SET = new Set<string>(SUPPORTED_LANGUAGES.map((item) => item.code));

export function isSupportedLanguage(value: unknown): value is Language {
  return typeof value === 'string' && SUPPORTED_LANGUAGE_SET.has(value);
}

/**
 * Dynamic per-locale loaders so Vite splits each dictionary into its own chunk
 * and only downloads the active language at startup.
 */
const localeLoaders: Record<Language, () => Promise<Translations>> = {
  'zh-TW': () => import('./zh-TW').then((m) => m.zhTW),
  'zh-CN': () => import('./zh-CN').then((m) => m.zhCN),
  'en-US': () => import('./en-US').then((m) => m.enUS),
  'ja-JP': () => import('./ja-JP').then((m) => m.jaJP),
};

const loadedLocales: Partial<Record<Language, Translations>> = {};
const inFlightLocales: Partial<Record<Language, Promise<Translations>>> = {};
let activeLanguage: Language | null = null;

/**
 * Minimal fallback strings for non-React services (zipSafeGuard, api) when
 * invoked in isolated unit tests before `preloadInitialLocale()` has run.
 * In the running app, `preloadInitialLocale()` populates `loadedLocales` before
 * React mounts, so `currentTranslations()` always returns the active dictionary.
 */
const FALLBACK_SYSTEM_TRANSLATIONS = {
  layers: {
    defaultRasterName: '圖層 {n}',
    defaultVectorName: '向量線稿 {n}',
    defaultGroupName: '圖層組 {n}',
  },
  server: {
    apiNotFound: 'Server API not found (HTTP 404). Check the server URL.',
    apiRequestFailed: 'Server request failed (HTTP {status}).',
    apiBadResponse: "Couldn't read the server's reply. Check the server URL.",
  },
  auth: {
    invalidServerUrl: "The server URL isn't valid.",
    serverIdentityUnverified: "Couldn't verify this server's identity.",
  },
  alerts: {
    zipSlipBlocked: 'The archive contains an unsafe path, such as a .. segment or an absolute path. Opening was stopped.',
    zipTooManyEntries: 'The archive contains more entries than the safety limit allows.',
    zipFileTooLarge: 'A file in the archive exceeds the 256 MB safety limit after extraction.',
    zipTotalTooLarge: 'The total extracted size exceeds this device’s safety limit.',
    zipInvalidArchive: 'The archive is malformed and could not be opened.',
  },
} as unknown as Translations;

export function resolveSystemLanguage(candidates?: readonly string[] | string | null): Language {
  const preferred = candidates === undefined && typeof navigator !== 'undefined'
    ? [...(navigator.languages ?? []), navigator.language]
    : typeof candidates === 'string' ? [candidates] : candidates ?? [];
  for (const tag of preferred) {
    if (!tag) continue;
    const [language, ...parts] = tag.trim().toLowerCase().replace(/_/g, '-').split('-');
    if (language === 'zh') {
      if (parts.includes('hans')) return 'zh-CN';
      if (parts.includes('hant')) return 'zh-TW';
      return parts[0] === 'cn' || parts[0] === 'sg' ? 'zh-CN' : 'zh-TW';
    }
    if (language === 'ja') return 'ja-JP';
    if (language === 'en') return 'en-US';
  }
  return 'en-US';
}

export function loadLanguagePreference(): LanguagePreference {
  try {
    const saved = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (isSupportedLanguage(saved)) return saved;
  } catch {
    // Storage may be unavailable.
  }
  return LANGUAGE_AUTO;
}

export function detectLanguage(): Language {
  const pref = loadLanguagePreference();
  return pref === LANGUAGE_AUTO ? resolveSystemLanguage() : pref;
}

/** Returns the cached dictionary if `lang` has already been loaded. */
export function getLoadedTranslations(lang: Language): Translations | undefined {
  return loadedLocales[lang];
}

/** Dynamically loads and caches a single locale dictionary (deduplicating concurrent calls). */
export function loadLocale(lang: Language): Promise<Translations> {
  const cached = loadedLocales[lang];
  if (cached) return Promise.resolve(cached);
  const pending = inFlightLocales[lang];
  if (pending) return pending;

  const request = localeLoaders[lang]()
    .then((dict) => {
      loadedLocales[lang] = dict;
      delete inFlightLocales[lang];
      return dict;
    })
    .catch((err) => {
      delete inFlightLocales[lang];
      throw err;
    });

  inFlightLocales[lang] = request;
  return request;
}

/** Loads all 4 locale dictionaries asynchronously (primarily for tools/tests). */
export async function loadAllLocales(): Promise<Record<Language, Translations>> {
  const [zhTW, zhCN, enUS, jaJP] = await Promise.all([
    loadLocale('zh-TW'),
    loadLocale('zh-CN'),
    loadLocale('en-US'),
    loadLocale('ja-JP'),
  ]);
  return {
    'zh-TW': zhTW,
    'zh-CN': zhCN,
    'en-US': enUS,
    'ja-JP': jaJP,
  };
}

export function getActiveLanguage(): Language {
  return activeLanguage ?? detectLanguage();
}

export function setActiveLanguage(lang: Language): void {
  activeLanguage = lang;
}

/** Preloads the active initial locale before React mounts so first paint has zero flicker. */
export async function preloadInitialLocale(lang?: Language): Promise<{ language: Language; t: Translations }> {
  const target = lang && isSupportedLanguage(lang) ? lang : detectLanguage();
  const t = await loadLocale(target);
  activeLanguage = target;
  return { language: target, t };
}

/** Strings for code outside React (services). Follows the active interface language. */
export function currentTranslations(): Translations {
  const preferred = activeLanguage ?? detectLanguage();
  const direct = loadedLocales[preferred];
  if (direct) return direct;
  const detected = loadedLocales[detectLanguage()];
  if (detected) return detected;
  for (const option of SUPPORTED_LANGUAGES) {
    const cached = loadedLocales[option.code];
    if (cached) return cached;
  }
  return FALLBACK_SYSTEM_TRANSLATIONS;
}
