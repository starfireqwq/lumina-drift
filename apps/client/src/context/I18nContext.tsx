import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  applyGlassOpacity,
  applyLuminaGlowSettings,
  applySurfaceStyle,
  applyTheme,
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
  getLoadedTranslations,
  LANGUAGE_STORAGE_KEY,
  loadLocale,
  setActiveLanguage,
  type Language,
  type Translations,
} from '../locales';

export type { Language, Translations };

interface I18nContextType {
  language: Language;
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
  const requestSeqRef = useRef(0);

  const [themeState, setThemeState] = useState(loadThemeSettings);
  const { id: themeId, custom: customTheme } = themeState;
  const theme: 'dark' | 'light' = resolveTheme(themeId, customTheme).base === 'light' ? 'light' : 'dark';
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

  const setLanguage = useCallback((lang: Language) => {
    try {
      localStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
    } catch {
      // ignore storage quota/privacy mode errors
    }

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

  const setThemeId = (id: ThemeId) => setThemeState((prev) => ({ ...prev, id }));
  const setCustomTheme = (custom: CustomThemeSettings) => setThemeState({ id: 'custom', custom });
  const setTheme = (newTheme: 'dark' | 'light') => setThemeId(newTheme);
  const toggleTheme = () => setThemeId(theme === 'dark' ? 'light' : 'dark');
  const setSurfaceStyle = (surface: SurfaceStyle) => setSurfaceStyleState(surface);
  const setGlassOpacity = (opacity: number) => setGlassOpacityState(clampGlassOpacity(opacity));
  const setLuminaGlowSettings = (settings: LuminaGlowSettings) => setLuminaGlowState(normalizeLuminaGlowSettings(settings));

  // Layout effect: the theme is on the page in the same commit (the animated switch snapshots right after it)
  useLayoutEffect(() => {
    applyTheme(themeId, customTheme);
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
    setLanguage,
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
