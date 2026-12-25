/**
 * What the video objects of a canvas show: opens their files, decodes the picture a timeline frame asks
 * for and places it like the file object it is. The layer's stored pixels (its first picture) stay as they
 * are: they are what rooms, older versions and a device without the file see.
 */
import { liveFileMatrix, type LayerModel, type LiveFileParams } from '@atelier/shared';
import type { LayerPicture } from '../LayerManager';
import { originalKey, placedBounds, placeOriginal } from '../liveLayer/fileSource';
import { drawVideoPicture, paintVideoPicture, VideoClip, type VideoPicture } from './videoClip';
import { videoOf } from './videoLayer';

interface Stage {
  /** Drawn at canvas pixels, with an empty line round it (a mask reads the edge for everything outside) */
  canvas: HTMLCanvasElement;
  x: number;
  y: number;
  key: string;
}

/** Pictures kept drawn for each layer: the one on screen while others are drawn for the playback cache */
const KEEP = 3;

interface Opened {
  clip: VideoClip | null;
  opening: Promise<VideoClip | null> | null;
  failed: boolean;
  /** Something arrived while it was being read */
  arrived: boolean;
  users: Set<string>;
  stop: (() => void) | null;
}

export interface VideoStageDeps {
  grid: () => { width: number; height: number; tileSize: number } | null;
  /** The video file; null = not on this device */
  read: (layer: LayerModel, params: LiveFileParams) => Promise<Blob | null>;
  /** Another picture is ready: show the frame again */
  onPicture: () => void;
  /** The layer waits where it is until its stored pixels are drawn at their new place (a transform being applied) */
  isHeld: (layerId: string) => boolean;
  /** The longest side pictures are decoded at (phones) */
  maxSide: () => number;
}

const placeKey = (params: LiveFileParams) => JSON.stringify([params.matrix ?? params.placement, params.resample ?? null, params.width, params.height]);

export class VideoStage {
  private files = new Map<string, Opened>();
  /** Per layer, the one used last at the end */
  private stages = new Map<string, Stage[]>();
  /** Where each layer is shown */
  private places = new Map<string, LiveFileParams>();
  private scratch: HTMLCanvasElement | null = null;
  private late = new Set<string>();
  private ahead = 0;
  private closed = false;
  private notify: ReturnType<typeof setTimeout> | null = null;

  constructor(private deps: VideoStageDeps) {}

  /** Pictures decoded in advance (while playing) */
  setAhead(count: number): void {
    this.ahead = count;
  }

  /** Whether everything asked for since `reset` was shown exactly */
  isExact(): boolean {
    return this.late.size === 0;
  }

  /** Files nobody shows any more are closed */
  sync(layers: readonly LayerModel[]): void {
    const used = new Map<string, Set<string>>();
    const ids = new Set<string>();
    for (const layer of layers) {
      const found = videoOf(layer);
      if (!found) continue;
      ids.add(layer.id);
      const key = originalKey(found.params);
      const users = used.get(key) ?? new Set<string>();
      users.add(layer.id);
      used.set(key, users);
    }
    for (const [key, file] of this.files) {
      const users = used.get(key);
      if (users) file.users = users;
      else this.close(key, file);
    }
    for (const id of [...this.stages.keys(), ...this.places.keys()]) {
      if (ids.has(id)) continue;
      this.places.delete(id);
      this.late.delete(id);
      this.stages.delete(id);
    }
  }

  /** The file arrived or was chosen again */
  retry(layerId?: string, again = false): void {
    for (const [key, file] of this.files) {
      if (layerId && !file.users.has(layerId)) continue;
      if (again) {
        // What was drawn may come from a small copy
        for (const id of file.users) this.stages.delete(id);
        this.close(key, file);
      } else if (file.opening) file.arrived = true;
      else if (!file.clip && file.failed) this.files.delete(key);
    }
    this.changed();
  }

  has(layer: LayerModel): boolean {
    const found = videoOf(layer);
    return Boolean(found && this.files.get(originalKey(found.params))?.clip);
  }

