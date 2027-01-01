import { objectSelectStore, useObjectSelectSettings } from './tools/objectSelectLogic';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import {
  buildVectorBrushSnapshot,
  checkVectorBrushCompatibility,
  stabilizerLevelToPercent,
  stabilizerPercentToLevel,
  ToolType,
  VECTOR_TAPER_PRESETS,
  VectorEraserMode,
  VectorWidthMode,
  type VectorStrokeBrushMeta,
  type VectorTaperPreset,
} from '@atelier/shared';
import { getBrushLibrary, subscribeBrushLibrary } from '../../services/brushLibrary';
import type { Translations } from '../../locales';
import {
  AlignLeft,
  ArrowLeftRight,
  Box,
  ClipboardPaste,
  Copy,
  Crop,
  Eraser,
  Eye,
  EyeOff,
  FlipHorizontal2,
  Magnet,
  Minus,
  Move,
  Plus,
  Redo2,
  Scissors,
  SquareDashed,
  SlidersHorizontal,
  Undo2,
  X,
} from 'lucide-react';
import { BrushProperties } from '../../engine/BrushRenderer';
import { getLocalizedBlendModeGroups } from '../LayerPanel';
import { canBlendStroke, strokeBlendMode } from '../../engine/strokeBlendOptions';
import {
  getBrushExperienceState,
  subscribeBrushExperience,
  toggleBrushEraseMode,
} from '../../engine/brushExperiencePrefs';
import { AntiAliasSelector } from '../AntiAliasSelector';
import { FontPicker } from '../FontPicker';
import { LiquifyMode } from '../../engine/LiquifyEngine';
import { SmudgeMode } from '../../engine/BlurSmudgeEngine';
import { OutlineSettings } from '../../engine/colorOutline';
import { GAP_CLOSING_MAX_PX } from '../../engine/gapClosingFill';
import {
  buildGradientCss,
  reverseGradientStops,
  type GradientBlendMode,
  type GradientEdgeMode,
  type GradientShape,
  type GradientToolConfig,
} from '../../engine/gradientTool';
import { GradientToolEditor } from './GradientToolEditor';
import { findSubTool, findTool, getLocalizedSubTool, getLocalizedTool, type SubToolId } from './toolCatalog';
import { useShortcutLabel } from './ToolRail';
import { ColorWheelStudio } from '../ColorWheelStudio';
import { CommandBar } from './QuickActions';
import {
  setLassoStabilizer,
  setLassoStabilizerConfig,
  useLassoStabilizer,
  useLassoStabilizerConfig,
} from '../../services/lassoStabilizer';
import { CORNER_RADIUS_SHAPES, POLYGON_SIDES_MAX, POLYGON_SIDES_MIN, type ShapeSubtype } from './tools/useShapeTools';
import { useWheelStep } from '../../hooks/useWheelStep';
import { resolvePluginText } from '../../plugins/pluginApi';
import { getPluginLabels } from '../../plugins/pluginLabels';
import { isPluginToolOptionVisible, type RegisteredPluginTool } from '../../plugins/pluginTools';
import { getPluginToolIcon } from './pluginToolIcons';
import { getUiScale } from '../../theme/uiScale';
import { useI18n } from '../../context/I18nContext';
import { useRulerState, useScene3D, useSurfacePaintActive } from '../reference3d/scene3dHooks';
import { scene3dStore } from '../../engine/reference3d/scene3dStore';
import { dockActions } from './dockStore';
import { toolStripRows } from './toolStripRows';
import { RulerManager } from '../../engine/RulerManager';
import { AtelierSwitch } from '../AtelierSwitch';
import { VECTOR_CONNECT_TOLERANCE, type VectorCleanupSettings, type VectorPointDensity } from '../../engine/vectorEditing';

const TransparentEraseToggleChip: React.FC = () => {
  const { t } = useI18n();
  const exp = useSyncExternalStore(subscribeBrushExperience, getBrushExperienceState, getBrushExperienceState);
  return (
    <button
      type="button"
      data-testid="tool-transparent-erase-toggle"
      aria-pressed={exp.brushEraseMode}
      title={t.brushM5.transparentEraseHint}
      onClick={() => toggleBrushEraseMode()}
      className={`flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
        exp.brushEraseMode
          ? 'border-rose-400/80 bg-rose-600/30 text-rose-100 shadow-sm'
          : 'border-neutral-700 bg-neutral-900/80 text-neutral-300 hover:bg-neutral-800 hover:text-white'
      }`}
    >
      <Eraser className="h-3 w-3" />
      <span>{t.brushM5.transparentErase}</span>
    </button>
  );
};
import { useAnchoredPopover } from '../../utils/popoverPosition';
import { useEffectiveWidth } from '../../hooks/useEffectiveWidth';
import { noteRender } from './renderProbe';
import { GrayLockToggle } from '../color/GrayLockControls';
import { EYEDROPPER_RADIUS_MAX, updateValuePickerSettings, useValuePickerSettings } from '../valuePicker/valuePickerSettings';

export type SelectionMode = 'replace' | 'add' | 'subtract' | 'intersect';
export type BezierMode = 'pen' | 'curve';

/* ---------- small controls ---------- */

const Sep = () => <div aria-hidden className="mx-1 h-6 w-px shrink-0 bg-neutral-700/70" />;

/**
 * The outline colour: a swatch that opens the same colour wheel as the colour panel (with the
 * eyedropper). Fixed-position so the scrolling options bar does not clip it.
 */
export const ColorPopoverButton: React.FC<{
  color: string;
  onChange: (hex: string) => void;
  onPick?: () => void;
  label?: string;
  title?: string;
  mixed?: boolean;
  'data-testid'?: string;
}> = ({ color, onChange, onPick, label = '描邊顏色', title, mixed, 'data-testid': testId }) => {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const pos = useAnchoredPopover(open, btnRef, popRef, { align: 'left', gap: 6, margin: 8, fallbackWidth: Math.round(240 * getUiScale()) });
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!btnRef.current?.contains(target) && !popRef.current?.contains(target)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <>
      <button ref={btnRef} type="button" data-outline-color data-testid={testId} aria-label={label} aria-expanded={open} title={title ?? `${label}（色輪與滴管）`}
        onClick={() => setOpen((v) => !v)}
        className="h-7 w-8 shrink-0 rounded border-2 border-neutral-600"
        style={{ backgroundColor: color, backgroundImage: mixed ? 'repeating-linear-gradient(135deg, transparent 0 4px, #737373 4px 8px)' : undefined }} />
      {open && typeof document !== 'undefined' && createPortal(
        <div data-popover-portal="true" ref={pos.setPopoverEl} data-outline-color role="dialog" aria-label={label}
          style={{ left: pos.left, top: pos.top, maxHeight: pos.maxHeight }}
          className="fixed z-[95] w-60 max-w-[calc(100vw-16px)] overflow-y-auto atelier-popover atelier-menu-in p-3">
          <div className="mb-2 text-[11px] font-bold text-neutral-300">{label}</div>
          <ColorWheelStudio isOpen embedded single onClose={() => setOpen(false)}
            brushProps={{ color } as BrushProperties}
            onUpdateBrushProps={(props) => props.color && onChange(props.color)}
            onActivateCanvasEyedropper={onPick ? () => { setOpen(false); onPick(); } : undefined} />
        </div>,
        document.body
      )}
    </>
  );
};

const GRADIENT_BAR_CHECKERBOARD: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(45deg, #52525b 25%, transparent 25%), linear-gradient(-45deg, #52525b 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #52525b 75%), linear-gradient(-45deg, transparent 75%, #52525b 75%)',
  backgroundSize: '8px 8px',
  backgroundPosition: '0 0, 0 4px, 4px -4px, -4px 0',
  backgroundColor: '#27272a',
};

const GradientPopoverButton: React.FC<{
  config: GradientToolConfig;
  fgColor: string;
  bgColor: string;
  onChange: (next: GradientToolConfig) => void;
  label: string;
}> = ({ config, fgColor, bgColor, onChange, label }) => {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const pos = useAnchoredPopover(open, btnRef, popRef, { align: 'left', gap: 6, margin: 8, fallbackWidth: Math.round(288 * getUiScale()) });
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!btnRef.current?.contains(target) && !popRef.current?.contains(target)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);

  const bgCss = buildGradientCss(config.stops, fgColor, bgColor, config.blendMode === 'erase');

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        data-testid="gradient-bar-popover-trigger"
        aria-label={label}
        aria-expanded={open}
        title={label}
        onClick={() => setOpen((v) => !v)}
        className="relative h-7 w-24 shrink-0 overflow-hidden rounded-md border border-neutral-600 hover:border-indigo-400 transition"
        style={GRADIENT_BAR_CHECKERBOARD}
      >
        <span className="absolute inset-0" style={{ background: bgCss }} />
      </button>
      {open && typeof document !== 'undefined' && createPortal(
        <div data-popover-portal="true"
          ref={pos.setPopoverEl}
          role="dialog"
          aria-label={label}
          style={{ left: pos.left, top: pos.top, maxHeight: pos.maxHeight }}
          className="fixed z-[95] w-72 max-w-[calc(100vw-16px)] overflow-y-auto atelier-popover atelier-menu-in p-3"
        >
          <div className="mb-2 text-[11px] font-bold text-neutral-200">{label}</div>
          <GradientToolEditor
            config={config}
            fgColor={fgColor}
            bgColor={bgColor}
            onChange={onChange}
            showPresets
            showToolControls={false}
          />
        </div>,
        document.body,
      )}
    </>
  );
};

export const Segmented = <T extends string>({ value, options, onChange, label }: {
  value: T;
  options: Array<{ id: T; label: string; title?: string; disabled?: boolean }>;
  onChange: (v: T) => void;
  label: string;
}) => (
  <div role="radiogroup" aria-label={label} className="flex shrink-0 rounded-lg border border-neutral-700 bg-neutral-950/60 p-0.5">
    {options.map((o) => (
      <button key={o.id} type="button" role="radio" aria-checked={value === o.id} title={o.title} disabled={o.disabled}
        onClick={() => onChange(o.id)}
        className={`whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${value === o.id ? 'bg-indigo-600 text-white shadow' : 'text-neutral-300 hover:bg-neutral-800 hover:text-white'}`}>
        {o.label}
      </button>
    ))}
  </div>
);

