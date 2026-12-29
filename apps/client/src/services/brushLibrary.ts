import {
  BRUSH_ASSET_PREFIX,
  DEFAULT_COMMUNITY_PRESETS,
  MIN_BRUSH_SPACING,
  brushAssetReferences,
  externalizeBrushAssets,
  resolveBrushAssets,
  type AtelierBrushPreset,
} from '@atelier/shared';

/**
 * A brush whose pictures are large keeps references to them (`lumina-asset:<key>`): hundreds of brushes
 * would otherwise hold hundreds of MB. `withBrushPictures` / `wholeBrush` give the brush with its pictures.
 */
export interface BrushLibrary {
  brushes: AtelierBrushPreset[];
  groups: string[];
}

interface BrushLibraryIndex {
  ids: string[];
  groups: string[];
  revision: string;
  brushDefaultsVersion?: number;
  /** Keys of the shared images stored as `asset/<key>`. */
  assets?: string[];
}

/** What the stored records say about images, alongside the library they hold. */
interface StoredAssets {
  /** Brush id → keys of the images it references. */
  keysByBrush: Map<string, string[]>;
  /** Brushes whose record still carries large images inline. */
  inline: Set<string>;
}

const oldStorageKey = 'atelier_user_brush_presets';
const databaseName = 'lumina_brush_library';
const BRUSH_DEFAULTS_VERSION = 5;
/** v3 (1.7.1): these built-ins were re-tuned to match CSP's soft airbrush and mixing round brush */
const RETUNED_BUILT_INS_V3 = new Set(['preset_soft_airbrush', 'preset_thick_oil_impasto']);
export const previousBuiltInNames = new Map([
  ['preset_csp_gpen', '經典 G 筆 (G-Pen)'],
  ['preset_csp_watercolor', '逼真濃淡水彩 (Wet Watercolor)'],
]);
const builtInNames = new Map(DEFAULT_COMMUNITY_PRESETS.map((brush) => [brush.id, brush.name]));
let dbPromise: Promise<IDBDatabase> | undefined;

