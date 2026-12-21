/**
 * Dynamic Spring-Mass Brush Trajectory Solver & Large-Brush Performance Guard
 *
 * Pure mathematical 2nd-order damped spring physics solver for silky long curves,
 * ribbons, calligraphy, and speed lines, plus automatic spacing guard for huge brushes.
 */

export interface DynamicSpringConfig {
  /** Enable dynamic spring-mass physics trajectory */
  enabled: boolean;
  /** Virtual nib mass (0.05..1.0). Higher = more inertia and wider sweeping arcs */
  mass: number;
  /** Velocity damping / friction (0.15..0.98). Higher = quicker settle, less overshoot */
  drag: number;
  /** Align stroke tangent angle to physical spring velocity */
  followAngle: boolean;
}

export const DEFAULT_DYNAMIC_SPRING_V3: DynamicSpringConfig = {
  enabled: false,
  mass: 0.42,
  drag: 0.68,
  followAngle: true,
};

const clamp = (v: number, lo: number, hi: number): number =>
  Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;

export function normalizeDynamicSpringV3(
  raw?: Partial<DynamicSpringConfig> | null,
): DynamicSpringConfig {
  const r = raw ?? {};
  return {
    enabled: Boolean(r.enabled),
    mass: clamp(r.mass ?? DEFAULT_DYNAMIC_SPRING_V3.mass, 0.05, 1.0),
    drag: clamp(r.drag ?? DEFAULT_DYNAMIC_SPRING_V3.drag, 0.15, 0.98),
    followAngle: r.followAngle !== false,
  };
}

export interface SpringStepSample {
  x: number;
  y: number;
  vx: number;
  vy: number;
  speed: number;
  angle: number;
}

/**
 * Numerically stable sub-stepped semi-implicit Euler spring-mass solver.
 * Guarantees bounded trajectory without explosive overshoot on irregular pointer dt.
 */
export class DynamicSpringSolver {
  private x = 0;
  private y = 0;
  private vx = 0;
  private vy = 0;
  private lastTimeMs = 0;
  private lastAngle = 0;
  private initialized = false;
  private config: DynamicSpringConfig;

  constructor(config?: Partial<DynamicSpringConfig> | null) {
    this.config = normalizeDynamicSpringV3(config);
  }

  public getConfig(): DynamicSpringConfig {
    return this.config;
  }

  public reset(x: number, y: number, timeMs = 0): SpringStepSample {
    this.x = x;
    this.y = y;
    this.vx = 0;
    this.vy = 0;
    this.lastTimeMs = timeMs;
    this.lastAngle = 0;
    this.initialized = true;
    return { x, y, vx: 0, vy: 0, speed: 0, angle: 0 };
  }

  public step(targetX: number, targetY: number, timeMs?: number): SpringStepSample {
    if (!this.initialized) {
      return this.reset(targetX, targetY, timeMs ?? 0);
    }
    const rawDt = timeMs !== undefined && this.lastTimeMs > 0
      ? Math.max(1, Math.min(48, timeMs - this.lastTimeMs))
      : 8;
    if (timeMs !== undefined) this.lastTimeMs = timeMs;

    // Effective mass in physical units (0.18..1.6), stiffness tuned for crisp canvas tracking
    const mass = 0.18 + this.config.mass * 1.42;
    const stiffness = 0.34;
    // Per-substep velocity retention derived from drag
    const dampingRate = 0.16 + this.config.drag * 0.62;
    const subSteps = Math.max(1, Math.min(6, Math.ceil(rawDt / 4)));
    const dt = (rawDt / 16) / subSteps;

    for (let i = 0; i < subSteps; i++) {
      const fx = (targetX - this.x) * stiffness;
      const fy = (targetY - this.y) * stiffness;
      const ax = fx / mass;
      const ay = fy / mass;
      this.vx = (this.vx + ax * dt) * Math.pow(1 - dampingRate, dt);
      this.vy = (this.vy + ay * dt) * Math.pow(1 - dampingRate, dt);
      this.x += this.vx * dt;
      this.y += this.vy * dt;
    }

    const speed = Math.hypot(this.vx, this.vy);
    if (speed > 0.05) {
      this.lastAngle = Math.atan2(this.vy, this.vx);
    }
    return {
      x: this.x,
      y: this.y,
      vx: this.vx,
      vy: this.vy,
      speed,
      angle: this.lastAngle,
    };
  }

  /**
   * Smoothly converges remaining spring lag toward the pointer release position.
   */
  public settle(targetX: number, targetY: number, maxSteps = 6): SpringStepSample[] {
    if (!this.initialized) return [];
    const out: SpringStepSample[] = [];
    for (let i = 0; i < maxSteps; i++) {
      const dist = Math.hypot(targetX - this.x, targetY - this.y);
      if (dist < 0.75) break;
      const s = this.step(targetX, targetY, this.lastTimeMs + 8);
      out.push(s);
    }
    return out;
  }
}

/** How far (px) the edge of a hard brush may dip between two dabs before the outline looks scalloped */
const HARD_EDGE_DIP_PX = 1.2;

/**
 * Large-Brush Performance Guard:
 * Smoothly raises effective minimum dab spacing when brush diameter exceeds 220 px
 * so giant soft/textured brushes stay fluid on tablets and 4K canvases without stalling.
 * A hard edge shows wide spacing as scallops, so there the spacing stops where the dip would be visible.
 */
export function computeLargeBrushGuardSpacing(
  sizePx: number,
  baseSpacing: number,
  enabled: boolean,
  hardness = 0,
): number {
  const safeBase = Number.isFinite(baseSpacing) ? Math.max(0.02, baseSpacing) : 0.15;
  if (!enabled || !Number.isFinite(sizePx) || sizePx < 220) return safeBase;
  // Smooth ramp from 0.14 @ 220px up to 0.34 @ 1200px+
  const t = Math.max(0, Math.min(1, (sizePx - 220) / 980));
  let guardFloor = 0.14 + t * 0.20;
  // Two dabs s diameters apart leave a dip of about radius · s² / 2
  if (hardness >= 0.8) guardFloor = Math.min(guardFloor, Math.sqrt((4 * HARD_EDGE_DIP_PX) / sizePx));
  return Math.max(safeBase, guardFloor);
}