/** Number box that lets the user clear it and type freely; commits on Enter / blur. */
export const NumberBox: React.FC<{
  value: number;
  min: number;
  max: number;
  step?: number;
  bigStep?: number;
  onCommit: (n: number) => void;
  label: string;
  width?: string;
  suffix?: string;
}> = ({ value, min, max, step = 1, bigStep = 10, onCommit, label, width = 'w-12', suffix }) => {
  const [text, setText] = useState(String(value));
  const [editing, setEditing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const valueStep = Math.min(1, step);
  const clampValue = (n: number) => Math.max(min, Math.min(max, Math.round(n / valueStep) * valueStep));
  useEffect(() => {
    if (!editing) setText(String(value));
  }, [value, editing]);
  useWheelStep(inputRef, (steps, e) => {
    const delta = steps * (e.shiftKey ? bigStep : step);
    const clamped = clampValue(value + delta);
    setText(String(clamped));
    if (clamped !== value) onCommit(clamped);
  });
  const commit = () => {
    setEditing(false);
    const n = Number(text);
    if (text.trim() === '' || !Number.isFinite(n)) {
      setText(String(value));
      return;
    }
    const clamped = clampValue(n);
    setText(String(clamped));
    if (clamped !== value) onCommit(clamped);
  };
  return (
    <label className="flex shrink-0 items-center gap-1">
      <span className="sr-only">{label}</span>
      <input
        ref={inputRef}
        type="text"
        inputMode={valueStep < 1 ? 'decimal' : 'numeric'}
        aria-label={label}
        value={text}
        onFocus={(e) => { setEditing(true); e.currentTarget.select(); }}
        onChange={(e) => setText(e.target.value.replace(valueStep < 1 ? /[^0-9.]/g : /[^0-9]/g, ''))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
          if (e.key === 'Escape') { setText(String(value)); setEditing(false); (e.currentTarget as HTMLInputElement).blur(); }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const n = Math.max(min, Math.min(max, value + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? bigStep : step)));
            onCommit(n);
            setText(String(n));
          }
        }}
        className={`atelier-field h-7 ${width} px-1.5 text-center font-mono text-xs tabular-nums`}
      />
      {suffix && <span className="text-[11px] text-neutral-400">{suffix}</span>}
    </label>
  );
};

const StepNumberField: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  bigStep?: number;
  onCommit: (n: number) => void;
  suffix?: string;
  width?: string;
}> = ({ label, value, min, max, step = 1, bigStep = 10, onCommit, suffix, width = 'w-11' }) => {
  const applyDelta = (delta: number) => {
    const next = Math.max(min, Math.min(max, Math.round(value + delta)));
    if (next !== value) onCommit(next);
  };
  // − [n] + : Shift+click (or Shift+wheel / arrows in the box) steps by bigStep
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <span className="whitespace-nowrap text-[11px] text-neutral-400">{label}</span>
      <div className="flex items-center">
        <button type="button" aria-label={`${label} 減少`} title={`−${step}（Shift −${bigStep}）`} disabled={value <= min}
          onClick={(e) => applyDelta(-(e.shiftKey ? bigStep : step))} className="atelier-icon-btn h-7 w-6">
          <Minus className="h-3 w-3" />
        </button>
        <NumberBox label={label} value={value} min={min} max={max} step={step} bigStep={bigStep} onCommit={onCommit} width={width} suffix={suffix} />
        <button type="button" aria-label={`${label} 增加`} title={`+${step}（Shift +${bigStep}）`} disabled={value >= max}
          onClick={(e) => applyDelta(e.shiftKey ? bigStep : step)} className="atelier-icon-btn h-7 w-6">
          <Plus className="h-3 w-3" />
        </button>
      </div>
    </div>
  );
};

/** Points of the picked line: follows the drag at once, one undo step when it is let go */
const VectorPointsField: React.FC<{ label: string; count: number; min: number; max: number; disabled: boolean; onChange: (n: number) => void; onDone: () => void }> = ({ label, count, min, max, disabled, onChange, onDone }) => {
  const [value, setValue] = useState(count);
  useEffect(() => setValue(count), [count]);
  const set = (n: number) => {
    setValue(n);
    onChange(n);
  };
  return (
    <div inert={disabled} className={`flex shrink-0 items-center gap-1.5 transition-opacity ${disabled ? 'opacity-40' : ''}`}>
      <span className="whitespace-nowrap text-[11px] text-neutral-400">{label}</span>
      <input type="range" data-testid="vector-point-count" min={min} max={Math.max(min + 1, max)} step={1} value={value} aria-label={label}
        onChange={(e) => set(Number(e.target.value))} onPointerUp={onDone} onBlur={onDone} className="h-1.5 w-28 cursor-pointer" />
      <NumberBox label={label} value={value} min={min} max={max} onCommit={set} width="w-10" />
    </div>
  );
};

const SliderField: React.FC<{
  label: string;
  value: number; // 0..100
  onChange: (v: number) => void;
  suffix?: string;
  min?: number;
  max?: number;
  step?: number;
  className?: string;
}> = ({ label, value, onChange, suffix = '%', min = 0, max = 100, step = 1, className = 'w-20' }) => {
  const rangeRef = useRef<HTMLInputElement>(null);
  const wheelStepSize = max >= 150 ? 5 : step;
  useWheelStep(rangeRef, (steps, e) => {
    const delta = steps * (e.shiftKey ? 10 : wheelStepSize);
    const next = Math.max(min, Math.min(max, Math.round((value + delta) / step) * step));
    if (next !== value) onChange(next);
  });
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <span className="text-[11px] text-neutral-400">{label}</span>
      <input ref={rangeRef} type="range" min={min} max={max} step={step} value={value} aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))} className={`${className} h-1.5 cursor-pointer`} />
      <NumberBox label={label} value={value} min={min} max={max} step={wheelStepSize} bigStep={10} onCommit={onChange} width="w-10" suffix={suffix} />
    </div>
  );
};

/* ---------- options bar ---------- */

export interface ToolOptionsBarProps {
  objectSelectionCount?: number;
  clearObjectSelection?: () => void;
  currentTool: ToolType;
  /** Layers marked as reference (light bulb) that still exist: the eyedropper's 參考圖層 source */
  markedReferenceCount?: number;
  textVertical: boolean;
  textFontFamily: string;
  onTextVertical: (vertical: boolean) => void;
  onTextFontFamily: (fontFamily: string) => void;
  activeSubToolId?: SubToolId;
  /** The library brush in hand, shown in place of the plain tool name */
  brushName?: string;
  compact: boolean;
  onOpenOptions?: () => void;
  inPanel?: boolean;
  brushProps: BrushProperties;
  onBrushProps: (p: Partial<BrushProperties>) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  // selection
  hasSelection: boolean;
  selectionMode: SelectionMode;
  onSelectionMode: (m: SelectionMode) => void;
  selectionAntialias: boolean;
  onSelectionAntialias: (enabled: boolean) => void;
  selectionFeather: number;
  onSelectionFeather: (px: number) => void;
  polygonPointCount: number;
  onPolygonFinish: () => void;
  onPolygonCancel: () => void;
  onSelectionTransform: () => void;
  onSelectionMask: () => void;
  onSelectionGrow: (px: number) => void;
  onFeatherActiveSelection: (px: number) => void;
  /** 選區進階 (描邊 / 平滑 / 暫存槽) button, shown in the selection actions */
  selectionAdvanced?: React.ReactNode;
  /** 依顏色範圍選取: opens the Color Range selection dialog */
  onColorRange: () => void;
  quickMaskActive: boolean;
  onToggleQuickMask: () => void;
  lassoErase: boolean;
  onLassoErase: (on: boolean) => void;
  pasteToNewLayer: boolean;
  onPasteToNewLayer: (on: boolean) => void;
  onClearSelection: () => void;
  onSelectionInvert: () => void;
  onSelectionCopy: () => void;
  onSelectionCut: () => void;
  onSelectionDelete: () => void;
  /** Something was copied: 貼上 is offered */
  canPaste: boolean;
  onPaste: () => void;
  wandTolerance: number;
  onWandTolerance: (n: number) => void;
  wandContiguous: boolean;
  onWandContiguous: (v: boolean) => void;
  // fill
  bucketTolerance: number;
  onBucketTolerance: (n: number) => void;
  bucketExpand?: number;
  onBucketExpand?: (n: number) => void;
  /** Click fill gap closing, px (0 = off) */
  bucketGap?: number;
  onBucketGap?: (n: number) => void;
  bucketReference: 'current' | 'all' | 'reference' | 'none';
  onBucketReference: (r: 'current' | 'all' | 'reference' | 'none') => void;
  layers?: Array<{ id: string; name: string; layerType?: string }>;
  bucketMode: 'click' | 'lasso';
  onSmartFillMode?: (mode: 'enclose' | 'paint') => void;
  lassoFillErase?: boolean;
  onLassoFillErase?: (erase: boolean) => void;
  gapClosingRadius?: number;
  onGapClosingRadius?: (v: number) => void;
  expandRadius?: number;
  onExpandRadius?: (v: number) => void;
  confirmSoloFullFill?: boolean;
  onConfirmSoloFullFill?: (enabled: boolean) => void;
  /** Reference fills also take thin slivers between converging strokes */
  bucketFillSlivers?: boolean;
  onBucketFillSlivers?: (enabled: boolean) => void;
  outline: OutlineSettings;
  onOutline: (patch: Partial<OutlineSettings>) => void;
  /** Canvas eyedropper for the outline colour (picks once, then returns to the brush) */
  onPickOutlineColor?: () => void;
  gradientConfig: GradientToolConfig;
  onGradientConfig: (config: GradientToolConfig) => void;
  // liquify
  liquifyMode: LiquifyMode;
  onLiquifyMode: (m: LiquifyMode) => void;
  liquifyStrength: number;
  onLiquifyStrength: (s: number) => void;
  liquifyHardness: number;
  onLiquifyHardness: (h: number) => void;
  liquifyRefAreaOnly: boolean;
  onLiquifyRefAreaOnly: (v: boolean) => void;
  smudgeMode: SmudgeMode;
  onSmudgeMode: (m: SmudgeMode) => void;
  // shape
  shapeSubtype: ShapeSubtype;
  shapePolygonSides: number;
  onShapePolygonSides: (n: number) => void;
  shapeFillMode: 'stroke' | 'fill' | 'stroke_and_fill';
  onShapeFillMode: (m: 'stroke' | 'fill' | 'stroke_and_fill') => void;
  shapeLineWidth: number;
  onShapeLineWidth: (n: number) => void;
  shapeCornerRadius: number;
  onShapeCornerRadius: (n: number) => void;
  // vector
  vectorEraserMode: VectorEraserMode;
  onVectorEraserMode: (m: VectorEraserMode) => void;
  vectorIntersectOtherLayers: boolean;
  onVectorIntersectOtherLayers: (on: boolean) => void;
  vectorWidthMode: VectorWidthMode;
  onVectorWidthMode: (m: VectorWidthMode) => void;
  bezierMode: BezierMode;
  onBezierMode: (m: BezierMode) => void;
  bezierPointCount: number;
  onBezierFinish: () => void;
  onBezierCancel: () => void;
  vectorAnchorSelected: boolean;
  onVectorToggleCorner: () => void;
  onVectorDeleteAnchor: () => void;
  /** 線條簡化・自動接線: this painter's settings and the two actions */
  vectorCleanup?: VectorCleanupSettings;
  onVectorCleanupChange?: (patch: Partial<VectorCleanupSettings>) => void;
  /** The tool in hand draws freehand vector lines (the vector pen, or a brush on a vector layer) */
  drawsVectorLine?: boolean;
  /** Set while one line is picked with 節點編輯 */
  vectorPoints?: { strokeId: string; count: number; min: number; max: number } | null;
  onVectorPointCount?: (count: number) => void;
  onVectorPointCountDone?: () => void;
  onVectorAddPoint?: () => void;
  onVectorEvenWidth?: () => void;
  onVectorApplyBrush?: (brush: VectorStrokeBrushMeta | undefined, allInLayer: boolean) => void;
  onVectorApplyTaper?: (preset: VectorTaperPreset, allInLayer: boolean) => void;
  onVectorBooleanOp?: (op: 'union' | 'subtract' | 'intersect' | 'exclude') => void;
  vectorBooleanGroupSelected?: boolean;
  onVectorBooleanExpand?: () => void;
  onVectorBooleanCommit?: () => void;
  vectorSplitHandles?: boolean;
  onVectorSplitHandles?: (on: boolean) => void;
  vectorPickMany?: boolean;
  onVectorPickMany?: (on: boolean) => void;
  onVectorSimplify?: () => void;
  onVectorConnect?: () => void;
  // transform
  onStartTransform: () => void;
  onStartPuppetWarp: () => void;
  isTransformActive: boolean;
  eraserMode: 'hard' | 'soft';
  onEraserMode: (mode: 'hard' | 'soft') => void;
  /** 筆刷詳細設定 dialog (brush / pencil / eraser) */
  onOpenBrushSettings?: () => void;
  /** Active v2.5 custom plugin tool, if any */
  activePluginTool?: RegisteredPluginTool | null;
  pluginToolOptions?: Record<string, string | number | boolean>;
  onPluginToolOptionChange?: (key: string, value: string | number | boolean) => void;
  onExitPluginTool?: () => void;
  /** Touch tablets: the tools, when they sit in this row instead of floating over the canvas */
  toolStrip?: React.ReactNode;
  /** The row above already has undo / redo */
  hideHistory?: boolean;
}

