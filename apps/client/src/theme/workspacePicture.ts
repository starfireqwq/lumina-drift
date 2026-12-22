/** The picture behind the canvas in the custom theme: the person's own file plus how it is placed and softened. */
import { paletteFromPixels } from '../utils/paletteFromImage';

export interface PicturePlacement {
  /** Which part shows where the picture is cut off, 0..1 (0.5 = middle) */
  x: number;
  y: number;
  /** 1 = just fills the space */
  zoom: number;
  /** 0..1 */
  blur: number;
  /** 0..1 towards the theme's own background */
  fade: number;
}

export const DEFAULT_PLACEMENT: PicturePlacement = { x: 0.5, y: 0.5, zoom: 1, blur: 0.15, fade: 0.35 };
export const MAX_PICTURE_ZOOM = 4;
const LONG_SIDE = 2560;

const unit = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : fallback);

export function normalizePlacement(raw?: Partial<PicturePlacement> | null): PicturePlacement {
  const zoom = Number(raw?.zoom);
  return {
    x: unit(raw?.x, DEFAULT_PLACEMENT.x),
    y: unit(raw?.y, DEFAULT_PLACEMENT.y),
    zoom: Number.isFinite(zoom) ? Math.max(1, Math.min(MAX_PICTURE_ZOOM, zoom)) : 1,
    blur: unit(raw?.blur, DEFAULT_PLACEMENT.blur),
    fade: unit(raw?.fade, DEFAULT_PLACEMENT.fade),
  };
}

/** Where a picture goes so that it always covers a view */
export function coverView(viewW: number, viewH: number, picW: number, picH: number, at: Pick<PicturePlacement, 'x' | 'y' | 'zoom'>) {
  const scale = Math.max(viewW / picW, viewH / picH) * at.zoom;
  return { scale, left: (viewW - picW * scale) * at.x, top: (viewH - picH * scale) * at.y };
}

/** Dragging by some pixels, as a new placement */
export function dragPlacement(at: PicturePlacement, dx: number, dy: number, viewW: number, viewH: number, picW: number, picH: number): PicturePlacement {
  const { scale } = coverView(viewW, viewH, picW, picH, at);
  const roomX = viewW - picW * scale, roomY = viewH - picH * scale;
  return normalizePlacement({
    ...at,
    x: Math.abs(roomX) < 0.5 ? at.x : at.x + dx / roomX,
    y: Math.abs(roomY) < 0.5 ? at.y : at.y + dy / roomY,
  });
}

const lightness = ([r, g, b]: number[]) => (Math.max(r, g, b) + Math.min(r, g, b)) / 510;
const chroma = ([r, g, b]: number[]) => (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
const parse = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** Theme colours that go with a picture: its liveliest colour as accent, its most common one as tint */
export function coloursFromPicture(rgba: ArrayLike<number>): { accent: string; tint: string; choices: string[] } | null {
  const palette = paletteFromPixels(rgba, 8, 40);
  if (!palette.length) return null;
  const liveliest = [...palette].sort((a, b) => score(b) - score(a))[0];
  return { accent: liveliest, tint: palette[0], choices: palette };
}
function score(hex: string) {
  const rgb = parse(hex);
  // Neither near-black nor near-white works as a button colour
  return chroma(rgb) * (1 - Math.min(1, Math.abs(lightness(rgb) - 0.52) * 1.8));
}

export async function openPicture(file: Blob): Promise<HTMLCanvasElement> {
  const image = await createImageBitmap(file);
  const k = Math.min(1, LONG_SIDE / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * k));
  canvas.height = Math.max(1, Math.round(image.height * k));
  canvas.getContext('2d', { willReadFrequently: true })!.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  return canvas;
}

/** The picture blurred, once, so that showing it costs no more than a plain image */
export function softenPicture(source: HTMLCanvasElement, blur: number): HTMLCanvasElement {
  if (blur < 0.01) return source;
  // A blurred picture holds no fine detail, so a small copy is enough
  const k = Math.min(1, (1280 - 900 * blur) / Math.max(source.width, source.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(source.width * k));
  canvas.height = Math.max(1, Math.round(source.height * k));
  const ctx = canvas.getContext('2d')!;
  const radius = Math.max(canvas.width, canvas.height) * 0.03 * blur;
  ctx.filter = `blur(${radius}px)`;
  // Drawn a little larger: the blur would let the edges fade out
  const m = radius * 2;
  ctx.drawImage(source, -m, -m, canvas.width + m * 2, canvas.height + m * 2);
  return canvas;
}

// ---------------------------------------------------------------- storage
interface Stored { file: Blob; placement: PicturePlacement }
export interface WorkspacePicture { source: HTMLCanvasElement; shown: HTMLCanvasElement; placement: PicturePlacement }

let current: WorkspacePicture | null = null;
let file: Blob | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());

function store<T>(mode: IDBTransactionMode, act: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('atelier-theme', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('picture');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('picture', mode);
      const req = act(tx.objectStore('picture'));
      tx.oncomplete = () => { db.close(); resolve(req.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

export const workspacePicture = {
  get: () => current,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
  load(): Promise<void> {
    loading ??= (async () => {
      try {
        const saved = await store<Stored | undefined>('readonly', (s) => s.get('workspace'));
        if (!saved?.file || current) return;
        const source = await openPicture(saved.file);
        const placement = normalizePlacement(saved.placement);
        file = saved.file;
        current = { source, shown: softenPicture(source, placement.blur), placement };
        emit();
      } catch (error) {
        console.warn('[theme] the background picture could not be read:', error);
      }
    })();
    return loading;
  },
  /** Shows the picture, and keeps it for next time. `newFile` is left out when only the placement changed. */
  async save(source: HTMLCanvasElement, placement: PicturePlacement, newFile = false): Promise<void> {
    current = { source, shown: softenPicture(source, placement.blur), placement };
    emit();
    if (newFile || !file) {
      file = await new Promise<Blob>((resolve, reject) => source.toBlob((b) => (b ? resolve(b) : reject(new Error('encode'))), 'image/webp', 0.9));
    }
    const keep = file;
    await store('readwrite', (s) => s.put({ file: keep, placement }, 'workspace'));
  },
  async remove(): Promise<void> {
    current = null;
    file = null;
    emit();
    await store('readwrite', (s) => s.delete('workspace'));
  },
};

// ---------------------------------------------------------------- the editor is opened from any theme picker
let editing: { source: HTMLCanvasElement; placement: PicturePlacement; isNew: boolean } | null = null;
const editorListeners = new Set<() => void>();
export const pictureEditor = {
  get: () => editing,
  subscribe(fn: () => void) {
    editorListeners.add(fn);
    return () => { editorListeners.delete(fn); };
  },
  open(next: typeof editing) {
    editing = next;
    editorListeners.forEach((fn) => fn());
  },
};
