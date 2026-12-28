export interface DeviceEnvironment {
  userAgent?: string;
  platform?: string;
  deviceMemory?: number;
  coarsePointer?: boolean;
  screenMinSide?: number;
  maxTouchPoints?: number;
}

interface TestOverrides {
  __ATELIER_FORCE_MAX_TEXTURE_SIZE__?: number;
  __ATELIER_TEST_DEVICE_PROFILE__?: DeviceEnvironment;
}

const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 1;

export function queryMaxTextureSize(renderer?: unknown): number {
  type Context = Pick<WebGLRenderingContext, 'getParameter' | 'MAX_TEXTURE_SIZE'>;
  const pixi = renderer as { gl?: Context; context?: { gl?: Context } } | undefined;
  let actual: unknown;
  try {
    for (const gl of [pixi?.gl, pixi?.context?.gl]) {
      actual = gl?.getParameter(gl.MAX_TEXTURE_SIZE);
      if (positive(actual)) break;
    }
  } catch {
    // The context may be lost or unavailable during renderer initialization.
  }
  const forced = (globalThis as TestOverrides).__ATELIER_FORCE_MAX_TEXTURE_SIZE__;
  const limit = positive(actual) ? actual : Infinity;
  return Math.floor(positive(forced) ? Math.min(forced, limit) : positive(actual) ? actual : 4096);
}

export type DeviceMemoryTier = 'constrained' | 'tablet' | 'desktop';

export const UNDO_BUDGET_CONSTRAINED_BYTES = 128 * 1024 * 1024;
export const UNDO_BUDGET_TABLET_BYTES = 256 * 1024 * 1024;
export const UNDO_BUDGET_DESKTOP_BYTES = 768 * 1024 * 1024;
export const UNDO_BUDGET_MIN_MB = 256;
export const UNDO_BUDGET_MAX_MB = 2048;

export function detectConstrainedDevice(env?: DeviceEnvironment) {
  const nav = globalThis.navigator as (Navigator & { deviceMemory?: number }) | undefined;
  const screen = globalThis.screen;
  const device = env ?? (globalThis as TestOverrides).__ATELIER_TEST_DEVICE_PROFILE__ ?? {
    userAgent: nav?.userAgent,
    platform: nav?.platform,
    deviceMemory: nav?.deviceMemory,
    coarsePointer: globalThis.matchMedia?.('(pointer: coarse)').matches,
    screenMinSide: screen && Math.min(screen.width, screen.height),
    maxTouchPoints: nav?.maxTouchPoints,
  };
  const ua = device.userAgent ?? '';
  const isAndroid = /Android/i.test(ua);
  const isIPadOs = (device.platform === 'MacIntel' || /Macintosh/i.test(ua)) && (device.maxTouchPoints ?? 0) > 1;
  const isMobileOrTablet = /Android|iPhone|iPod|iPad|Mobile|Tablet/i.test(ua) ||
    isIPadOs ||
    Boolean(device.coarsePointer) || (positive(device.screenMinSide) && device.screenMinSide < 768);
  const isTablet = /iPad|Tablet/i.test(ua) ||
    isIPadOs ||
    (isMobileOrTablet && !/iPhone|iPod/i.test(ua) && positive(device.screenMinSide) && device.screenMinSide >= 600);
  const deviceMemoryGb = positive(device.deviceMemory) ? device.deviceMemory : 8;
  const isConstrained = isMobileOrTablet || deviceMemoryGb <= 4;
  const memoryTier: DeviceMemoryTier = deviceMemoryGb <= 4
    ? 'constrained'
    : isTablet
      ? 'tablet'
      : isMobileOrTablet
        ? 'constrained'
        : 'desktop';
  return { isMobileOrTablet, isTablet, isAndroid, isConstrained, deviceMemoryGb, memoryTier };
}

export function computeDefaultUndoMemoryBudgetBytes(
  profile: Pick<ReturnType<typeof detectConstrainedDevice>, 'memoryTier'> = detectConstrainedDevice(),
): number {
  if (profile.memoryTier === 'constrained') return UNDO_BUDGET_CONSTRAINED_BYTES;
  if (profile.memoryTier === 'tablet') return UNDO_BUDGET_TABLET_BYTES;
  return UNDO_BUDGET_DESKTOP_BYTES;
}

