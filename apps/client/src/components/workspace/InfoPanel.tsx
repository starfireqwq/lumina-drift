import React, { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../context/I18nContext';
import { useSocketTelemetry } from '../../context/SocketContext';
import { OfflineSessionStore } from '../../services/offlineStore';
import { formatMegabytes } from '../../services/performanceSettings';
import { formatDrawTimeExact } from '../../utils/presenceFormat';
import { useWorkspaceCursorTelemetrySelector, useWorkspaceMemoryStats, type CursorTelemetrySnapshot } from './workspaceRuntimeStore';
import { noteRender } from './renderProbe';
import { PerformanceInfoSection } from './PerformanceStatusBar';

interface Props {
  canvasId: string;
  canvasWidth: number;
  canvasHeight: number;
  dpi?: number;
  createdAt?: number;
  updatedAt?: number;
  layers?: readonly { updatedAt?: number }[];
  userId: string | null;
  isOffline: boolean;
  /** Re-reads GPU / undo memory into the shared telemetry (called while the panel is open) */
  onRefreshMemory?: () => void;
}

/** JS heap in bytes where the engine reports it (Chromium / Electron), else null */
export function readJsHeapBytes(perf: unknown = typeof performance !== 'undefined' ? performance : undefined): number | null {
  const mem = (perf as { memory?: { usedJSHeapSize?: number } } | undefined)?.memory;
  const used = mem?.usedJSHeapSize;
  return typeof used === 'number' && Number.isFinite(used) && used >= 0 ? used : null;
}

/** "1200 × 900 px", plus print size at the canvas DPI when it has one */
export function formatCanvasSize(width: number, height: number, dpi?: number): string {
  const px = `${Math.round(width)} × ${Math.round(height)} px`;
  if (!dpi || !Number.isFinite(dpi) || dpi <= 0) return px;
  const cm = (v: number) => ((v / dpi) * 2.54).toFixed(1);
  return `${px} · ${cm(width)} × ${cm(height)} cm · ${Math.round(dpi)} dpi`;
}

/** Cursor position on the canvas, or "—" when the pointer is off it */
export function formatCursorPosition(x: number, y: number, visible: boolean, width: number, height: number): string {
  if (!visible || !Number.isFinite(x) || !Number.isFinite(y)) return '—';
  const inside = x >= 0 && y >= 0 && x < width && y < height;
  return `X ${Math.round(x)}  Y ${Math.round(y)}${inside ? '' : ' ↗'}`;
}

const INFO_VALUE_CLASS_NAME = 'atelier-info-row min-w-0 whitespace-normal break-words text-right font-mono tabular-nums text-neutral-100';

const InfoCursorValue = React.memo(({ canvasWidth, canvasHeight, rowIndex }: {
  canvasWidth: number;
  canvasHeight: number;
  rowIndex: number;
}) => {
  noteRender('InfoCursorValue');
  const selectPosition = useCallback(
    ({ x, y, visible }: CursorTelemetrySnapshot) => formatCursorPosition(x, y, visible, canvasWidth, canvasHeight),
    [canvasWidth, canvasHeight],
  );
  const value = useWorkspaceCursorTelemetrySelector(selectPosition);

  return (
    <dd className={INFO_VALUE_CLASS_NAME} style={{ '--i': rowIndex } as React.CSSProperties} data-testid="info-cursor" title={value}>
      {value}
    </dd>
  );
});
InfoCursorValue.displayName = 'InfoCursorValue';

const validTimestamp = (value?: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 8.64e15;

export function formatCanvasDates(formatter: Intl.DateTimeFormat, { createdAt, updatedAt, layers }: Pick<Props, 'createdAt' | 'updatedAt' | 'layers'>) {
  let latest = validTimestamp(updatedAt) ? updatedAt : undefined;
  for (const layer of layers ?? []) {
    if (validTimestamp(layer.updatedAt) && (latest === undefined || layer.updatedAt > latest)) latest = layer.updatedAt;
  }
  return {
    created: validTimestamp(createdAt) ? formatter.format(createdAt) : '—',
    modified: latest === undefined ? '—' : formatter.format(latest),
  };
}

/**
 * 資訊面板 (Info): memory in use, drawing time on this canvas, canvas size and the cursor's X / Y,
 * docked with the navigator in the default layout.
 */
export const InfoPanel: React.FC<Props> = React.memo(({ canvasId, canvasWidth, canvasHeight, dpi, createdAt, updatedAt, layers, userId, isOffline, onRefreshMemory }) => {
  noteRender('InfoPanel');
  const { t, language } = useI18n();
  const formatter = React.useMemo(() => new Intl.DateTimeFormat(language, {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }), [language]);
  const dates = React.useMemo(() => formatCanvasDates(formatter, { createdAt, updatedAt, layers }),
    [formatter, createdAt, updatedAt, layers]);
  const memory = useWorkspaceMemoryStats();
  const { memberStats } = useSocketTelemetry();
  const [tick, setTick] = useState(0);

  useEffect(() => {
    onRefreshMemory?.();
    const timer = window.setInterval(() => {
      setTick((n) => n + 1);
      onRefreshMemory?.();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [onRefreshMemory]);

  void tick;
  const drawTimeMs = isOffline
    ? OfflineSessionStore.getCanvasTelemetry(canvasId).drawTimeMs
    : (userId ? memberStats.get(userId)?.drawTimeMs : undefined) ?? 0;
  const heap = readJsHeapBytes();

  const rows: Array<{ id: string; label: string; value: React.ReactNode; hint?: string }> = [
    {
      id: 'memory',
      label: t.layoutPlus.infoMemory,
      value: formatMegabytes(memory.processBytes ?? heap),
      hint: memory.processBytes !== null ? t.settings.perfBarProgramTitle : t.layoutPlus.infoMemoryHint,
    },
    {
      id: 'gpu',
      label: t.layoutPlus.infoGpu,
      value: `${formatMegabytes(memory.gpuVramBytes)}${memory.gpuVramBudgetBytes > 0 ? ` / ${formatMegabytes(memory.gpuVramBudgetBytes)}` : ''}`,
    },
    { id: 'undo', label: t.layoutPlus.infoUndo, value: `${formatMegabytes(memory.undoBytes)} · ${memory.undoSteps}` },
    { id: 'time', label: t.layoutPlus.infoDrawTime, value: formatDrawTimeExact(drawTimeMs, t) },
    { id: 'created-at', label: t.layoutPlus.infoCreatedAt, value: dates.created },
    { id: 'updated-at', label: t.layoutPlus.infoUpdatedAt, value: dates.modified },
    { id: 'size', label: t.layoutPlus.infoCanvasSize, value: formatCanvasSize(canvasWidth, canvasHeight, dpi) },
  ];
  rows.push({
    id: 'cursor',
    label: t.layoutPlus.infoCursor,
    value: <InfoCursorValue canvasWidth={canvasWidth} canvasHeight={canvasHeight} rowIndex={rows.length} />,
  });

  return (
    <>
      <PerformanceInfoSection />
      <dl className="atelier-info-panel grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 p-3 text-[11px]" data-testid="info-panel">
        {rows.map((row, i) => (
          <React.Fragment key={row.id}>
            <dt className="atelier-info-row whitespace-nowrap text-neutral-400" style={{ '--i': i } as React.CSSProperties} title={row.hint}>{row.label}</dt>
            {typeof row.value === 'string' ? (
              <dd className={INFO_VALUE_CLASS_NAME} style={{ '--i': i } as React.CSSProperties} data-testid={`info-${row.id}`} title={row.value}>
                {row.id === 'size' ? row.value.split(' · ').map((part) => <span key={part} className="block">{part}</span>) : row.value}
              </dd>
            ) : row.value}
          </React.Fragment>
        ))}
      </dl>
    </>
  );
});
InfoPanel.displayName = 'InfoPanel';
