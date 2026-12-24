import React, { useState, useSyncExternalStore } from 'react';
import { ChevronDown, ChevronRight, Gauge, HardDrive, Loader2, PanelRight, PictureInPicture2, Recycle } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import {
  dispatchMemoryPressure,
  formatMegabytes,
  getPerformanceSettings,
  setPerformanceSettings,
  subscribePerformanceSettings,
} from '../../services/performanceSettings';
import { getFrameStats, watchFrames } from '../../services/frameMonitor';
import {
  useWorkspaceMemoryStats,
  useWorkspaceSaveProgress,
  workspaceRuntimeStore,
} from './workspaceRuntimeStore';

const watchCanvasFrames = (listener: () => void) => watchFrames(listener, workspaceRuntimeStore.getAnimPlaying);
const usePerformanceSettings = () => useSyncExternalStore(subscribePerformanceSettings, getPerformanceSettings, getPerformanceSettings);

interface Figure {
  id: string;
  label: string;
  value: string;
  warn?: boolean;
  title?: string;
  /** Measured from movement: the last value stays, dimmed, while nothing moves */
  moving?: boolean;
  /** Left out where there is little room */
  extra?: boolean;
  /** The info panel has a row of its own for it */
  inInfo?: boolean;
}

function usePerformanceFigures(): { figures: Figure[]; live: boolean } {
  const s = useI18n().t.settings;
  const stats = useWorkspaceMemoryStats();
  const { fps, worstMs, strokeMs, live } = useSyncExternalStore(watchCanvasFrames, getFrameStats, getFrameStats);
  const ms = (value: number | null) => (value === null ? '—' : `${value} ms`);
  const figures: Figure[] = [
    { id: 'fps', label: 'FPS', value: String(fps ?? '—'), warn: fps !== null && fps < 30, moving: true },
    { id: 'worst', label: s.perfBarSlowest, value: ms(worstMs), warn: (worstMs ?? 0) > 100, title: s.perfBarSlowestTitle, moving: true },
    { id: 'stroke', label: s.perfBarStroke, value: ms(strokeMs), warn: (strokeMs ?? 0) > 200, title: s.perfBarStrokeTitle, moving: true, extra: true },
    { id: 'tiles', label: s.perfBarTiles, value: `${stats.gpuActiveTiles.toLocaleString()} · ${formatMegabytes(stats.gpuVramBytes)}`, title: s.perfBarTilesTitle, extra: true },
    { id: 'undo', label: s.perfBarUndo, value: formatMegabytes(stats.undoBytes), warn: stats.undoBudgetBytes > 0 && stats.undoBytes > stats.undoBudgetBytes * 0.9, extra: true, inInfo: true },
    { id: 'cache', label: s.perfBarCache, value: formatMegabytes(stats.cacheBytes), extra: true },
  ];
  if (stats.processBytes !== null) {
    figures.push({ id: 'process', label: s.perfBarProgram, value: formatMegabytes(stats.processBytes), title: s.perfBarProgramTitle, inInfo: true });
  }
  return { figures, live };
}

const smallButton = 'pointer-events-auto inline-flex min-h-6 items-center gap-1 whitespace-nowrap rounded-full border border-neutral-600/70 bg-neutral-800/80 px-2 font-sans text-[10px] text-neutral-100 hover:border-indigo-400';

const ReleaseButton: React.FC<{ testId: string }> = ({ testId }) => {
  const s = useI18n().t.settings;
  const [released, setReleased] = useState(false);
  return (
    <button
      type="button"
      data-testid={testId}
      title={s.perfBarReleaseTitle}
      onClick={() => {
        dispatchMemoryPressure({ trimHistory: false, source: 'performance-bar' });
        setReleased(true);
        window.setTimeout(() => setReleased(false), 2000);
      }}
      className={smallButton}
    >
      <Recycle className="h-3 w-3" aria-hidden="true" />
      {released ? s.perfBarReleased : s.perfBarRelease}
    </button>
  );
};

const BarFigures: React.FC<{ onShowInfo?: () => void }> = ({ onShowInfo }) => {
  const s = useI18n().t.settings;
  const { figures, live } = usePerformanceFigures();
  const { storageLowSpace } = useWorkspaceMemoryStats();
  return (
    <>
      <Gauge className="hidden h-3 w-3 shrink-0 text-indigo-400 sm:block" aria-hidden="true" />
      {figures.map(({ id, label, value, warn, title, moving, extra }) => (
        <span
          key={id}
          data-testid={`perf-bar-${id}`}
          title={moving && !live ? s.perfBarIdle : title}
          className={`${extra ? 'hidden sm:inline-flex' : 'inline-flex'} items-center gap-1 whitespace-nowrap ${moving && !live ? 'opacity-60' : ''}`}
        >
          <span className="font-sans text-neutral-400">{label}</span>
          <span className={warn ? 'text-amber-300' : undefined}>{value}</span>
        </span>
      ))}
      {storageLowSpace && <HardDrive className="h-3 w-3 text-rose-400" aria-label={s.perfStorageLow} />}
      <span className="inline-flex items-center gap-1">
        <ReleaseButton testId="perf-bar-release" />
        {onShowInfo && (
          <button
            type="button"
            data-testid="perf-bar-to-info"
            title={s.perfBarToInfo}
            aria-label={s.perfBarToInfo}
            onClick={() => {
              setPerformanceSettings({ showPerformanceStatusBar: false, showPerformanceInInfo: true });
              onShowInfo();
            }}
            className={`${smallButton} w-6 justify-center !px-0`}
          >
            <PanelRight className="h-3 w-3" aria-hidden="true" />
          </button>
        )}
      </span>
    </>
  );
};

