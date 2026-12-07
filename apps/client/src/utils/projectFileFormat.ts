export type ProjectSaveFormat = 'lumina' | 'psd';

export function detectProjectSaveFormat(filePath?: string | null): ProjectSaveFormat {
  return filePath && /\.psd$/i.test(filePath) ? 'psd' : 'lumina';
}

export type SupportedProjectFormat = 'lumina' | 'psd' | 'kra' | 'clip' | 'svg' | 'xdts-zip';

export const PROJECT_FILE_EXT_RE = /\.(lumina|psd|kra|clip|svg)$/i;

export function isSupportedProjectFileName(name: string | null | undefined): boolean {
  return Boolean(name && PROJECT_FILE_EXT_RE.test(name.trim()));
}

export function detectProjectFormatFromName(name: string | null | undefined): SupportedProjectFormat | null {
  if (!name) return null;
  const lower = name.trim().toLowerCase();
  if (lower.endsWith('.lumina')) return 'lumina';
  if (lower.endsWith('.psd')) return 'psd';
  if (lower.endsWith('.kra')) return 'kra';
  if (lower.endsWith('.clip')) return 'clip';
  if (lower.endsWith('.svg')) return 'svg';
  return null;
}
