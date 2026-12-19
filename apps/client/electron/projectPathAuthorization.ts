import path from 'node:path';

const MAX_AUTHORIZED_PROJECT_PATHS = 500;
const PROJECT_EXTENSIONS = new Set(['.lumina', '.luminaproj', '.psd', '.ora']);

export function normalizeProjectPathKey(filePath: string): string {
  const resolvedPath = path.resolve(filePath);
  return process.platform === 'win32' ? resolvedPath.toLowerCase() : resolvedPath;
}

export function getAuthorizedProjectPathKey(filePath: unknown): string | undefined {
  if (typeof filePath !== 'string' || filePath.includes('\0') || !path.isAbsolute(filePath)) return;

  const key = normalizeProjectPathKey(filePath);
  if (PROJECT_EXTENSIONS.has(path.extname(key).toLowerCase())) return key;
  // 動畫專案資料夾 is named by its project.json
  if (path.basename(key).toLowerCase() === 'project.json') return key;
}

function rememberProjectPath(paths: Set<string>, key: string): void {
  paths.delete(key);
  paths.add(key);
  if (paths.size > MAX_AUTHORIZED_PROJECT_PATHS) {
    const oldest = paths.values().next();
    if (!oldest.done) paths.delete(oldest.value);
  }
}

export function parseAuthorizedProjectPaths(json: string): Set<string> {
  const paths = new Set<string>();
  let entries: unknown;
  try {
    entries = JSON.parse(json);
  } catch {
    return paths;
  }
  if (!Array.isArray(entries)) return paths;

  for (const entry of entries) {
    const key = getAuthorizedProjectPathKey(entry);
    if (key !== undefined) rememberProjectPath(paths, key);
  }
  return paths;
}

export function addAuthorizedProjectPath(paths: ReadonlySet<string>, filePath: unknown): Set<string> | undefined {
  const key = getAuthorizedProjectPathKey(filePath);
  if (key === undefined) return;

  const updated = new Set(paths);
  rememberProjectPath(updated, key);
  return updated;
}
