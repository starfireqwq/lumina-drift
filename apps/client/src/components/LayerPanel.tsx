import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { planLayerMove, planMultiLayerMove, type MultiLayerMove } from '../utils/layerMove';
import { createPortal } from 'react-dom';
import { usePanelWindow } from './workspace/panelPopout';
import { noteRender } from './workspace/renderProbe';
import { atelierConfirm } from './atelierDialogStore';
import {
  ADJUSTMENT_KINDS,
  BlendMode,
  LayerModel,
  LayerType,
  computeTidiedAscendingNonMaskIds,
  filterTopLevelSelectedLayers,
  hasActiveLayerEffects,
  normalizeLayerFilterMasks,
  isLayerRulerEffectiveForLayer,
  orderLayersForReparenting,
  resolveEffectiveLayerColor,
  resolveEffectivePaletteColor,
  normalizeLiveLayerMeta,
  selectLayerRange,
  tidyLayerModels,
} from '@atelier/shared';
import type { AdjustmentKind, LayerColorMeta, LayerEffectsMeta, LayerRulerMeta, PaletteColorDisplayMode } from '@atelier/shared';
import { RulerManager } from '../engine/RulerManager';
import { copiedLayerStyle } from '../engine/layerStyles';
import { FolderAccessPanel } from './FolderAccessPanel';
import type { FolderAccess } from './workspace/useFolderAccess';
import {
  LAYER_SWIPE_ACTION_WIDTH,
  classifyLayerSwipeMove,
  computeSoloVisibilityPlan,
  settleLayerSwipe,
} from './workspace/layerSwipeDrawer';
import { type DroppedImages, type ImageDropTarget, isImageDrag, readDroppedImages } from '../utils/imageImport';
import { useIsCanvasBusyLocked } from '../hooks/useCanvasBusyLock';
import {
  ArrowDown,
  ArrowUp,
  Box,
  ImagePlus,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CornerDownRight,
  Crown,
  Edit2,
  Eye,
  EyeOff,
  Folder,
  FolderPlus,
  GripVertical,
  HandMetal,
  Layers,
  Lightbulb,
  Lock,
  Plus,
  Scissors,
  ShieldAlert,
  SlidersHorizontal, SwatchBook,
  Sparkles,
  Grip,
  Spline,
  Square,
  Eraser,
  Trash2,
  Unlock,
  UserCheck,
  UserPlus,
  X,
  Film,
  Camera,
  Music,
  Repeat,
  Search,
  Type as TypeIcon,
  MessageSquareShare,
  Copy as CopyIcon,
  Move3d,
  Link2,
} from 'lucide-react';
import {
  EMPTY_LAYER_FILTER,
  LAYER_FILTER_LABEL_COLORS,
  LAYER_FILTER_TYPES,
  computeLayerFilterResult,
  layerAncestorFolderIds,
  toggleLayerFilterValue,
  type LayerFilterState,
  type LayerFilterType,
} from './workspace/layerFilterUtils';
import { ShortcutManager } from '../engine/ShortcutManager';
import { OverlayPresence } from './OverlayPresence';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../context/I18nContext';
import {
  dispatchOpenCanvasSnapshots,
  dispatchOpenChannelOps,
  dispatchOpenColorizeMask,
  dispatchOpenFilterMask,
  dispatchOpenPaintAdjustment,
  dispatchOpenSmartPatch,
} from './workspace/useM4ToolsBridge';
import type { Translations } from '../locales';
import {
  LOCAL_ARTIST_USER_ID,
  getLayerDrawGuidanceState,
  hasAnyDrawableLayerForUser,
  isBlockedOnlineGuestName,
  isLayerDrawableForUser,
  resolveLayerOwnerDisplay,
} from '../utils/roomJoinGuard';
import { AdminConfirmModal } from './AdminConfirmModal';
import { getUserColor } from '../utils/userColors';
import { nextGroupName } from '../utils/canvasName';
import { useAnchoredPopover } from '../utils/popoverPosition';
import { useWheelStep } from '../hooks/useWheelStep';
import { ADJUSTMENT_KIND_ICONS, mergeIncludesAdjustment } from './adjustmentLayerMenu';
import { layerMergeBlockerKeys, planLayerMerge } from './workspace/layerMergePlan';
import { LayerPaletteColorControl, LayerPaperRow, LayerTintSwatch, type ColorScope } from './LayerColorControls';
import { getPaletteContrastColor } from '../utils/layerColorDisplay';
import { parseLayerOpacityPercent, stepLayerOpacityPercent } from '../utils/layerOpacity';
import { resolveLayerClipBases } from '../engine/layerHierarchy';

/** Public / ownerless layers: neutral, so they never look like one painter's (every user colour is saturated) */
const PUBLIC_COLOR = '#9CA3AF';
const ownerColor = (ownerId: LayerModel['ownerId'], isPublic: boolean) => isPublic || !ownerId ? PUBLIC_COLOR : getUserColor(ownerId).hex;

const LayerOpacityRange: React.FC<{
  disabled: boolean;
  opacity: number;
  onChange: (nextOpacity: number) => void;
  ariaLabel?: string;
}> = ({ disabled, opacity, onChange, ariaLabel }) => {
  const pct = Math.max(0, Math.min(100, Math.round(opacity * 100)));
  const trackRef = useRef<HTMLDivElement>(null);
  useWheelStep(
    trackRef,
    disabled
      ? undefined
      : (steps, e) => {
          const mult = e.shiftKey ? 10 : 2;
          const next = Math.max(0, Math.min(100, pct + steps * mult));
          if (next !== pct) onChange(next / 100);
        }
  );
  const fromClientX = (clientX: number) => {
    const r = trackRef.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return;
    const next = Math.max(0, Math.min(100, Math.round(((clientX - r.left) / r.width) * 100)));
    if (next !== pct) onChange(next / 100);
  };
  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ariaLabel || 'Layer opacity'}
      aria-disabled={disabled}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-valuetext={`${pct}%`}
      title={`${ariaLabel || 'Opacity'}: ${pct}%`}
      style={{
        touchAction: 'none',
        backgroundImage: 'repeating-conic-gradient(rgb(var(--n-700) / .55) 0% 25%, rgb(var(--n-800) / .75) 0% 50%)',
        backgroundSize: '8px 8px',
      }}
      onPointerDown={(e) => {
        if (disabled) return;
        e.stopPropagation();
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
        fromClientX(e.clientX);
      }}
      onPointerMove={(e) => {
        if (disabled) return;
        if ((e.buttons & 1) || e.currentTarget.hasPointerCapture?.(e.pointerId)) fromClientX(e.clientX);
      }}
      onPointerUp={(e) => {
        try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* not captured */ }
      }}
      onKeyDown={(e) => {
        if (disabled) return;
        const step = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 2
          : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -2
          : e.key === 'PageUp' ? 10 : e.key === 'PageDown' ? -10 : 0;
        if (step) {
          e.preventDefault();
          onChange(Math.max(0, Math.min(100, pct + step)) / 100);
        } else if (e.key === 'Home' || e.key === 'End') {
          e.preventDefault();
          onChange(e.key === 'End' ? 1 : 0);
        }
      }}
      className={`relative h-5 min-w-[48px] flex-1 max-w-[104px] overflow-hidden rounded border border-neutral-700 outline-none ${
        disabled ? 'cursor-not-allowed opacity-40' : 'cursor-ew-resize'
      }`}
    >
      <div
        className="pointer-events-none absolute inset-y-0 left-0"
        style={{
          width: `${pct}%`,
          background: 'linear-gradient(to right, rgb(var(--a-500) / 0.35), rgb(var(--a-500) / 0.9))',
        }}
      />
      <div
        className="pointer-events-none absolute inset-y-0 w-1 -translate-x-1/2 bg-neutral-100 shadow"
        style={{ left: `${pct}%` }}
      />
    </div>
  );
};

const LayerOpacityStepper: React.FC<{
  disabled: boolean;
  opacity: number;
  onChange: (nextOpacity: number) => void;
  labels: Pick<Translations['layers'], 'opacityAria' | 'opacityIncrease' | 'opacityDecrease'>;
}> = ({ disabled, opacity, onChange, labels }) => {
  const pct = Math.max(0, Math.min(100, Math.round(opacity * 100)));
  const [draft, setDraft] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const latestPct = useRef(pct);
  const onChangeRef = useRef(onChange);
  const repeatTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopRepeat = useCallback(() => {
    if (repeatTimer.current !== null) clearTimeout(repeatTimer.current);
    repeatTimer.current = null;
  }, []);

  useLayoutEffect(() => { latestPct.current = pct; }, [pct, opacity]);
  useLayoutEffect(() => { onChangeRef.current = onChange; }, [onChange]);
  useLayoutEffect(() => stopRepeat, [disabled, stopRepeat]);

  const applyPercent = (next: number) => {
    setDraft(null);
    if (next === latestPct.current) return;
    latestPct.current = next;
    onChangeRef.current(next / 100);
  };

  const step = (direction: -1 | 1, shiftKey: boolean) => {
    applyPercent(stepLayerOpacityPercent(latestPct.current, direction, shiftKey));
  };

  useWheelStep(inputRef, disabled ? undefined : (steps, e) => step(steps > 0 ? 1 : -1, e.shiftKey));

  const startRepeat = (e: React.PointerEvent<HTMLButtonElement>, direction: -1 | 1) => {
    if (disabled || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    const { shiftKey } = e;
    stopRepeat();
    const repeat = () => {
      repeatTimer.current = setTimeout(repeat, 60);
      step(direction, shiftKey);
    };
    repeatTimer.current = setTimeout(repeat, 350);
    step(direction, shiftKey);
  };

  return (
    <div className={`flex h-5 shrink-0 items-center rounded border border-neutral-700 bg-neutral-900/80 ${disabled ? 'opacity-40' : ''}`}>
      <input
        ref={inputRef}
        type="text"
        inputMode="numeric"
        data-testid="layer-opacity-input"
        aria-label={labels.opacityAria}
        disabled={disabled}
        value={draft ?? pct}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (!disabled && draft !== null) applyPercent(parseLayerOpacityPercent(draft, latestPct.current));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            setDraft(null);
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            e.stopPropagation();
            step(e.key === 'ArrowUp' ? 1 : -1, e.shiftKey);
          }
        }}
        className="h-full w-[3ch] rounded-sm bg-transparent text-right font-mono text-[11px] tabular-nums text-neutral-200 focus-visible:outline focus-visible:outline-1 focus-visible:outline-indigo-400"
      />
      <span aria-hidden="true" className="pr-0.5 font-mono text-[11px] text-neutral-400">%</span>
      <div className="flex h-full flex-col border-l border-neutral-700">
        {([
          [1, ChevronUp, labels.opacityIncrease, 'layer-opacity-inc'],
          [-1, ChevronDown, labels.opacityDecrease, 'layer-opacity-dec'],
        ] as const).map(([direction, Icon, label, testId]) => (
          <button
            key={testId}
            type="button"
            data-testid={testId}
            aria-label={label}
            title={label}
            disabled={disabled}
            onPointerDown={(e) => startRepeat(e, direction)}
            onPointerUp={stopRepeat}
            onPointerCancel={stopRepeat}
            onPointerLeave={stopRepeat}
            onLostPointerCapture={stopRepeat}
            onClick={(e) => { if (e.detail === 0) step(direction, e.shiftKey); }}
            className="grid min-h-0 flex-1 touch-none place-items-center px-0.5 text-neutral-300 enabled:hover:bg-neutral-700 enabled:hover:text-white focus-visible:z-10 focus-visible:outline focus-visible:outline-1 focus-visible:outline-indigo-400"
          >
            <Icon aria-hidden="true" className="h-2 w-2.5" />
          </button>
        ))}
      </div>
    </div>
  );
};

interface LayerPanelProps {
  layers: LayerModel[];
  canvasWidth?: number;
  canvasHeight?: number;
  activeLayerId: string | null;
  referenceLayerIds?: readonly string[];
  onToggleReferenceLayer?: (layerId: string) => void;
  thumbnails?: Record<string, string>;
  subscribeThumbnails?: (cb: () => void) => () => void;
  getThumbnailsSnapshot?: () => Record<string, string>;
  onRequestThumbnail?: (layerId: string) => void;
  roomMembers?: Array<{ userId: string; displayName: string; role?: string }>;
  onSelectLayer: (layerId: string) => void;
  onCreateLayer: (
    name: string,
    blendMode?: BlendMode,
    layerType?: LayerType,
    aboveLayerId?: string | null,
    parentId?: string | null
  ) => void;
  onCreateRaster?: () => void;
  onCreateVector?: () => void;
  onCreateGroup?: () => void;
  onCreateAnimationFolder?: () => void;
  onDropLayersToTimeline?: (ids: string[], folderId: string | null, frame: number, copy: boolean) => void;
  onConvertCel?: (id: string) => void;
  onConvertLayers?: (ids: string[]) => void;
  onBatchRename?: (ids: string[]) => void;
  onConvertToAnimationFolder?: (layerId: string) => void;
  onCreate3DLayer?: () => void;
  onToggle3DLayerExport?: (layer: LayerModel) => void;
  onRasterize3DLayer?: (layer: LayerModel) => void;
  onSplit3DLayer?: (layer: LayerModel) => void;
  onOpen3DPanel?: () => void;
  onCreateAdjustmentLayer?: (kind: AdjustmentKind) => void;
  onEditAdjustmentLayer?: (layerId: string) => void;
  onRequestCreateMyLayer?: () => void;
  onToggleLock: (layer: LayerModel) => void;
  onToggleVisibility: (layer: LayerModel) => void;
  onClearLayer?: (layerId?: string) => void;
  hasSelection?: boolean;
  onDeleteLayer: (layerId: string) => void;
  onReleaseLayer: (layerId: string) => void;
  onClaimLayer: (layerId: string, force?: boolean) => void;
  onTransferLayer?: (layerId: string, targetUserId: string) => void;
  onMoveLayersToGroup?: (ids: string[], targetGroupId: string | null) => void | Promise<void>;
  onReorderMultipleLayers?: (plan: MultiLayerMove) => void | Promise<void>;
  onMoveDenied?: (reason: 'folder' | 'ownership') => void;
  onReorderLayer: (layerId: string, newSortOrder: number, ascendingIds?: string[]) => void | Promise<void>;
  onUpdateLayerProps?: (layerId: string, props: Partial<LayerModel>) => void | Promise<void>;
  onPreviewLayerEffects?: (layerId: string, effects: LayerEffectsMeta | null) => void;
  onBakeScreentone?: (layerId: string, params: { density: number; angleRad: number; dotScale: number }) => void;
  /** Per-viewer visibility overrides (not synced): layerId -> shown for me */
  localVisibility?: Record<string, boolean>;
  onToggleLocalVisibility?: (layerId: string) => void;
  /** Adds a layer mask that shows everything (white) */
  onAddMask?: (layerId: string) => void;
  /** Ctrl+click on a thumbnail: the layer's opaque pixels become the selection */
  onLoadLayerSelection?: (layerId: string) => void;
  onMergeLayers?: (layerIds: string[]) => void;
  /** Selects the layer and opens the align window (對齊) */
  onOpenAlign?: (layerId?: string) => void;
  /** 依顏色拆分: opens the split dialog for a raster layer */
  onSplitByColor?: (layerId: string) => void;
  /** 即時圖層 (clone / transform / fill / linked image) entries of the layer menu */
  liveMenuItems?: (layer: LayerModel) => Array<{ id: string; label: string; disabledReason?: string | null; danger?: boolean; onClick: () => void }>;
  selectedLayerIds?: Set<string>;
  onSelectedLayerIdsChange?: (next: Set<string> | ((prev: Set<string>) => Set<string>)) => void;
  /** Puts these layers into a new group (inside their common group) */
  onGroupLayers?: (layerIds: string[]) => void;
  /** 複製圖層 / 貼上圖層 (the copy works across canvases in this tab) */
  onCopyLayers?: (layerIds: string[]) => void;
  onPasteLayers?: () => void;
  /** Puts the copied style on these layers */
  onPasteLayerStyle?: (layerIds: string[], effects: LayerEffectsMeta) => void;
  onDuplicateLayers?: (layerIds: string[]) => void;
  /** Image files dropped on the list: each becomes a new layer at that spot */
  onImportMedia?: () => void;
  onImportImages?: (dropped: DroppedImages, target: ImageDropTarget) => void;
  /** 「重新整理後保留圖層剪貼簿」: the copy is also kept in localStorage */
  keepLayerClipboard?: boolean;
  onToggleKeepLayerClipboard?: () => void;
  /** Whether this viewer may restructure the layer (merge / group): their own, or an admin / room owner */
  canManage?: (layer: LayerModel) => boolean;
  folderAccess?: FolderAccess;
  /** True when the current user is the creator/owner/admin of this room */
  isRoomAdmin?: boolean;
  /** True when the current user has a read-only room role (e.g. viewer) */
  isReadOnly?: boolean;
  /** True when viewing a local offline solo canvas */
  isOfflineCanvas?: boolean;
  /** The local canvas is a live serverless P2P room (its canvas is still "offline") */
  isP2PRoomActive?: boolean;
  /** Sends the layers' picture into the room chat (multiplayer / P2P only) */
  onSendLayersToChat?: (layerIds: string[]) => void;
  /** M0 P2P layer ownership: claim / release / transfer / lock through the room host */
  p2pLayerAcl?: {
    isHost: boolean;
    myUserId: string;
    members: Array<{ userId: string; displayName: string }>;
    request: (layerId: string, action: 'claim' | 'release' | 'transfer' | 'lock' | 'unlock', targetUserId?: string) => void;
  };
  canvasBgColor: string;
  paperVisible: boolean;
  onTogglePaperVisible: () => void;
  /** 用紙紋理 controls for the paper popover (this viewer's setting for this canvas) */
  paperTextureSlot?: React.ReactNode;
  /** 圖層組合 button + popover, shown in the header next to layer search */
  layerCompsSlot?: React.ReactNode;
  paperTextureActiveLabel?: string | null;
  localPaperColor: string | null;
  onChangePaperColor: (color: string | null, scope: ColorScope) => void;
  paletteColorMode: PaletteColorDisplayMode;
  onChangePaletteColorMode: (mode: PaletteColorDisplayMode) => void;
  localPaletteColors: Record<string, string | null>;
  onChangeLocalPaletteColor: (ids: string[], color: string | null | undefined) => void;
  localLayerColors: Record<string, LayerColorMeta | null>;
  /** Opens 圖層屬性 (its own window) */
  onOpenProperties?: () => void;
  /** Opens sign-in modal when guest clicks login CTA in layer guidance */
  onOpenAuth?: () => void;
  /** Opens the ruler controls modal from a layer ruler badge or context menu */
  onOpenRulerModal?: () => void;
  /** Bumped by the 圖層搜尋 shortcut: each change opens / closes the search bar */
  searchToggleSignal?: number;
}

export interface BlendModeGroup {
  category: string;
  icon: string;
  items: Array<{ value: BlendMode; label: string; en: string }>;
}

export const getLocalizedBlendModeGroups = (t: Translations): BlendModeGroup[] => [
  {
    category: t.blendModes.groupNormal,
    icon: '⚪',
    items: [{ value: 'normal', label: t.blendModes.normal, en: 'Normal' }],
  },
  {
    category: t.blendModes.groupDarken,
    icon: '🌑',
    items: [
      { value: 'multiply', label: t.blendModes.multiply, en: 'Multiply' },
      { value: 'darken', label: t.blendModes.darken, en: 'Darken' },
      { value: 'color_burn', label: t.blendModes.colorBurn, en: 'Color Burn' },
      { value: 'linear_burn', label: t.blendModes.linearBurn, en: 'Linear Burn' },
      { value: 'darker_color', label: t.blendModes.darkerColor, en: 'Darker Color' },
    ],
  },
  {
    category: t.blendModes.groupLighten,
    icon: '☀️',
    items: [
      { value: 'screen', label: t.blendModes.screen, en: 'Screen' },
      { value: 'lighten', label: t.blendModes.lighten, en: 'Lighten' },
      { value: 'color_dodge', label: t.blendModes.colorDodge, en: 'Color Dodge' },
      { value: 'add', label: t.blendModes.add, en: 'Add / Linear Dodge' },
      { value: 'glow', label: t.blendModes.glow, en: 'Glow' },
      { value: 'lighter_color', label: t.blendModes.lighterColor, en: 'Lighter Color' },
    ],
  },
  {
    category: t.blendModes.groupContrast,
    icon: '🌓',
    items: [
      { value: 'overlay', label: t.blendModes.overlay, en: 'Overlay' },
      { value: 'soft_light', label: t.blendModes.softLight, en: 'Soft Light' },
      { value: 'hard_light', label: t.blendModes.hardLight, en: 'Hard Light' },
      { value: 'vivid_light', label: t.blendModes.vividLight, en: 'Vivid Light' },
      { value: 'linear_light', label: t.blendModes.linearLight, en: 'Linear Light' },
      { value: 'pin_light', label: t.blendModes.pinLight, en: 'Pin Light' },
      { value: 'hard_mix', label: t.blendModes.hardMix, en: 'Hard Mix' },
    ],
  },
  {
    category: t.blendModes.groupDifference,
    icon: '🔄',
    items: [
      { value: 'difference', label: t.blendModes.difference, en: 'Difference' },
      { value: 'exclusion', label: t.blendModes.exclusion, en: 'Exclusion' },
      { value: 'subtract', label: t.blendModes.subtract, en: 'Subtract' },
      { value: 'divide', label: t.blendModes.divide, en: 'Divide' },
    ],
  },
  {
    category: t.blendModes.groupComponent,
    icon: '🎨',
    items: [
      { value: 'hue', label: t.blendModes.hue, en: 'Hue' },
      { value: 'saturation', label: t.blendModes.saturation, en: 'Saturation' },
      { value: 'color', label: t.blendModes.color, en: 'Color' },
      { value: 'luminosity', label: t.blendModes.luminosity, en: 'Luminosity' },
    ],
  },
];