export const ToolOptionsBar: React.FC<ToolOptionsBarProps> = (p) => {
  noteRender('ToolOptionsBar');
  const { t: tr, language } = useI18n();
  const pluginStrings = getPluginLabels(language);
  const t = p.currentTool;
  const subTool = p.activeSubToolId ? findSubTool(p.activeSubToolId) : undefined;
  const activeSubToolId = subTool?.tool === t ? subTool.id : undefined;
  const locTool = activeSubToolId ? getLocalizedSubTool(activeSubToolId, tr) : getLocalizedTool(t, tr);
  const toolTitle = p.brushName || locTool.label;
  const Icon = (activeSubToolId ? subTool : findTool(t))?.icon;
  const shortcut = useShortcutLabel();
  const isClickFill = t === 'bucket' && p.bucketMode === 'click';
  const isLassoFill = t === 'bucket' && p.bucketMode === 'lasso';
  const blendable = t !== 'eraser' && !p.drawsVectorLine && canBlendStroke(p.brushProps);
  const lassoStabilizer = useLassoStabilizer();
  const lassoStabCfg = useLassoStabilizerConfig();
  const eyedropper = useValuePickerSettings();
  const usesLasso = t === 'lasso' || isLassoFill || t === 'smart_fill' || (t === 'eraser' && p.lassoErase);
  const isPaintUnfilled = t === 'paint_unfilled';
  const fillReference = isPaintUnfilled && p.bucketReference === 'none' ? 'current' : p.bucketReference;
  const isSelectTool = ['select_rect', 'select_ellipse', 'lasso', 'select_polygon', 'magic_wand', 'select_brush', 'select_eraser'].includes(t);
  const scene3d = useScene3D();
  const obj = useObjectSelectSettings();
  const surfacePaint3D = useSurfacePaintActive();
  const [show3DVisibilityPill, setShow3DVisibilityPill] = useState(false);
  useEffect(() => {
    if (scene3d.overlay.visible || t === 'object_select') setShow3DVisibilityPill(true);
  }, [scene3d.overlay.visible, t]);
  const rulerState = useRulerState();
  const selBtn = 'flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-neutral-100 hover:bg-indigo-600/40';

  const barRef = useRef<HTMLDivElement>(null);
  const { viewportWidth, uiScale } = useEffectiveWidth(barRef);
  // Every tool stays in view: too narrow for one row, the tools get a second one
  const toolRows = p.toolStrip ? toolStripRows(viewportWidth, uiScale) : undefined;
  const isNarrowMobile = !p.inPanel && viewportWidth < 600;
  const historyButtons = (
    <>
      <button type="button" onClick={p.onUndo} disabled={!p.canUndo} title={`${tr.common.undo} (${shortcut('action_undo')})`} aria-label={tr.common.undo} className="atelier-icon-btn h-8 w-8 shrink-0">
        <Undo2 className="h-4 w-4" />
      </button>
      <button type="button" onClick={p.onRedo} disabled={!p.canRedo} title={`${tr.common.redo} (${shortcut('action_redo')})`} aria-label={tr.common.redo} className="atelier-icon-btn h-8 w-8 shrink-0">
        <Redo2 className="h-4 w-4" />
      </button>
    </>
  );

  if (p.onOpenOptions && (t !== 'text' || p.activePluginTool || p.toolStrip)) {
    // One row, or a phone: the pressed button in the strip already names the tool
    const nameInStrip = p.toolStrip && !p.activePluginTool && (toolRows === 1 || viewportWidth / uiScale < 700);
    const row = (
      <div role="toolbar" aria-label={tr.toolOptions.title} data-workspace-entry="options"
        data-tool-rows={toolRows}
        className={`atelier-chrome flex min-w-0 shrink-0 items-center gap-1 border-b px-2 ${p.toolStrip ? 'touch-top-bar min-h-11' : 'h-10'}`}>
        {historyButtons}
        {p.toolStrip && <><Sep />{p.toolStrip}</>}
        <button type="button" onClick={p.onOpenOptions} aria-haspopup="dialog" aria-label={tr.toolOptions.title}
          className="atelier-icon-btn ml-auto flex h-8 min-w-0 items-center gap-1.5 px-2 text-xs">
          <SlidersHorizontal className="h-4 w-4 shrink-0" />
          <span className={nameInStrip ? 'hidden' : 'truncate'}>{p.activePluginTool
            ? resolvePluginText(p.activePluginTool.tool.label, p.activePluginTool.tool.i18nLabel, language)
            : toolTitle}</span>
        </button>
      </div>
    );
    // Text keeps its options in view, in a row of their own when the tools take this one
    return p.toolStrip && t === 'text' && !p.activePluginTool
      ? <>{row}<ToolOptionsBar {...p} toolStrip={undefined} hideHistory /></>
      : row;
  }

  if (p.activePluginTool) {
    const activeTool = p.activePluginTool;
    const PluginIcon = getPluginToolIcon(activeTool.tool.icon);
    const toolLabel = resolvePluginText(activeTool.tool.label, activeTool.tool.i18nLabel, language);
    const toolHint = activeTool.tool.hint
      ? resolvePluginText(activeTool.tool.hint, activeTool.tool.i18nHint, language)
      : undefined;
    const vals = p.pluginToolOptions ?? {};
    const visibleParams = (activeTool.tool.options ?? []).filter((param) =>
      isPluginToolOptionVisible(param, vals),
    );
    return (
      <div
        ref={barRef}
        role="toolbar"
        aria-label={tr.navbar.tools}
        data-workspace-entry="options"
        data-plugin-tool-options={activeTool.key}
        className={`atelier-chrome flex shrink-0 items-center gap-1.5 border-b px-2 text-xs ${
          isNarrowMobile ? 'h-11 overflow-x-auto no-scrollbar touch-pan-x' : 'min-h-11 flex-wrap py-1 content-center'
        }`}
      >
        {!p.inPanel && <>{historyButtons}<Sep /></>}
        <div className="flex shrink-0 items-center gap-1.5 pr-1" title={toolHint}>
          <span className="flex h-7 w-7 items-center justify-center rounded-md border border-cyan-500/40 bg-cyan-500/15 text-cyan-200">
            <PluginIcon className="h-4 w-4" />
          </span>
          <span className="font-semibold text-cyan-100">{toolLabel}</span>
          <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] text-cyan-300">
            {pluginStrings.customToolTag}
          </span>
        </div>
        {visibleParams.map((param) => {
          const paramLabel = resolvePluginText(param.label, param.i18nLabel, language);
          const cur = vals[param.key] ?? param.initial;
          if (param.kind === 'range') {
            const num = typeof cur === 'number' ? cur : param.initial;
            return (
              <React.Fragment key={param.key}>
                <Sep />
                <SliderField
                  label={paramLabel}
                  value={num}
                  min={param.min}
                  max={param.max}
                  step={param.step ?? 1}
                  suffix={param.unit ?? ''}
                  onChange={(v) => p.onPluginToolOptionChange?.(param.key, v)}
                />
              </React.Fragment>
            );
          }
          if (param.kind === 'select') {
            const str = typeof cur === 'string' ? cur : param.initial;
            return (
              <React.Fragment key={param.key}>
                <Sep />
                <label className="flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-300">
                  <span className="text-neutral-400">{paramLabel}</span>
                  <select
                    value={str}
                    onChange={(e) => p.onPluginToolOptionChange?.(param.key, e.target.value)}
                    className="rounded-md border border-neutral-700 bg-neutral-900 px-1.5 py-0.5 text-[11px] text-neutral-100"
                  >
                    {param.options.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {resolvePluginText(opt.label, opt.i18nLabel, language)}
                      </option>
                    ))}
                  </select>
                </label>
              </React.Fragment>
            );
          }
          if (param.kind === 'toggle') {
            const checked = typeof cur === 'boolean' ? cur : param.initial;
            return (
              <React.Fragment key={param.key}>
                <Sep />
                <label className="flex shrink-0 items-center gap-1 text-[11px] text-neutral-300">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => p.onPluginToolOptionChange?.(param.key, e.target.checked)}
                  />
                  <span>{paramLabel}</span>
                </label>
              </React.Fragment>
            );
          }
          if (param.kind === 'color') {
            const hexVal = typeof cur === 'string' ? cur : param.initial;
            return (
              <React.Fragment key={param.key}>
                <Sep />
                <label className="flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-300">
                  <span className="text-neutral-400">{paramLabel}</span>
                  <input
                    type="color"
                    value={hexVal}
                    onChange={(e) => p.onPluginToolOptionChange?.(param.key, e.target.value)}
                    className="h-6 w-7 cursor-pointer rounded border border-neutral-700 bg-transparent p-0"
                  />
                </label>
              </React.Fragment>
            );
          }
          return null;
        })}
        {p.onExitPluginTool && (
          <>
            <Sep />
            <button
              type="button"
              onClick={p.onExitPluginTool}
              className="flex shrink-0 items-center gap-1 rounded-md border border-neutral-700 px-2 py-1 text-[11px] text-neutral-200 hover:bg-neutral-800"
            >
              <X className="h-3.5 w-3.5" />
              {pluginStrings.toolBackToBrush}
            </button>
          </>
        )}
        <div className={`ml-auto flex items-center border-l border-neutral-800 pl-1 ${isNarrowMobile ? 'shrink-0' : 'max-w-full flex-wrap'}`}>
          <CommandBar wrap={!isNarrowMobile} />
        </div>
      </div>
    );
  }

  return (
    <div ref={barRef} role="toolbar" aria-label={tr.navbar.tools} data-workspace-entry="options"
      className={`atelier-chrome flex shrink-0 items-center gap-1.5 border-b px-2 text-xs ${
        isNarrowMobile ? 'h-11 overflow-x-auto no-scrollbar touch-pan-x' : 'min-h-11 flex-wrap py-1 content-center'
      }`}>
      {!p.inPanel && !p.hideHistory && <>{historyButtons}<Sep /></>}

      {Icon && (
        <div className="flex shrink-0 items-center gap-1.5 pr-1" title={locTool.hint}>
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-indigo-600/20 text-indigo-300"><Icon className="h-4 w-4" /></span>
          <span data-testid="tool-title" className="max-w-40 truncate font-semibold text-neutral-100" title={toolTitle}>{toolTitle}</span>
        </div>
      )}

      {(t === 'brush' || t === 'pencil' || t === 'eraser') && (
        <label className="flex max-w-full flex-wrap items-center gap-1 text-[11px] text-neutral-300">
          {tr.studio.strokeBlend}
          <select data-testid="brush-stroke-blend" disabled={!blendable}
            className="h-7 rounded border border-neutral-700 bg-neutral-900 px-1 disabled:opacity-60"
            value={blendable ? strokeBlendMode(p.brushProps) : 'normal'}
            onChange={e => p.onBrushProps({ strokeBlendMode: e.target.value as BrushProperties['strokeBlendMode'] })}>
            {getLocalizedBlendModeGroups(tr).map(group => (
              <optgroup key={group.category} label={group.category}>
                {group.items.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
              </optgroup>
            ))}
          </select>
          {!blendable && <span className="text-neutral-400">{tr.studio.strokeBlendDisabled}</span>}
        </label>
      )}

      {isLassoFill && (
        <>
          <Sep />
          {p.onLassoFillErase && (
            <Segmented label={tr.toolOptions.lassoFillAction} value={p.lassoFillErase ? 'erase' : 'paint'}
              onChange={(action) => p.onLassoFillErase?.(action === 'erase')}
              options={[
                { id: 'paint', label: tr.toolOptions.lassoFillPaint },
                { id: 'erase', label: tr.toolOptions.lassoFillTransparent },
              ]} />
          )}
          <div data-testid="lasso-fill-aa" className={p.inPanel ? "w-full space-y-1" : "flex shrink-0 items-center gap-1.5"}>
            <span className="text-[11px] text-neutral-400">{tr.studio.antiAlias}</span>
            <AntiAliasSelector compact={!p.inPanel} value={p.brushProps.antiAlias} onChange={(antiAlias) => p.onBrushProps({ antiAlias })} />
          </div>
        </>
      )}

      {(t === 'brush' || t === 'pencil' || t === 'eraser' || (isLassoFill && !p.lassoFillErase)) && (
        <>
          <Sep />
          <label className="flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-300"
            title={tr.toolOptions.outline}>
            <input type="checkbox" data-testid="outline-brush-toggle" checked={p.outline.enabled} onChange={(e) => p.onOutline({ enabled: e.target.checked })} />
            {tr.toolOptions.outline}
          </label>
          {p.outline.enabled && (
            <>
              <NumberBox label={tr.toolOptions.outlineWidth} value={p.outline.width} min={1} max={40} onCommit={(n) => p.onOutline({ width: n })} width="w-10" suffix="px" />
              <ColorPopoverButton color={p.outline.color} onChange={(color) => p.onOutline({ color })} onPick={p.onPickOutlineColor} label={tr.toolOptions.outlineColor} />
              <label
                className="flex shrink-0 items-center gap-1 text-[10px] text-neutral-300"
                title={tr.toolOptions.outlinePreserveOnEraseHint}
              >
                <input
                  type="checkbox"
                  data-testid="outline-preserve-on-erase"
                  checked={p.outline.preserveOnErase !== false}
                  onChange={(e) => p.onOutline({ preserveOnErase: e.target.checked })}
                />
                <span>{tr.toolOptions.outlinePreserveOnErase}</span>
              </label>
            </>
          )}
        </>
      )}

      {t === 'text' && (
        <div className="flex shrink-0 items-center gap-2">
          <div role="group" aria-label={tr.textEditor.defaultDirection} className="flex items-center gap-1">
            <span className="whitespace-nowrap text-[11px] text-neutral-300">{tr.textEditor.defaultDirection}</span>
            {[false, true].map((vertical) => (
              <button key={String(vertical)} type="button" aria-pressed={p.textVertical === vertical}
                data-testid={vertical ? 'tool-options-text-vertical' : 'tool-options-text-horizontal'}
                className="flex h-7 items-center gap-1 whitespace-nowrap rounded-md border border-neutral-700 px-2 text-xs hover:bg-neutral-800 aria-pressed:border-indigo-500 aria-pressed:bg-indigo-600 aria-pressed:font-semibold aria-pressed:text-white"
                onClick={() => p.onTextVertical(vertical)}>
                <AlignLeft size={14} className={vertical ? 'rotate-90' : undefined} aria-hidden="true" />
                {vertical ? tr.textEditor.vertical : tr.textEditor.horizontal}
              </button>
            ))}
          </div>
          <FontPicker compact value={p.textFontFamily} onChange={p.onTextFontFamily} testId="tool-options-text-font" />
        </div>
      )}

      {/* Size and opacity live only in the strip at the far left (BrushSideSliders) */}
      {(t === 'brush' || t === 'pencil' || t === 'eraser') && p.onOpenBrushSettings && (
        <>
          <Sep />
          <button type="button" onClick={p.onOpenBrushSettings} title={tr.studio.brushDetailSettings}
            className="flex shrink-0 items-center gap-1 rounded-md border border-neutral-700 px-2 py-1 text-[11px] text-neutral-200 hover:bg-neutral-800">
            <SlidersHorizontal className="h-3.5 w-3.5" />{tr.studio.brushSettings}
          </button>
        </>
      )}
      {(t === 'brush' || t === 'pencil') && (
        <>
          <TransparentEraseToggleChip />
        </>
      )}
      {/* Hardness, edges and stabilizer do nothing to a vector line */}
      {t === 'brush' && !p.compact && !p.drawsVectorLine && (
        <>
          <Sep />
          <SliderField label={tr.toolOptions.hardness} value={Math.round(p.brushProps.hardness * 100)} onChange={(v) => p.onBrushProps({ hardness: v / 100 })} />
        </>
      )}
      {(t === 'brush' || t === 'pencil' || t === 'eraser') && !p.compact && !p.drawsVectorLine && (
        <>
          <Sep />
          <div className="flex shrink-0 items-center gap-1">
            <span className="text-[11px] text-neutral-400">{tr.studio.antiAlias}</span>
            <AntiAliasSelector compact value={p.brushProps.antiAlias} onChange={(antiAlias) => p.onBrushProps({ antiAlias })} />
          </div>
        </>
      )}
      {(t === 'brush' || t === 'pencil') && !p.compact && !p.drawsVectorLine && (
        <>
          <Sep />
          <SliderField label={tr.toolOptions.stabilizer} value={stabilizerLevelToPercent(p.brushProps.stabilizerLevel)}
            max={100} step={1} suffix="" className="w-16"
            onChange={(v) => p.onBrushProps({ stabilizerLevel: stabilizerPercentToLevel(v) })} />
          <select
            data-testid="tool-stabilizer-mode-select"
            aria-label={tr.brushV3.stabilizerTitle}
            value={p.brushProps.stabilizerMode ?? 'weighted'}
            onChange={(e) => {
              const mode = e.target.value as 'light' | 'weighted' | 'pulled_string' | 'streamline';
              p.onBrushProps({
                stabilizerMode: mode,
                stabilizerSpeedAdaptive: mode === 'weighted',
                stabilizerConfig: { ...(p.brushProps.stabilizerConfig ?? {}), mode },
              });
            }}
            className="shrink-0 rounded-md border border-neutral-700 bg-neutral-900/80 px-1.5 py-0.5 text-[11px] text-neutral-200 hover:bg-neutral-800"
          >
            <option value="light">{tr.brushV3.stabLight}</option>
            <option value="weighted">{tr.brushV3.stabWeighted}</option>
            <option value="pulled_string">{tr.brushV3.stabPulledString}</option>
            <option value="streamline">{tr.brushV3.stabStreamline}</option>
          </select>
        </>
      )}

      {(t === 'blur' || t === 'smudge') && (
        <>
          <Sep />
          {t === 'smudge' && (
            <>
              <Segmented label={tr.toolOptions.smudgeMode} value={p.smudgeMode} onChange={p.onSmudgeMode} options={[
                { id: 'smudge', label: tr.toolOptions.smudgeDrag },
                { id: 'blend', label: tr.toolOptions.smudgeBlend },
              ]} />
              <Sep />
            </>
          )}
          <SliderField label={tr.toolOptions.strength} value={Math.round(p.brushProps.flow * 100)} min={1} onChange={(v) => p.onBrushProps({ flow: v / 100 })} />
        </>
      )}

      {t === 'liquify' && (
        <>
          <Sep />
          <Segmented label={tr.toolOptions.liquifyMode} value={p.liquifyMode} onChange={p.onLiquifyMode}
            options={[
              { id: 'push', label: tr.toolOptions.liquifyPush },
              { id: 'expand', label: tr.toolOptions.liquifyExpand },
              { id: 'pinch', label: tr.toolOptions.liquifyPinch },
              { id: 'push_left', label: tr.toolOptions.liquifyPushLeft },
              { id: 'push_right', label: tr.toolOptions.liquifyPushRight },
              { id: 'twirl_left', label: tr.toolOptions.liquifyTwirlLeft },
              { id: 'twirl_right', label: tr.toolOptions.liquifyTwirlRight },
            ]} />
          <Sep />
          <SliderField label={tr.toolOptions.strength} value={Math.round(p.liquifyStrength * 100)} min={5} onChange={(v) => p.onLiquifyStrength(v / 100)} />
          <Sep />
          <SliderField label={tr.toolOptions.liquifyHardness} value={Math.round(p.liquifyHardness * 100)} min={0} onChange={(v) => p.onLiquifyHardness(v / 100)} />
          <Sep />
          <label className="flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-300">
            <input type="checkbox" checked={p.liquifyRefAreaOnly} onChange={(e) => p.onLiquifyRefAreaOnly(e.target.checked)} />
            {tr.toolOptions.liquifyRefArea}
          </label>
        </>
      )}

      {t === 'object_select' && (
        <>
          <div role="group" aria-label={tr.tools.objectMode} className="flex shrink-0 gap-0.5 text-xs">
            {(['click', 'marquee'] as const).map(mode => (
              <button type="button" key={mode} data-testid={`object-select-mode-${mode}`} aria-pressed={obj.mode === mode}
                className="rounded px-2 py-1 hover:bg-white/10 aria-pressed:bg-sky-700 aria-pressed:text-white"
                onClick={() => objectSelectStore.update({ mode })}>
                {mode === 'click' ? tr.tools.objectClick : tr.tools.objectMarquee}
              </button>
            ))}
          </div>
          <label className="flex shrink-0 items-center gap-1 text-xs">
            <input type="checkbox" data-testid="object-select-pierce" checked={obj.pierceThrough}
              onChange={e => objectSelectStore.update({ pierceThrough: e.target.checked })} />
            {tr.tools.objectPierce}
          </label>
          <div role="group" aria-label={tr.tools.objectTarget} className="flex shrink-0 gap-0.5 text-xs">
            {(['auto', '2d', '3d'] as const).map(target => (
              <button type="button" key={target} data-testid={`object-select-target-${target}`} aria-pressed={obj.target === target}
                className="rounded px-2 py-1 hover:bg-white/10 aria-pressed:bg-sky-700 aria-pressed:text-white"
                onClick={() => objectSelectStore.update({ target })}>
                {target === 'auto' ? tr.tools.objectAuto : target === '2d' ? tr.tools.object2D : tr.tools.object3D}
              </button>
            ))}
          </div>
          {(p.objectSelectionCount ?? 0) >= 2 && (
            <div className="flex shrink-0 items-center gap-2 text-xs">
              {tr.tools.objectSelected.replace('{n}', String(p.objectSelectionCount))}
              <button type="button" onClick={p.clearObjectSelection} className="rounded bg-white/10 px-2 py-1">{tr.tools.objectClear}</button>
            </div>
          )}
          <Sep />
          <label className="flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-300">
            <input
              type="checkbox"
              checked={scene3d.overlay.visible}
              onChange={(e) => scene3dStore.update((d) => { d.overlay.visible = e.target.checked; })}
            />
            {tr.reference3d.showOnCanvas}
          </label>
          <SliderField
            label={tr.reference3d.opacity}
            value={Math.round(scene3d.overlay.opacity * 100)}
            min={5}
            max={100}
            suffix="%"
            onChange={(v) => scene3dStore.update((d) => { d.overlay.opacity = v / 100; }, { checkpoint: false })}
          />
          <Segmented
            label={tr.reference3d.shadingStyle}
            value={scene3d.light.shading}
            onChange={(v) => scene3dStore.update((d) => { d.light.shading = v; })}
            options={[
              { id: 'smooth', label: tr.reference3d.shadingSmooth },
              { id: 'cel2', label: tr.reference3d.shadingCel2 },
              { id: 'cel3', label: tr.reference3d.shadingCel3 },
            ]}
          />
          <button
            type="button"
            onClick={() => dockActions.show('reference3d')}
            className="shrink-0 rounded-md border border-neutral-700 bg-neutral-800/80 px-2 py-1 text-[11px] text-neutral-200 hover:bg-neutral-700"
          >
            {tr.reference3d.title}
          </button>
          <button
            type="button"
            onClick={() => dockActions.show('materials')}
            className="shrink-0 rounded-md border border-neutral-700 bg-neutral-800/80 px-2 py-1 text-[11px] text-neutral-200 hover:bg-neutral-700"
          >
            {tr.materials.title}
          </button>
        </>
      )}

      {(scene3d.overlay.visible || show3DVisibilityPill) && (
        <>
          <Sep />
          <button
            type="button"
            data-testid="tool-options-3d-visibility"
            onClick={() => {
              const nextVis = !scene3dStore.get().overlay.visible;
              if (!nextVis && scene3dStore.getSurfacePaintActive()) {
                scene3dStore.setSurfacePaintActive(false);
              }
              scene3dStore.update((d) => { d.overlay.visible = nextVis; });
            }}
            title={scene3d.overlay.visible ? `${tr.reference3d.hide} 3D` : tr.reference3d.showOnCanvas}
            className={`flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition ${
              scene3d.overlay.visible
                ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-100 hover:bg-indigo-500/30'
                : 'border-neutral-700 bg-neutral-800/70 text-neutral-400 hover:text-neutral-200'
            }`}
          >
            {scene3d.overlay.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            <span>3D</span>
          </button>
          {scene3d.overlay.visible && (
            <button
              type="button"
              data-testid="tool-options-3d-paint"
              onClick={() => scene3dStore.setSurfacePaintActive(!surfacePaint3D)}
              title={tr.materialBrush.paintOn3DHint}
              className={`flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition ${
                surfacePaint3D
                  ? 'border-amber-400/70 bg-amber-500/25 text-amber-100'
                  : 'border-neutral-700 bg-neutral-800/70 text-neutral-300 hover:text-white'
              }`}
            >
              <Box className="h-3.5 w-3.5" />
              <span>{tr.materialBrush.paintOn3DShort}</span>
            </button>
          )}
        </>
      )}

      {rulerState.mode !== 'off' && (
        <>
          <Sep />
          <button
            type="button"
            data-testid="tool-options-ruler-snap"
            onClick={() => RulerManager.getInstance().toggleSnapEnabled()}
            title={tr.rulers.snapToRulerHint}
            className={`flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition ${
              rulerState.snapEnabled
                ? 'border-indigo-400/60 bg-indigo-500/25 text-indigo-100'
                : 'border-neutral-700 bg-neutral-800/70 text-neutral-400 hover:text-neutral-200'
            }`}
          >
            <Magnet className="h-3.5 w-3.5" />
            <span>{tr.rulers.snapToRuler}</span>
          </button>
        </>
      )}

      {t === 'ruler' && (
        <>
          <Sep />
          <button
            type="button"
            onClick={() => dockActions.show('toolProps')}
            className="shrink-0 rounded-md border border-neutral-700 bg-neutral-800/80 px-2 py-1 text-[11px] text-neutral-200 hover:bg-neutral-700"
          >
            {tr.toolOptions.title}
          </button>
          <button
            type="button"
            onClick={() => dockActions.show('reference3d')}
            className="shrink-0 rounded-md border border-neutral-700 bg-neutral-800/80 px-2 py-1 text-[11px] text-neutral-200 hover:bg-neutral-700"
          >
            {tr.reference3d.title}
          </button>
        </>
      )}

      {isSelectTool && (
        <>
          <Sep />
          <Segmented label={tr.toolOptions.selectionMode} value={p.selectionMode} onChange={p.onSelectionMode}
            options={[
              { id: 'replace', label: tr.toolOptions.selectionNew },
              { id: 'add', label: tr.toolOptions.selectionAdd, title: tr.toolOptions.selectionAddHint },
              { id: 'subtract', label: tr.toolOptions.selectionSubtract, title: tr.toolOptions.selectionSubtractHint },
              { id: 'intersect', label: tr.toolOptions.selectionIntersect, title: tr.toolOptions.selectionIntersectHint },
            ]} />
          <label className="flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-300">
            <input type="checkbox" checked={p.selectionAntialias} onChange={(e) => p.onSelectionAntialias(e.target.checked)} />
            {tr.toolOptions.selectionAntialias}
          </label>
          <SliderField label={tr.toolOptions.selectionFeatherRadius} value={p.selectionFeather} max={64} suffix=" px" onChange={p.onSelectionFeather} />
          {t === 'select_polygon' && p.polygonPointCount > 0 && (
            <>
              <button type="button" onClick={p.onPolygonFinish} className="shrink-0 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500">
                {tr.toolOptions.polygonFinish} ({p.polygonPointCount}) Enter
              </button>
              <button type="button" onClick={p.onPolygonCancel} className="shrink-0 rounded-md px-2 py-1 text-[11px] text-neutral-300 hover:bg-neutral-800">
                {tr.toolOptions.polygonCancel} Esc
              </button>
            </>
          )}
        </>
      )}
      {t === 'eraser' && (
        <>
          <Sep />
          <Segmented label={tr.toolOptions.eraserMode} value={p.eraserMode} onChange={p.onEraserMode}
            options={[
              { id: 'hard', label: tr.toolOptions.eraserHard },
              { id: 'soft', label: tr.toolOptions.eraserSoft },
            ]} />
          <label className="flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-300" title={tr.toolOptions.lassoEraseTooltip}>
            <input type="checkbox" checked={p.lassoErase} onChange={(e) => p.onLassoErase(e.target.checked)} />
            {tr.toolOptions.lassoErase}
          </label>
        </>
      )}
      {usesLasso && (
        <>
          <Sep />
          <SliderField label={tr.toolOptions.lassoStabilizer} value={lassoStabilizer} suffix="" onChange={setLassoStabilizer} />
          <label
            data-testid="lasso-corner-guard-toggle"
            className="flex shrink-0 items-center gap-1 text-[11px] text-neutral-300 cursor-pointer"
          >
            <input
              type="checkbox"
              checked={lassoStabCfg.cornerProtection}
              onChange={(e) => setLassoStabilizerConfig({ cornerProtection: e.target.checked })}
            />
            {tr.brushV3.lassoCornerGuard}
          </label>
          <label
            data-testid="lasso-rope-toggle"
            className="flex shrink-0 items-center gap-1 text-[11px] text-neutral-300 cursor-pointer"
          >
            <input
              type="checkbox"
              checked={lassoStabCfg.pulledString}
              onChange={(e) => setLassoStabilizerConfig({ pulledString: e.target.checked })}
            />
            {tr.brushV3.lassoRope}
          </label>
        </>
      )}
      {isSelectTool && (
        <>
          <Sep />
          <button
            type="button"
            data-testid="open-color-range-btn"
            onClick={p.onColorRange}
            title={tr.toolOptions.colorRangeTooltip}
            className="shrink-0 rounded-md border border-neutral-700 px-2 py-1 text-[11px] text-neutral-200 hover:bg-neutral-800"
          >
            {tr.toolOptions.colorRange}
          </button>
        </>
      )}
      {!p.isTransformActive && (
        <>
          <Sep />
          <button
            type="button"
            data-testid="quick-mask-toggle"
            aria-pressed={p.quickMaskActive}
            onClick={p.onToggleQuickMask}
            title={`${tr.toolOptions.quickMaskTooltip} (${shortcut('action_toggle_quick_mask')})`}
            className={`flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
              p.quickMaskActive
                ? 'border-rose-400 bg-rose-600/35 text-rose-100 ring-1 ring-rose-400/50'
                : 'border-neutral-700 text-neutral-200 hover:bg-neutral-800'
            }`}
          >
            <span className={`h-2 w-2 rounded-full ${p.quickMaskActive ? 'bg-rose-400 animate-pulse' : 'bg-rose-500/70'}`} />
            <span>{tr.toolOptions.quickMask}</span>
          </button>
          {p.quickMaskActive && (
            <span
              data-testid="quick-mask-banner"
              className="shrink-0 rounded-md border border-rose-500/40 bg-rose-950/50 px-2 py-0.5 text-[11px] text-rose-200"
            >
              {tr.toolOptions.quickMaskHint}
            </span>
          )}
        </>
      )}
      {t === 'eyedropper' && (
        <>
          <Sep />
          <Segmented label={tr.toolOptions.eyedropperSource} value={eyedropper.sampleSource}
            onChange={(sampleSource) => updateValuePickerSettings({ sampleSource })}
            options={[
              { id: 'canvas', label: tr.toolOptions.eyedropperAllLayers },
              { id: 'reference', label: tr.toolOptions.refMarked },
              { id: 'layer', label: tr.toolOptions.refCurrentLayer },
            ]} />
          {eyedropper.sampleSource === 'canvas' ? (
            <span className="flex shrink-0 items-center gap-2" data-eyedropper-ignore>
              <label className="flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-300" title={tr.toolOptions.eyedropperIgnoreBlendHint}>
                <input type="checkbox" data-testid="eyedropper-ignore-blend" checked={eyedropper.sampleIgnoreBlend}
                  onChange={(e) => updateValuePickerSettings({ sampleIgnoreBlend: e.target.checked })} />
                {tr.toolOptions.eyedropperIgnoreBlend}
              </label>
              <label className="flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-300" title={tr.toolOptions.eyedropperIgnoreOpacityHint}>
                <input type="checkbox" data-testid="eyedropper-ignore-opacity" checked={eyedropper.sampleIgnoreOpacity}
                  onChange={(e) => updateValuePickerSettings({ sampleIgnoreOpacity: e.target.checked })} />
                {tr.toolOptions.eyedropperIgnoreOpacity}
              </label>
            </span>
          ) : (
            <span className="shrink-0 text-[11px] text-neutral-500" data-eyedropper-source-hint>
              {eyedropper.sampleSource === 'layer' ? tr.toolOptions.eyedropperLayerHint
                : p.markedReferenceCount ? tr.toolOptions.eyedropperReferenceHint : tr.toolOptions.refNoMarkedHint}
            </span>
          )}
          <Sep />
          <SliderField label={tr.valuePicker.sampleRadius} value={eyedropper.sampleRadius} max={EYEDROPPER_RADIUS_MAX} suffix="px"
            onChange={(sampleRadius) => updateValuePickerSettings({ sampleRadius })} />
          <Sep />
          <GrayLockToggle color={p.brushProps.color} className="shrink-0" />
        </>
      )}
      {(t === 'magic_wand' || t === 'lasso') && (
        <>
          <Sep />
          <SliderField label={tr.toolOptions.tolerance} value={p.wandTolerance} max={255} suffix="" onChange={p.onWandTolerance} />
          <label className="flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-300">
            <input type="checkbox" checked={p.wandContiguous} onChange={(e) => p.onWandContiguous(e.target.checked)} />
            {tr.toolOptions.contiguous}
          </label>
        </>
      )}

      {(t === 'smart_fill' || isPaintUnfilled) && p.onSmartFillMode && (
        <>
          <Sep />
          <Segmented
            label={tr.tools.smartFill}
            value={isPaintUnfilled ? 'paint' : 'enclose'}
            onChange={p.onSmartFillMode}
            options={[
              { id: 'enclose', label: tr.tools.fillEnclose },
              { id: 'paint', label: tr.tools.fillPaintUnfilled },
            ]}
          />
        </>
      )}

      {(isClickFill || isPaintUnfilled) && (
        <>
          <Sep />
          <Segmented label={tr.toolOptions.referenceLayer} value={fillReference} onChange={p.onBucketReference}
            options={[
              { id: 'reference', label: tr.toolOptions.refMarked },
              { id: 'all', label: tr.toolOptions.refAllVisible },
              { id: 'current', label: tr.toolOptions.refCurrentLayer },
              ...(isClickFill ? [{ id: 'none' as const, label: tr.toolOptions.selectionOnly }] : []),
            ]} />
          <Sep />
          <SliderField label={tr.toolOptions.tolerance} value={p.bucketTolerance} max={255} suffix="" onChange={p.onBucketTolerance} />
          {isClickFill && p.bucketExpand !== undefined && p.onBucketExpand && (
            <SliderField label={tr.toolOptions.bucketExpand} value={p.bucketExpand} min={0} max={10} suffix="px" onChange={p.onBucketExpand} />
          )}
          {isClickFill && p.bucketGap !== undefined && p.onBucketGap && (
            <SliderField label={tr.toolOptions.gapClosing} value={p.bucketGap} max={GAP_CLOSING_MAX_PX}
              suffix="px" onChange={p.onBucketGap} />
          )}
          {isClickFill && p.onBucketFillSlivers && (
            <label className="flex max-w-full items-center gap-1.5 text-[11px] text-neutral-300" title={tr.toolOptions.bucketFillSliversHint}>
              <input type="checkbox" checked={Boolean(p.bucketFillSlivers)}
                onChange={(e) => p.onBucketFillSlivers?.(e.target.checked)} />
              {tr.toolOptions.bucketFillSlivers}
            </label>
          )}
          {isClickFill && p.onConfirmSoloFullFill && (
            <label className="flex max-w-full items-center gap-1.5 text-[11px] text-neutral-300">
              <input type="checkbox" checked={p.confirmSoloFullFill}
                onChange={(e) => p.onConfirmSoloFullFill?.(e.target.checked)} />
              {tr.toolOptions.confirmSoloFullFill}
            </label>
          )}
        </>
      )}

      {(t === 'smart_fill' || isPaintUnfilled) && (
        <>
          <Sep />
          {p.gapClosingRadius !== undefined && p.onGapClosingRadius && (
            <SliderField label={tr.toolOptions.gapClosing} value={p.gapClosingRadius} max={GAP_CLOSING_MAX_PX}
              suffix="px" onChange={p.onGapClosingRadius} />
          )}
          {p.expandRadius !== undefined && p.onExpandRadius && (
            <SliderField label={isPaintUnfilled ? tr.toolOptions.areaScaling : tr.toolOptions.underlineExpansion}
              value={p.expandRadius} min={isPaintUnfilled ? -6 : 0} max={6} suffix="px" onChange={p.onExpandRadius} />
          )}
        </>
      )}

      {t === 'gradient' && (
        <>
          <Sep />
          <GradientPopoverButton
            config={p.gradientConfig}
            fgColor={p.brushProps.color || '#000000'}
            bgColor={p.brushProps.secondaryColor || '#ffffff'}
            onChange={p.onGradientConfig}
            label={tr.toolOptions.gradientEditStops}
          />
          <button
            type="button"
            title={tr.toolOptions.gradientReverse}
            aria-label={tr.toolOptions.gradientReverse}
            onClick={() => p.onGradientConfig({ ...p.gradientConfig, stops: reverseGradientStops(p.gradientConfig.stops) })}
            className="atelier-icon-btn h-7 w-7 shrink-0"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
          </button>
          <Sep />
          <Segmented<GradientShape>
            label={tr.toolOptions.gradientType}
            value={p.gradientConfig.shape}
            onChange={(shape) => p.onGradientConfig({ ...p.gradientConfig, shape })}
            options={[
              { id: 'linear', label: tr.toolOptions.gradientLinear },
              { id: 'radial', label: tr.toolOptions.gradientRadial },
              { id: 'ellipse', label: tr.toolOptions.gradientEllipse },
            ]}
          />
          <Sep />
          <Segmented<GradientEdgeMode>
            label={tr.toolOptions.gradientEdgeMode}
            value={p.gradientConfig.edgeMode}
            onChange={(edgeMode) => p.onGradientConfig({ ...p.gradientConfig, edgeMode })}
            options={[
              { id: 'clamp', label: tr.toolOptions.gradientEdgeClamp },
              { id: 'repeat', label: tr.toolOptions.gradientEdgeRepeat },
              { id: 'mirror', label: tr.toolOptions.gradientEdgeMirror },
              { id: 'none', label: tr.toolOptions.gradientEdgeNone },
            ]}
          />
          <Sep />
          <label className="flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-300">
            <span>{tr.toolOptions.gradientBlendMode}</span>
            <select
              aria-label={tr.toolOptions.gradientBlendMode}
              value={p.gradientConfig.blendMode}
              onChange={(e) => p.onGradientConfig({ ...p.gradientConfig, blendMode: e.target.value as GradientBlendMode })}
              className="atelier-field h-7 px-1.5 text-[11px]"
            >
              <option value="normal">{tr.toolOptions.gradientBlendNormal}</option>
              <option value="multiply">{tr.toolOptions.gradientBlendMultiply}</option>
              <option value="screen">{tr.toolOptions.gradientBlendScreen}</option>
              <option value="overlay">{tr.toolOptions.gradientBlendOverlay}</option>
              <option value="erase">{tr.toolOptions.gradientBlendErase}</option>
            </select>
          </label>
          <Sep />
          <SliderField
            label={tr.toolOptions.gradientOpacity}
            value={Math.max(1, Math.round(p.gradientConfig.opacity * 100))}
            min={1}
            max={100}
            suffix="%"
            onChange={(v) => p.onGradientConfig({ ...p.gradientConfig, opacity: v / 100 })}
          />
        </>
      )}

      {t === 'shape' && (
        <>
          <Sep />
          <Segmented label={tr.toolOptions.shapeFillMode} value={p.shapeFillMode} onChange={p.onShapeFillMode}
            options={[
              { id: 'stroke', label: tr.toolOptions.shapeStroke },
              { id: 'fill', label: tr.toolOptions.shapeFill },
              { id: 'stroke_and_fill', label: tr.toolOptions.shapeStrokeAndFill },
            ]} />
          <Sep />
          <StepNumberField label={tr.toolOptions.shapeLineWidth} value={p.shapeLineWidth} min={1} max={200} onCommit={p.onShapeLineWidth} suffix="px" />
          {p.shapeSubtype === 'polygon' && (
            <>
              <Sep />
              <StepNumberField label={tr.toolOptions.shapePolygonSides} value={p.shapePolygonSides} min={POLYGON_SIDES_MIN} max={POLYGON_SIDES_MAX} onCommit={p.onShapePolygonSides} />
            </>
          )}
          {CORNER_RADIUS_SHAPES.includes(p.shapeSubtype) && (
            <>
              <Sep />
              <StepNumberField label={tr.toolOptions.shapeCornerRadius} value={p.shapeCornerRadius} min={0} max={200} onCommit={p.onShapeCornerRadius} suffix="px" />
            </>
          )}
        </>
      )}

      {t === 'vector_eraser' && (
        <>
          <Sep />
          <Segmented label={tr.toolOptions.vectorEraserMode} value={p.vectorEraserMode} onChange={p.onVectorEraserMode}
            options={[
              { id: 'intersect', label: tr.toolOptions.vectorIntersect },
              { id: 'partial', label: tr.toolOptions.vectorPartial },
              { id: 'entire', label: tr.toolOptions.vectorEntire },
            ]} />
          {p.vectorEraserMode === 'intersect' && (
            <>
              <Sep />
              <label className="flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-300" title={tr.toolOptions.vectorIntersectOtherLayersHint}>
                <input type="checkbox" checked={p.vectorIntersectOtherLayers} onChange={(e) => p.onVectorIntersectOtherLayers(e.target.checked)} />
                {tr.toolOptions.vectorIntersectOtherLayers}
              </label>
            </>
          )}
        </>
      )}
      {t === 'vector_width' && (
        <>
          <Sep />
          <Segmented label={tr.toolOptions.vectorWidthMode} value={p.vectorWidthMode} onChange={p.onVectorWidthMode}
            options={[{ id: 'thicken', label: tr.toolOptions.vectorThicken }, { id: 'thin', label: tr.toolOptions.vectorThin }]} />
        </>
      )}
      {t === 'vector_bezier' && (
        <>
          <Sep />
          <Segmented label={tr.toolOptions.bezierMode} value={p.bezierMode} onChange={p.onBezierMode}
            options={[
              { id: 'pen', label: tr.toolOptions.bezierPen, title: tr.toolOptions.bezierPenHint },
              { id: 'curve', label: tr.toolOptions.bezierCurve, title: tr.toolOptions.bezierCurveHint },
            ]} />
          {p.bezierPointCount > 0 && (
            <>
              <button type="button" onClick={p.onBezierFinish} className="shrink-0 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500">
                {tr.toolOptions.bezierFinish} ({p.bezierPointCount}) Enter
              </button>
              <button type="button" onClick={p.onBezierCancel} className="shrink-0 rounded-md px-2 py-1 text-[11px] text-neutral-300 hover:bg-neutral-800">{tr.toolOptions.bezierCancel} Esc</button>
            </>
          )}
        </>
      )}
      {p.drawsVectorLine && p.vectorCleanup && (
        <>
          <Sep />
          <span className="flex shrink-0 items-center gap-1.5" data-vector-line-options>
            <AtelierSwitch checked={p.vectorCleanup.pressure} label={tr.animPro.vector.pressure} title={tr.animPro.vector.pressureTooltip} showLabel
              testId="vector-pressure" onChange={(pressure) => p.onVectorCleanupChange?.({ pressure })} />
            <span className="ml-1 whitespace-nowrap text-[11px] text-neutral-400" title={tr.animPro.vector.pointsTooltip}>{tr.animPro.vector.points}</span>
            <Segmented<VectorPointDensity> label={tr.animPro.vector.points} value={p.vectorCleanup.points} onChange={(points) => p.onVectorCleanupChange?.({ points })}
              options={[
                { id: 'few', label: tr.animPro.vector.pointsFew, title: tr.animPro.vector.pointsTooltip },
                { id: 'normal', label: tr.animPro.vector.pointsNormal, title: tr.animPro.vector.pointsTooltip },
                { id: 'many', label: tr.animPro.vector.pointsMany, title: tr.animPro.vector.pointsTooltip },
              ]} />
          </span>
        </>
      )}
      {/* Shown greyed out before a line is picked: a bar that grew a row on the first tap would move the canvas under it */}
      {t === 'vector_edit' && (
        <>
          <Sep />
          <VectorPointsField key={p.vectorPoints?.strokeId ?? ''} label={tr.animPro.vector.points} disabled={!p.vectorPoints}
            count={p.vectorPoints?.count ?? 0} min={p.vectorPoints?.min ?? 0} max={p.vectorPoints?.max ?? 1}
            onChange={(n) => p.onVectorPointCount?.(n)} onDone={() => p.onVectorPointCountDone?.()} />
          <button type="button" data-testid="vector-add-point" disabled={!p.vectorPoints} title={tr.animPro.vector.addPointTooltip} onClick={p.onVectorAddPoint} className="shrink-0 whitespace-nowrap rounded-md border border-neutral-700 px-2 py-1 text-[11px] text-neutral-200 transition hover:bg-neutral-800 disabled:opacity-40">{tr.animPro.vector.addPoint}</button>
        </>
      )}
      {t === 'vector_edit' && (
        <>
          <Sep />
          <AtelierSwitch checked={Boolean(p.vectorPickMany)} label={tr.animPro.vector.pickMany} title={tr.animPro.vector.pickManyTooltip} showLabel
            testId="vector-pick-many-switch" onChange={(on) => p.onVectorPickMany?.(on)} />
          <AtelierSwitch disabled={!p.vectorAnchorSelected} checked={Boolean(p.vectorSplitHandles)} label={tr.animPro.vector.splitHandles} title={tr.animPro.vector.splitHandlesTooltip} showLabel
            testId="vector-split-handles" onChange={(on) => p.onVectorSplitHandles?.(on)} />
          <button type="button" disabled={!p.vectorAnchorSelected} onClick={p.onVectorToggleCorner} className="shrink-0 whitespace-nowrap rounded-md border border-neutral-700 px-2 py-1 text-[11px] text-neutral-200 transition hover:bg-neutral-800 disabled:opacity-40">{tr.toolOptions.vectorToggleCorner}</button>
          <button type="button" disabled={!p.vectorAnchorSelected} onClick={p.onVectorDeleteAnchor} className="shrink-0 whitespace-nowrap rounded-md border border-neutral-700 px-2 py-1 text-[11px] text-rose-300 transition hover:bg-rose-950/40 disabled:opacity-40">{tr.toolOptions.vectorDeleteAnchor}</button>
        </>
      )}
      {t === 'vector_edit' && p.vectorCleanup && (
        <>
          <Sep />
          <span className="flex shrink-0 items-center gap-1.5" data-vector-cleanup>
            <Segmented label={tr.animPro.vector.strength} value={p.vectorCleanup.strength} onChange={(strength) => p.onVectorCleanupChange?.({ strength })}
              options={[
                { id: 'low', label: tr.animPro.vector.low },
                { id: 'medium', label: tr.animPro.vector.medium },
                { id: 'high', label: tr.animPro.vector.high },
              ]} />
            <button type="button" data-testid="vector-simplify" title={tr.animPro.vector.simplifyTooltip} onClick={p.onVectorSimplify} className="shrink-0 rounded-md border border-neutral-700 px-2 py-1 text-[11px] text-neutral-200 hover:bg-neutral-800">
              {tr.animPro.vector.simplify}
            </button>
            <button type="button" data-testid="vector-even-width" title={tr.animPro.vector.evenWidthTooltip} onClick={p.onVectorEvenWidth} className="shrink-0 whitespace-nowrap rounded-md border border-neutral-700 px-2 py-1 text-[11px] text-neutral-200 hover:bg-neutral-800">
              {tr.animPro.vector.evenWidth}
            </button>
            <VectorBrushTaperControls
              t={tr}
              onApplyBrush={p.onVectorApplyBrush}
              onApplyTaper={p.onVectorApplyTaper}
            />
            {p.onVectorBooleanOp && (
              <span className="flex shrink-0 items-center gap-0.5" data-testid="vector-boolean-controls">
                {(['union', 'subtract', 'intersect', 'exclude'] as const).map((op) => {
                  const lbl = op === 'union' ? tr.animPro.vector.boolUnion
                    : op === 'subtract' ? tr.animPro.vector.boolSubtract
                      : op === 'intersect' ? tr.animPro.vector.boolIntersect
                        : tr.animPro.vector.boolExclude;
                  return (
                    <button key={op} type="button" data-testid={`vector-bool-${op}`} onClick={() => p.onVectorBooleanOp?.(op)}
                      className="shrink-0 whitespace-nowrap rounded-md border border-neutral-700 px-1.5 py-1 text-[10px] text-neutral-200 hover:bg-neutral-800">
                      {lbl}
                    </button>
                  );
                })}
                {p.vectorBooleanGroupSelected && (
                  <>
                    <button type="button" data-testid="vector-bool-expand" onClick={p.onVectorBooleanExpand}
                      className="shrink-0 whitespace-nowrap rounded-md border border-amber-600/60 px-1.5 py-1 text-[10px] text-amber-200 hover:bg-amber-950/40">
                      {tr.animPro.vector.boolExpand}
                    </button>
                    <button type="button" data-testid="vector-bool-commit" onClick={p.onVectorBooleanCommit}
                      className="shrink-0 whitespace-nowrap rounded-md border border-emerald-600/60 px-1.5 py-1 text-[10px] text-emerald-200 hover:bg-emerald-950/40">
                      {tr.animPro.vector.boolCommit}
                    </button>
                  </>
                )}
              </span>
            )}
            <button type="button" data-testid="vector-connect" title={tr.animPro.vector.connectTooltip} onClick={p.onVectorConnect} className="shrink-0 rounded-md border border-neutral-700 px-2 py-1 text-[11px] text-neutral-200 hover:bg-neutral-800">
              {tr.animPro.vector.connect}
            </button>
            <StepNumberField label={tr.animPro.vector.tolerance} value={p.vectorCleanup.connectTolerance} min={VECTOR_CONNECT_TOLERANCE.min} max={VECTOR_CONNECT_TOLERANCE.max}
              onCommit={(connectTolerance) => p.onVectorCleanupChange?.({ connectTolerance })} suffix="px" />
          </span>
        </>
      )}
      {(t === 'vector_pen' || t === 'vector_bezier') && p.vectorCleanup && (
        <>
          <Sep />
          <span className="flex shrink-0 items-center gap-1.5" data-vector-autoconnect>
            <AtelierSwitch checked={p.vectorCleanup.autoConnect} label={tr.animPro.vector.autoConnect} title={tr.animPro.vector.autoConnectTooltip} showLabel
              testId="vector-auto-connect" onChange={(autoConnect) => p.onVectorCleanupChange?.({ autoConnect })} />
            {p.vectorCleanup.autoConnect && (
              <span className="atelier-p4-reveal flex shrink-0 items-center">
                <StepNumberField label={tr.animPro.vector.tolerance} value={p.vectorCleanup.connectTolerance} min={VECTOR_CONNECT_TOLERANCE.min} max={VECTOR_CONNECT_TOLERANCE.max}
                  onCommit={(connectTolerance) => p.onVectorCleanupChange?.({ connectTolerance })} suffix="px" />
              </span>
            )}
          </span>
        </>
      )}

      {t === 'transform' && !p.isTransformActive && (
        <>
          <Sep />
          <button type="button" onClick={p.onStartTransform} className="flex shrink-0 items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500">
            <Move className="h-3.5 w-3.5" /> {tr.toolOptions.startTransform}
          </button>
          <button type="button" data-testid="tool-options-puppet-warp" onClick={p.onStartPuppetWarp}
            className="atelier-btn atelier-btn--ghost shrink-0">
            {tr.puppetWarp.title}
          </button>
        </>
      )}

      {p.hasSelection && !p.isTransformActive && (
        <div className="ml-auto flex shrink-0 items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-950/40 py-0.5 pl-2 pr-0.5" role="group" aria-label={tr.toolOptions.selectionActions}>
          <SquareDashed className="h-3.5 w-3.5 text-indigo-300" />
          <span className="mr-1 text-[11px] font-semibold text-indigo-200">{tr.toolOptions.selectionActions}</span>
          <button type="button" onClick={p.onSelectionTransform} title={tr.toolOptions.selectionTransform} className={selBtn}><Move className="h-3.5 w-3.5" />{tr.toolOptions.selectionTransform}</button>
          <button type="button" onClick={p.onSelectionCopy} title={`${tr.toolOptions.selectionCopy} (${shortcut('action_selection_copy')})`} className={selBtn}><Copy className="h-3.5 w-3.5" />{tr.toolOptions.selectionCopy}</button>
          <button type="button" onClick={p.onSelectionCut} title={`${tr.toolOptions.selectionCut} (${shortcut('action_selection_cut')})`} className={selBtn}><Scissors className="h-3.5 w-3.5" />{tr.toolOptions.selectionCut}</button>
          {p.canPaste && <button type="button" onClick={p.onPaste} title={`${tr.toolOptions.selectionPaste} (${shortcut('action_selection_paste')})`} className={selBtn}><ClipboardPaste className="h-3.5 w-3.5" />{tr.toolOptions.selectionPaste}</button>}
          <button type="button" onClick={p.onSelectionDelete} title={`${tr.toolOptions.selectionDelete} (${shortcut('action_selection_delete')})`} className={`${selBtn} hover:!bg-rose-600/40`}><Eraser className="h-3.5 w-3.5" />{tr.toolOptions.selectionDelete}</button>
          <button type="button" onClick={p.onSelectionInvert} title={`${tr.toolOptions.selectionInvert} (${shortcut('action_selection_invert')})`} className={selBtn}><FlipHorizontal2 className="h-3.5 w-3.5" />{tr.toolOptions.selectionInvert}</button>
          <button type="button" onClick={p.onSelectionMask} title={tr.toolOptions.selectionMask} className={selBtn}><Crop className="h-3.5 w-3.5" />{tr.toolOptions.selectionMask}</button>
          <button type="button" onClick={() => p.onSelectionGrow(3)} title={`${tr.toolOptions.selectionGrow} 3 px`} aria-label={`${tr.toolOptions.selectionGrow} 3 px`} className="atelier-icon-btn h-7 w-7"><Plus className="h-3.5 w-3.5" /></button>
          <button type="button" onClick={() => p.onSelectionGrow(-3)} title={`${tr.toolOptions.selectionShrink} 3 px`} aria-label={`${tr.toolOptions.selectionShrink} 3 px`} className="atelier-icon-btn h-7 w-7"><Minus className="h-3.5 w-3.5" /></button>
          <button type="button" onClick={() => p.onFeatherActiveSelection(4)} title={tr.toolOptions.selectionFeatherTooltip} className={selBtn}>{tr.toolOptions.selectionFeather}</button>
          <button type="button" onClick={p.onClearSelection} title={`${tr.toolOptions.selectionClear} (${shortcut('action_clear_selection')})`} className={selBtn}><X className="h-3.5 w-3.5" />{tr.toolOptions.selectionClear}</button>
        </div>
      )}
      {/* One place with and without a selection, so its menu stays open when loading one changes that */}
      {!p.isTransformActive && (p.hasSelection || isSelectTool) && (
        <span className={`${p.hasSelection ? '' : 'ml-auto'} flex shrink-0 items-center`}>{p.selectionAdvanced}</span>
      )}
      {!p.isTransformActive && (isSelectTool || p.canPaste) && (
        <label className={`${p.hasSelection || isSelectTool ? '' : 'ml-auto'} flex shrink-0 items-center gap-1 text-[11px] text-neutral-300`} title={tr.toolOptions.pasteToNewLayerTooltip}>
          <input type="checkbox" checked={p.pasteToNewLayer} onChange={(e) => p.onPasteToNewLayer(e.target.checked)} />
          {tr.toolOptions.pasteToNewLayer}
        </label>
      )}
      {!p.hasSelection && !p.isTransformActive && (isSelectTool || p.canPaste) && (
        <span className="flex shrink-0 items-center gap-1 text-[11px] text-neutral-500">
          {p.canPaste && <button type="button" onClick={p.onPaste} title={`${tr.toolOptions.selectionPaste} (${shortcut('action_selection_paste')})`} className="flex items-center gap-1 rounded-md px-1.5 py-1 text-neutral-200 hover:bg-neutral-800"><ClipboardPaste className="h-3.5 w-3.5" />{tr.toolOptions.selectionPaste}</button>}
          {isSelectTool && (
            <>
              <button type="button" onClick={p.onSelectionInvert} title={`${tr.toolOptions.selectionSelectAll} (${shortcut('action_selection_invert')})`} className="flex items-center gap-1 rounded-md px-1.5 py-1 text-neutral-200 hover:bg-neutral-800"><SquareDashed className="h-3.5 w-3.5" />{tr.toolOptions.selectionSelectAll}</button>
            </>
          )}
        </span>
      )}
      {/* 指令列: the viewer's own buttons (pencil to choose) */}
      <div className={`ml-auto flex items-center border-l border-neutral-800 pl-1 ${isNarrowMobile ? 'shrink-0' : 'max-w-full flex-wrap'}`}><CommandBar wrap={!isNarrowMobile} /></div>
    </div>
  );
};

/** Order 20: Bind an advanced brush (disabling ones that read under-layer pixels) and taper preset to vector paths. */
const VectorBrushTaperControls: React.FC<{
  t: Translations;
  onApplyBrush?: (brush: VectorStrokeBrushMeta | undefined, allInLayer: boolean) => void;
  onApplyTaper?: (preset: VectorTaperPreset, allInLayer: boolean) => void;
}> = ({ t, onApplyBrush, onApplyTaper }) => {
  const lib = useSyncExternalStore(subscribeBrushLibrary, getBrushLibrary, getBrushLibrary);
  const [selectedBrushId, setSelectedBrushId] = useState<string>('');
  const [taper, setTaper] = useState<VectorTaperPreset>('both');
  const vt = t.animPro.vector;

  if (!onApplyBrush && !onApplyTaper) return null;
  const brushes = lib.brushes.slice(0, 80);
  const chosenBrush = brushes.find((b) => b.id === selectedBrushId);
  const chosenCompat = chosenBrush ? checkVectorBrushCompatibility(chosenBrush.properties) : null;
  const disabledReason = (reason?: string) =>
    reason === 'eraser_mode' ? vt.brushDisabledEraser : vt.brushDisabledUnderColor;

  const triggerBrush = (allInLayer: boolean) => {
    if (!onApplyBrush) return;
    if (!selectedBrushId) {
      onApplyBrush(undefined, allInLayer);
      return;
    }
    if (!chosenBrush || (chosenCompat && !chosenCompat.supported)) return;
    onApplyBrush({
      brushId: chosenBrush.id,
      brushName: chosenBrush.name,
      seed: Math.floor(Math.random() * 0x7fffffff) || 1,
      snapshot: buildVectorBrushSnapshot(chosenBrush.properties),
    }, allInLayer);
  };

  return (
    <span className="flex shrink-0 items-center gap-1" data-testid="vector-brush-taper-controls">
      {onApplyBrush && (
        <>
          <select
            data-testid="vector-brush-select"
            aria-label={vt.bindBrush}
            value={selectedBrushId}
            onChange={(e) => setSelectedBrushId(e.target.value)}
            className="max-w-[140px] rounded-md border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-[11px] text-neutral-200"
          >
            <option value="">{vt.plainStroke}</option>
            {brushes.map((b) => {
              const compat = checkVectorBrushCompatibility(b.properties);
              return (
                <option key={b.id} value={b.id} disabled={!compat.supported} title={!compat.supported ? disabledReason(compat.reason) : b.name}>
                  {b.name}{!compat.supported ? ` (${disabledReason(compat.reason)})` : ''}
                </option>
              );
            })}
          </select>
          <button
            type="button"
            data-testid="vector-brush-apply"
            disabled={Boolean(chosenCompat && !chosenCompat.supported)}
            onClick={() => triggerBrush(false)}
            title={vt.applyBrushTooltip}
            className="shrink-0 whitespace-nowrap rounded-md border border-neutral-700 px-2 py-1 text-[11px] text-neutral-200 hover:bg-neutral-800 disabled:opacity-40"
          >
            {vt.applyBrush}
          </button>
          <button
            type="button"
            data-testid="vector-brush-apply-all"
            disabled={Boolean(chosenCompat && !chosenCompat.supported)}
            onClick={() => triggerBrush(true)}
            title={vt.applyBrushAllTooltip}
            className="shrink-0 whitespace-nowrap rounded-md border border-neutral-700 px-2 py-1 text-[11px] text-neutral-300 hover:bg-neutral-800 disabled:opacity-40"
          >
            {vt.applyBrushAll}
          </button>
        </>
      )}
      {onApplyTaper && (
        <>
          <select
            data-testid="vector-taper-select"
            aria-label={vt.taperPreset}
            value={taper}
            onChange={(e) => setTaper(e.target.value as VectorTaperPreset)}
            className="rounded-md border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-[11px] text-neutral-200"
          >
            {VECTOR_TAPER_PRESETS.map((preset) => (
              <option key={preset} value={preset}>{vt.taperPresets[preset]}</option>
            ))}
          </select>
          <button
            type="button"
            data-testid="vector-taper-apply"
            onClick={() => onApplyTaper(taper, false)}
            title={vt.applyTaperTooltip}
            className="shrink-0 whitespace-nowrap rounded-md border border-neutral-700 px-2 py-1 text-[11px] text-neutral-200 hover:bg-neutral-800"
          >
            {vt.applyTaper}
          </button>
        </>
      )}
    </span>
  );
};
