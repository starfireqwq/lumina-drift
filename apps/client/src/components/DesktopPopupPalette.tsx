import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeftRight, Eraser, Eye, EyeOff, Folder, Layers, Palette, Pipette, Settings2, SlidersHorizontal, Zap } from 'lucide-react';
import { computeTidiedAscendingNonMaskIds, type AtelierBrushPreset, type LayerModel, type ToolType } from '@atelier/shared';
import { useI18n } from '../context/I18nContext';
import { getBrushLibrary, subscribeBrushLibrary } from '../services/brushLibrary';
import { brushDisplayName } from '../services/brushDisplayNames';
import { recordUsedColor, useColorHistoryState } from '../services/colorHistoryStore';
import { hexToRgb, hsvToRgb, rgbToHex, rgbToHsv } from '../utils/colorWheelMath';
import { hueToScreenAngle, screenAngleToHue, useColorWheelLayout } from '../engine/color/colorWheelLayout';
import { grayscaleFilterStyle } from '../engine/color/grayscaleView';
import { computePopupPalettePosition, computeRadialSlotPositions, computeWheelGeometry, hitTestPopupRing } from '../utils/popupPaletteMath';
import { pickedColor } from './color/grayLock';
import { sizeToSliderPos, sliderPosToSize } from './workspace/touchCanvasPrefs';
import { MAX_BRUSH_SIZE, findSubTool, findSubToolForTool, getLocalizedSubTool, type SubToolDef, type SubToolId } from './workspace/toolCatalog';
import { WorkflowButtons } from './workspace/WorkflowButtons';
import {
  resolvePopupWheelSlots,
  shortBrushBadgeLabel,
  usePopupWheelConfig,
  type PopupWheelActionId,
} from './workspace/popupPaletteStore';
import { BrushSlotVisual, PopupWheelSlotEditor, WHEEL_ACTION_ICONS } from './workspace/PopupWheelSlotEditor';

// Rings from the centre out: color wheel + quick bar (inner disc), recent colors, customizable brushes / tools / actions.
const PALETTE_MARGIN = 14;
const HOLD_MS = 180;
const CLOSE_MS = 160;
const WHEEL_SIZE = 122;
const WHEEL_CENTER = WHEEL_SIZE / 2;
const HUE_RADIUS = 52;
const HUE_WIDTH = 12;
const SV_START = 32;
const SV_SIZE = WHEEL_SIZE - SV_START * 2;

export interface PopupWheelQuickActions {
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  onFlipCanvas?: () => void;
  onToggleRuler?: () => void;
  onToggleReference?: () => void;
  onToggle3D?: () => void;
  onClearSelection?: () => void;
  onClearLayer?: () => void;
  onFitView?: () => void;
  onToggleMinimal?: () => void;
  onOpenMixPad?: () => void;
}

export interface DesktopPopupPaletteProps {
  isOpen: boolean;
  position: { x: number; y: number };
  onClose: () => void;
  currentColor: string;
  secondaryColor: string;
  isEraser: boolean;
  activeSubToolId: SubToolId;
  selectedBrushId: string | null;
  onSelectColor: (hex: string) => void;
  onSelectPreset: (preset: AtelierBrushPreset) => void;
  onSelectSubTool: (subToolId: SubToolId) => void;
  onSelectEyedropper: () => void;
  onToggleEraser: () => void;
  onSwapColors: () => void;
  /** Unified quick actions (replaces legacy separate touch radial menu) */
  quickActions?: PopupWheelQuickActions;
  /** Touch long-press trigger prevents immediate accidental backdrop close on lift */
  triggerSource?: 'desktop' | 'touch';
  /** 筆刷快調 page */
  brush?: { size: number; opacity: number; flow: number; tipAngle: number; color?: string };
  onBrushChange?: (patch: Partial<{ size: number; opacity: number; flow: number; tipAngle: number }>) => void;
  /** 圖層 page */
  layers?: LayerModel[];
  activeLayerId?: string | null;
  onSelectLayer?: (id: string) => void;
  onToggleLayerVisible?: (layer: LayerModel) => void;
  onLayerOpacity?: (id: string, opacity: number) => void;
}

export type PopupPalettePage = 'color' | 'brush' | 'layers' | 'actions';
// The page last shown comes back the next time the palette opens (this session)
let lastPage: PopupPalettePage = 'color';

export { sizeToSliderPos, sliderPosToSize };

/** Top-first rows with their nesting depth, masks left out (they belong to their layer) */
export function popupLayerRows(layers: readonly LayerModel[]): Array<{ layer: LayerModel; depth: number }> {
  const byId = new Map(layers.map((l) => [l.id, l]));
  const depthOf = (l: LayerModel) => {
    let depth = 0;
    let parent = l.parentId ? byId.get(l.parentId) : undefined;
    while (parent && depth < 16) {
      depth += 1;
      parent = parent.parentId ? byId.get(parent.parentId) : undefined;
    }
    return depth;
  };
  return computeTidiedAscendingNonMaskIds(layers).reverse().flatMap((id) => {
    const layer = byId.get(id);
    return layer ? [{ layer, depth: depthOf(layer) }] : [];
  });
}

