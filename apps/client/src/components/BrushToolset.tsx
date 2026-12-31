import { pickable } from '../utils/webApp';
import React, { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpDown, Clock, Download, FolderPlus, MoreHorizontal, Plus, Search, Shield, Star, Upload, X } from 'lucide-react';
import { BrushPackageManager, type AtelierBrushPreset } from '@atelier/shared';
import { computeBrushPreviewDabs, DEFAULT_BRUSH_PROPERTIES, type BrushPreviewDab } from '../engine/brushPreviewProfile';
import type { BrushProperties } from '../engine/BrushRenderer';
import { clearBrushPresetAdjustments } from '../engine/brushToolSettings';
import {
  getBrushExperienceState,
  setLargeBrushGuard,
  subscribeBrushExperience,
  toggleFavoriteBrushId,
} from '../engine/brushExperiencePrefs';
import { useI18n } from '../context/I18nContext';
import { brushGroup, getBrushLibrary, loadBrushPicture, newBrushId, subscribeBrushLibrary, updateBrushLibrary, wholeBrushes } from '../services/brushLibrary';
import { BRUSH_FILE_ACCEPT, importBrushFile } from '../services/brushFileImport';
import { brushDisplayName, brushGroupLabel } from '../services/brushDisplayNames';
import {
  BRUSH_SORT_MODES, getBrushUsage, loadBrushSort, recentBrushes, saveBrushSort, sortBrushes, subscribeBrushUsage, type BrushSortMode,
} from '../services/brushUsage';
import { resolveTheme } from '../theme/themes';
import { getUiScale } from '../theme/uiScale';
import { brushPresetFromProps } from '../utils/brushPresetSnapshot';
import { atelierConfirm } from './atelierDialogStore';
import { usePanelWindow } from './workspace/panelPopout';

const DRAG_TYPE = 'application/x-lumina-brush-id';
const thumbnailSize = { width: 144, height: 36 };
let activeGroup: string | null = null;
/** Pseudo-group for the recently used brushes tab (never a real group name: those come from the library). */
const RECENT_TAB = '\u0000recent';

type BrushQuickTag = 'all' | 'favorite' | 'lineart' | 'impasto' | 'watercolor' | 'texture' | 'fx' | 'custom';

function matchesBrushQuickTag(
  brush: AtelierBrushPreset,
  tag: BrushQuickTag,
  favoriteSet: ReadonlySet<string>,
): boolean {
  if (tag === 'all') return true;
  if (tag === 'favorite') return favoriteSet.has(brush.id);
  const props = brush.properties as Partial<BrushProperties>;
  const mode = props.engineV3?.mode;
  const hay = `${brush.name} ${brush.category ?? ''}`.toLowerCase();
  if (tag === 'lineart') {
    return props.brushType === 'pencil' || props.brushType === 'pen' || mode === 'sketch' || mode === 'hatching'
      || /線稿|线稿|鉛筆|铅笔|鋼筆|钢笔|沾水|line|ink|pen|pencil|sketch/.test(hay);
  }
  if (tag === 'impasto') {
    return mode === 'color_smudge' || mode === 'bristle' || mode === 'impasto' || (props.colorMixing ?? 0) > 0.2
      || /厚塗|厚涂|油畫|油画|oil|impasto|bristle|smudge/.test(hay);
  }
  if (tag === 'watercolor') {
    return Boolean(props.wetEdges) || props.mixMode === 'dilute'
      || Boolean(props.engineV3?.kubelkaWet?.enabled)
      || /水彩|水墨|墨|wash|water|wet|kubelka|光譜|光谱/.test(hay);
  }
  if (tag === 'texture') {
    return (props.textureDensity ?? 0) > 0.05 || Boolean(props.dualBrush) || Boolean(brush.tipDataUrl)
      || /紋理|纹理|紙|炭|粉筆|粉笔|chalk|charcoal|grain|texture/.test(hay);
  }
  if (tag === 'fx') {
    return mode === 'ribbon' || mode === 'particle' || mode === 'silhouette' || mode === 'clone' || mode === 'filter' || mode === 'tangent_normal'
      || Boolean(props.engineV3?.parametricTip?.enabled)
      || Boolean(props.engineV3?.gradientMapTip?.enabled)
      || /粒子|絲帶|丝带|特效|星|fx|spark|ribbon|particle|foil|燙金|烫金|法線|法线|normal|漸層|渐变|gradient/.test(hay);
  }
  if (tag === 'custom') {
    return !brush.id.startsWith('preset_');
  }
  return true;
}

