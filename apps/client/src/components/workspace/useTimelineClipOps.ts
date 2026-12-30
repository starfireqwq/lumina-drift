import { useCallback, useRef, type ComponentProps, type RefObject } from 'react';
import { planApplyStoryboardToTimeline, type CelMark, type LayerMeta, type LayerModel, type StoryboardDocument, type TileData, type TimelineLabel } from '@atelier/shared';
import {
  MAX_TIMELINE_FRAMES, BLANK_CEL_NAME, folderCelsOf, isAnimationFolder, celInsertAt, celEntriesOf, celLayerOf, entryStart, holdsWithout, MAX_HOLD, normalizeTimelineLabels, placeEntries,
  planBatchMoveTrackClips, planMergeTrackClips, planMoveTrackClip, planRepeatCels, planSplitTrackClip,
  planTrimTrackClip, shownEntries, type AnimationEngine,
} from '../../engine/AnimationEngine';
import { planCelConversion, planImageSequence, planBatchRenameAndOrder, planConvertLayersToAnimation, planInsertRemoveFrames, type BatchRenameOptions } from '../../engine/celBatchOps';
import type { Assignment, Conversion, Placement } from '../timeline/CelWorkflowModals';
import type { useLayerClipboard } from './useLayerClipboard';
import { cropImageDataUrl, type StoryboardCropRect } from '../../engine/storyboardCapture';
import { closeVideoElement, openVideoElement } from '../../engine/video/videoClip';
import type { LayerManager, PixiLayerItem } from '../../engine/LayerManager';
import type { TileEngine } from '../../engine/TileEngine';
import type { Translations } from '../../locales';
import { canvasBusyLock } from '../../services/canvasBusyLock';
import type { CanvasWorkspace } from '../CanvasWorkspace';
import type { useLayerEditHistory } from './useLayerEditHistory';
import { tilesAsync, type diffTilesAsync } from './tools/asyncTiles';
import type { CelGroup } from '../AnimationTimelineBar';
import { atelierConfirm } from '../atelierDialogStore';
import { planMouthPlacement } from '../../utils/lipSync';
import { planVideoFrameSamples, type VideoImportRateMode } from '../../utils/videoFrames';

/** Where an imported video goes instead of a new half-transparent track fitted inside the canvas */
export interface VideoPlacement {
  /** Top left, top right and bottom left corner on the canvas */
  corners?: Array<[number, number]>;
  startFrame: number;
  opacity: number;
  visible: boolean;
  /** The layer it goes next to */
  afterId: string | null;
  parentId: string | null;
}

interface TimelineClipOpsDeps extends Pick<ComponentProps<typeof CanvasWorkspace>,
  'canvas' | 'onCreateLayer' | 'onReorderLayer' | 'onSelectLayer' | 'onUpdateLayerProps'
> {
  shotLayers: LayerModel[];
  shotId: string | null;
  fps: number;
  canCreateAnimFolder: boolean;
  snapshotCopiedLayers: ReturnType<typeof useLayerClipboard>['snapshotCopiedLayers'];
  pasteCopiedLayers: ReturnType<typeof useLayerClipboard>['pasteCopiedLayers'];
  reorderShownLayers: NonNullable<TimelineClipOpsDeps['onReorderLayer']>;
  layersRef: RefObject<LayerModel[]>;
  layerManagerRef: RefObject<LayerManager | null>;
  tileEngineRef: RefObject<TileEngine | null>;
  animEngineRef: RefObject<AnimationEngine | null>;
  animFolder: LayerModel | null;
  animTimelineLength: number;
  t: Translations;
  warn: (message: string, ms?: number) => void;
  readonly canManageLayer: (layer: LayerModel) => boolean;
  canAddCel: (folder: LayerModel | null) => boolean;
  entryLayer: (id: string | undefined) => LayerModel | undefined;
  /** meta.cel with a hold the painter set by hand (a last cel remembers that it ends there) */
  celHeldByHand: (layer: LayerModel, hold: number) => NonNullable<LayerMeta['cel']>;
  setEntryHoldByHand: (entryId: string, hold: number) => void;
  buildNewCelMeta: (folder: LayerModel, sourceLayer: LayerModel | null | undefined, celMeta?: LayerMeta['cel'] | null) => LayerMeta | null;
  mirrorPersonalCelColor: (ids: string[], folder: LayerModel, sourceLayer?: LayerModel | null) => void;
  createLayerWithUndo: (...args: Parameters<NonNullable<TimelineClipOpsDeps['onCreateLayer']>>) => Promise<LayerModel | null>;
  deleteLayerWithUndo: (layerId: string) => Promise<boolean>;
  recordLayerCreation: (created: LayerModel, afterTiles?: TileData[], opts?: { groupId?: string; desc?: string }) => void;
  asOneStep: ReturnType<typeof useLayerEditHistory>['asOneStep'];
  waitForLayerItem: (layerId: string) => Promise<PixiLayerItem | null>;
  waitForLayerState: (ready: () => boolean) => Promise<boolean>;
  waitForLayerModels: (ids: string[]) => Promise<void>;
  readonly stampImportedImage: (layer: LayerModel, source: HTMLCanvasElement, x: number, y: number) => ReturnType<typeof diffTilesAsync>;
  commitTilePatch: (layerId: string, tiles: TileData[], isUndo: boolean, actionDesc: string) => void;
  setIsAnimationTimelineOpen: (open: boolean) => void;
  /** 順移: cels after a deleted one move up */
  ripple: boolean;
}

