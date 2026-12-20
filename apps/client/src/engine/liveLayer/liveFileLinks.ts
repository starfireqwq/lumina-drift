/**
 * Linked image files (第四批 外部檔案圖層).
 *
 * Where the browser has the File System Access API (Chrome, Edge, the desktop app) the picked
 * file's handle is kept in IndexedDB on this computer only, per canvas and layer, and the file is
 * re-read when its modification time changes. The full path never goes into the project: the
 * recipe keeps only the file name and a content fingerprint. Elsewhere (Android, Firefox, Safari)
 * the picture is imported once and the layer says it cannot follow the file.
 */

const DB_NAME = 'lumina-live-links';
const STORE = 'handles';

type Handle = FileSystemFileHandle & {
  queryPermission?: (opts: { mode: 'read' }) => Promise<PermissionState>;
  requestPermission?: (opts: { mode: 'read' }) => Promise<PermissionState>;
};

export const LINKABLE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

export function canFollowFiles(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as { showOpenFilePicker?: unknown }).showOpenFilePicker === 'function'
    && typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  try {
    const db = await openDb();
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return undefined;
  }
}

const linkKey = (canvasId: string, layerId: string) => `${canvasId}:${layerId}`;

export function saveLinkHandle(canvasId: string, layerId: string, handle: FileSystemFileHandle) {
  return withStore('readwrite', (s) => s.put(handle, linkKey(canvasId, layerId)));
}

export function forgetLinkHandle(canvasId: string, layerId: string) {
  return withStore('readwrite', (s) => s.delete(linkKey(canvasId, layerId)));
}

export async function loadLinkHandle(canvasId: string, layerId: string): Promise<Handle | null> {
  const handle = await withStore<Handle>('readonly', (s) => s.get(linkKey(canvasId, layerId)) as IDBRequest<Handle>);
  return handle ?? null;
}

/** Asks for an image: a handle that can be read again where possible, else just the file */
export async function pickLinkedImage(): Promise<{ file: File; handle: FileSystemFileHandle | null } | null> {
  const picker = (window as unknown as {
    showOpenFilePicker?: (opts: unknown) => Promise<FileSystemFileHandle[]>;
  }).showOpenFilePicker;
  if (picker && canFollowFiles()) {
    try {
      const [handle] = await picker({
        multiple: false,
        types: [{ description: 'Images', accept: { 'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'], 'image/webp': ['.webp'] } }],
      });
      return handle ? { file: await handle.getFile(), handle } : null;
    } catch {
      return null; // cancelled
    }
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = LINKABLE_TYPES.join(',');
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      resolve(file ? { file, handle: null } : null);
    }, { once: true });
    input.addEventListener('cancel', () => resolve(null), { once: true });
    input.click();
  });
}

export type LinkRead =
  | { ok: true; file: File }
  | { ok: false; reason: 'missing' | 'permission' | 'unsupported' };

/** The linked file as it is now; `ask` may show the browser's permission prompt (needs a click) */
export async function readLinkedFile(canvasId: string, layerId: string, ask = false): Promise<LinkRead> {
  if (!canFollowFiles()) return { ok: false, reason: 'unsupported' };
  const handle = await loadLinkHandle(canvasId, layerId);
  if (!handle) return { ok: false, reason: 'missing' };
  try {
    let state = (await handle.queryPermission?.({ mode: 'read' })) ?? 'granted';
    if (state === 'prompt' && ask) state = (await handle.requestPermission?.({ mode: 'read' })) ?? 'denied';
    if (state !== 'granted') return { ok: false, reason: 'permission' };
    return { ok: true, file: await handle.getFile() };
  } catch {
    return { ok: false, reason: 'missing' };
  }
}

/** Short content fingerprint (hex) of a file */
export async function fileContentHash(file: Blob): Promise<string> {
  const bytes = await file.arrayBuffer();
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest).slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // FNV-1a fallback
  let h = 0x811c9dc5;
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i++) h = Math.imul(h ^ view[i], 0x01000193);
  return (h >>> 0).toString(16);
}
