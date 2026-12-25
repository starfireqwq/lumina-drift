import React, { useMemo, useRef, useState } from 'react';
import { MAX_DEPTH_Z, MIN_DEPTH_Z, clampDepthZ } from '@atelier/shared';

export interface MultiplaneLayerEntry {
  id: string;
  name: string;
  z: number;
  hasZKey?: boolean;
  isGroup?: boolean;
  exposed?: boolean;
}

export interface MultiplaneSideViewProps {
  layers: MultiplaneLayerEntry[];
  focalLength: number;
  dofEnabled: boolean;
  focusDistance: number;
  focusRange: number;
  canEdit: boolean;
  onPreviewLayerZ?: (layerId: string, nextZ: number) => void;
  onCommitLayerZ: (layerId: string, nextZ: number) => void;
  onCommitFocusDistance: (nextFocus: number) => void;
  labels: {
    camera: string;
    focus: string;
    neutral: string;
  };
}

const VIEW_W = 280;
const VIEW_H = 128;
const CAM_X = 24;
const MID_Y = VIEW_H / 2;
const Z_LEFT = 46;
const Z_RIGHT = VIEW_W - 14;

function zToX(z: number): number {
  const ratio = (clampDepthZ(z) - MIN_DEPTH_Z) / (MAX_DEPTH_Z - MIN_DEPTH_Z);
  return Z_LEFT + ratio * (Z_RIGHT - Z_LEFT);
}

function xToZ(x: number): number {
  const ratio = Math.max(0, Math.min(1, (x - Z_LEFT) / (Z_RIGHT - Z_LEFT)));
  return Math.round((MIN_DEPTH_Z + ratio * (MAX_DEPTH_Z - MIN_DEPTH_Z)) / 10) * 10;
}

