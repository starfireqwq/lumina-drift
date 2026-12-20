/**
 * P1 rolling autosave: every background backup is its own timestamped file next to the others of
 * the same picture, and only the newest AUTOSAVE_KEEP of them are kept.
 *
 *   <title>_<id>.autosave.lumina                 (the name the renderer asks for; also older backups)
 *   <title>_<id>.autosave-20261207-153012.lumina (what is written)
 *
 * Pure string logic so the main process and tests share it.
 */
export const AUTOSAVE_KEEP = 5;

/**
 * An animation project's autosave is one folder (same layout as a project folder), rewritten in
 * place shot by shot: `<title>_<id>.autosave-project/`
 */
export const AUTOSAVE_PROJECT_SUFFIX = '.autosave-project';

/** The picture a project autosave folder belongs to, or null */
export function autoSaveProjectStem(name: string): string | null {
  return name.toLowerCase().endsWith(AUTOSAVE_PROJECT_SUFFIX) && name.length > AUTOSAVE_PROJECT_SUFFIX.length
    ? name.slice(0, -AUTOSAVE_PROJECT_SUFFIX.length)
    : null;
}

const BASE_SUFFIX = '.autosave.lumina';
const VERSION_RE = /^(.+)\.autosave-(\d{8})-(\d{6})(?:-(\d{1,3}))?\.lumina$/i;

export interface AutoSaveVersionInfo {
  fileName: string;
  /** `<title>_<id>`: the picture the backup belongs to */
  stem: string;
  /** Saved at (local time), ms since epoch; NaN for the legacy single-file name */
  at: number;
  legacy: boolean;
}

/** The picture a backup name belongs to, or null when it is not an autosave file */
export function autoSaveStem(fileName: string): string | null {
  const m = VERSION_RE.exec(fileName);
  if (m) return m[1];
  return fileName.toLowerCase().endsWith(BASE_SUFFIX) ? fileName.slice(0, -BASE_SUFFIX.length) : null;
}

/** `<stem>.autosave-yyyymmdd-hhmmss.lumina` (local time); `seq` breaks ties within the same second */
export function versionedAutoSaveName(baseFileName: string, at: Date, seq = 0): string | null {
  const stem = autoSaveStem(baseFileName);
  if (!stem) return null;
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const stamp = `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
  return `${stem}.autosave-${stamp}${seq > 0 ? `-${seq}` : ''}.lumina`;
}

/**
 * The name for a new backup: past every backup of the same picture saved in the same second, so a
 * pruned name is never reused (a reused one would sort as the oldest and be pruned right away)
 */
export function nextAutoSaveName(baseFileName: string, at: Date, existing: readonly string[]): string | null {
  const first = versionedAutoSaveName(baseFileName, at, 0);
  if (!first) return null;
  const prefix = first.slice(0, -'.lumina'.length);
  let seq = -1;
  for (const name of existing) {
    if (name === first) seq = Math.max(seq, 0);
    else if (name.startsWith(`${prefix}-`)) {
      const m = /-(\d{1,3})\.lumina$/i.exec(name);
      if (m) seq = Math.max(seq, Number(m[1]));
    }
  }
  return seq < 0 ? first : versionedAutoSaveName(baseFileName, at, Math.min(999, seq + 1));
}

export function parseAutoSaveName(fileName: string, mtimeMs = NaN): AutoSaveVersionInfo | null {
  const m = VERSION_RE.exec(fileName);
  if (m) {
    const d = m[2];
    const t = m[3];
    const at = new Date(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +t.slice(0, 2), +t.slice(2, 4), +t.slice(4, 6), Number(m[4] ?? 0)).getTime();
    return { fileName, stem: m[1], at, legacy: false };
  }
  const stem = autoSaveStem(fileName);
  return stem ? { fileName, stem, at: mtimeMs, legacy: true } : null;
}

/**
 * Which files to delete so a picture keeps only its newest `keep` backups (legacy single files count
 * as the oldest). Other pictures' files are never touched.
 */
export function planAutoSavePrune(
  files: ReadonlyArray<{ fileName: string; mtimeMs?: number }>,
  stem: string,
  keep = AUTOSAVE_KEEP,
): string[] {
  const mine = files
    .map((f) => parseAutoSaveName(f.fileName, f.mtimeMs ?? NaN))
    .filter((v): v is AutoSaveVersionInfo => v !== null && v.stem === stem);
  mine.sort((a, b) => {
    if (a.legacy !== b.legacy) return a.legacy ? 1 : -1;
    return (Number.isFinite(b.at) ? b.at : 0) - (Number.isFinite(a.at) ? a.at : 0) || b.fileName.localeCompare(a.fileName);
  });
  return mine.slice(Math.max(0, keep)).map((v) => v.fileName);
}

/** Newest first; the list the restore window shows */
export function sortAutoSaveVersions<T extends { at: number; fileName: string }>(list: readonly T[]): T[] {
  return [...list].sort((a, b) => (Number.isFinite(b.at) ? b.at : 0) - (Number.isFinite(a.at) ? a.at : 0) || b.fileName.localeCompare(a.fileName));
}
