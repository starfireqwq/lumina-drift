import {
  isSoloFolder, liveVideoLength, liveVideoTime, normalizeLiveLayerMeta,
  type LayerMeta, type LayerModel, type LiveFileParams, type LiveLayerMeta, type LiveVideoParams,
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

type TimelineLayer = Pick<LayerModel, 'id' | 'parentId' | 'sortOrder' | 'isVisible'> & Carrier & { layerType: string };

/** A shot or page owns its descendants. The root timeline owns everything outside those folders. */
export function timelineScopeLayers<T extends TimelineLayer>(layers: readonly T[], anchorId?: string | null): readonly T[] {
  const scopes = new Map<string, string | null>();
  for (const layer of layers) {
    if (isSoloFolder(layer as TimelineLayer & { meta?: LayerMeta | null })) scopes.set(layer.id, layer.id);
  }
  if (!scopes.size) return layers;

  const byId = new Map(layers.map((layer) => [layer.id, layer]));
  const scopeOf = (id: string): string | null => {
    const path = new Set<string>();
    let current = byId.get(id);
    while (current && !scopes.has(current.id) && !path.has(current.id)) {
      path.add(current.id);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    const scope = current ? scopes.get(current.id) ?? null : null;
    for (const ancestor of path) scopes.set(ancestor, scope);
    return scope;
  };
  const scope = anchorId ? scopeOf(anchorId) : null;
  return layers.filter((layer) => scopeOf(layer.id) === scope);
}

const animationOf = (layer: Carrier) => (layer.meta as LayerMeta | null | undefined)?.animation;
export const isTimelineAnimationFolder = (layer: Carrier) =>
  (layer.layerType === 'group' || layer.layerType === 'folder') && Boolean(animationOf(layer));

/** Use the bottommost track with a valid FPS for old timelines with conflicting rates. */
export function timelineFps(layers: readonly TimelineLayer[], anchorId?: string | null): number {
  const scope = timelineScopeLayers(layers, anchorId);
  const folders = scope.filter(isTimelineAnimationFolder);
  folders.sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
  for (const folder of folders) {
    const fps = Number(animationOf(folder)?.fps);
    if (Number.isFinite(fps) && fps >= 1 && fps <= 60) return Math.round(fps);
  }
  if (folders.length) return 12;
  for (const layer of scope) {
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