export function useTimelineClipOps(deps: TimelineClipOpsDeps) {
  const {
    canvas, layersRef, layerManagerRef, tileEngineRef, animEngineRef, animFolder, animTimelineLength, t, warn,
    canAddCel, entryLayer, buildNewCelMeta, mirrorPersonalCelColor, createLayerWithUndo, deleteLayerWithUndo,
    recordLayerCreation, asOneStep, waitForLayerItem, waitForLayerModels, commitTilePatch, setIsAnimationTimelineOpen,
    onCreateLayer, onReorderLayer, onSelectLayer, onUpdateLayerProps,
  } = deps;


  // Cels copied on the timeline (Ctrl+C), with where they sat relative to the first one
  type CopiedCels = { folderId: string; cels: Array<{ id: string; ref?: string; blank?: boolean; isGroup: boolean; offset: number; hold: number }> };
  const animClipboardRef = useRef<CopiedCels[] | null>(null);
  const holdOfLayer = (l: LayerModel) => Math.max(1, Math.min(MAX_HOLD, Math.round(Number(l.meta?.cel?.hold) || 1)));

  /**
   * Sends a placement (placeEntries) of a track: the order of its cels and the holds
   * that put them on their frames. `joining` cels come from another track and join the folder
   * first; `alsoHolds` are hold changes elsewhere (the track they left). Returns false, changing
   * nothing, when another painter's cel would have to change.
   */
  const commitAnimationPlacement = (
    folderId: string,
    placed: Array<{ id: string; hold: number; gapBefore?: number }>,
    joining: LayerModel[] = [],
    alsoHolds: Array<{ id: string; hold: number; gapBefore?: number }> = [],
    pending?: Promise<void>[]
  ): boolean => {
    const ls = layersRef.current;
    const before = celEntriesOf(ls, folderId);
    const changes = [...placed, ...alsoHolds].filter((p) => {
      const l = entryLayer(p.id);
      return !l || holdOfLayer(l) !== p.hold || (p.gapBefore !== undefined && p.gapBefore !== (Number(l.meta?.cel?.gapBefore) || 0));
    });
    if (changes.some((p) => !entryLayer(p.id) || !deps.canManageLayer(entryLayer(p.id)!))) {
      warn(t.celWorkflow.denied, 3000);
      return false;
    }
    const heldMeta = (l: LayerModel, to: { hold: number; gapBefore?: number }): LayerMeta => {
      const cel: NonNullable<LayerMeta['cel']> = { ...l.meta?.cel, hold: to.hold };
      if (holdOfLayer(l) !== to.hold) delete cel.end; // no longer where the painter ended it
      if (to.gapBefore === 0) delete cel.gapBefore;
      else if (to.gapBefore !== undefined) cel.gapBefore = to.gapBefore;
      return { ...l.meta, cel };
    };
    const changed = new Map(changes.map((c) => [c.id, c]));
    const joiningIds = new Set(joining.map((l) => l.id));
    // The server keeps a folder's content right below it: cels join the folder before the new order is sent
    const joined = Promise.all(joining.map((l) => onUpdateLayerProps?.(l.id, {
      parentId: folderId,
      ...(changed.has(l.id) ? { meta: heldMeta(l, changed.get(l.id)!) } : {}),
    })));
    const order = placed.map((p) => p.id);
    const changedOrder = order.join() !== before.map(e => e.id).join();
    if (pending && changedOrder) {
      // Exchange sibling slots only. Nested groups and their masks must travel together.
      const { ascendingIds } = planBatchRenameAndOrder(ls, order, {
        orderBasis: 'keep', renameMode: 'keep', applyOrderToStack: true, canEdit: editable,
      });
      const anchor = order.find(id => editable(id));
      if (anchor && ascendingIds) {
        pending.push(Promise.resolve(deps.reorderShownLayers(anchor, (ascendingIds.indexOf(anchor) + 1) * 10, ascendingIds)));
      }
    } else if (joining.length || changedOrder) {
      const ascending = [...ls].sort((a, b) => a.sortOrder - b.sortOrder).map((l) => l.id);
      const placing = new Set(order);
      const rest = ascending.filter((id) => !placing.has(id));
      // Where the track's cels sit now (an empty folder: right below the folder)
      const lowest = Math.min(...before.map((e) => ascending.indexOf(e.id)).filter((i) => i >= 0));
      const pos = Math.max(0, Number.isFinite(lowest) ? ascending.slice(0, lowest).filter((id) => !placing.has(id)).length : rest.indexOf(folderId));
      rest.splice(pos, 0, ...order);
      void joined.then(() => onReorderLayer?.(order[0], (pos + 1) * 10, rest));
    }
    for (const c of changes) {
      if (joiningIds.has(c.id)) continue;
      const l = entryLayer(c.id)!;
      const update = onUpdateLayerProps?.(l.id, { meta: heldMeta(l, c) });
      if (update) pending?.push(update);
    }
    return true;
  };
  /** One click "on 1s / 2s / 3s / 4s": these cels (every cel of the track when none are given) each stay `hold` frames; later cels follow */
  const setAnimationEntriesHold = (folderId: string, entryIds: string[] | null, hold: number, by = false) => {
    if (canvasBusyLock.isLocked()) return;
    const to = (now: number) => Math.max(1, Math.min(MAX_HOLD, Math.round(by ? now + hold : hold) || 1));
    const pick = entryIds && entryIds.length ? new Set(entryIds) : null;
    const entries = celEntriesOf(layersRef.current, folderId);
    if (!entries.length) return;
    // The last cel alone: it ends there, as when its edge is dragged
    if (pick?.size === 1 && pick.has(entries[entries.length - 1].id)) return deps.setEntryHoldByHand(entryIds![0], to(entries[entries.length - 1].hold));
    commitAnimationPlacement(folderId, entries.map((e) => ({ id: e.id, hold: !pick || pick.has(e.id) ? to(e.hold) : e.hold })));
  };
  /**
   * Lip-sync: from each frame on, the track shows that mouth drawing (a cel of the same track), as a
   * reuse put on the frame, or by retargeting a reuse that starts there. Drawn cels are never changed.
   */
  const placeMouthShapes = asOneStep(async (folderId: string, items: Array<{ frame: number; celId: string }>) => {
    const folder = layersRef.current.find((l) => l.id === folderId) ?? null;
    if (!onCreateLayer || !folder || !canAddCel(folder) || canvasBusyLock.isLocked() || !items.length) return;
    const plan = planMouthPlacement(celEntriesOf(layersRef.current, folderId), items);
    for (const r of plan.retarget) {
      const layer = entryLayer(r.entryId);
      if (layer && deps.canManageLayer(layer)) void onUpdateLayerProps?.(layer.id, { meta: { ...layer.meta, cel: { ...layer.meta?.cel, ref: r.ref } } });
    }
    if (!plan.add.length) return;
    const groupId = `lipsync_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const added: Array<{ id: string; frame: number }> = [];
    let after = celEntriesOf(layersRef.current, folderId).at(-1)?.id ?? folderId;
    for (const a of plan.add) {
      const target = entryLayer(a.celId);
      const created = await onCreateLayer(`↻ ${target?.name ?? ''}`, 'normal', 'group', after, folderId, {
        meta: buildNewCelMeta(folder, target, { ref: a.celId }), select: false,
      });
      if (!created) break;
      recordLayerCreation(created, [], { groupId, desc: t.animation.lipSync });
      added.push({ id: created.id, frame: a.frame });
      after = created.id;
    }
    if (!added.length) return;
    await waitForLayerModels(added.map((a) => a.id));
    const addedIds = new Set(added.map((a) => a.id));
    const others = celEntriesOf(layersRef.current, folderId).filter((e) => !addedIds.has(e.id));
    commitAnimationPlacement(folderId, placeEntries(others, new Map(added.map((a) => [a.id, a.frame])), added.map((a) => ({ id: a.id, hold: 1 }))));
  });
  /** Drag and drop on the timeline: the cels move `delta` frames (into another track too); every other cel keeps its frames */
  const placeAnimationEntries = (entryIds: string[], folderId: string, delta: number) => {
    if (canvasBusyLock.isLocked()) return;
    const ls = layersRef.current;
    const moving = entryIds.map((id) => entryLayer(id)).filter((l): l is LayerModel => Boolean(l?.parentId));
    const target = ls.find((l) => l.id === folderId);
    if (!moving.length || !target) return;
    if (moving.some((l) => !deps.canManageLayer(l))) return warn('選取的格裡有其他畫師的，不能移動。');
    const fromId = moving[0].parentId!;
    if (moving.some((l) => l.parentId !== fromId)) return;
    const crossing = fromId !== folderId;
    if (crossing) {
      if (!canAddCel(target)) return warn('那個動畫資料夾沒有共用，不能把格移過去。');
      for (const l of moving) {
        // A reuse only points inside its own folder
        if (l.meta?.cel?.ref && !entryIds.includes(l.meta.cel.ref)) return warn('重複格只能在同一軌裡移動（或和它重複的那張一起移）。');
        if (celEntriesOf(ls, fromId).some((e) => e.ref === l.id && !entryIds.includes(e.id))) return warn('有一張在原本那一軌被重複使用中，請先刪掉那些重複格（或一起選取）再移到別軌。');
      }
    }
    const from = celEntriesOf(ls, fromId);
    const startOf = new Map(from.map((e, i) => [e.id, entryStart(from, i)]));
    const ids = new Set(moving.map((l) => l.id));
    const starts = new Map(moving.map((l) => [l.id, Math.max(0, (startOf.get(l.id) ?? 0) + delta)]));
    let ok: boolean;
    if (!crossing) {
      ok = commitAnimationPlacement(folderId, placeEntries(from, starts));
    } else {
      // The track they leave keeps its other cels on their frames (the drawing before a gap holds on)
      const left = from.filter((e) => !ids.has(e.id)).map((e) => ({ ...e, start: startOf.get(e.id)! }));
      const leftPlaced = placeEntries(left, new Map());
      const added = from.filter((e) => ids.has(e.id)).map((e) => ({ id: e.id, hold: e.hold, gapBefore: e.gapBefore }));
      ok = commitAnimationPlacement(folderId, placeEntries(celEntriesOf(ls, folderId), starts, added), moving, leftPlaced);
    }
    if (!ok) return;
    const first = moving[0];
    onSelectLayer?.(celLayerOf(from.find((e) => e.id === first.id)) ?? first.id);
  };
  /** Ctrl+C on the timeline: the cels, and where they sat relative to the first one */
  const copyAnimationEntries = (groups: CelGroup[]) => {
    const picked = groups.map(({ folderId, ids }) => {
      const entries = celEntriesOf(layersRef.current, folderId);
      const wanted = new Set(ids);
      let at = 0;
      const cels = entries.flatMap((e) => {
        const start = at + (e.gapBefore ?? 0);
        at = start + e.hold;
        return wanted.has(e.id) ? [{ id: e.id, ref: e.ref, blank: e.blank, isGroup: e.isGroup, offset: start, hold: e.hold }] : [];
      });
      return { folderId, cels };
    }).filter((g) => g.cels.length);
    if (!picked.length) return;
    const first = Math.min(...picked.map((g) => g.cels[0].offset));
    animClipboardRef.current = picked.map((g) => ({ ...g, cels: g.cels.map((c) => ({ ...c, offset: c.offset - first })) }));
    warn(t.animation.celsCopied.replace('{count}', String(picked.reduce((n, g) => n + g.cels.length, 0))), 1500);
  };
  /** Ctrl+V on the timeline: new copies of the copied cels, the first on `frame` (a repeat stays a repeat of the same drawing) */
  const pasteAnimationEntries = asOneStep(async (folderId: string, frame: number) => {
    const clips = animClipboardRef.current;
    if (!clips) return warn('先在時間軸選格子按 Ctrl+C', 2000);
    // Cels of one track go to the track being edited, those of several each back to their own
    if (clips.length === 1) return pasteCels(clips[0], folderId, frame);
    for (const clip of clips) await pasteCels(clip, clip.folderId, frame);
  });
  const pasteCels = async (clip: CopiedCels, folderId: string, frame: number) => {
    const folder = layersRef.current.find((l) => l.id === folderId);
    const lm = layerManagerRef.current;
    const te = tileEngineRef.current;
    if (!onCreateLayer || !folder || !lm || !te) return;
    if (!canAddCel(folder)) return warn('這個動畫資料夾沒有共用，只有建立者能加格。');
    const existing = celEntriesOf(layersRef.current, folderId);
    const usedNames = new Set(existing.map((e) => e.label));
    let n = existing.filter((e) => e.ref === undefined).length + 1;
    const nextName = () => {
      while (usedNames.has(String(n))) n++;
      usedNames.add(String(n));
      return String(n);
    };
    const made: Array<{ id: string; start: number; hold: number }> = [];
    let skipped = 0;
    for (const c of clip.cels) {
      const after = celEntriesOf(layersRef.current, folderId).at(-1)?.id ?? folderId; // the placement below sorts them out
      if (c.blank) {
        // A blank frame pastes as a blank frame, into any track
        const layer = await createLayerWithUndo(BLANK_CEL_NAME, 'normal', 'group', after, folderId, { meta: { cel: { ref: '', hold: c.hold } }, select: false });
        if (layer) made.push({ id: layer.id, start: frame + c.offset, hold: c.hold });
        continue;
      }
      if (c.ref !== undefined) {
        const target = c.ref ? layersRef.current.find((l) => l.id === c.ref) : undefined;
        if (clip.folderId !== folderId || !target) {
          skipped++;
          continue;
        }
        const layer = await createLayerWithUndo(`↻ ${target.name}`, 'normal', 'group', after, folderId, { meta: { cel: { ref: c.ref, hold: c.hold } }, select: false });
        if (layer) made.push({ id: layer.id, start: frame + c.offset, hold: c.hold });
        continue;
      }
      const src = layersRef.current.find((l) => l.id === c.id);
      if (!src || c.isGroup) {
        skipped++;
        continue;
      }
      const coords = lm.occupiedTiles(src.id) ?? te.getAllTileCoords();
      const tiles = coords.length ? await tilesAsync(lm, src.id, coords) : [];
      const layer = await onCreateLayer(nextName(), src.blendMode, 'raster', after, folderId, { meta: { cel: { hold: c.hold } }, select: false });
      const item = layer && (await waitForLayerItem(layer.id));
      if (!layer || !item) continue;
      if (tiles.length) lm.applyTiles(layer.id, tiles);
      recordLayerCreation(layer, tiles);
      commitTilePatch(layer.id, tiles, false, '動畫：貼上影格');
      made.push({ id: layer.id, start: frame + c.offset, hold: c.hold });
    }
    if (skipped) warn(`影格資料夾，以及貼到別軌的重複格不能貼上：略過 ${skipped} 格`, 3000);
    if (!made.length) return;
    await waitForLayerModels(made.map((m) => m.id));
    const madeIds = new Set(made.map((m) => m.id));
    const others = celEntriesOf(layersRef.current, folderId).filter((e) => !madeIds.has(e.id));
    commitAnimationPlacement(folderId, placeEntries(others, new Map(made.map((m) => [m.id, m.start])), made));
    onSelectLayer?.(made[0].id);
  };

  /** Cels of several tracks at once: the same frames earlier or later, each on its own track */
  const shiftPickedCels = (groups: CelGroup[], delta: number) => {
    if (canvasBusyLock.isLocked()) return;
    const tracks = groups.map(({ folderId, ids }) => {
      const entries = celEntriesOf(layersRef.current, folderId);
      const wanted = new Set(ids);
      const starts = new Map(entries.flatMap((e, i) => (wanted.has(e.id) ? [[e.id, entryStart(entries, i)] as const] : [])));
      return { folderId, entries, starts };
    }).filter((g) => g.starts.size);
    const by = Math.max(delta, -Math.min(...tracks.flatMap((g) => [...g.starts.values()])));
    if (!by || !tracks.length) return;
    for (const { folderId, entries, starts } of tracks) {
      if (!commitAnimationPlacement(folderId, placeEntries(entries, new Map([...starts].map(([id, s]) => [id, s + by]))))) return;
    }
  };
  const holdPickedCels = (groups: CelGroup[], hold: number, by = false) => {
    for (const { folderId, ids } of groups) setAnimationEntriesHold(folderId, ids, hold, by);
  };
  /** Deletes them after asking once; without 順移 the other cels keep their frames */
  const deletePickedCels = asOneStep(async (groups: CelGroup[]) => {
    if (canvasBusyLock.isLocked()) return;
    const count = groups.reduce((n, g) => n + g.ids.length, 0);
    const all = new Set(groups.flatMap((g) => g.ids));
    const mine = (id: string) => { const l = entryLayer(id); return Boolean(l && deps.canManageLayer(l)); };
    if (!count || [...all].some((id) => !mine(id))) return warn(t.animation.pickedNotMine, 3000);
    const repeats = groups.flatMap((g) => celEntriesOf(layersRef.current, g.folderId)).filter((e) => e.ref && all.has(e.ref) && !all.has(e.id)).length;
    const question = t.animation.deletePickedAsk.replace('{count}', String(count))
      + (repeats ? `\n${t.animation.deletePickedRepeats.replace('{count}', String(repeats))}` : '');
    if (!(await atelierConfirm(question, { tone: 'danger' }))) return;
    for (const { folderId } of groups) {
      const entries = celEntriesOf(layersRef.current, folderId);
      const gone = entries.filter((e) => all.has(e.id) && mine(e.id));
      if (!gone.length) continue;
      const kept = holdsWithout(entries, new Set(gone.map((e) => e.id)));
      if (!deps.ripple && kept.length) {
        const now = new Map(entries.map((e) => [e.id, e]));
        for (const k of kept) {
          const e = now.get(k.id)!;
          if (e.hold === k.hold && (e.gapBefore ?? 0) === (k.gapBefore ?? e.gapBefore ?? 0)) continue;
          const layer = entryLayer(k.id);
          if (!layer || !deps.canManageLayer(layer)) {
            warn(t.animation.pickedNeighbourNotMine, 3000);
            continue;
          }
          const cel: NonNullable<LayerMeta['cel']> = { ...layer.meta?.cel, hold: k.hold };
          delete cel.end;
          if (k.gapBefore) cel.gapBefore = k.gapBefore;
          else if (k.gapBefore === 0) delete cel.gapBefore;
          void onUpdateLayerProps?.(k.id, { meta: { ...layer.meta, cel } });
        }
      }
      for (const e of gone) if (entryLayer(e.id)) await deleteLayerWithUndo(e.id);
    }
  });

  /** Move an entire animation folder clip (or the whole unsplit animation folder) horizontally on the timeline */
  const moveAnimationTrackClip = (folderId: string, clipIndex: number, delta: number) => {
    if (canvasBusyLock.isLocked()) return;
    const ls = layersRef.current;
    const entries = celEntriesOf(ls, folderId);
    const plan = planMoveTrackClip(entries, clipIndex, delta);
    if (!plan) return;
    for (const u of plan.updates) {
      const layer = ls.find((l) => l.id === u.entryId);
      if (!layer || !deps.canManageLayer(layer)) {
        return warn('這個片段包含其他畫師的影格，無法整體移動。');
      }
    }
    for (const u of plan.updates) {
      const layer = ls.find((l) => l.id === u.entryId);
      if (!layer) continue;
      const nextCel: NonNullable<LayerMeta['cel']> = { ...layer.meta?.cel };
      if (u.gapBefore > 0) nextCel.gapBefore = u.gapBefore;
      else delete nextCel.gapBefore;
      if (u.ensureClipBreak) nextCel.clipBreak = true;
      const nextMeta: LayerMeta = { ...layer.meta };
      if (Object.keys(nextCel).length > 0) nextMeta.cel = nextCel;
      else delete nextMeta.cel;
      onUpdateLayerProps?.(layer.id, { meta: nextMeta });
    }
  };
  /** Batch-shift multiple selected clips on the same animation track */
  const batchMoveAnimationTrackClips = (folderId: string, clipIndices: number[], delta: number) => {
    if (canvasBusyLock.isLocked()) return;
    const ls = layersRef.current;
    const entries = celEntriesOf(ls, folderId);
    const plan = planBatchMoveTrackClips(entries, clipIndices, delta);
    if (!plan) return;
    for (const u of plan.updates) {
      const layer = ls.find((l) => l.id === u.entryId);
      if (!layer || !deps.canManageLayer(layer)) {
        return warn('這個片段包含其他畫師的影格，無法整體移動。');
      }
    }
    for (const u of plan.updates) {
      const layer = ls.find((l) => l.id === u.entryId);
      if (!layer) continue;
      const nextCel: NonNullable<LayerMeta['cel']> = { ...layer.meta?.cel };
      if (u.gapBefore > 0) nextCel.gapBefore = u.gapBefore;
      else delete nextCel.gapBefore;
      if (u.ensureClipBreak) nextCel.clipBreak = true;
      const nextMeta: LayerMeta = { ...layer.meta };
      if (Object.keys(nextCel).length > 0) nextMeta.cel = nextCel;
      else delete nextMeta.cel;
      onUpdateLayerProps?.(layer.id, { meta: nextMeta });
    }
  };
  /** Non-destructively trim the start or end edge of a track clip */
  const trimAnimationTrackClip = (folderId: string, clipIndex: number, edge: 'start' | 'end', delta: number) => {
    if (canvasBusyLock.isLocked()) return;
    const ls = layersRef.current;
    // By the edges the timeline shows: a last cel that stays on ends where the timeline does
    const entries = shownEntries(celEntriesOf(ls, folderId), animTimelineLength);
    const plan = planTrimTrackClip(entries, clipIndex, edge, delta);
    if (!plan) return;
    const last = entries[entries.length - 1];
    for (const u of plan.entryUpdates) {
      const layer = ls.find((l) => l.id === u.entryId);
      if (!layer || !deps.canManageLayer(layer)) {
        return warn('這個片段包含其他畫師的影格，無法修剪片段。');
      }
    }
    for (const u of plan.entryUpdates) {
      const layer = ls.find((l) => l.id === u.entryId);
      if (!layer) continue;
      let nextCel: NonNullable<LayerMeta['cel']> = { ...layer.meta?.cel };
      if (u.hold !== undefined) {
        if (u.entryId !== last.id) nextCel.hold = u.hold;
        else if (edge === 'end') nextCel = deps.celHeldByHand(layer, u.hold);
        // Its start moved, not its end: it still stays on, or still ends where it was ended
        else if (last.open) nextCel.hold = Math.max(1, (last.ownHold ?? last.hold) - plan.clampedDelta);
        else {
          nextCel.hold = u.hold;
          if (nextCel.end !== undefined) nextCel.end = u.hold;
        }
      }
      if (u.gapBefore !== undefined) {
        if (u.gapBefore > 0) nextCel.gapBefore = u.gapBefore;
        else delete nextCel.gapBefore;
      }
      if (u.ensureClipBreak) nextCel.clipBreak = true;
      const nextMeta: LayerMeta = { ...layer.meta };
      if (Object.keys(nextCel).length > 0) nextMeta.cel = nextCel;
      else delete nextMeta.cel;
      onUpdateLayerProps?.(layer.id, { meta: nextMeta });
    }
  };
  const captureCanvasForStoryboard = useCallback(async (cropRect?: StoryboardCropRect): Promise<string | null> => {
    const lm = layerManagerRef.current;
    if (!lm) return null;
    try {
      if (!cropRect) return await lm.getCanvasThumbnailAsync(720, { mimeType: 'image/png' });
      if (!canvas) return null;
      const { width, height } = canvas;
      const sourceMaxSide = Math.min(1600, Math.max(width, height, 720));
      const fullUrl = await lm.getCanvasThumbnailAsync(sourceMaxSide, { mimeType: 'image/png' });
      if (!fullUrl) return null;
      return await cropImageDataUrl(fullUrl, width, height, cropRect, { maxSide: 720, mimeType: 'image/png' });
    } catch {
      return null;
    }
  }, [layerManagerRef, canvas?.width, canvas?.height]);
  /** One-click apply Storyboard cuts to Timeline (Shot Markers + Animation Folder clips + optional rough sketches) */
  const applyStoryboardToTimeline = asOneStep(async (
    doc: StoryboardDocument,
    opts: { importSketches: boolean; replaceMarkers: boolean },
  ) => {
    if (!canvas || !onCreateLayer || doc.cuts.length === 0 || canvasBusyLock.isLocked()) return;
    const plan = planApplyStoryboardToTimeline(doc);
    const busy = canvasBusyLock.acquire({
      reason: 'image-import',
      messageKey: 'imageImport',
      progress: 5,
      detail: `0/${plan.clips.length}`,
      timeoutMs: 30_000,
    });
    try {
      const folderMeta: LayerMeta = {
        animation: {
          fps: plan.fps,
          length: plan.totalFrames,
          holdLast: true,
          ...(opts.replaceMarkers ? { labels: plan.labels } : {}),
        },
      };
      const folder = await onCreateLayer(
        `${t.storyboard.openPanel} (${plan.clips.length})`,
        'normal',
        'group',
        null,
        null,
        { meta: folderMeta, select: false },
      );
      if (!folder) return;

      let prevId: string | null = folder.id;
      const stampedJobs: Promise<unknown>[] = [];
      for (let i = 0; i < plan.clips.length; i++) {
        const clip = plan.clips[i];
        busy.update({
          progress: Math.round(((i + 0.4) / plan.clips.length) * 90) + 5,
          detail: `${clip.cutNumber} (${i + 1}/${plan.clips.length})`,
        });
        const celMeta: LayerMeta = {
          cel: {
            hold: clip.durationFrames,
            ...(i > 0 ? { clipBreak: true } : {}),
            ...(clip.note ? { note: clip.note } : {}),
          },
          ...(clip.colorTag ? { paletteColor: clip.colorTag } : {}),
        };
        const created = await onCreateLayer(
          clip.cutNumber,
          'normal',
          'raster',
          prevId,
          folder.id,
          { meta: celMeta, select: i === 0 },
        );
        if (!created) continue;
        prevId = created.id;

        if (opts.importSketches && clip.thumbnailDataUrl) {
          const item = await waitForLayerItem(created.id);
          if (item && layerManagerRef.current) {
            const img = await new Promise<HTMLImageElement | null>((resolve) => {
              const el = new Image();
              el.onload = () => resolve(el);
              el.onerror = () => resolve(null);
              el.src = clip.thumbnailDataUrl!;
            });
            if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
              const scale = Math.min(canvas.width / img.naturalWidth, canvas.height / img.naturalHeight);
              const drawW = Math.max(1, Math.round(img.naturalWidth * scale));
              const drawH = Math.max(1, Math.round(img.naturalHeight * scale));
              const off = document.createElement('canvas');
              off.width = drawW;
              off.height = drawH;
              const ctx = off.getContext('2d');
              if (ctx) {
                ctx.drawImage(img, 0, 0, drawW, drawH);
                const x = Math.max(0, Math.round((canvas.width - drawW) / 2));
                const y = Math.max(0, Math.round((canvas.height - drawH) / 2));
                stampedJobs.push(deps.stampImportedImage(created, off, x, y));
              }
            }
          }
        }
      }
      if (stampedJobs.length > 0) {
        await Promise.allSettled(stampedJobs);
      }
      setIsAnimationTimelineOpen(true);
      animEngineRef.current?.setFps(plan.fps);
      animEngineRef.current?.goTo(0);
    } finally {
      busy.release();
    }
  });
  /**
   * Rotoscope: a video's frames, decoded by the browser, as the cels of a new half-transparent track
   * (one cel every `step` timeline frames, fitted inside the canvas) to trace over on another track.
   */
  const importVideoFrames = asOneStep(async (
    file: File,
    opts: {
      start: number;
      end: number;
      step: number;
      fps: number;
      mode?: VideoImportRateMode;
      importFps?: number;
      keepRealtimeHold?: boolean;
      place?: VideoPlacement;
    },
  ): Promise<boolean> => {
    if (!canvas || !onCreateLayer || canvasBusyLock.isLocked()) return false;
    const fps = Math.max(1, Math.round(opts.fps));
    const plan = planVideoFrameSamples({
      start: opts.start,
      end: opts.end,
      timelineFps: fps,
      mode: opts.mode,
      step: opts.step,
      importFps: opts.importFps,
      keepRealtimeHold: opts.keepRealtimeHold,
    });
    const times = plan.times;
    const celHold = Math.max(1, Math.min(MAX_HOLD, Math.round(plan.hold)));
    if (!times.length) return false;
    const busy = canvasBusyLock.acquire({ reason: 'image-import', messageKey: 'imageImport', progress: 2, detail: `0/${times.length}`, timeoutMs: 60_000 });
    let video: HTMLVideoElement | null = null;
    try {
      video = await openVideoElement(file, 15_000).catch(() => null);
      if (!video || !video.videoHeight) {
        warn(t.animation.videoUnsupported, 4000);
        return false;
      }
      const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
      const { place } = opts;
      let drawW = Math.max(1, Math.round(video.videoWidth * scale));
      let drawH = Math.max(1, Math.round(video.videoHeight * scale));
      let x = Math.round((canvas.width - drawW) / 2);
      let y = Math.round((canvas.height - drawH) / 2);
      const corners = place?.corners;
      if (corners) {
        // The part of the placed (possibly turned) picture that is on the canvas
        const [tl, tr, bl] = corners;
        const all = [tl, tr, bl, [tr[0] + bl[0] - tl[0], tr[1] + bl[1] - tl[1]]];
        const [xs, ys] = [all.map((p) => p[0]), all.map((p) => p[1])];
        x = Math.max(0, Math.floor(Math.min(...xs)));
        y = Math.max(0, Math.floor(Math.min(...ys)));
        drawW = Math.min(canvas.width, Math.ceil(Math.max(...xs))) - x;
        drawH = Math.min(canvas.height, Math.ceil(Math.max(...ys))) - y;
        if (drawW < 1 || drawH < 1) return false;
      }
      const groupId = `video_frames_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const desc = t.animation.videoFrames;
      const name = file.name.replace(/\.[^.]+$/, '').slice(0, 60) || t.animation.videoFrames;
      const folder = await onCreateLayer(name, 'normal', 'group', place?.afterId ?? null, place?.parentId ?? null, {
        meta: { animation: place ? { fps, length: animTimelineLength } : { fps, holdLast: true } }, select: false,
      });
      if (!folder) return false;
      recordLayerCreation(folder, [], { groupId, desc });
      void onUpdateLayerProps?.(folder.id, place ? { opacity: place.opacity, isVisible: place.visible } : { opacity: 0.5 });
      let prevId = folder.id;
      const stamped: Promise<unknown>[] = [];
      for (let i = 0; i < times.length; i++) {
        busy.update({ progress: Math.round(((i + 0.5) / times.length) * 95) + 2, detail: `${i + 1}/${times.length}` });
        const target = Math.min(times[i], Math.max(0, (video.duration || times[i]) - 0.001));
        if (video.readyState < 2 || Math.abs(video.currentTime - target) > 1e-4) {
          const el = video;
          const sought = await new Promise<boolean>((resolve) => {
            const done = (ok: boolean) => {
              el.onseeked = el.onerror = null;
              clearTimeout(timer);
              resolve(ok);
            };
            const timer = setTimeout(() => done(false), 15_000);
            el.onseeked = () => done(true);
            el.onerror = () => done(false);
            el.currentTime = target;
          });
          if (!sought) break;
        }
        const off = document.createElement('canvas');
        off.width = drawW;
        off.height = drawH;
        const ctx = off.getContext('2d');
        if (!ctx) break;
        ctx.imageSmoothingQuality = 'high';
        if (corners) {
          const [tl, tr, bl] = corners, w = video.videoWidth, h = video.videoHeight;
          ctx.setTransform((tr[0] - tl[0]) / w, (tr[1] - tl[1]) / w, (bl[0] - tl[0]) / h, (bl[1] - tl[1]) / h, tl[0] - x, tl[1] - y);
          ctx.drawImage(video, 0, 0);
        } else ctx.drawImage(video, 0, 0, drawW, drawH);
        const created = await onCreateLayer(String(i + 1), 'normal', 'raster', prevId, folder.id, {
          meta: celHold > 1 || (!i && place?.startFrame) ? { cel: { hold: celHold, ...(!i && place?.startFrame ? { gapBefore: place.startFrame } : {}) } } : null,
          select: false,
        });
        if (!created) break;
        prevId = created.id;
        await waitForLayerItem(created.id);
        // Its undo step also makes the layer again
        stamped.push(deps.stampImportedImage(created, off, x, y));
      }
      await Promise.allSettled(stamped);
      setIsAnimationTimelineOpen(true);
      return true;
    } finally {
      busy.release();
      if (video) closeVideoElement(video);
    }
  });
  /** Split a track clip at `frame` (CSP-style "Split Clip") */
  const splitAnimationTrackClip = asOneStep(async (folderId: string, frame: number) => {
    const ls = layersRef.current;
    const folder = ls.find((l) => l.id === folderId);
    if (!folder) return;
    const own = celEntriesOf(ls, folderId);
    const entries = shownEntries(own, animTimelineLength);
    const plan = planSplitTrackClip(entries, frame);
    if (!plan) return;
    const last = entries[entries.length - 1];
    const targetLayer = ls.find((l) => l.id === plan.entryId);
    if (!targetLayer || !deps.canManageLayer(targetLayer)) {
      return warn('這一格是其他畫師的，無法分割片段。');
    }
    if (plan.kind === 'mark_break') {
      const nextCel: NonNullable<LayerMeta['cel']> = { ...targetLayer.meta?.cel, clipBreak: true };
      onUpdateLayerProps?.(targetLayer.id, { meta: { ...targetLayer.meta, cel: nextCel } });
      return;
    }
    if (!onCreateLayer || !canAddCel(folder)) {
      return warn('這個動畫資料夾沒有共用，只有建立者能分割片段。');
    }
    const { end, ...leftCel }: NonNullable<LayerMeta['cel']> = { ...targetLayer.meta?.cel, hold: plan.keepHold };
    onUpdateLayerProps?.(targetLayer.id, { meta: { ...targetLayer.meta, cel: leftCel } });
    // The right half of the last cel stays on, or ends where the cel was ended
    const splitLast = plan.entryId === last.id;
    const rightHold = splitLast && last.open ? Math.max(1, (last.ownHold ?? last.hold) - plan.keepHold) : plan.rightHold;
    const rightMeta = buildNewCelMeta(folder, targetLayer, {
      ref: plan.refTargetId,
      hold: rightHold,
      ...(splitLast && !last.open && end !== undefined ? { end: rightHold } : {}),
      clipBreak: true,
    });
    const created = await createLayerWithUndo(plan.refName, 'normal', 'group', plan.insertAfterId, folderId, {
      meta: rightMeta,
      select: false,
    });
    if (created) mirrorPersonalCelColor([created.id], folder, targetLayer);
  });
  /** Merge a split clip with the preceding clip on the same track */
  const mergeAnimationTrackClips = asOneStep(async (folderId: string, rightClipIndex: number) => {
    const ls = layersRef.current;
    const entries = celEntriesOf(ls, folderId);
    const plan = planMergeTrackClips(entries, rightClipIndex);
    if (!plan) return;
    const rightLayer = ls.find((l) => l.id === plan.rightFirstEntryId);
    const prevLayer = plan.absorbIntoPrevEntryId ? ls.find((l) => l.id === plan.absorbIntoPrevEntryId) : undefined;
    if (!rightLayer || !deps.canManageLayer(rightLayer) || (prevLayer && !deps.canManageLayer(prevLayer))) {
      return warn('這個片段包含其他畫師的影格，無法組合片段。');
    }
    if (prevLayer && plan.newPrevHold !== undefined) {
      const prevCel: NonNullable<LayerMeta['cel']> = { ...prevLayer.meta?.cel, hold: plan.newPrevHold };
      delete prevCel.end;
      // It takes over the last cel: ended by the painter, it still ends there
      const lastEntry = entries[entries.length - 1];
      if (plan.removeRightEntryId === lastEntry.id && !lastEntry.open && rightLayer.meta?.cel?.end !== undefined) prevCel.end = plan.newPrevHold;
      onUpdateLayerProps?.(prevLayer.id, { meta: { ...prevLayer.meta, cel: prevCel } });
    }
    if (plan.removeRightEntryId) {
      await deleteLayerWithUndo(plan.removeRightEntryId);
      return;
    }
    const nextCel: NonNullable<LayerMeta['cel']> = { ...rightLayer.meta?.cel };
    delete nextCel.clipBreak;
    delete nextCel.gapBefore;
    const nextMeta: LayerMeta = { ...rightLayer.meta };
    if (Object.keys(nextCel).length > 0) nextMeta.cel = nextCel;
    else delete nextMeta.cel;
    onUpdateLayerProps?.(rightLayer.id, { meta: nextMeta });
  });
  /** Update key/inbetween mark (○/●) or memo note on a single cel */
  const updateAnimationCelMeta = (entryId: string, patch: { mark?: CelMark | null; note?: string | null }) => {
    const layer = layersRef.current.find((l) => l.id === entryId);
    if (!layer) return;
    if (!deps.canManageLayer(layer)) return warn('這一格是其他畫師的，只有他能編輯記號或備註。');
    const cel: NonNullable<LayerMeta['cel']> = { ...layer.meta?.cel };
    if (patch.mark !== undefined) {
      if (patch.mark === 'key' || patch.mark === 'inbetween') cel.mark = patch.mark;
      else delete cel.mark;
    }
    if (patch.note !== undefined) {
      const cleaned = typeof patch.note === 'string' ? patch.note.trim().slice(0, 120) : '';
      if (cleaned) cel.note = cleaned;
      else delete cel.note;
    }
    const nextMeta: LayerMeta = { ...layer.meta };
    if (Object.keys(cel).length > 0) nextMeta.cel = cel;
    else delete nextMeta.cel;
    onUpdateLayerProps?.(layer.id, { meta: nextMeta });
  };
  /** Save timeline frame labels on the active animation folder */
  const setAnimationLabels = (labels: TimelineLabel[]) => {
    if (!animFolder || !deps.canManageLayer(animFolder)) return;
    const cleaned = normalizeTimelineLabels(labels);
    const animation: NonNullable<LayerMeta['animation']> = { fps: 12, ...animFolder.meta?.animation };
    if (cleaned.length > 0) animation.labels = cleaned;
    else delete animation.labels;
    onUpdateLayerProps?.(animFolder.id, { meta: { ...animFolder.meta, animation } });
  };
  /**
   * Repeat a selected run of cels using ref entries (single grouped undo step).
   * Rejects the entire batch without creating anything if it would touch or shift another painter's cel.
   */
  const repeatAnimationEntries = asOneStep(async (
    folderId: string,
    entryIds: string[],
    opts: { mode: 'count' | 'toEnd'; count: number },
  ): Promise<boolean> => {
    const folder = layersRef.current.find((l) => l.id === folderId);
    if (!onCreateLayer || !folder) return false;
    if (!canAddCel(folder)) {
      warn('這個動畫資料夾沒有共用，只有建立者能加格。');
      return false;
    }
    const entries = celEntriesOf(layersRef.current, folderId);
    const pickedSet = new Set(entryIds);
    const pickedIndices: number[] = [];
    entries.forEach((e, i) => { if (pickedSet.has(e.id)) pickedIndices.push(i); });
    if (pickedIndices.length === 0) return false;

    const lastPickedIdx = pickedIndices[pickedIndices.length - 1];
    const touchedIds = new Set<string>([
      ...pickedIndices.map((i) => entries[i].id),
      ...entries.slice(lastPickedIdx + 1).map((e) => e.id),
    ]);
    for (const id of touchedIds) {
      const l = entryLayer(id);
      if (!l || !deps.canManageLayer(l)) {
        warn('重複指定會動到其他畫師的格，已取消整批操作。', 3200);
        return false;
      }
    }

    const plan = planRepeatCels(entries, pickedIndices.map((i) => entries[i].id), {
      mode: opts.mode,
      count: opts.count,
      targetEndFrame: animTimelineLength,
    });
    if (plan.items.length === 0) return false;

    const groupId = `anim_repeat_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    let afterId = entries[lastPickedIdx].id;
    const createdIds: string[] = [];
    for (const item of plan.items) {
      const celMeta: NonNullable<LayerMeta['cel']> = {
        ref: item.ref,
        ...(item.hold > 1 ? { hold: item.hold } : {}),
      };
      const created = await onCreateLayer(item.name, 'normal', 'group', afterId, folderId, {
        meta: { cel: celMeta },
        select: false,
      });
      if (!created) break;
      afterId = created.id;
      createdIds.push(created.id);
      recordLayerCreation(created, [], { groupId, desc: '動畫：重複指定' });
    }
    if (createdIds.length > 0) await waitForLayerModels(createdIds);
    return createdIds.length > 0;
  });

  const denied = () => warn(t.celWorkflow.denied);
  const editable = (id: string) => {
    const l = entryLayer(id);
    return Boolean(l && deps.canManageLayer(l));
  };
  const editableTree = (id: string) => {
    const root = entryLayer(id);
    if (!root || !deps.canManageLayer(root)) return false;
    if (root.layerType !== 'group') return true;
    const children = new Map<string, LayerModel[]>();
    for (const l of layersRef.current) {
      if (!l.parentId) continue;
      const group = children.get(l.parentId) ?? [];
      group.push(l);
      children.set(l.parentId, group);
    }
    const queue = new Set([id]);
    for (const parent of queue) for (const child of children.get(parent) ?? []) {
      if (isAnimationFolder(child) || (child.layerType !== 'mask' && !deps.canManageLayer(child))) return false;
      queue.add(child.id);
    }
    return true;
  };
  const writableFolder = (id: string) => {
    const f = entryLayer(id);
    return f && isAnimationFolder(f) && canAddCel(f) && !canvasBusyLock.isLocked() ? f : null;
  };
  const directChild = (folderId: string, id: string) => {
    const l = entryLayer(id);
    return l && l.parentId === folderId && l.layerType !== 'mask' ? l : null;
  };
  const nextName = (folderId: string) => {
    const bodies = folderCelsOf(layersRef.current, folderId);
    const names = new Set(bodies.map(c => c.label));
    let i = bodies.length + 1;
    while (names.has(String(i))) i++;
    return String(i);
  };
  type Timing = { id: string; hold: number; gapBefore?: number };
  type Cel = NonNullable<LayerMeta['cel']>;
  const deepCopy = async (source: LayerModel, folderId: string, above: string, name: string, cel: Cel) => {
    const clip = await deps.snapshotCopiedLayers([source.id]);
    const root = clip?.items[0];
    if (!clip || !root) return null;
    root.model = { ...root.model, name, meta: { ...root.model.meta, cel } };
    // The duplicate anchor records the entire tree, including masks and strokes, in history.
    try {
      return await deps.pasteCopiedLayers(clip, source, { above, parentId: folderId, keepNames: true });
    } catch {
      return null;
    }
  };
  const writePlacement = async (folderId: string, placed: Timing[]) => {
    if (!placed.length) return;
    // A reparent or an unassignment may arrive after its request resolves.
    const ready = await deps.waitForLayerState(() => {
      const current = new Set(celEntriesOf(layersRef.current, folderId).map(e => e.id));
      return current.size === placed.length && placed.every(p => current.has(p.id));
    });
    if (!ready) return warn(t.alerts.operationFailed);
    const pending: Promise<void>[] = [];
    if (!commitAnimationPlacement(folderId, placed, [], [], pending)) return false;
    await Promise.all(pending);
    return true;
  };

  // Plan before creating any layers. Reserve the full inserted interval, including holds.
  const insertPlan = (folderId: string, frame: number, holds: number[], ripple = deps.ripple) => {
    const entries = celEntriesOf(layersRef.current, folderId);
    const starts = new Map<string, number>();
    const indexes = new Map<string, number>();
    let end = frame;
    const added = holds.map((hold, i) => {
      const id = '@insert-' + i;
      indexes.set(id, i);
      starts.set(id, end);
      end += hold;
      return { id, hold };
    });
    let cursor = 0;
    let occupied = end;
    let splitTail = 0;
    const base = entries.map(e => {
      const at = cursor + (e.gapBefore ?? 0);
      cursor = at + e.hold;
      if (at < frame) {
        splitTail = Math.max(0, cursor - frame);
        return { ...e, start: at, hold: Math.min(e.hold, frame - at) };
      }
      const start = ripple ? at + end - frame - splitTail : Math.max(at, occupied);
      const hold = ripple ? e.hold : Math.max(1, cursor - start);
      occupied = start + hold;
      return { ...e, start, hold };
    });
    const ordered = placeEntries(base, starts, added);
    // placeEntries extends an exposure through empty space. Keep explicit gaps, including
    // a lead-in on an empty track, and preserve each planned exposure's own duration.
    const positions = new Map(base.map(e => [e.id, e]));
    let previousEnd = 0;
    const placed = ordered.map(({ id }) => {
      const old = positions.get(id);
      const start = old?.start ?? starts.get(id)!;
      const hold = old?.hold ?? added[indexes.get(id)!].hold;
      const gapBefore = start - previousEnd;
      previousEnd = start + hold;
      return { id, hold, gapBefore };
    });
    if (placed.some(p => {
      const e = positions.get(p.id);
      return e && (holdOfLayer(entryLayer(p.id)!) !== p.hold || (e.gapBefore ?? 0) !== p.gapBefore) && !editable(p.id);
    })) return null;
    return (ids: string[]) => placed.map(p => ({ ...p, id: starts.has(p.id) ? ids[indexes.get(p.id)!] : p.id }));
  };

  const applyBatchRenameAndOrder = asOneStep(async (ids: string[], opts: BatchRenameOptions, live = false) => {
    if (canvasBusyLock.isLocked()) return;
    const reorder = live ? onReorderLayer : deps.reorderShownLayers;
    const plan = planBatchRenameAndOrder(live ? layersRef.current : deps.shotLayers, ids, { ...opts, canEdit: editable });
    const first = plan.orderedIds[0];
    const ascending = plan.ascendingIds;
    if (live && (!onUpdateLayerProps || (ascending?.length && !reorder))) return;
    if (plan.skippedOthers) denied();
    for (const r of plan.renames) await onUpdateLayerProps?.(r.id, { name: r.newName });
    const reordered = Boolean(first && ascending?.length && reorder);
    if (first && ascending?.length) await reorder?.(first, (ascending.indexOf(first) + 1) * 10, ascending);
    return { orderedIds: plan.orderedIds, renames: plan.renames, skippedOthers: plan.skippedOthers, reordered };
  });

  const addLayers = async (ids: string[], opts: Conversion, destination: string | null, frame: number, live?: { folderName?: string }) => {
    if (canvasBusyLock.isLocked() || !onUpdateLayerProps) return;
    const layers = live ? layersRef.current : deps.shotLayers;
    const byId = new Map(layers.map(l => [l.id, l]));
    const roots = planConvertLayersToAnimation(layers, ids, opts).items;
    const allowed = roots.filter(({ sourceId }) => {
      const source = byId.get(sourceId)!;
      if (!editableTree(sourceId) || source.meta?.page || source.meta?.animation || source.meta?.cel?.ref !== undefined || source.meta?.shot || source.meta?.camera || source.meta?.audio) return false;
      for (let p = source.parentId; p; p = byId.get(p)?.parentId ?? null) {
        const ancestor = byId.get(p);
        if (ancestor && isAnimationFolder(ancestor)) return false;
      }
      for (let p = destination; p; p = byId.get(p)?.parentId ?? null) if (p === sourceId) return false;
      return true;
    });
    if (allowed.length !== roots.length) denied();
    if (!allowed.length || (live && allowed.length !== roots.length)) return;
    const { items } = planConvertLayersToAnimation(layers, allowed.map(i => i.sourceId), opts);
    if (destination ? !writableFolder(destination) : !deps.canCreateAnimFolder) return denied();
    const folder = destination ? entryLayer(destination) : await createLayerWithUndo(
      live?.folderName?.trim() || t.celWorkflow.folder + ' ' + (deps.shotLayers.filter(isAnimationFolder).length + 1), 'normal', 'group',
      null, deps.shotId, { meta: { animation: { fps: deps.fps, holdLast: true } }, select: false });
    if (!folder) return;
    await waitForLayerModels([folder.id]);
    const place = insertPlan(folder.id, frame, items.map(i => i.hold));
    if (!place) return denied();
    const made: string[] = [];
    for (const i of items) {
      const l = entryLayer(i.sourceId)!;
      const cel = { ...l.meta?.cel, hold: i.hold, unassigned: undefined, gapBefore: undefined, end: undefined };
      if (opts.copyInsteadOfMove) {
        const id = await deepCopy(l, folder.id, made.at(-1) ?? folder.id, i.newName, cel);
        if (!id) return warn(t.alerts.operationFailed);
        made.push(id);
      } else {
        await onUpdateLayerProps(l.id, { name: i.newName, parentId: folder.id, meta: { ...l.meta, cel } });
        made.push(l.id);
      }
    }
    const written = await writePlacement(folder.id, place(made));
    if (live && !written) return;
    setIsAnimationTimelineOpen(true);
    animEngineRef.current?.goTo(frame);
    onSelectLayer?.(made[0]);
    return { folderId: folder.id, celIds: made };
  };
  const convertLayersToAnimation = asOneStep((ids: string[], opts: Conversion,
    live?: { destinationFolderId?: string; startFrame: number; folderName?: string }) =>
    addLayers(ids, opts, live?.destinationFolderId ?? null, live?.startFrame ?? 0, live));
  const dropLayersToTimeline = asOneStep((ids: string[], folderId: string | null, frame: number, copyMode: boolean) =>
    addLayers(ids, { order: 'bottomToTop', hold: 1, renameMode: 'keep', copyInsteadOfMove: copyMode }, folderId, frame));

  const singleHold = (folderId: string, frame: number) => {
    if (deps.ripple) return 1;
    const split = celInsertAt(celEntriesOf(layersRef.current, folderId), frame);
    return split?.start === frame ? split.hold : 1;
  };
  const duplicateSpecificCelToFrame = asOneStep(async (folderId: string, celId: string, frame: number, afterCurrent = false, holdOverride?: number) => {
    const entries = celEntriesOf(layersRef.current, folderId);
    const entry = entries.find(e => e.id === celId);
    const target = entry ? celLayerOf(entry) : celId;
    const source = target && directChild(folderId, target);
    if (!source || !writableFolder(folderId) || !editableTree(source.id)) return denied();
    const hold = holdOverride ?? (afterCurrent && deps.ripple ? entry?.hold ?? 1 : singleHold(folderId, frame));
    const place = insertPlan(folderId, frame, [hold]);
    if (!place) return denied();
    const id = await deepCopy(source, folderId, celId, nextName(folderId), { hold });
    if (!id) return warn(t.alerts.operationFailed);
    const written = await writePlacement(folderId, place([id]));
    animEngineRef.current?.goTo(frame);
    onSelectLayer?.(id);
    if (written) return id;
  });

  const unassignCelEntry = asOneStep(async (folderId: string, entryId: string) => {
    const l = directChild(folderId, entryId);
    if (!l || !editable(entryId) || canvasBusyLock.isLocked()) return denied();
    if (l.meta?.cel?.ref !== undefined) await deleteLayerWithUndo(entryId);
    else await onUpdateLayerProps?.(entryId, { meta: { ...l.meta, cel: { ...l.meta?.cel, unassigned: true } } });
  });
  const deleteCelLayer = asOneStep(async (folderId: string, entryId: string) => {
    const l = directChild(folderId, entryId);
    if (!l || !editable(entryId) || canvasBusyLock.isLocked()) return denied();
    if (!editableTree(entryId)) return denied();
    if (await atelierConfirm(t.celWorkflow.deletePrompt.replace('{name}', l.name), { tone: 'danger' })
      && directChild(folderId, entryId) && editableTree(entryId)) await deleteLayerWithUndo(entryId);
  });

  const makeRefCelIndependent = asOneStep(async (folderId: string, entryId: string) => {
    const before = celEntriesOf(layersRef.current, folderId);
    const shell = directChild(folderId, entryId);
    const timing = shell?.meta?.cel;
    const source = timing?.ref && directChild(folderId, timing.ref);
    if (!source || source.meta?.cel?.ref !== undefined || !writableFolder(folderId) || !editable(entryId) || !editableTree(source.id)) return denied();
    const cel = { ...timing };
    delete cel.ref;
    const id = await deepCopy(source, folderId, entryId, nextName(folderId), cel);
    if (!id) return warn(t.alerts.operationFailed);
    await waitForLayerModels([id]);
    if (!await deleteLayerWithUndo(entryId)) return warn(t.alerts.operationFailed);
    await writePlacement(folderId, before.map(e => ({ id: e.id === entryId ? id : e.id, hold: e.hold, gapBefore: e.gapBefore })));
    onSelectLayer?.(id);
  });

  const assign = async (folderId: string, plan: Assignment, placement: Placement, startFrame: number) => {
    if (!writableFolder(folderId) || !plan.length) return denied();
    const replace = placement === 'replaceTrack';
    const bodies = folderCelsOf(layersRef.current, folderId);
    const sources = new Map(bodies.map(c => [c.id, c]));
    const old = celEntriesOf(layersRef.current, folderId);
    // Keep protected siblings in their stack slots, including references and blanks.
    const protectedEntries = replace ? old.filter(e => !editable(e.id)) : [];
    const items = plan.filter(i => sources.has(i.celId) && editable(i.celId));
    if (protectedEntries.length || items.length !== plan.length) denied();
    if (!items.length) return;
    const place = replace ? null : insertPlan(folderId, startFrame, items.map(i => i.hold));
    if (!replace && !place) return denied();
    const used = new Set<string>();
    const made: string[] = [];
    for (const { celId, hold } of items) {
      const l = directChild(folderId, celId);
      if (!l) return warn(t.alerts.operationFailed);
      const info = sources.get(celId)!;
      if (!used.has(celId) && (replace || (info.unassigned && !info.assignedFrames.length))) {
        const cel = { ...l.meta?.cel, unassigned: undefined, hold, gapBefore: undefined, end: undefined };
        await onUpdateLayerProps?.(celId, { meta: { ...l.meta, cel } });
        made.push(celId);
      } else {
        const shell = await createLayerWithUndo('↻ ' + l.name, 'normal', 'group', made.at(-1) ?? folderId, folderId,
          { meta: { cel: { ref: celId, hold } }, select: false });
        if (!shell) return warn(t.alerts.operationFailed);
        made.push(shell.id);
      }
      used.add(celId);
    }
    if (replace) {
      for (const e of old) {
        if (!editable(e.id)) continue;
        if (e.ref !== undefined) {
          if (!await deleteLayerWithUndo(e.id)) return warn(t.alerts.operationFailed);
        } else if (!used.has(e.id)) {
          const l = entryLayer(e.id)!;
          await onUpdateLayerProps?.(e.id, { meta: { ...l.meta, cel: { ...l.meta?.cel, unassigned: true } } });
        }
      }
    }
    const placed: Timing[] = place ? place(made) : made.map((id, i) => ({ id, hold: items[i].hold, gapBefore: 0 }));
    const written = await writePlacement(folderId, [...placed, ...protectedEntries]);
    return written ? made : written;
  };
  const applyBatchSpecifyCels = asOneStep(async (...args: Parameters<typeof assign>) => {
    const result = await assign(...args);
    return Array.isArray(result) ? true : result;
  });
  const assignCelAtFrame = (folderId: string, celId: string, frame: number, hold = singleHold(folderId, frame)) =>
    assign(folderId, [{ celId, hold }], 'atPlayhead', frame);
  const specifyCelAtFrame = asOneStep(async (folderId: string, celId: string, frame: number) => {
    const result = await assignCelAtFrame(folderId, celId, frame);
    return Array.isArray(result) ? true : result;
  });

  const insertRemoveTimelineFrames = asOneStep(async (folderId: string, frame: number, deltaFrames: number) => {
    if (canvasBusyLock.isLocked()) return;
    const plan = planInsertRemoveFrames(celEntriesOf(layersRef.current, folderId), frame, deltaFrames);
    if (plan.affectedIds.some(id => !editable(id))) return denied();
    if (plan.changed) await writePlacement(folderId, plan.entries);
  });
  const reversePicked = asOneStep(async (groups: CelGroup[]) => {
    if (canvasBusyLock.isLocked()) return;
    for (const { folderId, ids } of groups) {
      const entries = celEntriesOf(layersRef.current, folderId);
      const picked = new Set(ids);
      const reversed = entries.filter(e => picked.has(e.id));
      if (reversed.some(e => !editable(e.id))) { denied(); continue; }
      if (reversed.length > 1) await writePlacement(folderId, entries.map(e => ({
        id: picked.has(e.id) ? reversed.pop()!.id : e.id, hold: e.hold, gapBefore: e.gapBefore ?? 0,
      })));
    }
  });
  const insertBlankAtFrame = asOneStep(async (folderId: string, frame: number) => {
    if (!writableFolder(folderId)) return denied();
    const place = insertPlan(folderId, frame, [1]);
    if (!place) return denied();
    const blank = await createLayerWithUndo(BLANK_CEL_NAME, 'normal', 'group', folderId, folderId,
      { meta: { cel: { ref: '', hold: 1 } }, select: false });
    if (blank) await writePlacement(folderId, place([blank.id]));
  });

  const cleanUnassigned = asOneStep(async (folderId: string) => {
    const refs = new Set(layersRef.current.map(l => l.meta?.cel?.ref));
    const candidates = folderCelsOf(layersRef.current, folderId).filter(c =>
      c.unassigned && !refs.has(c.id) && !entryLayer(c.id)?.isLocked && editableTree(c.id));
    if (!candidates.length || canvasBusyLock.isLocked()) return;
    if (!await atelierConfirm(t.celStudio.confirm.replace('{n}', String(candidates.length)), { tone: 'danger' })) return;
    for (const c of candidates) {
      if (canvasBusyLock.isLocked()) return;
      const layer = directChild(folderId, c.id);
      if (layer?.meta?.cel?.unassigned && layer.meta.cel.ref === undefined && !layer.isLocked &&
          !layersRef.current.some(l => l.meta?.cel?.ref === c.id) && editableTree(c.id)) await deleteLayerWithUndo(c.id);
    }
  });

  const convertCel = asOneStep(async (id: string, merge: (ids: string[]) => Promise<LayerModel | void>,
    groupLayers: (ids: string[], opts: { name: string; meta?: LayerMeta }) => Promise<LayerModel | null>) => {
    const source = entryLayer(id);
    const folder = source?.parentId;
    const plan = planCelConversion(layersRef.current, id);
    if (!source || !folder || !plan || !onUpdateLayerProps || !writableFolder(folder) ||
        source.isLocked || !editableTree(id) || plan.refs.some(ref => ref.isLocked || !deps.canManageLayer(ref))) return denied();
    const redirect = async (target: string) => {
      for (const ref of plan.remap(target)) {
        await onUpdateLayerProps(ref.id, { meta: ref.meta });
      }
    };
    if (source.layerType === 'group') {
      const kids = layersRef.current.filter(l => l.parentId === id);
      const child = kids[0];
      // Unwrap a plain container without rasterizing its vector or losing its masks.
      if (kids.length !== 1 || !['raster', 'vector'].includes(child.layerType) ||
          Object.keys(plan.drawing).length || source.opacity !== 1 || !source.isVisible ||
          source.blendMode !== 'normal' || source.clipToBelow) return merge([id]);
      await onUpdateLayerProps(child.id, { name: source.name, parentId: folder, meta: { ...child.meta, cel: plan.cel } });
      if (!await deps.waitForLayerState(() => entryLayer(child.id)?.parentId === folder)) return warn(t.alerts.operationFailed);
      await redirect(child.id);
      if (await deleteLayerWithUndo(id)) {
        onSelectLayer?.(child.id);
        return child;
      }
      return;
    }
    if (source.layerType !== 'raster' && source.layerType !== 'vector') return denied();
    const group = await groupLayers([id], { name: source.name, meta: plan.cel ? { cel: plan.cel } : undefined });
    if (!group) return;
    await waitForLayerModels([group.id]);
    await redirect(group.id);
    await onUpdateLayerProps(id, { meta: plan.drawing });
    onSelectLayer?.(id);
    return group;
  });

  const importImageSequence = asOneStep(async (files: File[], frames: number) => {
    const plan = planImageSequence(files, frames);
    if (!canvas || !onCreateLayer || !deps.canCreateAnimFolder || canvasBusyLock.isLocked() ||
        !plan.length || plan.length * plan[0].hold > MAX_TIMELINE_FRAMES) return denied();
    const busy = canvasBusyLock.acquire({ reason: 'image-import', messageKey: 'imageImport', progress: 0, timeoutMs: 60000 });
    try {
      let folder: LayerModel | null = null;
      let after: string | null = null;
      for (const [i, { file, name, hold }] of plan.entries()) {
        busy.update({ progress: 100 * i / plan.length, detail: (i + 1) + '/' + plan.length });
        const image = new Image();
        const url = URL.createObjectURL(file);
        try {
          image.src = url;
          await image.decode();
          const off = document.createElement('canvas');
          const scale = Math.min(1, canvas.width / image.naturalWidth, canvas.height / image.naturalHeight);
          off.width = Math.max(1, Math.round(image.naturalWidth * scale));
          off.height = Math.max(1, Math.round(image.naturalHeight * scale));
          const ctx = off.getContext('2d');
          if (!ctx) throw Error();
          ctx.drawImage(image, 0, 0, off.width, off.height);
          if (!folder) {
            folder = await createLayerWithUndo(t.celWorkflow.folder + ' ' + (deps.shotLayers.filter(isAnimationFolder).length + 1),
              'normal', 'group', null, deps.shotId, { meta: { animation: { fps: deps.fps, holdLast: true } }, select: false });
            if (!folder) return;
            await waitForLayerModels([folder.id]);
            after = folder.id;
          }
          const layer = await onCreateLayer(name, 'normal', 'raster', after, folder.id, { meta: { cel: { hold } }, select: false });
          if (!layer || !await waitForLayerItem(layer.id)) throw Error();
          await deps.stampImportedImage(layer, off, Math.round((canvas.width - off.width) / 2), Math.round((canvas.height - off.height) / 2));
          after = layer.id;
        } finally { URL.revokeObjectURL(url); }
      }
      setIsAnimationTimelineOpen(true);
      if (folder) onSelectLayer?.(folder.id);
      animEngineRef.current?.goTo(0);
    } catch { warn(t.alerts.operationFailed); }
    finally { busy.release(); }
  });

  const celWorkflow = { insertBlankAtFrame, cleanUnassigned, convertCel, importImageSequence, dropLayersToTimeline, specifyCelAtFrame, assignCelAtFrame, duplicateSpecificCelToFrame, unassignCelEntry,
    deleteCelLayer, makeRefCelIndependent, applyBatchSpecifyCels, insertRemoveTimelineFrames, reversePicked };

  return {
    celWorkflow, convertLayersToAnimation, applyBatchRenameAndOrder,
    commitAnimationPlacement, placeAnimationEntries, shiftPickedCels, holdPickedCels, deletePickedCels, copyAnimationEntries, pasteAnimationEntries,
    moveAnimationTrackClip, batchMoveAnimationTrackClips, trimAnimationTrackClip,
    captureCanvasForStoryboard, applyStoryboardToTimeline, splitAnimationTrackClip, mergeAnimationTrackClips,
    updateAnimationCelMeta, setAnimationLabels, repeatAnimationEntries, setAnimationEntriesHold, placeMouthShapes, importVideoFrames,
  };
}