export function computeSafeDisplayResolution(
  canvasWidth: number, canvasHeight: number, rawDpr: number, profile: ReturnType<typeof detectConstrainedDevice>,
): number {
  const pixels = canvasWidth * canvasHeight;
  let cap = 2;
  // A phone or tablet with 4 GB or less has a weak GPU too: drawing the canvas at 1× screen pixels
  // halves the fill work (the interface itself stays sharp, only the canvas view is drawn coarser).
  if (profile.isMobileOrTablet && profile.deviceMemoryGb <= 4) cap = 1;
  else if (profile.isMobileOrTablet) cap = pixels >= 48_000_000 ? 1 : pixels >= 16_000_000 ? 1.25 : 1.5;
  else if (profile.deviceMemoryGb <= 4 && pixels >= 48_000_000) cap = 1.5;
  return Math.min(Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1, cap);
}

export interface AdaptiveDisplayResolutionOptions {
  baseResolution: number;
  minResolution?: number;
  targetFrameMs?: number;
  step?: number;
  degradeWindow?: number;
  recoverWindow?: number;
}

const positiveRatio = (value: number | undefined): value is number =>
  value !== undefined && Number.isFinite(value) && value > 0;

/** Display DPR advice only. Consecutive frames in either band filter out isolated spikes. */
export class AdaptiveDisplayResolutionController {
  private base: number;
  private resolution: number;
  private readonly minimum: number;
  private readonly target: number;
  private readonly step: number;
  private readonly degradeWindow: number;
  private readonly recoverWindow: number;
  private slow = 0;
  private fast = 0;

  constructor(options: AdaptiveDisplayResolutionOptions) {
    this.base = positiveRatio(options.baseResolution) ? options.baseResolution : 1;
    this.resolution = this.base;
    this.minimum = positiveRatio(options.minResolution) ? options.minResolution
      : detectConstrainedDevice().memoryTier === 'tablet' ? 1 : 0.75;
    this.target = positiveRatio(options.targetFrameMs) ? options.targetFrameMs : 16.67;
    this.step = positiveRatio(options.step) ? options.step : 0.125;
    this.degradeWindow = positive(options.degradeWindow) ? Math.ceil(options.degradeWindow) : 12;
    this.recoverWindow = positive(options.recoverWindow) ? Math.ceil(options.recoverWindow) : 45;
  }

  recordFrame(frameDurationMs: number): { resolution: number; changed: boolean } {
    const previous = this.resolution;
    const valid = positiveRatio(frameDurationMs);
    this.slow = valid && frameDurationMs > this.target * 1.25 ? this.slow + 1 : 0;
    this.fast = valid && frameDurationMs < this.target * 0.85 ? this.fast + 1 : 0;
    if (this.slow >= this.degradeWindow) {
      this.resolution = Math.max(Math.min(this.minimum, this.base), previous - this.step);
      this.slow = 0;
    } else if (this.fast >= this.recoverWindow) {
      this.resolution = Math.min(this.base, previous + this.step);
      this.fast = 0;
    }
    return { resolution: this.resolution, changed: previous !== this.resolution };
  }

  setBaseResolution(nextBase: number): number {
    if (!positiveRatio(nextBase) || nextBase === this.base) return this.resolution;
    this.base = nextBase;
    return this.reset();
  }

  getResolution(): number {
    return this.resolution;
  }

  reset(): number {
    this.slow = this.fast = 0;
    this.resolution = this.base;
    return this.resolution;
  }
}

export function canAllocateFullCanvasTexture(width: number, height: number, maxTextureSize: number, isConstrained: boolean): boolean {
  if (!positive(width) || !positive(height) || width > maxTextureSize || height > maxTextureSize || !positive(maxTextureSize)) return false;
  const bytes = width * height * 4;
  return isConstrained ? bytes < 64 * 1048576 : bytes <= 256 * 1048576;
}

export function computeSafeTextureScale(width: number, height: number, maxTextureSize: number, maxPixels = Infinity) {
  width = positive(width) ? width : 1;
  height = positive(height) ? height : 1;
  const side = positive(maxTextureSize) ? Math.floor(maxTextureSize) : 1;
  const pixels = Math.max(1, Math.floor(maxPixels) || 1);
  const scale = Math.min(1, side / width, side / height, Math.sqrt(pixels / (width * height)));
  let outW = Math.max(1, Math.floor(width * scale));
  let outH = Math.max(1, Math.floor(height * scale));
  // A subpixel short side becomes one texel and can otherwise push thin rectangles over budget.
  outW = Math.min(side, outW, Math.floor(pixels / outH) || 1);
  outH = Math.min(side, outH, Math.floor(pixels / outW));
  return { width: outW, height: outH, scale: Math.min(scale, outW / width, outH / height) };
}
