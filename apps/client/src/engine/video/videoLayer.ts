import {
  liveVideoLength, liveVideoTime, normalizeLiveLayerMeta, type LiveFileParams, type LiveLayerMeta, type LiveVideoParams,
} from '@atelier/shared';

export interface VideoOfLayer {
  live: Extract<LiveLayerMeta, { kind: 'file' }>;
  params: LiveFileParams;
  video: LiveVideoParams;
}

type Carrier = { layerType?: string; meta?: unknown };

const known = new WeakMap<object, VideoOfLayer | null>();

/** The video a layer shows; null for every other layer. Quick: asked for every layer on every frame */
export function videoOf(layer: Carrier | null | undefined): VideoOfLayer | null {
  const raw = (layer?.meta as { live?: { kind?: string; params?: { video?: unknown } } } | null | undefined)?.live;
  if (!raw || raw.kind !== 'file' || !raw.params?.video || layer!.layerType !== 'raster') return null;
  let found = known.get(raw);
  if (found === undefined) {
    const live = normalizeLiveLayerMeta(raw);
    found = live?.kind === 'file' && !live.detached && live.params.video ? { live, params: live.params, video: live.params.video } : null;
    known.set(raw, found);
  }
  return found;
}

/** Frames per second of the timeline: the edited track's, any track's, else what the video was added with */
export function timelineFps(layers: ReadonlyArray<Carrier & { id: string; meta?: unknown }>, folderId?: string | null): number {
  const folders = layers.filter((l) => l.layerType === 'group' && Boolean((l.meta as { animation?: unknown } | null | undefined)?.animation));
  const fpsOf = (l: Carrier | undefined) => Number((l?.meta as { animation?: { fps?: number } } | null | undefined)?.animation?.fps) || 0;
  const set = fpsOf(folders.find((f) => f.id === folderId)) || fpsOf(folders[0]);
  if (set || folders.length) return set || 12;
  for (const layer of layers) {
    const fps = videoOf(layer)?.video.timeline;
    if (fps) return fps;
  }
  return 12;
}

/** Frames up to the end of the last video (0 = no videos) */
export function videosEnd(layers: ReadonlyArray<Carrier>, fps: number): number {
  let end = 0;
  for (const layer of layers) {
    const video = videoOf(layer)?.video;
    if (video) end = Math.max(end, video.start + liveVideoLength(video, fps));
  }
  return end;
}

/** The layer as it is at a timeline frame: with the time inside its video, or hidden outside of it */
export function videoAt<T extends Carrier & { isVisible: boolean }>(layer: T, frame: number, fps: number): T & { renderVideoTime?: number } {
  const video = videoOf(layer)?.video;
  if (!video) return layer;
  const time = liveVideoTime(video, frame, fps);
  return time === null ? { ...layer, isVisible: false } : { ...layer, renderVideoTime: Math.round(time * 1e6) / 1e6 };
}
