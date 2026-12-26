import { pickable } from '../../utils/webApp';
import React, { useRef, useState } from 'react';
import { ImagePlus, PencilLine, Plus, Trash2, Upload } from 'lucide-react';
import { canEditRoomCollab, canManageRoomCollab, type RoomSwatch } from '@atelier/shared';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../context/I18nContext';
import { useSocket } from '../../context/SocketContext';
import { colorHistoryStore, TEMP_SET_NAME, useColorHistoryState, type SwatchChange } from '../../services/colorHistoryStore';
import { OfflineSessionStore } from '../../services/offlineStore';
import { isValidAseHeader, normalizeHexColor, parseAcoPalette, parseAsePalette, parseGplPalette, serializeAcoPalette, serializeGplPalette } from '../../utils/colorPaletteIO';
import { extractCategorizedPalette, paletteFromPixels, type ExtractedPaletteRoles } from '../../utils/paletteFromImage';
import { useSlotColor, type ColorPanelProps } from './activeColorSlot';
import { GrayLockNote } from './GrayLockControls';
import { ColorSlotChips, Swatch, SWATCH_GRID_STYLE, useGrayWheelStyle } from './SwatchGrid';

interface SwatchesPanelProps extends ColorPanelProps {
  canvasOwnerId?: string;
  /** Every change made here, for undo */
  onChange: (change: SwatchChange, desc: string) => void;
  /** Part of the colour sheet (touch layouts): its own title, no inner scrolling */
  inline?: boolean;
}

function isEmptyAcoPalette(bytes: ArrayBuffer): boolean {
  const view = new DataView(bytes);
  if (view.byteLength === 4) return view.getUint32(0) === 0x00010000 || view.getUint32(0) === 0x00020000;
  return view.byteLength === 8 && view.getUint32(0) === 0x00010000 && view.getUint32(4) === 0x00020000;
}

