/** Timeline zoom: how wide one frame is on screen, and which frames the ruler labels at that width */

/** Default px per timeline frame; the timeline zoom (Ctrl + wheel, − / +) changes it per user */
export const BASE_CELL = 36;
export const CELL_KEY = 'atelier_timeline_cell_px_v1';
export const TIMELINE_CELL_MIN = 3;
export const TIMELINE_CELL_MAX = 72;
export const clampCell = (px: number) => Math.min(TIMELINE_CELL_MAX, Math.max(TIMELINE_CELL_MIN, Math.round(px * 10) / 10));
export const readCellWidth = () => {
  try {
    const saved = Number(localStorage.getItem(CELL_KEY));
    return saved > 0 ? clampCell(saved) : BASE_CELL;
  } catch {
    return BASE_CELL;
  }
};

/**
 * Which frames get a ruler label at this zoom: every frame when there is room, then every few
 * frames (a step that divides the frame rate), and once a label would span half a second or more, whole seconds (1, 2, 5, 10, 30, 60 s).
 */
export function timelineRulerStep(cellPx: number, fps: number, minLabelPx = 30): { every: number; seconds: boolean } {
  const safeFps = Math.max(1, Math.round(fps));
  // Only steps that divide the frame rate, so labels keep landing on each second's first frame
  for (let n = 1; n * 2 < safeFps; n++) {
    if (safeFps % n !== 0) continue;
    if (n * cellPx >= minLabelPx) return { every: n, seconds: false };
  }
  for (const s of [1, 2, 5, 10, 30, 60, 300]) {
    if (s * safeFps * cellPx >= minLabelPx) return { every: s * safeFps, seconds: true };
  }
  return { every: 600 * safeFps, seconds: true };
}
