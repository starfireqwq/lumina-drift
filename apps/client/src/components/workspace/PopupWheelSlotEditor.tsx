import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Box,
  Compass,
  Eraser,
  FlipHorizontal,
  Image as ImageIcon,
  Palette,
  Pipette,
  Plus,
  Redo2,
  RotateCcw,
  Scan,
  Search,
  SlidersHorizontal,
  Trash2,
  Undo2,
  X,
  XSquare,
} from 'lucide-react';
import type { AtelierBrushPreset } from '@atelier/shared';
import { useI18n } from '../../context/I18nContext';
import { brushDisplayName } from '../../services/brushDisplayNames';
import { useBrushPicture } from '../../hooks/useBrushPicture';
import { ALL_SUB_TOOLS, getLocalizedSubTool, type SubToolId } from './toolCatalog';
import {
  POPUP_WHEEL_ACTION_IDS,
  POPUP_WHEEL_MAX_SLOTS,
  POPUP_WHEEL_MIN_SLOTS,
  classifyBrushArchetype,
  popupWheelActions,
  shortBrushBadgeLabel,
  type PopupWheelActionId,
  type PopupWheelPresetGroupId,
  type PopupWheelSlot,
} from './popupPaletteStore';

export const WHEEL_ACTION_ICONS: Record<PopupWheelActionId, React.ComponentType<{ className?: string }>> = {
  undo: Undo2,
  redo: Redo2,
  flipX: FlipHorizontal,
  ruler: Compass,
  reference: ImageIcon,
  reference3d: Box,
  clearSelection: XSquare,
  clearLayer: Trash2,
  eyedropper: Pipette,
  eraserToggle: Eraser,
  fitView: Scan,
  toggleMinimal: SlidersHorizontal,
  mixPad: Palette,
};

/**
 * Distinct, immediately recognizable visual glyph for each brush preset:
 * uses its real custom tip texture when present, otherwise draws a characteristic
 * stroke silhouette SVG matching the brush's actual properties.
 */
export const BrushSlotVisual: React.FC<{
  preset: AtelierBrushPreset;
  size?: number;
}> = ({ preset, size = 24 }) => {
  const tip = preset.tipDataUrl || preset.tipUrls?.[0];
  const tipUrl = useBrushPicture(tip);
  if (tip && !tipUrl) return <span aria-hidden style={{ width: size, height: size }} />;
  if (tipUrl) {
    return (
      <img
        src={tipUrl}
        alt=""
        aria-hidden
        width={size}
        height={size}
        className="pointer-events-none rounded-sm object-contain"
        style={{ width: size, height: size, filter: 'invert(1) brightness(1.15)' }}
      />
    );
  }

  const archetype = classifyBrushArchetype(preset);
  switch (archetype) {
    case 'ink':
      return (
        <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden className="pointer-events-none">
          <path d="M4 21 C8 12, 16 7, 24 6 C19 11, 14 17, 7 23 Z" fill="currentColor" />
          <path d="M22 5 L25 4 L23 8 Z" fill="#A5B4FC" />
        </svg>
      );
    case 'pencil':
      return (
        <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden className="pointer-events-none">
          <path d="M4 20 L23 7" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeDasharray="2.5 1.5" />
          <path d="M6 23 L24 11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeOpacity="0.7" />
          <path d="M5 16 L18 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeOpacity="0.55" />
        </svg>
      );
    case 'airbrush':
      return (
        <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden className="pointer-events-none">
          <defs>
            <radialGradient id={`air-${preset.id}`} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.95" />
              <stop offset="55%" stopColor="currentColor" stopOpacity="0.4" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle cx="14" cy="14" r="11" fill={`url(#air-${preset.id})`} />
        </svg>
      );
    case 'oil':
      return (
        <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden className="pointer-events-none">
          <path d="M4 19 C9 11, 16 9, 24 9" stroke="currentColor" strokeWidth="6.5" strokeLinecap="round" fill="none" />
          <path d="M6 17 C11 11.5, 17 10, 23 10" stroke="#1E1F29" strokeWidth="1" strokeOpacity="0.55" fill="none" />
          <path d="M7 20 C12 14, 18 12, 24 11.5" stroke="#E0E7FF" strokeWidth="1.2" strokeOpacity="0.75" fill="none" />
        </svg>
      );
    case 'watercolor':
      return (
        <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden className="pointer-events-none">
          <circle cx="12" cy="14" r="7" fill="currentColor" fillOpacity="0.28" stroke="currentColor" strokeWidth="1.4" strokeOpacity="0.85" />
          <circle cx="18" cy="15" r="5.5" fill="#93C5FD" fillOpacity="0.32" stroke="#93C5FD" strokeWidth="1.2" strokeOpacity="0.85" />
        </svg>
      );
    case 'scatter':
      return (
        <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden className="pointer-events-none">
          <circle cx="7" cy="18" r="2.2" fill="currentColor" />
          <circle cx="12" cy="10" r="2.8" fill="currentColor" fillOpacity="0.85" />
          <circle cx="16" cy="19" r="2" fill="currentColor" fillOpacity="0.7" />
          <circle cx="21" cy="11" r="2.4" fill="#C4B5FD" />
          <circle cx="19" cy="16" r="1.4" fill="currentColor" fillOpacity="0.6" />
          <circle cx="9" cy="14" r="1.5" fill="#C4B5FD" fillOpacity="0.8" />
        </svg>
      );
    case 'flat':
      return (
        <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden className="pointer-events-none">
          <path d="M5 18 L18 7 L23 11 L10 22 Z" fill="currentColor" />
        </svg>
      );
    case 'eraser':
      return (
        <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden className="pointer-events-none">
          <rect x="6" y="10" width="16" height="10" rx="3" transform="rotate(-24 14 15)" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M11 21 L22 21" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeOpacity="0.7" />
        </svg>
      );
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden className="pointer-events-none">
          <path d="M5 20 C10 10, 17 18, 23 8" stroke="currentColor" strokeWidth="4.2" strokeLinecap="round" fill="none" />
        </svg>
      );
  }
};

