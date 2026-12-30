import { timelineFps } from '../../engine/video/videoLayer';
import { useCallback, useEffect, useRef, useState } from 'react';
import { shotFoldersOf, hideOtherShots, shotOfLayer, type LayerModel, type StoryboardCutTiming } from '@atelier/shared';
import { animationDisplay, celEntriesOf, isAnimationFolder, trackLength } from '../../engine/AnimationEngine';

/** Which picture stands for a cut: one frame of its shot, or of the canvas when there are no shots */
export interface StoryboardPicturePlan {
  time: number;
  shot: string | null;
}

/** The first frame in [from, to) where something is drawn; null = nothing is */
function firstDrawnFrame(layers: readonly LayerModel[], from: number, to: number, drawn: (layerId: string) => boolean): number | null {
  const byId = new Map(layers.map((l) => [l.id, l]));
  const children = new Map<string, LayerModel[]>();
  for (const l of layers) {
    if (!l.parentId) continue;
    const list = children.get(l.parentId);
    if (list) list.push(l);
    else children.set(l.parentId, [l]);
  }
  const drawnBelow = (l: LayerModel): boolean => l.isVisible !== false && l.layerType !== 'mask'
    && (l.layerType === 'group' ? (children.get(l.id) ?? []).some(drawnBelow) : drawn(l.id));
  /** Shown itself with all its folders; `inTrack` = a cel (or something in one) */
  const placeOf = (l: LayerModel) => {
    let shown = l.isVisible !== false;
    let inTrack = false;
    for (let up = l.parentId ? byId.get(l.parentId) : undefined, depth = 0; up && depth < 64; up = up.parentId ? byId.get(up.parentId) : undefined, depth++) {
      if (up.isVisible === false) shown = false;
      if (isAnimationFolder(up)) inTrack = true;
    }
    return { shown, inTrack };
  };
  let best: number | null = null;
  for (const folder of layers) {
    if (!isAnimationFolder(folder) || !placeOf(folder).shown) continue;
    const entries = celEntriesOf([...(children.get(folder.id) ?? []), folder], folder.id);
    let cursor = 0;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const start = cursor + (entry.gapBefore ?? 0);
      const end = entry.open && i === entries.length - 1 ? Infinity : start + entry.hold;
      cursor = start + entry.hold;
      if (end <= from) continue;
      const at = Math.max(from, start);
      if (at >= to || (best !== null && at >= best)) break;
      const cel = entry.ref === '' ? undefined : byId.get(entry.ref ?? entry.id);
      if (!cel || !drawnBelow(cel)) continue;
      best = at;
      break;
    }
  }
  if (best !== null) return best;
  // Nothing in the tracks: a layer that is always there (a background, a sketch) will do
  const still = layers.some((l) => {
    if (l.layerType === 'group' || l.layerType === 'mask' || !drawn(l.id)) return false;
    const place = placeOf(l);
    return place.shown && !place.inTrack;
  });
  return still ? from : null;
}

/**
 * The picture of every cut that has none of its own. A cut with a shot shows that shot. On a canvas
 * without shots the cuts run along the timeline; the first one also stands for a canvas with no
 * animation at all (that drawing is what becomes the first shot).
 */
export function planStoryboardPictures(
  layers: readonly LayerModel[],
  cuts: readonly StoryboardCutTiming[],
  shotLinks: Readonly<Record<string, string>>,
  drawn: (layerId: string) => boolean,
): Record<string, StoryboardPicturePlan> {
  const out: Record<string, StoryboardPicturePlan> = {};
  const hasShots = shotFoldersOf(layers).length > 0;
  let length = 0;
  if (!hasShots) {
    for (const folder of layers) {
      if (!isAnimationFolder(folder)) continue;
      const set = Number(folder.meta?.animation?.length) || 0;
      length = Math.max(length, set > 0 ? set : trackLength(celEntriesOf(layers as LayerModel[], folder.id)));
    }
  }
  for (const { cut, startFrame, endFrame } of cuts) {
    if (cut.thumbnailDataUrl) continue;
    const shot = shotLinks[cut.id] ?? null;
    if (shot) {
      const own = layers.filter((l) => shotOfLayer(layers, l.id) === shot);
      const time = firstDrawnFrame(own, 0, Infinity, drawn);
      if (time !== null) out[cut.id] = { time, shot };
    } else if (!hasShots && (startFrame === 0 || startFrame < length)) {
      const time = firstDrawnFrame(layers, startFrame, endFrame, drawn);
      if (time !== null) out[cut.id] = { time, shot: null };
    }
  }
  return out;
}

