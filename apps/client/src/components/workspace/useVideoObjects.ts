/**
 * 影片物件: a video as one layer (its picture is a 檔案物件 whose content follows the timeline) and one sound
 * track linked to it. Adding, moving, trimming, speed, linking, choosing the file again, turning it into cels.
 */
import { useEffect, useRef, type RefObject } from 'react';
import {
  liveFileMatrix, liveVideoLength, normalizeAudioTrackMeta, normalizeLiveVideo, placeLiveFile, resolveAudioClipFrameRange,
  type AudioTrackMeta, type LayerMeta, type LayerModel, type LiveAffine, type LiveFileParams, type LiveLayerMeta, type LiveVideoParams,
} from '@atelier/shared';
import { MAX_HOLD, MAX_TIMELINE_FRAMES } from '../../engine/AnimationEngine';
import { getStoredAudioAsset, importLocalAudioFile } from '../../engine/AudioTrackEngine';
import { keepOriginal, MAX_ORIGINAL_BYTES, placedBounds, placeOriginal } from '../../engine/liveLayer/fileSource';
import { resampleChoice } from '../../engine/resample';
import { paintVideoPicture, VideoClip } from '../../engine/video/videoClip';
import { rememberVideo, smallCopy, soundOfVideo, videoFingerprint } from '../../engine/video/videoFiles';
import { videoOf, type VideoOfLayer } from '../../engine/video/videoLayer';
import type { VideoStage } from '../../engine/video/VideoStage';
import type { Translations } from '../../locales';
import { canvasBusyLock } from '../../services/canvasBusyLock';
import { layerAttachments } from '../../services/layerAttachments';
import { MAX_VIDEO_FRAMES } from '../../utils/videoFrames';
import { pickable } from '../../utils/webApp';
import { atelierChoose, atelierConfirm } from '../atelierDialogStore';
import type { useLayerEditHistory } from './useLayerEditHistory';
import { swapFile, type LiveMenuItem } from './useLiveLayers';
import type { VideoPlacement } from './useTimelineClipOps';

const MAX_PREVIEW_BYTES = 12 * 1024 * 1024;
const SOUND = 'snd_';

export interface AddVideoOptions {
  /** Seconds of the file that are shown (all of it when absent) */
  from?: number;
  to?: number;
  start?: number;
  /** Frames per second of the timeline it comes from */
  fps?: number;
  handle?: FileSystemFileHandle | null;
  /** Where another project showed it, and the sound track it has there already */
  place?: VideoPlacement & { soundLayerId?: string };
}

interface Deps {
  canvasId: string | null;
  width: number;
  height: number;
  tileSize: () => number;
  layers: LayerModel[];
  layersRef: RefObject<LayerModel[]>;
  stageRef: RefObject<VideoStage | null>;
  readVideo: (layer: LayerModel, params: LiveFileParams, ask?: boolean) => Promise<Blob | null>;
  activeLayerId: () => string | null;
  fps: (layerId?: string | null) => number;
  /** Whether a track says how fast the timeline is */
  hasTracks: () => boolean;
  /** The length the timeline was set to (0 = as long as what is on it) */
  setLength: () => number;
  onSetLength: (frames: number) => void;
  time: () => number;
  isTimelineOpen: () => boolean;
  openTimeline: () => void;
  isRoom: boolean;
  readOnly: boolean;
  canManageLayer: (layer: LayerModel) => boolean;
  t: Translations;
  warn: (message: string, ms?: number) => void;
  asOneStep: ReturnType<typeof useLayerEditHistory>['asOneStep'];
  createLayer: (
    name: string, blendMode: LayerModel['blendMode'], layerType: LayerModel['layerType'], aboveLayerId: string | null, parentId: string | null,
    extra: { meta?: LayerMeta | null; select?: boolean },
  ) => Promise<LayerModel | null>;
  /** A layer whose undo step comes with its picture (`stamp`) */
  createBare: Deps['createLayer'];
  deleteLayer: (layerId: string) => Promise<boolean>;
  updateLayer: (layerId: string, props: Partial<LayerModel>) => void | Promise<void>;
  selectLayer: (layerId: string) => void;
  claim: (layerId: string, meta: LayerMeta | null | undefined) => void;
  waitForLayerItem: (layerId: string) => Promise<unknown>;
  stamp: (layer: LayerModel, source: HTMLCanvasElement, x: number, y: number) => Promise<unknown>;
}

