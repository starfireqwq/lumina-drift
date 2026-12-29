import { useEffect, useMemo, useReducer, useSyncExternalStore } from 'react';
import type { LayerModel } from '@atelier/shared';
import type { LayerManager } from '../../engine/LayerManager';
import { useI18n } from '../../context/I18nContext';
import { useScene3D } from '../reference3d/scene3dHooks';
import { unionObjectBounds, useObjectSelectSettings, type ObjectBounds, type createObjectFeedback } from './tools/objectSelectLogic';

interface Props {
  lm: LayerManager | null;
  layers: readonly LayerModel[];
  selected: ReadonlySet<string>;
  active3D: boolean;
  feedback: ReturnType<typeof createObjectFeedback>;
  project: (x: number, y: number) => { x: number; y: number };
}

export function ObjectSelectOverlay({ lm, layers, selected, active3D, feedback, project }: Props) {
  const { t } = useI18n();
  const { target } = useObjectSelectSettings();
  const scene = useScene3D();
  const hidden = target === '3d' || (target === 'auto' && (active3D || scene.overlay.visible) && scene.objects.some(o => o.visible));
  const { marquee, dragOffset } = useSyncExternalStore(feedback.subscribe, feedback.get);
  const [revision, refresh] = useReducer(n => n + 1, 0);
  const moving = Boolean(dragOffset);
  const versions = [...selected].map(id => lm?.getLayerVersion(id)).join(',');
  useEffect(() => {
    if (!lm || hidden || moving) return;
    let cancelled = false;
    void (async () => {
      for (const id of selected) {
        if (cancelled) return;
        if (lm.isLayerShown(id)) await lm.refineObjectBounds(id, () => cancelled);
      }
      if (!cancelled) refresh();
    })().catch(() => { /* The tile envelope remains usable during context recovery. */ });
    return () => { cancelled = true; };
  }, [lm, selected, hidden, moving, versions]);
  const boxes = useMemo(() => !lm || hidden ? [] : [...selected].flatMap(id => {
    const b = lm.isLayerShown(id) && lm.getLayerContentBoundsFast(id);
    return b ? [{ id, ...b }] : [];
  }), [lm, selected, hidden, revision, versions, moving]);
  if (hidden) return null;
  const moved = new Set(dragOffset?.ids);
  const children = boxes.map(b => {
    if (!dragOffset || !moved.has(b.id)) return b;
    const { dx, dy } = dragOffset;
    return { id: b.id, minX: b.minX + dx, maxX: b.maxX + dx, minY: b.minY + dy, maxY: b.maxY + dy };
  });
  const union = unionObjectBounds(children);
  const corners = (b: ObjectBounds) => [
    project(b.minX, b.minY), project(b.maxX, b.minY), project(b.maxX, b.maxY), project(b.minX, b.maxY),
  ];
  const points = (b: ObjectBounds) => corners(b).map(p => `${p.x},${p.y}`).join(' ');
  const label = children.length > 1 ? t.tools.objectCount.replace('{n}', String(children.length))
    : layers.find(l => l.id === children[0]?.id)?.name ?? '';
  const anchor = union && corners(union).sort((a, b) => a.y - b.y || a.x - b.x)[0];
  return (
    <svg aria-hidden className="pointer-events-none absolute inset-0 z-[6] h-full w-full" fill="none">
      {children.length > 1 && children.map(b => (
        <polygon key={b.id} points={points(b)} stroke="#7dd3fc" strokeOpacity=".7" strokeDasharray="4 3" />
      ))}
      {union && <polygon points={points(union)} stroke="#22d3ee" strokeWidth="1.5" />}
      {anchor && <text x={Math.max(4, anchor.x + 3)} y={Math.max(15, anchor.y - 5)} fontSize="12"
        fill="#a5f3fc" stroke="#082f49" strokeWidth="3" paintOrder="stroke">{label}</text>}
      {marquee && <polygon points={points(marquee)} fill="#38bdf8" fillOpacity=".16" stroke="#38bdf8" />}
    </svg>
  );
}
