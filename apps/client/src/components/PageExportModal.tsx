import React, { useRef, useState } from 'react';
import { Download, Images } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { pageNumbersIn } from '../engine/pageExport';
import { AtelierModal, modalButton } from './AtelierModal';

export type PageImageFormat = 'png' | 'jpg' | 'webp';
export interface PageExportRequest { pages: number[]; format: PageImageFormat; transparent: boolean; signal: AbortSignal; onProgress(done: number): void }

/** 匯出連號圖片: one picture per page in a ZIP */
export const PageExportModal: React.FC<{
  count: number;
  current: number;
  onClose(): void;
  /** False when the save window was closed without saving */
  onExport(request: PageExportRequest): Promise<boolean>;
}> = ({ count, current, onClose, onExport }) => {
  const { t } = useI18n();
  const tr = t.pages;
  const [range, setRange] = useState(count > 1 ? `1-${count}` : '1');
  const [format, setFormat] = useState<PageImageFormat>('png');
  const [transparent, setTransparent] = useState(false);
  const [done, setDone] = useState<number | null>(null);
  const [error, setError] = useState('');
  const abort = useRef<AbortController | null>(null);
  const pages = pageNumbersIn(range, count);
  const busy = done !== null;

  const run = async () => {
    if (busy || !pages.length) return;
    const controller = new AbortController();
    abort.current = controller;
    setError('');
    setDone(0);
    try {
      if (await onExport({ pages, format, transparent: transparent && format !== 'jpg', signal: controller.signal, onProgress: setDone })) { onClose(); return; }
    } catch (err) {
      if (!controller.signal.aborted) {
        console.warn('[Pages] Export failed:', err);
        setError(tr.exportFailed);
      }
    }
    setDone(null);
  };
  const chip = (active: boolean) => `flex-1 rounded-lg px-3 py-2 text-xs transition ${active ? 'bg-indigo-600 text-white' : 'bg-neutral-800 text-neutral-300 hover:bg-neutral-700'}`;

  return (
    <AtelierModal title={tr.exportTitle} icon={<Images className="h-4 w-4" />} width="md" onClose={() => { abort.current?.abort(); onClose(); }}
      onSubmit={(e) => { e.preventDefault(); void run(); }}
      footer={(
        <>
          <button type="button" className={modalButton.secondary} data-testid="page-export-cancel" onClick={() => (busy ? abort.current?.abort() : onClose())}>{t.common.cancel}</button>
          <button type="submit" className={modalButton.primary} data-testid="page-export-run" disabled={busy || !pages.length}>
            <Download className="h-3.5 w-3.5" />{busy ? `${done} / ${pages.length}` : tr.exportRun.replace('{n}', String(pages.length))}
          </button>
        </>
      )}>
      <div className="space-y-4 text-xs text-neutral-300" data-testid="page-export">
        <label className="block space-y-1.5">
          <span className="font-medium">{tr.exportRange}</span>
          <span className="flex gap-2">
            <input className="atelier-field h-9 min-w-0 flex-1 px-3" value={range} disabled={busy} data-testid="page-export-range" placeholder={`1-${count}`} onChange={(e) => setRange(e.target.value)} />
            <button type="button" className="atelier-btn" disabled={busy} onClick={() => setRange(count > 1 ? `1-${count}` : '1')}>{tr.exportAll}</button>
            <button type="button" className="atelier-btn" disabled={busy} onClick={() => setRange(String(current))}>{tr.exportCurrent}</button>
          </span>
          <span className={`block text-[11px] ${pages.length ? 'text-neutral-500' : 'text-amber-400'}`}>{tr.exportRangeHint.replace('{n}', String(count))}</span>
        </label>
        <div className="space-y-1.5">
          <span className="font-medium">{tr.exportFormat}</span>
          <div className="flex gap-2" role="radiogroup" aria-label={tr.exportFormat}>
            {(['png', 'jpg', 'webp'] as const).map((f) => (
              <button key={f} type="button" role="radio" aria-checked={format === f} disabled={busy} data-testid={`page-export-${f}`} className={chip(format === f)} onClick={() => setFormat(f)}>{f.toUpperCase()}</button>
            ))}
          </div>
        </div>
        {format !== 'jpg' && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={transparent} disabled={busy} data-testid="page-export-transparent" onChange={(e) => setTransparent(e.target.checked)} />{tr.exportTransparent}
          </label>
        )}
        {error && <p role="alert" className="text-rose-400">{error}</p>}
      </div>
    </AtelierModal>
  );
};
