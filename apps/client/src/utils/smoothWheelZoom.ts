const WHEEL_STEP_LOG = Math.log(1.12);

export function wheelZoomFactor(deltaY: number, deltaMode: number): number {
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
  burstStartZoom: number;
  targetZoom: number;
  startedAt: number;
  endsAt: number;
}

export function createSmoothZoomController({
  getZoom, zoomTo, snapTarget, now, requestFrame, cancelFrame, durationMs = 120,
}: SmoothZoomOptions) {
  let animation: ZoomAnimation | null = null;
  let frame: number | null = null;
  let lastFrameAt = 0;

  const cancel = () => {
    if (frame !== null) cancelFrame(frame);
    frame = null;
    animation = null;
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
        return;
      }
    }

    if (progress === 1) animation = null;
    else frame = requestFrame(advance);
  };

  const zoomBy = (x: number, y: number, factor: number, immediate = false) => {
    if (factor === 1) return;
    const startZoom = getZoom();
    // Keep the initial zoom for snapping across successive deltas in the same wheel burst.
    const burstStartZoom = animation?.burstStartZoom ?? startZoom;
    const accumulatedZoom = (animation?.targetZoom ?? startZoom) * factor;
    const targetZoom = snapTarget?.(burstStartZoom, accumulatedZoom) ?? accumulatedZoom;
    if (immediate || durationMs <= 0 || targetZoom === startZoom) {
      cancel();
      if (targetZoom !== startZoom) zoomTo(x, y, targetZoom);
      return;
    }

    const time = now();
    // Wheel events can arrive just before each frame. Ease from the last rendered zoom and time.
    if (!animation || time - lastFrameAt >= durationMs) lastFrameAt = time;
    animation = { x, y, startZoom, burstStartZoom, targetZoom, startedAt: lastFrameAt, endsAt: time + durationMs };
    if (frame === null) frame = requestFrame(advance);
  };

  return { zoomBy, cancel };
}