type OpenPaletteProps = DesktopPopupPaletteProps & { closing: boolean };

type Hsv = [number, number, number];
type WheelPick = { hsv: Hsv; hex: string };

function drawWheel(ctx: CanvasRenderingContext2D, [hue, saturation, value]: Hsv, hueOffset: number) {
  ctx.clearRect(0, 0, WHEEL_SIZE, WHEEL_SIZE);
  ctx.lineWidth = HUE_WIDTH;
  if (typeof ctx.createConicGradient === 'function') {
    const ring = ctx.createConicGradient(hueOffset * Math.PI / 180, WHEEL_CENTER, WHEEL_CENTER);
    for (let angle = 0; angle <= 360; angle += 60) {
      ring.addColorStop(angle / 360, rgbToHex(...hsvToRgb(angle, 1, 1)));
    }
    ctx.beginPath();
    ctx.arc(WHEEL_CENTER, WHEEL_CENTER, HUE_RADIUS, 0, Math.PI * 2);
    ctx.strokeStyle = ring;
    ctx.stroke();
  } else {
    // Before Chrome 99: short arcs, each a little longer than its step so no gap shows
    for (let angle = 0; angle < 360; angle += 3) {
      const from = (angle + hueOffset) * Math.PI / 180;
      ctx.beginPath();
      ctx.arc(WHEEL_CENTER, WHEEL_CENTER, HUE_RADIUS, from, from + 3.6 * Math.PI / 180);
      ctx.strokeStyle = rgbToHex(...hsvToRgb(angle + 1.5, 1, 1));
      ctx.stroke();
    }
  }

  const svRight = SV_START + SV_SIZE;
  const saturationFill = ctx.createLinearGradient(SV_START, 0, svRight, 0);
  saturationFill.addColorStop(0, '#FFFFFF');
  saturationFill.addColorStop(1, rgbToHex(...hsvToRgb(hue, 1, 1)));
  ctx.fillStyle = saturationFill;
  ctx.fillRect(SV_START, SV_START, SV_SIZE, SV_SIZE);
  const valueFill = ctx.createLinearGradient(0, SV_START, 0, svRight);
  valueFill.addColorStop(0, 'transparent');
  valueFill.addColorStop(1, '#000000');
  ctx.fillStyle = valueFill;
  ctx.fillRect(SV_START, SV_START, SV_SIZE, SV_SIZE);

  const radians = hueToScreenAngle(hue, hueOffset) * Math.PI / 180;
  const markers = [
    [WHEEL_CENTER + HUE_RADIUS * Math.cos(radians), WHEEL_CENTER + HUE_RADIUS * Math.sin(radians)],
    [SV_START + saturation * SV_SIZE, SV_START + (1 - value) * SV_SIZE],
  ];
  for (const [x, y] of markers) {
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.strokeStyle = '#15161B';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

function wheelPoint(event: ReactPointerEvent<HTMLCanvasElement>) {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) * WHEEL_SIZE / rect.width,
    y: (event.clientY - rect.top) * WHEEL_SIZE / rect.height,
  };
}

function PopupColorWheel({ color, label, dpr, onSelect }: {
  color: string;
  label: string;
  dpr: number;
  onSelect: (hex: string) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{ pointerId: number; mode: 'hue' | 'sv'; pick: WheelPick } | null>(null);
  const [lastPick, setLastPick] = useState<WheelPick | null>(null);
  const rgb = hexToRgb(color);
  const hex = rgbToHex(...rgb);
  const [hue, saturation, value] = lastPick?.hex === hex ? lastPick.hsv : rgbToHsv(...rgb);
  const bufferSize = Math.round(WHEEL_SIZE * dpr);
  const { hueOffset, grayscale } = useColorWheelLayout();

  useLayoutEffect(() => {
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    const scale = bufferSize / WHEEL_SIZE;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    drawWheel(ctx, [hue, saturation, value], hueOffset);
  }, [bufferSize, hue, saturation, value, hueOffset]);

  const updatePick = (x: number, y: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    const [h, s, v] = drag.pick.hsv;
    const clamp = (n: number) => Math.max(0, Math.min(1, n));
    const hsv: Hsv = drag.mode === 'hue'
      ? [screenAngleToHue(Math.atan2(y - WHEEL_CENTER, x - WHEEL_CENTER) * 180 / Math.PI, hueOffset), s, v]
      : [h, clamp((x - SV_START) / SV_SIZE), 1 - clamp((y - SV_START) / SV_SIZE)];
    const nextHex = rgbToHex(...hsvToRgb(...hsv));
    const changed = nextHex !== drag.pick.hex;
    drag.pick = { hsv, hex: nextHex };
    setLastPick(drag.pick);
    if (changed) onSelect(nextHex);
  };

  const clearDrag = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null;
  };

  return (
    <canvas
      ref={canvasRef}
      data-testid="popup-color-wheel"
      aria-label={label}
      width={bufferSize}
      height={bufferSize}
      data-grayscale-wheel={grayscale || undefined}
      style={{ width: WHEEL_SIZE, height: WHEEL_SIZE, filter: grayscaleFilterStyle(grayscale) }}
      className="block cursor-crosshair touch-none"
      onPointerDown={(event) => {
        if (event.button !== 0 || dragRef.current) return;
        const { x, y } = wheelPoint(event);
        const distance = Math.hypot(x - WHEEL_CENTER, y - WHEEL_CENTER);
        const onHue = Math.abs(distance - HUE_RADIUS) <= HUE_WIDTH / 2;
        const onSquare = [x, y].every((point) => point >= SV_START && point <= SV_START + SV_SIZE);
        if (!onHue && !onSquare) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        dragRef.current = { pointerId: event.pointerId, mode: onHue ? 'hue' : 'sv', pick: { hsv: [hue, saturation, value], hex } };
        updatePick(x, y);
      }}
      onPointerMove={(event) => {
        if (dragRef.current?.pointerId !== event.pointerId) return;
        const { x, y } = wheelPoint(event);
        updatePick(x, y);
      }}
      onPointerUp={(event) => {
        if (dragRef.current?.pointerId !== event.pointerId) return;
        const { x, y } = wheelPoint(event);
        updatePick(x, y);
        recordUsedColor(dragRef.current.pick.hex);
        clearDrag(event);
      }}
      onPointerCancel={clearDrag}
      onLostPointerCapture={clearDrag}
    />
  );
}