export function BrushStroke({ brush, isLight }: { brush: AtelierBrushPreset; isLight: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const inkColor = isLight ? '#18181b' : '#ffffff';
  const inkClear = isLight ? 'rgba(24,24,27,0)' : 'rgba(255,255,255,0)';
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const { width, height } = thumbnailSize;
    const props: BrushProperties = {
      ...DEFAULT_BRUSH_PROPERTIES,
      ...brush.properties,
      brushType: (brush.properties.brushType as BrushProperties['brushType']) || 'brush',
      pressureCurve: (brush.properties.pressureCurve as BrushProperties['pressureCurve']) || DEFAULT_BRUSH_PROPERTIES.pressureCurve,
      customBrushUrl: brush.tipDataUrl ?? null,
    };
    const hardness = Math.min(0.98, Math.max(0, Number(props.hardness) || 0));
    const followsAngle = props.angleMode === 'direction' || props.angleMode === 'pen';
    const tipAngle = ((props.tipAngle ?? 0) * Math.PI) / 180;
    const draw = (dabs: BrushPreviewDab[], tip?: HTMLImageElement) => {
      ctx.clearRect(0, 0, width, height);
      for (const dab of dabs) {
        const { x, y, size, alpha } = dab;
        const r = size / 2;
        ctx.globalAlpha = Math.max(0.04, Math.min(1, alpha));
        if (tip) {
          const angle = followsAngle ? dab.angle + tipAngle : 0;
          const cos = Math.abs(Math.cos(angle));
          const sin = Math.abs(Math.sin(angle));
          const scale = size / Math.max(
            tip.naturalWidth * cos + tip.naturalHeight * sin,
            tip.naturalWidth * sin + tip.naturalHeight * cos,
          );
          const tw = tip.naturalWidth * scale;
          const th = tip.naturalHeight * scale;
          ctx.save();
          ctx.translate(x, y);
          if (angle) ctx.rotate(angle);
          ctx.drawImage(tip, -tw / 2, -th / 2, tw, th);
          ctx.restore();
        } else {
          const gradient = ctx.createRadialGradient(x, y, r * hardness, x, y, r);
          gradient.addColorStop(0, inkColor);
          gradient.addColorStop(1, inkClear);
          ctx.fillStyle = gradient;
          ctx.fillRect(x - r, y - r, r * 2, r * 2);
        }
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-in';
      ctx.fillStyle = inkColor;
      ctx.fillRect(0, 0, width, height);
      ctx.globalCompositeOperation = 'source-over';
    };
    const image = new Image();
    let live = true;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      const maxSize = height * 0.5 * Math.min(1, Math.sqrt(Math.max(0, props.size) / 120));
      const dabs = computeBrushPreviewDabs(props, { width, height, maxSize });
      draw(dabs);
      if (!props.customBrushUrl) return;
      image.onload = () => draw(dabs, image);
      void loadBrushPicture(props.customBrushUrl).then((url) => { if (live && url) image.src = url; });
    });
    observer.observe(canvas);
    return () => {
      live = false;
      observer.disconnect();
      image.onload = null;
    };
  }, [brush, inkColor, inkClear]);
  return <canvas ref={canvasRef} {...thumbnailSize} aria-hidden="true" className="h-7 w-[104px] max-w-[48%] shrink-0" />;
}

interface BrushToolsetProps {
  currentBrushProps: BrushProperties;
  selectedId: string | null;
  onApplyPreset: (preset: AtelierBrushPreset) => void;
}

type Edit = { kind: 'group' | 'save' } | { kind: 'rename'; brush: AtelierBrushPreset };
type Menu = { x: number; y: number; anchor: HTMLElement } &
  ({ kind: 'brush'; brush: AtelierBrushPreset } | { kind: 'group'; group: string } | { kind: 'export' });

function sanitizeFileName(raw: string, fallback: string): string {
  return raw.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '').replace(/\s+/g, '_').replace(/^[._]+|[._]+$/g, '') || fallback;
}

