/**
 * The shared room as the 3D tools see it: where messages about 3D layers and paint go. The paint half
 * (paintRoom.ts) is loaded with the 3D painter, so people who never open 3D do not load it.
 */
import type { Room3DAnswer, Room3DMessage } from '@atelier/shared';
import type { paintRoom } from './paintRoom';

type PaintRoom = typeof paintRoom;

export interface Room3DLink {
  canvasId: string;
  /** The host of a direct room is the room: it answers the others */
  role: 'server' | 'member' | 'host';
  /** Null when there was no answer */
  ask: (msg: Room3DMessage) => Promise<Room3DAnswer | null>;
  /** Host: to everyone, or everyone but one */
  tell: (msg: Room3DMessage, except?: string | null) => void;
}

/** Whether this person may change a 3D layer (set by the workspace), and what to say when not */
const gate = { may: (_layerId: string): boolean => true, denied: () => {} };
export const setLayer3DGate = (may: (layerId: string) => boolean, denied: () => void) => { gate.may = may; gate.denied = denied; };
export const mayEditLayer3D = (layerId: string | null) => layerId === null || gate.may(layerId);
let toldAt = 0;
export const tellLayer3DDenied = () => {
  if (Date.now() - toldAt < 3000) return;
  toldAt = Date.now();
  gate.denied();
};

export const room3d = {
  link: null as Room3DLink | null,
  /** The room last entered; stays while the connection is lost */
  canvasId: null as string | null,
  /** The room has told what it holds */
  live: false,
  /** Objects the room has paint of */
  paints: new Set<string>(),
  /** The widest texture the room takes */
  maxSize: 4096,
  /** Called when the room does not take a change: no space left, or too large for the host */
  onRefused: null as ((why: 'full' | 'size') => void) | null,
  /** The paint half, once it is loaded */
  paint: null as PaintRoom | null,
};

export const loadPaintRoom = async (): Promise<PaintRoom> => room3d.paint ?? (await import('./paintRoom')).paintRoom;