const readViewport = () => ({ width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio || 1 });
const focusStyle = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white';
const quickButtonStyle = `grid h-7 place-items-center rounded-full text-neutral-200 hover:bg-neutral-700 aria-pressed:bg-indigo-700 ${focusStyle}`;

function PopupSlider({ label, title, value, min, max, step, display, testId, trackColor, onChange }: {
  label: string; title?: string; value: number; min: number; max: number; step: number; display: string; testId: string; trackColor?: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="flex w-[164px] items-center gap-1.5 text-[10px] text-neutral-300" title={title ?? label}>
      <span className="w-12 shrink-0 truncate">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} data-testid={testId} aria-label={label}
        data-opacity-track={trackColor} style={trackColor ? { ['--op-color' as string]: trackColor } : undefined}
        className={trackColor ? 'atelier-opacity-range min-w-0 flex-1' : 'h-1 min-w-0 flex-1 accent-indigo-400'} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="w-8 shrink-0 text-right tabular-nums text-neutral-400">{display}</span>
    </label>
  );
}

function PopupBrushPage({ brush, onBrushChange, onApplied }: {
  brush?: DesktopPopupPaletteProps['brush'];
  onBrushChange?: DesktopPopupPaletteProps['onBrushChange'];
  onApplied: () => void;
}) {
  const { t } = useI18n();
  const { studio } = t;
  if (!brush || !onBrushChange) return null;
  return (
    <div className="flex flex-col items-center gap-1.5" data-testid="popup-brush-page">
      <div className="flex flex-col gap-1 rounded-xl border border-neutral-700/80 bg-neutral-900/70 px-2 py-1.5">
        <PopupSlider label={studio.popupBrushSize} value={sizeToSliderPos(brush.size)} min={0} max={1} step={0.001}
          display={`${Math.round(brush.size)}`} testId="popup-brush-size" onChange={(v) => onBrushChange({ size: sliderPosToSize(v) })} />
        <PopupSlider label={studio.popupBrushOpacity} value={Math.round(brush.opacity * 100)} min={1} max={100} step={1}
          display={`${Math.round(brush.opacity * 100)}%`} testId="popup-brush-opacity" trackColor={brush.color} onChange={(v) => onBrushChange({ opacity: v / 100 })} />
        <PopupSlider label={studio.popupBrushFlow} value={Math.round(brush.flow * 100)} min={1} max={100} step={1}
          display={`${Math.round(brush.flow * 100)}%`} testId="popup-brush-flow" onChange={(v) => onBrushChange({ flow: v / 100 })} />
        <PopupSlider label={studio.popupBrushAngle} title={studio.popupBrushAngleHint} value={Math.round(brush.tipAngle)} min={-90} max={90} step={1}
          display={`${Math.round(brush.tipAngle)}°`} testId="popup-brush-angle" onChange={(v) => onBrushChange({ tipAngle: v })} />
      </div>
      <WorkflowButtons compact onApplied={onApplied} />
    </div>
  );
}