/** 常用色票組: the painter's own palettes, and the swatches shared in the room */
export const SwatchesPanel: React.FC<SwatchesPanelProps> = ({ brushProps, onUpdateBrushProps, canvasOwnerId, onChange, inline = false }) => {
  const { t } = useI18n();
  const studio = t.studio;
  const { pinnedSets, activeSetId } = useColorHistoryState();
  const { color, pickSwatch } = useSlotColor({ brushProps, onUpdateBrushProps });
  const current = normalizeHexColor(color);
  const gray = useGrayWheelStyle();

  const activeSet = pinnedSets.find((set) => set.id === activeSetId) ?? pinnedSets[0];
  // Sets the app made show a localized name until the user renames them
  const setDisplayName = (set: { id: string; name: string }) => {
    if (set.id === 'default-favorites' && set.name === 'Favorites') return studio.paletteSetDefault;
    return set.name === TEMP_SET_NAME ? studio.paletteSetTemporary : set.name;
  };
  const activeSetName = setDisplayName(activeSet);
  // Inline naming of a palette set: right after "New Palette", or from the rename button
  const [renamingSet, setRenamingSet] = useState<{ id: string; draft: string } | null>(null);
  const [paletteStatus, setPaletteStatus] = useState<'imported' | 'importError' | 'exportError' | 'noRef' | null>(null);
  const [extractedRoles, setExtractedRoles] = useState<{ source: string; roles: ExtractedPaletteRoles } | null>(null);
  const paletteInput = useRef<HTMLInputElement>(null);
  const paletteImageInput = useRef<HTMLInputElement>(null);

  /** Runs a change of the palettes and notes it for undo */
  const change = <T,>(desc: string, run: () => T): T => {
    const before = colorHistoryStore.getState();
    const result = run();
    const after = colorHistoryStore.getState();
    if (after.pinnedSets !== before.pinnedSets) onChange({ kind: 'palettes', before, after }, desc);
    return result;
  };

  const createPalette = () => {
    const base = studio.paletteSetUntitled;
    let name = base;
    let suffix = 2;
    while (pinnedSets.some((set) => set.name === name)) name = base + ' ' + suffix++;
    const set = change(studio.newPaletteSet, () => colorHistoryStore.createPinnedSet(name));
    setPaletteStatus(null);
    setRenamingSet({ id: set.id, draft: set.name });
  };
  const commitRename = () => {
    if (!renamingSet) return;
    change(studio.renamePaletteSet, () => colorHistoryStore.renamePinnedSet(renamingSet.id, renamingSet.draft));
    setRenamingSet(null);
  };
  const addCurrent = () => change(studio.addCurrentColorToSet, () => colorHistoryStore.pinColorToActiveSet(color));
  const removeColor = (hex: string) => change(studio.removePinnedColor, () => colorHistoryStore.unpinColorFromActiveSet(hex));

  const importPalette = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setPaletteStatus(null);
    const fallbackName = file.name.replace(/\.(aco|gpl|ase)$/i, '').trim() || studio.paletteSetUntitled;
    const add = (name: string, colors: Parameters<typeof colorHistoryStore.importPaletteSet>[1]) =>
      change(studio.importPalette, () => colorHistoryStore.importPaletteSet(name, colors));

    try {
      if (/\.gpl$/i.test(file.name)) {
        const lines = (await file.text()).trim().split(/\r\n?|\n/);
        if (lines.shift()?.trim() !== 'GIMP Palette') throw new Error();
        const { name, colors } = parseGplPalette(lines.join('\n'));
        const swatchLines = lines.some((line) => /^(?!#|Name:|Columns:)\S/.test(line.trim()));
        if (!colors.length && swatchLines) throw new Error();
        const hasName = lines.some((line) => /^Name:\s*\S/.test(line.trim()));
        add(hasName ? name : fallbackName, colors);
      } else if (/\.aco$/i.test(file.name)) {
        const bytes = await file.arrayBuffer();
        const colors = parseAcoPalette(bytes);
        if (!colors.length && !isEmptyAcoPalette(bytes)) throw new Error();
        add(fallbackName, colors);
      } else if (/\.ase$/i.test(file.name)) {
        const bytes = await file.arrayBuffer();
        if (!isValidAseHeader(bytes)) throw new Error();
        const { name, colors } = parseAsePalette(bytes);
        if (!colors.length) throw new Error();
        add(name || fallbackName, colors);
      } else {
        throw new Error();
      }
      setPaletteStatus('imported');
    } catch {
      setPaletteStatus('importError');
    }
  };

  /** A new palette set from the colours of a picture (up to 16, most used first) */
  const importPaletteFromImage = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setPaletteStatus(null);
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height));
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const off = document.createElement('canvas');
      off.width = w;
      off.height = h;
      const ctx = off.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error();
      ctx.drawImage(bitmap, 0, 0, w, h);
      bitmap.close();
      const rgba = ctx.getImageData(0, 0, w, h).data;
      const roles = extractCategorizedPalette(rgba, 12);
      const colors = paletteFromPixels(rgba, 16);
      if (!colors.length) throw new Error();
      const sourceName = file.name.replace(/\.[^.]+$/, '').trim() || studio.paletteSetUntitled;
      setExtractedRoles({ source: sourceName, roles });
      change(studio.paletteFromImage, () => colorHistoryStore.importPaletteSet(sourceName, colors));
      setPaletteStatus('imported');
    } catch {
      setPaletteStatus('importError');
    }
  };

  const extractFromSource = async (source: 'canvas' | 'reference') => {
    setPaletteStatus(null);
    const evName = source === 'canvas' ? 'lumina:sample-canvas-pixels' : 'lumina:sample-reference-pixels';
    const data = await new Promise<Uint8ClampedArray | null>((resolve) => {
      let settled = false;
      const done = (px: Uint8ClampedArray | null) => {
        if (!settled) { settled = true; resolve(px); }
      };
      window.dispatchEvent(new CustomEvent(evName, { detail: { resolve: done } }));
      setTimeout(() => done(null), 500);
    });
    if (!data || data.length < 4) {
      setPaletteStatus(source === 'reference' ? 'noRef' : 'importError');
      return;
    }
    const roles = extractCategorizedPalette(data, 12);
    if (!roles.all.length) {
      setPaletteStatus(source === 'reference' ? 'noRef' : 'importError');
      return;
    }
    const name = source === 'canvas' ? studio.extractCanvasSource : studio.extractRefSource;
    setExtractedRoles({ source: name, roles });
    setPaletteStatus('imported');
  };

  const exportPalette = (format: 'gpl' | 'aco') => {
    setPaletteStatus(null);
    try {
      const contents = format === 'gpl'
        ? serializeGplPalette(activeSetName, activeSet.colors)
        : new Uint8Array(serializeAcoPalette(activeSet.colors));
      const blob = new Blob([contents], { type: format === 'gpl' ? 'text/plain;charset=utf-8' : 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = activeSetName.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_') + '.' + format;
        link.click();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      setPaletteStatus('exportError');
    }
  };

  const iconBtn = 'atelier-icon-btn h-7 w-7 shrink-0 disabled:opacity-40';
  const toolbar = (
    <div className={`no-scrollbar flex shrink-0 flex-nowrap items-center gap-0.5 overflow-x-auto ${inline ? '' : 'border-t border-neutral-800 px-1.5 py-1'}`}>
      {!inline && <ColorSlotChips brushProps={brushProps} onUpdateBrushProps={onUpdateBrushProps} />}
      <button type="button" data-testid="color-add-current-to-set" onClick={addCurrent}
        disabled={!current || activeSet.colors.some((swatch) => swatch.hex === current)}
        title={studio.addCurrentColorToSet} aria-label={studio.addCurrentColorToSet} className={`${iconBtn} relative mr-auto`}>
        <span aria-hidden="true" className="block h-3.5 w-3.5 rounded-sm border border-white/60 shadow-inner" style={{ backgroundColor: current ?? 'transparent' }} />
        <span aria-hidden="true" className="absolute bottom-0.5 right-0.5 flex h-2.5 w-2.5 items-center justify-center rounded-full bg-indigo-600 text-white ring-1 ring-neutral-900">
          <Plus className="h-2 w-2" strokeWidth={3} />
        </span>
      </button>
      <input ref={paletteInput} type="file" accept={pickable('.gpl,.aco,.ase')} data-testid="color-palette-import-input" onChange={importPalette} hidden />
      <button type="button" data-testid="color-import-palette" onClick={() => paletteInput.current?.click()}
        title={`${studio.importPalette} (.gpl / .aco / .ase)`} aria-label={studio.importPalette} className={iconBtn}>
        <Upload className="h-3.5 w-3.5" />
      </button>
      <input ref={paletteImageInput} type="file" accept="image/*" data-testid="color-palette-image-input" onChange={importPaletteFromImage} hidden />
      <button type="button" data-testid="color-palette-from-image" onClick={() => paletteImageInput.current?.click()}
        title={studio.paletteFromImageTitle} aria-label={studio.paletteFromImage} className={iconBtn}>
        <ImagePlus className="h-3.5 w-3.5" />
      </button>
      <button type="button" data-testid="color-palette-from-canvas" onClick={() => { void extractFromSource('canvas'); }}
        title={studio.extractCanvasSource} aria-label={studio.extractCanvasSource}
        className="atelier-icon-btn h-7 shrink-0 whitespace-nowrap px-1 text-[10px]">{studio.extractCanvasShort}</button>
      <button type="button" data-testid="color-palette-from-ref" onClick={() => { void extractFromSource('reference'); }}
        title={studio.extractRefSource} aria-label={studio.extractRefSource}
        className="atelier-icon-btn h-7 shrink-0 whitespace-nowrap px-1 text-[10px]">{studio.extractRefShort}</button>
      <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-neutral-700" />
      <button type="button" data-testid="color-export-gpl" onClick={() => exportPalette('gpl')}
        title={studio.exportGpl} aria-label={studio.exportGpl} className="atelier-icon-btn h-7 shrink-0 whitespace-nowrap px-1 text-[10px]">GPL</button>
      <button type="button" data-testid="color-export-aco" onClick={() => exportPalette('aco')}
        title={studio.exportAco} aria-label={studio.exportAco} className="atelier-icon-btn h-7 shrink-0 whitespace-nowrap px-1 text-[10px]">ACO</button>
    </div>
  );
  return (
    <section data-testid="color-pinned-section" aria-label={studio.pinnedSwatches} style={gray}
      className={`flex flex-col text-white ${inline ? 'gap-1 border-t border-neutral-800 pt-2' : 'h-full min-h-0'}`}>
      {inline && <h3 className="text-[11px] font-medium text-neutral-200">{studio.pinnedSwatches}</h3>}
      <div className={`flex shrink-0 items-center gap-1 ${inline ? '' : 'px-2 pt-2'}`}>
        {renamingSet ? (
          <input data-testid="color-set-name-input" autoFocus value={renamingSet.draft} maxLength={60}
            aria-label={studio.paletteSetName} placeholder={studio.paletteSetName}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => { const draft = event.currentTarget.value; setRenamingSet((prev) => prev && { ...prev, draft }); }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Enter') { event.preventDefault(); commitRename(); }
              else if (event.key === 'Escape') { event.preventDefault(); setRenamingSet(null); }
            }}
            onBlur={commitRename}
            className="atelier-field h-7 min-w-0 flex-1 px-1.5 text-[11px]" />
        ) : (
          <select data-testid="color-set-select" value={activeSet.id} aria-label={studio.pinnedSwatches}
            onChange={(event) => { colorHistoryStore.setActiveSet(event.currentTarget.value); setPaletteStatus(null); }}
            className="atelier-field h-7 min-w-0 flex-1 px-1.5 text-[11px]">
            {pinnedSets.map((set) => (
              <option key={set.id} value={set.id}>{setDisplayName(set)}</option>
            ))}
          </select>
        )}
        <button type="button" data-testid="color-rename-set" disabled={Boolean(renamingSet)}
          onClick={() => setRenamingSet({ id: activeSet.id, draft: activeSetName })}
          title={studio.renamePaletteSet} aria-label={studio.renamePaletteSet} className={iconBtn}>
          <PencilLine className="h-3.5 w-3.5" />
        </button>
        <button type="button" data-testid="color-new-set" onClick={createPalette}
          title={studio.newPaletteSet} aria-label={studio.newPaletteSet} className={iconBtn}>
          <Plus className="h-3.5 w-3.5" />
        </button>
        <button type="button" data-testid="color-delete-set" disabled={pinnedSets.length <= 1}
          onClick={() => { change(studio.deletePaletteSet, () => colorHistoryStore.deletePinnedSet(activeSet.id)); setPaletteStatus(null); }}
          title={studio.deletePaletteSet} aria-label={studio.deletePaletteSet} className={iconBtn}>
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {paletteStatus && (
        <p role={paletteStatus === 'imported' ? 'status' : 'alert'} className={`shrink-0 text-[11px] ${inline ? '' : 'px-2 pt-1'} ${paletteStatus === 'imported' ? 'text-neutral-300' : 'text-red-300'}`}>
          {{
            imported: studio.importPaletteSuccess,
            importError: studio.importPaletteError,
            exportError: studio.exportPaletteError,
            noRef: studio.extractNoRefWarning,
          }[paletteStatus]}
        </p>
      )}
      {extractedRoles && (
        <div data-testid="extracted-palette-roles" className={`space-y-1 rounded-md border border-neutral-800 bg-neutral-950/70 p-1.5 text-[10px] ${inline ? '' : 'mx-2 mt-1'}`}>
          <div className="flex items-center justify-between gap-1">
            <span className="truncate font-medium text-neutral-300">{extractedRoles.source}</span>
            <button type="button" data-testid="extracted-roles-add-all"
              onClick={() => {
                change(studio.paletteFromImage, () => colorHistoryStore.importPaletteSet(extractedRoles.source, extractedRoles.roles.all.map((hex) => ({ hex }))));
              }}
              className="rounded bg-indigo-600/80 px-1.5 py-0.5 text-[10px] text-white hover:bg-indigo-500">
              {studio.harmonyAddSet}
            </button>
          </div>
          {([
            ['dominant', studio.roleDominant],
            ['accent', studio.roleAccent],
            ['dark', studio.roleDark],
          ] as const).map(([key, label]) => extractedRoles.roles[key].length > 0 && (
            <div key={key} className="flex items-center gap-1">
              <span className="w-10 shrink-0 text-neutral-500">{label}</span>
              <div className="flex flex-1 flex-wrap gap-1">
                {extractedRoles.roles[key].map((hex) => (
                  <button key={hex} type="button" title={hex} aria-label={hex} onClick={() => pickSwatch(hex)}
                    style={{ backgroundColor: hex }} className="h-4 w-4 rounded-sm border border-neutral-600 hover:scale-110" />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className={`flex flex-col gap-2 ${inline ? '' : 'min-h-0 flex-1 overflow-y-auto p-2'}`}>
        {/* In the colour sheet the history above already says it */}
        {!inline && <GrayLockNote color={color} />}
        {activeSet.colors.length ? (
          <div className="grid gap-1" style={SWATCH_GRID_STYLE}>
            {activeSet.colors.map(({ hex, name }) => (
              <Swatch key={hex} hex={hex} label={name ? `${name} (${hex})` : hex} selected={hex === current} onPick={() => pickSwatch(hex)}
                onRemove={() => removeColor(hex)} removeLabel={studio.removePinnedColor} data={{ 'data-pinned-swatch': hex }} />
            ))}
          </div>
        ) : <p className="py-2 text-center text-[11px] text-neutral-500">{studio.paletteSetEmpty}</p>}
        {inline && toolbar}
        <RoomSwatches canvasOwnerId={canvasOwnerId} current={current} onPick={pickSwatch} onChange={onChange} />
      </div>

      {!inline && toolbar}
    </section>
  );
};

/** 房間共用色票: everyone in the room sees and picks them */
const RoomSwatches: React.FC<{
  canvasOwnerId?: string;
  current: string | null;
  onPick: (hex: string) => void;
  onChange: (change: SwatchChange, desc: string) => void;
}> = ({ canvasOwnerId, current, onPick, onChange }) => {
  const { t } = useI18n();
  const { user, isGuest } = useAuth();
  const { activeCanvasId, members, roomSwatches, addRoomSwatch, removeRoomSwatch } = useSocket();
  const isOfflineCanvas = !activeCanvasId || OfflineSessionStore.isOfflineCanvas(activeCanvasId);
  const isCanvasOwner = Boolean(canvasOwnerId && user?.id === canvasOwnerId);
  const selfMember = user ? members.find((m) => m.userId === user.id) : undefined;
  const roomRole = isOfflineCanvas
    ? { isCanvasOwner: true, canvasRole: 'owner', isGuest: false }
    : { serverRole: user?.serverRole, canvasRole: selfMember?.canvasRole ?? (isCanvasOwner ? 'owner' : undefined), isCanvasOwner, isGuest };
  const canEdit = canEditRoomCollab(roomRole);
  const canManage = canManageRoomCollab(roomRole);

  const add = (hex: string) => {
    addRoomSwatch(hex);
    onChange({ kind: 'room', hex, added: true }, t.collab.roomSwatchesAdd);
  };
  const remove = (swatch: RoomSwatch) => {
    removeRoomSwatch(swatch.id);
    onChange({ kind: 'room', hex: swatch.hex, name: swatch.name, added: false }, t.collab.roomSwatchesRemove);
  };

  return (
    <section data-testid="room-swatches-section" aria-label={t.collab.roomSwatchesTitle} className="flex flex-col gap-1 border-t border-neutral-800 pt-2">
      <div className="flex items-center gap-1">
        <h3 className="text-[11px] font-medium text-neutral-200">{t.collab.roomSwatchesTitle}</h3>
        <span className="mr-auto rounded border border-indigo-800/70 bg-indigo-950/80 px-1.5 py-0.5 text-[9px] text-indigo-300">
          {isOfflineCanvas ? t.collab.roomSwatchesLocal : t.collab.roomSwatchesSynced}
        </span>
        <button type="button" data-testid="room-swatch-add-current"
          disabled={!canEdit || !current || roomSwatches.some((sw) => sw.hex === current)}
          onClick={() => { if (current) add(current); }}
          title={t.collab.roomSwatchesAdd} aria-label={t.collab.roomSwatchesAdd} className="atelier-icon-btn h-7 w-7 disabled:opacity-40">
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
      {roomSwatches.length === 0 ? (
        <p className="text-[10px] text-neutral-500">{canEdit ? t.collab.roomSwatchesEmpty : t.collab.roomSwatchesReadOnly}</p>
      ) : (
        <div className="grid gap-1" style={SWATCH_GRID_STYLE} data-testid="room-swatches-list">
          {roomSwatches.map((sw) => (
            <Swatch key={sw.id} hex={sw.hex} label={sw.name ? `${sw.name} (${sw.hex}) · ${sw.addedByName}` : `${sw.hex} · ${sw.addedByName}`}
              selected={sw.hex === current} onPick={() => onPick(sw.hex)}
              onRemove={canEdit && (sw.addedBy === user?.id || canManage || isOfflineCanvas) ? () => remove(sw) : undefined}
              removeLabel={t.collab.roomSwatchesRemove} removeTestId={`room-swatch-remove-${sw.hex}`} data={{ 'data-room-swatch': sw.hex }} />
          ))}
        </div>
      )}
    </section>
  );
};
