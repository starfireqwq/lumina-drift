/** Moving around the timeline: what a wheel turn means, zooming about a point, dragging and flinging the tracks */

export type TimelineWheelAction = 'zoom' | 'step' | 'tracks' | 'time';

/** Wheel turn in px whatever unit the device reports (lines, pages) */
export function wheelPixels(e: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode'>): { x: number; y: number } {
  const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 300 : 1;
  return { x: e.deltaX * unit, y: e.deltaY * unit };
}

/**
 * Ctrl / ⌘ (and a touchpad pinch, which reports Ctrl) zooms, Alt goes frame by frame, Shift moves
 * up and down the tracks, and so does the wheel over the track names. Otherwise it runs along the time.
 */
export function timelineWheelAction(e: { ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }, overNames: boolean): TimelineWheelAction {
  if (e.ctrlKey || e.metaKey) return 'zoom';
  if (e.altKey) return 'step';
  return e.shiftKey || overNames ? 'tracks' : 'time';
}

/** One wheel notch (a touchpad sends many small turns that add up to one) */
export const WHEEL_STEP_PX = 60;

/** Whole frames a wheel turn steps, keeping the remainder for the next one; a mouse notch is always one frame */
export function wheelFrameSteps(rest: number, delta: number): { steps: number; rest: number } {
  if (Math.abs(delta) >= WHEEL_STEP_PX) return { steps: Math.sign(delta), rest: 0 };
  const sum = (Math.sign(rest) === -Math.sign(delta) ? 0 : rest) + delta;
  const steps = Math.trunc(sum / WHEEL_STEP_PX) || 0; // not -0
  return { steps, rest: sum - steps * WHEEL_STEP_PX };
}

/** Fractional frame under a point `offset` px from the grid's left edge */
export const frameAtOffset = (scrollLeft: number, offset: number, labelWidth: number, cell: number) => (scrollLeft + offset - labelWidth) / cell;

/** Scroll position that puts `frame` back under that point at another zoom */
export const scrollForAnchor = (frame: number, offset: number, labelWidth: number, cell: number) => Math.max(0, labelWidth + frame * cell - offset);

/** Frame width at which `frames` fill the space beside the track names */
export const fitCellWidth = (frames: number, gridWidth: number, labelWidth: number) => Math.max(1, gridWidth - labelWidth - 8) / Math.max(1, frames);

/** px per animation tick to scroll while a drag is held near (or past) either side */
export function edgeScrollSpeed(x: number, left: number, right: number, zone = 28): number {
  if (x > right - zone) return Math.min(24, 2 + (x - (right - zone)) / 2);
  if (x < left + zone) return -Math.min(24, 2 + (left + zone - x) / 2);
  return 0;
}

/** A one-finger drag that is clearly sideways or clearly up / down stays on that axis */
export function panAxis(dx: number, dy: number): 'x' | 'y' | 'both' {
  if (Math.abs(dx) >= Math.abs(dy) * 1.7) return 'x';
  if (Math.abs(dy) >= Math.abs(dx) * 1.7) return 'y';
  return 'both';
}

/** Finger speed (px / ms) over the last moments of a drag; a finger that rested before lifting has none */
export function flingVelocity(samples: ReadonlyArray<{ t: number; x: number; y: number }>, now: number): { x: number; y: number } {
  const recent = samples.filter((s) => now - s.t <= 90);
  if (recent.length < 2) return { x: 0, y: 0 };
  const a = recent[0], b = recent[recent.length - 1];
  const dt = b.t - a.t;
  if (dt < 8) return { x: 0, y: 0 };
  return { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt };
}

/** Range between the frame a drag started on and the one it reached */
export const rangeBetween = (a: number, b: number) => ({ start: Math.min(a, b), end: Math.max(a, b) });

/** Moves one end of the playback range; it stops at the other end */
export function moveRangeEdge(range: { start: number; end: number }, edge: 'start' | 'end', frame: number, length: number) {
  const f = Math.max(0, Math.min(length - 1, frame));
  return edge === 'start' ? { start: Math.min(f, range.end), end: range.end } : { start: range.start, end: Math.max(f, range.start) };
}

const heightKey = (phone: boolean) => (phone ? 'atelier_timeline_height_phone_v1' : 'atelier_timeline_height_v1');
/** Room for the buttons, the ruler and one track, up to most of the window */
export const clampTimelineHeight = (px: number, windowHeight: number) => Math.round(Math.max(120, Math.min(Math.max(120, windowHeight * 0.7), px)));
/** The height the painter dragged the timeline to; null = the usual one */
export function readTimelineHeight(phone: boolean): number | null {
  try {
    const saved = Number(localStorage.getItem(heightKey(phone)));
    return saved > 0 ? saved : null;
  } catch {
    return null;
  }
}
export function saveTimelineHeight(phone: boolean, px: number | null) {
  try {
    if (px === null) localStorage.removeItem(heightKey(phone));
    else localStorage.setItem(heightKey(phone), String(px));
  } catch { /* private mode */ }
}

/** Zoom asked for by a shortcut or the command palette */
export const TIMELINE_ZOOM_EVENT = 'atelier:timeline-zoom';
export type TimelineZoomRequest = 'in' | 'out' | 'fit';
export const requestTimelineZoom = (kind: TimelineZoomRequest) => window.dispatchEvent(new CustomEvent<TimelineZoomRequest>(TIMELINE_ZOOM_EVENT, { detail: kind }));

/** How far from an edge a finger still takes hold of it; never more than a third, or short cels would be all edge */
const FINGER_EDGE = 16;
const FINGER_NUMBER_ROW = 18;
type Box = { left: number; right: number; top: number };

/** Whether a finger is on an edge. Browsers hand a touch to a small target nearby, so the element it names is not proof */
export function fingerOnEdge(x: number, box: Box, edge: 'start' | 'end'): boolean {
  const reach = Math.min(FINGER_EDGE, (box.right - box.left) / 3);
  return edge === 'start' ? x <= box.left + reach : x >= box.right - reach;
}

/** What a finger on a cel takes hold of: its end (length), its number (moves it) or nothing (the tracks scroll) */
export function fingerCelHandle(x: number, y: number, box: Box): 'hold' | 'move' | null {
  if (fingerOnEdge(x, box, 'end')) return 'hold';
  return y <= box.top + FINGER_NUMBER_ROW ? 'move' : null;
}