function PopupLayersPage({ layers, activeLayerId, onSelectLayer, onToggleLayerVisible, onLayerOpacity }: {
  layers: LayerModel[];
  activeLayerId: string | null;
  onSelectLayer?: (id: string) => void;
  onToggleLayerVisible?: (layer: LayerModel) => void;
  onLayerOpacity?: (id: string, opacity: number) => void;
}) {
  const { t } = useI18n();
  const { studio } = t;
  const rows = popupLayerRows(layers);
  const active = layers.find((l) => l.id === activeLayerId) ?? null;
  return (
    <div className="flex flex-col items-center gap-1.5" data-testid="popup-layers-page">
      <div className="flex h-[118px] w-[168px] flex-col overflow-y-auto rounded-xl border border-neutral-700/80 bg-neutral-900/70 py-0.5" role="listbox" aria-label={studio.popupPageLayers}>
        {rows.length === 0 && <span className="px-2 py-1 text-[10px] text-neutral-500">{studio.popupLayersEmpty}</span>}
        {rows.map(({ layer, depth }) => (
          <div key={layer.id} role="option" aria-selected={layer.id === activeLayerId} data-testid="popup-layer-row" data-layer-id={layer.id}
            className={`flex shrink-0 items-center gap-1 px-1 text-[10px] ${layer.id === activeLayerId ? 'bg-indigo-800 text-white' : 'text-neutral-300 hover:bg-neutral-700'}`}
            style={{ paddingLeft: 4 + depth * 8 }}>
            <button type="button" aria-label={studio.popupLayerShow} title={studio.popupLayerShow} data-testid="popup-layer-eye"
              className={`grid h-5 w-5 shrink-0 place-items-center rounded ${focusStyle}`} onClick={() => onToggleLayerVisible?.(layer)}>
              {layer.isVisible ? <Eye className="h-3 w-3" aria-hidden /> : <EyeOff className="h-3 w-3 text-neutral-500" aria-hidden />}
            </button>
            <button type="button" className={`flex min-w-0 flex-1 items-center gap-1 py-0.5 text-left ${focusStyle}`} onClick={() => onSelectLayer?.(layer.id)}>
              {layer.layerType === 'group' && <Folder className="h-3 w-3 shrink-0" aria-hidden />}
              <span className={`truncate ${layer.isVisible ? '' : 'text-neutral-500'}`}>{layer.name}</span>
            </button>
          </div>
        ))}
      </div>
      {active && onLayerOpacity && (
        <div className="rounded-xl border border-neutral-700/80 bg-neutral-900/70 px-2 py-1">
          <PopupSlider label={studio.popupBrushOpacity} title={studio.popupLayerOpacity} value={Math.round(active.opacity * 100)} min={0} max={100} step={1}
            display={`${Math.round(active.opacity * 100)}%`} testId="popup-layer-opacity" onChange={(v) => onLayerOpacity(active.id, v / 100)} />
        </div>
      )}
    </div>
  );
}

