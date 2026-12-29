import { useSyncExternalStore } from 'react';

export const FLOATING_BARS_KEY = 'atelier_touch_floating_bars_v1';
export const edges = ['top', 'bottom', 'left', 'right'] as const;
export const modes = ['standard', 'simple', 'both'] as const;
export const barItems = [
  'brush', 'smudge', 'eraser', 'color', 'bucket', 'eyedropper', 'lasso', 'transform',
  'vector', 'shape', 'text', 'ruler', 'hand', 'brushes', 'toolPicker', 'layers', 'undo',
  'redo', 'mirrorX', 'grayscale', 'timeline', 'importMedia', 'reference3d', 'settings', 'simpleMode',
] as const;
export type TouchFloatingEdge = typeof edges[number];
export type TouchFloatingBarMode = typeof modes[number];
export type TouchFloatingBarItemId = typeof barItems[number];
export interface TouchFloatingBarConfig {
  id: string;
  name: string;
  edge: TouchFloatingEdge;
  offsetPct: number;
  visible: boolean;
  mode: TouchFloatingBarMode;
  items: TouchFloatingBarItemId[];
  builtin?: 'primary' | 'simple';
  customEdge?: boolean;
}

export function defaultTouchFloatingBars(toolStripTop = false): TouchFloatingBarConfig[] {
  return [
    { id: 'primary', builtin: 'primary', name: '', visible: true, mode: 'standard',
      edge: toolStripTop ? 'top' : 'left', customEdge: toolStripTop, offsetPct: toolStripTop ? 50 : 24,
      items: ['brush', 'smudge', 'eraser', 'color', 'brushes', 'toolPicker'] },
    { id: 'simple', builtin: 'simple', name: '', visible: true, mode: 'simple',
      edge: 'left', customEdge: false, offsetPct: 24,
      items: ['color', 'brush', 'smudge', 'eraser', 'undo', 'redo', 'simpleMode'] },
  ];
}

export function ensureSimpleBarExitSafe(bar: TouchFloatingBarConfig, only = true): TouchFloatingBarConfig {
  return bar.visible && bar.mode !== 'standard' && (only || bar.builtin === 'simple') && !bar.items.includes('simpleMode')
    ? { ...bar, items: [...bar.items, 'simpleMode'] } : bar;
}