export interface PopupWheelSlotEditorProps {
  slots: readonly PopupWheelSlot[];
  selectedIndex: number;
  onSelectIndex: (idx: number) => void;
  brushes: readonly AtelierBrushPreset[];
  activeGroupId: PopupWheelPresetGroupId | 'custom';
  onClose: () => void;
}

const PRESET_GROUPS: readonly PopupWheelPresetGroupId[] = ['balanced', 'sketch', 'actions'];

export const PopupWheelSlotEditor: React.FC<PopupWheelSlotEditorProps> = ({
  slots,
  selectedIndex,
  onSelectIndex,
  brushes,
  activeGroupId,
  onClose,
}) => {
  const { t } = useI18n();
  const pw = t.popupWheel;
  const [tab, setTab] = useState<'brushes' | 'tools' | 'actions'>('brushes');
  const [search, setSearch] = useState('');
  const brushIds = useMemo(() => brushes.map((b) => b.id), [brushes]);
  const brushMap = useMemo(() => new Map(brushes.map((b) => [b.id, b])), [brushes]);

  const filteredBrushes = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return brushes;
    return brushes.filter((b) => {
      const name = brushDisplayName(b, t).toLowerCase();
      return name.includes(q) || b.name.toLowerCase().includes(q) || (b.category ?? '').toLowerCase().includes(q);
    });
  }, [brushes, search, t]);

  const safeIndex = Math.max(0, Math.min(slots.length - 1, selectedIndex));
  const selectedSlot = slots[safeIndex];

  const assignSlot = (slot: PopupWheelSlot) => {
    popupWheelActions.setSlot(safeIndex, slot, brushIds);
  };

  const slotLabel = (slot: PopupWheelSlot): string => {
    if (slot.kind === 'brush') {
      const preset = brushMap.get(slot.presetId);
      return preset ? shortBrushBadgeLabel(brushDisplayName(preset, t)) : slot.presetId;
    }
    if (slot.kind === 'subtool') return getLocalizedSubTool(slot.subToolId, t).label;
    return pw.actions[slot.actionId];
  };

  const assignableSubTools = useMemo(
    () => ALL_SUB_TOOLS.filter((st) => st.tool !== 'brush' || st.id === 'eraser' || st.id === 'smudge'),
    [],
  );

  const isCompactMobile = typeof window !== 'undefined' && window.innerWidth < 680;
  return (
    <div
      data-testid="popup-wheel-slot-editor"
      role="dialog"
      aria-label={pw.slotEditorTitle}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      className={`atelier-popover fixed z-[96] flex flex-col overflow-hidden rounded-2xl border text-neutral-100 shadow-2xl ${
        isCompactMobile
          ? 'inset-x-2 bottom-2 max-h-[44dvh]'
          : 'bottom-3 right-3 max-h-[min(560px,calc(100dvh-24px))] w-[min(360px,calc(100vw-24px))]'
      }`}
    >
      <div className="flex items-center justify-between border-b border-neutral-700/70 px-3 py-2">
        <span className="text-xs font-semibold">{pw.slotEditorTitle}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="popup-wheel-reset"
            onClick={() => popupWheelActions.reset()}
            title={pw.resetDefaults}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-neutral-300 hover:bg-white/10"
          >
            <RotateCcw className="h-3 w-3" aria-hidden />
            <span>{pw.resetDefaults}</span>
          </button>
          <button
            type="button"
            data-testid="popup-wheel-editor-done"
            onClick={onClose}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-500"
          >
            <X className="h-3 w-3" aria-hidden />
            <span>{pw.doneEditing}</span>
          </button>
        </div>
      </div>

      {/* Quick preset groups */}
      <div className="flex items-center gap-1 border-b border-white/10 px-3 py-1.5">
        {PRESET_GROUPS.map((groupId) => (
          <button
            key={groupId}
            type="button"
            data-testid={`popup-wheel-group-${groupId}`}
            aria-pressed={activeGroupId === groupId}
            onClick={() => {
              popupWheelActions.applyGroup(groupId, brushIds);
              onSelectIndex(0);
            }}
            className={`flex-1 rounded-lg py-1 text-[11px] font-medium transition ${
              activeGroupId === groupId ? 'bg-indigo-500/35 text-white ring-1 ring-indigo-400/70' : 'bg-white/5 text-neutral-300 hover:bg-white/10'
            }`}
          >
            {pw.groups[groupId]}
          </button>
        ))}
      </div>

      {/* Slot selector strip + reorder/add/remove */}
      <div className="space-y-1.5 border-b border-white/10 px-3 py-2">
        <div className="flex items-center justify-between text-[11px] text-neutral-400">
          <span>{pw.slotCount}: {slots.length} / {POPUP_WHEEL_MAX_SLOTS}</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="popup-wheel-slot-move-prev"
              disabled={safeIndex <= 0}
              onClick={() => {
                if (popupWheelActions.moveSlot(safeIndex, -1, brushIds)) onSelectIndex(safeIndex - 1);
              }}
              title={pw.moveEarlier}
              className="rounded bg-white/5 p-1 text-neutral-200 hover:bg-white/15 disabled:opacity-30"
            >
              <ArrowLeft className="h-3 w-3" />
            </button>
            <button
              type="button"
              data-testid="popup-wheel-slot-move-next"
              disabled={safeIndex >= slots.length - 1}
              onClick={() => {
                if (popupWheelActions.moveSlot(safeIndex, 1, brushIds)) onSelectIndex(safeIndex + 1);
              }}
              title={pw.moveLater}
              className="rounded bg-white/5 p-1 text-neutral-200 hover:bg-white/15 disabled:opacity-30"
            >
              <ArrowRight className="h-3 w-3" />
            </button>
            <button
              type="button"
              data-testid="popup-wheel-slot-add"
              disabled={slots.length >= POPUP_WHEEL_MAX_SLOTS}
              onClick={() => {
                const ok = popupWheelActions.addSlot({ kind: 'action', actionId: 'fitView' }, brushIds);
                if (ok) onSelectIndex(slots.length);
              }}
              title={pw.addSlot}
              className="inline-flex items-center gap-0.5 rounded bg-indigo-500/25 px-1.5 py-0.5 text-[10px] text-indigo-100 hover:bg-indigo-500/40 disabled:opacity-30"
            >
              <Plus className="h-3 w-3" />
              {pw.addSlot}
            </button>
            <button
              type="button"
              data-testid="popup-wheel-slot-remove"
              disabled={slots.length <= POPUP_WHEEL_MIN_SLOTS}
              onClick={() => {
                if (popupWheelActions.removeSlot(safeIndex, brushIds)) {
                  onSelectIndex(Math.max(0, safeIndex - 1));
                }
              }}
              title={pw.removeSlot}
              className="rounded bg-rose-500/20 p-1 text-rose-200 hover:bg-rose-500/35 disabled:opacity-30"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        </div>
        <div className="flex flex-wrap gap-1">
          {slots.map((slot, idx) => (
            <button
              key={`${idx}-${slot.kind}-${slot.kind === 'brush' ? slot.presetId : slot.kind === 'subtool' ? slot.subToolId : slot.actionId}`}
              type="button"
              data-testid={`popup-editor-slot-${idx}`}
              aria-pressed={idx === safeIndex}
              onClick={() => onSelectIndex(idx)}
              className={`rounded-lg border px-2 py-1 text-[10px] font-medium transition ${
                idx === safeIndex
                  ? 'border-indigo-400 bg-indigo-500/30 text-white'
                  : 'border-white/10 bg-white/[0.03] text-neutral-300 hover:bg-white/10'
              }`}
            >
              #{idx + 1} {slotLabel(slot)}
            </button>
          ))}
        </div>
      </div>

      {/* Category tabs: Brushes / Tools / Actions */}
      <div className="flex items-center gap-1 border-b border-white/10 px-3 py-1.5 text-[11px]">
        {(['brushes', 'tools', 'actions'] as const).map((key) => (
          <button
            key={key}
            type="button"
            data-testid={`popup-editor-tab-${key}`}
            aria-pressed={tab === key}
            onClick={() => setTab(key)}
            className={`flex-1 rounded-lg py-1 font-medium ${
              tab === key ? 'bg-indigo-600 text-white' : 'text-neutral-400 hover:bg-white/10 hover:text-neutral-200'
            }`}
          >
            {key === 'brushes' ? pw.tabBrushes : key === 'tools' ? pw.tabTools : pw.tabActions}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {tab === 'brushes' && (
          <div className="space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-neutral-400" aria-hidden />
              <input
                type="search"
                data-testid="popup-editor-brush-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={pw.searchBrushes}
                className="w-full rounded-lg border border-white/10 bg-neutral-900 py-1.5 pl-8 pr-2.5 text-xs text-white placeholder-neutral-500 focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {filteredBrushes.map((preset) => {
                const active = selectedSlot?.kind === 'brush' && selectedSlot.presetId === preset.id;
                const display = brushDisplayName(preset, t);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`popup-assign-brush-${preset.id}`}
                    aria-pressed={active}
                    onClick={() => assignSlot({ kind: 'brush', presetId: preset.id })}
                    className={`flex items-center gap-2 rounded-xl border p-1.5 text-left transition ${
                      active ? 'border-indigo-400 bg-indigo-500/25 text-white' : 'border-white/10 bg-white/[0.03] text-neutral-200 hover:bg-white/10'
                    }`}
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-black/35 text-neutral-100">
                      <BrushSlotVisual preset={preset} size={22} />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[11px] font-medium">{display}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {tab === 'tools' && (
          <div className="grid grid-cols-2 gap-1.5">
            {assignableSubTools.map((subTool) => {
              const Icon = subTool.icon;
              const active = selectedSlot?.kind === 'subtool' && selectedSlot.subToolId === subTool.id;
              const loc = getLocalizedSubTool(subTool.id as SubToolId, t);
              return (
                <button
                  key={subTool.id}
                  type="button"
                  data-testid={`popup-assign-tool-${subTool.id}`}
                  aria-pressed={active}
                  onClick={() => assignSlot({ kind: 'subtool', subToolId: subTool.id })}
                  className={`flex items-center gap-2 rounded-xl border px-2 py-1.5 text-left text-[11px] transition ${
                    active ? 'border-indigo-400 bg-indigo-500/25 text-white' : 'border-white/10 bg-white/[0.03] text-neutral-200 hover:bg-white/10'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0 text-indigo-300" aria-hidden />
                  <span className="truncate">{loc.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {tab === 'actions' && (
          <div className="grid grid-cols-2 gap-1.5">
            {POPUP_WHEEL_ACTION_IDS.map((actionId) => {
              const Icon = WHEEL_ACTION_ICONS[actionId];
              const active = selectedSlot?.kind === 'action' && selectedSlot.actionId === actionId;
              return (
                <button
                  key={actionId}
                  type="button"
                  data-testid={`popup-assign-action-${actionId}`}
                  aria-pressed={active}
                  onClick={() => assignSlot({ kind: 'action', actionId })}
                  className={`flex items-center gap-2 rounded-xl border px-2 py-1.5 text-left text-[11px] transition ${
                    active ? 'border-indigo-400 bg-indigo-500/25 text-white' : 'border-white/10 bg-white/[0.03] text-neutral-200 hover:bg-white/10'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0 text-sky-300" aria-hidden />
                  <span className="truncate">{pw.actions[actionId]}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
