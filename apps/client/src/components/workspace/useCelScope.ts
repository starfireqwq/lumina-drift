import { useEffect, useRef, type MutableRefObject } from 'react';
import type { LayerModel } from '@atelier/shared';
import type { ScopedUndoManager } from '../../engine/ScopedUndoManager';
import { counterpartIn, resolveCelScope, type CelScope, type CelSkipReason, type CelTarget } from '../../engine/celScope';
import { canvasBusyLock } from '../../services/canvasBusyLock';
import type { Translations } from '../../locales';
import { celScopeStore, useCelScopeStore } from './celScopeStore';
import { whenToolCommitsDone } from './tools/asyncTiles';

/** 'done' = changed, 'same' = nothing there to change, or why the cel was left as it is */
export type CelStepResult = 'done' | 'same' | CelSkipReason | 'openArea';
export interface CelRun {
  changed: number;
  ok: boolean;
}

interface Deps {
  layersRef: MutableRefObject<LayerModel[]>;
  activeLayerRef: MutableRefObject<LayerModel | null>;
  scopedUndoRef: MutableRefObject<ScopedUndoManager>;
  canEditPixels: (layer: LayerModel) => boolean;
  /** The timeline is open and not playing */
  isTimelineReady: () => boolean;
  /** Puts this frame on screen and makes this layer the active one */
  show: (frame: number, layerId: string) => void;
  frameNow: () => number;
  undoNow: (groupId?: string) => Promise<unknown>;
  updateUndoRedoState: () => void;
  warn: (message: string, ms?: number) => void;
  t: Translations;
}

let runs = 0;
export const commitsDone = () => new Promise<void>((resolve) => whenToolCommitsDone(resolve));

/**
 * 多格一起修改: which layers an edit on the active layer changes when several cels are picked on the timeline,
 * and the loop that changes them one after another as a single undo step. Cancelling, or a cel that fails,
 * puts every cel back.
 */
export function useCelScope(deps: Deps) {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const runningRef = useRef(false);
  const store = useCelScopeStore();
  useEffect(() => () => { celScopeStore.pick(null, []); celScopeStore.setGhosts(null); }, []);

  /** Who an edit reaches, even while switched off (the bar on the canvas shows it) */
  const inspect = (activeId = depsRef.current.activeLayerRef.current?.id): CelScope | null => {
    const { picked } = celScopeStore.get();
    if (!picked || !depsRef.current.isTimelineReady()) return null;
    return resolveCelScope(depsRef.current.layersRef.current, picked.folderId, picked.ids, activeId, depsRef.current.canEditPixels);
  };
  /** The cels an edit started now changes, or null for just the active layer */
  const resolve = (activeId?: string) => (celScopeStore.get().off || runningRef.current ? null : inspect(activeId));

  const reasonText = (reason: CelStepResult): string => {
    const { reasons } = depsRef.current.t.celScope;
    return reason === 'done' || reason === 'same' ? '' : reasons[reason];
  };

  const visit = async (target: CelTarget) => {
    depsRef.current.show(target.frame, target.layerId);
    for (let i = 0; i < 100; i++) {
      if (depsRef.current.activeLayerRef.current?.id === target.layerId && depsRef.current.frameNow() === target.frame) return;
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('cel did not come on screen');
  };

  const run = async (
    scope: CelScope,
    /** Leave the result out when the edit records its own undo step: the cel counts as changed if it did */
    step: (target: CelTarget, index: number) => Promise<CelStepResult | void>,
    /** `visit`: each cel is on screen while it is changed (edits that look at the whole picture) */
    options: { quiet?: boolean; visit?: boolean } = {},
  ): Promise<CelRun> => {
    if (runningRef.current) return { changed: 0, ok: false };
    runningRef.current = true;
    const { scopedUndoRef, undoNow, updateUndoRedoState, warn, t } = depsRef.current;
    const undo = scopedUndoRef.current;
    const groupId = `op_cels_${Date.now()}_${++runs}`;
    let cancelled = false, failed = false, grouped = false;
    const cels = new Set(scope.targets.map((target) => target.celId));
    const changed = new Set<string>();
    const left = scope.skipped.map(({ label, reason }) => ({ label, why: reasonText(reason) }));
    await commitsDone();
    const back = { frame: depsRef.current.frameNow(), layerId: depsRef.current.activeLayerRef.current?.id };
    const busy = canvasBusyLock.acquire({
      reason: 'export-critical', messageKey: 'celEdit', progress: 0, timeoutMs: 600_000, onCancel: () => { cancelled = true; },
    });
    try {
      undo.beginGroup(groupId);
      grouped = true;
      for (const [index, target] of scope.targets.entries()) {
        if (cancelled) break;
        busy.update({ progress: (index / scope.targets.length) * 100, detail: `${target.label}（${index + 1}/${scope.targets.length}）` });
        if (options.visit) await visit(target);
        const before = undo.countGroupOps(groupId);
        const said = await step(target, index);
        await commitsDone();
        const result = said ?? (undo.countGroupOps(groupId) > before ? 'done' : 'same');
        if (result === 'done') changed.add(target.celId);
        else if (result !== 'same' && !left.some((entry) => entry.label === target.label)) left.push({ label: target.label, why: reasonText(result) });
        await new Promise<void>((resolve) => setTimeout(resolve, 0)); // the cancel button and the progress bar
      }
    } catch (error) {
      console.warn('[cels] stopped:', error);
      failed = true;
    } finally {
      if (grouped) undo.endGroup();
    }
    try {
      if ((cancelled || failed) && undo.countGroupOps(groupId) > 0) {
        try { await undoNow(groupId); } finally { undo.discardRedoGroup(groupId); }
      }
    } finally {
      if (options.visit && back.layerId) depsRef.current.show(back.frame, back.layerId);
      busy.release();
      runningRef.current = false;
      updateUndoRedoState();
    }
    if (cancelled || failed) {
      warn(cancelled ? t.celScope.cancelled : t.celScope.failed, 3500);
      return { changed: 0, ok: false };
    }
    if (!options.quiet || left.length) {
      const list = left.slice(0, 6).map(({ label, why }) => (why ? `${label}（${why}）` : label)).join('、') + (left.length > 6 ? '…' : '');
      warn(t.celScope.done.replace('{count}', String(changed.size)).replace('{total}', String(cels.size)) +
        (left.length ? ` ${t.celScope.leftOut.replace('{count}', String(left.length)).replace('{list}', list)}` : ''), left.length ? 6000 : 2500);
    }
    return { changed: changed.size, ok: true };
  };

  /** A layer marked in one cel (line art), as the same part of another cel */
  const counterpart = (scope: CelScope, layerId: string, target: CelTarget) =>
    counterpartIn(depsRef.current.layersRef.current, scope.folderId, layerId, target.celId);

  return { store, counterpart, inspect, resolve, run, isRunning: () => runningRef.current, texts: () => depsRef.current.t.celScope };
}
export type CelScopeOps = ReturnType<typeof useCelScope>;