  /** Opens the file (once for all layers that show it); null = not here, or not readable */
  open(layer: LayerModel): Promise<VideoClip | null> {
    const found = videoOf(layer);
    if (!found || this.closed) return Promise.resolve(null);
    const key = originalKey(found.params);
    let file = this.files.get(key);
    if (!file) this.files.set(key, file = { clip: null, opening: null, failed: false, arrived: false, users: new Set([layer.id]), stop: null });
    file.users.add(layer.id);
    if (file.clip || file.failed) return Promise.resolve(file.clip);
    const one = file;
    return one.opening ??= (async () => {
      try {
        let blob: Blob | null;
        do {
          one.arrived = false;
          blob = await this.deps.read(layer, found.params);
        } while (!blob && one.arrived && !this.closed);
        const clip = blob && await VideoClip.open(blob);
        if (!clip) one.failed = true;
        else if (this.closed || this.files.get(key) !== one) clip.destroy();
        else {
          one.clip = clip;
          one.stop = clip.onPicture(() => { if (this.late.size) this.changed(); });
          return clip;
        }
      } catch (error) {
        console.warn('[video] open', error);
        one.failed = true;
      } finally {
        one.opening = null;
        this.changed();
      }
      return null;
    })();
  }

  /** For LayerManager: the picture of a layer that carries a time (see `videoAt`) */
  picture(layer: LayerModel): LayerPicture | null {
    const time = (layer as LayerModel & { renderVideoTime?: number }).renderVideoTime;
    const found = videoOf(layer);
    if (!found || time === undefined) {
      this.late.delete(layer.id);
      return null;
    }
    const file = this.files.get(originalKey(found.params));
    if (!file?.clip) {
      if (file?.failed) this.late.delete(layer.id); // the stored picture is all there is
      else {
        this.late.add(layer.id);
        void this.open(layer);
      }
      return null;
    }
    const params = this.place(layer.id, found.params);
    const place = placeKey(params);
    const at = file.clip.indexAt(time);
    const best = `${at}|${place}`;
    // Playing: drawn in one go; the frame it stops on is sampled like any file object
    const quick = this.ahead > 0, key = quick ? `+${best}` : best;
    const drawn = this.stages.get(layer.id) ?? [];
    const same = drawn.find((stage) => stage.key === best) ?? drawn.find((stage) => stage.key === key);
    if (same) {
      this.late.delete(layer.id);
      if (this.ahead) file.clip.show(time, this.ahead); // playing: the next ones are decoded meanwhile
      if (drawn[drawn.length - 1] !== same) drawn.push(...drawn.splice(drawn.indexOf(same), 1));
      return same;
    }
    const { picture, index, exact } = file.clip.show(time, this.ahead);
    if (exact) this.late.delete(layer.id);
    else {
      this.late.add(layer.id);
      // Not decoded yet: what was there last stays, unless it was somewhere else
      const last = drawn[drawn.length - 1];
      if (last && (!picture || last.key.endsWith(`|${place}`))) return last;
    }
    return picture && this.draw(layer.id, params, picture, exact ? key : `~${index}|${place}`, quick || !exact);
  }

  private place(layerId: string, now: LiveFileParams): LiveFileParams {
    const before = this.places.get(layerId);
    if (before && this.deps.isHeld(layerId)) return before;
    this.places.set(layerId, now);
    return now;
  }

