export type ProjectSaveFormat = 'lumina' | 'luminaproj' | 'psd' | 'ora';

export function detectProjectSaveFormat(filePath?: string | null): ProjectSaveFormat {
  if (filePath && /\.psd$/i.test(filePath)) return 'psd';
  if (filePath && /\.ora$/i.test(filePath)) return 'ora';
  if (filePath && /\.luminaproj$/i.test(filePath)) return 'luminaproj';
  // 動畫專案資料夾 (desktop) is named by its project.json
  if (filePath && /(^|[\\/])project\.json$/i.test(filePath)) return 'luminaproj';
  return 'lumina';
}

export type SupportedProjectFormat = Exclude<ProjectSaveFormat, 'luminaproj'> | 'kra' | 'clip' | 'svg' | 'procreate' | 'xdts-zip';

export const PROJECT_FILE_EXT_RE = /\.(luminaproj|lumina|psd|kra|clip|svg|ora|procreate)$/i;

export function isSupportedProjectFileName(name: string | null | undefined): boolean {
  return Boolean(name && PROJECT_FILE_EXT_RE.test(name.trim()));
}

export function detectProjectFormatFromName(name: string | null | undefined): SupportedProjectFormat | null {
  if (!name) return null;
  const lower = name.trim().toLowerCase();
  if (lower.endsWith('.lumina') || lower.endsWith('.luminaproj')) return 'lumina';
  if (/(^|[\\/])project\.json$/.test(lower)) return 'lumina';
  if (lower.endsWith('.psd')) return 'psd';
  if (lower.endsWith('.kra')) return 'kra';
  if (lower.endsWith('.clip')) return 'clip';
  if (lower.endsWith('.svg')) return 'svg';
  if (lower.endsWith('.ora')) return 'ora';
  if (lower.endsWith('.procreate')) return 'procreate';
  return null;
}

export function detectProjectFormatFromMagicBytes(
  bytes: Uint8Array,
): Exclude<SupportedProjectFormat, 'lumina' | 'kra' | 'ora' | 'procreate' | 'xdts-zip'> | 'zip' | null {
  if (bytes[0] === 0x38 && bytes[1] === 0x42 && bytes[2] === 0x50 && bytes[3] === 0x53) return 'psd';
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return 'zip';
  if (bytes[0] === 0x43 && bytes[1] === 0x53 && bytes[2] === 0x46 && bytes[3] === 0x43
    && bytes[4] === 0x48 && bytes[5] === 0x55 && bytes[6] === 0x4e && bytes[7] === 0x4b) return 'clip';

  const source = new TextDecoder().decode(bytes.subarray(0, 4096)).trimStart();
  const svgTagIndex = source.search(/<svg(?=[\s/>])/i);
  if (svgTagIndex === 0 || (svgTagIndex > 0 && /^<\?xml(?=[\s?])/i.test(source))) return 'svg';
  return null;
}

export interface ZipEntryInspectable {
  file(path: string): { async(type: 'string'): Promise<string> } | null;
  files: Record<string, unknown>;
}

export async function detectProjectFormatFromZip(
  zip: ZipEntryInspectable,
): Promise<'kra' | 'lumina' | 'ora' | 'procreate' | null> {
  if (zip.file('maindoc.xml')) return 'kra';
  if (zip.file('project.json')) return 'lumina';
  if (zip.file('stack.xml')) return 'ora';

  const mimetype = zip.file('mimetype');
  if (mimetype && (await mimetype.async('string').catch(() => '')).trim() === 'image/openraster') return 'ora';
  if (zip.file('Document.archive') || zip.file('QuickLook/Thumbnail.png')) return 'procreate';
  return null;
}
