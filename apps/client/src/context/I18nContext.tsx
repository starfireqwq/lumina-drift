import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  applyGlassOpacity,
  applyLuminaGlowSettings,
  applySurfaceStyle,
  applyTheme,
  detectSystemThemeBase,
  SYSTEM_LIGHT_QUERY,
  clampGlassOpacity,
  CustomThemeSettings,
  loadGlassOpacity,
  loadLuminaGlowSettings,
  loadSurfaceStyle,
  loadThemeSettings,
  LuminaGlowSettings,
  normalizeLuminaGlowSettings,
  resolveTheme,
  saveGlassOpacity,
  saveLuminaGlowSettings,
  saveSurfaceStyle,
  saveThemeSettings,
  SurfaceStyle,
  ThemeId,
} from '../theme/themes';
import {
  detectLanguage,
  loadLanguagePreference,
  resolveSystemLanguage,
  type LanguagePreference,
  getLoadedTranslations,
  LANGUAGE_STORAGE_KEY,
  loadLocale,
  setActiveLanguage,
  type Language,
  type Translations,
} from '../locales';

export type { Language, Translations };

function subscribeSystemTheme(update: () => void) {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  let media: MediaQueryList;
  try {
    media = window.matchMedia(SYSTEM_LIGHT_QUERY);
  } catch {
    return () => {};
  }
  if (!media) return () => {};
  if (media.addEventListener) {
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }
  media.addListener?.(update);
  return () => media.removeListener?.(update);
}

const noSubscription = () => () => {};
const defaultBase = () => 'dark' as const;

interface I18nContextType {
  language: Language;
  languagePreference: LanguagePreference;
  setLanguagePreference: (pref: LanguagePreference) => void;
  setLanguage: (lang: Language) => void;
  t: Translations;
  /** Light or dark family of the active theme (gray counts as dark). */
  theme: 'dark' | 'light';
  toggleTheme: () => void;
  setTheme: (theme: 'dark' | 'light') => void;
  themeId: ThemeId;
  setThemeId: (id: ThemeId) => void;
  customTheme: CustomThemeSettings;
  setCustomTheme: (custom: CustomThemeSettings) => void;
  surfaceStyle: SurfaceStyle;
  setSurfaceStyle: (surface: SurfaceStyle) => void;
  glassOpacity: number;
  setGlassOpacity: (opacity: number) => void;
  luminaGlowSettings: LuminaGlowSettings;
  setLuminaGlowSettings: (settings: LuminaGlowSettings) => void;
}

interface I18nProviderProps {
  children: React.ReactNode;
  initialLanguage?: Language;
  initialTranslations?: Translations;
}

interface LocaleState {
  language: Language;
  t: Translations | null;
}

const I18nContext = createContext<I18nContextType | undefined>(undefined);

