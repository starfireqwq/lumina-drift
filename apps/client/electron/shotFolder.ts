import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { computeCrc32 } from './luminaZipNative';

/**
 * 動畫專案資料夾: the desktop app keeps a multi-shot project as a plain folder with the same layout
 * as a packed `.luminaproj` (project.json + shots/<id>/ + shared/ + snapshots/ + preview.png). Saving rewrites only
 * the shot folders whose content changed (each one via a temporary folder that then replaces it), and a
 * lock file keeps a second Lumina window from writing the same folder.
 */
export const SHOT_FOLDER_JSON = 'project.json';
export const SHOT_FOLDER_LOCK = '.lumina-lock';
export const SHOT_FOLDER_DIGESTS = '.lumina-digests.json';
const GROUP_DIR_RE = /^(shots\/[A-Za-z0-9_-]{1,80}|shared|snapshots)\/$/;
const LOCK_STALE_MS = 24 * 60 * 60 * 1000;

export function isShotFolderProjectPath(filePath: string | null | undefined): boolean {
  return Boolean(filePath && path.basename(filePath).toLowerCase() === SHOT_FOLDER_JSON);
}

export function isSafeGroupDir(dir: string): boolean {
  return GROUP_DIR_RE.test(dir);
}

/** A file path inside one shot folder: relative, `/`-separated, no `..`, no characters Windows refuses */
export function isSafeRelPath(rel: string): boolean {
  if (!rel || rel.length > 400 || rel.startsWith('/')) return false;
  return rel.split('/').every((seg) => seg.length > 0 && seg !== '.' && seg !== '..' && !/[\\:*?"<>|\0]/.test(seg));
}

export async function isShotProjectFolder(dir: string): Promise<boolean> {
  try {
    const raw = JSON.parse(await fs.promises.readFile(path.join(dir, SHOT_FOLDER_JSON), 'utf8'));
    return raw?.format === 'lumina-drift-shot-project';
  } catch {
    return false;
  }
}

/** A folder the save dialog may use: missing, empty, or already a project folder */
export async function checkShotFolderTarget(dir: string): Promise<'ok' | 'not-project-folder'> {
  const stat = await fs.promises.stat(dir).catch(() => null);
  if (!stat) return 'ok';
  if (!stat.isDirectory()) return 'not-project-folder';
  const entries = await fs.promises.readdir(dir);
  if (!entries.length || await isShotProjectFolder(dir)) return 'ok';
  return 'not-project-folder';
}

export interface ShotFolderLock { pid: number; host: string; at: number }

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

/** Who else holds the folder, if anyone (a lock left by a closed app or one older than a day doesn't count) */
export async function otherShotFolderLock(dir: string, self = { pid: process.pid, host: os.hostname() }, now = Date.now()): Promise<ShotFolderLock | null> {
  let lock: ShotFolderLock;
  try {
    lock = JSON.parse(await fs.promises.readFile(path.join(dir, SHOT_FOLDER_LOCK), 'utf8'));
  } catch {
    return null;
  }
  if (!lock || typeof lock.pid !== 'number') return null;
  if (lock.host === self.host && lock.pid === self.pid) return null;
  if (now - (lock.at || 0) > LOCK_STALE_MS) return null;
  if (lock.host === self.host && !processAlive(lock.pid)) return null;
  return lock;
}

export async function writeShotFolderLock(dir: string): Promise<void> {
  const lock: ShotFolderLock = { pid: process.pid, host: os.hostname(), at: Date.now() };
  await fs.promises.writeFile(path.join(dir, SHOT_FOLDER_LOCK), JSON.stringify(lock));
}

export async function releaseShotFolderLock(dir: string): Promise<void> {
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(dir, SHOT_FOLDER_LOCK), 'utf8')) as ShotFolderLock;
    if (lock.pid === process.pid && lock.host === os.hostname()) fs.unlinkSync(path.join(dir, SHOT_FOLDER_LOCK));
  } catch {
    // already gone
  }
}

