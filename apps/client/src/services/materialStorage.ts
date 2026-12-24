import type { MaterialFolder, MaterialItem } from './materialLibrary';

/**
 * Where the painter's own materials are kept: the pictures by themselves, so the library opens with
 * small thumbnails only. Until 1.8.7 everything shared about 5 MB of localStorage, and what did not
 * fit was lost at the next start without a word.
 */
const DB_NAME = 'lumina_materials';
const REFERENCE = 'lumina-material:';
/** Smaller pictures stay in the record */
const INLINE_CHARS = 8192;
const THUMBNAIL_SIDE = 192;

let opening: Promise<IDBDatabase> | null = null;

function database(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') throw new Error('No IndexedDB');
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      for (const name of ['items', 'images', 'meta']) request.result.createObjectStore(name);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  opening.catch(() => { opening = null; });
  return opening;
}

const valueOf = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export async function readMaterials(): Promise<{ items: MaterialItem[]; folders: MaterialFolder[] }> {
  const tx = (await database()).transaction(['items', 'meta'], 'readonly');
  const [items, folders] = await Promise.all([
    valueOf(tx.objectStore('items').getAll() as IDBRequest<MaterialItem[]>),
    valueOf(tx.objectStore('meta').get('folders') as IDBRequest<MaterialFolder[] | undefined>),
  ]);
  return { items: items.sort((a, b) => b.createdAt - a.createdAt), folders: folders ?? [] };
}

export interface MaterialChanges {
  put: Array<{ item: MaterialItem; image: string | null }>;
  remove: string[];
  folders?: MaterialFolder[];
}

export async function writeMaterials({ put, remove, folders }: MaterialChanges): Promise<void> {
  const tx = (await database()).transaction(['items', 'images', 'meta'], 'readwrite');
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
  for (const { item, image } of put) {
    tx.objectStore('items').put(item, item.id);
    if (image !== null) tx.objectStore('images').put(image, item.id);
  }
  for (const id of remove) {
    tx.objectStore('items').delete(id);
    tx.objectStore('images').delete(id);
  }
  if (folders) tx.objectStore('meta').put(folders, 'folders');
  return done;
}

function pictureOf(item: MaterialItem): string | undefined {
  const { payload } = item;
  return payload.kind === 'image' ? payload.dataUrl : payload.kind === 'panorama' ? payload.imageDataUrl : undefined;
}

function withPicture(item: MaterialItem, picture: string): MaterialItem {
  const { payload } = item;
  if (payload.kind === 'image') return { ...item, payload: { ...payload, dataUrl: picture } };
  if (payload.kind === 'panorama') return { ...item, payload: { ...payload, imageDataUrl: picture } };
  return item;
}

/** A small copy to look at; null when the picture cannot be read here */
async function thumbnailOf(dataUrl: string): Promise<string | null> {
  if (typeof Image === 'undefined' || typeof document === 'undefined') return null;
  const image = new Image();
  image.src = dataUrl;
  try { await image.decode(); } catch { return null; }
  const width = image.naturalWidth || THUMBNAIL_SIDE, height = image.naturalHeight || THUMBNAIL_SIDE;
  const scale = Math.min(1, THUMBNAIL_SIDE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/webp', 0.85);
}

/** What the library keeps in memory and lists, and the picture that is stored beside it */
export async function splitMaterial(item: MaterialItem): Promise<{ item: MaterialItem; image: string | null }> {
  const picture = pictureOf(item);
  let kept = item;
  if (item.thumbnail.length > INLINE_CHARS) {
    const thumbnail = await thumbnailOf(item.thumbnail);
    if (thumbnail && thumbnail.length < item.thumbnail.length) kept = { ...kept, thumbnail };
  }
  if (!picture || picture.length <= INLINE_CHARS || picture.startsWith(REFERENCE)) return { item: kept, image: null };
  return { item: withPicture(kept, REFERENCE + item.id), image: picture };
}

/** The material with its picture read back, or null when it is not there any more */
export async function wholeMaterial(item: MaterialItem): Promise<MaterialItem | null> {
  const picture = pictureOf(item);
  if (!picture?.startsWith(REFERENCE)) return item;
  try {
    const tx = (await database()).transaction('images', 'readonly');
    const image = await valueOf(tx.objectStore('images').get(picture.slice(REFERENCE.length)) as IDBRequest<string | undefined>);
    return image ? withPicture(item, image) : null;
  } catch {
    return null;
  }
}