export const I18nProvider: React.FC<I18nProviderProps> = ({
  children,
  initialLanguage,
  initialTranslations,
}) => {
  const [localeState, setLocaleState] = useState<LocaleState>(() => {
    const lang = initialLanguage ?? detectLanguage();
    const dict = initialTranslations ?? getLoadedTranslations(lang) ?? null;
    if (dict) setActiveLanguage(lang);
    return { language: lang, t: dict };
  });
  const [languagePreference, setPreference] = useState(loadLanguagePreference);
  const requestSeqRef = useRef(0);

  const [themeState, setThemeState] = useState(loadThemeSettings);
  const { id: themeId, custom: customTheme } = themeState;
  const systemBase = useSyncExternalStore(
    themeId === 'system' ? subscribeSystemTheme : noSubscription,
    themeId === 'system' ? detectSystemThemeBase : defaultBase,
    defaultBase,
  );
  const theme: 'dark' | 'light' = resolveTheme(themeId, customTheme, systemBase).base === 'light' ? 'light' : 'dark';
  const [surfaceStyle, setSurfaceStyleState] = useState<SurfaceStyle>(loadSurfaceStyle);
  const [glassOpacity, setGlassOpacityState] = useState<number>(loadGlassOpacity);
  const [luminaGlowSettings, setLuminaGlowState] = useState<LuminaGlowSettings>(loadLuminaGlowSettings);

  // Fallback async hydration when I18nProvider is mounted without preloaded initialTranslations.
  useEffect(() => {
    if (localeState.t) return;
    const seq = ++requestSeqRef.current;
    const target = localeState.language;
    void loadLocale(target).then((loaded) => {
      if (requestSeqRef.current !== seq) return;
      setActiveLanguage(target);
      setLocaleState({ language: target, t: loaded });
    }).catch((err) => {
      console.error(`[i18n] Failed to load initial locale "${target}":`, err);
    });
  }, [localeState.language, localeState.t]);

  const activateLanguage = useCallback((lang: Language) => {
    const cached = getLoadedTranslations(lang);
    if (cached) {
      requestSeqRef.current += 1;
      setActiveLanguage(lang);
      setLocaleState({ language: lang, t: cached });
      return;
    }

    const seq = ++requestSeqRef.current;
    void loadLocale(lang).then((loaded) => {
      if (requestSeqRef.current !== seq) return;
      setActiveLanguage(lang);
      setLocaleState({ language: lang, t: loaded });
    }).catch((err) => {
      console.error(`[i18n] Failed to load locale "${lang}":`, err);
    });
  }, []);

  const setLanguagePreference = useCallback((pref: LanguagePreference) => {
    try {
      localStorage.setItem(LANGUAGE_STORAGE_KEY, pref);
    } catch {
      // Keep the selection for this session when storage is unavailable.
    }
    setPreference(pref);
    activateLanguage(pref === 'auto' ? resolveSystemLanguage() : pref);
  }, [activateLanguage]);

  useEffect(() => {
    if (languagePreference !== 'auto' || typeof window === 'undefined') return;
    const update = () => activateLanguage(resolveSystemLanguage());
    window.addEventListener('languagechange', update);
    return () => window.removeEventListener('languagechange', update);
  }, [languagePreference, activateLanguage]);

  const setThemeId = (id: ThemeId) => setThemeState((prev) => ({ ...prev, id }));
  const setCustomTheme = (custom: CustomThemeSettings) => setThemeState({ id: 'custom', custom });
  const setTheme = (newTheme: 'dark' | 'light') => setThemeId(newTheme);
  const toggleTheme = () => setThemeId(theme === 'dark' ? 'light' : 'dark');
  const setSurfaceStyle = (surface: SurfaceStyle) => setSurfaceStyleState(surface);
  const setGlassOpacity = (opacity: number) => setGlassOpacityState(clampGlassOpacity(opacity));
  const setLuminaGlowSettings = (settings: LuminaGlowSettings) => setLuminaGlowState(normalizeLuminaGlowSettings(settings));

  // Layout effect: the theme is on the page in the same commit (the animated switch snapshots right after it)
  useLayoutEffect(() => {
    applyTheme(themeId, customTheme, undefined, systemBase);
  }, [themeId, customTheme, systemBase]);

  useLayoutEffect(() => {
    saveThemeSettings(themeId, customTheme);
  }, [themeId, customTheme]);

  useLayoutEffect(() => {
    applySurfaceStyle(surfaceStyle);
    saveSurfaceStyle(surfaceStyle);
  }, [surfaceStyle]);

  useLayoutEffect(() => {
    applyGlassOpacity(glassOpacity);
    saveGlassOpacity(glassOpacity);
  }, [glassOpacity]);

  useLayoutEffect(() => {
    applyLuminaGlowSettings(luminaGlowSettings);
    saveLuminaGlowSettings(luminaGlowSettings);
  }, [luminaGlowSettings]);

  if (!localeState.t) {
    return null;
  }

  const value: I18nContextType = {
    language: localeState.language,
    languagePreference,
    setLanguagePreference,
    setLanguage: setLanguagePreference,
    t: localeState.t,
    theme,
    toggleTheme,
    setTheme,
    themeId,
    setThemeId,
    customTheme,
    setCustomTheme,
    surfaceStyle,
    setSurfaceStyle,
    glassOpacity,
    setGlassOpacity,
    luminaGlowSettings,
    setLuminaGlowSettings,
  };

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export const useI18n = (): I18nContextType => {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within an I18nProvider');
  }
  return ctx;
};
