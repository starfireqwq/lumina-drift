import { useEffect, useMemo, useRef, type ComponentProps, type RefObject } from 'react';
import type { LayerModel } from '@atelier/shared';
import type { CanvasWorkspace } from '../CanvasWorkspace';
import type { ScopedUndoManager } from '../../engine/ScopedUndoManager';
import { LayerEditHistory, type HistoryView } from '../../engine/layerEditHistory';
import { layoutOf } from '../../engine/snapshotRestore';
import { POPOUT_PRESS_EVENT } from './panelPopout';

type Send = ComponentProps<typeof CanvasWorkspace>;

interface Deps {
  layersRef: RefObject<LayerModel[]>;
  scopedUndoRef: RefObject<ScopedUndoManager>;
  sendCreateLayer: Send['onCreateLayer'];
  sendLayerProps: Send['onUpdateLayerProps'];
  sendLayerOrder: Send['onReorderLayer'];
  sendToggleLock: Send['onToggleLock'];
  sendToggleVisibility: Send['onToggleVisibility'];
  canManageLayer: (layer: LayerModel) => boolean;
  userId: () => string;
  onChange: () => void;
  view: () => HistoryView;
}

/** The layer callbacks of the workspace with undo steps recorded on the way out (see LayerEditHistory) */
export function useLayerEditHistory(deps: Deps) {
  const ref = useRef(deps);
  ref.current = deps;
  const history = useMemo(() => new LayerEditHistory({
    undo: () => ref.current.scopedUndoRef.current,
    userId: () => ref.current.userId(),
    layers: () => ref.current.layersRef.current,
    layoutOf,
    onChange: () => ref.current.onChange(),
    view: () => ref.current.view(),
  }), []);

  useEffect(() => {
    const onPointer = () => history.beginGesture('pointer');
    const onKey = (event: KeyboardEvent) => { if (!event.repeat) history.beginGesture('key'); };
    const onWheel = () => history.beginGesture('key');
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('wheel', onWheel, { capture: true, passive: true });
    window.addEventListener('drop', onPointer, true);
    window.addEventListener(POPOUT_PRESS_EVENT, onPointer);
    return () => {
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('wheel', onWheel, { capture: true });
      window.removeEventListener('drop', onPointer, true);
      window.removeEventListener(POPOUT_PRESS_EVENT, onPointer);
    };
  }, [history]);

  const { sendCreateLayer, sendLayerProps, sendLayerOrder, sendToggleLock, sendToggleVisibility } = deps;
  const can = { create: !!sendCreateLayer, props: !!sendLayerProps, order: !!sendLayerOrder, lock: !!sendToggleLock, visibility: !!sendToggleVisibility };
  return useMemo(() => {
    const mine = (id: string) => {
      const layer = ref.current.layersRef.current.find((l) => l.id === id);
      return Boolean(layer && ref.current.canManageLayer(layer));
    };
    const onCreateLayer: Send['onCreateLayer'] = can.create ? async (...args) => {
      const created = await ref.current.sendCreateLayer?.(...args);
      if (created) history.recordCreated(created);
      return created ?? null;
    } : undefined;
    const onUpdateLayerProps: Send['onUpdateLayerProps'] = can.props ? (id, props) => {
      if (mine(id)) history.recordProps(id, props);
      return ref.current.sendLayerProps?.(id, props);
    } : undefined;
    const onReorderLayer: Send['onReorderLayer'] = can.order ? (id, sortOrder, ids) => {
      if (ids && mine(id)) history.recordOrder(ids);
      return ref.current.sendLayerOrder?.(id, sortOrder, ids);
    } : undefined;
    const onToggleLock: Send['onToggleLock'] = can.lock ? (layer) => {
      if (mine(layer.id)) history.recordProps(layer.id, { isLocked: !layer.isLocked });
      return ref.current.sendToggleLock?.(layer);
    } : undefined;
    const onToggleVisibility: Send['onToggleVisibility'] = can.visibility ? (layer) => {
      if (mine(layer.id)) history.recordProps(layer.id, { isVisible: !layer.isVisible });
      return ref.current.sendToggleVisibility?.(layer);
    } : undefined;
    /** An action that makes, moves and sets up several layers: one step */
    const asOneStep = <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
      (...args: A): Promise<R> => history.asOneStep(() => run(...args));
    const currentGroup = () => history.currentGroup();
    const beginLayerEditStep = () => history.beginGesture('key');
    /** For a sender of its own (the layer panel, which merges settings still on their way) */
    const recordLayerProps = (id: string, props: Partial<LayerModel>) => { if (mine(id)) history.recordProps(id, props); };
    const recordPaper = (before: string, after: string) => history.recordPaper(before, after);
    const viewOf = (groupId?: string) => history.viewOf(groupId);
    const remapViews = (oldId: string, newId: string) => history.remapLayer(oldId, newId);
    return { onCreateLayer, onUpdateLayerProps, onReorderLayer, onToggleLock, onToggleVisibility, viewOf, remapViews, asOneStep, currentGroup, beginLayerEditStep, recordLayerProps, recordPaper };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [history, can.create, can.props, can.order, can.lock, can.visibility]);
}
