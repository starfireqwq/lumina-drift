/** Close-time "save" from the mode picker: the canvas must be reopened before it can be written to a project file. */

export function pickGatewaySaveTarget(
  currentCanvasId: string | null | undefined,
  canvasIds: readonly string[],
  isDirty: (canvasId: string) => boolean,
): string | null {
  if (currentCanvasId && isDirty(currentCanvasId)) return currentCanvasId;
  return canvasIds.find((id) => isDirty(id)) ?? null;
}

/** Resolves true once `ready()` holds, false after `timeoutMs`. */
export function waitUntil(
  ready: () => boolean,
  { intervalMs = 150, timeoutMs = 60_000 }: { intervalMs?: number; timeoutMs?: number } = {},
): Promise<boolean> {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      let ok = false;
      try {
        ok = ready();
      } catch {
        ok = false;
      }
      if (ok) {
        resolve(true);
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        resolve(false);
        return;
      }
      setTimeout(tick, intervalMs);
    };
    tick();
  });
}