export const MultiplaneSideView: React.FC<MultiplaneSideViewProps> = ({
  layers,
  focalLength,
  dofEnabled,
  focusDistance,
  focusRange,
  canEdit,
  onCommitLayerZ,
  onCommitFocusDistance,
  labels,
}) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const [dragState, setDragState] = useState<
    | { kind: 'layer'; id: string; z: number }
    | { kind: 'focus'; z: number }
    | null
  >(null);

  const clientXToZ = (clientX: number): number => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    const svgX = ((clientX - rect.left) / rect.width) * VIEW_W;
    return xToZ(svgX);
  };

  const handlePointerDownLayer = (e: React.PointerEvent, entry: MultiplaneLayerEntry) => {
    if (!canEdit) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    setDragState({ kind: 'layer', id: entry.id, z: entry.z });
  };

  const handlePointerDownFocus = (e: React.PointerEvent) => {
    if (!canEdit || !dofEnabled) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    setDragState({ kind: 'focus', z: focusDistance });
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragState) return;
    const z = clientXToZ(e.clientX);
    setDragState({ ...dragState, z });
  };

  const handlePointerUp = () => {
    if (!dragState) return;
    const state = dragState;
    setDragState(null);
    if (state.kind === 'layer') {
      onCommitLayerZ(state.id, state.z);
    } else {
      onCommitFocusDistance(state.z);
    }
  };

  const neutralX = zToX(0);
  const effFocus = dragState?.kind === 'focus' ? dragState.z : focusDistance;
  const focusX = zToX(effFocus);
  const rangeStartX = zToX(effFocus - focusRange);
  const rangeEndX = zToX(effFocus + focusRange);

  const coneSpread = useMemo(() => {
    const norm = Math.max(200, Math.min(8000, focalLength));
    return Math.max(22, Math.min(54, 42 * (1000 / Math.max(600, norm))));
  }, [focalLength]);

  const displayedLayers = useMemo(() => {
    const slice = layers.slice(0, 12);
    return slice.map((entry, idx) => {
      const z = dragState?.kind === 'layer' && dragState.id === entry.id ? dragState.z : entry.z;
      const yStep = slice.length <= 1 ? 0 : (idx / (slice.length - 1) - 0.5) * 2;
      return {
        ...entry,
        z,
        x: zToX(z),
        labelY: MID_Y + yStep * 36,
      };
    });
  }, [layers, dragState]);

  return (
    <div
      data-testid="multiplane-side-view"
      className="rounded-lg border border-neutral-800 bg-neutral-950/90 p-1.5 select-none touch-none"
    >
      <svg
        ref={svgRef}
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        className="w-full h-28 block overflow-visible"
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        {/* Camera field-of-view frustum */}
        <polygon
          points={`${CAM_X},${MID_Y} ${Z_RIGHT},${MID_Y - coneSpread} ${Z_RIGHT},${MID_Y + coneSpread}`}
          fill="rgba(56, 189, 248, 0.08)"
          stroke="rgba(56, 189, 248, 0.35)"
          strokeWidth={1}
          strokeDasharray="3 3"
        />

        {/* Optical axis */}
        <line x1={CAM_X} y1={MID_Y} x2={Z_RIGHT} y2={MID_Y} stroke="rgba(148,163,184,0.22)" strokeWidth={1} />

        {/* Neutral Z=0 reference line */}
        <line x1={neutralX} y1={14} x2={neutralX} y2={VIEW_H - 16} stroke="rgba(148,163,184,0.45)" strokeWidth={1} strokeDasharray="2 2" />
        <text x={neutralX} y={VIEW_H - 4} textAnchor="middle" fill="#94a3b8" fontSize={8.5}>
          {labels.neutral}
        </text>

        {/* DOF sharp zone + focus plane */}
        {dofEnabled && (
          <g>
            <rect
              x={rangeStartX}
              y={14}
              width={Math.max(2, rangeEndX - rangeStartX)}
              height={VIEW_H - 30}
              fill="rgba(52, 211, 153, 0.14)"
            />
            <line
              x1={focusX}
              y1={10}
              x2={focusX}
              y2={VIEW_H - 16}
              stroke="#34d399"
              strokeWidth={1.8}
            />
            <g
              data-testid="multiplane-focus-handle"
              onPointerDown={handlePointerDownFocus}
              className={canEdit ? 'cursor-ew-resize' : 'cursor-default'}
            >
              <rect x={focusX - 18} y={1} width={36} height={13} rx={3} fill="#065f46" stroke="#34d399" strokeWidth={0.8} />
              <text x={focusX} y={10.5} textAnchor="middle" fill="#d1fae5" fontSize={8}>
                {labels.focus}
              </text>
            </g>
          </g>
        )}

        {/* Camera icon */}
        <g>
          <rect x={4} y={MID_Y - 10} width={18} height={20} rx={3} fill="#0ea5e9" fillOpacity={0.25} stroke="#38bdf8" strokeWidth={1.2} />
          <polygon points={`22,${MID_Y - 5} 29,${MID_Y - 9} 29,${MID_Y + 9} 22,${MID_Y + 5}`} fill="#38bdf8" fillOpacity={0.5} />
          <text x={15} y={MID_Y + 22} textAnchor="middle" fill="#7dd3fc" fontSize={8}>
            {labels.camera}
          </text>
        </g>

        {/* Layer plane vertical lines + draggable handles */}
        {displayedLayers.map((entry) => {
          const isDragging = dragState?.kind === 'layer' && dragState.id === entry.id;
          const stroke = entry.exposed ? '#f59e0b' : entry.hasZKey ? '#c084fc' : entry.isGroup ? '#818cf8' : '#e2e8f0';
          return (
            <g
              key={entry.id}
              data-testid={`multiplane-plane-${entry.id}`}
              onPointerDown={(e) => handlePointerDownLayer(e, entry)}
              className={canEdit ? 'cursor-ew-resize' : 'cursor-default'}
            >
              <line
                x1={entry.x}
                y1={20}
                x2={entry.x}
                y2={VIEW_H - 20}
                stroke={stroke}
                strokeWidth={isDragging ? 2.8 : 1.8}
                strokeOpacity={isDragging ? 1 : 0.85}
              />
              <circle cx={entry.x} cy={entry.labelY} r={isDragging ? 5.5 : 4} fill={stroke} />
              <title>{`${entry.name}: Z=${entry.z}`}</title>
            </g>
          );
        })}

        {/* Active drag numeric readout */}
        {dragState && (
          <g>
            <rect x={VIEW_W - 64} y={2} width={60} height={14} rx={3} fill="#0f172a" stroke="#38bdf8" strokeWidth={0.8} />
            <text x={VIEW_W - 34} y={11.5} textAnchor="middle" fill="#e0f2fe" fontSize={8.5} fontFamily="monospace">
              Z={dragState.z}
            </text>
          </g>
        )}
      </svg>
    </div>
  );
};