export async function readShotFolderDigests(dir: string): Promise<Record<string, string>> {
  try {
    const raw = JSON.parse(await fs.promises.readFile(path.join(dir, SHOT_FOLDER_DIGESTS), 'utf8'));
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw ?? {})) {
      if (isSafeGroupDir(k) && typeof v === 'string' && await fs.promises.stat(path.join(dir, k)).then((s) => s.isDirectory(), () => false)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

async function writeFileAtomic(target: string, data: Uint8Array | string): Promise<void> {
  const tmp = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const handle = await fs.promises.open(tmp, 'w');
  try {
    await handle.writeFile(typeof data === 'string' ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.promises.rename(tmp, target).catch(async (err) => {
    await fs.promises.unlink(tmp).catch(() => {});
    throw err;
  });
}

export interface ShotFolderWrite {
  projectJson: string;
  previewPng?: Uint8Array;
  /** Shot folders whose content changed, each written whole */
  groups: Array<{ dir: string; digest: string; files: Array<{ path: string; data: Uint8Array }> }>;
  /** Every shot folder the project still has (changed or not); other ones are removed */
  keepDirs: string[];
  /** Digests of the unchanged folders, carried over */
  digests: Record<string, string>;
}

export async function writeShotFolder(dir: string, req: ShotFolderWrite): Promise<void> {
  for (const g of req.groups) {
    if (!isSafeGroupDir(g.dir)) throw new Error(`Bad shot folder: ${g.dir}`);
    for (const f of g.files) if (!isSafeRelPath(f.path)) throw new Error(`Bad file path: ${f.path}`);
  }
  if (!req.keepDirs.every(isSafeGroupDir)) throw new Error('Bad shot folder list');
  const written = new Set(req.groups.map((g) => g.dir));
  for (const keep of req.keepDirs) {
    if (written.has(keep)) continue;
    const ok = await fs.promises.stat(path.join(dir, keep)).then((s) => s.isDirectory(), () => false);
    if (!ok) throw new Error(`Missing shot folder: ${keep}`);
  }
  await fs.promises.mkdir(path.join(dir, 'shots'), { recursive: true });

  for (const g of req.groups) {
    const finalDir = path.join(dir, g.dir);
    const tag = `${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
    const tmpDir = `${finalDir.replace(/[\\/]$/, '')}.tmp-${tag}`;
    const oldDir = `${finalDir.replace(/[\\/]$/, '')}.old-${tag}`;
    await fs.promises.mkdir(tmpDir, { recursive: true });
    try {
      for (const f of g.files) {
        const target = path.join(tmpDir, ...f.path.split('/'));
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        await fs.promises.writeFile(target, Buffer.from(f.data.buffer, f.data.byteOffset, f.data.byteLength));
      }
      const hadOld = await fs.promises.stat(finalDir).then(() => true, () => false);
      if (hadOld) await fs.promises.rename(finalDir, oldDir);
      try {
        await fs.promises.rename(tmpDir, finalDir);
      } catch (err) {
        if (hadOld) await fs.promises.rename(oldDir, finalDir).catch(() => {});
        throw err;
      }
      if (hadOld) await fs.promises.rm(oldDir, { recursive: true, force: true });
    } catch (err) {
      await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  }

  if (req.previewPng) {
    await writeFileAtomic(path.join(dir, 'preview.png'), req.previewPng);
    await writeWindowsFolderThumbnail(dir).catch(() => {});
  }
  await writeFileAtomic(path.join(dir, SHOT_FOLDER_JSON), req.projectJson);
  const digests: Record<string, string> = {};
  for (const keep of req.keepDirs) {
    const fresh = req.groups.find((g) => g.dir === keep);
    const digest = fresh ? fresh.digest : req.digests[keep];
    if (digest) digests[keep] = digest;
  }
  await writeFileAtomic(path.join(dir, SHOT_FOLDER_DIGESTS), JSON.stringify(digests));

  // Shots deleted from the project, and leftovers of an interrupted save
  const keep = new Set(req.keepDirs.map((d) => d.replace(/\/$/, '')));
  for (const name of await fs.promises.readdir(path.join(dir, 'shots')).catch(() => [] as string[])) {
    const rel = `shots/${name}`;
    if (keep.has(rel)) continue;
    if (/^[A-Za-z0-9_-]{1,80}(\.(tmp|old)-[A-Za-z0-9-]+)?$/.test(name)) {
      await fs.promises.rm(path.join(dir, 'shots', name), { recursive: true, force: true }).catch(() => {});
    }
  }
  if (!keep.has('shared')) await fs.promises.rm(path.join(dir, 'shared'), { recursive: true, force: true }).catch(() => {});
  // Only the folder this app made
  if (!keep.has('snapshots') && await fs.promises.stat(path.join(dir, 'snapshots', 'snapshots', 'index.json')).then(() => true, () => false)) {
    await fs.promises.rm(path.join(dir, 'snapshots'), { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * On Windows, configure desktop.ini so File Explorer displays preview.png as the folder thumbnail.
 * Best-effort: never fails saving and is excluded from listShotFolderFiles/ZIP packing.
 */
async function writeWindowsFolderThumbnail(dir: string): Promise<void> {
  if (process.platform !== 'win32') return;
  const iniPath = path.join(dir, 'desktop.ini');
  const iniContent = '[ViewState]\r\nMode=\r\nVid=\r\nFolderType=Pictures\r\nLogo=preview.png\r\n';
  await writeFileAtomic(iniPath, iniContent);
  const runAttrib = (args: string[]) => new Promise<void>((resolve) => {
    execFile('attrib', args, { windowsHide: true }, () => resolve());
  });
  await runAttrib(['+s', '+h', iniPath]);
  await runAttrib(['+r', dir]);
}

/** Every project file under the folder (not the lock, digests, or temporary folders), `/`-separated */
export async function listShotFolderFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string) => {
    for (const entry of await fs.promises.readdir(path.join(dir, rel), { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (/\.(tmp|old)-[A-Za-z0-9-]+$/.test(entry.name)) continue;
        if (!rel && entry.name !== 'shots' && entry.name !== 'shared' && entry.name !== 'snapshots') continue;
        await walk(childRel);
      } else if (entry.isFile()) {
        if (!rel && entry.name !== SHOT_FOLDER_JSON && entry.name !== 'preview.png') continue;
        if (/\.tmp$/.test(entry.name)) continue;
        out.push(childRel);
      }
    }
  };
  await walk('');
  return out;
}

/** The folder as one uncompressed ZIP (the packed `.luminaproj` layout), so opening it reuses the file path */
export async function zipShotFolder(dir: string): Promise<Uint8Array> {
  const files = await listShotFolderFiles(dir);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const rel of files) {
    const data = await fs.promises.readFile(path.join(dir, ...rel.split('/')));
    const name = Buffer.from(rel, 'utf8');
    const crc = computeCrc32(data);
    if (data.length >= 0xffffffff || offset >= 0xffffffff) throw new Error('Project folder is too large to open as one file');
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(10, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8); local.writeUInt32LE(0, 10); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28); name.copy(local, 30);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(10, 6);
    central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(0, 10); central.writeUInt32LE(0, 12);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42); name.copy(central, 46);
    locals.push(local, data);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  const buf = Buffer.concat([...locals, cd, end]);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}