function downloadBlob(content: BlobPart, mimeType: string, name: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

const estimateMenuHeight = (itemCount: number) => (itemCount * 32 + 12) * getUiScale();

export function BrushToolset({ currentBrushProps, selectedId, onApplyPreset }: BrushToolsetProps) {
  const { t, themeId, customTheme } = useI18n();
  const panelWin = usePanelWindow();
  const isLight = resolveTheme(themeId, customTheme).base === 'light';
  const labels = t.brushPreset;
  const library = useSyncExternalStore(subscribeBrushLibrary, getBrushLibrary);
  const listRef = useRef<HTMLDivElement>(null);
  // Opening the list shows the brush in hand: a remembered group without it gives way to all brushes
  const [group, setGroup] = useState(() => {
    const picked = library.brushes.find((brush) => brush.id === selectedId);
    if (picked && activeGroup && activeGroup !== RECENT_TAB && brushGroup(picked) !== activeGroup) activeGroup = null;
    return activeGroup;
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const savedOffset = useRef<number | null>(null);
  const toggleSearch = () => {
    if (!searchOpen) savedOffset.current = listRef.current?.scrollTop ?? 0;
    else setSearchQuery('');
    setSearchOpen(!searchOpen);
  };
  useLayoutEffect(() => {
    if (searchOpen) searchField.current?.focus({ preventScroll: true });
    else if (savedOffset.current !== null) {
      if (listRef.current) listRef.current.scrollTop = savedOffset.current;
      searchToggle.current?.focus({ preventScroll: true });
      savedOffset.current = null;
    }
  }, [searchOpen]);
  const usage = useSyncExternalStore(subscribeBrushUsage, getBrushUsage);
  const brushExp = useSyncExternalStore(subscribeBrushExperience, getBrushExperienceState, getBrushExperienceState);
  const [quickTag, setQuickTag] = useState<BrushQuickTag>('all');
  const [sortMode, setSortMode] = useState<BrushSortMode>(loadBrushSort);
  const [dropGroup, setDropGroup] = useState<string | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [name, setName] = useState('');
  const [menu, setMenu] = useState<Menu | null>(null);
  const [error, setError] = useState('');
  const [presetSaved, setPresetSaved] = useState(false);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const editInput = useRef<HTMLInputElement>(null);
  const nameLabel = useId();

  const selectGroup = (next: string | null) => {
    activeGroup = next;
    setGroup(next);
  };
  const displayGroup = group && library.groups.includes(group) ? group : null;
  const groupLabel = displayGroup ? brushGroupLabel(displayGroup, t) : '';
  const title = (brush: AtelierBrushPreset) => brush.id === 'preset_thick_oil_impasto' && brush.name === '經典油畫厚塗筆 (Thick Impasto)'
    ? t.studio.impastoMixer : brushDisplayName(brush, t);
  const recent = recentBrushes(library.brushes, usage);
  const showingRecent = group === RECENT_TAB && recent.length > 0;
  // The recent tab keeps its own newest-first order; other tabs follow the chosen sort
  const groupBrushesAll = showingRecent ? recent : sortBrushes(
    displayGroup ? library.brushes.filter((brush) => brushGroup(brush) === displayGroup) : library.brushes,
    sortMode, usage, title);
  const changeSort = (mode: BrushSortMode) => { setSortMode(mode); saveBrushSort(mode); };
  const favoriteSet = new Set(brushExp.favoriteBrushIds);
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const tagged = quickTag === 'all'
    ? groupBrushesAll
    : groupBrushesAll.filter((brush) => matchesBrushQuickTag(brush, quickTag, favoriteSet));
  const filtered = normalizedQuery
    ? tagged.filter((brush) => {
        const category = brushGroup(brush);
        return [title(brush), brushDisplayName(brush, t), brush.name, brushGroupLabel(category, t), category]
          .some((term) => term.toLowerCase().includes(normalizedQuery));
      })
    : tagged;
  const displayed = showingRecent
    ? filtered
    : [...filtered].sort((a, b) => Number(favoriteSet.has(b.id)) - Number(favoriteSet.has(a.id)));

  useEffect(() => {
    const picked = getBrushLibrary().brushes.find((brush) => brush.id === selectedId);
    if (picked && activeGroup && activeGroup !== RECENT_TAB && brushGroup(picked) !== activeGroup) selectGroup(null);
  }, [selectedId]);
  // The brush in hand stays in sight, also when it was picked elsewhere (shortcut, palette, another tool)
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>('[data-brush-selected]');
    if (!list || !row) return;
    const above = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (above < 0 || above + row.offsetHeight > list.clientHeight) {
      list.scrollTop += above - (list.clientHeight - row.offsetHeight) / 2;
    }
  }, [selectedId, group]);

  useEffect(() => {
    if (edit) editInput.current?.focus();
  }, [edit]);

  useEffect(() => {
    if (!presetSaved) return;
    const timeout = window.setTimeout(() => setPresetSaved(false), 2500);
    return () => window.clearTimeout(timeout);
  }, [presetSaved]);

  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector('button')?.focus();
    const close = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      const items = Array.from(menuRef.current?.querySelectorAll('button') ?? []);
      if (event.key === 'Escape') {
        event.stopPropagation();
        menu.anchor.focus();
        setMenu(null);
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      }
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [menu]);

  const mutate = async (update: Parameters<typeof updateBrushLibrary>[0]) => {
    setError('');
    try {
      await updateBrushLibrary(update);
      return true;
    } catch {
      setError(labels.storageError);
      return false;
    }
  };

  const copyBrush = (brush: AtelierBrushPreset, target = brushGroup(brush), rename = false) =>
    mutate((state) => ({
      groups: state.groups.includes(target) ? state.groups : [...state.groups, target],
      brushes: [...state.brushes, { ...brush, id: newBrushId(), name: rename ? `${brush.name} ${labels.copySuffix}` : brush.name, category: target, createdAt: Date.now() }],
    }));

  const beginEdit = (next: Edit) => {
    setError('');
    setName(next.kind === 'rename' ? next.brush.name : '');
    setEdit(next);
    setMenu(null);
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || !edit) return;
    if (edit.kind === 'group') {
      if (!await mutate((state) => state.groups.includes(trimmed) ? state : { ...state, groups: [...state.groups, trimmed] })) return;
      selectGroup(trimmed);
    } else if (edit.kind === 'rename') {
      if (!await mutate((state) => ({
        ...state,
        brushes: state.brushes.map((brush) => brush.id === edit.brush.id ? { ...brush, name: trimmed } : brush),
      }))) return;
    } else {
      const category = displayGroup ?? '自訂筆刷';
      const brush = brushPresetFromProps(currentBrushProps, {
        id: newBrushId(), name: trimmed, category, createdAt: Date.now(),
      });
      if (!await mutate((state) => ({
        brushes: [...state.brushes, brush],
        groups: state.groups.includes(category) ? state.groups : [...state.groups, category],
      }))) return;
    }
    setEdit(null);
  };

  const importFile = async (file: File) => {
    setImporting(true);
    setError('');
    try {
      const [first] = await importBrushFile(file, displayGroup, selectedId);
      selectGroup(brushGroup(first));
      onApplyPreset(first);
    } catch {
      setError(labels.importError);
    } finally {
      setImporting(false);
    }
  };

  const drop = async (event: React.DragEvent, target: string) => {
    event.preventDefault();
    setDropGroup(null);
    const source = getBrushLibrary().brushes.find((brush) => brush.id === event.dataTransfer.getData(DRAG_TYPE));
    if (source && brushGroup(source) !== target && await copyBrush(source, target)) selectGroup(target);
  };

  const exportAbr = async (brushes: AtelierBrushPreset[], baseName: string) => {
    if (exporting || !brushes.length) return;
    setError('');
    setExporting(true);
    try {
      const bytes = await BrushPackageManager.exportPresetsToAbr(await wholeBrushes(brushes));
      downloadBlob(new Uint8Array(bytes), 'application/octet-stream', `${sanitizeFileName(baseName, 'Lumina-Drift-Brushes')}.abr`);
    } catch {
      setError(labels.exportError);
    } finally {
      setExporting(false);
    }
  };

  /** Reads the brushes' pictures, then hands them to `write`; a picture that cannot be read stops the export */
  const exportWhole = async (brushes: AtelierBrushPreset[], write: (whole: AtelierBrushPreset[]) => void) => {
    if (exporting || !brushes.length) return;
    setError('');
    setExporting(true);
    try {
      write(await wholeBrushes(brushes));
    } catch {
      setError(labels.exportError);
    } finally {
      setExporting(false);
    }
  };

  const exportAsPack = (list: AtelierBrushPreset[], packName: string, fileBaseName: string) => exportWhole(list, (brushes) => {
    const json = BrushPackageManager.exportPackToJson({
      name: packName, author: 'Lumina Drift', version: '1.0', brushes, createdAt: Date.now(),
    });
    downloadBlob(json, 'application/json', `${sanitizeFileName(fileBaseName, 'Lumina-Drift')}.asbrushpack`);
  });

  const deleteGroup = async (target: string) => {
    if (!(await atelierConfirm(labels.deleteGroupConfirm.replace('{name}', () => brushGroupLabel(target, t)), { tone: 'danger', targetWindow: panelWin }))) return;
    if (await mutate(state => ({
      groups: state.groups.filter(group => group !== target),
      brushes: state.brushes.filter(brush => brushGroup(brush) !== target),
    })) && activeGroup === target) selectGroup(null);
  };

  const overwriteBrush = async (target: AtelierBrushPreset) => {
    const message = labels.overwriteCurrentConfirm.replace('{name}', () => title(target));
    if (!await atelierConfirm(message, { tone: 'danger', targetWindow: panelWin })) return;
    setPresetSaved(false);
    const saved = await mutate((state) => {
      const current = state.brushes.find((brush) => brush.id === target.id);
      if (!current) throw new Error('Brush preset no longer exists');
      const snapshot = brushPresetFromProps(currentBrushProps, current);
      return { ...state, brushes: state.brushes.map((brush) => brush.id === snapshot.id ? snapshot : brush) };
    });
    if (saved) {
      clearBrushPresetAdjustments(target.id);
      setPresetSaved(true);
    }
  };

  const exportNative = (preset: AtelierBrushPreset) => exportWhole([preset], ([brush]) => {
    const name = sanitizeFileName(brush.name, 'Lumina-Drift-Brush');
    downloadBlob(BrushPackageManager.exportPresetToJson(brush), 'application/json', name + '.asbrush');
  });

  const menuItems: Array<[string, () => void]> = [];
  if (menu?.kind === 'brush') {
    if (menu.brush.id === selectedId) {
      menuItems.push(
        [labels.overwriteWithCurrent, () => void overwriteBrush(menu.brush)],
        [labels.exportActive, () => void exportNative(brushPresetFromProps(currentBrushProps, menu.brush))],
      );
    }
    menuItems.push(
      [labels.renameBrush, () => beginEdit({ kind: 'rename', brush: menu.brush })],
      [labels.copyBrush, () => void copyBrush(menu.brush, brushGroup(menu.brush), true)],
      [menu.brush.id === selectedId ? labels.exportStored : labels.exportSingle, () => void exportNative(menu.brush)],
      [labels.exportSingleAbr, () => void exportAbr([menu.brush], menu.brush.name)],
      [labels.exportQrCard, () => void exportWhole([menu.brush], ([brush]) => {
        const fileBaseName = sanitizeFileName(brush.name, 'Lumina-Drift-Brush');
        const png = BrushPackageManager.exportPresetToQrCardPng(brush);
        downloadBlob(new Uint8Array(png), 'image/png', `${fileBaseName}-qr.png`);
      })],
      [labels.deleteBrush, () => void mutate((state) => ({ ...state, brushes: state.brushes.filter((brush) => brush.id !== menu.brush.id) }))],
    );
  } else if (menu?.kind === 'group') {
    const groupBrushes = library.brushes.filter((brush) => brushGroup(brush) === menu.group);
    if (groupBrushes.length) {
      menuItems.push(
        [labels.exportGroupAbr, () => void exportAbr(groupBrushes, menu.group)],
        [labels.exportGroupPack, () => void exportAsPack(groupBrushes, menu.group, menu.group)],
      );
    }
    menuItems.push([labels.deleteGroup, () => void deleteGroup(menu.group)]);
  } else if (menu?.kind === 'export') {
    if (displayGroup && displayed.length) {
      menuItems.push(
        [labels.exportCurrentGroupAbr.replace('{name}', () => groupLabel), () => void exportAbr(displayed, displayGroup)],
        [labels.exportCurrentGroupPack.replace('{name}', () => groupLabel), () => void exportAsPack(displayed, displayGroup, displayGroup)],
      );
    }
    menuItems.push(
      [labels.exportAllAbr, () => void exportAbr(library.brushes, 'Lumina-Drift-Brushes')],
      [labels.exportAllPack, () => void exportAsPack(library.brushes, 'Lumina Drift', 'Lumina-Drift')],
    );
  }
  const menuWidth = Math.min(window.innerWidth - 8, 224 * getUiScale());
  const menuHeight = Math.min(window.innerHeight - 8, estimateMenuHeight(menuItems.length));
  const menuTop = Math.max(4, Math.min(window.innerHeight - menuHeight - 4, menu?.y ?? 0));

  return (
    <div className="flex h-full min-h-[112px] min-w-0 flex-col text-xs">
      <div className="flex shrink-0 items-center border-b border-neutral-700/70 bg-neutral-900/50">
        <div aria-label={labels.groupsLabel} className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto p-1"
          onWheel={(e) => { if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY; }}>
          {[null, ...library.groups].map((value) => (
            <React.Fragment key={value === null ? 'all' : `group_${value}`}>
            <button type="button" aria-pressed={!showingRecent && displayGroup === value}
              className={`shrink-0 rounded-sm border px-2 py-1 whitespace-nowrap ${value && dropGroup === value ? 'border-indigo-400 bg-indigo-600/45' : !showingRecent && displayGroup === value ? 'border-indigo-500/50 bg-indigo-600/25 text-neutral-100' : 'border-transparent text-neutral-300 hover:bg-neutral-800'}`}
              onClick={() => selectGroup(value)}
              onContextMenu={value === null ? undefined : (e) => {
                e.preventDefault();
                setMenu({ kind: 'group', group: value, x: e.clientX, y: e.clientY, anchor: e.currentTarget });
              }}
              onDragOver={(e) => {
                if (!value || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                setDropGroup(value);
              }}
              onDragLeave={() => setDropGroup(null)}
              onDrop={value ? (e) => void drop(e, value) : undefined}>
              {value === null ? labels.allBrushes : brushGroupLabel(value, t)}
            </button>
            {value === null && recent.length > 0 && (
              <button type="button" data-testid="brush-recent-tab" aria-pressed={showingRecent} title={labels.recentHint}
                className={`flex shrink-0 items-center gap-1 rounded-sm border px-2 py-1 whitespace-nowrap ${showingRecent ? 'border-indigo-500/50 bg-indigo-600/25 text-neutral-100' : 'border-transparent text-neutral-300 hover:bg-neutral-800'}`}
                onClick={() => selectGroup(RECENT_TAB)}>
                <Clock size={12} aria-hidden="true" />{labels.recent}
              </button>
            )}
            </React.Fragment>
          ))}
        </div>
        <button ref={searchToggle} type="button" data-testid="brush-search-toggle" onClick={toggleSearch}
          aria-expanded={searchOpen} aria-label={labels.searchPlaceholder} title={labels.searchPlaceholder}
          className="atelier-icon-btn h-8 w-8 shrink-0 aria-expanded:text-indigo-300">
          <Search size={15} aria-hidden="true" />
        </button>
        <button type="button" onClick={() => beginEdit({ kind: 'group' })} className="atelier-icon-btn mr-1 h-7 w-7 shrink-0"
          aria-label={labels.newGroup} title={labels.newGroup}><FolderPlus size={15} /></button>
      </div>
      {searchOpen && <div className="flex shrink-0 items-center gap-1 border-b border-neutral-800/80 bg-neutral-950/40 px-1.5 py-1">
        <input
          type="text"
          ref={searchField}
          data-testid="brush-search-input"
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape' && !e.nativeEvent.isComposing) toggleSearch();
          }}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder={labels.searchPlaceholder}
          aria-label={labels.searchPlaceholder}
          className="min-w-0 flex-1 bg-transparent text-[11px] text-neutral-100 placeholder-neutral-500 focus:outline-none"
        />
        {searchQuery && (
          <button
            type="button"
            data-testid="brush-search-clear"
            onClick={() => { setSearchQuery(''); searchField.current?.focus(); }}
            aria-label={t.common.close}
            className="rounded p-0.5 text-neutral-400 hover:bg-neutral-800 hover:text-white"
          >
            <X size={12} />
          </button>
        )}
      </div>}
      <div data-testid="brush-tag-bar"
        className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-neutral-800/70 bg-neutral-950/25 px-1.5 py-1">
        {!showingRecent && (
          <label className="flex shrink-0 items-center gap-0.5 text-neutral-400" title={labels.sortBy}>
            <ArrowUpDown size={12} aria-hidden="true" />
            <select data-testid="brush-sort" value={sortMode} aria-label={labels.sortBy}
              onChange={(e) => changeSort(e.target.value as BrushSortMode)}
              className="max-w-[88px] rounded bg-transparent text-[11px] text-neutral-200 focus:outline-none">
              {BRUSH_SORT_MODES.map((mode) => <option key={mode} value={mode} className="bg-neutral-900">{labels.sortModes[mode]}</option>)}
            </select>
          </label>
        )}
        <button
          type="button"
          data-testid="brush-toolset-guard-toggle"
          aria-pressed={brushExp.largeBrushGuard}
          title={t.brushM5.largeBrushGuardHint}
          onClick={() => setLargeBrushGuard(!brushExp.largeBrushGuard)}
          className={`shrink-0 rounded p-1 transition-colors ${
            brushExp.largeBrushGuard
              ? 'bg-emerald-500/20 text-emerald-300'
              : 'text-neutral-500 hover:bg-neutral-800 hover:text-neutral-300'
          }`}
        >
          <Shield size={12} />
        </button>
        {/* Quick tags share the sort row. */}
        {([
          ['all', t.brushM5.tagAll],
          ['favorite', t.brushM5.tagFavorite],
          ['lineart', t.brushM5.tagLineart],
          ['impasto', t.brushM5.tagImpasto],
          ['watercolor', t.brushM5.tagWatercolor],
          ['texture', t.brushM5.tagTexture],
          ['fx', t.brushM5.tagFx],
          ['custom', t.brushM5.tagCustom],
        ] as Array<[BrushQuickTag, string]>).map(([tagId, tagLabel]) => (
          <button
            key={tagId}
            type="button"
            data-testid={`brush-tag-${tagId}`}
            aria-pressed={quickTag === tagId}
            onClick={() => setQuickTag(tagId)}
            className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] whitespace-nowrap transition-colors ${
              quickTag === tagId
                ? 'border-indigo-400/70 bg-indigo-600/30 text-indigo-100'
                : 'border-neutral-800 bg-neutral-900/60 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200'
            }`}
          >
            {tagId === 'favorite' ? `★ ${tagLabel}` : tagLabel}
          </button>
        ))}
      </div>
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
        {!displayed.length && (
          <p className="px-3 py-4 text-neutral-400">
            {normalizedQuery ? labels.searchEmpty : labels.emptyGroup}
          </p>
        )}
        {displayed.map((brush) => (
          <div key={brush.id} data-brush-selected={selectedId === brush.id || undefined}
            className={`group flex min-w-0 items-center border-b border-neutral-700/60 ${selectedId === brush.id ? 'bg-indigo-600/50 font-semibold shadow-[inset_3px_0_0_#818cf8]' : 'hover:bg-neutral-800/70'}`}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ kind: 'brush', brush, x: e.clientX, y: e.clientY, anchor: e.currentTarget.querySelector('button')! });
            }}>
            <button type="button" aria-pressed={brush.id === selectedId} title={title(brush)}
              className="flex min-w-0 flex-1 items-center gap-2 px-1.5 py-0.5 text-left text-neutral-100"
              draggable onDragStart={(e) => {
                e.dataTransfer.setData(DRAG_TYPE, brush.id);
                e.dataTransfer.effectAllowed = 'copy';
              }}
              onDragEnd={() => setDropGroup(null)}
              onClick={() => onApplyPreset(brush)}>
              <BrushStroke brush={brush} isLight={isLight} />
              <span className="truncate">{title(brush)}</span>
            </button>
            <button
              type="button"
              data-testid={`brush-favorite-${brush.id}`}
              aria-pressed={favoriteSet.has(brush.id)}
              aria-label={`${t.brushM5.favoriteToggle} · ${title(brush)}`}
              title={t.brushM5.favoriteToggle}
              onClick={() => toggleFavoriteBrushId(brush.id)}
              className={`atelier-icon-btn h-6 w-6 shrink-0 ${
                favoriteSet.has(brush.id) ? 'text-amber-400' : 'text-neutral-600 opacity-0 group-hover:opacity-100 focus:opacity-100'
              }`}
            >
              <Star size={12} fill={favoriteSet.has(brush.id) ? 'currentColor' : 'none'} />
            </button>
            <button type="button" aria-label={`${labels.brushActions} · ${title(brush)}`} aria-haspopup="menu"
              className="atelier-icon-btn mr-1 h-6 w-6 shrink-0"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                setMenu({ kind: 'brush', brush, x: rect.left, y: rect.bottom, anchor: e.currentTarget });
              }}><MoreHorizontal size={14} /></button>
          </div>
        ))}
      </div>
      {edit && <form className="flex shrink-0 flex-col gap-1 border-t border-neutral-700 px-2 py-1.5" onSubmit={(e) => void save(e)}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setEdit(null); } }}>
        <label id={nameLabel}>{edit.kind === 'group' ? labels.newGroup : edit.kind === 'rename' ? labels.renameBrush : labels.saveCurrentBrush}</label>
        <div className="flex min-w-0 gap-1">
          <input ref={editInput} aria-labelledby={nameLabel} className="atelier-field w-0 flex-1 px-2 py-1"
            maxLength={80} value={name} onChange={(e) => setName(e.target.value)} required />
          <button type="submit" className="rounded bg-indigo-600 px-2 text-white disabled:opacity-40" disabled={!name.trim()}>{labels.confirmSave}</button>
          <button type="button" className="atelier-icon-btn px-1" onClick={() => setEdit(null)}>{labels.cancelEdit}</button>
        </div>
      </form>}
      {error && <p role="alert" className="shrink-0 px-2 py-1 text-red-300">{error}</p>}
      {presetSaved && <p role="status" className="shrink-0 px-2 py-1 text-neutral-200">{labels.savedToPreset}</p>}
      <div className="flex shrink-0 items-center gap-1 border-t border-neutral-700/80 px-1 py-0.5">
        <button type="button" className="atelier-icon-btn h-7 w-7" aria-label={labels.saveCurrentBrush}
          title={labels.saveCurrentBrush} onClick={() => beginEdit({ kind: 'save' })}><Plus size={16} /></button>
        <button type="button" className="atelier-icon-btn h-7 w-7" aria-label={labels.importBrushes}
          title={labels.importBrushes} disabled={importing} onClick={() => input.current?.click()}><Upload size={14} /></button>
        <input ref={input} type="file" hidden accept={pickable(BRUSH_FILE_ACCEPT)} onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (file) void importFile(file);
        }} />
        <button type="button" className="atelier-icon-btn h-7 w-7" aria-label={t.common.export}
          aria-haspopup="menu" aria-expanded={menu?.kind === 'export'} title={t.common.export}
          disabled={!library.brushes.length || exporting} onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const estimatedMenuHeight = estimateMenuHeight(displayGroup && displayed.length ? 4 : 2);
            setMenu({ kind: 'export', x: rect.left, y: rect.top - estimatedMenuHeight, anchor: e.currentTarget });
          }}><Download size={14} /></button>
      </div>
      {menu && createPortal(
        <div data-popover-portal="true" ref={menuRef} role="menu" aria-label={menu.kind === 'group' ? brushGroupLabel(menu.group, t) : menu.kind === 'export' ? labels.exportAllPack : labels.brushActions}
          className="atelier-chrome fixed z-[110] flex flex-col overflow-y-auto rounded border border-neutral-600 p-1 text-xs shadow-xl"
          style={{ width: menuWidth, maxHeight: window.innerHeight - menuTop - 4,
            left: Math.max(4, Math.min(window.innerWidth - menuWidth - 4, menu.x)), top: menuTop }}
          onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setMenu(null); }}>
          {menuItems.map(([label, action]) => (
            <button type="button" key={label} role="menuitem" className="shrink-0 break-words rounded px-2 py-1.5 text-left text-neutral-100 hover:bg-neutral-700 focus:bg-neutral-700"
              onClick={() => {
                action();
                setMenu(null);
              }}>{label}</button>
          ))}
        </div>, document.body)}
    </div>
  );
}
