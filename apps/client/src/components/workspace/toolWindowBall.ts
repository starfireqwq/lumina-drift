export type BallSide = 'left' | 'right';
export const BALL_WIDTH = 76;
export const BALL_HEIGHT = 40;
export const BALL_TOP_MARGIN = 96;
const slots = new Map<string, number>();

export function claimBallSlot(id: string) {
  const existing = slots.get(id);
  if (existing !== undefined) return existing;
  const taken = new Set(slots.values());
  let index = 0;
  while (taken.has(index)) index++;
  slots.set(id, index);
  return index;
}

export function releaseBallSlot(id: string) {
  slots.delete(id);
}

export function computeBallPosition(slotIndex: number, side: BallSide, vw: number, vh: number) {
  const rows = Math.max(1, Math.floor((vh - BALL_TOP_MARGIN - 24) / 48));
  const inset = 8 + Math.floor(slotIndex / rows) * (BALL_WIDTH + 6);
  return {
    x: Math.max(0, side === 'left' ? inset : vw - inset - BALL_WIDTH),
    y: BALL_TOP_MARGIN + (slotIndex % rows) * 48,
  };
}

export function snapBallToEdge(x: number, y: number, vw: number, vh: number) {
  const side: BallSide = x + BALL_WIDTH / 2 < vw / 2 ? 'left' : 'right';
  return {
    side,
    x: computeBallPosition(0, side, vw, vh).x,
    y: Math.max(BALL_TOP_MARGIN, Math.min(vh - BALL_HEIGHT - 12, y)),
  };
}

// Prefer the released height, then search nearby rows before using another column.
export function placeBall(slot: number, side: BallSide, vw: number, vh: number,
  preferredY: number | undefined, occupied: readonly { x: number; y: number }[]) {
  const initial = computeBallPosition(slot, side, vw, vh);
  const y = preferredY ?? initial.y;
  const rows = Math.max(1, Math.floor((vh - BALL_TOP_MARGIN - 24) / 48));
  const candidates = Array.from({ length: rows }, (_, i) => BALL_TOP_MARGIN + i * 48)
    .sort((a, b) => Math.abs(a - y) - Math.abs(b - y));
  for (let column = 0; column < Math.max(1, Math.floor(vw / (BALL_WIDTH + 6))); column++) {
    const x = computeBallPosition(column * rows, side, vw, vh).x;
    for (const top of [snapBallToEdge(x, y, vw, vh).y, ...candidates]) {
      if (occupied.every(p => Math.abs(p.x - x) >= BALL_WIDTH + 4 || Math.abs(p.y - top) >= BALL_HEIGHT + 4))
        return { x, y: top };
    }
  }
  return initial;
}

export function clampTimelinePosition(x: number, y: number, width: number, height: number, vw: number, vh: number) {
  return {
    left: Math.max(8, Math.min(x, vw - width - 8)),
    top: Math.max(48, Math.min(y, vh - height - 12)),
  };
}

export function shouldSnapWindowToBall(rect: { x: number; w: number }, vw: number, pointerX: number): BallSide | null {
  if (rect.x < -rect.w * 0.45 || pointerX <= 20) return 'left';
  if (rect.x + rect.w > vw + rect.w * 0.45 || pointerX >= vw - 20) return 'right';
  return null;
}

export function clampSheetHeightRatio(ratio = 0.56, snap = true) {
  if (!Number.isFinite(ratio)) return 0.56;
  if (snap) {
    const stop = [0.35, 0.56, 0.72].find(value => Math.abs(value - ratio) <= 0.025 + Number.EPSILON);
    if (stop !== undefined) return stop;
  }
  return Math.max(0.28, Math.min(0.78, ratio));
}

export function nextSheetHeight(ratio: number) {
  return [0.35, 0.56, 0.72].find(stop => stop > ratio + 0.025) ?? 0.35;
}

export function resolveRigOriginalEditState(input: {
  layerId?: string; moved: boolean; originalTool: boolean; keyframeEditing: boolean;
  rigOpen: boolean; build: boolean; deformOpen: boolean; forceOriginalEdit: boolean;
  livePreview?: boolean;
}) {
  const overlay = (input.rigOpen && !input.build) || input.deformOpen;
  const forced = overlay && input.forceOriginalEdit;
  const rigOrDeformInteractive = overlay && !forced;
  const originalEditId = input.layerId && input.moved && (forced ||
    (!rigOrDeformInteractive && !input.livePreview && input.originalTool && !input.keyframeEditing))
    ? input.layerId : null;
  return { originalEditId, rigOrDeformInteractive };
}
