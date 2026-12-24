const WHEEL_STEP_LOG = Math.log(1.12);
/** Without an animation, wheel events closer together than this belong to one gesture */
const BURST_GAP_MS = 120;

/** Below this a Ctrl + wheel event is a touchpad pinch: a mouse notch is about 100 px */
const PINCH_MAX_DELTA = 50;

export function wheelZoomFactor(deltaY: number, deltaMode: number, ctrlKey = false): number {
  // Browsers report a touchpad pinch as Ctrl + wheel with deltaY = -100 × ln(finger spread ratio)
  if (ctrlKey && deltaMode === 0 && Math.abs(deltaY) < PINCH_MAX_DELTA) return Math.exp(-deltaY / 100);
  const steps = deltaMode === 1 ? deltaY : deltaMode === 2 ? deltaY * 3 : deltaY / 100;
  return Math.max(0.5, Math.min(2, Math.exp(-steps * WHEEL_STEP_LOG)));
}

interface SmoothZoomOptions {
  getZoom: () => number;
  zoomTo: (x: number, y: number, zoom: number) => void;
  snapTarget?: (startZoom: number, targetZoom: number) => number;
  now: () => number;
  requestFrame: (callback: () => void) => number;
  cancelFrame: (id: number) => void;
  durationMs?: number;
}

interface ZoomAnimation {
  x: number;
  y: number;
  startZoom: number;
  targetZoom: number;
  startedAt: number;
  endsAt: number;
}

/** Wheel events in quick succession, as one gesture */
interface ZoomBurst {
  startZoom: number;
  /** Where the wheel has got to before snapping: a slow scroll still leaves 100 % behind */
  rawZoom: number;
  appliedZoom: number;
  lastAt: number;
}

export function createSmoothZoomController({
  getZoom, zoomTo, snapTarget, now, requestFrame, cancelFrame, durationMs = 120,
}: SmoothZoomOptions) {
  let animation: ZoomAnimation | null = null;
  let burst: ZoomBurst | null = null;
  let frame: number | null = null;
  let lastFrameAt = 0;

  const cancel = () => {
    if (frame !== null) cancelFrame(frame);
    frame = null;
    animation = null;
    burst = null;
  };

  const advance = () => {
    frame = null;
    if (!animation) return;

    const { x, y, startZoom, targetZoom, startedAt, endsAt } = animation;
    lastFrameAt = now();
    const progress = Math.min(1, Math.max(0, (lastFrameAt - startedAt) / (endsAt - startedAt)));
    const eased = 1 - (1 - progress) ** 3;
    const nextZoom = progress === 1 ? targetZoom : startZoom + (targetZoom - startZoom) * eased;
    const currentZoom = getZoom();

    if (nextZoom !== currentZoom) {
      zoomTo(x, y, nextZoom);
      const appliedZoom = getZoom();
      if (appliedZoom === currentZoom || Math.abs(appliedZoom - nextZoom) > 1e-6) {
        animation = null;
        burst = null;
        return;
      }
    }

    if (progress === 1) {
      animation = null;
      burst = null;
    } else frame = requestFrame(advance);
  };

  const zoomBy = (x: number, y: number, factor: number, immediate = false) => {
    if (factor === 1) return;
    const startZoom = getZoom();
    const time = now();
    const continues = animation || (burst && burst.appliedZoom === startZoom && time - burst.lastAt < BURST_GAP_MS);
    if (!burst || !continues) burst = { startZoom, rawZoom: startZoom, appliedZoom: startZoom, lastAt: time };
    const current = burst;
    current.rawZoom *= factor;
    current.lastAt = time;
    // Snap by where the burst began and where it has got to, not delta by delta
    const targetZoom = snapTarget?.(current.startZoom, current.rawZoom) ?? current.rawZoom;
    if (immediate || durationMs <= 0 || targetZoom === startZoom) {
      cancel();
      if (targetZoom !== startZoom) zoomTo(x, y, targetZoom);
      current.appliedZoom = getZoom();
      // Stopped by a zoom limit: the next reversal starts from there
      if (Math.abs(current.appliedZoom - targetZoom) <= 1e-6) burst = current;
      return;
    }

    // Wheel events can arrive just before each frame. Ease from the last rendered zoom and time.
    if (!animation || time - lastFrameAt >= durationMs) lastFrameAt = time;
    animation = { x, y, startZoom, targetZoom, startedAt: lastFrameAt, endsAt: time + durationMs };
    if (frame === null) frame = requestFrame(advance);
  };

  return { zoomBy, cancel };
}
