/**
 * Static barrel of all 4 locale dictionaries.
 *
 * IMPORTANT: Intended ONLY for Node.js verification scripts and unit tests
 * (e.g. `i18n-coverage.check.ts`, `ui-logic.check.ts`). Never import this file
 * from browser/Electron application code (`apps/client/src/**`), or all four
 * locale bundles will be pulled back into the initial JS chunk.
 */
import type { Language, Translations } from './types';
import { zhTW } from './zh-TW';
import { zhCN } from './zh-CN';
import { enUS } from './en-US';
import { jaJP } from './ja-JP';

export * from './types';
export { SUPPORTED_LANGUAGES, LANGUAGE_STORAGE_KEY } from './index';
export { zhTW, zhCN, enUS, jaJP };

export const translations: Record<Language, Translations> = {
  'zh-TW': zhTW,
  'zh-CN': zhCN,
  'en-US': enUS,
  'ja-JP': jaJP,
};
