import React, { useRef } from 'react';
import { RotateCcw } from 'lucide-react';
import { evaluateCurveNodes, evaluatePressureCurve, MAX_CURVE_NODES, type CurveNode, type PressureCurveConfig } from '@atelier/shared';
import { useI18n } from '../context/I18nContext';
import { constrainStylusCurve, DEFAULT_PRESSURE_CURVE, MAX_STYLUS_DEAD_ZONE, stylusCurveNodes } from '../engine/stylusPressure';

/** Softer 2, softer 1, linear, firmer 1, firmer 2 */
const pressurePresets: CurveNode[][] = [
  [{ x: 0, y: 0 }, { x: 0.12, y: 0.42 }, { x: 0.45, y: 0.84 }, { x: 1, y: 1 }],
  [{ x: 0, y: 0 }, { x: 0.35, y: 0.52 }, { x: 1, y: 1 }],
  [{ x: 0, y: 0 }, { x: 1, y: 1 }],
  [{ x: 0, y: 0 }, { x: 0.52, y: 0.35 }, { x: 1, y: 1 }],
  [{ x: 0, y: 0 }, { x: 0.55, y: 0.16 }, { x: 0.88, y: 0.58 }, { x: 1, y: 1 }],
];

const presetIconPath = (nodes: CurveNode[]) => Array.from({ length: 19 }, (_, i) => {
  const x = i / 18;
  return `${i ? 'L' : 'M'}${(1 + 18 * x).toFixed(2)} ${(19 - 18 * evaluateCurveNodes(nodes, x)).toFixed(2)}`;
}).join(' ');