export function visibleTouchFloatingBars(bars: TouchFloatingBarConfig[], simple: boolean, side: 'left' | 'right') {
  const visible = bars.filter(b => b.visible && (b.mode === 'both' || b.mode === (simple ? 'simple' : 'standard')));
  return visible.map(b => {
    const bar = b.builtin && !b.customEdge ? { ...b, edge: side } : b;
    return simple ? ensureSimpleBarExitSafe(bar, visible.length === 1) : bar;
  });
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
function normalize(raw: unknown): TouchFloatingBarConfig[] {
  const defaults = defaultTouchFloatingBars();
  if (!Array.isArray(raw)) return defaults;
  const ids = new Set(defaults.map(b => b.id));
  const result = [...defaults];
  for (const row of raw) {
    if (!row || typeof row.id !== 'string' || !/^[\w-]+$/.test(row.id) || !edges.includes(row.edge)
      || !modes.includes(row.mode) || !Array.isArray(row.items)) continue;
    const builtin = defaults.find(b => b.id === row.id)?.builtin;
    if (!builtin && (ids.has(row.id) || result.length >= 6)) continue;
    ids.add(row.id);
    const bar: TouchFloatingBarConfig = {
      id: row.id, builtin, name: typeof row.name === 'string' ? row.name.slice(0, 40) : '',
      edge: row.edge, visible: row.visible !== false, mode: row.mode, customEdge: row.customEdge !== false,
      offsetPct: Number.isFinite(row.offsetPct) ? clamp(row.offsetPct, 8, 92) : 50,
      items: [...new Set<TouchFloatingBarItemId>(row.items.filter((i: TouchFloatingBarItemId) => barItems.includes(i)))],
    };
    if (builtin) result[builtin === 'primary' ? 0 : 1] = bar;
    else result.push(bar);
  }
  return result.map(b => ensureSimpleBarExitSafe(b, false));
}

export function readTouchFloatingBars() {
  try {
    const raw = localStorage.getItem(FLOATING_BARS_KEY);
    if (raw !== null) return normalize(JSON.parse(raw));
    return defaultTouchFloatingBars(['1', 'true'].includes(localStorage.getItem('atelier_touch_tool_strip_top_v1') ?? ''));
  } catch { return defaultTouchFloatingBars(); }
}

let current = readTouchFloatingBars();
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export const getTouchFloatingBars = () => current;
export const useTouchFloatingBars = () => useSyncExternalStore(subscribe, getTouchFloatingBars, getTouchFloatingBars);
function save(next: TouchFloatingBarConfig[]) {
  current = normalize(next);
  try { localStorage.setItem(FLOATING_BARS_KEY, JSON.stringify(current)); } catch { /* session only */ }
  listeners.forEach(fn => fn());
}
export function addTouchFloatingBar(name = '', mode: TouchFloatingBarMode = 'both') {
  if (current.length >= 6) return;
  let n = 1;
  while (current.some(b => b.id === 'bar-' + n)) n++;
  const id = 'bar-' + n;
  save([...current, { id, name, mode, edge: 'right', offsetPct: 50, visible: true, items: ['undo', 'redo'] }]);
  return id;
}
export function updateTouchFloatingBar(id: string, patch: Partial<Omit<TouchFloatingBarConfig, 'id' | 'builtin'>>) {
  save(current.map(b => b.id !== id ? b : { ...b, ...patch, customEdge: patch.customEdge ?? (patch.edge ? true : b.customEdge) }));
}
export function removeTouchFloatingBar(id: string) {
  save(current.filter(b => b.builtin || b.id !== id));
}
export function moveTouchFloatingBarItem(id: string, item: TouchFloatingBarItemId, to: number) {
  const items = current.find(b => b.id === id)?.items.slice();
  if (!items?.includes(item)) return;
  items.splice(items.indexOf(item), 1);
  items.splice(clamp(to, 0, items.length), 0, item);
  updateTouchFloatingBar(id, { items });
}
export function toggleTouchFloatingBarItem(id: string, item: TouchFloatingBarItemId) {
  const items = current.find(b => b.id === id)?.items;
  if (items) updateTouchFloatingBar(id, { items: items.includes(item) ? items.filter(i => i !== item) : [...items, item] });
}
export const resetTouchFloatingBars = () => save(defaultTouchFloatingBars());

type Size = { width: number; height: number };
export type BarRect = Size & { left: number; top: number };
type Placement = BarRect & { maxWidth: number; maxHeight: number; orientation: 'horizontal' | 'vertical' };
export const isHorizontalEdge = (edge: TouchFloatingEdge) => edge === 'top' || edge === 'bottom';
export function snapFloatingBarEdgeFromPoint(x: number, y: number, area: Size) {
  const u = x / Math.max(1, area.width);
  const v = y / Math.max(1, area.height);
  const distances = [v, 1 - v, u, 1 - u];
  const edge = edges[distances.indexOf(Math.min(...distances))];
  return { edge, offsetPct: clamp(100 * (isHorizontalEdge(edge) ? u : v), 8, 92) };
}

// Pack each edge into parallel lanes. Horizontal lanes own the corners.
// Long bars scroll inside their allocated rectangle instead of overflowing.
export function layoutTouchFloatingBars(
  bars: TouchFloatingBarConfig[], area: Size, insets: Partial<Record<TouchFloatingEdge, number>>,
  measuredSizes: Record<string, Size>, slider?: BarRect,
): Record<string, Placement> {
  const result: Record<string, Placement> = Object.create(null);
  const active = bars.filter(b => b.visible);
  const x = insets.left ?? 0, y = insets.top ?? 0;
  const w = Math.max(0, area.width - x - (insets.right ?? 0));
  const h = Math.max(0, area.height - y - (insets.bottom ?? 0));
  const gap = 6;
  let top = y, bottom = y + h;
  for (const horizontal of [true, false]) {
    const group = active.filter(b => isHorizontalEdge(b.edge) === horizontal);
    if (!group.length) continue;
    const start = horizontal ? x : top;
    const length = horizontal ? w : bottom - top;
    const depth = horizontal ? h * (group.length < active.length ? 0.48 : 1) : w;
    const thickness = Math.max(0, Math.min(Math.max(...group.map(b =>
      (horizontal ? measuredSizes[b.id]?.height : measuredSizes[b.id]?.width) ?? 48)), Math.floor(depth / group.length) - gap));
    const lanes: Record<string, number> = { left: 0, right: 0, top: 0, bottom: 0 };
    for (const bar of group) {
      const size = measuredSizes[bar.id];
      const wanted = (horizontal ? size?.width : size?.height) ?? 66 + 38 * bar.items.length;
      const cross = Math.min(thickness, (horizontal ? size?.height : size?.width) ?? 48);
      const low = bar.edge === 'left' || bar.edge === 'top';
      const center = start + length * bar.offsetPct / 100;
      let best: { score: number; lane: number; rect: Placement } | undefined;
      // A full-height slider can occupy the entire first lane in landscape.
      const limit = slider ? Math.max(0, Math.floor((depth - cross) / (thickness + gap))) : lanes[bar.edge];
      for (let lane = 0; lane <= limit; lane++) {
        const shift = lane * (thickness + gap);
        const across = horizontal ? (low ? y + shift : y + h - shift - cross)
          : (low ? x + shift : x + w - shift - cross);
        const blocked = [...Object.values(result), ...(slider ? [slider] : [])]
          .filter(r => {
            const a = horizontal ? r.top : r.left;
            return a < across + cross + gap && a + (horizontal ? r.height : r.width) + gap > across;
          })
          .map(r => horizontal ? [r.left, r.left + r.width] : [r.top, r.top + r.height])
          .sort((a, b) => a[0] - b[0]);
        let from = start;
        for (const [a, b] of [...blocked, [start + length + gap, start + length + gap]]) {
          const span = Math.min(wanted, Math.min(start + length, a - gap) - from);
          if (span > 0) {
            const pos = clamp(center - span / 2, from, Math.min(start + length, a - gap) - span);
            const score = Math.min(span, 130) * 100 + span * 0.25 - shift * 2 - Math.abs(pos + span / 2 - center) * 0.05;
            const width = horizontal ? span : cross, height = horizontal ? cross : span;
            if (!best || score > best.score) best = { score, lane, rect: {
              left: horizontal ? pos : across, top: horizontal ? across : pos,
              width, height, maxWidth: width, maxHeight: height, orientation: horizontal ? 'horizontal' : 'vertical',
            } };
          }
          from = Math.max(from, b + gap);
        }
      }
      if (!best && slider) {
        // A narrow window may have fewer free lanes than bars. Repack in the
        // largest clear region, shrinking the cross axis for all bars equally.
        const regions = [
          { ...insets, left: slider.left + slider.width + gap },
          { ...insets, right: area.width - slider.left + gap },
          { ...insets, top: slider.top + slider.height + gap },
          { ...insets, bottom: area.height - slider.top + gap },
        ];
        const space = (r: typeof insets) => Math.max(0, area.width - (r.left ?? 0) - (r.right ?? 0))
          * Math.max(0, area.height - (r.top ?? 0) - (r.bottom ?? 0));
        return layoutTouchFloatingBars(active, area, regions.sort((a, b) => space(b) - space(a))[0], measuredSizes);
      }
      if (!best) continue;
      result[bar.id] = best.rect;
      lanes[bar.edge] = Math.max(lanes[bar.edge], best.lane + 1);
    }
    if (horizontal) {
      top += lanes.top * (thickness + gap);
      bottom -= lanes.bottom * (thickness + gap);
    }
  }
  return result;
}