/** The figures over the canvas: only when asked for, since they cover a part of it */
export const PerformanceStatusBar: React.FC<{
  showSaveProgress: boolean;
  /** Where toolbars cover the lower edge */
  atTop: boolean;
  onShowInfo?: () => void;
}> = ({ showSaveProgress, atTop, onShowInfo }) => {
  const { t } = useI18n();
  const { showPerformanceStatusBar } = usePerformanceSettings();
  const saveProgress = useWorkspaceSaveProgress();
  const saving = showSaveProgress && saveProgress.active;
  if (!showPerformanceStatusBar && !saving) return null;

  return (
    <div
      role="group"
      data-testid="performance-status-bar"
      aria-label={t.settings.perfStatusBarLabel}
      className={`atelier-popover pointer-events-none absolute ${atTop ? 'top-2' : 'bottom-2'} left-2 z-20 flex max-w-[calc(100%-1rem)] items-center gap-x-3 overflow-hidden rounded-full border border-neutral-700/70 bg-neutral-950/85 py-0.5 pl-3 pr-1 font-mono text-[10px] tabular-nums text-neutral-200 shadow-lg`}
    >
      {saving && (
        <span className="inline-flex items-center gap-1 pr-2 text-indigo-300" role="status" data-testid="perf-bar-save-progress">
          <Loader2 className="h-3 w-3 animate-spin" />
          <span>{saveProgress.label || `${saveProgress.stage} ${saveProgress.percent}%`}</span>
        </span>
      )}
      {showPerformanceStatusBar && <BarFigures onShowInfo={onShowInfo} />}
    </div>
  );
};

const InfoFigures: React.FC = () => {
  const s = useI18n().t.settings;
  const { figures, live } = usePerformanceFigures();
  const { showPerformanceStatusBar } = usePerformanceSettings();
  return (
    <>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
        {figures.filter((figure) => !figure.inInfo).map(({ id, label, value, warn, title, moving }) => (
          <React.Fragment key={id}>
            <dt className="whitespace-nowrap text-neutral-400" title={title}>{label}</dt>
            <dd
              data-testid={`info-perf-${id}`}
              title={moving && !live ? s.perfBarIdle : undefined}
              className={`min-w-0 break-words text-right font-mono tabular-nums ${warn ? 'text-amber-300' : 'text-neutral-100'} ${moving && !live ? 'opacity-60' : ''}`}
            >
              {value}
            </dd>
          </React.Fragment>
        ))}
      </dl>
      <div className="mt-2 flex flex-wrap justify-end gap-1.5">
        <button
          type="button"
          data-testid="info-perf-on-canvas"
          aria-pressed={showPerformanceStatusBar}
          title={s.perfStatusBarToggle}
          onClick={() => setPerformanceSettings({ showPerformanceStatusBar: !showPerformanceStatusBar })}
          className={`${smallButton} ${showPerformanceStatusBar ? '!border-indigo-400 !bg-indigo-600/40' : ''}`}
        >
          <PictureInPicture2 className="h-3 w-3" aria-hidden="true" />
          {s.perfOnCanvas}
        </button>
        <ReleaseButton testId="info-perf-release" />
      </div>
    </>
  );
};

/** The same figures inside the info panel, where they cover nothing; folded away they are not measured */
export const PerformanceInfoSection: React.FC = () => {
  const s = useI18n().t.settings;
  const { showPerformanceInInfo: open } = usePerformanceSettings();
  return (
    <section className="border-b border-neutral-800 px-3 pb-2 pt-1 text-[11px]" data-testid="info-performance">
      <button
        type="button"
        data-testid="info-performance-toggle"
        aria-expanded={open}
        onClick={() => setPerformanceSettings({ showPerformanceInInfo: !open })}
        className="flex min-h-7 w-full items-center gap-1 text-left font-semibold text-neutral-200 hover:text-white"
      >
        {open ? <ChevronDown className="h-3 w-3" aria-hidden="true" /> : <ChevronRight className="h-3 w-3" aria-hidden="true" />}
        {s.perfInfoSection}
      </button>
      {open && <InfoFigures />}
    </section>
  );
};