export const PressureCurveEditor = React.memo(function PressureCurveEditor({ curve, onChange }: {
  curve: PressureCurveConfig;
  onChange: (curve: PressureCurveConfig) => void;
}) {
  const { t } = useI18n();
  const graph = useRef<SVGSVGElement>(null);
  const dragRef = useRef<number | null>(null);
  const nodes = stylusCurveNodes(curve);
  const dead = curve.deadZone ?? 0;
  const setNodes = (next: CurveNode[]) => onChange(constrainStylusCurve({ ...curve, type: 'custom', nodes: next }));
  const displayX = (x: number) => 10 + 200 * (dead + x * (1 - dead));
  const toCurve = (clientX: number, clientY: number) => {
    const transform = graph.current?.getScreenCTM();
    if (!transform) return null;
    const { x, y } = new DOMPoint(clientX, clientY).matrixTransform(transform.inverse());
    return { x: ((x - 10) / 200 - dead) / (1 - dead), y: (210 - y) / 200 };
  };
  /** Inner nodes stay between their neighbours; the end nodes only move up and down */
  const moveNode = (list: CurveNode[], index: number, x: number, y: number): CurveNode[] => {
    const next = list.map((p) => ({ ...p }));
    const last = next.length - 1;
    const nx = index === 0 ? 0 : index === last ? 1
      : Math.max(next[index - 1].x + 0.01, Math.min(next[index + 1].x - 0.01, x));
    next[index] = { ...next[index], x: nx, y: Math.max(0, Math.min(1, y)) };
    return next;
  };
  const removeNode = (index: number) => {
    if (index <= 0 || index >= nodes.length - 1) return;
    setNodes(nodes.filter((_, i) => i !== index));
  };
  const toggleCorner = (index: number) => {
    if (index <= 0 || index >= nodes.length - 1) return;
    setNodes(nodes.map((p, i) => (i === index ? { ...p, corner: !p.corner } : p)));
  };
  const path = Array.from({ length: 101 }, (_, i) => {
    return `${i ? 'L' : 'M'}${10 + i * 2} ${210 - 200 * evaluatePressureCurve(i / 100, { ...curve, nodes })}`;
  }).join(' ');
  return (
    <section className="grid gap-2 rounded-lg border border-neutral-800 p-3">
      <div className="flex items-center justify-between gap-2">
        <h4 className="font-semibold">{t.settings.pressureCurve}</h4>
        <button type="button" className="atelier-btn" aria-label={t.settings.resetPressureCurve}
          title={t.settings.resetPressureCurve} onClick={() => onChange(DEFAULT_PRESSURE_CURVE)}>
          <RotateCcw size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="grid items-center gap-3 sm:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
        <div className="grid max-w-64 grid-cols-[minmax(0,1fr)_auto] items-center gap-1">
        <svg ref={graph} viewBox="-20 0 240 240" aria-label={t.settings.pressureCurve} data-testid="pressure-curve-graph"
          className="w-full touch-none rounded bg-neutral-950"
          onPointerDown={(event) => {
            // A press on the empty graph adds a node there and drags it
            if ((event.target as Element).closest('[data-curve-node]')) return;
            const at = toCurve(event.clientX, event.clientY);
            if (!at || at.x <= 0.01 || at.x >= 0.99 || at.y < -0.02 || at.y > 1.02 || nodes.length >= MAX_CURVE_NODES) return;
            const next = [...nodes, { x: at.x, y: Math.max(0, Math.min(1, at.y)) }].sort((a, b) => a.x - b.x);
            dragRef.current = next.findIndex((p) => p.x === at.x);
            event.currentTarget.setPointerCapture(event.pointerId);
            setNodes(next);
          }}
          onPointerMove={(event) => {
            const index = dragRef.current;
            if (index === null || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const at = toCurve(event.clientX, event.clientY);
            if (at) setNodes(moveNode(nodes, index, at.x, at.y));
          }}
          onPointerUp={(event) => {
            const index = dragRef.current;
            dragRef.current = null;
            if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
            // Dragged well out of the graph: the node goes away
            const at = toCurve(event.clientX, event.clientY);
            if (index !== null && at && (at.y < -0.12 || at.y > 1.12)) removeNode(index);
          }}>
          <rect x="10" y="10" width="200" height="200" fill="#28282b" stroke="#52525b" />
          <path d={Array.from({ length: 4 }, (_, i) => 50 + i * 40)
            .map(value => `M${value} 10V210 M10 ${value}H210`).join(' ')}
            fill="none" stroke="#3f3f46" />
          <text x="17" y="28" className="pointer-events-none fill-neutral-300 text-[14px]">{t.settings.pressureSofter}</text>
          <text x="203" y="199" textAnchor="end" className="pointer-events-none fill-neutral-300 text-[14px]">{t.settings.pressureFirmer}</text>
          <text x="110" y="229" textAnchor="middle" className="pointer-events-none fill-neutral-300 text-[14px]">{t.settings.pressureInput}</text>
          <text transform="translate(-5 110) rotate(-90)" textAnchor="middle" className="pointer-events-none fill-neutral-300 text-[14px]">{t.settings.pressureOutput}</text>
          <path d={path} fill="none" stroke="#e4e4e7" strokeWidth="2" className="pointer-events-none" />
          {nodes.map((node, index) => {
            const x = displayX(node.x);
            const y = 210 - node.y * 200;
            const end = index === 0 || index === nodes.length - 1;
            const common = {
              'data-curve-node': index,
              tabIndex: 0,
              'aria-label': `${t.settings.pressureCurve} ${index + 1}${node.corner ? ` (${t.settings.pressureCornerNode})` : ''}`,
              className: 'cursor-move focus:stroke-amber-400',
              fill: end ? '#facc15' : node.corner ? '#f87171' : '#818cf8',
              stroke: '#18181b',
              onPointerDown: (event: React.PointerEvent<SVGElement>) => {
                if (event.ctrlKey || event.metaKey) {
                  event.preventDefault();
                  toggleCorner(index);
                  return;
                }
                dragRef.current = index;
                graph.current?.setPointerCapture(event.pointerId);
              },
              onDoubleClick: () => removeNode(index),
              onKeyDown: (event: React.KeyboardEvent<SVGElement>) => {
                if (event.key === 'Delete' || event.key === 'Backspace') {
                  event.preventDefault();
                  event.stopPropagation();
                  removeNode(index);
                  return;
                }
                const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
                const direction = arrows[event.key];
                if (!direction) return;
                event.preventDefault();
                event.stopPropagation();
                const step = event.shiftKey ? 0.05 : 0.01;
                setNodes(moveNode(nodes, index, node.x + direction[0] * step, node.y + direction[1] * step));
              },
            };
            return node.corner
              ? <rect key={index} x={x - 6} y={y - 6} width="12" height="12" {...common} />
              : <circle key={index} cx={x} cy={y} r="7" {...common} />;
          })}
        </svg>
        <div className="grid gap-1.5">
          {pressurePresets.map((preset, i) => {
            const label = i === 2 ? t.settings.pressureLinear
              : `${i < 2 ? t.settings.pressureSofter : t.settings.pressureFirmer} ${Math.abs(i - 2)}`;
            return (
              <button key={i} type="button" className="atelier-btn !p-1" title={label} aria-label={label}
                aria-pressed={JSON.stringify(nodes) === JSON.stringify(preset)}
                onClick={() => setNodes(preset.map((p) => ({ ...p })))}>
                <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
                  <rect x="1" y="1" width="18" height="18" rx="2" fill="none" stroke="currentColor" opacity=".35" />
                  <path d={presetIconPath(preset)} fill="none" stroke="currentColor" />
                </svg>
              </button>
            );
          })}
        </div>
        </div>
        <div className="grid gap-2">
        <p className="text-[11px] leading-relaxed text-neutral-500">{t.settings.pressureCurveNodesHint}</p>
        <label className="grid gap-1 text-neutral-300">
          <span>{t.settings.pressureThreshold} · {Math.round(dead * 100)}%</span>
          <input type="range" min={0} max={MAX_STYLUS_DEAD_ZONE * 100} value={Math.round(dead * 100)}
            onChange={(event) => onChange({ ...curve, deadZone: Number(event.target.value) / 100 })} />
        </label>
        </div>
      </div>
    </section>
  );
});
