import React, { useRef, useState } from 'react';
import { NumericDraftInput } from './NumericDraftInput';
import { Download, Images } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { pageNumbersIn, type PdfPageLayout } from '../engine/pageExport';
import { AtelierModal, modalButton } from './AtelierModal';

export type PageImageFormat = 'png' | 'jpg' | 'webp' | 'pdf';
export interface PageExportRequest {
  pages: number[];
  format: PageImageFormat;
  transparent: boolean;
  dpi?: number;
  bleedMm?: number;
  cropMarks?: boolean;
  includePageNumbers?: boolean;
  pdfLayout?: PdfPageLayout;
  signal: AbortSignal;
  onProgress(done: number): void;
}

/** 匯出連號圖片／多頁 PDF: one picture per page in a ZIP, or a streaming print-ready PDF */
export const PageExportModal: React.FC<{
  count: number;
  current: number;
  defaultDpi?: number;
  onClose(): void;
  /** False when the save window was closed without saving */
  onExport(request: PageExportRequest): Promise<boolean>;
}> = ({ count, current, defaultDpi = 300, onClose, onExport }) => {
  const { t } = useI18n();
  const tr = t.pages;
  const [range, setRange] = useState(count > 1 ? `1-${count}` : '1');
  const [format, setFormat] = useState<PageImageFormat>('png');
  const [transparent, setTransparent] = useState(false);
  const [dpi, setDpi] = useState<number>(defaultDpi || 300);
  const [editingNumber, setEditingNumber] = useState(false);
  const [bleedMm, setBleedMm] = useState<number>(3);
  const [cropMarks, setCropMarks] = useState<boolean>(true);
  const [includePageNumbers, setIncludePageNumbers] = useState<boolean>(true);
  const [pdfLayout, setPdfLayout] = useState<PdfPageLayout>('single');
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
      if (await onExport({
        pages,
        format,
        transparent: format !== 'jpg' && format !== 'pdf' && transparent,
        dpi,
        bleedMm,
        cropMarks,
        includePageNumbers,
        pdfLayout,
        signal: controller.signal,
        onProgress: setDone,
      })) { onClose(); return; }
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
    <AtelierModal closeOnEsc={!editingNumber} title={tr.exportTitle} icon={<Images className="h-4 w-4" />} width="md" onClose={() => { abort.current?.abort(); onClose(); }}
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
            {(['png', 'jpg', 'webp', 'pdf'] as const).map((f) => (
              <button key={f} type="button" role="radio" aria-checked={format === f} disabled={busy} data-testid={`page-export-${f}`} className={chip(format === f)} onClick={() => setFormat(f)}>{f.toUpperCase()}</button>
            ))}
          </div>
        </div>
        {format === 'pdf' && (
          <div className="space-y-2.5 rounded-lg border border-neutral-800 bg-neutral-950/60 p-3" data-testid="page-export-pdf-options">
            <div className="flex items-center justify-between gap-2">
              <span>{tr.pdfLayout}</span>
              <div className="flex gap-1">
                {(['single', 'spread'] as const).map((mode) => (
                  <button key={mode} type="button" data-testid={`page-export-pdf-${mode}`} disabled={busy}
                    onClick={() => setPdfLayout(mode)}
                    className={`rounded px-2 py-1 text-[11px] ${pdfLayout === mode ? 'bg-indigo-600 text-white' : 'bg-neutral-800 text-neutral-300'}`}>
                    {mode === 'single' ? tr.pdfSingle : tr.pdfSpread}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-[11px] text-neutral-400">{tr.pdfDpi}</span>
                <select data-testid="page-export-pdf-dpi" value={dpi} disabled={busy}
                  onChange={(e) => setDpi(Number(e.target.value))}
                  className="atelier-field h-8 w-full px-2 text-xs">
                  <option value={150}>150 dpi</option>
                  <option value={300}>300 dpi</option>
                  <option value={600}>600 dpi</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] text-neutral-400">{tr.pdfBleedMm}</span>
                <NumericDraftInput onEditingChange={setEditingNumber} data-testid="page-export-pdf-bleed" min={0} max={10} step={0.5}
                  value={bleedMm} disabled={busy}
                  onCommit={setBleedMm}
                  className="atelier-field h-8 w-full px-2 text-xs tabular-nums" />
              </label>
            </div>
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={cropMarks} disabled={busy} data-testid="page-export-pdf-marks"
                  onChange={(e) => setCropMarks(e.target.checked)} />
                {tr.pdfCropMarks}
              </label>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={includePageNumbers} disabled={busy} data-testid="page-export-pdf-numbers"
                  onChange={(e) => setIncludePageNumbers(e.target.checked)} />
                {tr.pdfPageNumbers}
              </label>
            </div>
          </div>
        )}
        {format !== 'jpg' && format !== 'pdf' && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={transparent} disabled={busy} data-testid="page-export-transparent" onChange={(e) => setTransparent(e.target.checked)} />{tr.exportTransparent}
          </label>
        )}
        {error && <p role="alert" className="text-rose-400">{error}</p>}
      </div>
    </AtelierModal>
  );
};