function PopupActionsPage({
  isEraser,
  quickActions,
  onSelectEyedropper,
  onToggleEraser,
  onClose,
}: {
  isEraser: boolean;
  quickActions?: PopupWheelQuickActions;
  onSelectEyedropper: () => void;
  onToggleEraser: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const pw = t.popupWheel;
  const items: Array<{ id: PopupWheelActionId; disabled?: boolean; active?: boolean; run?: () => void }> = [
    { id: 'undo', disabled: quickActions?.canUndo === false, run: quickActions?.onUndo },
    { id: 'redo', disabled: quickActions?.canRedo === false, run: quickActions?.onRedo },
    { id: 'eyedropper', run: onSelectEyedropper },
    { id: 'eraserToggle', active: isEraser, run: onToggleEraser },
    { id: 'flipX', run: quickActions?.onFlipCanvas },
    { id: 'ruler', run: quickActions?.onToggleRuler },
    { id: 'reference', run: quickActions?.onToggleReference },
    { id: 'clearSelection', run: quickActions?.onClearSelection },
  ];
  return (
    <div className="grid w-[166px] grid-cols-4 gap-1 rounded-xl border border-neutral-700/80 bg-neutral-900/70 p-1.5" data-testid="popup-actions-page">
      {items.map((item) => {
        const Icon = WHEEL_ACTION_ICONS[item.id];
        return (
          <button
            key={item.id}
            type="button"
            disabled={item.disabled || !item.run}
            data-testid={`popup-quick-action-${item.id}`}
            title={pw.actions[item.id]}
            aria-label={pw.actions[item.id]}
            onClick={() => {
              item.run?.();
              onClose();
            }}
            className={`flex flex-col items-center justify-center gap-0.5 rounded-lg py-1.5 text-[9px] transition disabled:opacity-35 ${
              item.active ? 'bg-indigo-700 text-white' : 'text-neutral-200 hover:bg-neutral-700'
            }`}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden />
            <span className="max-w-[36px] truncate leading-none">{pw.actions[item.id]}</span>
          </button>
        );
      })}
    </div>
  );
}

function OpenDesktopPopupPalette({
  position, onClose, currentColor, secondaryColor, isEraser, activeSubToolId, selectedBrushId,
  onSelectColor, onSelectPreset, onSelectSubTool, onSelectEyedropper, onToggleEraser, onSwapColors, closing,
  brush, onBrushChange, layers, activeLayerId, onSelectLayer, onToggleLayerVisible, onLayerOpacity,
  quickActions, triggerSource = 'desktop',
}: OpenPaletteProps) {
  const [page, setPageState] = useState<PopupPalettePage>(lastPage);
  const [editingSlots, setEditingSlots] = useState(false);
  const [editingIndex, setEditingIndex] = useState(0);
  const setPage = (next: PopupPalettePage) => {
    lastPage = next;
    setPageState(next);
  };
  const { t } = useI18n();
  const { studio, popupWheel: pw } = t;
  const closeHintId = useId();
  const paletteRef = useRef<HTMLDivElement>(null);
  const openedAtRef = useRef(0);
  const previousFocusRef = useRef<Element | null>(null);
  const [viewport, setViewport] = useState(readViewport);
  const [hoveredLabelKey, setHoveredLabelKey] = useState('');
  const [focusedLabelKey, setFocusedLabelKey] = useState('');
  const { history } = useColorHistoryState();
  const { brushes } = useSyncExternalStore(subscribeBrushLibrary, getBrushLibrary);
  const wheelConfig = usePopupWheelConfig();
  const colors = history.slice(0, 10);

  const brushById = useMemo(() => new Map(brushes.map((b) => [b.id, b])), [brushes]);
  const brushIds = useMemo(() => brushes.map((b) => b.id), [brushes]);
  const rawSlots = useMemo(() => resolvePopupWheelSlots(wheelConfig, brushIds), [wheelConfig, brushIds]);

  type ResolvedWheelSlot =
    | { kind: 'brush'; slotIndex: number; preset: AtelierBrushPreset; key: string; label: string; badge: string }
    | { kind: 'tool'; slotIndex: number; subTool: SubToolDef; key: string; label: string; badge: string }
    | { kind: 'action'; slotIndex: number; actionId: PopupWheelActionId; key: string; label: string; badge: string };

  const slots = useMemo<ResolvedWheelSlot[]>(() => {
    const out: ResolvedWheelSlot[] = [];
    rawSlots.forEach((slot, idx) => {
      if (slot.kind === 'brush') {
        const preset = brushById.get(slot.presetId);
        if (!preset) return;
        const fullLabel = brushDisplayName(preset, t);
        out.push({
          kind: 'brush',
          slotIndex: idx,
          preset,
          key: `slot-${idx}-brush-${preset.id}`,
          label: fullLabel,
          badge: shortBrushBadgeLabel(fullLabel),
        });
        return;
      }
      if (slot.kind === 'subtool') {
        const subTool = findSubTool(slot.subToolId) ?? findSubToolForTool(slot.subToolId as ToolType);
        if (!subTool) return;
        const fullLabel = getLocalizedSubTool(subTool.id, t).label;
        out.push({
          kind: 'tool',
          slotIndex: idx,
          subTool,
          key: `slot-${idx}-tool-${subTool.id}`,
          label: fullLabel,
          badge: shortBrushBadgeLabel(fullLabel),
        });
        return;
      }
      const fullLabel = pw.actions[slot.actionId];
      out.push({
        kind: 'action',
        slotIndex: idx,
        actionId: slot.actionId,
        key: `slot-${idx}-action-${slot.actionId}`,
        label: fullLabel,
        badge: shortBrushBadgeLabel(fullLabel),
      });
    });
    return out;
  }, [rawSlots, brushById, t, pw.actions]);

  const activeLabelKey = hoveredLabelKey || focusedLabelKey;
  const activeLabel = slots.find((slot) => slot.key === activeLabelKey)?.label
    ?? colors.find((color) => `color-${color}` === activeLabelKey);
  const editingOnMobile = editingSlots && viewport.width < 680;
  const geom = computeWheelGeometry(slots.length, viewport.width, viewport.height, editingOnMobile);
  const { paletteRadius, innerDiscRadius, middleRingRadius, swatchRadius, slotRadius, slotSize, scale } = geom;
  const effectiveRadius = paletteRadius * scale;
  const targetAnchor = editingOnMobile ? { x: viewport.width / 2, y: Math.max(effectiveRadius + PALETTE_MARGIN, viewport.height * 0.27) } : position;
  const pos = computePopupPalettePosition(targetAnchor.x, targetAnchor.y, effectiveRadius, viewport.width, viewport.height, PALETTE_MARGIN);
  const size = paletteRadius * 2;
  const colorPositions = computeRadialSlotPositions(paletteRadius, paletteRadius, swatchRadius, colors.length, -90);
  const slotPositions = computeRadialSlotPositions(paletteRadius, paletteRadius, slotRadius, slots.length, -90);
  const showTipAbove = pos.cy + effectiveRadius + 38 > viewport.height;

  useLayoutEffect(() => {
    openedAtRef.current = performance.now();
    const panel = paletteRef.current;
    previousFocusRef.current = document.activeElement;
    panel?.focus({ preventScroll: true });
    let dprQuery: MediaQueryList;
    const updateViewport = () => {
      const next = readViewport();
      setViewport(next);
      dprQuery?.removeEventListener('change', updateViewport);
      dprQuery = window.matchMedia(`(resolution: ${next.dpr}dppx)`);
      dprQuery.addEventListener('change', updateViewport);
    };
    updateViewport();
    window.addEventListener('resize', updateViewport);
    return () => {
      window.removeEventListener('resize', updateViewport);
      dprQuery.removeEventListener('change', updateViewport);
      restoreFocus();
    };
  }, []);

  // Hand focus back as soon as the close animation starts, not when it ends.
  function restoreFocus() {
    const previousFocus = previousFocusRef.current;
    previousFocusRef.current = null;
    const panel = paletteRef.current;
    if (previousFocus instanceof HTMLElement && (panel?.contains(document.activeElement) || document.activeElement === document.body)) {
      previousFocus.focus({ preventScroll: true });
    }
  }
  useLayoutEffect(() => {
    if (closing) restoreFocus();
  }, [closing]);

  const chooseColor = (swatch: string) => {
    const color = pickedColor(swatch, currentColor);
    onSelectColor(color);
    recordUsedColor(color);
    onClose();
  };
  const runWheelAction = (actionId: PopupWheelActionId) => {
    switch (actionId) {
      case 'undo': quickActions?.onUndo?.(); break;
      case 'redo': quickActions?.onRedo?.(); break;
      case 'flipX': quickActions?.onFlipCanvas?.(); break;
      case 'ruler': quickActions?.onToggleRuler?.(); break;
      case 'reference': quickActions?.onToggleReference?.(); break;
      case 'reference3d': quickActions?.onToggle3D?.(); break;
      case 'clearSelection': quickActions?.onClearSelection?.(); break;
      case 'clearLayer': quickActions?.onClearLayer?.(); break;
      case 'eyedropper': onSelectEyedropper(); break;
      case 'eraserToggle': onToggleEraser(); break;
      case 'fitView': quickActions?.onFitView?.(); break;
      case 'toggleMinimal': quickActions?.onToggleMinimal?.(); break;
      case 'mixPad': quickActions?.onOpenMixPad?.(); break;
    }
  };

  const chooseSlot = (slot: typeof slots[number]) => {
    if (editingSlots) {
      setEditingIndex(slot.slotIndex);
      return;
    }
    if (slot.kind === 'brush') onSelectPreset(slot.preset);
    else if (slot.kind === 'tool') onSelectSubTool(slot.subTool.id);
    else runWheelAction(slot.actionId);
    onClose();
  };

  useLayoutEffect(() => {
    if (closing) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    };
    const onPointerUp = (event: PointerEvent) => {
      if (editingSlots) return;
      if (event.button !== 2 || performance.now() - openedAtRef.current < HOLD_MS) return;
      const dx = (event.clientX - pos.cx) / scale;
      const dy = (event.clientY - pos.cy) / scale;
      const colorIndex = hitTestPopupRing(dx, dy, swatchRadius - 16, swatchRadius + 16, colors.length);
      const slotIndex = hitTestPopupRing(dx, dy, slotRadius - slotSize / 2, paletteRadius, slots.length);
      if (colorIndex === null && slotIndex === null) return;
      // Keep intercepting the native context menu through the release event.
      window.requestAnimationFrame(() => {
        if (!paletteRef.current || paletteRef.current.dataset.state === 'closing') return;
        if (colorIndex !== null) chooseColor(colors[colorIndex]);
        else if (slotIndex !== null) chooseSlot(slots[slotIndex]);
      });
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerup', onPointerUp);
    };
  });

  const labelEvents = (key: string) => ({
    onPointerEnter: () => setHoveredLabelKey(key),
    onPointerLeave: () => setHoveredLabelKey(''),
    onFocus: () => setFocusedLabelKey(key),
    onBlur: () => setFocusedLabelKey(''),
  });

  return createPortal(
    <>
      {!closing && (
        <div
          className="fixed inset-0 z-[92] touch-none"
          aria-hidden
          onPointerDown={(event) => {
            if (triggerSource === 'touch') {
              event.currentTarget.dataset.armed = '1';
              return;
            }
            if (event.button === 0) onClose();
          }}
          onPointerCancel={(event) => { delete event.currentTarget.dataset.armed; }}
          onClick={(event) => {
            if (triggerSource !== 'touch') return;
            if (event.currentTarget.dataset.armed !== '1') return;
            delete event.currentTarget.dataset.armed;
            onClose();
          }}
          onContextMenu={(event) => event.preventDefault()}
        />
      )}
      <div
        ref={paletteRef}
        data-testid="desktop-popup-palette"
        data-cx={Math.round(pos.cx)}
        data-cy={Math.round(pos.cy)}
        data-radius={paletteRadius}
        data-slot-size={slotSize}
        data-state={closing ? 'closing' : 'open'}
        role="dialog"
        aria-label={studio.popupPaletteTitle}
        aria-describedby={closeHintId}
        tabIndex={-1}
        aria-hidden={closing || undefined}
        className={`atelier-popover atelier-popup-palette fixed z-[92] touch-none select-none !rounded-full border text-neutral-100 shadow-2xl outline-none ${closing ? 'is-closing pointer-events-none' : ''}`}
        style={{
          left: pos.cx - paletteRadius,
          top: pos.cy - paletteRadius,
          width: size,
          height: size,
          transformOrigin: 'center center',
          transform: `scale(${scale})`,
        }}
        onContextMenu={(event) => event.preventDefault()}
        onPointerDown={(event) => {
          if (event.button === 2) openedAtRef.current = performance.now();
        }}
      >
        <span id={closeHintId} className="sr-only">{studio.popupCloseHint}</span>
        <div aria-hidden className="atelier-popup-ring pointer-events-none absolute rounded-full border border-neutral-700/70 bg-neutral-800/45"
          style={{ inset: paletteRadius - middleRingRadius }} />
        <div aria-hidden className="atelier-popup-ring pointer-events-none absolute rounded-full border border-neutral-700/80 bg-neutral-900/75"
          style={{ inset: paletteRadius - innerDiscRadius }} />
        <div className="atelier-popup-center absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1.5">
          <div className="flex items-center gap-0.5 rounded-full border border-neutral-600/80 bg-neutral-800/80 px-0.5" role="tablist" aria-label={studio.popupPaletteTitle}>
            {([
              ['color', Palette, studio.popupPageColor],
              ['brush', SlidersHorizontal, studio.popupPageBrush],
              ['layers', Layers, studio.popupPageLayers],
              ['actions', Zap, pw.pageActions],
            ] as const).map(([id, Icon, label]) => (
              <button key={id} type="button" role="tab" aria-selected={page === id} aria-label={label} title={label}
                data-testid={`popup-page-${id}`}
                className={`grid h-5 w-6 place-items-center rounded-full ${page === id ? 'bg-indigo-700 text-white' : 'text-neutral-300 hover:bg-neutral-700'} ${focusStyle}`}
                onClick={() => setPage(id)}>
                <Icon className="h-3 w-3" aria-hidden />
              </button>
            ))}
            <button
              type="button"
              data-testid="popup-edit-slots-btn"
              aria-pressed={editingSlots}
              aria-label={editingSlots ? pw.doneEditing : pw.editSlots}
              title={editingSlots ? pw.doneEditing : pw.editSlots}
              onClick={() => setEditingSlots((v) => !v)}
              className={`grid h-5 w-6 place-items-center rounded-full ${editingSlots ? 'bg-amber-500/80 text-neutral-950' : 'text-neutral-300 hover:bg-neutral-700'} ${focusStyle}`}
            >
              <Settings2 className="h-3 w-3" aria-hidden />
            </button>
          </div>
          {page === 'brush' ? (
            <PopupBrushPage brush={brush} onBrushChange={onBrushChange} onApplied={onClose} />
          ) : page === 'layers' ? (
            <PopupLayersPage layers={layers ?? []} activeLayerId={activeLayerId ?? null}
              onSelectLayer={onSelectLayer} onToggleLayerVisible={onToggleLayerVisible} onLayerOpacity={onLayerOpacity} />
          ) : page === 'actions' ? (
            <PopupActionsPage
              isEraser={isEraser}
              quickActions={quickActions}
              onSelectEyedropper={onSelectEyedropper}
              onToggleEraser={onToggleEraser}
              onClose={onClose}
            />
          ) : (<>
          <PopupColorWheel color={currentColor} label={studio.tabWheel} dpr={viewport.dpr} onSelect={onSelectColor} />
          <div className="flex items-center gap-1 rounded-full border border-neutral-600/80 bg-neutral-800/80 px-1">
            <button type="button" className={`${quickButtonStyle} w-14`} data-testid="popup-swap-colors"
              aria-label={studio.popupSwapColors} title={studio.popupSwapColors} onClick={onSwapColors}>
              <span className="flex items-center gap-1" aria-hidden>
                <span className="h-3.5 w-3.5 rounded-sm border border-white/40" style={{ backgroundColor: currentColor }} />
                <ArrowLeftRight className="h-3 w-3" />
                <span className="h-3.5 w-3.5 rounded-sm border border-white/40" style={{ backgroundColor: secondaryColor }} />
              </span>
            </button>
            <button type="button" className={`${quickButtonStyle} w-7`} data-testid="popup-eyedropper"
              aria-label={t.tools.eyedropper} title={t.tools.eyedropper} onClick={() => { onSelectEyedropper(); onClose(); }}>
              <Pipette className="h-3.5 w-3.5" aria-hidden />
            </button>
            <button type="button" className={`${quickButtonStyle} w-7`} data-testid="popup-eraser"
              aria-label={t.tools.eraser} title={t.tools.eraser} aria-pressed={isEraser} onClick={() => { onToggleEraser(); onClose(); }}>
              <Eraser className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>
          </>)}
        </div>
        <div role="group" aria-label={studio.popupRecentColors}>
          {colors.map((color, index) => (
            <button key={color} type="button" data-testid="popup-color-swatch" data-color={color}
              aria-label={color} aria-pressed={currentColor.toUpperCase() === color.toUpperCase()}
              className={`atelier-popup-item absolute h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-neutral-200/60 hover:ring-2 hover:ring-indigo-300 aria-pressed:ring-2 aria-pressed:ring-indigo-400 ${focusStyle}`}
              style={{ left: colorPositions[index].x, top: colorPositions[index].y, backgroundColor: color }}
              onClick={() => chooseColor(color)} {...labelEvents(`color-${color}`)}
            />
          ))}
        </div>
        <div role="group" aria-label={`${studio.popupQuickBrushes} / ${studio.popupQuickTools}`}>
          {slots.map((slot, index) => {
            const isBrush = slot.kind === 'brush';
            const isTool = slot.kind === 'tool';
            const isEditingTarget = editingSlots && editingIndex === slot.slotIndex;
            const id = isBrush ? slot.preset.id : isTool ? slot.subTool.id : slot.actionId;
            const ToolOrActionIcon = isTool ? slot.subTool.icon : !isBrush ? WHEEL_ACTION_ICONS[slot.actionId] : null;
            const pressed = isBrush
              ? selectedBrushId === id && !isEraser
              : isTool
                ? activeSubToolId === id
                : slot.actionId === 'eraserToggle' && isEraser;
            return (
              <button
                key={slot.key}
                type="button"
                aria-label={slot.label}
                title={slot.label}
                data-testid={isBrush ? 'popup-brush-slot' : isTool ? 'popup-subtool-slot' : 'popup-action-slot'}
                data-slot-index={slot.slotIndex}
                data-preset-id={isBrush ? id : undefined}
                data-subtool-id={isTool ? id : undefined}
                data-action-id={!isBrush && !isTool ? id : undefined}
                aria-pressed={pressed}
                className={`atelier-popup-item absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center gap-0.5 rounded-full border px-0.5 hover:border-indigo-300 hover:bg-neutral-700/85 aria-pressed:border-indigo-400 aria-pressed:bg-indigo-600/35 aria-pressed:text-indigo-100 ${
                  isEditingTarget
                    ? 'border-amber-400 bg-amber-500/25 ring-2 ring-amber-400/80'
                    : isBrush
                      ? 'border-neutral-600/90 bg-neutral-800/85'
                      : 'border-neutral-700/90 bg-neutral-900/80'
                } ${focusStyle}`}
                style={{ left: slotPositions[index].x, top: slotPositions[index].y, width: slotSize, height: slotSize }}
                onClick={() => chooseSlot(slot)}
                {...labelEvents(slot.key)}
              >
                {isBrush ? (
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                    <BrushSlotVisual preset={slot.preset} size={20} />
                  </span>
                ) : ToolOrActionIcon ? (
                  <span aria-hidden className="flex h-4 w-4 shrink-0 items-center justify-center"><ToolOrActionIcon className="h-4 w-4" /></span>
                ) : null}
                <span
                  data-testid="popup-slot-badge"
                  aria-hidden
                  className="max-w-[92%] truncate text-[8.5px] font-semibold leading-none tracking-tight text-neutral-100"
                >
                  {slot.badge}
                </span>
              </button>
            );
          })}
        </div>
        {(activeLabel || editingSlots) && (
          <span
            data-testid="popup-wheel-hint"
            aria-hidden
            className="atelier-popover pointer-events-none absolute left-1/2 z-20 max-w-[260px] -translate-x-1/2 truncate rounded-full border px-3 py-1 text-center text-[10.5px] font-medium leading-tight text-neutral-100 shadow-lg"
            style={showTipAbove ? { top: -34 } : { top: size + 10 }}
          >
            {activeLabel || pw.slotHint}
          </span>
        )}
      </div>
      {!closing && editingSlots && (
        <PopupWheelSlotEditor
          slots={rawSlots}
          selectedIndex={editingIndex}
          onSelectIndex={setEditingIndex}
          brushes={brushes}
          activeGroupId={wheelConfig?.activeGroupId ?? 'balanced'}
          onClose={() => setEditingSlots(false)}
        />
      )}
    </>,
    document.body,
  );
}

type PalettePhase = 'open' | 'closing' | 'closed';

/** Keeps the palette mounted for its close animation after isOpen turns false. */
export function DesktopPopupPalette(props: DesktopPopupPaletteProps) {
  const [seenOpen, setSeenOpen] = useState(props.isOpen);
  const [phase, setPhase] = useState<PalettePhase>(props.isOpen ? 'open' : 'closed');
  const [openKey, setOpenKey] = useState(0);
  if (props.isOpen !== seenOpen) {
    setSeenOpen(props.isOpen);
    if (props.isOpen) {
      setPhase('open');
      setOpenKey((key) => key + 1);
    } else if (phase === 'open') {
      setPhase('closing');
    }
  }

  useEffect(() => {
    if (phase !== 'closing') return undefined;
    const timer = window.setTimeout(() => setPhase('closed'), CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  if (phase === 'closed') return null;
  return <OpenDesktopPopupPalette key={openKey} {...props} closing={phase === 'closing'} />;
}