  private draw(id: string, params: LiveFileParams, picture: VideoPicture, key: string, quick = false): LayerPicture | null {
    const grid = this.deps.grid();
    if (!grid) return null;
    const box = placedBounds(params, grid);
    const drawn = this.stages.get(id) ?? [];
    this.stages.set(id, drawn);
    const stage = drawn.length < KEEP ? { canvas: document.createElement('canvas'), x: 0, y: 0, key: '' } : drawn.shift()!;
    drawn.push(stage);
    const { canvas } = stage;
    const w = (box?.w ?? 0) + 2, h = (box?.h ?? 0) + 2;
    const paint = canvas.getContext('2d')!;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    } else paint.clearRect(0, 0, w, h);
    stage.x = (box?.x ?? 0) - 1;
    stage.y = (box?.y ?? 0) - 1;
    stage.key = key;
    if (box && quick) {
      const [a, b, c, d, e, f] = liveFileMatrix(params);
      paint.save();
      paint.imageSmoothingEnabled = params.resample !== 'nearest';
      paint.imageSmoothingQuality = 'high';
      paint.setTransform(a, b, c, d, e - stage.x, f - stage.y);
      drawVideoPicture(paint, picture, params.width, params.height);
      paint.restore();
    } else if (box) {
      const scale = Math.min(1, this.deps.maxSide() / Math.max(params.width, params.height));
      const scratch = this.scratch ??= document.createElement('canvas');
      paintVideoPicture(scratch, picture, Math.max(1, Math.round(params.width * scale)), Math.max(1, Math.round(params.height * scale)));
      const { x, y } = stage;
      placeOriginal({ canvas: scratch, scale: scratch.width / params.width }, params, grid, (piece, px, py) => paint.drawImage(piece, px - x, py - y));
    }
    return stage;
  }

  /** Decodes what these layers (see `videoAt`) show, so that the next sync shows it exactly */
  async prepare(layers: readonly LayerModel[]): Promise<void> {
    await Promise.all(layers.map(async (layer) => {
      const time = (layer as LayerModel & { renderVideoTime?: number }).renderVideoTime;
      if (time === undefined || !layer.isVisible) return;
      const clip = await this.open(layer);
      const found = videoOf(layer);
      if (!clip || !found) return;
      const params = this.place(layer.id, found.params);
      const key = `${clip.indexAt(time)}|${placeKey(params)}`;
      if (this.stages.get(layer.id)?.some((stage) => stage.key === key)) return;
      await clip.picture(time, (picture) => this.draw(layer.id, params, picture, key))
        .catch((error) => { if (!this.closed) console.warn('[video] picture', error); });
    }));
  }

  /** null = everything these layers show is decoded already */
  prepareToShow(layers: readonly LayerModel[]): Promise<void> | null {
    const missing = layers.filter((layer) => {
      const time = (layer as LayerModel & { renderVideoTime?: number }).renderVideoTime;
      const found = time === undefined || !layer.isVisible ? null : videoOf(layer);
      if (!found) return false;
      const file = this.files.get(originalKey(found.params));
      if (!file?.clip) return !file?.failed;
      const key = `${file.clip.indexAt(time!)}|${placeKey(this.place(layer.id, found.params))}`;
      return !file.clip.has(time!) && !this.stages.get(layer.id)?.some((stage) => stage.key === key);
    });
    return missing.length ? this.prepare(missing) : null;
  }

  /** Layers whose file is not open: they show their stored picture, which is no picture to keep for later */
  missing(layers: readonly LayerModel[]): string {
    let ids = '';
    for (const layer of layers) {
      if ((layer as LayerModel & { renderVideoTime?: number }).renderVideoTime !== undefined && layer.isVisible && !this.has(layer)) ids += `!${layer.id}`;
    }
    return ids;
  }

  /** Decodes from this frame on, without showing it (the ones before it are cached pictures) */
  warm(layers: readonly LayerModel[]): void {
    for (const layer of layers) {
      const time = (layer as LayerModel & { renderVideoTime?: number }).renderVideoTime;
      const found = time === undefined || !layer.isVisible ? null : videoOf(layer);
      if (found) this.files.get(originalKey(found.params))?.clip?.show(time!, this.ahead);
    }
  }

  private changed(): void {
    if (this.closed || this.notify !== null) return;
    this.notify = setTimeout(() => {
      this.notify = null;
      if (!this.closed) this.deps.onPicture();
    }, 0);
  }

  private close(key: string, file: Opened): void {
    this.files.delete(key);
    file.stop?.();
    file.clip?.destroy();
  }

  destroy(): void {
    this.closed = true;
    if (this.notify !== null) clearTimeout(this.notify);
    for (const [key, file] of [...this.files]) this.close(key, file);
    this.stages.clear();
    this.places.clear();
    if (this.scratch) this.scratch.width = this.scratch.height = 0;
    this.scratch = null;
  }
}