export interface StoryboardPictureSource {
  getLayers(): LayerModel[];
  /** The layer panel's small picture of a layer: null = nothing on it (or not made yet); a new address = it changed */
  getLayerThumb(layerId: string): string | null;
  subscribe(cb: () => void): () => void;
  /** That frame of that shot as a picture, without showing it on the canvas */
  render(plan: StoryboardPicturePlan): Promise<string | null>;
  /** Drawing, playing or saving: wait */
  busy(): boolean;
  width: number;
  height: number;
  bgColor: string;
}

const SETTLE_MS = 350;
const RETRY_MS = 600;

/** Numbers for objects, so that a changed one gives another key */
const objectIds = new WeakMap<object, number>();
let nextObjectId = 1;
const idOf = (value: unknown) => {
  if (!value || typeof value !== 'object') return 0;
  let id = objectIds.get(value);
  if (!id) objectIds.set(value, (id = nextObjectId++));
  return id;
};

/** Everything the picture depends on, as text */
function pictureKey(source: StoryboardPictureSource, layers: LayerModel[], plan: StoryboardPicturePlan): string {
  const shown = animationDisplay(hideOtherShots(layers, plan.shot),
    { time: plan.time, activeFolderId: null, onion: null, only: null, light: null, fps: timelineFps(layers, plan.shot) }, source.width, source.height);
  const parts = [`${plan.shot ?? ''}@${plan.time}`, source.bgColor, `${source.width}x${source.height}`];
  for (const l of shown) {
    if (!l.isVisible) continue;
    parts.push([l.id, l.layerType === 'group' ? '' : source.getLayerThumb(l.id) ?? '', l.opacity, l.blendMode, l.sortOrder, l.parentId ?? '',
      l.clipToBelow ? 1 : 0, idOf(l.meta), l.renderTransform ? JSON.stringify(l.renderTransform) : '', (l as { renderVideoTime?: number }).renderVideoTime ?? ''].join(':'));
  }
  return parts.join('|');
}

/** One picture for every cut without its own, kept up to date while the storyboard is open */
export function useStoryboardPictures(
  source: StoryboardPictureSource | null,
  cuts: readonly StoryboardCutTiming[],
  shotLinks: Readonly<Record<string, string>>,
): { pictures: Record<string, string>; /** Finish what is being made (before an export) */ settle(): Promise<Record<string, string>> } {
  const [pictures, setPictures] = useState<Record<string, string>>({});
  const picturesRef = useRef(pictures);
  const keysRef = useRef(new Map<string, string>());
  const inputRef = useRef({ source, cuts, shotLinks });
  inputRef.current = { source, cuts, shotLinks };
  const runningRef = useRef<Promise<void> | null>(null);
  const againRef = useRef(false);
  const aliveRef = useRef(true);
  const [tick, setTick] = useState(0);

  const publish = (next: Record<string, string>) => {
    picturesRef.current = next;
    if (aliveRef.current) setPictures(next);
  };

  const refresh = useCallback((): Promise<void> => {
    if (runningRef.current) {
      againRef.current = true;
      return runningRef.current;
    }
    const run = (async () => {
      const { source: src, cuts: list, shotLinks: links } = inputRef.current;
      if (!src) return;
      const plans = planStoryboardPictures(src.getLayers(), list, links, (id) => Boolean(src.getLayerThumb(id)));
      // A cut that has nothing to show any more
      const gone = Object.keys(picturesRef.current).filter((id) => !plans[id]);
      if (gone.length) {
        const next = { ...picturesRef.current };
        for (const id of gone) {
          delete next[id];
          keysRef.current.delete(id);
        }
        publish(next);
      }
      for (const [cutId, plan] of Object.entries(plans)) {
        if (!aliveRef.current || inputRef.current.source !== src) return;
        const key = pictureKey(src, src.getLayers(), plan);
        if (picturesRef.current[cutId] && keysRef.current.get(cutId) === key) continue;
        if (src.busy()) {
          setTimeout(() => aliveRef.current && setTick((n) => n + 1), RETRY_MS);
          return;
        }
        const url = await src.render(plan);
        if (url) {
          keysRef.current.set(cutId, key);
          publish({ ...picturesRef.current, [cutId]: url });
        }
        // Between two pictures the page gets its turn
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    })().finally(() => {
      runningRef.current = null;
      if (againRef.current && aliveRef.current) setTick((n) => n + 1);
      againRef.current = false;
    });
    runningRef.current = run;
    return run;
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);
  useEffect(() => source?.subscribe(() => setTick((n) => n + 1)), [source]);
  useEffect(() => {
    if (!source) return;
    const timer = setTimeout(() => void refresh(), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [source, cuts, shotLinks, tick, refresh]);

  const settle = useCallback(async () => {
    await runningRef.current;
    await refresh();
    return picturesRef.current;
  }, [refresh]);
  return { pictures, settle };
}