const soundOf = (layer: LayerModel | null | undefined): AudioTrackMeta | null =>
  layer?.layerType === 'group' && layer.meta?.audio ? normalizeAudioTrackMeta(layer.meta.audio) : null;

/** The part of the sound that belongs to what the video shows */
export const soundLike = (sound: AudioTrackMeta, video: LiveVideoParams, fps: number): AudioTrackMeta => normalizeAudioTrackMeta({
  ...sound, startFrame: video.start, endFrame: video.start + liveVideoLength(video, fps) - 1, trimStartSec: video.in, speed: video.speed,
});

/** The video after its sound track was moved or trimmed */
export function videoLike(video: LiveVideoParams, before: AudioTrackMeta, after: AudioTrackMeta, fps: number): LiveVideoParams {
  const was = resolveAudioClipFrameRange(before, fps), now = resolveAudioClipFrameRange(after, fps);
  const trim = (after.trimStartSec ?? 0) - (before.trimStartSec ?? 0);
  const speed = after.speed ?? 1;
  const from = Math.max(0, Math.min(video.duration - 0.01, video.in + trim));
  const frames = was.frameCount === now.frameCount ? liveVideoLength(video, fps) : now.frameCount;
  const to = trim === 0 && frames === liveVideoLength(video, fps) ? video.out : Math.min(video.duration, from + frames / fps * speed);
  return normalizeLiveVideo({ ...video, start: now.startFrame, in: from, out: to, speed })!;
}

