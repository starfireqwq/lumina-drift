import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Check, Download, Layers3, Pencil, RefreshCw, Trash2, Undo2, X } from 'lucide-react';
import {
  LAYER_COMP_MAX, LAYER_COMP_NAME_MAX, captureLayerStates, createLayerComp, layerCompPatches,
  type LayerComp, type LayerCompPatch, type LayerModel,
} from '@atelier/shared';
import { useI18n } from '../../context/I18nContext';
import { useAnchoredPopover } from '../../utils/popoverPosition';
import { getUiScale } from '../../theme/uiScale';
import { loadLayerComps, saveLayerComps, subscribeLayerComps } from '../../engine/layerCompsStore';
import { usePanelWindow } from './panelPopout';

interface Props {
  canvasId: string;
  layers: LayerModel[];
  /** Layers this painter may change (others are skipped when a comp is applied) */
  canChange: (layer: LayerModel) => boolean;
  /** Writes the patches; resolves when they were sent */
  onApply: (patches: LayerCompPatch[]) => Promise<void>;
  /** Exports one picture per comp; absent when exporting isn't possible here */
  onExportAll?: (comps: LayerComp[]) => Promise<void>;
  disabled?: boolean;
}

const newCompId = () => `comp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

/** 圖層組合: named snapshots of which layers show and how, switched in one click */
export const LayerCompsPopover: React.FC<Props> = ({ canvasId, layers, canChange, onApply, onExportAll, disabled }) => {
  const { t } = useI18n();
  const tr = t.layerComps;
  const panelWin = usePanelWindow();
  const comps = useSyncExternalStore(subscribeLayerComps, () => loadLayerComps(canvasId));
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  /** The state before the last apply, so it can be put back (layer property changes have no undo step) */
  const [before, setBefore] = useState<LayerComp | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const pos = useAnchoredPopover(open, btnRef, popRef, { align: 'right', gap: 6, margin: 8, fallbackWidth: Math.round(256 * getUiScale()) });

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!btnRef.current?.contains(target) && !popRef.current?.contains(target)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !renaming) setOpen(false); };
    panelWin.addEventListener('pointerdown', close, true);
    panelWin.addEventListener('keydown', esc);
    return () => {
      panelWin.removeEventListener('pointerdown', close, true);
      panelWin.removeEventListener('keydown', esc);
    };
  }, [open, panelWin, renaming]);

  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(''), 3000);
    return () => window.clearTimeout(id);
  }, [notice]);

  const write = (next: LayerComp[]) => saveLayerComps(canvasId, next);

  const addComp = () => {
    if (comps.length >= LAYER_COMP_MAX) { setNotice(tr.full); return; }
    const compName = name.trim() || `${tr.defaultName} ${comps.length + 1}`;
    write([...comps, createLayerComp(newCompId(), compName, layers)]);
    setName('');
  };

  const applyPatches = async (comp: LayerComp) => {
    const all = layerCompPatches(comp, layers);
    const allowed = all.filter((p) => {
      const layer = layers.find((l) => l.id === p.layerId);
      return layer ? canChange(layer) : false;
    });
    if (!all.length) { setNotice(tr.alreadyShown); return; }
    setBusy(true);
    try {
      const snapshot: LayerComp = { id: 'before', name: tr.restore, createdAt: Date.now(), updatedAt: Date.now(), layers: captureLayerStates(layers) };
      await onApply(allowed);
      setBefore(comp.id === 'before' ? null : snapshot);
      const skipped = all.length - allowed.length;
      setNotice(skipped ? tr.skipped.replace('{n}', String(skipped)) : tr.applied.replace('{name}', comp.name));
    } finally {
      setBusy(false);
    }
  };

  const updateComp = (comp: LayerComp) => {
    write(comps.map((c) => (c.id === comp.id ? { ...c, layers: captureLayerStates(layers), updatedAt: Date.now() } : c)));
    setNotice(tr.updated.replace('{name}', comp.name));
  };

  const commitRename = (comp: LayerComp) => {
    const next = renameText.trim().slice(0, LAYER_COMP_NAME_MAX);
    if (next && next !== comp.name) write(comps.map((c) => (c.id === comp.id ? { ...c, name: next, updatedAt: Date.now() } : c)));
    setRenaming(null);
  };

  const exportAll = async () => {
    if (!onExportAll || !comps.length) return;
    setBusy(true);
    setNotice(tr.exporting.replace('{n}', String(comps.length)));
    try { await onExportAll(comps); setNotice(tr.exported.replace('{n}', String(comps.length))); } catch (error) { setNotice(String((error as Error)?.message || error)); } finally { setBusy(false); }
  };

  const iconBtn = 'atelier-icon-btn h-6 w-6 shrink-0';

  return (
    <>
      <button ref={btnRef} type="button" data-testid="layer-comps-toggle" aria-expanded={open} disabled={disabled}
        onClick={() => setOpen((v) => !v)} title={tr.title} aria-label={tr.title}
        className={`flex h-6 w-6 items-center justify-center rounded-md border transition-colors ${open || comps.length ? 'border-indigo-500/50 bg-indigo-600/20 text-indigo-200' : 'border-neutral-700 text-neutral-400 hover:bg-neutral-800 hover:text-white'} disabled:opacity-40`}>
        <Layers3 className="h-3.5 w-3.5" />
      </button>
      {open && createPortal(
        <div ref={pos.setPopoverEl} role="dialog" aria-label={tr.title} data-testid="layer-comps-popover"
          style={{ left: pos.left, top: pos.top, maxHeight: pos.maxHeight }}
          className="atelier-popover fixed z-[95] w-[16rem] max-w-[calc(100vw-16px)] overflow-y-auto p-3 text-xs">
          <div className="mb-1 flex items-center gap-1.5 text-[11px] font-bold text-neutral-200"><Layers3 className="h-3.5 w-3.5" />{tr.title}</div>
          <p className="mb-2 text-[10px] leading-snug text-neutral-500">{tr.hint}</p>
          <form className="mb-2 flex gap-1.5" onSubmit={(e) => { e.preventDefault(); addComp(); }}>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={LAYER_COMP_NAME_MAX}
              placeholder={`${tr.defaultName} ${comps.length + 1}`} aria-label={tr.name} data-testid="layer-comps-name"
              className="atelier-field h-7 min-w-0 flex-1 px-2" />
            <button type="submit" data-testid="layer-comps-add" className="atelier-btn shrink-0">{tr.add}</button>
          </form>
          {comps.length === 0 ? (
            <p className="py-2 text-[11px] text-neutral-500">{tr.empty}</p>
          ) : (
            <ul className="mb-2 space-y-1">
              {comps.map((comp) => (
                <li key={comp.id} className="flex items-center gap-1 rounded-md border border-neutral-800 bg-neutral-950/40 px-1.5 py-1">
                  {renaming === comp.id ? (
                    <input autoFocus value={renameText} maxLength={LAYER_COMP_NAME_MAX} aria-label={tr.rename}
                      onChange={(e) => setRenameText(e.target.value)}
                      onBlur={() => commitRename(comp)}
                      onKeyDown={(e) => { if (e.key === 'Enter') commitRename(comp); if (e.key === 'Escape') { e.stopPropagation(); setRenaming(null); } }}
                      className="atelier-field h-6 min-w-0 flex-1 px-1.5" />
                  ) : (
                    <button type="button" disabled={busy} data-testid="layer-comps-apply" title={tr.apply}
                      onClick={() => void applyPatches(comp)}
                      className="min-w-0 flex-1 truncate rounded px-1 py-0.5 text-left text-neutral-100 hover:bg-neutral-800">
                      {comp.name}
                    </button>
                  )}
                  <button type="button" className={iconBtn} title={tr.update} aria-label={tr.update} data-testid="layer-comps-update"
                    onClick={() => updateComp(comp)}><RefreshCw className="h-3 w-3" /></button>
                  <button type="button" className={iconBtn} title={tr.rename} aria-label={tr.rename}
                    onClick={() => { setRenaming(comp.id); setRenameText(comp.name); }}><Pencil className="h-3 w-3" /></button>
                  <button type="button" className={`${iconBtn} hover:!text-rose-400`} title={tr.remove} aria-label={tr.remove} data-testid="layer-comps-delete"
                    onClick={() => write(comps.filter((c) => c.id !== comp.id))}><Trash2 className="h-3 w-3" /></button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-1.5">
            {before && (
              <button type="button" disabled={busy} data-testid="layer-comps-restore" onClick={() => void applyPatches(before)}
                className="atelier-btn flex-1 justify-center"><Undo2 className="h-3.5 w-3.5" />{tr.restore}</button>
            )}
            {onExportAll && comps.length > 0 && (
              <button type="button" disabled={busy} data-testid="layer-comps-export" onClick={() => void exportAll()} title={tr.exportHint}
                className="atelier-btn flex-1 justify-center"><Download className="h-3.5 w-3.5" />{tr.exportAll}</button>
            )}
          </div>
          {notice && (
            <p role="status" className="mt-2 flex items-center gap-1 text-[11px] text-emerald-300">
              <Check className="h-3 w-3 shrink-0" /><span className="min-w-0 flex-1">{notice}</span>
              <button type="button" aria-label={t.common.close} onClick={() => setNotice('')} className="text-neutral-500 hover:text-white"><X className="h-3 w-3" /></button>
            </p>
          )}
        </div>,
        panelWin.document.body,
      )}
    </>
  );
};
