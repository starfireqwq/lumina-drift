/**
 * The canvas's undo list, for the 3D tools: moving a model, turning the camera and painting on a
 * surface are steps in the same list as brush strokes, so one key takes them all back in order.
 */
import { useSyncExternalStore } from 'react';

type Channel = 'albedo' | 'look' | 'relief' | 'glow' | 'normal' | 'glass';
/** Squares of an object's paint as they are on the other side of the step; four values: the whole square is that colour */
export interface PaintStep {
  objId: string;
  /** Texture width the squares belong to; with `whole`, the width on that side */
  size: number;
  tiles: Map<number, Partial<Record<Channel, Uint8ClampedArray>>>;
  /** All of the paint, when the texture has another size on that side */
  whole?: Uint8Array;
  /** Someone else painted on it since: `whole` is out of date and only its size counts */
  stale?: boolean;
  foil?: unknown;
  /** No paint at all on that side: the object looks like itself */
  blank: boolean;
  bytes: number;
}

export interface CanvasHistory {
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
  /** A stroke on an object is finished */
  paint: (step: PaintStep) => void;
  /** Whether a step that can still come back names this (an object, a file) */
  mentions: (quoted: string) => boolean;
}

const none: CanvasHistory = { canUndo: false, canRedo: false, undo() {}, redo() {}, paint() {}, mentions: () => false };
let current = none;
const listeners = new Set<() => void>();

export const canvasHistory = () => current;
export function setCanvasHistory(next: CanvasHistory | null) {
  const was = current;
  current = next ?? none;
  if (was.canUndo !== current.canUndo || was.canRedo !== current.canRedo) listeners.forEach((fn) => fn());
}
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export function useCanvasHistory() {
  const state = useSyncExternalStore(subscribe, () => (current.canUndo ? 1 : 0) + (current.canRedo ? 2 : 0));
  return { canUndo: (state & 1) > 0, canRedo: (state & 2) > 0, undo: () => current.undo(), redo: () => current.redo() };
}