const BlendModeDropdown: React.FC<{
  value: BlendMode;
  onChange: (mode: BlendMode) => void;
  disabled?: boolean;
}> = ({ value, onChange, disabled }) => {
  const { t } = useI18n();
  const panelDoc = usePanelWindow().document;
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const pos = useAnchoredPopover(isOpen, containerRef, popRef, { align: 'left', gap: 4, margin: 8, fallbackWidth: 240, fallbackHeight: 288 });
  const groups = getLocalizedBlendModeGroups(t);

  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (containerRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setIsOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    panelDoc.addEventListener('pointerdown', handleClickOutside, true);
    panelDoc.addEventListener('keydown', handleKeyDown);
    return () => {
      panelDoc.removeEventListener('pointerdown', handleClickOutside, true);
      panelDoc.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  let currentLabel = 'Normal';
  for (const grp of groups) {
    const found = grp.items.find((item) => item.value === value);
    if (found) {
      currentLabel = found.label;
      break;
    }
  }

  return (
    <div ref={containerRef} className="relative inline-block text-left" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setIsOpen(!isOpen)}
        className="px-2 py-0.5 rounded bg-neutral-900 border border-neutral-700/80 hover:border-indigo-500 text-[10px] font-medium text-neutral-200 flex items-center gap-1 transition shadow-sm disabled:opacity-40"
      >
        <span className="truncate max-w-[110px] sm:max-w-[130px]">{currentLabel}</span>
        <ChevronDown className="w-2.5 h-2.5 text-neutral-400 shrink-0" />
      </button>

      {isOpen && typeof document !== 'undefined' && createPortal(
        <div data-popover-portal="true"
          role="listbox" ref={pos.setPopoverEl}
          onClick={(e) => e.stopPropagation()}
          style={{ top: pos.top, left: pos.left, maxHeight: Math.min(288, pos.maxHeight) }}
          className="fixed w-60 max-w-[calc(100vw-16px)] overflow-y-auto bg-neutral-900/95 backdrop-blur-xl border border-neutral-700 rounded-xl shadow-2xl p-1 z-[95] animate-in fade-in zoom-in-95"
        >
          {groups.map((grp) => (
            <div key={grp.category} className="mb-1.5 last:mb-0">
              <div className="px-2 py-0.5 text-[9px] font-bold text-neutral-500 uppercase tracking-wider flex items-center gap-1 border-b border-neutral-800">
                <span>{grp.icon}</span>
                <span>{grp.category}</span>
              </div>
              <div className="mt-0.5 space-y-0.5">
                {grp.items.map((item) => {
                  const isSelected = item.value === value;
                  return (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => {
                        onChange(item.value);
                        setIsOpen(false);
                      }}
                      className={`w-full px-2 py-1 rounded-lg text-left text-[10px] flex items-center justify-between transition ${
                        isSelected
                          ? 'bg-indigo-600 text-white font-bold shadow-sm'
                          : 'text-neutral-300 hover:bg-neutral-800/90 hover:text-white'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 truncate">
                        <span>{item.label}</span>
                        <span className={`text-[9px] truncate ${isSelected ? 'text-indigo-200' : 'text-neutral-500'}`}>
                          ({item.en})
                        </span>
                      </div>
                      {isSelected && <Check className="w-3 h-3 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>,
        panelDoc.body
      )}
    </div>
  );
};

const EMPTY_THUMBS: Record<string, string> = {};
const noopSubscribe = () => () => {};
const LayerThumbImg: React.FC<{
  layerId: string;
  aspectRatio: number;
  thumbnails: Record<string, string>;
  subscribeThumbnails?: (cb: () => void) => () => void;
  getThumbnailsSnapshot?: () => Record<string, string>;
  onRequestThumbnail?: (layerId: string) => void;
  className: string;
}> = React.memo(({ layerId, aspectRatio, thumbnails, subscribeThumbnails, getThumbnailsSnapshot, onRequestThumbnail, className }) => {
  const frameRef = useRef<HTMLSpanElement>(null);
  const url = useSyncExternalStore(
    subscribeThumbnails ?? noopSubscribe,
    () => (getThumbnailsSnapshot ? getThumbnailsSnapshot()[layerId] : thumbnails[layerId]),
  );
  useEffect(() => {
    if (url !== undefined || !onRequestThumbnail || !frameRef.current) return;
    if (typeof IntersectionObserver === 'undefined') {
      onRequestThumbnail(layerId);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      onRequestThumbnail(layerId);
    });
    observer.observe(frameRef.current);
    return () => observer.disconnect();
  }, [layerId, url, onRequestThumbnail]);
  return (
    <span
      ref={frameRef}
      className="pointer-events-none block overflow-hidden"
      style={{
        width: `${100 * Math.min(1, aspectRatio)}%`,
        height: `${100 * Math.min(1, 1 / aspectRatio)}%`,
        backgroundImage: 'repeating-conic-gradient(#3a3a3a 0% 25%, #4a4a4a 0% 50%)',
        backgroundSize: '6px 6px',
      }}
    >
      {url && <img src={url} alt="" draggable={false} style={{ WebkitTouchCallout: 'none' }} className={className + ' pointer-events-none select-none'} />}
    </span>
  );
});

/** The last 圖層搜尋 shortcut press a LayerPanel acted on (see searchToggleSignal) */
let handledLayerSearchSignal = 0;

/** One toggle chip of the layer search bar */
const LayerFilterChip: React.FC<{ on: boolean; label: string; icon: React.ReactNode; onClick: () => void; testId: string; iconOnly?: boolean }> = ({
  on, label, icon, onClick, testId, iconOnly = false,
}) => (
  <button type="button" data-testid={testId} aria-pressed={on} onClick={onClick} title={label} aria-label={iconOnly ? label : undefined}
    className={`atelier-filter-chip inline-flex h-5 max-w-full items-center justify-center gap-1 rounded-full border text-[10px] leading-none transition ${
      iconOnly ? 'w-6 px-0' : 'px-1.5'
    } ${
      on ? 'border-indigo-400/70 bg-indigo-500/25 text-indigo-100' : 'border-neutral-700/80 text-neutral-400 hover:border-neutral-500 hover:text-neutral-200'
    }`}>
    {icon}
    {!iconOnly && <span className="truncate">{label}</span>}
  </button>
);

export const LayerPanel: React.FC<LayerPanelProps> = React.memo(({
  layers: allLayers,
  canvasWidth = 1,
  canvasHeight = 1,
  activeLayerId,
  referenceLayerIds,
  onToggleReferenceLayer,
  thumbnails = EMPTY_THUMBS,
  subscribeThumbnails,
  getThumbnailsSnapshot,
  onRequestThumbnail,
  roomMembers = [],
  onSelectLayer,
  onCreateLayer,
  onCreateRaster,
  onCreateVector,
  onCreateGroup,
  onCreateAnimationFolder,
  onDropLayersToTimeline, onConvertCel, onConvertLayers, onBatchRename,
  onConvertToAnimationFolder,
  onCreate3DLayer,
  onToggle3DLayerExport,
  onRasterize3DLayer,
  onSplit3DLayer,
  onOpen3DPanel,
  onCreateAdjustmentLayer,
  onEditAdjustmentLayer,
  onRequestCreateMyLayer,
  onToggleLock,
  onToggleVisibility,
  onClearLayer, hasSelection,
  onDeleteLayer,
  onReleaseLayer,
  onClaimLayer,
  onTransferLayer,
  onReorderLayer,
  onMoveLayersToGroup, onReorderMultipleLayers, onMoveDenied,
  onUpdateLayerProps,
  onPreviewLayerEffects,
  onBakeScreentone,
  localVisibility = {},
  onToggleLocalVisibility,
  onAddMask,
  onLoadLayerSelection,
  onMergeLayers,
  onOpenAlign,
  onSplitByColor,
  liveMenuItems,
  selectedLayerIds: controlledSelectedLayerIds,
  onSelectedLayerIdsChange,
  onGroupLayers,
  onCopyLayers,
  onPasteLayers,
  onPasteLayerStyle,
  onDuplicateLayers,
  onImportMedia,
  onImportImages,
  keepLayerClipboard,
  onToggleKeepLayerClipboard,
  canManage: canManageProp,
  folderAccess,
  isRoomAdmin,
  isReadOnly,
  isOfflineCanvas = false,
  isP2PRoomActive = false,
  onSendLayersToChat,
  p2pLayerAcl,
  canvasBgColor,
  paperVisible,
  onTogglePaperVisible,
  paperTextureSlot,
  layerCompsSlot,
  paperTextureActiveLabel,
  localPaperColor,
  onChangePaperColor,
  paletteColorMode,
  onChangePaletteColorMode,
  localPaletteColors,
  onChangeLocalPaletteColor,
  localLayerColors,
  onOpenProperties,
  onOpenAuth,
  onOpenRulerModal,
  searchToggleSignal,
}) => {
  noteRender('LayerPanel');
  const { t } = useI18n();
  // 獨立視窗: menus, drags and hit tests run in the window the panel is shown in
  const panelWin = usePanelWindow();
  const panelDoc = panelWin.document;
  const busyLocked = useIsCanvasBusyLocked();
  const thumbAspectRatio = Math.min(3, Math.max(1 / 3, canvasWidth / canvasHeight));
  const { isGuest, user } = useAuth();
  const readOnly = (!isOfflineCanvas && isGuest) || Boolean(isReadOnly);
  // Masks are not rows: each shows as a second thumbnail on the layer it belongs to
  const layers = allLayers.filter((l) => l.layerType !== 'mask');
  const maskOf = new Map(allLayers.filter((l) => l.layerType === 'mask' && l.parentId).map((m) => [m.parentId as string, m]));
  const activeMask = allLayers.find((l) => l.id === activeLayerId && l.layerType === 'mask') || null;
  const canManage = (l: LayerModel) => !busyLocked && (isOfflineCanvas ? !readOnly : (canManageProp ? canManageProp(l) : Boolean(user && l.ownerId === user.id)));
  const canAddToFolder = (folder: LayerModel) => !busyLocked && !readOnly && (isOfflineCanvas && !isP2PRoomActive
    ? !readOnly && !folder.isLocked
    : (folderAccess?.canAdd(folder) ?? canManage(folder)));
  const canMoveRoot = (layer: LayerModel) => !readOnly && canManage(layer) &&
    (!isP2PRoomActive || !canManageProp || canManageProp(layer));
  // Groups nest: a row's depth and whether a collapsed group above hides it
  const byId = new Map(layers.map((l) => [l.id, l]));
  const displayMode = isOfflineCanvas ? 'shared' : paletteColorMode;
  const paletteColorOf = (id: string, mode = displayMode) => resolveEffectivePaletteColor(id, byId, {
    displayMode: mode,
    localOverrides: isOfflineCanvas ? undefined : localPaletteColors,
    ownerColorOf: (layer) => ownerColor(layer.ownerId, Boolean(byId.get(layer.id)?.isPublic)),
  }).color;
  const tintOf = (id: string) => resolveEffectiveLayerColor(id, byId, isOfflineCanvas ? undefined : localLayerColors);
  const ancestorsOf = (l: LayerModel) => {
    const out: LayerModel[] = [];
    for (let p = l.parentId ? byId.get(l.parentId) : undefined; p && out.length < 16; p = p.parentId ? byId.get(p.parentId) : undefined) out.push(p);
    return out;
  };
  /** The layer merge-down would merge into: the next one down in the same group */
  const belowOf = (l: LayerModel) => {
    const siblings = layers.filter((x) => (x.parentId ?? null) === (l.parentId ?? null)).sort((a, b) => a.sortOrder - b.sortOrder);
    return siblings[siblings.indexOf(l) - 1] ?? null;
  };
  const mergeBlocker = (l: LayerModel) => {
    const below = belowOf(l);
    if (mergeIncludesAdjustment(l.layerType, below?.layerType)) return t.layers.mergeBlockAdjustment;
    if (!below) return t.layers.mergeBlockNoBelow;
    if (below.layerType === 'group') return t.layers.mergeBlockBelowGroup;
    if (below.layerType === 'text' || below.layerType === 'vector') return t.layers.mergeBlockTextVector;
    if (!canManage(l) || !canManage(below)) return t.layers.mergeBlockOtherOwner;
    return null;
  };
  const mergePresentation = (ids: string[]) => {
    const plan = planLayerMerge(allLayers, ids, (layer) => canManage(layer) && (!p2pLayerAcl || layer.ownerId === p2pLayerAcl.myUserId), () => true);
    const single = ids.length === 1 ? byId.get(ids[0]) : undefined;
    const count = plan.kind === 'flatten' ? plan.sources.length + 1 : ids.length;
    let label = t.layers.mergeDown;
    if ((plan.kind === 'flatten' && count === 1) || single?.layerType === 'group') label = t.layers.mergeGroup;
    else if (plan.kind !== 'down' && count > 1) label = t.layers.mergeSelected.replace('{count}', String(count));
    const parent = plan.kind === 'flatten' && plan.parentId ? byId.get(plan.parentId) : undefined;
    const disabledReason = readOnly ? t.layers.mergeBlockOtherOwner
      : plan.kind === 'blocked' ? t.layers[layerMergeBlockerKeys[plan.reason]]
      : plan.kind === 'down' ? mergeBlocker(byId.get(plan.target.id) ?? plan.target)
      : parent && !canAddToFolder(parent) ? t.layers.mergeBlockOtherOwner : null;
    return { label, disabledReason };
  };
  const panelRoot = useRef<HTMLDivElement>(null);
  const suppressDismissClick = useRef(false);
  const [menu, setMenu] = useState<{ x: number; y: number; layerId: string } | null>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      if (e.type === 'pointerdown') {
        if ((e.target as HTMLElement)?.closest?.('[data-layer-menu]')) return;
        if (panelRoot.current?.contains(e.target as Node)) {
          suppressDismissClick.current = true;
          e.stopPropagation();
        }
      }
      setMenu(null);
    };
    panelWin.addEventListener('pointerdown', close, true);
    panelWin.addEventListener('keydown', close);
    return () => {
      panelWin.removeEventListener('pointerdown', close, true);
      panelWin.removeEventListener('keydown', close);
    };
  }, [menu]);
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isAdmin = Boolean(isRoomAdmin || user?.serverRole === 'admin');

  // Group folding state
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());

  // v1.9.0 M1: Layer row left-swipe 3-color action drawer (Duplicate / Solo / Delete)
  const [swipedLayerId, setSwipedLayerId] = useState<string | null>(null);
  const [swipeDrag, setSwipeDrag] = useState<{ layerId: string; offsetPx: number } | null>(null);
  const swipePointerRef = useRef<{
    pointerId: number;
    layerId: string;
    startX: number;
    startY: number;
    lastX: number;
    lastTime: number;
    velocityX: number;
    wasOpen: boolean;
    axis: 'idle' | 'horizontal' | 'vertical';
    offsetPx: number;
  } | null>(null);
  const [soloState, setSoloState] = useState<{ activeSoloId: string | null; snapshot: Record<string, boolean> | null }>({
    activeSoloId: null,
    snapshot: null,
  });

  const handleSoloLayer = useCallback((targetId: string) => {
    const plan = computeSoloVisibilityPlan(
      layers.map((l) => ({ id: l.id, isVisible: l.isVisible, parentId: l.parentId ?? null })),
      targetId,
      soloState.activeSoloId,
      soloState.snapshot,
    );
    setSoloState({ activeSoloId: plan.activeSoloId, snapshot: plan.snapshot });
    for (const upd of plan.updates) {
      const target = byId.get(upd.id);
      if (!target) continue;
      if (canManage(target)) {
        if (target.isVisible !== upd.isVisible) onToggleVisibility(target);
      } else if (onToggleLocalVisibility) {
        const seen = localVisibility[target.id] ?? target.isVisible;
        if (seen !== upd.isVisible) onToggleLocalVisibility(target.id);
      }
    }
    setSwipedLayerId(null);
  }, [layers, soloState, byId, canManage, onToggleVisibility, onToggleLocalVisibility, localVisibility]);

  // 圖層搜尋列: a name search plus filter chips. Closing the bar drops the filter (a hidden filter would hide rows)
  const [searchOpen, setSearchOpen] = useState(false);
  const [layerFilter, setLayerFilter] = useState<LayerFilterState>(EMPTY_LAYER_FILTER);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const closeSearch = () => {
    setSearchOpen(false);
    setLayerFilter(EMPTY_LAYER_FILTER);
  };
  const toggleSearch = () => {
    if (searchOpen) closeSearch();
    else setSearchOpen(true);
  };
  useEffect(() => {
    // The panel may mount on the very press that showed it, so presses are counted outside the component
    if (!searchToggleSignal || searchToggleSignal <= handledLayerSearchSignal) return;
    handledLayerSearchSignal = searchToggleSignal;
    // Shortcut while the bar is open but the focus is elsewhere: jump into the field instead of closing
    if (searchOpen && panelDoc.activeElement !== searchInputRef.current) searchInputRef.current?.focus();
    else toggleSearch();
  });
  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);
  const isOnlineRoom = !isOfflineCanvas;
  // 傳送至聊天室 shows only in a Socket.IO room or a live P2P room, never on a solo offline canvas
  const isMultiplayerOrP2P = !isOfflineCanvas || isP2PRoomActive;
  const filterResult = computeLayerFilterResult(layers, layerFilter, {
    isShownForMe: (layer) => localVisibility[layer.id] ?? layer.isVisible,
    paletteColorOf: (id) => paletteColorOf(id),
    hasDraftTint: (id) => Boolean(tintOf(id).config?.enabled),
    hasEffects: (layer) => layer.layerType !== 'adjustment' && hasActiveLayerEffects(layer.meta?.effects),
    referenceLayerIds,
    currentUserId: user?.id ?? null,
    isOnline: isOnlineRoom,
  });
  const filterActive = filterResult.active;
  const setFilterPatch = (patch: Partial<LayerFilterState>) => setLayerFilter((prev) => ({ ...prev, ...patch }));
  // Picking a match keeps the folders above it open after the search is cleared
  useEffect(() => {
    if (!filterActive || !activeLayerId || !filterResult.matchIds.has(activeLayerId)) return;
    const path = layerAncestorFolderIds(activeLayerId, layers);
    if (!path.some((id) => collapsedGroups.has(id))) return;
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      for (const id of path) next.delete(id);
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeLayerId, filterActive]);

  // Transfer Ownership popover state: layerId -> boolean
  const [transferLayerId, setTransferLayerId] = useState<string | null>(null);
  const transferBtnRef = useRef<HTMLButtonElement>(null);
  const transferPopRef = useRef<HTMLDivElement>(null);
  const transferPos = useAnchoredPopover(Boolean(transferLayerId), transferBtnRef, transferPopRef, { align: 'right', gap: 4, margin: 8, fallbackWidth: 208 });
  const batchGroupBtnRef = useRef<HTMLButtonElement>(null);
  const batchGroupPopRef = useRef<HTMLDivElement>(null);
  const [adjustmentMenuOpen, setAdjustmentMenuOpen] = useState(false);
  const adjustmentBtnRef = useRef<HTMLButtonElement>(null);
  const adjustmentPopRef = useRef<HTMLDivElement>(null);
  const canCreateLayer = Boolean(!readOnly && (onCreateRaster || onCreateLayer || (!isOfflineCanvas && onRequestCreateMyLayer)));
  const showAdjustmentMenu = Boolean(canCreateLayer && onCreateAdjustmentLayer && adjustmentMenuOpen);
  const adjustmentPos = useAnchoredPopover(showAdjustmentMenu, adjustmentBtnRef, adjustmentPopRef, { gap: 4, margin: 8, fallbackWidth: 208 });

  useEffect(() => {
    if (!canCreateLayer || !onCreateAdjustmentLayer) setAdjustmentMenuOpen(false);
  }, [canCreateLayer, onCreateAdjustmentLayer]);

  // Group selector popover state
  const [groupSelectLayerId, setGroupSelectLayerId] = useState<string | null>(null);

  // Inline Layer / Group Rename state
  const [editingLayerId, setEditingLayerId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState<string>('');
  const editInputRef = useRef<HTMLInputElement | null>(null);
  const lastTapRef = useRef<{ id: string; time: number }>({ id: '', time: 0 });
  const lastAdjustmentTapRef = useRef<{ id: string; time: number }>({ id: '', time: 0 });

  // Mobile Batch Selection state
  const [isBatchMode, setIsBatchMode] = useState<boolean>(false);
  const [internalSelectedLayerIds, setInternalSelectedLayerIds] = useState<Set<string>>(new Set());
  const selectedLayerIds = controlledSelectedLayerIds ?? internalSelectedLayerIds;
  const setSelectedLayerIds = onSelectedLayerIdsChange ?? setInternalSelectedLayerIds;
  const [batchGroupMenuOpen, setBatchGroupMenuOpen] = useState<boolean>(false);
  const batchGroupPos = useAnchoredPopover(batchGroupMenuOpen, batchGroupBtnRef, batchGroupPopRef, { align: 'right', gap: 4, margin: 8, fallbackWidth: 176 });

  useEffect(() => {
    if (!transferLayerId && !batchGroupMenuOpen && !showAdjustmentMenu) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!transferBtnRef.current?.contains(target) && !transferPopRef.current?.contains(target)) setTransferLayerId(null);
      if (!batchGroupBtnRef.current?.contains(target) && !batchGroupPopRef.current?.contains(target)) setBatchGroupMenuOpen(false);
      if (!adjustmentBtnRef.current?.contains(target) && !adjustmentPopRef.current?.contains(target)) setAdjustmentMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTransferLayerId(null);
        setBatchGroupMenuOpen(false);
        setAdjustmentMenuOpen(false);
      }
    };
    panelWin.addEventListener('pointerdown', onDown, true);
    panelWin.addEventListener('keydown', onKey);
    return () => {
      panelWin.removeEventListener('pointerdown', onDown, true);
      panelWin.removeEventListener('keydown', onKey);
    };
  }, [transferLayerId, batchGroupMenuOpen, showAdjustmentMenu]);

  // Drag and Drop state
  const [touchDrop, setTouchDrop] = useState<{ frame: number; x: number; y: number; height: number; copy: boolean } | null>(null);
  const [draggedLayerId, setDraggedLayerId] = useState<string | null>(null);
  const [dragOverLayerId, setDragOverLayerId] = useState<string | null>(null);
  const [dropPosition, setDropPosition] = useState<'above' | 'below' | 'inside' | null>(null);
  // An image file dragged over the empty space under the rows (goes to the very bottom)
  const [fileDropAtEnd, setFileDropAtEnd] = useState(false);
  const isFileDrag = (e: React.DragEvent) => !draggedLayerId && Boolean(onImportImages) && !readOnly && isImageDrag(e.dataTransfer);

  // Touch Drag Refs
  const isTouchDraggingRef = useRef<boolean>(false);
  const activeDraggedIdRef = useRef<string | null>(null);
  const activeOverIdRef = useRef<string | null>(null);
  const activeDropPosRef = useRef<'above' | 'below' | 'inside' | null>(null);
  // Shift + left-mouse drag multi-select state
  const selectionAnchorIdRef = useRef<string | null>(null);
  const isShiftDragSelectingRef = useRef<boolean>(false);
  const suppressNextRowClickRef = useRef<boolean>(false);
  const visibleDescendingIdsRef = useRef<string[]>([]);
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const [listScroll, setListScroll] = useState({ top: 0, height: 600 });
  // A new search starts at the top of the (shorter) list
  useEffect(() => {
    const list = listContainerRef.current;
    if (!list || list.scrollTop === 0) return;
    list.scrollTop = 0;
    setListScroll((prev) => ({ ...prev, top: 0 }));
  }, [layerFilter]);
  React.useEffect(() => {
    const el = listContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => setListScroll((prev) => (prev.height === el.clientHeight ? prev : { top: el.scrollTop, height: el.clientHeight || 600 }));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Admin Force Claim modal state
  const [forceClaimTarget, setForceClaimTarget] = useState<LayerModel | null>(null);

  // Listen for F2 / Custom Rename Layer Event
  useEffect(() => {
    const onGroup = (ev: Event) => {
      ev.preventDefault(); // handled here: the panel knows the multi-selection
      const ids = selectedLayerIds.size > 0 ? Array.from(selectedLayerIds) : activeLayerId ? [activeLayerId] : [];
      if (ids.length) onGroupLayers?.(ids);
      setSelectedLayerIds(new Set());
    };
    window.addEventListener('atelier:group-layers', onGroup);
    return () => window.removeEventListener('atelier:group-layers', onGroup);
  });

  useEffect(() => {
    const handleRenameEvent = (ev: any) => {
      const targetId = ev.detail?.layerId || activeLayerId;
      if (targetId) {
        const target = layers.find((l) => l.id === targetId);
        if (target) {
          setEditingLayerId(target.id);
          setEditingName(target.name);
        }
      }
    };
    window.addEventListener('atelier:rename-layer', handleRenameEvent);
    return () => window.removeEventListener('atelier:rename-layer', handleRenameEvent);
  }, [activeLayerId, layers]);

  // Auto focus and select input text when entering rename mode
  useEffect(() => {
    if (editingLayerId && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingLayerId]);

  const handleStartRename = (layer: LayerModel, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setEditingLayerId(layer.id);
    setEditingName(layer.name);
  };

  const handleSaveRename = (layerId: string) => {
    const trimmed = editingName.trim();
    if (trimmed && onUpdateLayerProps) {
      onUpdateLayerProps(layerId, { name: trimmed });
    }
    setEditingLayerId(null);
  };

  const handleCancelRename = () => {
    setEditingLayerId(null);
  };

  // Direct 1-click creation helpers (creates right above currently active layer)
  const handleDirectAddRaster = () => {
    if (onCreateRaster) {
      onCreateRaster();
      return;
    }
    const rasterCount = layers.filter((l) => l.layerType !== 'vector' && l.layerType !== 'group').length + 1;
    onCreateLayer(t.layers.defaultRasterName.replace('{n}', String(rasterCount)), 'normal', 'raster', activeLayerId);
  };

  const handleDirectAddVector = () => {
    if (onCreateVector) {
      onCreateVector();
      return;
    }
    const vectorCount = layers.filter((l) => l.layerType === 'vector').length + 1;
    onCreateLayer(t.layers.defaultVectorName.replace('{n}', String(vectorCount)), 'normal', 'vector', activeLayerId);
  };

  const handleDirectAddGroup = () => {
    if (onCreateGroup) {
      onCreateGroup();
      return;
    }
    onCreateLayer(nextGroupName(allLayers, t.layers.defaultGroupName), 'normal', 'group', activeLayerId);
  };

  // Stable tree-coherent descending sort (display: top-to-bottom, each group sits directly above its children)
  const getSortedDescending = () => [...tidyLayerModels(layers).layers].reverse();

  const baseClippingIds = new Set(resolveLayerClipBases(layers).values());

  /** The layer itself or anything inside it (a group's content, nested groups too) */
  const isWithin = (l: LayerModel, rootId: string) => l.id === rootId || ancestorsOf(l).some((a) => a.id === rootId);

  // Unified reorder logic for both Mouse Drop and Touch Drag. A group moves with its content. The
  // new parent is set before the order is sent: the server keeps every group's content right below it.
  const dragIds = useRef<string[]>([]);
  const beginLayerDrag = (id: string) => {
    dragIds.current = selectedLayerIds.size > 1 && selectedLayerIds.has(id) ? [...selectedLayerIds] : [id];
    setDraggedLayerId(id);
  };
  const executeReorder = (fromId: string, toId: string, pos: 'above' | 'below' | 'inside', enterOpenGroup = true, ids: string[] = [fromId]) => {
    const moving = byId.get(fromId);
    const target = byId.get(toId);
    // A group cannot go inside itself
    if (!moving || !target || isWithin(target, fromId)) return;
    // Just below an open group's row is its top layer's place: dropped there, the layer goes in
    const into = pos === 'inside' || (enterOpenGroup && pos === 'below' && target.layerType === 'group'
      && !collapsedGroups.has(target.id) && layers.some((l) => l.parentId === target.id));
    if (ids.length > 1) {
      const selected = filterTopLevelSelectedLayers(layers, ids);
      if (selected.some((l) => isWithin(target, l.id))) return;
      const roots = selected.filter(canMoveRoot);
      if (roots.length !== selected.length) onMoveDenied?.('ownership');
      const multi = planMultiLayerMove(layers, roots.map((l) => l.id), toId, into ? 'inside' : pos);
      if (!multi) return;
      const folder = multi.parentId ? byId.get(multi.parentId) : undefined;
      if (folder && !canAddToFolder(folder)) return onMoveDenied?.('folder');
      if (onReorderMultipleLayers) return onReorderMultipleLayers(multi);
      return applyFallbackMove(roots, multi);
    }
    const plan = planLayerMove(layers, fromId, toId, into ? 'inside' : pos);
    if (!plan) return;
    const parent = plan.parentId ? byId.get(plan.parentId) : undefined;
    if (plan.parentChanges && (!canManage(moving) || (parent && !canAddToFolder(parent)))) return;
    const send = () => onReorderLayer(fromId, plan.sortOrder, plan.ascendingIds);
    if (!plan.parentChanges) return send();
    void Promise.resolve(onUpdateLayerProps?.(fromId, { parentId: plan.parentId })).then(send);
  };

  /** The layers sharing this one's group (or the top level), top first */
  const siblingsOf = (layer: LayerModel) => {
    const parentOf = (l: LayerModel) => (l.parentId && byId.has(l.parentId) ? l.parentId : null);
    return getSortedDescending().filter((l) => parentOf(l) === parentOf(layer));
  };
  // Up / Down buttons: past the next layer in the same group (a group: past its whole content), as in CSP
  const handleMoveOrder = (layer: LayerModel, direction: 'up' | 'down') => {
    const siblings = siblingsOf(layer);
    const i = siblings.findIndex((l) => l.id === layer.id);
    const other = siblings[direction === 'up' ? i - 1 : i + 1];
    if (i < 0 || !other) return;
    executeReorder(layer.id, other.id, direction === 'up' ? 'above' : 'below', false);
  };

  // Desktop HTML5 Drag & Drop handlers
  const canConvertSelection = (ids: string[]) => ids.length > 0 && ids.every(id => {
    const l = byId.get(id);
    if (!l || l.layerType === 'mask' || l.meta?.animation || l.meta?.page || l.meta?.shot || l.meta?.camera || l.meta?.audio || l.meta?.cel?.ref !== undefined) return false;
    for (let p = l.parentId; p; p = byId.get(p)?.parentId ?? null) if (byId.get(p)?.meta?.animation) return false;
    return true;
  });
  const handleDragStart = (e: React.DragEvent, layerId: string) => {
    // While filtering, rows next to each other are not neighbours in the stack: no drag reordering
    if (e.shiftKey || isShiftDragSelectingRef.current || filterActive || isTouchDraggingRef.current) {
      e.preventDefault();
      return;
    }
    beginLayerDrag(layerId);
    e.dataTransfer.effectAllowed = 'copyMove';
    e.dataTransfer.setData('application/x-atelier-layers', JSON.stringify(dragIds.current));
    e.dataTransfer.setData('text/plain', layerId);
  };

  /** Where on a row the pointer is: above / below it, or inside a group (the middle of its row) */
  const rowDropPos = (e: React.DragEvent, targetId: string): 'above' | 'below' | 'inside' => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relY = e.clientY - rect.top;
    const isGroup = layers.find((l) => l.id === targetId)?.layerType === 'group';
    if (isGroup && relY >= rect.height * 0.22 && relY <= rect.height * 0.78) return 'inside';
    return relY < rect.height / 2 ? 'above' : 'below';
  };

  const handleDragOver = (e: React.DragEvent, targetId: string) => {
    e.preventDefault();
    const fileDrag = isFileDrag(e);
    if (fileDrag) {
      e.stopPropagation(); // not the canvas, not the "under every row" spot
      e.dataTransfer.dropEffect = 'copy';
      setFileDropAtEnd(false);
    } else if (!draggedLayerId || draggedLayerId === targetId) return;

    setDragOverLayerId(targetId);
    setDropPosition(rowDropPos(e, targetId));
  };

  const handleDragLeave = () => {
    setDragOverLayerId(null);
    setDropPosition(null);
  };

  const handleDrop = (e: React.DragEvent, targetId: string) => {
    e.preventDefault();
    if (isFileDrag(e)) {
      e.stopPropagation();
      // From the drop itself: the last dragover's state may not have rendered yet
      onImportImages!(readDroppedImages(e.dataTransfer), { layerId: targetId, pos: rowDropPos(e, targetId) });
    } else if (draggedLayerId && draggedLayerId !== targetId && dropPosition && !filterActive) {
      executeReorder(draggedLayerId, targetId, dropPosition, true, dragIds.current);
    }
    setDraggedLayerId(null);
    setDragOverLayerId(null);
    setDropPosition(null);
  };

  const handleDragEnd = () => {
    setDraggedLayerId(null);
    setDragOverLayerId(null);
    setDropPosition(null);
  };

  // Mobile Touch / Pointer Drag Reorder Handler
  const startTouchDrag = (e: React.PointerEvent | PointerEvent, layerId: string) => {
    if (filterActive) return;
    if (isTouchDraggingRef.current) return;
    e.preventDefault();
    isTouchDraggingRef.current = true;
    activeDraggedIdRef.current = layerId;
    activeOverIdRef.current = null;
    activeDropPosRef.current = null;

    beginLayerDrag(layerId);
    setDragOverLayerId(null);
    setDropPosition(null);

    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try {
        navigator.vibrate(35);
      } catch {}
    }

    const timelineTarget = (ev: PointerEvent) => {
      if (!onDropLayersToTimeline) return null;
      const el = panelDoc.elementFromPoint(ev.clientX, ev.clientY);
      const grid = el?.closest<HTMLElement>('[data-timeline-cell]');
      if (!grid) return null;
      const lane = el?.closest<HTMLElement>('[data-cel-lane]');
      const bounds = grid.getBoundingClientRect();
      const row = lane?.getBoundingClientRect() ?? bounds;
      const cell = Number(grid.dataset.timelineCell);
      const origin = bounds.left + Number(grid.dataset.timelineLabel) - grid.scrollLeft;
      const frame = Math.max(0, Math.floor((ev.clientX - origin) / cell));
      return { frame, folderId: lane?.dataset.folderId ?? null, x: origin + frame * cell, y: row.top, height: row.height, copy: ev.altKey };
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId || !isTouchDraggingRef.current || !activeDraggedIdRef.current) return;

      if (listContainerRef.current) {
        const containerRect = listContainerRef.current.getBoundingClientRect();
        const topDist = ev.clientY - containerRect.top;
        const bottomDist = containerRect.bottom - ev.clientY;
        if (topDist < 45 && topDist > -20) {
          listContainerRef.current.scrollTop -= 8;
        } else if (bottomDist < 45 && bottomDist > -20) {
          listContainerRef.current.scrollTop += 8;
        }
      }

      setTouchDrop(timelineTarget(ev));
      const el = panelDoc.elementFromPoint(ev.clientX, ev.clientY);
      const targetCard = el?.closest('[data-layer-id]') as HTMLElement | null;

      if (targetCard) {
        const targetId = targetCard.getAttribute('data-layer-id');
        if (targetId && targetId !== activeDraggedIdRef.current) {
          const rect = targetCard.getBoundingClientRect();
          const relY = ev.clientY - rect.top;
          const isGroup = targetCard.getAttribute('data-is-group') === 'true';

          let pos: 'above' | 'below' | 'inside';
          if (isGroup && relY >= rect.height * 0.22 && relY <= rect.height * 0.78) {
            pos = 'inside';
          } else {
            pos = relY < rect.height / 2 ? 'above' : 'below';
          }

          if (activeOverIdRef.current !== targetId || activeDropPosRef.current !== pos) {
            activeOverIdRef.current = targetId;
            activeDropPosRef.current = pos;
            setDragOverLayerId(targetId);
            setDropPosition(pos);
          }
          return;
        }
      }

      if (activeOverIdRef.current) {
        activeOverIdRef.current = null;
        activeDropPosRef.current = null;
        setDragOverLayerId(null);
        setDropPosition(null);
      }
    };

    const onPointerUp = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const target = ev.type === 'pointerup' && isTouchDraggingRef.current ? timelineTarget(ev) : null;
      setTouchDrop(null);
      if (target) {
        onDropLayersToTimeline?.(dragIds.current, target.folderId, target.frame, target.copy);
      } else if (
        ev.type === 'pointerup' && isTouchDraggingRef.current &&
        activeDraggedIdRef.current &&
        activeOverIdRef.current &&
        activeDropPosRef.current
      ) {
        executeReorder(activeDraggedIdRef.current, activeOverIdRef.current, activeDropPosRef.current, true, dragIds.current);
        if (typeof navigator !== 'undefined' && navigator.vibrate) {
          try {
            navigator.vibrate(25);
          } catch {}
        }
      }

      isTouchDraggingRef.current = false;
      activeDraggedIdRef.current = null;
      activeOverIdRef.current = null;
      activeDropPosRef.current = null;

      setDraggedLayerId(null);
      setDragOverLayerId(null);
      setDropPosition(null);

      panelWin.removeEventListener('pointermove', onPointerMove);
      panelWin.removeEventListener('pointerup', onPointerUp);
      panelWin.removeEventListener('pointercancel', onPointerUp);
    };

    panelWin.addEventListener('pointermove', onPointerMove, { passive: false });
    panelWin.addEventListener('pointerup', onPointerUp);
    panelWin.addEventListener('pointercancel', onPointerUp);
  };

  // Filter out child layers of collapsed groups for display list
  const groupLabel = (g: LayerModel) => (
    <span className="flex min-w-0 items-center gap-1.5">
      {g.meta?.animation ? <Film className="h-3 w-3 text-indigo-400" /> : <Folder className="h-3 w-3 text-amber-400" />}
      <span className="truncate">{g.name}</span>
      {g.meta?.animation && <small className="shrink-0">{t.animation.timeline}</small>}
    </span>
  );
  const allGroups = layers.filter((l) => l.layerType === 'group' && canAddToFolder(l));
  const availableTransferMembers = roomMembers.filter(
    (m) => m.userId !== user?.id && (isOfflineCanvas || m.userId !== LOCAL_ARTIST_USER_ID)
  );

  // Batch Selection helpers
  const handleToggleBatchSelect = (layerId: string) => {
    setSelectedLayerIds((prev) => {
      const next = new Set(prev);
      if (next.has(layerId)) next.delete(layerId);
      else next.add(layerId);
      return next;
    });
  };

  const handleSelectAll = () => {
    if (selectedLayerIds.size === layers.length) {
      setSelectedLayerIds(new Set());
    } else {
      setSelectedLayerIds(new Set(layers.map((l) => l.id)));
    }
  };

  const handleBatchGroupSelected = () => {
    if (selectedLayerIds.size === 0) return;
    onGroupLayers?.(Array.from(selectedLayerIds));
    setSelectedLayerIds(new Set());
    setIsBatchMode(false);
  };

  const applyFallbackMove = async (roots: LayerModel[], plan: MultiLayerMove) => {
    if (!onUpdateLayerProps && plan.parentChangedIds.length) return;
    for (const l of orderLayersForReparenting(allLayers, roots, plan.parentId)) {
      if (plan.parentChangedIds.includes(l.id)) await onUpdateLayerProps?.(l.id, { parentId: plan.parentId });
    }
    await onReorderLayer(roots[0].id, plan.sortOrder, plan.ascendingIds);
  };

  const moveLayersToGroup = async (ids: Iterable<string>, targetGroupId: string | null) => {
    if (readOnly || busyLocked) return;
    if (onMoveLayersToGroup) return onMoveLayersToGroup([...ids], targetGroupId);
    const targetGroup = targetGroupId ? byId.get(targetGroupId) : undefined;
    if (targetGroupId && (!targetGroup || !canAddToFolder(targetGroup))) return;
    const selected = filterTopLevelSelectedLayers(layers, ids);
    const roots = selected.filter(canMoveRoot);
    if (roots.length !== selected.length) onMoveDenied?.('ownership');
    if (!roots.length || (targetGroup && roots.some((l) => isWithin(targetGroup, l.id)))) return;
    const movedIds = new Set(roots.map((l) => l.id));
    const patched = allLayers.map((l) => (movedIds.has(l.id) ? { ...l, parentId: targetGroupId } : l));
    await applyFallbackMove(roots, {
      parentId: targetGroupId, movedRootIds: [...movedIds],
      parentChangedIds: roots.filter((l) => (l.parentId ?? null) !== targetGroupId).map((l) => l.id),
      ascendingIds: computeTidiedAscendingNonMaskIds(patched), sortOrder: 0,
    });
  };

  const handleBatchMoveToGroup = (targetGroupId: string | null) => {
    if (selectedLayerIds.size === 0 || (!onMoveLayersToGroup && !onUpdateLayerProps)) return;
    const ids = Array.from(selectedLayerIds);
    void moveLayersToGroup(ids, targetGroupId);
    setSelectedLayerIds(new Set());
    setIsBatchMode(false);
    setBatchGroupMenuOpen(false);
  };

  /** Shift + left-mouse drag sweeps across rows to multi-select contiguous layers */
  const startShiftDragSelect = (e: React.PointerEvent, startLayerId: string) => {
    const additive = e.ctrlKey || e.metaKey || isBatchMode;
    const baseSelection = additive ? new Set(selectedLayerIds) : new Set<string>();
    const startY = e.clientY;
    let didDrag = false;
    let lastHoverId = startLayerId;
    isShiftDragSelectingRef.current = true;

    const findRowLayerId = (clientX: number, clientY: number): string | null => {
      const direct = panelDoc.elementFromPoint(clientX, clientY)?.closest('[data-layer-id]') as HTMLElement | null;
      if (direct) return direct.getAttribute('data-layer-id');
      const container = listContainerRef.current;
      if (!container) return null;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const clampedX = Math.max(rect.left + 8, Math.min(rect.right - 8, clientX));
      const clampedY = Math.max(rect.top + 4, Math.min(rect.bottom - 4, clientY));
      const fallback = panelDoc.elementFromPoint(clampedX, clampedY)?.closest('[data-layer-id]') as HTMLElement | null;
      return fallback?.getAttribute('data-layer-id') ?? null;
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (!isShiftDragSelectingRef.current) return;
      const container = listContainerRef.current;
      if (container) {
        const rect = container.getBoundingClientRect();
        const topDist = ev.clientY - rect.top;
        const bottomDist = rect.bottom - ev.clientY;
        if (topDist < 36 && topDist > -40) container.scrollTop -= 10;
        else if (bottomDist < 36 && bottomDist > -40) container.scrollTop += 10;
      }

      const hoverId = findRowLayerId(ev.clientX, ev.clientY);
      if (!hoverId) return;
      if (!didDrag && hoverId === startLayerId && Math.abs(ev.clientY - startY) <= 4) return;
      if (!didDrag || hoverId !== lastHoverId) {
        didDrag = true;
        lastHoverId = hoverId;
        setSelectedLayerIds(
          selectLayerRange(visibleDescendingIdsRef.current, startLayerId, hoverId, additive, baseSelection)
        );
      }
    };

    const finish = () => {
      isShiftDragSelectingRef.current = false;
      panelWin.removeEventListener('pointermove', onPointerMove);
      panelWin.removeEventListener('pointerup', finish);
      panelWin.removeEventListener('pointercancel', finish);
      if (didDrag) {
        selectionAnchorIdRef.current = startLayerId;
        suppressNextRowClickRef.current = true;
        window.setTimeout(() => {
          suppressNextRowClickRef.current = false;
        }, 0);
      }
    };

    panelWin.addEventListener('pointermove', onPointerMove);
    panelWin.addEventListener('pointerup', finish);
    panelWin.addEventListener('pointercancel', finish);
  };

  // ---- Shared properties bar (CSP style): every setting acts on the selected layer ----
  // Editing a mask keeps its layer's properties in the bar
  const active = layers.find((l) => l.id === (activeMask?.parentId ?? activeLayerId)) || null;
  const toolbarMergeIds = selectedLayerIds.size ? [...selectedLayerIds] : activeLayerId ? [activeLayerId] : [];
  const toolbarMerge = mergePresentation(toolbarMergeIds);
  const activeLayerMask = active ? maskOf.get(active.id) : undefined;
  const activeIsOwner = Boolean(active && user?.id === active.ownerId);
  const canEditActive = Boolean(!busyLocked && !readOnly && active && (isOfflineCanvas || activeIsOwner));
  const paletteTargets = selectedLayerIds.size > 1
    ? Array.from(selectedLayerIds).map((id) => byId.get(id)).filter((layer): layer is LayerModel => Boolean(layer))
    : active ? [active] : [];
  const canSyncPalette = Boolean(onUpdateLayerProps && !busyLocked && !readOnly && paletteTargets.length
    && (isOfflineCanvas || paletteTargets.every((layer) => user?.id === layer.ownerId)));
  const changePaletteColor = (color: string | null | undefined, scope: ColorScope) => {
    if (scope === 'local') {
      onChangeLocalPaletteColor(paletteTargets.map((layer) => layer.id), color);
    } else if (canSyncPalette && color !== undefined) {
      for (const layer of paletteTargets) void onUpdateLayerProps?.(layer.id, { meta: { ...layer.meta, paletteColor: color } });
    }
  };
  const activeIsGroup = active?.layerType === 'group';
  const activeIsAdjustment = active?.layerType === 'adjustment';
  const descending = getSortedDescending();
  // Up / down move within the layer's own group
  const activeSiblings = active ? siblingsOf(active) : [];
  const activeIndex = active ? activeSiblings.findIndex((l) => l.id === active.id) : -1;
  const canMoveActive = Boolean(!busyLocked && !readOnly && active && (isOfflineCanvas || activeIsOwner || isAdmin || active.isPublic || !active.ownerId));
  // A group goes with its content: something has to be left
  const canDeleteActive = Boolean(!busyLocked && !readOnly && active && (activeIsOwner || isAdmin) && layers.some((l) => !isWithin(l, active.id)));
  const blendGroups = getLocalizedBlendModeGroups(t);
  const blendLabel = (mode: BlendMode) => {
    for (const grp of blendGroups) {
      const found = grp.items.find((item) => item.value === mode);
      if (found) return found.label;
    }
    return mode;
  };
  // Hover the blend mode menu and turn the wheel to step through the modes (no need to open it)
  const blendWheelRef = useRef({ modes: [] as BlendMode[], current: 'normal' as BlendMode, pick: null as ((mode: BlendMode) => void) | null, acc: 0, detach: null as (() => void) | null });
  blendWheelRef.current.modes = blendGroups.flatMap((grp) => grp.items.map((item) => item.value as BlendMode));
  blendWheelRef.current.current = active?.blendMode ?? 'normal';
  blendWheelRef.current.pick = canEditActive && active && onUpdateLayerProps
    ? (mode) => onUpdateLayerProps(active.id, { blendMode: mode })
    : null;
  // Callback ref: the menu can mount after the panel (collapsed sections, docking)
  const blendSelectRef = useCallback((el: HTMLSelectElement | null) => {
    const prev = blendWheelRef.current.detach;
    blendWheelRef.current.detach = null;
    prev?.();
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const state = blendWheelRef.current;
      if (!state.pick || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      const delta = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
      // A mouse notch (~100) is one step; a touchpad's small deltas add up
      state.acc = Math.abs(delta) >= 50 ? Math.sign(delta) * 50 : state.acc + delta;
      if (Math.abs(state.acc) < 50) return;
      const step = Math.sign(state.acc);
      state.acc = 0;
      const index = state.modes.indexOf(state.current);
      const next = state.modes[Math.max(0, Math.min(state.modes.length - 1, (index < 0 ? 0 : index) + step))];
      if (next && next !== state.current) {
        state.current = next;
        state.pick(next);
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    blendWheelRef.current.detach = () => el.removeEventListener('wheel', onWheel);
  }, []);
  const searchShortcut = (() => {
    const shortcuts = ShortcutManager.getInstance();
    return shortcuts.getDisplayLabel(shortcuts.getComboForAction('action_layer_search'));
  })();
  const filterTypeLabels: Record<LayerFilterType, string> = {
    raster: t.layerSearch.typeRaster,
    vector: t.layerSearch.typeVector,
    text: t.layerSearch.typeText,
    folder: t.layerSearch.typeFolder,
    adjustment: t.layerSearch.typeAdjustment,
  };
  const filterTypeIcons: Record<LayerFilterType, React.ReactNode> = {
    raster: <Square className="h-2.5 w-2.5" aria-hidden />,
    vector: <Spline className="h-2.5 w-2.5" aria-hidden />,
    text: <TypeIcon className="h-2.5 w-2.5" aria-hidden />,
    folder: <Folder className="h-2.5 w-2.5" aria-hidden />,
    adjustment: <SlidersHorizontal className="h-2.5 w-2.5" aria-hidden />,
  };
  const iconBtn = (on: boolean, extra = '') =>
    `atelier-icon-btn h-6 w-6 shrink-0 border ${
      on ? 'border-transparent' : 'border-neutral-700/70'
    } ${extra}`;
  const drawCtx = { user, isGuest, isCanvasViewer: Boolean(isReadOnly) };
  const hasDrawableLayer = !isOfflineCanvas && hasAnyDrawableLayerForUser(allLayers, drawCtx);
  const guidance = isOfflineCanvas ? null : getLayerDrawGuidanceState({
    layers: allLayers,
    activeLayerId,
    user,
    isGuest,
    isCanvasViewer: Boolean(isReadOnly),
    canCreateLayer,
  });
  const guidanceMessage = (() => {
    switch (guidance?.kind) {
      case 'guest_login_required':
        return t.layers.guidanceGuest;
      case 'viewer_readonly':
        return t.layers.guidanceViewer;
      case 'claim_public_layer':
        return t.layers.guidanceClaimPublic;
      case 'switch_to_drawable':
        if (guidance.reason === 'locked') return t.layers.guidanceLocked;
        if (guidance.reason === 'group') return t.layers.guidanceGroup;
        if (guidance.reason === 'other_owner') return t.layers.guidanceOtherOwner;
        return t.layers.guidanceNotDrawable;
      case 'create_my_layer':
        return t.layers.guidanceNoDrawable;
      default:
        return '';
    }
  })();

  return (
    <div
      ref={panelRoot}
      onPointerDownCapture={() => { suppressDismissClick.current = false; }}
      onClickCapture={(e) => {
        if (suppressDismissClick.current && e.detail > 0) {
          suppressDismissClick.current = false;
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      data-busy-locked={busyLocked ? 'true' : undefined}
      aria-busy={busyLocked || undefined}
      inert={busyLocked || undefined}
      className={`relative flex h-full w-full min-w-0 select-none flex-col bg-atelier-panel text-xs ${busyLocked ? 'pointer-events-none opacity-60' : ''}`}
    >
      {/* 1. CSP-style compact layer properties & action bars */}
      {!isOfflineCanvas && folderAccess && <FolderAccessPanel access={folderAccess} layers={layers} active={active} userId={user?.id} />}
      <div className="shrink-0 space-y-1 border-b border-atelier-border px-2 py-1.5" aria-label={t.layers.title}>
        {/* Row 1: Blend mode + CSP checkered opacity bar + % */}
        <div className="flex items-center gap-1.5">
          <LayerPaletteColorControl
            key={`palette-${active?.id ?? 'none'}`}
            labels={t.layers.colors}
            color={active ? paletteColorOf(active.id) : null}
            personalColor={active && !isOfflineCanvas ? paletteColorOf(active.id, 'personal') : null}
            sharedColor={active ? paletteColorOf(active.id, 'shared') : null}
            disabled={!paletteTargets.length || (isOfflineCanvas && !canSyncPalette)}
            isOffline={isOfflineCanvas}
            mode={displayMode}
            canSync={canSyncPalette}
            onChangeMode={onChangePaletteColorMode}
            onChangeColor={changePaletteColor}
          />
          <label className="sr-only" htmlFor="layer-blend">{t.layers.blendMode}</label>
          <select
            ref={blendSelectRef}
            id="layer-blend"
            value={active?.blendMode ?? 'normal'}
            disabled={!canEditActive}
            onChange={(e) => active && onUpdateLayerProps?.(active.id, { blendMode: e.target.value as BlendMode })}
            title={t.layers.blendMode}
            className="atelier-field h-6 min-w-0 flex-1 px-1.5 text-[11px] disabled:opacity-50"
          >
            {blendGroups.map((grp) => (
              <optgroup key={grp.category} label={grp.category}>
                {grp.items.map((item) => (
                  <option key={item.value} value={item.value}>{item.label}</option>
                ))}
              </optgroup>
            ))}
          </select>
          <LayerOpacityRange
            disabled={!canEditActive}
            opacity={active?.opacity ?? 1}
            ariaLabel={t.layers.opacityAria}
            onChange={(next) => active && onUpdateLayerProps?.(active.id, { opacity: next })}
          />
          <LayerOpacityStepper
            key={`opacity-${active?.id ?? 'none'}`}
            disabled={!canEditActive || !onUpdateLayerProps}
            opacity={active?.opacity ?? 1}
            labels={t.layers}
            onChange={(next) => active && onUpdateLayerProps?.(active.id, { opacity: next })}
          />
        </div>

        {/* Row 2: Compact icon-only layer attribute, mask & ownership toggles */}
        <div className="flex flex-wrap items-center gap-0.5">
          <button type="button" data-testid="layer-open-properties" disabled={!active} onClick={onOpenProperties}
            aria-pressed={Boolean(active && (hasActiveLayerEffects(active.meta?.effects) || active.screentoneEnabled || tintOf(active.id).config || normalizeLayerFilterMasks(active.meta?.filterMasks).some((m) => m.enabled)))}
            title={t.layers.properties.title} aria-label={t.layers.properties.title}
            className={iconBtn(Boolean(active && hasActiveLayerEffects(active.meta?.effects)))}>
            <SwatchBook className="h-3.5 w-3.5" />
          </button>
          <button type="button" disabled={!canEditActive} aria-pressed={Boolean(active?.clipToBelow)}
            onClick={() => active && onUpdateLayerProps?.(active.id, { clipToBelow: !active.clipToBelow })}
            title={t.layers.clippingMaskTooltip} aria-label={t.layers.clippingMask} className={iconBtn(Boolean(active?.clipToBelow))}>
            <CornerDownRight className="h-3.5 w-3.5" />
          </button>
          {onToggleReferenceLayer && (
            <button type="button" disabled={!active || activeIsAdjustment}
              aria-pressed={Boolean(active && referenceLayerIds?.includes(active.id))}
              onClick={() => active && onToggleReferenceLayer(active.id)}
              title={Boolean(active && referenceLayerIds?.includes(active.id)) ? t.layers.clearReferenceLayer : t.layers.setReferenceLayer}
              aria-label={Boolean(active && referenceLayerIds?.includes(active.id)) ? t.layers.clearReferenceLayer : t.layers.setReferenceLayer}
              className={iconBtn(Boolean(active && referenceLayerIds?.includes(active.id)))}>
              <Lightbulb className="h-3.5 w-3.5" />
            </button>
          )}
          <button type="button" disabled={!canEditActive || activeIsGroup || activeIsAdjustment} aria-pressed={!activeIsAdjustment && Boolean(active?.alphaLocked)}
            onClick={() => active && !activeIsAdjustment && onUpdateLayerProps?.(active.id, { alphaLocked: !active.alphaLocked })}
            title={t.layers.lockAlphaTooltip} aria-label={t.layers.lockAlpha} className={iconBtn(!activeIsAdjustment && Boolean(active?.alphaLocked))}>
            <AlphaLockIcon />
          </button>
          <button type="button" disabled={readOnly || !active || !(isOfflineCanvas || activeIsOwner || isAdmin)} aria-pressed={Boolean(active?.isLocked)}
            onClick={() => active && onToggleLock(active)} title={t.layers.lockLayerTooltip} aria-label={t.layers.lockLayerTooltip} className={iconBtn(Boolean(active?.isLocked))}>
            <Lock className="h-3.5 w-3.5" />
          </button>
          {!activeIsGroup && allGroups.length > 0 && canEditActive && active && (
            <div className="relative">
              <button type="button" aria-pressed={Boolean(active.parentId)}
                onClick={() => setGroupSelectLayerId(groupSelectLayerId === active.id ? null : active.id)}
                title={active.parentId ? t.layers.manageGroupTooltip : t.layers.addToGroup}
                aria-label={active.parentId ? t.layers.manageGroupTooltip : t.layers.addToGroup}
                className={iconBtn(Boolean(active.parentId))}>
                <Folder className="h-3.5 w-3.5" />
              </button>
              {groupSelectLayerId === active.id && (
                <div className="absolute left-0 top-7 z-50 w-44 atelier-popover atelier-menu-in p-1.5">
                  {active.parentId && (
                    <button type="button" onClick={() => { void moveLayersToGroup([active.id], null); setGroupSelectLayerId(null); }}
                      className="w-full rounded px-2 py-1 text-left text-[11px] text-rose-300 hover:bg-neutral-800">{t.layers.removeFromGroup}</button>
                  )}
                  {allGroups.map((g) => (
                    <button key={g.id} type="button" onClick={() => { void moveLayersToGroup([active.id], g.id); setGroupSelectLayerId(null); }}
                      className={`flex w-full items-center justify-between rounded px-2 py-1 text-left text-[11px] ${active.parentId === g.id ? 'bg-indigo-600 text-white' : 'text-neutral-200 hover:bg-neutral-800'}`}>
                      {groupLabel(g)}{active.parentId === g.id && <Check className="h-3 w-3" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {active && canEditActive && active.layerType !== 'text' && active.meta?.cel?.ref === undefined && (activeLayerMask ? (
            <>
              <span aria-hidden className="mx-0.5 h-3.5 w-px bg-neutral-700/70" />
              <button type="button" aria-pressed={activeLayerMask.isVisible}
                onClick={() => onUpdateLayerProps?.(activeLayerMask.id, { isVisible: !activeLayerMask.isVisible })}
                title={activeLayerMask.isVisible ? t.layers.maskDisableTooltip : t.layers.maskEnableTooltip}
                aria-label={activeLayerMask.isVisible ? t.layers.mask : t.layers.maskDisabled}
                className={iconBtn(activeLayerMask.isVisible)}>
                <MaskIcon />
              </button>
              <button type="button" aria-pressed={Boolean(activeLayerMask.meta?.maskInverted)}
                onClick={() => onUpdateLayerProps?.(activeLayerMask.id, { meta: { ...activeLayerMask.meta, maskInverted: !activeLayerMask.meta?.maskInverted } })}
                title={activeLayerMask.meta?.maskInverted ? t.layers.maskInvertActiveTooltip : t.layers.maskInvertInactiveTooltip}
                aria-label={t.layers.maskInvert}
                className={iconBtn(Boolean(activeLayerMask.meta?.maskInverted))}>
                <MaskInvertIcon />
              </button>
              <button type="button" aria-pressed={Boolean(activeMask)}
                onClick={() => onSelectLayer(activeMask ? active.id : activeLayerMask.id)}
                title={activeMask ? t.layers.maskEditLayerTooltip : t.layers.maskEditMaskTooltip}
                aria-label={activeMask ? t.layers.maskEditing : t.layers.maskEdit}
                className={iconBtn(Boolean(activeMask))}>
                <Edit2 className="h-3 w-3" />
              </button>
              <button type="button" onClick={async () => {
                if (!(await atelierConfirm(t.layers.maskDeleteConfirm, { tone: 'danger', targetWindow: panelWin }))) return;
                onSelectLayer(active.id);
                onDeleteLayer(activeLayerMask.id);
              }}
                title={t.layers.maskDelete} aria-label={t.layers.maskDelete} className={iconBtn(false, 'hover:!text-rose-400')}>
                <X className="h-3 w-3" />
              </button>
            </>
          ) : onAddMask && (
            <button type="button" onClick={() => onAddMask(active.id)}
              title={t.layers.maskAddTooltip} aria-label={t.layers.maskAdd} className={iconBtn(false)}>
              <MaskIcon />
            </button>
          ))}

          {/* Ownership icons: compact CSP style instead of full-width banners */}
          <div className="ml-auto flex items-center gap-0.5">
            {layerCompsSlot}
            <button type="button" data-testid="layer-search-toggle" onClick={toggleSearch}
              aria-pressed={searchOpen} aria-expanded={searchOpen}
              title={searchShortcut ? `${t.layerSearch.toggle} (${searchShortcut})` : t.layerSearch.toggle}
              aria-label={t.layerSearch.toggle} className={iconBtn(searchOpen || filterActive)}>
              <Search className="h-3.5 w-3.5" />
            </button>
            {!isOfflineCanvas && active && !activeIsOwner && (active.isPublic || !active.ownerId) && !readOnly && (
              <button type="button" onClick={() => onClaimLayer(active.id, false)} title={t.layers.claimTooltip} aria-label={t.layers.claim}
                className={iconBtn(false, '!border-emerald-500/40 !text-emerald-400 hover:!bg-emerald-500/15')}>
                <HandMetal className="h-3.5 w-3.5" />
              </button>
            )}
            {!isOfflineCanvas && active && !activeIsOwner && !active.isPublic && active.ownerId && isAdmin && !readOnly && (
              <button type="button" onClick={() => setForceClaimTarget(active)} title={t.layers.adminForceClaim} aria-label={t.layers.adminForceClaim}
                className={iconBtn(false, '!border-amber-500/45 !text-amber-400 hover:!bg-amber-500/15')}>
                <ShieldAlert className="h-3.5 w-3.5" />
              </button>
            )}
            {!isOfflineCanvas && active && activeIsOwner && !readOnly && (
              <button type="button" onClick={async () => {
                if (await atelierConfirm(t.layers.releaseConfirm.replace('{name}', active.name), { targetWindow: panelWin })) onReleaseLayer(active.id);
              }}
                title={t.layers.releaseTooltip} aria-label={t.layers.release} className={iconBtn(false)}>
                <Unlock className="h-3.5 w-3.5" />
              </button>
            )}
            {!isOfflineCanvas && active && (activeIsOwner || isAdmin) && !readOnly && onTransferLayer && (
              <div className="relative">
                <button ref={transferBtnRef} type="button" onClick={() => setTransferLayerId(transferLayerId === active.id ? null : active.id)}
                  title={t.layers.transferTooltip} aria-label={t.layers.transfer} className={iconBtn(transferLayerId === active.id)}>
                  <UserCheck className="h-3.5 w-3.5" />
                </button>
                {transferLayerId === active.id && typeof document !== 'undefined' && createPortal(
                  <div data-popover-portal="true" role="menu" ref={transferPos.setPopoverEl} style={{ top: transferPos.top, left: transferPos.left, maxHeight: transferPos.maxHeight }}
                    className="fixed z-[95] w-52 max-w-[calc(100vw-16px)] overflow-y-auto atelier-popover atelier-menu-in p-1.5">
                    {availableTransferMembers.length === 0 ? (
                      <div className="py-2 text-center text-[11px] text-neutral-500">{t.layers.noOtherMembers}</div>
                    ) : availableTransferMembers.map((m) => (
                      <button key={m.userId} type="button"
                        onClick={async () => {
                          const message = t.layers.transferConfirm.replace('{name}', active.name).replace('{target}', m.displayName);
                          if (!(await atelierConfirm(message, { targetWindow: panelWin }))) return;
                          onTransferLayer(active.id, m.userId);
                          setTransferLayerId(null);
                        }}
                        className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-[11px] text-neutral-200 hover:bg-neutral-800">
                        <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: getUserColor(m.userId).hex }} />
                        <span className="truncate">{m.displayName}</span>
                      </button>
                    ))}
                  </div>,
                  panelDoc.body
                )}
              </div>
            )}
          </div>
        </div>

        {/* Row 3: Layer creation and stack commands */}
        {!readOnly && (
          <div className="flex flex-wrap items-center gap-0.5 border-t border-neutral-800/60 pt-1">
            <button type="button" data-testid="layer-add-raster" disabled={busyLocked} onClick={handleDirectAddRaster} title={t.layers.addRaster} aria-label={t.layers.addRaster}
              className="atelier-icon-btn h-6 w-6 disabled:opacity-40"><Plus className="h-3.5 w-3.5" /></button>
            <button type="button" data-testid="layer-add-vector" disabled={busyLocked} onClick={handleDirectAddVector} title={t.layers.addVector} aria-label={t.layers.addVector}
              className="atelier-icon-btn h-6 w-6 disabled:opacity-40"><Spline className="h-3.5 w-3.5" /></button>
            <button type="button" data-testid="layer-add-group" disabled={busyLocked} onClick={handleDirectAddGroup} title={t.layers.addGroup} aria-label={t.layers.addGroup}
              className="atelier-icon-btn h-6 w-6 disabled:opacity-40"><FolderPlus className="h-3.5 w-3.5" /></button>
            {canCreateLayer && onCreateAnimationFolder && (
              <button type="button" data-testid="layer-add-animation-folder" disabled={busyLocked} onClick={onCreateAnimationFolder}
                title={t.layers.addAnimationFolder} aria-label={t.layers.addAnimationFolder}
                className="atelier-icon-btn h-6 w-6 text-indigo-400 disabled:opacity-40"><Film className="h-3.5 w-3.5" /></button>
            )}
            {canCreateLayer && onCreate3DLayer && (
              <button type="button" data-testid="layer-add-3d" disabled={busyLocked} onClick={onCreate3DLayer} title={t.layers.add3DLayer} aria-label={t.layers.add3DLayer}
                className="atelier-icon-btn h-6 w-6 text-indigo-400 disabled:opacity-40"><Box className="h-3.5 w-3.5" /></button>
            )}
            {canCreateLayer && onImportMedia && (
              <button type="button" data-testid="layer-import-media" disabled={busyLocked} onClick={onImportMedia}
                title={t.layers.importMedia} aria-label={t.layers.importMedia}
                className="atelier-icon-btn h-6 w-6 text-sky-400 disabled:opacity-40">
                <ImagePlus className="h-3.5 w-3.5" />
              </button>
            )}
            {canCreateLayer && onCreateAdjustmentLayer && (
              <>
                <button ref={adjustmentBtnRef} type="button" disabled={busyLocked} onClick={() => setAdjustmentMenuOpen((open) => !open)}
                  data-testid="layer-add-adjustment" aria-haspopup="menu" aria-expanded={showAdjustmentMenu}
                  title={t.layers.adjustment.add} aria-label={t.layers.adjustment.add}
                  className="atelier-icon-btn h-6 w-6 disabled:opacity-40">
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                </button>
                {showAdjustmentMenu && typeof document !== 'undefined' && createPortal(
                  <div data-popover-portal="true" ref={adjustmentPos.setPopoverEl} role="menu" aria-label={t.layers.adjustment.add}
                    style={{ top: adjustmentPos.top, left: adjustmentPos.left, maxHeight: adjustmentPos.maxHeight }}
                    className="fixed z-[95] w-52 max-w-[calc(100vw-16px)] overflow-y-auto overscroll-contain atelier-popover atelier-menu-in p-1">
                    {ADJUSTMENT_KINDS.map((kind) => {
                      const Icon = ADJUSTMENT_KIND_ICONS[kind];
                      return <MenuItem key={kind} testId={`adjustment-kind-${kind}`} label={t.layers.adjustment.kinds[kind]}
                        icon={<Icon aria-hidden className="h-3.5 w-3.5 shrink-0 text-neutral-400" />}
                        onClick={() => { setAdjustmentMenuOpen(false); onCreateAdjustmentLayer(kind); }} />;
                    })}
                  </div>,
                  panelDoc.body
                )}
              </>
            )}
            {!isOfflineCanvas && onRequestCreateMyLayer && (
              <button type="button" onClick={onRequestCreateMyLayer} title={t.layers.myLayer} aria-label={t.layers.myLayer}
                className={`atelier-icon-btn h-6 w-6 ${!hasDrawableLayer ? 'ring-1 ring-indigo-400 text-indigo-300' : ''}`}>
                <UserPlus className="h-3.5 w-3.5" />
              </button>
            )}
            {onMergeLayers && (
              <button type="button" disabled={Boolean(toolbarMerge.disabledReason)}
                onClick={() => onMergeLayers(toolbarMergeIds)}
                title={toolbarMerge.disabledReason || toolbarMerge.label}
                aria-label={toolbarMerge.label}
                className="atelier-icon-btn h-6 w-6">
                <MergeDownIcon />
              </button>
            )}
            <button type="button" onClick={() => { setIsBatchMode(!isBatchMode); if (isBatchMode) setSelectedLayerIds(new Set()); }}
              aria-pressed={isBatchMode} title={t.layers.batchModeTooltip} aria-label={t.layers.batchMode} className="atelier-icon-btn h-6 w-6">
              <CheckSquare className="h-3.5 w-3.5" />
            </button>
            <div className="ml-auto flex items-center gap-0.5">
              <button type="button" disabled={!canMoveActive || activeIndex <= 0} onClick={() => active && handleMoveOrder(active, 'up')}
                title={t.layers.moveUp} aria-label={t.layers.moveUp} className="atelier-icon-btn h-6 w-6"><ArrowUp className="h-3.5 w-3.5" /></button>
              <button type="button" disabled={!canMoveActive || activeIndex < 0 || activeIndex >= activeSiblings.length - 1} onClick={() => active && handleMoveOrder(active, 'down')}
                title={t.layers.moveDown} aria-label={t.layers.moveDown} className="atelier-icon-btn h-6 w-6"><ArrowDown className="h-3.5 w-3.5" /></button>
              {onClearLayer && (
                <button type="button" data-testid="layer-clear-content" onClick={() => onClearLayer()}
                  title={hasSelection ? t.layers.clearSelectionContent : t.layers.clearContentTooltip}
                  aria-label={hasSelection ? t.layers.clearSelectionContent : t.layers.clearContentTooltip}
                  className="atelier-icon-btn h-6 w-6 text-sky-300"><Eraser className="h-3.5 w-3.5" /></button>
              )}
              <button type="button" disabled={!canDeleteActive}
                onClick={async () => {
                  if (active && await atelierConfirm(t.layers.deleteConfirm, { tone: 'danger', targetWindow: panelWin })) onDeleteLayer(active.id);
                }}
                title={t.layers.deleteLayer} aria-label={t.layers.deleteLayer} className="atelier-icon-btn h-6 w-6 hover:!text-rose-400">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

      </div>

      {/* Drawability guidance banner: one-click switch / safe claim / create layer / sign-in */}
      {guidance && guidance.kind !== 'none' && guidance.kind !== 'drawable' && (
        <div
          role="status"
          data-layer-draw-guidance={guidance.kind}
          data-layer-guidance-reason={guidance.reason ?? ''}
          className="flex shrink-0 flex-col gap-1.5 border-b border-atelier-border bg-amber-500/10 px-2 py-1.5 text-[11px] text-amber-100"
        >
          <span className="leading-snug text-amber-100/95">{guidanceMessage}</span>
          <div className="flex flex-wrap items-center gap-1">
            {guidance.kind === 'guest_login_required' && onOpenAuth && (
              <button
                type="button"
                data-layer-guidance-action="login"
                onClick={onOpenAuth}
                className="rounded border border-indigo-400/50 bg-indigo-500/20 px-2 py-0.5 text-[11px] font-medium text-indigo-100 hover:bg-indigo-500/35"
              >
                {t.layers.guidanceLoginBtn}
              </button>
            )}
            {guidance.kind === 'claim_public_layer' && guidance.claimTargetLayerId && (
              <button
                type="button"
                data-layer-guidance-action="claim"
                onClick={() => onClaimLayer(guidance.claimTargetLayerId!, false)}
                className="rounded border border-emerald-400/50 bg-emerald-500/20 px-2 py-0.5 text-[11px] font-medium text-emerald-100 hover:bg-emerald-500/35"
              >
                {t.layers.guidanceClaimBtn}
              </button>
            )}
            {guidance.switchTargetLayerId && (
              <button
                type="button"
                data-layer-guidance-action="switch"
                onClick={() => onSelectLayer(guidance.switchTargetLayerId!)}
                className="rounded border border-cyan-400/50 bg-cyan-500/20 px-2 py-0.5 text-[11px] font-medium text-cyan-100 hover:bg-cyan-500/35"
              >
                {t.layers.guidanceSwitchBtn.replace('{name}', guidance.switchTargetLayerName || '')}
              </button>
            )}
            {guidance.kind === 'create_my_layer' && guidance.canCreateLayer && (
              <button
                type="button"
                data-layer-guidance-action="create"
                onClick={() => (onRequestCreateMyLayer ? onRequestCreateMyLayer() : handleDirectAddRaster())}
                className="rounded border border-indigo-400/50 bg-indigo-500/20 px-2 py-0.5 text-[11px] font-medium text-indigo-100 hover:bg-indigo-500/35"
              >
                {t.layers.guidanceCreateMyLayerBtn}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Batch mode bar */}
      {(isBatchMode || selectedLayerIds.size > 0) && (
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-atelier-border bg-amber-950/30 px-2 py-1">
          <button type="button" onClick={handleSelectAll} className="rounded border border-neutral-700 px-2 py-0.5 text-[11px] text-neutral-200 hover:bg-neutral-800">
            {selectedLayerIds.size === layers.length ? t.layers.deselectAll : t.layers.selectAll}
          </button>
          <span className="text-[11px] font-semibold text-amber-300">{t.layers.selectedCount.replace('{count}', String(selectedLayerIds.size))}</span>
          <div className="relative ml-auto flex flex-wrap items-center gap-1">
            {onOpenAlign && (
              <button type="button" disabled={selectedLayerIds.size === 0} onClick={() => onOpenAlign()}
                className="rounded border border-indigo-500/60 bg-indigo-500/20 px-2 py-0.5 text-[11px] font-medium text-indigo-200 disabled:opacity-40">
                {t.align.title}
              </button>
            )}
            {onConvertLayers && <button type="button" data-testid="layer-batch-to-anim" className="rounded bg-indigo-950 px-2 py-1 text-xs text-indigo-200 disabled:opacity-40"
              disabled={busyLocked || !canConvertSelection([...selectedLayerIds])} onClick={() => onConvertLayers([...selectedLayerIds])}>{t.celWorkflow.convert}</button>}
            {onBatchRename && <button type="button" data-testid="layer-batch-rename" className="rounded bg-neutral-800 px-2 py-1 text-xs disabled:opacity-40"
              disabled={busyLocked || !selectedLayerIds.size} onClick={() => onBatchRename([...selectedLayerIds])}>{t.celWorkflow.rename}</button>}
            {onClearLayer && (
              <button type="button" data-testid="layer-batch-clear-content" disabled={!selectedLayerIds.size} onClick={() => onClearLayer()}
                className="flex items-center gap-1 rounded border border-sky-500/50 px-2 py-0.5 text-[11px] text-sky-200 disabled:opacity-40">
                <Eraser className="h-3.5 w-3.5" />{hasSelection ? t.layers.clearSelectionContent : t.layers.clearContent}
              </button>
            )}
            <button type="button" disabled={selectedLayerIds.size === 0} onClick={handleBatchGroupSelected}
              className="rounded bg-amber-600 px-2 py-0.5 text-[11px] font-semibold text-white disabled:opacity-40">{t.layers.batchGroup}</button>
            {allGroups.length > 0 && (
              <button ref={batchGroupBtnRef} type="button" disabled={selectedLayerIds.size === 0} onClick={() => setBatchGroupMenuOpen(!batchGroupMenuOpen)}
                className="rounded border border-neutral-700 px-2 py-0.5 text-[11px] text-neutral-200 disabled:opacity-40">{t.layers.batchAddToGroup} ▾</button>
            )}
            <button type="button" disabled={selectedLayerIds.size === 0} onClick={() => handleBatchMoveToGroup(null)}
              className="rounded border border-neutral-700 px-2 py-0.5 text-[11px] text-rose-300 disabled:opacity-40">{t.layers.batchRemoveFromGroup}</button>
            {batchGroupMenuOpen && typeof document !== 'undefined' && createPortal(
              <div data-popover-portal="true" role="menu" data-testid="layer-batch-group-menu" ref={batchGroupPos.setPopoverEl} style={{ top: batchGroupPos.top, left: batchGroupPos.left, maxHeight: batchGroupPos.maxHeight }}
                className="fixed z-[95] w-44 max-w-[calc(100vw-16px)] overflow-y-auto atelier-popover atelier-menu-in p-1">
                {allGroups.map((g) => (
                  <button key={g.id} type="button" role="menuitem" data-testid={`batch-group-option-${g.id}`}
                    disabled={selectedLayerIds.has(g.id) || ancestorsOf(g).some((a) => selectedLayerIds.has(a.id))}
                    onClick={() => handleBatchMoveToGroup(g.id)}
                    className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-[11px] text-neutral-200 hover:bg-neutral-800">
                    {groupLabel(g)}
                  </button>
                ))}
              </div>,
              panelDoc.body
            )}
          </div>
        </div>
      )}

      {/* Slim hint only when no public/owned layer exists yet in collaborative session */}
      {!isOfflineCanvas && layers.length > 0 && !hasDrawableLayer && !readOnly && (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-atelier-border bg-indigo-950/30 px-2 py-1 text-[10px] text-indigo-300">
          <Sparkles className="h-3 w-3 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{t.layers.empty}</span>
          <button type="button" onClick={handleDirectAddRaster}
            className="rounded bg-indigo-600 px-1.5 py-0.5 font-semibold text-white hover:bg-indigo-500">{t.layers.addLayer}</button>
        </div>
      )}

      {/* 圖層搜尋列: name search, filter chips, match count and one-click clear */}
      <OverlayPresence open={searchOpen} kind="popover">
        <div className="atelier-layer-search shrink-0 space-y-1 border-b border-atelier-border bg-neutral-950/35 px-2 py-1.5"
          data-testid="layer-search-bar" role="search" aria-label={t.layerSearch.title}>
          <div className="flex min-w-0 items-center gap-1">
            <div className="relative min-w-0 flex-1">
              <Search aria-hidden className="pointer-events-none absolute left-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-neutral-500" />
              <input ref={searchInputRef} type="search" data-testid="layer-search-input" value={layerFilter.query}
                placeholder={t.layerSearch.placeholder} aria-label={t.layerSearch.placeholder} spellCheck={false}
                onChange={(e) => setFilterPatch({ query: e.target.value })}
                onKeyDown={(e) => {
                  const shortcuts = ShortcutManager.getInstance();
                  if (shortcuts.matchesEvent(shortcuts.getComboForAction('action_layer_search'), e.nativeEvent)) {
                    // The canvas shortcuts skip text fields, so the toggle is handled here too
                    e.preventDefault();
                    closeSearch();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (layerFilter.query) setFilterPatch({ query: '' });
                    else closeSearch();
                  } else if (e.key === 'Enter' && filterActive) {
                    // Enter picks the top match
                    const first = descending.find((layer) => filterResult.matchIds.has(layer.id));
                    if (first) onSelectLayer(first.id);
                  }
                }}
                className="h-6 w-full min-w-0 rounded-md border border-neutral-700/80 bg-neutral-900/80 pl-6 pr-1.5 text-[11px] text-neutral-100 outline-none placeholder:text-neutral-500 focus:border-indigo-400/80" />
            </div>
            <span data-testid="layer-search-count" aria-live="polite"
              aria-label={t.layerSearch.matchCountAria.replace('{count}', String(filterResult.matchCount)).replace('{total}', String(filterResult.totalCount))}
              className={`shrink-0 tabular-nums text-[10px] ${filterActive ? 'text-indigo-200' : 'text-neutral-500'}`}>
              {t.layerSearch.matchCount.replace('{count}', String(filterResult.matchCount)).replace('{total}', String(filterResult.totalCount))}
            </span>
            {filterActive && (
              <span data-testid="layer-search-drag-locked" title={t.layerSearch.dragLocked} aria-label={t.layerSearch.dragLocked} className="shrink-0 text-amber-300/80">
                <Lock className="h-3 w-3" />
              </span>
            )}
            <button type="button" data-testid="layer-search-clear" disabled={!filterActive} onClick={() => setLayerFilter(EMPTY_LAYER_FILTER)}
              title={t.layerSearch.clearAll} aria-label={t.layerSearch.clearAll}
              className="h-6 shrink-0 rounded-md border border-neutral-700/80 px-1.5 text-[10px] text-neutral-300 transition enabled:hover:bg-neutral-800 disabled:opacity-40">
              {t.layerSearch.clear}
            </button>
            <button type="button" onClick={closeSearch} title={t.layerSearch.close} aria-label={t.layerSearch.close} className="atelier-icon-btn h-6 w-6 shrink-0">
              <X className="h-3 w-3" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t.layerSearch.toggle}>
            <LayerFilterChip testId="layer-filter-visible" on={layerFilter.visibleOnly} label={t.layerSearch.visibleOnly}
              icon={<Eye className="h-2.5 w-2.5" aria-hidden />} onClick={() => setFilterPatch({ visibleOnly: !layerFilter.visibleOnly })} />
            {LAYER_FILTER_TYPES.map((type) => (
              <LayerFilterChip key={type} testId={`layer-filter-type-${type}`} on={layerFilter.types.includes(type)} label={filterTypeLabels[type]}
                icon={filterTypeIcons[type]} iconOnly onClick={() => setFilterPatch({ types: toggleLayerFilterValue(layerFilter.types, type) })} />
            ))}
            <LayerFilterChip testId="layer-filter-tint" on={layerFilter.draftTint} label={t.layerSearch.draftTint}
              icon={<span aria-hidden className="h-2 w-2 rounded-[2px] bg-gradient-to-br from-sky-400 to-indigo-500" />}
              onClick={() => setFilterPatch({ draftTint: !layerFilter.draftTint })} />
            <LayerFilterChip testId="layer-filter-effects" on={layerFilter.effects} label={t.layerSearch.effects}
              icon={<Sparkles className="h-2.5 w-2.5" aria-hidden />} onClick={() => setFilterPatch({ effects: !layerFilter.effects })} />
            <LayerFilterChip testId="layer-filter-reference" on={layerFilter.reference} label={t.layerSearch.reference}
              icon={<Lightbulb className="h-2.5 w-2.5" aria-hidden />} onClick={() => setFilterPatch({ reference: !layerFilter.reference })} />
            {isOnlineRoom && (
              <LayerFilterChip testId="layer-filter-mine" on={layerFilter.mineOnly} label={t.layerSearch.mineOnly}
                icon={<UserCheck className="h-2.5 w-2.5" aria-hidden />} onClick={() => setFilterPatch({ mineOnly: !layerFilter.mineOnly })} />
            )}
            <div className="flex items-center gap-0.5" role="group" aria-label={t.layerSearch.labelColors}>
              {LAYER_FILTER_LABEL_COLORS.map((hex, index) => {
                const on = layerFilter.labelColors.includes(hex);
                const label = t.layerSearch.labelColor.replace('{index}', String(index + 1));
                return (
                  <button key={hex} type="button" data-testid={`layer-filter-color-${index}`} aria-pressed={on} title={label} aria-label={label}
                    onClick={() => setFilterPatch({ labelColors: toggleLayerFilterValue(layerFilter.labelColors, hex) })}
                    className={`h-4 w-4 shrink-0 rounded-full border transition ${on ? 'scale-110 border-white ring-1 ring-indigo-300' : 'border-black/30 opacity-70 hover:opacity-100'}`}
                    style={{ backgroundColor: hex }} />
                );
              })}
            </div>
          </div>
        </div>
      </OverlayPresence>

      {/* 2. Compact CSP-style layer rows */}
      <div ref={listContainerRef} role="listbox" aria-label={t.layers.title} className="min-h-0 min-w-0 flex-1 overflow-y-auto py-0.5"
        onScroll={(e) => {
          const st = Math.floor(e.currentTarget.scrollTop / 36) * 36;
          const height = e.currentTarget.clientHeight;
          setListScroll((prev) => (Math.abs(prev.top - st) >= 72 ? { top: st, height: height || prev.height } : prev));
        }}
        onDragOver={(e) => {
          // Rows stop their own file drags: this is the empty space under them
          if (!isFileDrag(e)) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'copy';
          setDragOverLayerId(null);
          setDropPosition(null);
          setFileDropAtEnd(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFileDropAtEnd(false);
        }}
        onDrop={(e) => {
          if (!isFileDrag(e)) return;
          e.preventDefault();
          e.stopPropagation();
          setFileDropAtEnd(false);
          onImportImages!(readDroppedImages(e.dataTransfer), { layerId: null, pos: 'below' });
        }}>
        {layers.length === 0 ? (
          <div className="flex flex-col items-center gap-1.5 py-6 text-center text-neutral-500">
            <span>{t.layers.empty}</span>
            {!readOnly && (
              <button type="button" onClick={handleDirectAddRaster}
                className="rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500">
                {t.layers.addLayer}
              </button>
            )}
          </div>
        ) : (() => {
          // Filtering: the matches and the folders holding them, those folders shown open
          const visibleDescending = filterActive
            ? descending.filter((layer) => filterResult.visibleIds.has(layer.id))
            : descending.filter((layer) => !ancestorsOf(layer).some((a) => collapsedGroups.has(a.id)));
          if (filterActive && visibleDescending.length === 0) {
            return (
              <div data-testid="layer-search-empty" className="flex flex-col items-center gap-1.5 py-6 text-center text-neutral-500">
                <span>{t.layerSearch.noMatch}</span>
                <button type="button" onClick={() => setLayerFilter(EMPTY_LAYER_FILTER)}
                  className="rounded-md border border-neutral-700 px-2.5 py-1 text-[11px] text-neutral-200 hover:bg-neutral-800">
                  {t.layerSearch.clearAll}
                </button>
              </div>
            );
          }
          const visibleDescendingIds = visibleDescending.map((l) => l.id);
          visibleDescendingIdsRef.current = visibleDescendingIds;
          const ROW_H = 36;
          const virtualize = visibleDescending.length > 48;
          const overscan = visibleDescending.length >= 96 ? 4 : 8;
          const startIdx = virtualize ? Math.max(0, Math.floor(listScroll.top / ROW_H) - overscan) : 0;
          const endIdx = virtualize ? Math.min(visibleDescending.length, Math.ceil((listScroll.top + listScroll.height) / ROW_H) + overscan) : visibleDescending.length;
          const sliced = virtualize ? visibleDescending.slice(startIdx, endIdx) : visibleDescending;
          return (
            <>
              {virtualize && startIdx > 0 && <div style={{ height: startIdx * ROW_H }} aria-hidden />}
              {sliced.map((layer) => {
            const ancestors = ancestorsOf(layer);
            const isActive = layer.id === activeLayerId;
            const isOwner = user?.id === layer.ownerId;
            const canEditRow = isOfflineCanvas ? !readOnly : isOwner;
            const canMove = !readOnly && (isOfflineCanvas ? canEditRow : (isOwner || isAdmin || layer.isPublic || !layer.ownerId));
            const isGroup = layer.layerType === 'group';
            const isAdjustment = layer.layerType === 'adjustment';
            const adjustmentKind = isAdjustment ? layer.meta?.adjustment?.kind : undefined;
            const adjustmentLabel = adjustmentKind ? t.layers.adjustment.kinds[adjustmentKind] : t.layers.adjustment.title;
            const AdjustmentIcon = adjustmentKind ? ADJUSTMENT_KIND_ICONS[adjustmentKind] : SlidersHorizontal;
            const isCollapsed = collapsedGroups.has(layer.id) && !(filterActive && filterResult.expandIds.has(layer.id));
            const filterState = filterActive ? (filterResult.matchIds.has(layer.id) ? 'match' : 'path') : undefined;
            const isChild = Boolean(layer.parentId);
            const isClipped = Boolean(layer.clipToBelow);
            const isClippingBase = baseClippingIds.has(layer.id);
            const isBatchSelected = selectedLayerIds.has(layer.id);
            const ownerDisplay = isOfflineCanvas ? null : resolveLayerOwnerDisplay(layer, {
              currentUserId: user?.id ?? null,
              roomMembers,
              labels: {
                myLayer: t.layers.myLayer,
                publicLayer: t.layers.public,
                painterPrefix: t.layers.painterPrefix,
              },
            });
            const ownerHex = ownerDisplay ? ownerColor(layer.ownerId, ownerDisplay.isPublicUnclaimed) : null;
            const paletteColor = paletteColorOf(layer.id);
            const gutterStyle = paletteColor ? { backgroundColor: paletteColor, color: getPaletteContrastColor(paletteColor) } : undefined;
            const tint = tintOf(layer.id);
            const tintLabel = tint.source === 'local' ? t.layers.colors.localTint : t.layers.colors.sharedTint;
            const safeOriginalAuthor =
              layer.meta?.originalAuthor && !isBlockedOnlineGuestName(layer.meta.originalAuthor)
                ? layer.meta.originalAuthor
                : null;
            const showReadOnlyBadge = ownerDisplay && !ownerDisplay.isPublicUnclaimed && !isGroup && !layer.isLocked
              && (isAdjustment ? readOnly || !canManage(layer) : !isLayerDrawableForUser(layer, drawCtx, allLayers));
            const isOver = dragOverLayerId === layer.id;
            const localOverride = localVisibility[layer.id];
            const seenByMe = localOverride ?? layer.isVisible;
            const layerMask = maskOf.get(layer.id);
            const pctText = `${Math.round((layer.opacity ?? 1) * 100)}%`;
            const live = layer.layerType === 'raster' ? normalizeLiveLayerMeta(layer.meta?.live) : null;
            const liveLabel = !live ? null : live.detached ? t.liveLayers.kindDetached
              : live.kind === 'clone' ? (live.params.array ? t.liveLayers.kindArray : t.liveLayers.kindClone)
                : live.kind === 'transform' ? t.liveLayers.kindTransform : live.kind === 'fill' ? t.liveLayers.kindFill : t.liveLayers.kindFile;
            const LiveIcon = !live || live.detached ? null : live.kind === 'clone' ? CopyIcon : live.kind === 'transform' ? Move3d : live.kind === 'fill' ? Sparkles : Link2;
            const extraEffects = [
              liveLabel,
              !isAdjustment && layer.screentoneEnabled ? t.layers.screentone : null,
              !isAdjustment && Array.isArray(layer.meta?.filterMasks) && layer.meta.filterMasks.some((m) => m.enabled) ? t.layers.properties.tabFilterMask : null,
              ...(!isOfflineCanvas ? [
                layer.layerType === 'vector' ? t.layers.vectorLayer : null,
                layer.layerType === 'text' ? t.layers.textLayer : null,
                isAdjustment ? t.layers.adjustment.title : null,
              ] : []),
              layer.meta?.animation ? `${t.animation.timeline} ${layer.meta.animation.fps}fps` : null,
              layer.meta?.camera ? `${t.animation.camera} ${layer.meta.camera.width}×${layer.meta.camera.height}` : null,
              layer.meta?.audio ? t.animation.audioTrack : null,
            ].filter(Boolean);

            const isSwipedOpen = swipedLayerId === layer.id;
            const liveSwipeOffset = swipeDrag?.layerId === layer.id
              ? swipeDrag.offsetPx
              : isSwipedOpen
                ? -LAYER_SWIPE_ACTION_WIDTH
                : 0;
            const isSoloActive = soloState.activeSoloId === layer.id;

            return (
              <React.Fragment key={layer.id}>
                {isOver && dropPosition === 'above' && <div className="mx-2 h-0.5 rounded bg-indigo-400" />}
                <div className="relative overflow-hidden" data-layer-swipe-container={layer.id} data-swipe-open={isSwipedOpen ? 'true' : 'false'}>
                  {/* 3-color left-swipe action drawer behind the row: Duplicate (indigo), Solo (amber), Delete (rose) */}
                  <div
                    data-layer-swipe-actions={layer.id}
                    aria-hidden={liveSwipeOffset >= -4}
                    style={{ width: LAYER_SWIPE_ACTION_WIDTH }}
                    className={`absolute inset-y-0 right-0 flex items-stretch ${liveSwipeOffset < -4 ? 'pointer-events-auto' : 'pointer-events-none opacity-0'}`}
                  >
                    <button
                      type="button"
                      data-testid={`layer-swipe-duplicate-${layer.id}`}
                      disabled={readOnly || !(onDuplicateLayers || (onCopyLayers && onPasteLayers))}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSwipedLayerId(null);
                        if (onDuplicateLayers) onDuplicateLayers([layer.id]);
                        else { onCopyLayers?.([layer.id]); onPasteLayers?.(); }
                      }}
                      title={t.layers.swipeDuplicate}
                      className="flex flex-1 flex-col items-center justify-center gap-0.5 bg-indigo-600 px-1 text-[10px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
                    >
                      <CopyIcon className="h-3.5 w-3.5" aria-hidden />
                      <span className="truncate">{t.layers.swipeDuplicate}</span>
                    </button>
                    <button
                      type="button"
                      data-testid={`layer-swipe-solo-${layer.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSoloLayer(layer.id);
                      }}
                      title={isSoloActive ? t.layers.swipeUnsolo : t.layers.swipeSolo}
                      className={`flex flex-1 flex-col items-center justify-center gap-0.5 px-1 text-[10px] font-semibold text-neutral-950 ${
                        isSoloActive ? 'bg-amber-400 hover:bg-amber-300' : 'bg-amber-500 hover:bg-amber-400'
                      }`}
                    >
                      <Eye className="h-3.5 w-3.5" aria-hidden />
                      <span className="truncate">{isSoloActive ? t.layers.swipeUnsolo : t.layers.swipeSolo}</span>
                    </button>
                    <button
                      type="button"
                      data-testid={`layer-swipe-delete-${layer.id}`}
                      disabled={!canEditRow || layers.length <= 1}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSwipedLayerId(null);
                        onDeleteLayer(layer.id);
                      }}
                      title={t.layers.swipeDelete}
                      className="flex flex-1 flex-col items-center justify-center gap-0.5 bg-rose-600 px-1 text-[10px] font-semibold text-white hover:bg-rose-500 disabled:opacity-40"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />
                      <span className="truncate">{t.layers.swipeDelete}</span>
                    </button>
                  </div>
                <div
                  role="option"
                  aria-selected={isActive}
                  data-layer-id={layer.id}
                  data-is-group={isGroup ? 'true' : 'false'}
                  data-filter-state={filterState}
                  title={filterState === 'path' ? t.layerSearch.pathOnly : undefined}
                  draggable={false}
                  onDragOver={(e) => handleDragOver(e, layer.id)}
                  onDragLeave={handleDragLeave}
                  onDrop={(e) => handleDrop(e, layer.id)}
                  onDragEnd={handleDragEnd}
                  onMouseDown={(e) => {
                    // Prevent native HTML5 drag-and-drop & text selection when Shift+dragging to multi-select
                    if (e.button === 0 && e.shiftKey && editingLayerId !== layer.id) {
                      const targetEl = e.target as HTMLElement | null;
                      if (!targetEl?.closest('button, input, textarea, select')) {
                        e.preventDefault();
                      }
                    }
                  }}
                  onClick={(e) => {
                    if (suppressNextRowClickRef.current) {
                      suppressNextRowClickRef.current = false;
                      return;
                    }
                    if (swipedLayerId && swipedLayerId !== layer.id) setSwipedLayerId(null);
                    if (isSwipedOpen) {
                      setSwipedLayerId(null);
                      return;
                    }
                    // Shift + click selects contiguous range from anchor to clicked layer
                    if (e.shiftKey) {
                      const storedAnchor = selectionAnchorIdRef.current;
                      const anchorId =
                        storedAnchor && visibleDescendingIds.includes(storedAnchor)
                          ? storedAnchor
                          : activeLayerId && visibleDescendingIds.includes(activeLayerId)
                            ? activeLayerId
                            : layer.id;
                      const additive = e.ctrlKey || e.metaKey || isBatchMode;
                      setSelectedLayerIds(selectLayerRange(visibleDescendingIds, anchorId, layer.id, additive, selectedLayerIds));
                      return;
                    }
                    // Ctrl / batch mode toggles individual layers (for 群組); a plain click selects one
                    if (isBatchMode || e.ctrlKey || e.metaKey) {
                      selectionAnchorIdRef.current = layer.id;
                      if (!isBatchMode && selectedLayerIds.size === 0 && activeLayerId && activeLayerId !== layer.id) {
                        setSelectedLayerIds(new Set([activeLayerId, layer.id]));
                      } else {
                        handleToggleBatchSelect(layer.id);
                      }
                      return;
                    }
                    selectionAnchorIdRef.current = layer.id;
                    if (selectedLayerIds.size) setSelectedLayerIds(new Set());
                    onSelectLayer(layer.id);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (!selectedLayerIds.has(layer.id)) {
                      setSelectedLayerIds(new Set());
                      onSelectLayer(layer.id);
                    }
                    setMenu({ x: e.clientX, y: e.clientY, layerId: layer.id });
                  }}
                  onPointerDown={(e) => {
                    suppressNextRowClickRef.current = false;
                    if (e.pointerType !== 'touch' && e.button === 0 && e.shiftKey && editingLayerId !== layer.id) {
                      const targetEl = e.target as HTMLElement | null;
                      if (!targetEl?.closest('button, input, textarea, select')) {
                        startShiftDragSelect(e, layer.id);
                        return;
                      }
                    }
                    const targetEl = e.target as HTMLElement | null;
                    if (
                      editingLayerId !== layer.id &&
                      (e.pointerType === 'touch' || e.button === 0) &&
                      !targetEl?.closest('button, input, textarea, select')
                    ) {
                      swipePointerRef.current = {
                        pointerId: e.pointerId,
                        layerId: layer.id,
                        startX: e.clientX,
                        startY: e.clientY,
                        lastX: e.clientX,
                        lastTime: performance.now(),
                        velocityX: 0,
                        wasOpen: isSwipedOpen,
                        axis: 'idle',
                        offsetPx: isSwipedOpen ? -LAYER_SWIPE_ACTION_WIDTH : 0,
                      };
                    }
                    // Touch: a long press opens the same menu (phones have no right click)
                    if (e.pointerType !== 'touch') return;
                    const { clientX, clientY } = e;
                    if (longPressRef.current) clearTimeout(longPressRef.current);
                    longPressRef.current = setTimeout(() => {
                      if (!selectedLayerIds.has(layer.id)) onSelectLayer(layer.id);
                      suppressNextRowClickRef.current = true;
                      setMenu({ x: clientX, y: clientY, layerId: layer.id });
                    }, 550);
                  }}
                  onPointerMove={(e) => {
                    if (e.pointerType === 'touch' && longPressRef.current && (Math.abs(e.movementY) > 4 || Math.abs(e.movementX) > 4)) {
                      clearTimeout(longPressRef.current);
                    }
                    const sp = swipePointerRef.current;
                    if (!sp || sp.pointerId !== e.pointerId || sp.layerId !== layer.id) return;
                    const dx = e.clientX - sp.startX;
                    const dy = e.clientY - sp.startY;
                    const now = performance.now();
                    const dt = Math.max(1, now - sp.lastTime);
                    sp.velocityX = (e.clientX - sp.lastX) / dt;
                    sp.lastX = e.clientX;
                    sp.lastTime = now;
                    if (sp.axis === 'idle') {
                      const res = classifyLayerSwipeMove(dx, dy, sp.wasOpen);
                      if (res.axis === 'vertical') {
                        sp.axis = 'vertical';
                        return;
                      }
                      if (res.axis === 'horizontal') {
                        sp.axis = 'horizontal';
                        if (longPressRef.current) clearTimeout(longPressRef.current);
                        try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* ignore */ }
                      } else {
                        return;
                      }
                    }
                    if (sp.axis === 'horizontal') {
                      const startOffset = sp.wasOpen ? -LAYER_SWIPE_ACTION_WIDTH : 0;
                      const clamped = Math.max(-LAYER_SWIPE_ACTION_WIDTH, Math.min(0, startOffset + dx));
                      sp.offsetPx = clamped;
                      setSwipeDrag({ layerId: layer.id, offsetPx: clamped });
                    }
                  }}
                  onPointerUp={(e) => {
                    if (longPressRef.current) clearTimeout(longPressRef.current);
                    const sp = swipePointerRef.current;
                    if (!sp || sp.pointerId !== e.pointerId) return;
                    swipePointerRef.current = null;
                    if (sp.axis === 'horizontal') {
                      try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId); } catch { /* ignore */ }
                      suppressNextRowClickRef.current = true;
                      const open = settleLayerSwipe(sp.offsetPx, sp.velocityX, sp.wasOpen);
                      setSwipedLayerId(open ? sp.layerId : null);
                      setSwipeDrag(null);
                    }
                  }}
                  onPointerCancel={() => {
                    if (longPressRef.current) clearTimeout(longPressRef.current);
                    swipePointerRef.current = null;
                    setSwipeDrag(null);
                  }}
                  onDoubleClick={(e) => { if (canEditRow) handleStartRename(layer, e); }}
                  onTouchEnd={() => {
                    const now = Date.now();
                    if (now - lastTapRef.current.time < 320 && lastTapRef.current.id === layer.id && canEditRow) handleStartRename(layer);
                    lastTapRef.current = { id: layer.id, time: now };
                  }}
                  className={`atelier-layer-swipe-row group relative z-10 flex h-9 cursor-pointer items-stretch border-b border-neutral-800/60 bg-neutral-900 ${
                    isActive || activeMask?.parentId === layer.id ? 'bg-indigo-950/90' : 'hover:bg-neutral-800/90'
                  } ${isBatchSelected ? `atelier-layer-batch${isActive ? ' atelier-layer-batch--active' : ''}` : ''} ${isOver && dropPosition === 'inside' && isGroup ? 'ring-1 ring-inset ring-amber-400 bg-amber-950/30' : ''} ${draggedLayerId === layer.id ? 'opacity-50' : ''}`}
                  // Someone else's layer keeps a subtle tint from the left; mine stays clean
                  style={{
                    ...(!ownerHex || isOwner || layer.isPublic || !layer.ownerId ? undefined : { backgroundImage: `linear-gradient(90deg, ${ownerHex}22, ${ownerHex}08 50%, transparent)` }),
                    transform: liveSwipeOffset !== 0 ? `translate3d(${Math.round(liveSwipeOffset)}px, 0, 0)` : undefined,
                    transition: swipeDrag?.layerId === layer.id ? 'none' : undefined,
                  }}
                >
                  {/* Owner stripe */}
                  {ownerHex && !paletteColor && <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 z-10 w-[3px]"
                    style={{ backgroundColor: ownerHex }} />}
                  {/* Batch selection: its own stripe and check badge, so it never reads as the active layer */}
                  {isBatchSelected && (
                    <>
                      <span aria-hidden="true" data-layer-batch-mark className="atelier-layer-batch-mark" />
                      <span aria-hidden="true" className="atelier-layer-batch-check"><Check className="h-2.5 w-2.5" strokeWidth={3.5} /></span>
                    </>
                  )}
                  {/* Dual eye gutter: synced eye + personal eye side-by-side in CSP density */}
                  <div className={`flex w-9 shrink-0 items-center justify-center gap-0.5 pl-1 ${paletteColor ? '' : 'border-r border-neutral-800/60'}`}
                    style={gutterStyle} onClick={(e) => e.stopPropagation()}>
                    <button type="button" disabled={!canEditRow} onClick={() => onToggleVisibility(layer)}
                      aria-label={layer.isVisible ? t.layers.hide : t.layers.show}
                      title={layer.isVisible ? t.layers.hide : t.layers.show}
                      className={`flex h-6 w-4 items-center justify-center rounded ${paletteColor ? 'enabled:hover:bg-current/10' : 'text-neutral-300 enabled:hover:bg-neutral-700/60 disabled:opacity-40'}`}>
                      {layer.isVisible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className={`h-3.5 w-3.5 ${paletteColor ? '' : 'text-neutral-600'}`} />}
                    </button>
                    <button type="button" onClick={() => onToggleLocalVisibility?.(layer.id)}
                      aria-label={seenByMe ? t.layers.localHidden : t.layers.localVisible}
                      title={seenByMe ? t.layers.localHidden : t.layers.localVisible}
                      className={`flex h-6 w-3.5 items-center justify-center rounded ${paletteColor
                        ? `hover:bg-current/10 ${localOverride !== undefined ? 'ring-1 ring-inset ring-current/50' : ''}`
                        : `hover:bg-neutral-700/60 ${localOverride !== undefined ? 'text-amber-400' : 'text-neutral-500 opacity-65 hover:opacity-100'}`}`}>
                      {seenByMe ? <PersonalEye on /> : <PersonalEye on={false} />}
                    </button>
                  </div>

                  {isBatchMode && (
                    <div className={`flex w-5 shrink-0 items-center justify-center ${paletteColor ? '' : 'text-amber-400'}`} style={gutterStyle}>
                      {isBatchSelected ? <CheckSquare className="h-3.5 w-3.5" /> : <Square className={`h-3.5 w-3.5 ${paletteColor ? '' : 'text-neutral-500'}`} />}
                    </div>
                  )}

                  {/* Indent + Thumbnail */}
                  <div className="flex items-center" style={{ paddingLeft: `${(4 + (isChild ? ancestors.length * 10 : 0) + (isClipped ? 8 : 0)) / 16}rem` }}>
                    {isClipped && <span className="mr-1 h-5 w-0.5 rounded bg-pink-500" title={t.layers.clippingMaskTooltip} />}
                    {isGroup ? (
                      <button type="button" onClick={(e) => {
                        e.stopPropagation();
                        const next = new Set(collapsedGroups);
                        if (next.has(layer.id)) next.delete(layer.id); else next.add(layer.id);
                        setCollapsedGroups(next);
                      }} aria-label={t.layers.groupLayer}
                        className={`flex h-7 w-9 items-center justify-center gap-0.5 rounded border ${layer.meta?.animation ? 'border-indigo-500/60 bg-indigo-950/50 text-indigo-300' : 'border-amber-700/50 bg-amber-950/40 text-amber-400' }`}>
                        {isCollapsed ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                        {layer.meta?.animation ? <Film className="h-3.5 w-3.5" /> : layer.meta?.camera ? <Camera className="h-3.5 w-3.5 text-sky-400" /> : layer.meta?.audio ? <Music className="h-3.5 w-3.5 text-emerald-400" /> : layer.meta?.cel?.ref === '' ? <span aria-hidden className="text-sm leading-none">×</span> : layer.meta?.cel?.ref !== undefined ? <Repeat className="h-3.5 w-3.5" /> : <Folder className="h-3.5 w-3.5" />}
                      </button>
                    ) : isAdjustment ? (
                      <button type="button" data-testid={`adjustment-icon-${layer.id}`}
                        aria-label={adjustmentLabel} title={adjustmentLabel}
                        onClick={(e) => {
                          if (e.detail === 0 && onEditAdjustmentLayer) {
                            e.stopPropagation();
                            onSelectLayer(layer.id);
                            onEditAdjustmentLayer(layer.id);
                          }
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          const tap = lastAdjustmentTapRef.current;
                          if (tap.id !== layer.id || Date.now() - tap.time >= 320) onEditAdjustmentLayer?.(layer.id);
                        }}
                        onTouchEnd={(e) => {
                          e.stopPropagation();
                          const now = Date.now();
                          const tap = lastAdjustmentTapRef.current;
                          if (tap.id === layer.id && now - tap.time < 320) onEditAdjustmentLayer?.(layer.id);
                          lastAdjustmentTapRef.current = { id: layer.id, time: now };
                          lastTapRef.current = { id: '', time: 0 };
                        }}
                        className={`flex h-7 w-9 shrink-0 items-center justify-center rounded border bg-indigo-950/40 text-indigo-300 ${isActive ? 'border-indigo-400 ring-1 ring-indigo-400/60' : 'border-neutral-700'}`}>
                        <AdjustmentIcon aria-hidden className="h-4 w-4" />
                      </button>
                    ) : (
                      <button type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if ((e.ctrlKey || e.metaKey) && onLoadLayerSelection) onLoadLayerSelection(layer.id);
                          else onSelectLayer(layer.id);
                        }}
                        aria-label={`${layer.name} (${t.layers.loadSelection})`}
                        title={t.layers.loadSelection}
                        className={`relative flex h-8 w-8 items-center justify-center overflow-hidden rounded border bg-neutral-900/90 ${isActive ? 'border-indigo-400 ring-1 ring-indigo-400/60' : 'border-neutral-700'}`}>
                        <LayerThumbImg layerId={layer.id} aspectRatio={thumbAspectRatio} thumbnails={thumbnails} subscribeThumbnails={subscribeThumbnails} getThumbnailsSnapshot={getThumbnailsSnapshot} onRequestThumbnail={onRequestThumbnail} className="pointer-events-none h-full w-full object-contain" />
                        {layer.layerType === 'text' && <TypeIcon className="absolute bottom-0 right-0 h-3 w-3 rounded-sm bg-black/60 text-white" />}
                        {layer.layerType === 'scene3d' && <Box data-testid={`layer-3d-badge-${layer.id}`} className="absolute bottom-0 right-0 h-3.5 w-3.5 rounded-sm bg-indigo-600/90 p-[1px] text-white" />}
                        {LiveIcon && <LiveIcon data-live-badge={live?.kind} aria-label={liveLabel ?? undefined} className="absolute bottom-0 right-0 h-3 w-3 rounded-sm bg-indigo-600/80 p-[1px] text-white" />}
                      </button>
                    )}
                    {layer.layerType === 'scene3d' && onToggle3DLayerExport && (
                      <button
                        type="button"
                        data-testid={`layer-3d-export-toggle-${layer.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggle3DLayerExport(layer);
                        }}
                        title={layer.meta?.scene3d?.includeInExport ? t.layers.scene3dExportOnHint : t.layers.scene3dRefOnlyHint}
                        className={`ml-0.5 shrink-0 rounded px-1 py-0.5 text-[9px] font-medium transition ${
                          layer.meta?.scene3d?.includeInExport
                            ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40'
                            : 'bg-indigo-500/15 text-indigo-300 ring-1 ring-indigo-400/30'
                        }`}
                      >
                        {layer.meta?.scene3d?.includeInExport ? t.layers.scene3dExportOn : t.layers.scene3dRefOnly}
                      </button>
                    )}
                    {layerMask && (
                      <button type="button"
                        onClick={(e) => { e.stopPropagation(); onSelectLayer(activeLayerId === layerMask.id ? layer.id : layerMask.id); }}
                        aria-label={`${layer.name} ${t.layers.mask}`}
                        title={activeLayerId === layerMask.id ? t.layers.maskEditLayerTooltip : t.layers.maskEditMaskTooltip}
                        className={`relative ml-0.5 flex h-8 w-8 items-center justify-center overflow-hidden rounded border bg-neutral-900/90 ${activeLayerId === layerMask.id ? 'border-indigo-400 ring-1 ring-indigo-400' : 'border-neutral-700'}`}>
                        <LayerThumbImg layerId={layerMask.id} aspectRatio={thumbAspectRatio} thumbnails={thumbnails} subscribeThumbnails={subscribeThumbnails} getThumbnailsSnapshot={getThumbnailsSnapshot} onRequestThumbnail={onRequestThumbnail} className={`pointer-events-none h-full w-full object-contain ${layerMask.meta?.maskInverted ? 'invert' : ''}`} />
                        {!layerMask.isVisible && <span className="absolute inset-0 flex items-center justify-center bg-black/50 text-xs font-bold text-rose-400">X</span>}
                      </button>
                    )}
                    {layer.meta?.ruler && (() => {
                      const layerRuler = layer.meta.ruler;
                      const isEffective = isLayerRulerEffectiveForLayer(layer, activeLayerId, byId);
                      const scopeText = layerRuler.scope === 'all_layers'
                        ? t.rulers.scopeAllLayers
                        : layerRuler.scope === 'same_folder'
                          ? t.rulers.scopeSameFolder
                          : t.rulers.scopeTargetLayer;
                      const editableRuler = !readOnly && canManage(layer);
                      return (
                        <button
                          type="button"
                          data-testid={`layer-ruler-badge-${layer.id}`}
                          data-ruler-enabled={layerRuler.enabled ? 'true' : 'false'}
                          data-ruler-effective={isEffective ? 'true' : 'false'}
                          data-ruler-scope={layerRuler.scope}
                          aria-label={`${layer.name} ${t.rulers.layerRulerMenu}`}
                          title={`${t.rulers.layerRulerMenu} (${scopeText})`}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (e.shiftKey || !editableRuler) {
                              onSelectLayer(layer.id);
                              onOpenRulerModal?.();
                              return;
                            }
                            const nextRuler: LayerRulerMeta = { ...layerRuler, enabled: !layerRuler.enabled };
                            void onUpdateLayerProps?.(layer.id, { meta: { ...layer.meta, ruler: nextRuler } });
                          }}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            onSelectLayer(layer.id);
                            onOpenRulerModal?.();
                          }}
                          className={`relative ml-0.5 flex h-7 w-6 shrink-0 items-center justify-center rounded border transition ${
                            !layerRuler.enabled
                              ? 'border-neutral-700 bg-neutral-900/70 text-neutral-500'
                              : isEffective
                                ? 'border-purple-400 bg-purple-600/35 text-purple-200 ring-1 ring-purple-400/60'
                                : 'border-purple-700/60 bg-purple-950/40 text-purple-300/75 hover:border-purple-400/80'
                          }`}
                        >
                          <LayerRulerIcon />
                          {!layerRuler.enabled && (
                            <span aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs font-bold text-rose-400">
                              ×
                            </span>
                          )}
                        </button>
                      );
                    })()}
                  </div>

                  {/* Compact CSP metadata line + clear layer name */}
                  <div className="flex min-w-0 flex-1 flex-col justify-center px-1.5 leading-tight">
                    <span className="flex min-w-0 items-center gap-1 truncate text-[10px] text-neutral-400">
                      <span className="shrink-0 tabular-nums">{pctText}</span>
                      <span className="shrink-0">{blendLabel(layer.blendMode)}</span>
                      {tint.config && <LayerTintSwatch config={tint.config} label={tint.inherited ? t.layers.colors.inheritedTint.replace('{source}', tintLabel) : tintLabel} />}
                      {ownerDisplay && ownerHex && (
                        <>
                          <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: ownerHex }} />
                          <span className="truncate" title={safeOriginalAuthor ? t.layers.originalAuthor.replace('{author}', safeOriginalAuthor) : ownerDisplay.label}>
                            {ownerDisplay.label}
                          </span>
                        </>
                      )}
                      {extraEffects.length > 0 && <span className="truncate text-indigo-400">· {extraEffects.join(' · ')}</span>}
                    </span>
                    {editingLayerId === layer.id ? (
                      <input ref={editInputRef} type="text" value={editingName} aria-label={t.layers.renameLayer}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setEditingName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') { e.preventDefault(); handleSaveRename(layer.id); }
                          else if (e.key === 'Escape') { e.preventDefault(); handleCancelRename(); }
                        }}
                        onBlur={() => handleSaveRename(layer.id)}
                        className="atelier-field h-5 w-full px-1 text-[11px]" />
                    ) : (
                      <span className={`truncate text-xs ${isActive ? 'font-semibold text-neutral-100' : 'text-neutral-200'}`} title={`${layer.name} ${t.layers.renameHint}`}>
                        {layer.meta?.cel?.unassigned && layer.parentId && byId.get(layer.parentId)?.meta?.animation &&
                          <span data-layer-unassigned className="mr-1 rounded bg-amber-400/10 px-1 text-[10px] text-amber-200">{t.celWorkflow.unassigned}</span>}
                        {layer.name}
                      </span>
                    )}
                  </div>

                  {/* Compact status & drag handle */}
                  <div className="flex shrink-0 items-center gap-1 pr-1 text-neutral-400">
                    {isClipped && <span title={t.layers.clippingMaskTooltip}><CornerDownRight className="h-3 w-3 text-pink-400" /></span>}
                    {isClippingBase && <span className="h-2 w-0.5 rounded bg-pink-400/70" title={t.layers.clippingBaseTooltip} />}
                    {Boolean(referenceLayerIds?.includes(layer.id)) && (
                      <span title={t.layers.referenceLayer}><Lightbulb aria-label={t.layers.referenceLayer} className="h-3 w-3 text-amber-400" /></span>
                    )}
                    {!isAdjustment && hasActiveLayerEffects(layer.meta?.effects) && (
                      <button
                        type="button"
                        data-testid={`layer-fx-badge-${layer.id}`}
                        title={t.layers.effects.tooltip}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectLayer(layer.id);
                          onOpenProperties?.();
                        }}
                        className="rounded border border-indigo-400/60 bg-indigo-500/25 px-1 py-0 text-[9px] font-bold leading-4 text-indigo-200 hover:bg-indigo-500/40"
                      >
                        fx
                      </button>
                    )}
                    {!isAdjustment && layer.alphaLocked && <span title={t.layers.lockedAlphaTooltip} className="text-amber-400"><AlphaLockIcon /></span>}
                    {layer.isLocked && <span title={t.layers.layerLocked}><Lock className="h-3 w-3 text-amber-400" /></span>}
                    {showReadOnlyBadge && (
                      <span title={t.layers.readOnlyTooltip} className="text-[10px] text-neutral-500"><Lock className="h-2.5 w-2.5 opacity-60" /></span>
                    )}
                    {canMove && !filterActive && (
                      <span title={t.layers.dragReorderTooltip} style={{ touchAction: 'none' }}
                        draggable
                        onDragStart={(e) => {
                          e.stopPropagation();
                          handleDragStart(e, layer.id);
                        }}
                        className="relative cursor-grab rounded p-0.5 text-neutral-400 hover:bg-neutral-700 group-hover:text-white"
                        onClick={(e) => e.stopPropagation()}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          if (e.pointerType === 'mouse') return;
                          try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* no capture */ }
                          startTouchDrag(e, layer.id);
                        }}>
                        <GripVertical className="h-3.5 w-3.5" />
                        {draggedLayerId === layer.id && dragIds.current.length > 1 && (
                          <span className="pointer-events-none absolute -left-3 -top-1 rounded-full bg-indigo-600 px-1 text-[10px] text-white">{dragIds.current.length}</span>
                        )}
                      </span>
                    )}
                  </div>
                </div>
                </div>
                {isOver && dropPosition === 'below' && <div className="mx-2 h-0.5 rounded bg-indigo-400" />}
              </React.Fragment>
            );
          })}
              {virtualize && endIdx < visibleDescending.length && <div style={{ height: (visibleDescending.length - endIdx) * ROW_H }} aria-hidden />}
            </>
          );
        })()}
        {fileDropAtEnd && <div className="mx-2 h-0.5 rounded bg-indigo-400" />}
      </div>

      <LayerPaperRow
        labels={t.layers.colors}
        canvasColor={canvasBgColor}
        localColor={localPaperColor}
        visible={paperVisible}
        isOffline={isOfflineCanvas}
        canSync={isAdmin && !readOnly}
        onToggleVisible={onTogglePaperVisible}
        onChangeColor={onChangePaperColor}
        textureSlot={paperTextureSlot}
        textureActiveLabel={paperTextureActiveLabel}
      />

      {touchDrop && createPortal(
        <div data-popover-portal="true" data-testid="timeline-layer-drop-indicator" className="pointer-events-none fixed z-[120] border-l-2 border-sky-300"
          style={{ left: touchDrop.x, top: touchDrop.y, height: touchDrop.height }}>
          <span className="fixed whitespace-nowrap rounded bg-sky-950 px-2 py-1 text-xs text-white"
            style={{ left: Math.max(4, Math.min(touchDrop.x, panelWin.innerWidth - 160)), top: Math.max(4, touchDrop.y - 26) }}>
            #{touchDrop.frame + 1} · {touchDrop.copy ? t.common.copy : t.celWorkflow.move}
          </span>
        </div>, panelDoc.body)}
      {menu && (() => {
        const layer = layers.find((l) => l.id === menu.layerId);
        if (!layer) return null;
        const ids = selectedLayerIds.size > 1 && selectedLayerIds.has(layer.id) ? Array.from(selectedLayerIds) : [layer.id];
        const movable = filterTopLevelSelectedLayers(layers, ids).filter(canMoveRoot);
        const destinations = movable.length ? allGroups.filter((g) => !movable.some((l) => isWithin(g, l.id))) : [];
        const menuMerge = mergePresentation(ids);
        const groupBlocked = ids.map((id) => byId.get(id)).some((l) => !l || !canManage(l)) ? t.layers.groupBlocked : null;
        const parent = layer.parentId ? byId.get(layer.parentId) : undefined;
        const close = (fn: () => void) => () => { setMenu(null); fn(); };
        const menuWidth = Math.min(224, panelWin.innerWidth - 16);
        const x = Math.max(8, Math.min(menu.x, panelWin.innerWidth - menuWidth - 8));
        const y = Math.max(8, Math.min(menu.y, panelWin.innerHeight - 8));
        const above = y - 8;
        const below = panelWin.innerHeight - y - 8;
        const place: React.CSSProperties = below >= Math.min(420, above)
          ? { top: y, maxHeight: below }
          : { bottom: panelWin.innerHeight - y, maxHeight: above };
        return createPortal(
          <div data-popover-portal="true" data-layer-menu role="menu" aria-label={t.layers.menuAria.replace('{name}', layer.name)} style={{ left: x, width: menuWidth, ...place }}
            className="fixed z-[90] overflow-y-auto overscroll-contain atelier-popover atelier-menu-in p-1">
            <div className="flex items-center gap-1 pl-2 text-[10px] text-neutral-400">
              <span className="min-w-0 flex-1 truncate">{ids.length > 1 ? t.layers.selectedCountLayers.replace('{count}', String(ids.length)) : layer.name}</span>
              <button type="button" data-testid="layer-menu-close" aria-label={t.common.close}
                className="atelier-icon-btn h-8 w-8 text-lg" onClick={() => setMenu(null)}>×</button>
            </div>
            {onConvertCel && ids.length === 1 && layer.meta?.cel?.ref === undefined &&
              ['raster', 'vector', 'group'].includes(layer.layerType) && layers.some(l => l.id === layer.parentId && l.meta?.animation) &&
              <MenuItem label={layer.layerType === 'group' ? t.celStudio.merge : t.celStudio.promote} onClick={close(() => onConvertCel(layer.id))} />}
            {onConvertLayers && ids.length > 1 && canConvertSelection(ids) &&
              <MenuItem label={t.celWorkflow.convertTitle + '…'} onClick={close(() => onConvertLayers(ids))} />}
            {onBatchRename && (ids.length > 1 || layer.meta?.animation) &&
              <MenuItem label={t.celWorkflow.rename + '…'} onClick={close(() => onBatchRename(ids))} />}
            {destinations.length > 0 && (
              <details>
                <summary className="cursor-pointer rounded px-2 py-2 text-xs hover:bg-neutral-800">{t.layers.batchAddToGroup}</summary>
                {destinations.map((g) => (
                  <button key={g.id} type="button" role="menuitem" onClick={close(() => void moveLayersToGroup(ids, g.id))}
                    className="flex w-full rounded px-3 py-2 text-left text-xs hover:bg-neutral-800">
                    {groupLabel(g)}
                  </button>
                ))}
              </details>
            )}
            {layer.layerType === 'group' && !layer.meta?.animation && !layer.meta?.camera && !layer.meta?.audio
              && layer.meta?.cel?.ref === undefined && onConvertToAnimationFolder && (
              <MenuItem testId="layer-menu-convert-to-anim-folder" label={t.layers.convertToAnimationFolder}
                disabledReason={canManage(layer) ? null : t.layers.notYourLayer}
                onClick={close(() => onConvertToAnimationFolder(layer.id))} />
            )}
            {onToggleReferenceLayer && layer.layerType !== 'adjustment' && layer.layerType !== 'mask' && (
              <MenuItem label={Boolean(referenceLayerIds?.includes(layer.id)) ? t.layers.clearReferenceLayer : t.layers.setReferenceLayer}
                onClick={close(() => onToggleReferenceLayer(layer.id))} />
            )}
            {layer.layerType === 'adjustment' && onEditAdjustmentLayer && (
              <MenuItem testId="layer-menu-edit-adjustment" label={t.layers.adjustment.edit} onClick={close(() => onEditAdjustmentLayer(layer.id))} />
            )}
            <MenuItem label={ids.length > 1 ? `${t.layers.groupSelected} (${ids.length})` : t.layers.addGroup} hint="Ctrl+G" disabledReason={groupBlocked}
              onClick={close(() => { onGroupLayers?.(ids); setSelectedLayerIds(new Set()); })} />
            {onCopyLayers && <MenuItem label={ids.length > 1 ? `${t.layers.copyLayers} (${ids.length})` : t.layers.copyLayers} hint="Ctrl+Alt+C" onClick={close(() => onCopyLayers(ids))} />}
            {onPasteLayers && <MenuItem label={t.layers.pasteLayers} hint="Ctrl+Alt+V" disabledReason={readOnly ? (isGuest ? t.layers.guestCannotPaste : t.collab.viewerReadOnlyWarn) : null} onClick={close(() => onPasteLayers())} />}
            {(onDuplicateLayers || (onCopyLayers && onPasteLayers)) && <MenuItem label={t.layers.duplicate} hint="Ctrl+J" disabledReason={readOnly ? (isGuest ? t.layers.guestCannotPaste : t.collab.viewerReadOnlyWarn) : null} onClick={close(() => {
              if (onDuplicateLayers) onDuplicateLayers(ids);
              else { onCopyLayers?.(ids); onPasteLayers?.(); }
            })} />}
            {hasActiveLayerEffects(layer.meta?.effects) && <MenuItem testId="layer-menu-copy-style" label={t.layers.effects.copyStyle} onClick={close(() => copiedLayerStyle.set(layer.meta?.effects ?? null))} />}
            {onPasteLayerStyle && copiedLayerStyle.get() && layer.layerType !== 'mask' && layer.layerType !== 'adjustment' && (
              <MenuItem testId="layer-menu-paste-style" disabledReason={groupBlocked}
                label={ids.length > 1 ? t.layers.effects.pasteStyleMany.replace('{count}', String(ids.length)) : t.layers.effects.pasteStyle}
                onClick={close(() => { const style = copiedLayerStyle.get(); if (style) onPasteLayerStyle(ids, style); })} />
            )}
            {onToggleKeepLayerClipboard && <MenuItem label={`${keepLayerClipboard ? '✓ ' : ''}${t.layers.keepClipboard}`} hint="~5MB" onClick={close(onToggleKeepLayerClipboard)} />}
            {/* Only in a Socket.IO room or a live P2P room: a solo offline canvas has no chat to send to */}
            {isMultiplayerOrP2P && onSendLayersToChat && layer.layerType !== 'adjustment' && (
              <MenuItem testId="layer-menu-send-to-chat" icon={<MessageSquareShare size={13} aria-hidden="true" />}
                label={ids.length > 1 ? `${t.roomPlus.sendToChat} (${ids.length})` : t.roomPlus.sendToChat}
                onClick={close(() => onSendLayersToChat(ids))} />
            )}
            {isP2PRoomActive && p2pLayerAcl && layer.layerType !== 'mask' && (() => {
              const mine = layer.ownerId === p2pLayerAcl.myUserId;
              const othersClaim = !layer.isPublic && Boolean(layer.ownerId) && !mine;
              const manage = mine || p2pLayerAcl.isHost || !layer.ownerId || layer.isPublic;
              const ask = (action: 'claim' | 'release' | 'transfer' | 'lock' | 'unlock', target?: string) => close(() => p2pLayerAcl.request(layer.id, action, target));
              return (
                <div data-p2p-layer-acl>
                  <div className="my-1 h-px bg-neutral-700/70" />
                  {!mine && (
                    <MenuItem testId="layer-menu-p2p-claim" label={othersClaim ? t.roomPlus.forceClaim : t.roomPlus.claim}
                      disabledReason={othersClaim && !p2pLayerAcl.isHost ? t.roomPlus.ownedByOther : null} onClick={ask('claim')} />
                  )}
                  {(mine || (p2pLayerAcl.isHost && layer.ownerId && !layer.isPublic)) && (
                    <MenuItem testId="layer-menu-p2p-release" label={t.roomPlus.release} onClick={ask('release')} />
                  )}
                  <MenuItem testId="layer-menu-p2p-lock" label={layer.isLocked ? t.roomPlus.unlock : t.roomPlus.lock}
                    disabledReason={manage ? null : t.roomPlus.ownedByOther} onClick={ask(layer.isLocked ? 'unlock' : 'lock')} />
                  {(mine || p2pLayerAcl.isHost) && p2pLayerAcl.members.filter((m) => m.userId !== layer.ownerId).map((m) => (
                    <MenuItem key={m.userId} testId="layer-menu-p2p-transfer" label={t.roomPlus.transferTo.replace('{name}', m.displayName)}
                      onClick={ask('transfer', m.userId)} />
                  ))}
                </div>
              );
            })()}
            <div className="my-1 h-px bg-neutral-700/70" />
            {onMergeLayers && <MenuItem label={menuMerge.label} hint="Ctrl+E" disabledReason={menuMerge.disabledReason} onClick={close(() => onMergeLayers(ids))} />}
            {parent && <MenuItem label={t.layers.removeFromGroup} disabledReason={canManage(layer) ? null : t.layers.cannotMoveOthers} onClick={close(() => void moveLayersToGroup([layer.id], parent.parentId ?? null))} />}
            {layer.layerType !== 'text' && layer.meta?.cel?.ref === undefined && !maskOf.get(layer.id) && onAddMask && (
              <MenuItem label={layer.layerType === 'group' ? t.layers.maskAddGroup : t.layers.addMask} disabledReason={canManage(layer) ? null : t.layers.cannotMaskOthers} onClick={close(() => onAddMask(layer.id))} />
            )}
            {maskOf.get(layer.id) && (
              <MenuItem label={maskOf.get(layer.id)!.meta?.maskInverted ? t.layers.maskInvertedCancel : t.layers.maskInvert} hint={t.layers.maskInvertHint}
                disabledReason={canManage(layer) ? null : t.layers.notYourLayer}
                onClick={close(() => { const m = maskOf.get(layer.id)!; onUpdateLayerProps?.(m.id, { meta: { ...m.meta, maskInverted: !m.meta?.maskInverted } }); })} />
            )}
            {layer.layerType === 'text' && (
              <MenuItem label={t.layers.rasterizeText} hint={t.layers.rasterizeTextHint} disabledReason={canManage(layer) ? null : t.layers.notYourLayer}
                onClick={close(async () => {
                  if (await atelierConfirm(t.layers.rasterizeTextConfirm, { tone: 'danger', targetWindow: panelWin })) {
                    onUpdateLayerProps?.(layer.id, { layerType: 'raster' });
                  }
                })} />
            )}
            {layer.layerType === 'scene3d' && (
              <>
                {onOpen3DPanel && (
                  <MenuItem testId="layer-menu-3d-open" label={t.layers.scene3dOpenEditor} onClick={close(() => { onSelectLayer(layer.id); onOpen3DPanel(); })} />
                )}
                {onToggle3DLayerExport && (
                  <MenuItem
                    testId="layer-menu-3d-toggle-export"
                    label={layer.meta?.scene3d?.includeInExport ? t.layers.scene3dSetRefOnly : t.layers.scene3dIncludeInExport}
                    disabledReason={canManage(layer) ? null : t.layers.notYourLayer}
                    onClick={close(() => onToggle3DLayerExport(layer))}
                  />
                )}
                {onSplit3DLayer && (
                  <MenuItem
                    testId="layer-menu-3d-split"
                    label={t.reference3d.split3Layers}
                    hint={t.reference3d.split3LayersHint}
                    disabledReason={canManage(layer) ? null : t.layers.notYourLayer}
                    onClick={close(() => onSplit3DLayer(layer))}
                  />
                )}
                {onRasterize3DLayer && (
                  <MenuItem
                    testId="layer-menu-3d-rasterize"
                    label={t.layers.rasterize3DLayer}
                    hint={t.layers.rasterize3DLayerHint}
                    disabledReason={canManage(layer) ? null : t.layers.notYourLayer}
                    onClick={close(async () => {
                      if (await atelierConfirm(t.layers.rasterize3DLayerConfirm, { tone: 'danger', targetWindow: panelWin })) {
                        onRasterize3DLayer(layer);
                      }
                    })}
                  />
                )}
              </>
            )}
            {onOpenAlign && layer.layerType !== 'mask' && layer.layerType !== 'adjustment' && (
              <MenuItem label={t.align.menuItem} onClick={close(() => onOpenAlign(layer.id))} />
            )}
            {(() => {
              const items = liveMenuItems?.(layer) ?? [];
              if (!items.length) return null;
              return (
                <div data-live-layer-menu>
                  <div className="my-1 h-px bg-neutral-700/70" />
                  {items.map((item) => (
                    <MenuItem key={item.id} testId={`layer-menu-live-${item.id}`} label={item.label} danger={item.danger}
                      disabledReason={item.disabledReason ?? null} onClick={close(item.onClick)} />
                  ))}
                  <div className="my-1 h-px bg-neutral-700/70" />
                </div>
              );
            })()}
            {onSplitByColor && layer.layerType === 'raster' && (
              <MenuItem testId="layer-menu-split-by-color" label={t.layers.splitByColor.menuItem}
                disabledReason={readOnly ? (isGuest ? t.layers.guestCannotPaste : t.collab.viewerReadOnlyWarn) : null}
                onClick={close(() => onSplitByColor(layer.id))} />
            )}
            {layer.layerType === 'raster' && (
              <>
                <MenuItem testId="layer-menu-colorize-mask" label={t.colorizeMask.menuItem}
                  disabledReason={readOnly ? (isGuest ? t.layers.guestCannotPaste : t.collab.viewerReadOnlyWarn) : null}
                  onClick={close(() => dispatchOpenColorizeMask(layer.id))} />
                <MenuItem testId="layer-menu-paint-adjustment" label={t.paintAdjustment.menuItem}
                  disabledReason={readOnly ? (isGuest ? t.layers.guestCannotPaste : t.collab.viewerReadOnlyWarn) : null}
                  onClick={close(() => dispatchOpenPaintAdjustment())} />
                <MenuItem testId="layer-menu-smart-patch" label={t.toolsM6.smartPatchMenuItem}
                  disabledReason={readOnly ? (isGuest ? t.layers.guestCannotPaste : t.collab.viewerReadOnlyWarn) : null}
                  onClick={close(() => dispatchOpenSmartPatch())} />
                <MenuItem testId="layer-menu-channel-ops" label={t.toolsM6.channelOpsMenuItem}
                  disabledReason={readOnly ? (isGuest ? t.layers.guestCannotPaste : t.collab.viewerReadOnlyWarn) : null}
                  onClick={close(() => dispatchOpenChannelOps())} />
                <MenuItem testId="layer-menu-freq-sep" label={t.studio.freqSep.title}
                  disabledReason={readOnly ? (isGuest ? t.layers.guestCannotPaste : t.collab.viewerReadOnlyWarn) : null}
                  onClick={close(() => window.dispatchEvent(new CustomEvent('lumina:open-freq-sep', { detail: { layerId: layer.id } })))} />
              </>
            )}
            {(layer.layerType === 'raster' || layer.layerType === 'vector' || layer.meta?.animation ||
              (layer.layerType==='group' && layer.parentId && byId.get(layer.parentId)?.meta?.animation)) && (
              <MenuItem testId="layer-menu-sketch-cleanup" label={t.sketchCleanup.title + '…'}
                onClick={close(() => window.dispatchEvent(new CustomEvent('lumina:sketch-cleanup', { detail: { layerId: layer.id } })))} />
            )}
            {layer.layerType !== 'mask' && layer.layerType !== 'adjustment' && (
              <MenuItem testId="layer-menu-filter-mask" label={t.toolsM6.filterMaskMenuItem}
                disabledReason={readOnly ? (isGuest ? t.layers.guestCannotPaste : t.collab.viewerReadOnlyWarn) : null}
                onClick={close(() => dispatchOpenFilterMask(layer.id))} />
            )}
            <MenuItem testId="layer-menu-canvas-snapshots" label={t.canvasSnapshots.menuItem}
              onClick={close(() => dispatchOpenCanvasSnapshots())} />
            {layer.layerType !== 'mask' && layer.layerType !== 'adjustment' && (
              layer.meta?.ruler ? (
                <>
                  <MenuItem
                    label={t.rulers.layerRulerToggleEnable}
                    disabledReason={!readOnly && canManage(layer) ? null : t.layers.notYourLayer}
                    onClick={close(() => {
                      const currentRuler = layer.meta?.ruler;
                      if (!currentRuler) return;
                      void onUpdateLayerProps?.(layer.id, {
                        meta: { ...layer.meta, ruler: { ...currentRuler, enabled: !currentRuler.enabled } },
                      });
                    })}
                  />
                  {onOpenRulerModal && (
                    <MenuItem
                      label={t.rulers.layerRulerOpenSettings}
                      onClick={close(() => {
                        onSelectLayer(layer.id);
                        onOpenRulerModal();
                      })}
                    />
                  )}
                  <MenuItem
                    label={t.rulers.layerRulerRemove}
                    danger
                    disabledReason={!readOnly && canManage(layer) ? null : t.layers.notYourLayer}
                    onClick={close(() => {
                      void onUpdateLayerProps?.(layer.id, { meta: { ...layer.meta, ruler: null } });
                    })}
                  />
                </>
              ) : (
                RulerManager.getInstance().state.mode !== 'off' && (
                  <MenuItem
                    label={t.rulers.layerRulerBindHere}
                    disabledReason={!readOnly && canManage(layer) ? null : t.layers.notYourLayer}
                    onClick={close(() => {
                      const exported = RulerManager.getInstance().exportCurrentAsLayerRuler(
                        layer.layerType === 'group' ? 'same_folder' : 'target_layer',
                        true,
                      );
                      if (!exported) return;
                      RulerManager.getInstance().clearDetachedMode();
                      void onUpdateLayerProps?.(layer.id, { meta: { ...layer.meta, ruler: exported } });
                    })}
                  />
                )
              )
            )}
            {onClearLayer && <MenuItem testId="layer-ctx-clear-content"
              label={hasSelection ? t.layers.clearSelectionContent : t.layers.clearContentTooltip}
              onClick={close(() => onClearLayer(layer.id))} />}
            <MenuItem label={t.layers.renameLayer} hint="F2" disabledReason={canManage(layer) ? null : t.layers.notYourLayer} onClick={close(() => handleStartRename(layer))} />
            <div className="my-1 h-px bg-neutral-700/70" />
            <MenuItem label={t.layers.deleteLayer} danger disabledReason={canManage(layer) && layers.length > 1 ? null : t.layers.cannotDelete}
              onClick={close(async () => {
                if (await atelierConfirm(t.layers.deleteConfirm, { tone: 'danger', targetWindow: panelWin })) onDeleteLayer(layer.id);
              })} />
          </div>,
          panelDoc.body
        );
      })()}

      <AdminConfirmModal
        isOpen={!isOfflineCanvas && Boolean(forceClaimTarget)}
        layerName={forceClaimTarget?.name || ''}
        onConfirm={() => {
          if (forceClaimTarget) {
            onClaimLayer(forceClaimTarget.id, true);
            setForceClaimTarget(null);
          }
        }}
        onCancel={() => setForceClaimTarget(null)}
      />
    </div>
  );
});
LayerPanel.displayName = 'LayerPanel';

const MenuItem: React.FC<{ label: string; onClick: () => void; disabledReason?: string | null; danger?: boolean; hint?: string; icon?: React.ReactNode; testId?: string }> = ({ label, onClick, disabledReason, danger, hint, icon, testId }) => (
  <button type="button" role="menuitem" data-testid={testId} disabled={Boolean(disabledReason)} onClick={onClick} title={disabledReason || hint}
    className={`flex w-full items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left text-xs disabled:cursor-not-allowed disabled:opacity-40 ${danger ? 'text-rose-300 hover:bg-rose-950/50' : 'text-neutral-100 hover:bg-neutral-800'}`}>
    <span className="flex min-w-0 items-center gap-2">{icon}<span>{label}</span></span>
    {(disabledReason || hint) && <span className="text-[10px] text-neutral-500">{disabledReason || hint}</span>}
  </button>
);

const MaskIcon: React.FC = () => (
  <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden="true">
    <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
    <circle cx="8" cy="8" r="3.2" fill="currentColor" />
  </svg>
);

const MaskInvertIcon: React.FC = () => (
  <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden="true">
    <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
    <path d="M8 2.5a5.5 5.5 0 0 1 0 11Z" fill="currentColor" />
  </svg>
);

const MergeDownIcon: React.FC = () => (
  <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2" y="2.5" width="12" height="4" rx="1" />
    <rect x="2" y="10.5" width="12" height="3" rx="1" />
    <path d="M8 6.5v3.5m0 0L6.2 8.4M8 10l1.8-1.6" />
  </svg>
);

const AlphaLockIcon: React.FC = () => (
  <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
    <rect x="2" y="7" width="12" height="8" rx="1.5" />
    <path d="M5 7V5a3 3 0 0 1 6 0v2" />
    <text x="8" y="13.4" textAnchor="middle" fontSize="6.5" fill="currentColor" stroke="none" fontWeight="700">α</text>
  </svg>
);

/** Small eye with a person dot: the personal (not synced) visibility toggle. */
const PersonalEye: React.FC<{ on: boolean }> = ({ on }) => (
  <svg viewBox="0 0 16 12" className="h-3 w-4" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
    <path d="M1 6s2.5-4.5 7-4.5S15 6 15 6s-2.5 4.5-7 4.5S1 6 1 6Z" />
    {on ? <circle cx="8" cy="6" r="1.8" fill="currentColor" /> : <path d="M2 11 14 1" />}
  </svg>
);

/** CSP-style set-square icon shown on layers or folders that carry a bound ruler. */
const LayerRulerIcon: React.FC = () => (
  <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" aria-hidden>
    <path d="M2.5 13.5V2.5L13.5 13.5H2.5Z" />
    <path d="M5 11V7.5L8.5 11H5Z" />
  </svg>
);