export function safeRandomUuid(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

const pickVideoFile = async (): Promise<{ file: File; handle: FileSystemFileHandle | null } | null> => {
  const picker = (window as unknown as { showOpenFilePicker?: (opts: unknown) => Promise<FileSystemFileHandle[]> }).showOpenFilePicker;
  if (picker) {
    try {
      const [handle] = await picker({ multiple: false, types: [{ description: 'Video', accept: { 'video/*': ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi'] } }] });
      return handle ? { file: await handle.getFile(), handle } : null;
    } catch {
      return null; // cancelled
    }
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    const accept = pickable('video/*,.mp4,.mov,.m4v,.webm,.mkv,.avi');
    if (accept) input.accept = accept;
    input.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
    const finish = (file?: File) => {
      input.remove();
      resolve(file ? { file, handle: null } : null);
    };
    input.onchange = () => finish(input.files?.[0]);
    input.oncancel = () => finish();
    document.body.appendChild(input);
    try { input.click(); } catch { finish(); }
  });
};

const nameOf = (file: string) => file.replace(/\.[^.]+$/, '').slice(0, 60);
const megabytes = (bytes: number) => (bytes < 10 * 1048576 ? (bytes / 1048576).toFixed(1) : String(Math.round(bytes / 1048576)));

export function useVideoObjects(deps: Deps) {
  const ref = useRef(deps);
  ref.current = deps;
  const layerById = (id: string) => ref.current.layersRef.current?.find((l) => l.id === id);

  /** The sound track linked to a video, and the other way round */
  const soundFor = (layer: LayerModel): LayerModel | null => {
    const link = videoOf(layer)?.video.link;
    return (link && ref.current.layersRef.current?.find((l) => soundOf(l)?.link === link)) || null;
  };
  const videoFor = (layer: LayerModel): LayerModel | null => {
    const link = soundOf(layer)?.link;
    return (link && ref.current.layersRef.current?.find((l) => videoOf(l)?.video.link === link)) || null;
  };

  const withVideo = (layer: LayerModel, found: VideoOfLayer, video: LiveVideoParams, params: Partial<LiveFileParams> = {}): LayerMeta =>
    ({ ...layer.meta, live: { ...found.live, params: { ...found.params, ...params, video } } });

  const setVideo = async (layer: LayerModel, found: VideoOfLayer, video: LiveVideoParams, params?: Partial<LiveFileParams>) => {
    const meta = withVideo(layer, found, video, params);
    ref.current.claim(layer.id, meta);
    await ref.current.updateLayer(layer.id, { meta });
  };

  /** Moves, trims or speeds up a video together with its sound (one undo step) */
  const change = (layerId: string, next: LiveVideoParams) => ref.current.asOneStep(async () => {
    const d = ref.current;
    const layer = layerById(layerId);
    const found = videoOf(layer);
    const video = normalizeLiveVideo(next);
    if (!layer || !found || !video || JSON.stringify(video) === JSON.stringify(found.video)) return;
    if (d.readOnly || !d.canManageLayer(layer)) return d.warn(d.t.layers.notYourLayer, 3000);
    const sound = soundFor(layer);
    const sent = setVideo(layer, found, video);
    if (sound && d.canManageLayer(sound)) void d.updateLayer(sound.id, { meta: { ...sound.meta, audio: soundLike(soundOf(sound)!, video, d.fps()) } });
    await sent;
  })();

  /** The sound track gets `next`; a linked video follows. False = not linked, nothing done */
  const changeSound = (layer: LayerModel, next: AudioTrackMeta): boolean => {
    const d = ref.current;
    const video = videoFor(layer), before = soundOf(layer);
    const found = videoOf(video);
    if (!video || !found || !before) return false;
    const after = normalizeAudioTrackMeta(next);
    const moved = videoLike(found.video, before, after, d.fps());
    if (JSON.stringify(moved) === JSON.stringify(found.video)) return false; // volume, mute, name
    if (!d.canManageLayer(video)) {
      d.warn(d.t.layers.notYourLayer, 3000);
      return true;
    }
    void d.asOneStep(async () => {
      const sent = setVideo(video, found, moved);
      void d.updateLayer(layer.id, { meta: { ...layer.meta, audio: soundLike(after, moved, d.fps()) } });
      await sent;
    })();
    return true;
  };

  /** The timeline runs at another speed: linked sounds end with their videos again */
  const fpsChanged = async (scope: readonly LayerModel[], fps: number, onVideos: boolean) => {
    const d = ref.current;
    const scopeIds = new Set(scope.map((layer) => layer.id));
    for (const layer of scope) {
      const found = videoOf(layer);
      if (!found || !d.canManageLayer(layer)) continue;
      const sound = soundFor(layer);
      if (onVideos && found.video.timeline !== fps) await setVideo(layer, found, { ...found.video, timeline: fps });
      if (sound && scopeIds.has(sound.id) && d.canManageLayer(sound)) {
        await d.updateLayer(sound.id, { meta: { ...sound.meta, audio: soundLike(soundOf(sound)!, found.video, fps) } });
      }
    }
  };

  /** A sound track of the same file, nearest to the video, that is not linked to another one */
  const looseSound = (layer: LayerModel): LayerModel | null => {
    const found = videoOf(layer);
    if (!found) return null;
    let best: LayerModel | null = null, distance = Infinity;
    for (const l of ref.current.layersRef.current ?? []) {
      const sound = soundOf(l);
      if (sound?.localAssetId !== SOUND + found.params.contentHash || (sound.link && videoFor(l))) continue;
      const d = Math.abs(sound.startFrame - found.video.start);
      if (d < distance) [best, distance] = [l, d];
    }
    return best;
  };

  const setLinked = (layerId: string, on: boolean) => ref.current.asOneStep(async () => {
    const d = ref.current;
    const layer = layerById(layerId);
    const found = videoOf(layer);
    if (!layer || !found) return;
    const sound = on ? looseSound(layer) : soundFor(layer);
    if (!sound || !d.canManageLayer(layer) || !d.canManageLayer(sound)) return;
    const { link: _v, ...video } = found.video;
    const { link: _s, ...audio } = soundOf(sound)!;
    const link = on ? safeRandomUuid() : null;
    const sent = setVideo(layer, found, link ? { ...video, link } : video);
    void d.updateLayer(sound.id, { meta: { ...sound.meta, audio: link ? { ...soundLike(audio, video, d.fps()), link } : audio } });
    await sent;
  })();

  /** What the work keeps of this file: all of it, or a small copy. null = the person changed their mind */
  const keepFile = async (
    file: File, clip: VideoClip, hash: string, handle: FileSystemFileHandle | null | undefined, busy: { update: (state: { progress?: number; detail?: string }) => void } | null,
  ): Promise<Pick<LiveFileParams, 'parts' | 'preview' | 'contentHash' | 'mime'> | null> => {
    const d = ref.current, s = d.t.liveLayers;
    let whole = file.size <= MAX_ORIGINAL_BYTES;
    if (whole && d.isRoom && file.size > 4 * 1048576) {
      const answer = await atelierChoose(s.videoShareAsk.replace('{name}', () => file.name).replace('{size}', megabytes(file.size)), {
        title: s.kindVideo, confirmLabel: s.videoShareAll, otherLabel: s.videoShareSmall,
      });
      if (!answer) return null;
      whole = answer === 'confirm';
    }
    const base = { contentHash: hash, mime: /^video\/[\w.+-]{1,60}$/.test(file.type) ? file.type : 'video/mp4' };
    if (whole) return { ...base, parts: await keepOriginal(file) ?? undefined };
    let kept = true;
    await rememberVideo(hash, file, handle).catch(() => { kept = false; });
    const small = await smallCopy(clip, MAX_PREVIEW_BYTES, (done) => busy?.update({ progress: 5 + Math.round(done * 85), detail: s.videoSmallCopy }), () => ref.current.canvasId !== d.canvasId);
    const preview = small && await keepOriginal(small);
    d.warn((kept ? preview ? s.videoKeptHere : s.videoKeptHereOnly : s.videoNoRoom).replace('{size}', megabytes(file.size)), 6000);
    return { ...base, ...(preview && { preview }) };
  };

  /** The sound of a file as a sound asset on this device; null = there is none this device can read */
  const takeSound = async (file: File, hash: string): Promise<{ id: string; duration: number } | null> => {
    const id = SOUND + hash;
    const known = await getStoredAudioAsset(id);
    if (known) return { id, duration: known.durationSec };
    const sound = await soundOfVideo(file).catch(() => null);
    const asset = sound && await importLocalAudioFile(sound, id).catch(() => null);
    return asset && { id, duration: asset.durationSec };
  };

  /** Above what is being edited, but never as a cel of its own */
  const placeForNew = (): { above: string | null; parent: string | null } => {
    const layers = ref.current.layersRef.current ?? [];
    let above = layers.find((l) => l.id === ref.current.activeLayerId()) ?? null;
    for (let at = above, depth = 0; at && depth < 32; depth++) {
      if (at.meta?.animation || soundOf(at)) above = at;
      at = layers.find((l) => l.id === at!.parentId) ?? null;
    }
    return { above: above?.id ?? null, parent: above?.parentId ?? null };
  };

  const openClip = async (file: File): Promise<VideoClip | null> => {
    const clip = await VideoClip.open(file).catch(() => null);
    if (!clip) ref.current.warn(ref.current.t.animation.videoUnsupported, 4000);
    return clip;
  };

  const add = async (file: File, opts: AddVideoOptions = {}): Promise<LayerModel | null> => {
    const d = ref.current;
    if (!d.canvasId || d.readOnly || canvasBusyLock.isLocked()) return null;
    const busy = canvasBusyLock.acquire({ reason: 'image-import', messageKey: 'imageImport', progress: 2, detail: file.name, timeoutMs: 600_000 });
    let clip: VideoClip | null = null;
    let made: LayerModel | null = null;
    let end = 0;
    try {
      clip = await openClip(file);
      if (!clip) return null;
      const { width, height, duration, fps: fileFps, hasAudio } = clip.info;
      const hash = await videoFingerprint(file);
      const kept = await keepFile(file, clip, hash, opts.handle, busy);
      if (!kept) return null;
      const fps = d.hasTracks() ? d.fps() : opts.fps ?? Math.max(1, Math.min(60, Math.round(fileFps) || 24));
      const link = safeRandomUuid();
      const { place } = opts;
      const video = normalizeLiveVideo({
        duration, fps: fileFps, start: place?.startFrame ?? opts.start ?? (d.isTimelineOpen() ? d.time() : 0),
        in: opts.from ?? 0, out: opts.to ?? duration, speed: 1, timeline: fps, link,
      });
      if (!video) return null;
      const scale = Math.min(d.width / width, d.height / height);
      const placement = { x: Math.round((d.width - width * scale) / 2), y: Math.round((d.height - height * scale) / 2), scale };
      const base: LiveFileParams = { fileName: file.name || 'video.mp4', width, height, placement, resample: resampleChoice('transform'), ...kept, video };
      const c = place?.corners;
      const matrix: LiveAffine = c
        ? [(c[1][0] - c[0][0]) / width, (c[1][1] - c[0][1]) / width, (c[2][0] - c[0][0]) / height, (c[2][1] - c[0][1]) / height, c[0][0], c[0][1]]
        : liveFileMatrix({ placement });
      const live: LiveLayerMeta = { kind: 'file', params: placeLiveFile(base, matrix), bake: { rev: 0, fingerprint: '' } };
      busy.update({ progress: 92, detail: file.name });
      const sound = hasAudio ? await takeSound(file, hash) : null;
      if (hasAudio && !sound) d.warn(d.t.liveLayers.videoSoundUnreadable, 4000);
      const at = place ? { above: place.afterId, parent: place.parentId } : placeForNew();
      const name = nameOf(file.name) || d.t.liveLayers.kindVideo;
      await d.asOneStep(async () => {
        made = await d.createLayer(name, 'normal', 'raster', at.above, at.parent, { meta: { live }, select: false });
        if (!made) return;
        d.claim(made.id, made.meta);
        if (place && (place.opacity !== 1 || !place.visible)) await d.updateLayer(made.id, { opacity: place.opacity, isVisible: place.visible });
        if (!sound) return;
        const audio = { ...soundLike(normalizeAudioTrackMeta({ localAssetId: sound.id, fileName: file.name, durationSec: sound.duration }), video, fps), link };
        const there = place?.soundLayerId ? layerById(place.soundLayerId) : undefined;
        const before = soundOf(there);
        if (there && before) await d.updateLayer(there.id, { meta: { ...there.meta, audio: { ...audio, volume: before.volume, muted: before.muted } } });
        else await d.createLayer(name, 'normal', 'group', made.id, made.parentId ?? null, { meta: { audio }, select: false });
      })();
      if (!made) return null;
      end = video.start + liveVideoLength(video, fps);
      d.openTimeline();
      d.selectLayer((made as LayerModel).id);
    } finally {
      clip?.destroy();
      busy.release();
    }
    // The timeline was set to a length that cuts the video off
    const length = d.setLength();
    if (length && end > length && !opts.place) {
      const seconds = (frames: number) => (frames / d.fps()).toFixed(1);
      if (await atelierConfirm(d.t.liveLayers.videoLonger.replace('{length}', seconds(length)).replace('{end}', seconds(end)), { title: d.t.liveLayers.kindVideo, confirmLabel: d.t.liveLayers.videoLongerYes, cancelLabel: d.t.liveLayers.videoLongerNo })) {
        d.onSetLength(Math.min(MAX_TIMELINE_FRAMES, end));
      }
    }
    return made;
  };

  /** Chooses the file again: the same one is simply found, another one takes its place */
  const replace = async (layer: LayerModel) => {
    const d = ref.current, s = d.t.liveLayers;
    const picked = await pickVideoFile();
    const found = videoOf(layerById(layer.id));
    if (!picked || !found || canvasBusyLock.isLocked()) return;
    const busy = canvasBusyLock.acquire({ reason: 'image-import', messageKey: 'imageImport', progress: 2, detail: picked.file.name, timeoutMs: 600_000 });
    let clip: VideoClip | null = null;
    try {
      const { file, handle } = picked;
      const hash = await videoFingerprint(file);
      if (hash === found.params.contentHash) {
        await rememberVideo(hash, file, handle).catch(() => undefined);
        await takeSound(file, hash);
        d.stageRef.current?.retry(layer.id, true);
        return;
      }
      clip = await openClip(file);
      const kept = clip && await keepFile(file, clip, hash, handle, busy);
      if (!clip || !kept) return;
      const { width, height, duration, fps, hasAudio } = clip.info;
      const { parts: _parts, preview: _preview, ...old } = found.params;
      const fits = found.video.out <= duration + 0.05 && found.video.out < found.video.duration;
      const video = normalizeLiveVideo({ ...found.video, duration, fps, ...(fits ? {} : { in: 0, out: duration }) })!;
      const params: LiveFileParams = { ...swapFile(old, { fileName: file.name, width, height, resample: old.resample, ...kept }), video };
      const sound = hasAudio ? await takeSound(file, hash) : null;
      const track = soundFor(layer);
      await d.asOneStep(async () => {
        const now = layerById(layer.id) ?? layer;
        const meta: LayerMeta = { ...now.meta, live: { ...found.live, params } };
        d.claim(layer.id, meta);
        await d.updateLayer(layer.id, { meta });
        if (sound && track && d.canManageLayer(track)) {
          await d.updateLayer(track.id, { meta: { ...track.meta, audio: soundLike({ ...soundOf(track)!, localAssetId: sound.id, fileName: file.name, durationSec: sound.duration }, video, d.fps()) } });
        }
      })();
      d.warn(s.videoReplaced, 2500);
    } finally {
      clip?.destroy();
      busy.release();
    }
  };

  /** The whole file goes into the work, for every device and everyone in the room */
  const embed = async (layer: LayerModel) => {
    const d = ref.current, s = d.t.liveLayers;
    const found = videoOf(layer);
    if (!found) return;
    const { preview: _preview, ...params } = found.params;
    const blob = await d.readVideo(layer, params, true);
    if (!blob) return d.warn(s.videoMissing.replace('{name}', () => params.fileName), 4500);
    const parts = await keepOriginal(blob);
    if (!parts) return d.warn(s.videoTooBig, 4500);
    await d.asOneStep(async () => {
      const meta: LayerMeta = { ...layer.meta, live: { ...found.live, params: { ...params, parts } } };
      d.claim(layer.id, meta);
      await d.updateLayer(layer.id, { meta });
    })();
    d.warn(s.fileEmbedded, 2500);
  };

  /** 轉成動畫格: an animation folder with a cel for every picture the timeline shows */
  const toCels = async (layer: LayerModel): Promise<boolean> => {
    const d = ref.current, s = d.t.liveLayers;
    const found = videoOf(layer);
    const grid = { width: d.width, height: d.height, tileSize: d.tileSize() };
    if (!found || canvasBusyLock.isLocked()) return false;
    const { params, video } = found;
    const fps = d.fps(layer.id), count = liveVideoLength(video, fps);
    const bounds = placedBounds(params, grid);
    if (!bounds) return false;
    const blob = await d.readVideo(layer, params, true);
    const clip = blob && await VideoClip.open(blob).catch(() => null);
    if (!clip) {
      d.warn(s.videoMissing.replace('{name}', () => params.fileName), 4500);
      return false;
    }
    const cels: { time: number; hold: number }[] = [];
    let last = -1;
    for (let i = 0; i < count; i++) {
      const time = Math.min(video.out - 1e-6, video.in + (i + 0.5) / fps * video.speed);
      const index = clip.indexAt(time);
      if (index === last && cels[cels.length - 1].hold < MAX_HOLD) cels[cels.length - 1].hold++;
      else cels.push({ time, hold: 1 });
      last = index;
    }
    let busy: ReturnType<typeof canvasBusyLock.acquire> | null = null;
    try {
      if (cels.length > MAX_VIDEO_FRAMES) {
        d.warn(s.videoTooManyCels.replace('{count}', String(cels.length)).replace('{max}', String(MAX_VIDEO_FRAMES)), 6000);
        return false;
      }
      if (cels.length > 48 && !(await atelierConfirm(s.videoCelsAsk.replace('{count}', String(cels.length)), { title: s.menuToCels, confirmLabel: s.menuToCels }))) return false;
      if (canvasBusyLock.isLocked()) return false;
      busy = canvasBusyLock.acquire({ reason: 'image-import', messageKey: 'imageImport', progress: 2, detail: `0/${cels.length}`, timeoutMs: 600_000 });
      const lock = busy;
      const scratch = document.createElement('canvas');
      return await d.asOneStep(async () => {
        const { live: _live, ...meta } = layer.meta ?? {};
        const folder = await d.createLayer(layer.name, layer.blendMode, 'group', layer.id, layer.parentId ?? null, {
          meta: { ...meta, animation: { fps, ...(d.setLength() ? { length: d.setLength() } : {}) } }, select: false,
        });
        if (!folder) return false;
        await d.updateLayer(folder.id, { opacity: layer.opacity, isVisible: layer.isVisible, ...(layer.clipToBelow ? { clipToBelow: true } : {}) });
        let previous = folder.id;
        let first: string | null = null;
        const stamped: Promise<unknown>[] = [];
        for (let i = 0; i < cels.length; i++) {
          if (ref.current.canvasId !== d.canvasId) return false;
          lock.update({ progress: 2 + Math.round((i + 0.5) / cels.length * 95), detail: `${i + 1}/${cels.length}` });
          const { time, hold } = cels[i];
          const picture = document.createElement('canvas');
          picture.width = bounds.w;
          picture.height = bounds.h;
          const paint = picture.getContext('2d')!;
          await clip.picture(time, (one) => paintVideoPicture(scratch, one, params.width, params.height));
          placeOriginal({ canvas: scratch, scale: 1 }, params, grid, (piece, x, y) => paint.drawImage(piece, x - bounds.x, y - bounds.y));
          const gap = i ? 0 : video.start;
          const cel = await d.createBare(String(i + 1), 'normal', 'raster', previous, folder.id, {
            meta: hold > 1 || gap ? { cel: { hold, ...(gap ? { gapBefore: gap } : {}) } } : null, select: false,
          });
          if (!cel) return false;
          previous = cel.id;
          first ??= cel.id;
          await d.waitForLayerItem(cel.id);
          stamped.push(d.stamp(cel, picture, bounds.x, bounds.y));
          if (stamped.length % 8 === 0) await Promise.allSettled(stamped);
        }
        await Promise.allSettled(stamped);
        const sound = soundFor(layer);
        if (sound && d.canManageLayer(sound)) {
          const { link: _link, ...audio } = soundOf(sound)!;
          await d.updateLayer(sound.id, { meta: { ...sound.meta, audio } });
        }
        await d.deleteLayer(layer.id);
        if (first) d.selectLayer(first);
        return true;
      })();
    } catch (error) {
      console.warn('[video] cels', error);
      d.warn(d.t.animation.videoUnsupported, 4000);
      return false;
    } finally {
      clip.destroy();
      busy?.release();
    }
  };

  const menu = (layer: LayerModel, blocked: string | null): LiveMenuItem[] => {
    const s = ref.current.t.liveLayers;
    const found = videoOf(layer);
    if (!found) return [];
    const items: LiveMenuItem[] = [{ id: 'replaceVideo', label: s.menuReplaceVideo, disabledReason: blocked, onClick: () => void replace(layer) }];
    if (!found.params.parts) items.push({ id: 'embed', label: s.menuEmbedFile, disabledReason: blocked, onClick: () => void embed(layer) });
    if (soundFor(layer)) items.push({ id: 'unlinkSound', label: s.menuUnlinkSound, disabledReason: blocked, onClick: () => void setLinked(layer.id, false) });
    else if (looseSound(layer)) items.push({ id: 'linkSound', label: s.menuLinkSound, disabledReason: blocked, onClick: () => void setLinked(layer.id, true) });
    items.push({ id: 'toCels', label: s.menuToCels, disabledReason: blocked, onClick: () => void toCels(layer) });
    return items;
  };

  // The sound of a video from another device is taken out of the video again
  const wanted = deps.layers.filter((l) => soundOf(l)?.localAssetId.startsWith(SOUND)).map((l) => soundOf(l)!.localAssetId).join('|');
  const seen = useRef(new Set<string>()).current;
  useEffect(() => {
    if (!wanted) return;
    let stopped = false;
    const look = async () => {
      for (const id of new Set(wanted.split('|'))) {
        if (stopped || seen.has(id)) continue;
        seen.add(id);
        if (await getStoredAudioAsset(id)) continue;
        const layer = ref.current.layersRef.current?.find((l) => SOUND + videoOf(l)?.params.contentHash === id);
        const blob = layer && await ref.current.readVideo(layer, videoOf(layer)!.params);
        if (!blob || !layer) seen.delete(id);
        else await takeSound(new File([blob], videoOf(layer)?.params.fileName ?? 'video.mp4', { type: blob.type }), id.slice(SOUND.length));
      }
    };
    void look();
    const stop = layerAttachments.onArrival(() => { void look(); });
    return () => {
      stopped = true;
      stop();
    };
  }, [wanted, deps.canvasId]);

  return { add, change, changeSound, fpsChanged, looseSound, setLinked, menu, toCels, soundFor, videoFor };
}