function database() {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(databaseName, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('library');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

export function brushGroup(brush: AtelierBrushPreset) {
  return (typeof brush.category === 'string' && brush.category.trim()) || '自訂筆刷';
}

export function newBrushId() {
  return globalThis.crypto?.randomUUID?.() ?? `brush_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

function fromLegacy(): BrushLibrary {
  let saved: AtelierBrushPreset[] = [];
  try {
    const parsed = JSON.parse(localStorage.getItem(oldStorageKey) || '[]');
    if (Array.isArray(parsed)) saved = parsed.filter((brush) => typeof brush?.name === 'string' && brush.name && brush.properties);
  } catch {
    // The starter library is available even when browser storage is blocked.
  }
  const ids = new Set(DEFAULT_COMMUNITY_PRESETS.map((brush) => brush.id));
  const custom = saved.map((brush) => {
    const id = brush.id && !ids.has(brush.id) ? brush.id : newBrushId();
    ids.add(id);
    return { ...brush, id };
  });
  const brushes = [...DEFAULT_COMMUNITY_PRESETS, ...custom];
  return { brushes, groups: Array.from(new Set(brushes.map(brushGroup))) };
}

let current: BrushLibrary = fromLegacy();
let currentRevision: string | undefined;
let currentAssets: StoredAssets = { keysByBrush: new Map(), inline: new Set() };
let ready: Promise<void> | undefined;
let writes: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();

function publish(next: BrushLibrary, revision?: string) {
  current = next;
  currentRevision = revision;
  for (const listener of listeners) listener();
}

export function subscribeBrushLibrary(listener: () => void) {
  listeners.add(listener);
  void load();
  return () => { listeners.delete(listener); };
}

export function getBrushLibrary() {
  return current;
}

function load() {
  if (!ready) {
    ready = database().then((db) => new Promise<void>((resolve, reject) => {
      const tx = db.transaction('library');
      readStoredLibrary(tx, (stored, index, assets) => {
        currentAssets = assets;
        publish(withCurrentBrushDefaults(withCurrentBuiltInNames(stored), index), index?.revision);
        resolve();
        if ((index?.brushDefaultsVersion ?? 0) < BRUSH_DEFAULTS_VERSION || assets.inline.size) {
          void updateBrushLibrary(library => library).catch(error => console.warn('Brush defaults migration failed:', error));
        }
      });
      tx.onabort = () => reject(tx.error);
    })).catch(() => {});
  }
  return ready;
}

function readStoredLibrary(
  tx: IDBTransaction,
  done: (library: BrushLibrary, index: BrushLibraryIndex | undefined, assets: StoredAssets) => void,
) {
  const store = tx.objectStore('library');
  const request = store.get('brush-index');
  request.onsuccess = () => {
    const saved = request.result as BrushLibraryIndex | undefined;
    if (!saved) {
      const legacy = store.get('presets');
      legacy.onsuccess = () => {
        const library = (legacy.result as BrushLibrary | undefined) ?? current;
        // Nothing is stored per brush yet, so the first write stores every brush and its images.
        done(library, undefined, { keysByBrush: new Map(), inline: new Set() });
      };
      return;
    }
    if (saved.revision === currentRevision && (saved.brushDefaultsVersion ?? 0) >= BRUSH_DEFAULTS_VERSION) {
      done(current, saved, currentAssets);
      return;
    }
    const records = new Map<string, AtelierBrushPreset>();
    const cursor = store.openCursor(IDBKeyRange.bound('brush/', 'brush0', false, true));
    cursor.onsuccess = () => {
      const row = cursor.result;
      if (row) {
        const brush = row.value as AtelierBrushPreset;
        records.set(brush.id, brush);
        row.continue();
        return;
      }
      const keysByBrush = new Map<string, string[]>();
      const inline = new Set<string>();
      const brushes = saved.ids.flatMap(id => {
        const record = records.get(id);
        if (!record) return [];
        keysByBrush.set(id, brushAssetReferences(record));
        // Written before pictures were stored by themselves
        if (externalizeBrushAssets(record).keys.length) inline.add(id);
        return [record];
      });
      done({ groups: saved.groups, brushes }, saved, { keysByBrush, inline });
    };
  };
}

/** The pictures read last, so going back to a brush does not wait for storage */
const PICTURE_CACHE_CHARS = 24_000_000;
const pictures = new Map<string, string>();
let pictureChars = 0;
const loading = new Map<string, Promise<string>>();

function rememberPicture(key: string, picture: string) {
  if (pictures.has(key)) pictures.delete(key);
  else pictureChars += picture.length;
  pictures.set(key, picture);
  for (const [oldest, old] of pictures) {
    if (pictureChars <= PICTURE_CACHE_CHARS || oldest === key) break;
    pictures.delete(oldest);
    pictureChars -= old.length;
  }
}

const assetKeyOf = (url: string) => url.startsWith(BRUSH_ASSET_PREFIX) ? url.slice(BRUSH_ASSET_PREFIX.length) : null;

/** The picture itself when it is at hand; undefined when it has to be loaded */
export function brushPictureNow(url: string): string | undefined {
  const key = assetKeyOf(url);
  if (key === null) return url;
  const picture = pictures.get(key);
  if (picture !== undefined) rememberPicture(key, picture);
  return picture;
}

function loadAsset(key: string): Promise<string> {
  const known = pictures.get(key);
  if (known !== undefined) return Promise.resolve(known);
  let job = loading.get(key);
  if (!job) {
    job = database().then((db) => new Promise<string>((resolve, reject) => {
      const request = db.transaction('library').objectStore('library').get(`asset/${key}`);
      request.onsuccess = () => {
        if (typeof request.result === 'string') {
          rememberPicture(key, request.result);
          resolve(request.result);
        } else reject(new Error('missing'));
      };
      request.onerror = () => reject(request.error);
    })).finally(() => loading.delete(key));
    loading.set(key, job);
  }
  return job;
}

/** The picture behind a reference, or '' when it cannot be read; any other URL as it is */
export function loadBrushPicture(url: string): Promise<string> {
  const key = assetKeyOf(url);
  return key === null ? Promise.resolve(url) : loadAsset(key).catch(() => '');
}

/** Calls `use` with the brush and its pictures: at once when they are at hand, else when they are read */
export function withBrushPictures(brush: AtelierBrushPreset, use: (whole: AtelierBrushPreset) => void) {
  const keys = brushAssetReferences(brush);
  if (keys.every((key) => pictures.has(key))) use(resolveBrushAssets(brush, pictures).brush);
  else void wholeBrush(brush).then(use);
}

/** The brush with its pictures. One that cannot be read is left out, or refused with `strict` (exports) */
export async function wholeBrush(brush: AtelierBrushPreset, strict = false): Promise<AtelierBrushPreset> {
  const keys = brushAssetReferences(brush);
  if (!keys.length) return brush;
  const found = new Map<string, string>();
  await Promise.all(keys.map((key) => loadAsset(key).then((picture) => { found.set(key, picture); }, (error) => {
    if (strict) throw error;
    console.warn(`Brush ${brush.id} is missing a stored image.`);
  })));
  return resolveBrushAssets(brush, found).brush;
}

/** Every brush with its pictures, or an error when one cannot be read */
export function wholeBrushes(brushes: AtelierBrushPreset[]): Promise<AtelierBrushPreset[]> {
  return Promise.all(brushes.map((brush) => wholeBrush(brush, true)));
}

function withCurrentBuiltInNames(library: BrushLibrary): BrushLibrary {
  const brushes = library.brushes.map((brush) => {
    const name = builtInNames.get(brush.id);
    return name && brush.name === previousBuiltInNames.get(brush.id) ? { ...brush, name } : brush;
  });
  return brushes.some((brush, index) => brush !== library.brushes[index]) ? { ...library, brushes } : library;
}

function withCurrentBrushDefaults(library: BrushLibrary, index?: BrushLibraryIndex): BrushLibrary {
  const version = index?.brushDefaultsVersion ?? 0;
  if (version >= BRUSH_DEFAULTS_VERSION) return library;
  const brushes = library.brushes.map(brush => {
    const inkPen = brush.id === 'preset_csp_gpen';
    const defaultBrush = builtInNames.has(brush.id) || brush.tags?.some(tag => tag === 'Imported' || tag === 'CustomImage');
    let properties = brush.properties;
    if (version < 1 && defaultBrush) {
      const minSize = inkPen && properties.minSize === 1 ? 0 : properties.minSize;
      if (properties.spacing !== MIN_BRUSH_SPACING || properties.minSize !== minSize) {
        properties = { ...properties, spacing: MIN_BRUSH_SPACING, minSize };
      }
    }
    if (version < 3 && RETUNED_BUILT_INS_V3.has(brush.id)) {
      const retuned = DEFAULT_COMMUNITY_PRESETS.find((preset) => preset.id === brush.id);
      if (retuned) properties = { ...retuned.properties, color: properties.color };
    }
    if (inkPen && brush.name === builtInNames.get(brush.id) && properties.brushType === 'pen' &&
        properties.hardness === 0.95 && properties.pressureCurve === 's-curve') {
      properties = { ...properties, hardness: 1, pressureCurve: 'linear' };
    }
    return properties === brush.properties ? brush : { ...brush, properties };
  });
  let appended = brushes;
  let groups = library.groups;
  if (version < 4) {
    const existingIds = new Set(brushes.map((b) => b.id));
    const missingV3 = DEFAULT_COMMUNITY_PRESETS.filter((preset) => preset.id.startsWith('preset_v3_') && !existingIds.has(preset.id));
    if (missingV3.length > 0) {
      appended = [...brushes, ...missingV3];
      groups = Array.from(new Set([...groups, ...missingV3.map(brushGroup)]));
    }
  }
  if (version < 5) {
    const pixel = DEFAULT_COMMUNITY_PRESETS.find(b => b.id === 'preset_pixel_art_1px');
    if (pixel) {
      const existing = appended.find(b => b.id === pixel.id);
      if (!existing) appended = [...appended, pixel];
      const group = brushGroup(existing ?? pixel);
      if (!groups.includes(group)) groups = [...groups, group];
    }
  }
  const changed = groups !== library.groups || appended !== brushes || appended.some((brush, index) => brush !== library.brushes[index]);
  return changed ? { ...library, brushes: appended, groups } : library;
}

export async function updateBrushLibrary(update: (library: BrushLibrary) => BrushLibrary) {
  const write = writes.then(async () => {
    await load();
    const db = await database();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('library', 'readwrite');
      const store = tx.objectStore('library');
      let next = current;
      let revision = currentRevision;
      let nextAssets = currentAssets;
      readStoredLibrary(tx, (stored, index, storedAssets) => {
        try {
          const prior = withCurrentBrushDefaults(withCurrentBuiltInNames(stored), index);
          next = update(prior);
          revision = index?.revision;
          nextAssets = storedAssets;
          if (next === stored && (index?.brushDefaultsVersion ?? 0) >= BRUSH_DEFAULTS_VERSION && !storedAssets.inline.size) return;
          revision = newBrushId();
          const oldBrushes = new Map(index ? stored.brushes.map(brush => [brush.id, brush]) : []);
          const storedImages = new Set(index?.assets ?? []);
          const keyCache = new Map<string, string>();
          const keysByBrush = new Map<string, string[]>();
          const records = next.brushes.map((brush) => {
            let kept = brush;
            if (oldBrushes.get(brush.id) !== brush || storedAssets.inline.has(brush.id)) {
              // Each image is stored once, however many brushes or fields use it.
              const { record, assets, keys } = externalizeBrushAssets(brush, keyCache);
              for (const [key, image] of assets) {
                if (storedImages.has(key)) continue;
                store.put(image, `asset/${key}`);
                storedImages.add(key);
              }
              store.put(record, `brush/${brush.id}`);
              kept = record;
              keysByBrush.set(brush.id, Array.from(new Set([...keys, ...brushAssetReferences(record)])));
            } else {
              keysByBrush.set(brush.id, storedAssets.keysByBrush.get(brush.id) ?? []);
            }
            oldBrushes.delete(brush.id);
            return kept;
          });
          next = { ...next, brushes: records };
          for (const id of oldBrushes.keys()) store.delete(`brush/${id}`);
          const referenced = new Set(Array.from(keysByBrush.values()).flat());
          for (const key of storedImages) if (!referenced.has(key)) store.delete(`asset/${key}`);
          nextAssets = { keysByBrush, inline: new Set() };
          // One value per tip keeps large brush sets within IndexedDB's per-value limit.
          store.put({
            ids: next.brushes.map(brush => brush.id),
            groups: next.groups,
            revision,
            brushDefaultsVersion: Math.max(BRUSH_DEFAULTS_VERSION, index?.brushDefaultsVersion ?? 0),
            assets: Array.from(referenced),
          }, 'brush-index');
        } catch (error) {
          reject(error);
          tx.abort();
        }
      });
      tx.oncomplete = () => {
        currentAssets = nextAssets;
        publish(next, revision);
        resolve();
      };
      tx.onabort = () => reject(tx.error);
    });
  });
  writes = write.catch(() => {});
  return write;
}
