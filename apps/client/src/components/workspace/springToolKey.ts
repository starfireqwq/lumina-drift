/**
 * Spring-loaded tool keys: a tap on a tool shortcut switches tools for good, a hold (or using the
 * tool while the key is down) switches back to the previous tool when the key is released.
 */

export interface ToolSnapshot {
  tool: string;
  subToolId?: string;
}

export const SPRING_TOOL_HOLD_MS = 250;

export interface SpringToolKey {
  /** Record a fresh press that switched from `back` to `target`. Another press while held cancels. */
  press(code: string, now: number, back: ToolSnapshot, target: ToolSnapshot): void;
  /** The temporary tool was used (pointer down) while the key is held. */
  markUsed(): void;
  /** Key released: the snapshot to restore, or null for a tap / unrelated key. */
  release(code: string, now: number): { back: ToolSnapshot; target: ToolSnapshot } | null;
  /** Window lost focus: same rule as release, for whichever key is held. */
  blur(now: number): { back: ToolSnapshot; target: ToolSnapshot } | null;
  cancel(): void;
  isActive(): boolean;
}

export function sameToolSnapshot(a: ToolSnapshot | null | undefined, b: ToolSnapshot | null | undefined): boolean {
  if (!a || !b) return false;
  return a.tool === b.tool && (a.subToolId ?? '') === (b.subToolId ?? '');
}

export function createSpringToolKey({ holdMs = SPRING_TOOL_HOLD_MS }: { holdMs?: number } = {}): SpringToolKey {
  let held: { code: string; startedAt: number; back: ToolSnapshot; target: ToolSnapshot; used: boolean } | null = null;

  const finish = (now: number) => {
    const state = held;
    held = null;
    if (!state) return null;
    return state.used || now - state.startedAt >= holdMs ? { back: state.back, target: state.target } : null;
  };

  return {
    press(code, now, back, target) {
      if (held) {
        // A second tool key while one is held: keep whatever the user ends up on
        if (held.code !== code) held = null;
        return;
      }
      if (sameToolSnapshot(back, target)) return;
      held = { code, startedAt: now, back, target, used: false };
    },
    markUsed() {
      if (held) held.used = true;
    },
    release(code, now) {
      if (!held || held.code !== code) return null;
      return finish(now);
    },
    blur(now) {
      return finish(now);
    },
    cancel() {
      held = null;
    },
    isActive() {
      return held !== null;
    },
  };
}
