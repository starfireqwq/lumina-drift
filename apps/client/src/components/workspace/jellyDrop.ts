/**
 * v1.6.0 round 3 — the ColorDrop drop wobbles like jelly: it pops up with an overshoot when the drag
 * starts, and stretches along the drag direction (narrowing across it) the faster it moves, settling
 * back into a circle on an under-damped spring when it slows down.
 */
export interface JellyState {
  /** 0 = round; 0.5 = half again as long along the motion and narrower across it */
  stretch: number;
  stretchVel: number;
  /** Direction of travel (radians) */
  angle: number;
  scale: number;
  scaleVel: number;
  /** Smoothed pointer velocity (px/s) */
  vx: number;
  vy: number;
}

export const JELLY_MAX_STRETCH = 0.55;
/** Speed (px/s) at which the drop is stretched all the way */
export const JELLY_FULL_SPEED = 1800;
const STIFFNESS = 340;
const DAMPING = 14;
const SCALE_STIFFNESS = 420;
const SCALE_DAMPING = 15;

/** A new drop: starts small so it springs up past full size and settles (the jelly pop) */
export const startJelly = (): JellyState => ({ stretch: 0, stretchVel: 0, angle: 0, scale: 0.55, scaleVel: 0, vx: 0, vy: 0 });

export const jellyTargetStretch = (speed: number) => Math.min(JELLY_MAX_STRETCH, Math.max(0, speed) / JELLY_FULL_SPEED);

/**
 * One frame. `move` is the pointer travel since the last frame (px), `dt` in seconds, `baseScale` the
 * size the drop rests at (bigger while the threshold bar is shown).
 */
export function stepJelly(s: JellyState, move: { dx: number; dy: number }, dt: number, baseScale = 1): JellyState {
  const t = Math.max(1 / 240, Math.min(1 / 20, dt));
  // Velocity: an exponential average so a single jittery event does not flick the drop
  const k = 1 - Math.exp(-t / 0.05);
  const vx = s.vx + (move.dx / t - s.vx) * k;
  const vy = s.vy + (move.dy / t - s.vy) * k;
  const speed = Math.hypot(vx, vy);
  let angle = s.angle;
  if (speed > 30) {
    const target = Math.atan2(vy, vx);
    // An ellipse looks the same turned half way round: take the shorter way modulo π
    let diff = target - angle;
    diff = ((diff + Math.PI / 2) % Math.PI + Math.PI) % Math.PI - Math.PI / 2;
    angle += diff * Math.min(1, t * 18);
  }
  const stretchAcc = (jellyTargetStretch(speed) - s.stretch) * STIFFNESS - s.stretchVel * DAMPING;
  const stretchVel = s.stretchVel + stretchAcc * t;
  const stretch = Math.max(-0.3, Math.min(0.8, s.stretch + stretchVel * t));
  const scaleAcc = (baseScale - s.scale) * SCALE_STIFFNESS - s.scaleVel * SCALE_DAMPING;
  const scaleVel = s.scaleVel + scaleAcc * t;
  const scale = s.scale + scaleVel * t;
  return { stretch, stretchVel, angle, scale, scaleVel, vx, vy };
}

/** Scale along / across the direction of travel; the area stays about the same (jelly keeps its volume) */
export function jellyAxes(s: JellyState): { along: number; across: number } {
  const along = 1 + s.stretch;
  return { along: s.scale * along, across: s.scale / Math.max(0.5, along) };
}

export function jellyTransform(x: number, y: number, s: JellyState): string {
  const { along, across } = jellyAxes(s);
  return `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%) rotate(${s.angle.toFixed(4)}rad) scale(${along.toFixed(4)}, ${across.toFixed(4)})`;
}

/** Settled: round, at rest size, not moving (the frame loop can stop) */
export const jellyAtRest = (s: JellyState, baseScale = 1) =>
  Math.abs(s.stretch) < 0.004 && Math.abs(s.stretchVel) < 0.02 && Math.abs(s.scale - baseScale) < 0.004 &&
  Math.abs(s.scaleVel) < 0.02 && Math.hypot(s.vx, s.vy) < 5;
